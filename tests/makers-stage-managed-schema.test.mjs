import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import {
  makersManagedStageDraftStatusSql,
  makersManagedStageDraftEditSql,
  makersManagedNewDraftTransitionSql,
  makersManagedStageSql,
  makersManagedStageWithdrawSql,
  makersManagedStageRestoreSql,
} from "../scripts/pg-migration/makers-stage-managed-schema.mjs";

const verified = process.env.PORTAL_PGLITE_MODULE;
assert.ok(verified);
const { PGlite } = await import(pathToFileURL(resolve(verified)).href);

test("托管预置 public 合同：不造 schema，六表均 RLS，普通角色拒绝，两类合成发布正确", async (t) => {
  const pg = await PGlite.create();
  t.after(() => pg.close());
  const { install, seed } = makersManagedStageSql();
  assert.ok(
    Buffer.byteLength(install) <= 10000 && Buffer.byteLength(seed) <= 10000,
  );
  assert.doesNotMatch(install, /CREATE\s+SCHEMA|SECURITY\s+DEFINER/i);
  await pg.exec(
    "CREATE ROLE service_role BYPASSRLS; CREATE ROLE anon; CREATE ROLE authenticated;",
  );
  const statusInstall = makersManagedStageDraftStatusSql();
  assert.ok(Buffer.byteLength(statusInstall) <= 10000);
  assert.doesNotMatch(
    statusInstall,
    /CREATE\s+SCHEMA|SECURITY\s+DEFINER|portal_migration_v1/i,
  );
  await assert.rejects(
    pg.exec(statusInstall),
    /missing isolated staging marker or schema/,
  );
  await assert.rejects(pg.exec(install), /staging marker missing/);
  await pg.exec(
    await readFile(
      new URL(
        "../scripts/pg-migration/makers-stage-probe-v1.sql",
        import.meta.url,
      ),
      "utf8",
    ),
  );
  await pg.exec(install);
  await assert.rejects(pg.exec(install), /installed objects are present/);
  const rls = await pg.query(
    "SELECT count(*)::int AS n FROM pg_catalog.pg_tables WHERE schemaname='public' AND tablename LIKE 'portal_stage%' AND rowsecurity",
  );
  assert.deepEqual(rls.rows, [{ n: 6 }]);
  await pg.exec(seed);
  await pg.exec(seed);
  await pg.exec(statusInstall);
  const withdrawalInstall = makersManagedStageWithdrawSql();
  assert.ok(Buffer.byteLength(withdrawalInstall) <= 10000);
  assert.doesNotMatch(
    withdrawalInstall,
    /CREATE\s+SCHEMA|SECURITY\s+DEFINER|portal_migration_v1/i,
  );
  await pg.exec(withdrawalInstall);
  const historyInstall = makersManagedStageRestoreSql();
  assert.ok(Buffer.byteLength(historyInstall) <= 10000);
  assert.doesNotMatch(
    historyInstall,
    /CREATE\s+SCHEMA|SECURITY\s+DEFINER|portal_migration_v1/i,
  );
  await pg.exec(historyInstall);
  const editInstall = makersManagedStageDraftEditSql();
  assert.ok(Buffer.byteLength(editInstall) <= 10000);
  assert.doesNotMatch(
    editInstall,
    /CREATE\s+SCHEMA|SECURITY\s+DEFINER|portal_migration_v1/i,
  );
  await pg.exec(editInstall);
  const nextInstall = makersManagedNewDraftTransitionSql();
  assert.ok(Buffer.byteLength(nextInstall) <= 10000);
  assert.doesNotMatch(
    nextInstall,
    /CREATE\s+SCHEMA|SECURITY\s+DEFINER|portal_migration_v1/i,
  );
  await pg.exec(nextInstall);
  const newTransition =
    "SELECT public.portal_stage_new_draft_transition_v1($1,$2,$3,$4,$5) AS ok";

  const readDraft = "SELECT * FROM public.portal_stage_draft_read_v1($1,$2)";
  const editDraft =
    "SELECT * FROM public.portal_stage_draft_edit_v1($1,$2,$3,$4,$5,$6,$7)";
  const createDraft =
    "SELECT * FROM public.portal_stage_draft_create_v1($1,$2,$3,$4,$5,$6)";
  const listDraft =
    "SELECT * FROM public.portal_stage_draft_list_v1($1,$2,$3,$4)";
  const history =
    "SELECT * FROM public.portal_stage_revision_history_v1($1,$2)";
  const restore =
    "SELECT * FROM public.portal_stage_restore_revision_v1($1,$2,$3,$4,$5)";
  const withdraw =
    "SELECT public.portal_stage_withdraw_document_v1($1,$2,$3,$4) AS ok";
  const status =
    "SELECT id, published_revision FROM public.portal_stage_draft_status_v1()";
  const out =
    "SELECT slug FROM public.portal_public_content_read_v1($1,NULL,10,0)";
  const write = "SELECT public.portal_publish_document_v1($1,$2,$3,$4) AS ok";
  for (const role of ["anon", "authenticated"]) {
    await pg.exec("SET ROLE " + role);
    await assert.rejects(
      pg.query("SELECT * FROM public.portal_stage_documents"),
      { code: "42501" },
    );
    await assert.rejects(pg.query(status), { code: "42501" });
    await assert.rejects(
      pg.query(newTransition, [7600101, 1, 7600001, 1788000003500, "publish"]),
      { code: "42501" },
    );
    await assert.rejects(pg.query(readDraft, [7600011, 7600001]), {
      code: "42501",
    });
    await assert.rejects(
      pg.query(editDraft, [
        7600011,
        1,
        "portal-stage-blog-first",
        "Synthetic draft",
        "Synthetic new body.",
        7600001,
        1788000003000,
      ]),
      { code: "42501" },
    );
    await assert.rejects(pg.query(history, [7600011, 7600001]), {
      code: "42501",
    });
    await assert.rejects(
      pg.query(restore, [7600011, 2, 1, 7600001, 1788000002500]),
      { code: "42501" },
    );
    await assert.rejects(
      pg.query(withdraw, [7600011, 1, 7600001, 1788000002000]),
      { code: "42501" },
    );
    await assert.rejects(pg.query(out, ["post"]), { code: "42501" });
    await assert.rejects(
      pg.query(write, [7600011, 1, 7600001, 1788000001000]),
      { code: "42501" },
    );
    await pg.exec("RESET ROLE");
  }
  await pg.exec("SET ROLE service_role");
  const revisions = async () =>
    (await pg.query(status)).rows.map((row) => row.published_revision);
  assert.deepEqual(await revisions(), [null, null]);
  for (const [id, kind, slug] of [
    [7600011, "post", "portal-stage-blog-first"],
    [7600012, "moment", "portal-stage-moment-first"],
  ]) {
    assert.deepEqual((await pg.query(out, [kind])).rows, []);
    const args = [id, 1, 7600001, 1788000001000];
    assert.equal((await pg.query(write, args)).rows[0].ok, true);
    assert.equal((await pg.query(write, args)).rows[0].ok, false);
    assert.deepEqual((await pg.query(out, [kind])).rows, [{ slug }]);
  }
  assert.deepEqual(await revisions(), ["1", "1"]);
  const args = [7600011, 1, 7600001, 1788000002000];
  await assert.rejects(
    pg.query(withdraw, [7600011, 1, 7600042, 1788000002000]),
    { code: "P7101" },
  );
  await assert.rejects(
    pg.query(withdraw, [7600039, 1, 7600001, 1788000002000]),
    { code: "P7101" },
  );
  assert.equal((await pg.query(withdraw, args)).rows[0].ok, true);
  assert.equal((await pg.query(withdraw, args)).rows[0].ok, false);
  assert.deepEqual(await revisions(), [null, "1"]);
  assert.equal((await pg.query(write, args)).rows[0].ok, true);
  assert.deepEqual(await revisions(), ["1", "1"]);
  await assert.rejects(
    pg.query(restore, [7600011, 2, 1, 7600042, 1788000002500]),
    { code: "P7101" },
  );
  await pg.query(
    "UPDATE public.portal_stage_documents SET revision=2 WHERE id=7600011",
  );
  const saved = await pg.query(
    restore,
    [7600011, 2, 1, 7600001, 1788000002500],
  );
  assert.equal(saved.rows[0].revision, "3");
  assert.equal(saved.rows[0].markdown, "Synthetic blog body v1.");
  await pg.exec(
    "INSERT INTO public.portal_stage_revisions SELECT 7600011,i,'portal-stage-blog-first','Synthetic history title','Synthetic private body',1788000000000 FROM generate_series(4,20) i",
  );
  const rows = (await pg.query(history, [7600011, 7600001])).rows;
  assert.deepEqual(
    rows.map((r) => r.revision),
    ["20", "19", "18", "17", "16", "15", "14", "13"],
  );
  assert.ok(
    rows.every(
      (r) => Object.keys(r).sort().join() === "created_at,revision,title",
    ),
  );
  assert.equal(
    (await pg.query(readDraft, [7600012, 7600001])).rows[0].revision,
    "1",
  );
  const edited = await pg.query(editDraft, [
    7600012,
    1,
    "portal-stage-moment-first",
    "Synthetic draft",
    "Synthetic new unchanged public body.",
    7600001,
    1788000003000,
  ]);
  assert.equal(edited.rows[0].revision, "2");
  const created = await pg.query(createDraft, [
    "post",
    "portal-stage-post-example",
    "Synthetic example",
    "Synthetic example body.",
    7600001,
    1788000003500,
  ]);
  assert.equal(created.rows[0].id, "7600101");
  const latestArgs = [7600101, 1, 7600001, 1788000003600];
  assert.equal(
    (await pg.query(newTransition, [...latestArgs, "publish"])).rows[0].ok,
    true,
  );
  assert.equal(
    (await pg.query(newTransition, [...latestArgs, "publish"])).rows[0].ok,
    false,
  );
  assert.equal(
    (await pg.query(out, ["post"])).rows.some(
      (row) => row.slug === "portal-stage-post-example",
    ),
    true,
  );
  assert.equal(
    (await pg.query(newTransition, [...latestArgs, "delete"])).rows[0].ok,
    true,
  );
  assert.equal(
    (await pg.query(out, ["post"])).rows.some(
      (row) => row.slug === "portal-stage-post-example",
    ),
    false,
  );
  const rowAfter = await pg.query(
    "SELECT revision::int AS revision, (deleted_at IS NOT NULL) AS deleted FROM public.portal_stage_documents WHERE id=7600101",
  );
  assert.deepEqual(rowAfter.rows, [{ revision: 2, deleted: true }]);

  assert.deepEqual(
    (await pg.query(listDraft, ["post", 0, 2, 7600001])).rows.map(
      (row) => row.id,
    ),
    ["7600011"],
  );
  assert.ok(
    !(await pg.query(listDraft, ["post", 0, 2, 7600001])).rows[0].markdown,
  );
  assert.deepEqual(await revisions(), ["1", "1"]);
});
