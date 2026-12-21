// 只用 127.0.0.1 模拟 Data API HTTP 协议的合同桥 + 实际 PGlite 引擎；不是托管数据库验收。
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openStore } from "../apps/api/src/db.ts";
import { exportSqliteV5 } from "../scripts/pg-migration/snapshot.mjs";
import { importRehearsal } from "../scripts/pg-migration/rehearsal.mjs";
import { pathToFileURL } from "node:url";
import { makeEdgePublicContent } from "../apps/api/src/edge-public-content.ts";
import {
  makersPublicContent,
  publicContentRpc,
} from "../apps/api/src/makers-public-content.ts";

const [sdkEntry, pgEntry] = process.argv.slice(2);
if (!sdkEntry || !pgEntry)
  throw new Error("需要已校验 SDK 与 PGlite 的本地入口。");
const { createClient } = await import(pathToFileURL(sdkEntry).href);
const { PGlite } = await import(pathToFileURL(pgEntry).href);
const db = new PGlite();
let bridgeCalls = 0;
let callbacks = 0;
const server = createServer(async (req, res) => {
  try {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const payload = JSON.parse(Buffer.concat(chunks).toString());
    assert.equal(req.method, "POST");
    assert.ok(
      new URL(req.url, "http://127.0.0.1").pathname.endsWith(
        "/rpc/" + publicContentRpc,
      ),
    );
    const { p_kind, p_slug, p_limit, p_offset } = payload;
    bridgeCalls++;
    const { rows } = await db.query(
      "SELECT * FROM public.portal_public_content_read_v1($1, $2, $3, $4)",
      [p_kind, p_slug, p_limit, p_offset],
    );
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify(rows));
  } catch {
    res.writeHead(500, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ code: "LAB_FAILURE" }));
  }
});
try {
  const storage = await mkdtemp(join(tmpdir(), "portal-sdk-pg-"));
  const sqliteFile = join(storage, "only-synthetic.sqlite");
  const original = openStore(sqliteFile);
  try {
    const owner = original.createFirstAdmin(
      "test-owner",
      "SYNTHETIC_NEVER_COPY",
    );
    const input = (slug, title, markdown) => ({
      kind: "post",
      slug,
      title,
      markdown,
    });
    const alpha = original.createDraft(
      input("alpha", "甲", "已发布初稿"),
      owner,
      99,
    );
    original.publish(alpha.id, alpha.revision, owner, 100);
    original.updateDraft(
      alpha.id,
      alpha.revision,
      input("alpha", "甲", "DRAFT_PRIVATE_ALPHA"),
      owner,
      101,
    );
    const beta = original.createDraft(
      input("beta", "乙", "只读公开稿"),
      owner,
      99,
    );
    original.publish(beta.id, beta.revision, owner, 100);
    const removed = original.createDraft(
      input("withdrawn", "撤下", "WITHDRAWN_PRIVATE"),
      owner,
      99,
    );
    original.publish(removed.id, removed.revision, owner, 100);
    original.deleteDraft(removed.id, removed.revision, owner, 102);
    const snapshot = exportSqliteV5(sqliteFile);
    assert.doesNotMatch(JSON.stringify(snapshot), /SYNTHETIC_NEVER_COPY/);
    assert.equal((await importRehearsal(db, snapshot)).status, "imported");
    assert.equal(exportSqliteV5(sqliteFile).sha256, snapshot.sha256);
  } finally {
    original.close();
    await rm(storage, { recursive: true, force: true });
  }
  await db.exec(
    await readFile(
      new URL(
        "../scripts/edge-lab/portal-public-read-rehearsal.sql",
        import.meta.url,
      ),
      "utf8",
    ),
  );
  assert.equal(
    (
      await db.query(
        "SELECT setting FROM pg_settings WHERE name='server_version'",
      )
    ).rows.length,
    1,
  );
  const permissions = await db.query(`
     SELECT security_type FROM information_schema.routines
     WHERE routine_schema='public' AND routine_name='portal_public_content_read_v1'
  `);
  assert.deepEqual(permissions.rows, [{ security_type: "INVOKER" }]);
  await db.exec("CREATE ROLE portal_lab_guest; SET ROLE portal_lab_guest");
  await assert.rejects(
    () =>
      db.query(
        "SELECT * FROM public.portal_public_content_read_v1('post', NULL, 2, 0)",
      ),
    /permission denied/,
  );
  await db.exec("RESET ROLE");
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  const client = createClient(
    "http://127.0.0.1:" + port,
    "local-contract-not-a-secret",
  );
  const edge = makeEdgePublicContent(
    makersPublicContent(client),
    () => "test-" + ++callbacks,
  );
  const url = "http://127.0.0.1/api/v1/content";
  const list = await edge(new Request(url + "?kind=post&limit=1"));
  assert.equal(list.status, 200);
  assert.deepEqual(await list.json(), {
    data: [
      {
        id: 2,
        kind: "post",
        slug: "beta",
        title: "乙",
        markdown: "只读公开稿",
        revision: 1,
        publishedAt: 100,
      },
    ],
    pagination: { page: 1, limit: 1, hasMore: true },
  });
  const before = await edge(new Request(url + "/post/alpha"));
  assert.equal(before.status, 200);
  assert.doesNotMatch(await before.text(), /PRIVATE/);
  assert.equal((await edge(new Request(url + "/post/withdrawn"))).status, 404);
  await db.query(
    "DELETE FROM portal_migration_v1.published WHERE document_id=$1",
    [1],
  );
  assert.equal((await edge(new Request(url + "/post/alpha"))).status, 404);
  assert.equal(bridgeCalls, 4);
  console.log(
    "真实 SQLite → 版本化迁移 → PostgreSQL WASM → 真 Makers SDK 本机回环合同：同时间稳定分页、历史已发布正文、撤稿 404、非授权角色拒绝，通过。",
  );
} finally {
  if (server.listening) await new Promise((resolve) => server.close(resolve));
  await db.close();
}
