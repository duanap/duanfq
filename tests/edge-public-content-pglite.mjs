// 只用 127.0.0.1 假 HTTPS Data API 合同桥 + 实际 PGlite 引擎；不是托管数据库验收。
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { makeEdgePublicContent } from "../apps/api/src/edge-public-content.ts";
import {
  makersPublicContent,
  publicContentRpc,
} from "../apps/api/src/makers-public-content.ts";

const [sdkEntry, pgEntry, migrationDdl] = process.argv.slice(2);
if (!sdkEntry || !pgEntry || !migrationDdl)
  throw new Error("需要已校验 SDK、PGlite 入口和演练 DDL 文件路径。");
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
  await db.exec(
    "CREATE SCHEMA portal_migration_v1; SET search_path TO portal_migration_v1, pg_catalog;",
  );
  await db.exec(await readFile(migrationDdl, "utf8"));
  await db.exec(
    await readFile(
      new URL(
        "../scripts/edge-lab/portal-public-read-rehearsal.sql",
        import.meta.url,
      ),
      "utf8",
    ),
  );
  await db.exec(`
    INSERT INTO portal_migration_v1.documents
      (id,kind,slug,title,markdown,revision,updated_at) VALUES
      (1,'post','alpha','甲','DRAFT_PRIVATE_ALPHA',2,100),
      (2,'post','beta','乙','DRAFT_PRIVATE_BETA',1,100),
      (3,'post','withdrawn','撤下','WITHDRAWN_PRIVATE',1,100);
    INSERT INTO portal_migration_v1.published
      (document_id,kind,slug,title,markdown,revision,published_at) VALUES
      (1,'post','alpha','甲','已发布初稿',1,100),
      (2,'post','beta','乙','只读公开稿',1,100);
  `);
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
    "真实 Makers SDK → 本机回环合同桥 → 实际 PostgreSQL WASM：同时间稳定分页、历史已发布正文、撤稿 404、非授权角色拒绝，通过。",
  );
} finally {
  if (server.listening) await new Promise((resolve) => server.close(resolve));
  await db.close();
}
