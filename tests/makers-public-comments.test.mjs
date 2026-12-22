import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { test } from "node:test";
import { createCloudPublicEntry } from "../apps/api/src/edge-cloud-public-entry.ts";

const module = process.env.PORTAL_PGLITE_MODULE;
assert.ok(module);
const { PGlite } = await import(pathToFileURL(resolve(module)).href);
const path = "/api/v1/comments/post/one";
const serverPath = "https://portal-example.test";
const input = (file) => readFile(new URL(file, import.meta.url), "utf8");
test("匿名只读评论仅限已发布已审核，断开管理员连接，隐藏母评论和联系方式", async (t) => {
  const pg = await PGlite.create();
  t.after(() => pg.close());
  await pg.exec(
    "CREATE ROLE anon; CREATE ROLE authenticated; CREATE SCHEMA portal_migration_v1",
  );
  await pg.exec("SET search_path=portal_migration_v1,pg_catalog");
  await pg.exec(await input("../scripts/pg-migration/postgres-v1.sql"));
  await pg.exec(
    await input("../scripts/edge-lab/portal-public-comments-read-v1.sql"),
  );
  await pg.exec(`
    INSERT INTO documents(id,kind,slug,title,markdown,updated_at) VALUES
      (1,'post','one','Synthetic public','Synthetic body.',15),
      (2,'post','draft','Synthetic draft','Synthetic draft body.',17),
      (3,'moment','empty','Synthetic public moment','Synthetic body.',18);
    INSERT INTO published SELECT id,kind,slug,title,markdown,revision,updated_at FROM documents WHERE id IN (1,3);
    INSERT INTO comments(id,document_id,parent_id,nickname,text,contact,state,pinned,administrator,created_at) VALUES
      (1,1,NULL,'Synthetic visible','Synthetic first','hidden-control@example.test','approved',0,1,16),
      (2,1,NULL,'Synthetic hidden','never-visible','never-visible@example.test','hidden',0,0,17),
      (3,1,2,'Synthetic reply','Synthetic public reply','reply-private@example.test','approved',1,0,18),
      (4,1,1,'Synthetic legitimate','Synthetic answer',NULL,'approved',0,0,19),
      (5,2,NULL,'Synthetic draft comment','must-not-leak',NULL,'approved',0,0,20),
      (6,1,NULL,'Synthetic pending','not-reviewed','pending@example.test','pending',1,1,21),
      (7,3,NULL,'Synthetic other','Synthetic other topic',NULL,'hidden',0,0,22);
    RESET search_path;
  `);
  const anon = (statement, args = []) =>
    pg.transaction(async (sql) => {
      await sql.exec("SET LOCAL ROLE anon");
      return sql.query(statement, args);
    });
  const anonymousQueries = [];
  const reader = {
    async rpc(name, args) {
      anonymousQueries.push(name);
      const rows = await anon(
        "SELECT * FROM public.portal_public_approved_comments_v1($1,$2,$3,$4)",
        [args.p_kind, args.p_slug, args.p_limit, args.p_offset],
      );
      return { data: rows.rows, error: null };
    },
  };
  let privilegedAccess = 0;
  const privilegedFactory = () => {
    privilegedAccess++;
    throw new Error("should never be used");
  };
  const entry = createCloudPublicEntry(privilegedFactory, () => "contract-id", {
    anonymousComments: reader,
  });
  const get = (suffix = path, params = {}) =>
    entry({
      request: new Request(serverPath + suffix, params),
      env: {
        DUANFQ_PG_URL: "https://database.invalid",
        DUANFQ_PG_SECRET_KEY: "sensitive-placeholder",
      },
    });
  const defaultClosed = createCloudPublicEntry(
    privilegedFactory,
    () => "contract-id",
  );
  assert.equal(
    (await defaultClosed({ request: new Request(serverPath + path) })).status,
    404,
  );

  const request = await get(path + "?page=1&limit=2", {
    headers: {
      Cookie: "visitor=must-not-forward",
      Authorization: "Bearer private",
    },
  });
  assert.equal(request.status, 200);
  assert.equal(request.headers.get("cache-control"), "private, no-store");
  const body = await request.json();
  assert.equal(body.canComment, false);
  assert.deepEqual(body.pagination, { page: 1, limit: 2, hasMore: true });
  assert.deepEqual(
    body.data.map((row) => [row.id, row.parentId]),
    [
      [3, null],
      [4, 1],
    ],
  );
  assert.ok(
    body.data.every(
      (row) =>
        Object.keys(row).sort().join() ===
        "byAdministrator,createdAt,id,nickname,parentId,pinned,text",
    ),
  );
  assert.doesNotMatch(
    JSON.stringify(body),
    /private|hidden-control|pending@|never-visible|digest|moderated/i,
  );
  const next = await (await get(path + "?page=2&limit=2")).json();
  assert.deepEqual(
    next.data.map((row) => row.id),
    [1],
  );
  assert.equal(next.pagination.hasMore, false);
  assert.deepEqual(
    (await (await get("/api/v1/comments/moment/empty")).json()).data,
    [],
  );
  assert.equal((await get("/api/v1/comments/post/draft")).status, 404);
  assert.equal((await get(path + "?page=1&page=2")).status, 400);
  assert.equal((await get(path + "?limit=31")).status, 400);
  assert.equal(
    (await get(path, { method: "POST", body: "should not send" })).status,
    405,
  );
  assert.equal(
    (await get(path, { method: "PUT", body: "should not send" })).status,
    405,
  );
  assert.equal(privilegedAccess, 0);
  assert.equal(anonymousQueries.length, 4);
  await assert.rejects(
    anon("SELECT contact FROM portal_migration_v1.comments"),
    { code: "42501" },
  );
  await assert.rejects(
    anon("SELECT contact FROM public.portal_approved_comments_v1"),
    { code: "42703" },
  );
  await assert.rejects(
    anon("UPDATE public.portal_approved_comments_v1 SET text='forbidden'"),
    { code: "55000" },
  );
  await assert.rejects(
    anon("UPDATE portal_migration_v1.comments SET text='forbidden'"),
    { code: "42501" },
  );
  assert.deepEqual(
    (
      await pg.query(
        "SELECT has_table_privilege('anon','public.portal_approved_comments_v1','UPDATE') AS can_write",
      )
    ).rows,
    [{ can_write: false }],
  );
  await pg.query(
    "DELETE FROM portal_migration_v1.published WHERE document_id=1",
  );
  assert.equal((await get()).status, 404);
});
