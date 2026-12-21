import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { schema, tables } from "../scripts/pg-migration/layout-v1.mjs";
import { importRehearsal } from "../scripts/pg-migration/rehearsal.mjs";
import { buildSnapshot } from "../scripts/pg-migration/snapshot.mjs";

const local = process.env.PORTAL_PGLITE_MODULE;
assert.ok(local, "必须明确指定本机已核实的 PGlite 模块");
const { PGlite } = await import(pathToFileURL(resolve(local)).href);
const signature =
  "public.portal_publish_document_v1(bigint,bigint,bigint,bigint)";
const inner = schema + ".publish_document_v1(bigint,bigint,bigint,bigint)";
const call = (sql, args = [1, 1, 7, 1700000000000]) =>
  sql.query(
    "SELECT public.portal_publish_document_v1(p_id => $1, p_now => $4, p_actor => $3, p_expected_revision => $2) AS applied",
    args,
  );

test("真实 PostgreSQL 验证 Makers RPC 公开名称不提权，发布与日志单事务", async (t) => {
  const pg = await PGlite.create();
  t.after(() => pg.close());
  const rows = Object.fromEntries(tables.map(({ name }) => [name, []]));
  rows.administrators.push({ id: 7, username: "synthetic-only" });
  const content = {
    slug: "isolated-post",
    title: "合成稿",
    markdown: "仅本机数据",
    revision: 1,
  };
  rows.documents.push({
    ...content,
    id: 1,
    kind: "post",
    updated_at: 1700000000000,
    deleted_at: null,
  });
  rows.revisions.push({
    ...content,
    document_id: 1,
    created_at: 1700000000000,
  });
  await importRehearsal(pg, buildSnapshot(rows));
  for (const file of ["publish-rpc-v1.sql", "makers-publish-rpc-v1.sql"])
    await pg.exec(
      readFileSync(
        new URL("../scripts/pg-migration/" + file, import.meta.url),
        "utf8",
      ),
    );
  const flags = await pg.query(
    "SELECT proargnames,prosecdef FROM pg_proc WHERE oid=$1::regprocedure",
    [signature],
  );
  assert.deepEqual(flags.rows, [
    {
      proargnames: ["p_id", "p_expected_revision", "p_actor", "p_now"],
      prosecdef: false,
    },
  ]);

  await pg.exec(
    "CREATE ROLE fixture_ordinary; CREATE ROLE fixture_approved; GRANT USAGE ON SCHEMA public TO fixture_ordinary,fixture_approved;",
  );
  await pg.exec("SET ROLE fixture_ordinary;");
  assert.equal(
    (
      await pg.query(
        "SELECT has_function_privilege(current_user,$1,'EXECUTE') AS granted",
        [signature],
      )
    ).rows[0].granted,
    false,
  );
  await assert.rejects(call(pg), { code: "42501" });
  await pg.exec(
    "RESET ROLE; GRANT EXECUTE ON FUNCTION " +
      signature +
      " TO fixture_approved; SET ROLE fixture_approved;",
  );
  await assert.rejects(call(pg), { code: "42501" });
  await pg.exec(
    "RESET ROLE; GRANT USAGE ON SCHEMA " +
      schema +
      " TO fixture_approved; GRANT EXECUTE ON FUNCTION " +
      inner +
      " TO fixture_approved; SET ROLE fixture_approved;",
  );
  await assert.rejects(call(pg), { code: "42501" });

  await pg.exec(
    "RESET ROLE; GRANT SELECT ON " +
      schema +
      ".documents," +
      schema +
      ".published," +
      schema +
      ".publication_events," +
      schema +
      ".audit_events TO fixture_approved;" +
      " GRANT UPDATE(revision) ON " +
      schema +
      ".documents TO fixture_approved;" +
      " GRANT UPDATE ON " +
      schema +
      ".published TO fixture_approved;" +
      " GRANT INSERT ON " +
      schema +
      ".published," +
      schema +
      ".publication_events," +
      schema +
      ".audit_events TO fixture_approved; SET ROLE fixture_approved;",
  );

  const counts = async () =>
    (
      await pg.query(
        "SELECT " +
          ["published", "publication_events", "audit_events"]
            .map(
              (name) =>
                "(SELECT count(*)::int FROM " +
                schema +
                "." +
                name +
                ") AS " +
                name,
            )
            .join(","),
      )
    ).rows[0];
  const empty = { published: 0, publication_events: 0, audit_events: 0 };
  await assert.rejects(call(pg, [2, 1, 7, 1700000000000]), { code: "P7101" });
  await assert.rejects(call(pg, [1, 2, 7, 1700000000000]), { code: "P7102" });
  await assert.rejects(call(pg, [1, 1, 99, 1700000000000]), { code: "23503" });
  assert.deepEqual(await counts(), empty);
  await assert.rejects(
    pg.transaction(async (sql) => {
      assert.deepEqual((await call(sql)).rows, [{ applied: true }]);
      await sql.query("SELECT 1/0");
    }),
    { code: "22012" },
  );
  assert.deepEqual(await counts(), empty);
  assert.deepEqual((await call(pg)).rows, [{ applied: true }]);
  assert.deepEqual((await call(pg)).rows, [{ applied: false }]);
  assert.deepEqual(await counts(), {
    published: 1,
    publication_events: 1,
    audit_events: 1,
  });
});
