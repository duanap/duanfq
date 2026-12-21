import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { schema, tables } from "../scripts/pg-migration/layout-v1.mjs";
import { importRehearsal } from "../scripts/pg-migration/rehearsal.mjs";
import { buildSnapshot } from "../scripts/pg-migration/snapshot.mjs";

const entry = process.env.PORTAL_PGLITE_MODULE;
assert.ok(entry);
const { PGlite } = await import(pathToFileURL(resolve(entry)).href);
const seedFile = "../scripts/pg-migration/makers-stage-synthetic-seed-v1.sql";
const readSql = (path) => readFile(new URL(path, import.meta.url), "utf8");
const fixture = ["portal-stage-blog-first", "portal-stage-moment-first"];

test("本机固定草稿：隔离探针、拒绝覆盖、幂等准备和实际发布对照", async (t) => {
  const pg = await PGlite.create();
  t.after(() => pg.close());
  await importRehearsal(
    pg,
    buildSnapshot(Object.fromEntries(tables.map(({ name }) => [name, []]))),
  );
  const seed = await readSql(seedFile);
  assert.ok(Array.from(seed).length < 10000);
  assert.doesNotMatch(seed, /^(BEGIN;|COMMIT;)$/m);
  await assert.rejects(pg.exec(seed), /missing isolated staging marker/);
  await pg.exec(
    "CREATE FUNCTION public.portal_stage_probe_v1() RETURNS TABLE(marker text) LANGUAGE sql AS $$ SELECT 'not-stage'::text $$",
  );
  await assert.rejects(pg.exec(seed), /unexpected isolated staging marker/);
  await pg.exec(
    "DROP FUNCTION public.portal_stage_probe_v1(); CREATE ROLE service_role; CREATE ROLE anon; CREATE ROLE authenticated;",
  );
  await pg.exec(
    await readSql("../scripts/pg-migration/makers-stage-probe-v1.sql"),
  );
  await pg.exec(
    "INSERT INTO " +
      schema +
      ".documents(id,kind,slug,title,markdown,updated_at) VALUES(7600012,'moment','other-item','Existing test row','Keep it',1)",
  );
  await assert.rejects(
    pg.exec(seed),
    /synthetic draft identity or content conflict/,
  );
  assert.deepEqual(
    (await pg.query("SELECT slug FROM " + schema + ".documents")).rows,
    [{ slug: "other-item" }],
  );
  assert.equal(
    (
      await pg.query(
        "SELECT count(*)::int AS n FROM " + schema + ".administrators",
      )
    ).rows[0].n,
    0,
  );
  await pg.exec("DELETE FROM " + schema + ".documents WHERE id=7600012");
  await pg.exec(seed);
  await pg.exec(seed);
  assert.deepEqual(
    (
      await pg.query("SELECT slug FROM " + schema + ".documents ORDER BY id")
    ).rows.map((r) => r.slug),
    fixture,
  );
  assert.equal(
    (await pg.query("SELECT count(*)::int AS n FROM " + schema + ".revisions"))
      .rows[0].n,
    2,
  );
  for (const name of ["publish-rpc-v1.sql", "makers-publish-rpc-v1.sql"])
    await pg.exec(await readSql("../scripts/pg-migration/" + name));
  await pg.exec(
    await readSql("../scripts/edge-lab/portal-public-read-rehearsal.sql"),
  );
  await pg.exec(
    "GRANT USAGE ON SCHEMA public," +
      schema +
      " TO anon; GRANT SELECT ON " +
      schema +
      ".published TO anon; GRANT EXECUTE ON FUNCTION public.portal_public_content_read_v1(TEXT,TEXT,INTEGER,INTEGER) TO anon;",
  );
  const read = () =>
    pg.query(
      "SELECT slug FROM public.portal_public_content_read_v1('post',NULL,10,0) UNION ALL SELECT slug FROM public.portal_public_content_read_v1('moment',NULL,10,0)",
    );
  await pg.exec("SET ROLE anon");
  assert.deepEqual((await read()).rows, []);
  await assert.rejects(
    pg.query(
      "SELECT public.portal_publish_document_v1(7600011,1,7600001,1788000001000)",
    ),
    { code: "42501" },
  );
  await pg.exec("RESET ROLE");
  for (const id of [7600011, 7600012]) {
    const args = [id, 1, 7600001, 1788000001000];
    const publish = () =>
      pg.query(
        "SELECT public.portal_publish_document_v1($1,$2,$3,$4) AS applied",
        args,
      );
    assert.equal((await publish()).rows[0].applied, true);
    assert.equal((await publish()).rows[0].applied, false);
  }
  await pg.exec(seed);
  await pg.exec("SET ROLE anon");
  assert.deepEqual(
    (await read()).rows.map((r) => r.slug),
    fixture,
  );
});
