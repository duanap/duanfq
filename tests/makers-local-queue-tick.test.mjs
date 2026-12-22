import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { test } from "node:test";
import {
  localQueueTick,
  localQueueTickPath,
} from "../scripts/edge-lab/local-queue-tick.mjs";
import { buildMakersStageAdmin } from "../scripts/build-makers-stage-admin.mjs";
import {
  makersManagedNewDraftTransitionSql,
  makersManagedStageDraftEditSql,
  makersManagedStageQueueSql,
  makersManagedStageSql,
} from "../scripts/pg-migration/makers-stage-managed-schema.mjs";

const loadSql = (file) =>
  readFile(new URL("../scripts/" + file, import.meta.url), "utf8");
test("本机 worker 到期消费默认关闭、授权、时钟、并发与幂等", async (t) => {
  assert.match(process.versions.node, /^20\./);
  const module = process.env.PORTAL_PGLITE_MODULE;
  assert.ok(module);
  const { PGlite } = await import(pathToFileURL(resolve(module)).href);
  const pg = await PGlite.create();
  t.after(() => pg.close());
  await pg.exec(
    "CREATE ROLE service_role BYPASSRLS; CREATE ROLE anon; CREATE ROLE authenticated; " +
      "CREATE ROLE portal_local_queue_worker NOLOGIN;",
  );
  const localRole = await loadSql("edge-lab/portal-local-worker-tick-v1.sql");
  await assert.rejects(
    pg.exec(localRole),
    /missing isolated queue worker fixtures/,
  );
  await pg.exec("ROLLBACK");
  await pg.exec(await loadSql("pg-migration/makers-stage-probe-v1.sql"));
  const fixture = makersManagedStageSql();
  await pg.exec(fixture.install);
  await pg.exec(fixture.seed);
  for (const sql of [
    makersManagedStageDraftEditSql(),
    makersManagedNewDraftTransitionSql(),
    makersManagedStageQueueSql(),
    localRole,
  ])
    await pg.exec(sql);

  const query = (role, statement, args = []) =>
    pg.transaction(async (tx) => {
      await tx.exec("SET LOCAL ROLE " + role);
      return tx.query(statement, args);
    });
  const raw = "SELECT * FROM public.portal_local_queue_tick_v1($1,$2)";
  for (const role of ["anon", "authenticated", "service_role"])
    await assert.rejects(query(role, raw, [1797930000000, 3]), {
      code: "42501",
    });
  await assert.rejects(
    query(
      "portal_local_queue_worker",
      "SELECT * FROM public.portal_stage_queue_sweep_v1(1797930000000,3)",
    ),
    { code: "42501" },
  );
  await assert.rejects(
    query(
      "portal_local_queue_worker",
      "SELECT * FROM public.portal_stage_publication_queue",
    ),
    { code: "42501" },
  );

  const start = 1797930000000;
  const ids = [];
  for (const name of ["due", "stale", "future", "cancelled"]) {
    const result = await query(
      "service_role",
      "SELECT * FROM public.portal_stage_draft_create_v1($1,$2,$3,$4,$5,$6)",
      [
        "post",
        "portal-stage-post-worker-" + name,
        "Synthetic worker " + name,
        "Synthetic draft body.",
        7600001,
        start,
      ],
    );
    ids.push(Number(result.rows[0].id));
  }
  const [due, stale, future, cancelled] = ids;
  const end = start + 60000;
  const jobs = [];
  for (const doc of ids) {
    const planned = await query(
      "service_role",
      "SELECT public.portal_stage_queue_plan_v1($1,1,$2,7600001,$3)::int id",
      [doc, doc === future ? end + 60000 : end, start],
    );
    jobs.push(planned.rows[0].id);
  }
  await pg.query(
    "UPDATE public.portal_stage_documents SET revision=2 WHERE id=$1",
    [stale],
  );
  await query(
    "service_role",
    "SELECT public.portal_stage_queue_cancel_v1($1,$2,7600001,$3)",
    [cancelled, jobs[3], end - 1],
  );

  let handler;
  const server = createServer(async (req, res) => {
    try {
      const headers = new Headers(req.headers);
      const body =
        headers.has("transfer-encoding") ||
        Number(headers.get("content-length")) > 0
          ? req
          : null;
      const reply = await handler({
        url: origin + req.url,
        method: req.method,
        headers,
        body,
      });
      res
        .writeHead(reply.status, Object.fromEntries(reply.headers))
        .end(await reply.text());
    } catch {
      res.writeHead(500).end();
    }
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  t.after(
    () =>
      new Promise((done) => {
        server.close(done);
        server.closeAllConnections();
      }),
  );
  const origin = "http://127.0.0.1:" + server.address().port;
  const token = randomBytes(32).toString("base64url");
  const authorized = { authorization: "Bearer " + token };
  const call = ({
    method = "POST",
    headers = authorized,
    suffix = "",
    body,
  } = {}) =>
    fetch(origin + localQueueTickPath + suffix, { method, headers, body });
  const result = async (reply, status) => {
    assert.equal(reply.status, status, await reply.clone().text());
    assert.equal(reply.headers.get("cache-control"), "private, no-store");
    return (await reply.json()).data;
  };
  let clock = end - 1;
  let consumed = 0;
  const config = {
    enabled: true,
    origin,
    token,
    limit: 3,
    now: () => clock,
    async consume({ at, limit }) {
      consumed++;
      assert.equal(at, clock);
      assert.equal(limit, 3);
      return (await query("portal_local_queue_worker", raw, [at, limit]))
        .rows[0];
    },
  };

  for (const invalid of [
    {},
    { ...config, enabled: false },
    { ...config, token: "" },
    { ...config, origin: "https://synthetic.example.test" },
    { ...config, limit: 13 },
  ]) {
    handler = localQueueTick(invalid);
    await result(await call(), 404);
  }
  handler = localQueueTick(config);
  await result(await call({ headers: {} }), 401);
  await result(
    await call({ headers: { authorization: "Bearer " + "A".repeat(43) } }),
    401,
  );
  await result(await call({ headers: { ...authorized, origin } }), 403);
  await result(await call({ method: "GET" }), 405);
  await result(await call({ suffix: "?now=1797939999999" }), 400);
  await result(await call({ body: JSON.stringify({ limit: 99 }) }), 400);
  assert.equal(consumed, 0);

  assert.deepEqual(await result(await call(), 200), { done: 0, stale: 0 });
  const published = async () =>
    (
      await pg.query(
        "SELECT document_id::int AS id FROM public.portal_stage_published ORDER BY document_id",
      )
    ).rows;
  assert.deepEqual(await published(), []);
  clock = end;
  assert.deepEqual(await published(), []); // 推进测试时钟本身不会运行队列。
  const simultaneous = await Promise.all(
    Array.from({ length: 4 }, () => call()),
  );
  const ticks = await Promise.all(
    simultaneous.map((reply) => result(reply, 200)),
  );
  assert.equal(
    ticks.reduce((sum, data) => sum + data.done, 0),
    1,
  );
  assert.equal(
    ticks.reduce((sum, data) => sum + data.stale, 0),
    1,
  );
  assert.deepEqual(await result(await call(), 200), { done: 0, stale: 0 });
  assert.deepEqual(await published(), [{ id: due }]);
  const states = (
    await pg.query(
      "SELECT state FROM public.portal_stage_publication_queue ORDER BY id",
    )
  ).rows.map((row) => row.state);
  assert.deepEqual(states, ["done", "stale", "queued", "cancelled"]);
  assert.equal(
    (
      await pg.query(
        "SELECT count(*)::int AS n FROM public.portal_stage_publication_events WHERE document_id=$1 AND action='publish'",
        [due],
      )
    ).rows[0].n,
    1,
  );

  handler = localQueueTick({
    ...config,
    consume: async () => {
      throw new Error("private internal issue");
    },
  });
  const unavailable = await call();
  assert.equal(unavailable.status, 503);
  assert.doesNotMatch(await unavailable.text(), /private internal issue/);
  handler = localQueueTick({
    ...config,
    consume: async () => ({ done: 4, stale: 0 }),
  });
  await result(await call(), 503);
  assert.deepEqual(await published(), [{ id: due }]);
  // 本机触发模块不在现有 Cloud 工件清单。
  const artifact = await buildMakersStageAdmin();
  assert.ok(
    artifact.files.every((file) => !/queue-tick|local-worker/.test(file.path)),
  );
  t.after(async () => {
    const { realpath, rm } = await import("node:fs/promises");
    const { tmpdir } = await import("node:os");
    const { basename, dirname } = await import("node:path");
    const target = await realpath(artifact.out);
    assert.equal(dirname(target), await realpath(tmpdir()));
    assert.match(basename(target), /^duanfq-stage-admin-preview-/);
    await rm(target, { recursive: true, force: true });
  });
});
