import assert from "node:assert/strict";
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { test } from "node:test";
import {
  makersManagedNewDraftTransitionSql,
  makersManagedStageDraftEditSql,
  makersManagedStageQueueSql,
  makersManagedStageSql,
} from "../scripts/pg-migration/makers-stage-managed-schema.mjs";

const pglite = process.env.PORTAL_PGLITE_MODULE;
assert.ok(pglite);
const { PGlite } = await import(pathToFileURL(resolve(pglite)).href);

test("本机持久排程跨关闭恢复，分钟精度，取消/删除和发布对账，未启动云 worker", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "duanfq-queue-reopen-"));
  let pg = await PGlite.create(join(dir, "pgdata"));
  let opened = true;
  t.after(async () => {
    if (opened) await pg.close();
  });
  await pg.exec(
    "CREATE ROLE service_role BYPASSRLS; CREATE ROLE anon; CREATE ROLE authenticated;",
  );
  const queue = makersManagedStageQueueSql();
  assert.ok(Buffer.byteLength(queue) <= 10_000);
  assert.doesNotMatch(
    queue,
    /CREATE\s+SCHEMA|SECURITY\s+DEFINER|portal_migration_v1/i,
  );
  await assert.rejects(
    pg.exec(queue),
    /missing isolated staging marker or schema/,
  );
  await pg.exec(
    await readFile(
      new URL(
        "../scripts/pg-migration/makers-stage-probe-v1.sql",
        import.meta.url,
      ),
      "utf8",
    ),
  );
  const { install, seed } = makersManagedStageSql();
  await pg.exec(install);
  await pg.exec(seed);
  await pg.exec(makersManagedStageDraftEditSql());
  await pg.exec(makersManagedNewDraftTransitionSql());
  await pg.exec(queue);

  const select = (name, args, role = "service_role") =>
    pg.transaction(async (sql) => {
      await sql.exec("SET LOCAL ROLE " + role);
      const params = args.map((_, i) => "$" + (i + 1)).join(",");
      return (
        await sql.query(
          "SELECT * FROM public." + name + "(" + params + ")",
          args,
        )
      ).rows;
    });
  const jobState = async (id) =>
    (
      await pg.query(
        "SELECT state,run_at::text FROM public.portal_stage_publication_queue WHERE id=$1",
        [id],
      )
    ).rows[0];
  const published = async (doc) =>
    (
      await pg.query(
        "SELECT revision::text FROM public.portal_stage_published WHERE document_id=$1",
        [doc],
      )
    ).rows[0]?.revision ?? null;
  const audit = async (doc, action) =>
    (
      await pg.query(
        "SELECT count(*)::int AS n FROM public.portal_stage_audit_events WHERE subject_id=$1 AND action=$2",
        [doc, action],
      )
    ).rows[0].n;
  const actor = 7600001,
    now = 1797930000000;
  const plan = async (doc, rev, at) =>
    (await select("portal_stage_queue_plan_v1", [doc, rev, at, actor, now]))[0]
      .portal_stage_queue_plan_v1;
  const cancel = async (doc, job, time) =>
    (await select("portal_stage_queue_cancel_v1", [doc, job, actor, time]))[0]
      .portal_stage_queue_cancel_v1;
  const transition = (doc, rev, time, action) =>
    select("portal_stage_new_draft_transition_v1", [
      doc,
      rev,
      actor,
      time,
      action,
    ]);
  const sweep = async (time, cap = 12) =>
    (await select("portal_stage_queue_sweep_v1", [time, cap]))[0];
  const docs = [];
  for (const n of [
    "due",
    "cancel",
    "stale",
    "withdraw",
    "delete",
    "neveroverdue",
  ]) {
    const d = await select("portal_stage_draft_create_v1", [
      "post",
      "portal-stage-post-queue-" + n,
      "Synthetic planned " + n,
      "Synthetic fixture body.",
      actor,
      now,
    ]);
    docs.push(Number(d[0].id));
  }
  const [due, manual, stale, withdraw, remove, future] = docs;

  for (const role of ["anon", "authenticated"]) {
    await assert.rejects(
      select(
        "portal_stage_queue_plan_v1",
        [due, 1, now + 60_000, actor, now],
        role,
      ),
      { code: "42501" },
    );
    await assert.rejects(
      select("portal_stage_queue_sweep_v1", [now + 60_000, 1], role),
      { code: "42501" },
    );
    await assert.rejects(
      pg.transaction(async (sql) => {
        await sql.exec("SET LOCAL ROLE " + role);
        return sql.query("SELECT * FROM public.portal_stage_publication_queue");
      }),
      { code: "42501" },
    );
  }
  await assert.rejects(
    select("portal_stage_queue_plan_v1", [due, 1, now + 60_000, 7600002, now]),
    { code: "P7101" },
  );
  await assert.rejects(plan(due, 1, now), { code: "22004" });
  await assert.rejects(plan(due, 1, now + 31_622_400_001), { code: "22004" });
  await assert.rejects(plan(due, 2, now + 60_000), { code: "P7102" });

  const jid = await plan(due, 1, now + 60_000);
  assert.equal(await plan(due, 1, now + 60_000), jid);
  assert.equal(await audit(due, "schedule.create"), 1);
  assert.deepEqual(await jobState(jid), {
    state: "queued",
    run_at: String(now + 60_000),
  });
  await pg.close();
  opened = false;
  pg = await PGlite.create(join(dir, "pgdata"));
  opened = true;
  assert.deepEqual(await jobState(jid), {
    state: "queued",
    run_at: String(now + 60_000),
  });
  assert.deepEqual(await sweep(now + 59_999), { done: 0, stale: 0 });
  assert.equal(await published(due), null);
  const sweepRace = await Promise.all([
    sweep(now + 60_000),
    sweep(now + 60_000),
  ]);
  assert.deepEqual(sweepRace.map((row) => row.done).sort(), [0, 1]);
  assert.equal(await published(due), "1");
  assert.equal(await audit(due, "publish"), 1);
  await assert.rejects(cancel(due, jid, now + 60_001), { code: "P7102" });

  const replaced = await plan(manual, 1, now + 120_000);
  const cancelled = await plan(manual, 1, now + 180_000);
  assert.notEqual(replaced, cancelled);
  assert.equal((await jobState(replaced)).state, "cancelled");
  await assert.rejects(cancel(due, cancelled, now + 65_000), { code: "P7101" });
  assert.equal(await cancel(manual, cancelled, now + 65_000), true);
  assert.equal(await cancel(manual, cancelled, now + 65_001), false);
  assert.equal(await audit(manual, "schedule.cancel"), 1);

  const staleId = await plan(stale, 1, now + 60_000);
  await select("portal_stage_draft_edit_v1", [
    stale,
    1,
    "portal-stage-post-queue-stale",
    "Synthetic changed title",
    "Synthetic updated body.",
    actor,
    now + 5_000,
  ]);
  const withdrawn = await plan(withdraw, 1, now + 60_000);
  await transition(withdraw, 1, now + 5_000, "withdraw");
  assert.equal((await jobState(withdrawn)).state, "cancelled");
  assert.equal(await audit(withdraw, "schedule.cancel"), 1);

  await transition(remove, 1, now + 3_000, "publish");
  const removeJob = await plan(remove, 1, now + 60_000);
  await pg.exec(
    "ALTER TABLE public.portal_stage_audit_events ADD CONSTRAINT synthetic_queue_reject_delete CHECK(action<>'draft.delete')",
  );
  await assert.rejects(transition(remove, 1, now + 5_000, "delete"), {
    code: "23514",
  });
  assert.equal((await jobState(removeJob)).state, "queued");
  assert.equal(await published(remove), "1");
  await pg.exec(
    "ALTER TABLE public.portal_stage_audit_events DROP CONSTRAINT synthetic_queue_reject_delete",
  );
  await transition(remove, 1, now + 5_000, "delete");
  assert.equal((await jobState(removeJob)).state, "cancelled");
  assert.equal(await published(remove), null);

  const later = await plan(future, 1, now + 600_000);
  assert.deepEqual(await sweep(now + 180_000), { done: 0, stale: 1 });
  assert.equal((await jobState(staleId)).state, "stale");
  assert.equal(await audit(stale, "schedule.stale"), 1);
  assert.equal((await jobState(later)).state, "queued");
  for (const doc of [manual, stale, withdraw, remove, future])
    assert.equal(await published(doc), null);
});
