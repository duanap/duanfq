import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { openStore } from "../apps/api/src/db.ts";
import { importRehearsal } from "../scripts/pg-migration/rehearsal.mjs";
import { exportSqliteV5 } from "../scripts/pg-migration/snapshot.mjs";
import { rehearsalConsoleUnits } from "../scripts/pg-migration/makers-local-console-units.mjs";

const entry = process.env.PORTAL_PGLITE_MODULE;
assert.ok(entry, "需要明确指定已验证的本机 PGlite 模块");
const { PGlite } = await import(pathToFileURL(resolve(entry)).href);
const time = 1788000000000;
const forms = ["post", "moment"];
const pub = "public.portal_publish_document_v1(BIGINT,BIGINT,BIGINT,BIGINT)";
const read = "public.portal_public_content_read_v1(TEXT,TEXT,INTEGER,INTEGER)";
const n = "portal_migration_v1";

test("合成博客与朋友圈：SQLite→PG→Makers 命名发布→受限公开读取", async (t) => {
  const folder = await mkdtemp(join(tmpdir(), "duanfq-synthetic-cms-"));
  const store = openStore(join(folder, "fixture.sqlite"));
  const pg = await PGlite.create();
  t.after(async () => {
    await pg.close();
    store.close();
    await rm(folder, { recursive: true, force: true });
  });
  const admin = store.createFirstAdmin(
    "synthetic",
    "SYNTHETIC_HASH_NEVER_EXPORT",
  );
  const docs = forms.map((kind) => {
    const input = (slug, markdown) => ({ kind, slug, title: slug, markdown });
    const original = store.createDraft(
      input("published-" + kind, "合成已公开 1 " + kind),
      admin,
      time,
    );
    store.publish(original.id, 1, admin, time);
    store.updateDraft(
      original.id,
      1,
      input(original.slug, "合成草稿 2 " + kind),
      admin,
      time,
    );
    store.createDraft(
      input("private-" + kind, "HIDDEN_DRAFT_ONLY_" + kind),
      admin,
      time,
    );
    return original;
  });
  const snap = exportSqliteV5(join(folder, "fixture.sqlite"));
  assert.doesNotMatch(JSON.stringify(snap), /SYNTHETIC_HASH_NEVER_EXPORT/);
  await importRehearsal(pg, snap);
  const units = rehearsalConsoleUnits();
  assert.equal(units.length, 2);
  for (const { statement } of units) {
    assert.ok(Array.from(statement).length <= 10000);
    assert.match(statement, /^DO \$portal_unit\$/);
    assert.doesNotMatch(statement, /^(BEGIN;|COMMIT;)$/m);
    await pg.exec(statement);
  }
  await pg.exec(
    await readFile(
      new URL(
        "../scripts/edge-lab/portal-public-read-rehearsal.sql",
        import.meta.url,
      ),
      "utf8",
    ),
  );
  await pg.exec(
    "CREATE ROLE fixture_anon; CREATE ROLE fixture_user; CREATE ROLE fixture_publisher;" +
      " GRANT USAGE ON SCHEMA public," +
      n +
      " TO fixture_anon,fixture_user,fixture_publisher;" +
      " GRANT EXECUTE ON FUNCTION " +
      read +
      " TO fixture_anon,fixture_user;" +
      " GRANT SELECT ON " +
      n +
      ".published TO fixture_anon,fixture_user;" +
      " GRANT EXECUTE ON FUNCTION " +
      pub +
      "," +
      n +
      ".publish_document_v1(BIGINT,BIGINT,BIGINT,BIGINT) TO fixture_publisher;" +
      " GRANT SELECT ON " +
      n +
      ".documents," +
      n +
      ".published," +
      n +
      ".publication_events," +
      n +
      ".audit_events TO fixture_publisher;" +
      " GRANT UPDATE(revision) ON " +
      n +
      ".documents TO fixture_publisher;" +
      " GRANT UPDATE ON " +
      n +
      ".published TO fixture_publisher;" +
      " GRANT INSERT ON " +
      n +
      ".published," +
      n +
      ".publication_events," +
      n +
      ".audit_events TO fixture_publisher;",
  );
  const apply = (sql, doc, by = admin) =>
    sql.query(
      "SELECT public.portal_publish_document_v1(p_id=>$1,p_expected_revision=>2,p_actor=>$2,p_now=>$3) AS applied",
      [doc.id, by, time + 200],
    );
  const checkPublic = async (publishedRev) => {
    for (const role of ["fixture_anon", "fixture_user"]) {
      await pg.exec("SET ROLE " + role);
      try {
        await assert.rejects(apply(pg, docs[0]), { code: "42501" });
        await assert.rejects(
          pg.query("SELECT markdown FROM " + n + ".documents"),
          { code: "42501" },
        );
        await assert.rejects(
          pg.query("UPDATE " + n + ".published SET title='unauthorized'"),
          { code: "42501" },
        );
        for (const kind of forms) {
          const output = await pg.query(
            "SELECT * FROM public.portal_public_content_read_v1($1,NULL,10,0)",
            [kind],
          );
          assert.equal(output.rows.length, 1);
          assert.equal(output.rows[0].revision, String(publishedRev));
          assert.equal(
            output.rows[0].markdown,
            (publishedRev === 1 ? "合成已公开 1 " : "合成草稿 2 ") + kind,
          );
          assert.doesNotMatch(JSON.stringify(output.rows), /HIDDEN_DRAFT_ONLY/);
        }
      } finally {
        await pg.exec("RESET ROLE");
      }
    }
  };
  await checkPublic(1);
  await pg.exec("SET ROLE fixture_publisher");
  await assert.rejects(
    pg.transaction(async (sql) => {
      assert.equal((await apply(sql, docs[0])).rows[0].applied, true);
      await apply(sql, docs[1], 9999);
    }),
    { code: "23503" },
  );
  await pg.exec("RESET ROLE");
  await checkPublic(1);
  await pg.exec("SET ROLE fixture_publisher");
  for (const doc of docs) {
    assert.equal((await apply(pg, doc)).rows[0].applied, true);
    assert.equal((await apply(pg, doc)).rows[0].applied, false);
  }
  for (const table of ["publication_events", "audit_events"]) {
    const count = await pg.query(
      "SELECT count(*)::int AS n FROM " +
        n +
        "." +
        table +
        " WHERE action='publish' AND occurred_at=$1",
      [time + 200],
    );
    assert.equal(count.rows[0].n, 2);
  }
  await pg.exec("RESET ROLE");
  await checkPublic(2);
  assert.equal(
    exportSqliteV5(join(folder, "fixture.sqlite")).sha256,
    snap.sha256,
  );
});
