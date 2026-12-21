import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { makersStageSchemaUnit } from "../scripts/pg-migration/makers-stage-schema-unit.mjs";

const entry = process.env.PORTAL_PGLITE_MODULE;
assert.ok(entry, "必须使用独立验证的本机 PGlite 模块");
const { PGlite } = await import(pathToFileURL(resolve(entry)).href);
const sqlFixture = (name) => readFile(new URL("../scripts/pg-migration/" + name, import.meta.url), "utf8");
const read = "SELECT slug FROM public.portal_public_content_read_v1($1,NULL,10,0)";
const publish = "SELECT public.portal_publish_document_v1($1,$2,$3,$4) AS ok";

test("隔离库单事务建表与最小角色：匿名拒绝，两类合成内容由服务角色才可发布", async (t) => {
  const pg = await PGlite.create();
  t.after(() => pg.close());
  const ddl = makersStageSchemaUnit();
  assert.ok(Array.from(ddl).length < 10_000);
  assert.doesNotMatch(ddl, /^\s*(?:BEGIN;|COMMIT;)\s*$/m);
  await pg.exec("CREATE ROLE service_role; CREATE ROLE anon; CREATE ROLE authenticated;");
  await assert.rejects(pg.exec(ddl), /staging marker missing or schema occupied/);
  assert.equal((await pg.query("SELECT to_regnamespace('portal_migration_v1') AS s")).rows[0].s, null);
  await pg.exec(await sqlFixture("makers-stage-probe-v1.sql"));
  await pg.exec(ddl);
  await assert.rejects(pg.exec(ddl), /staging marker missing or schema occupied/);
  await pg.exec(await sqlFixture("makers-stage-synthetic-seed-v1.sql"));
  for (const role of ["anon", "authenticated"]) {
    await pg.exec("SET ROLE " + role);
    await assert.rejects(pg.query(read, ["post"]), { code: "42501" });
    await assert.rejects(pg.query(publish, [7600011, 1, 7600001, 1788000001000]), { code: "42501" });
    await pg.exec("RESET ROLE");
  }
  await pg.exec("SET ROLE service_role");
  assert.deepEqual((await pg.query(read, ["post"])).rows, []);
  assert.deepEqual((await pg.query(read, ["moment"])).rows, []);
  await assert.rejects(pg.query("SELECT * FROM portal_migration_v1.administrators"), { code: "42501" });
  for (const [id, kind, slug] of [
    [7600011, "post", "portal-stage-blog-first"],
    [7600012, "moment", "portal-stage-moment-first"],
  ]) {
    const args = [id, 1, 7600001, 1788000001000];
    assert.equal((await pg.query(publish, args)).rows[0].ok, true);
    assert.equal((await pg.query(publish, args)).rows[0].ok, false);
    assert.deepEqual((await pg.query(read, [kind])).rows, [{ slug }]);
  }
});
