import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { openStore } from "../apps/api/src/db.ts";
import { importRehearsal } from "../scripts/pg-migration/rehearsal.mjs";
import { exportSqliteV5 } from "../scripts/pg-migration/snapshot.mjs";

const modulePath = process.env.PORTAL_PGLITE_MODULE;
assert.ok(modulePath, "必须指定本机已核实的 PostgreSQL WASM 模块");
const { PGlite } = await import(pathToFileURL(resolve(modulePath)).href);
const namespace = "portal_migration_v1";
const signature =
  namespace + ".publish_document_v1(bigint,bigint,bigint,bigint)";
const ddl = readFileSync(
  new URL("../scripts/pg-migration/publish-rpc-v1.sql", import.meta.url),
  "utf8",
);
const actor = 7;
const now = 1700000000000;
const body = "原样保留引号 '、百分号 %、分号 ; 和换行\n第二行";
const post = (slug, title = "合成稿") => ({
  kind: "post",
  slug,
  title,
  markdown: body,
});

async function useFixture(run, seed = () => {}) {
  const folder = await mkdtemp(join(tmpdir(), "duanfq-pg-publish-"));
  const path = join(folder, "synthetic.sqlite");
  const sqlite = openStore(path);
  let pg;
  try {
    const db = new DatabaseSync(path);
    try {
      db.prepare("INSERT INTO administrators VALUES (?,?,?)").run(
        actor,
        "合成",
        "不迁移的合成密码哈希",
      );
    } finally {
      db.close();
    }
    const fixture = seed(sqlite);
    pg = await PGlite.create();
    await importRehearsal(pg, exportSqliteV5(path));
    await pg.exec(ddl);
    await run({ pg, sqlite, path, fixture });
  } finally {
    if (pg) await pg.close();
    sqlite.close();
    await rm(folder, { recursive: true, force: true });
  }
}
async function publish(pg, id, revision, by = actor, at = now) {
  return (
    await pg.query(
      "SELECT " + namespace + ".publish_document_v1($1,$2,$3,$4) AS applied",
      [id, revision, by, at],
    )
  ).rows[0].applied;
}
async function namedProjection(pg) {
  const outputs = {};
  for (const [table, query] of Object.entries({
    published:
      "SELECT document_id::text,revision::text,published_at::text,kind,slug,title,markdown FROM @.published ORDER BY document_id",
    publication_events:
      "SELECT id::text,document_id::text,revision::text,occurred_at::text,action FROM @.publication_events ORDER BY id",
    audit_events:
      "SELECT id::text,administrator_id::text,subject_id::text,occurred_at::text,action FROM @.audit_events ORDER BY id",
  })) {
    outputs[table] = (await pg.query(query.replace("@", namespace))).rows.map(
      Object.values,
    );
  }
  return outputs;
}

test("同一个 SQLite 种子，发布/重复提交/过期修订和结果三表与现有实现一致", () =>
  useFixture(
    async ({ pg, sqlite, path, fixture }) => {
      const { id } = fixture;
      assert.equal(await publish(pg, id, 2, actor, now + 10), true);
      sqlite.publish(id, 2, actor, now + 10);
      assert.equal(await publish(pg, id, 2, actor, now + 11), false);
      sqlite.publish(id, 2, actor, now + 11);
      await assert.rejects(publish(pg, id, 1), { code: "P7102" });
      assert.throws(() => sqlite.publish(id, 1, actor, now), {
        code: "conflict",
      });
      await assert.rejects(publish(pg, 999, 1), { code: "P7101" });
      assert.throws(() => sqlite.publish(999, 1, actor, now), {
        code: "missing",
      });
      const ss = exportSqliteV5(path);
      const compared = await namedProjection(pg);
      for (const [name, actual] of Object.entries(compared)) {
        const expected = ss.tables.find((t) => t.name === name).rows;
        assert.deepEqual(actual, expected, name);
      }
    },
    (sqlite) => {
      const { id } = sqlite.createDraft(post("original-slug"), actor, now - 10);
      sqlite.publish(id, 1, actor, now - 9);
      sqlite.updateDraft(
        id,
        1,
        post("new-stable-slug", "当前修订"),
        actor,
        now - 5,
      );
      return { id };
    },
  ));

test("角色限制、虚假身份导致末步外键错误以及历史公开 slug 冲突均不留下部分写入", () =>
  useFixture(
    async ({ pg, fixture }) => {
      const { id, other } = fixture;
      const prior = await namedProjection(pg);
      // Actor constraint is in the last insert: projection and publication event already attempted.
      await assert.rejects(publish(pg, id, 2, 999), { code: "23503" });
      assert.deepEqual(await namedProjection(pg), prior);
      await assert.rejects(publish(pg, other, 1), { code: "23505" });
      assert.deepEqual(await namedProjection(pg), prior);

      await pg.exec(
        "CREATE ROLE fixture_reader; CREATE ROLE fixture_publisher;" +
          " GRANT USAGE ON SCHEMA " +
          namespace +
          " TO fixture_reader,fixture_publisher;",
      );
      const flags = (
        await pg.query(
          "SELECT prosecdef AS elevated FROM pg_proc WHERE oid=$1::regprocedure",
          [signature],
        )
      ).rows[0];
      assert.deepEqual(flags, { elevated: false });
      await pg.exec("SET ROLE fixture_reader;");
      await assert.rejects(publish(pg, id, 2), { code: "42501" });
      await pg.exec(
        "RESET ROLE; GRANT EXECUTE ON FUNCTION " +
          signature +
          " TO fixture_publisher; SET ROLE fixture_publisher;",
      );
      await assert.rejects(publish(pg, id, 2), { code: "42501" });
      await pg.exec("RESET ROLE;");
      assert.deepEqual(await namedProjection(pg), prior);

      // Only the local test role gets table privileges. This is not a production grant policy.
      await pg.exec(
        "GRANT SELECT ON " +
          namespace +
          ".documents," +
          namespace +
          ".published," +
          namespace +
          ".publication_events," +
          namespace +
          ".audit_events TO fixture_publisher;" +
          " GRANT UPDATE(revision) ON " +
          namespace +
          ".documents TO fixture_publisher;" +
          " GRANT UPDATE ON " +
          namespace +
          ".published TO fixture_publisher;" +
          " GRANT INSERT ON " +
          namespace +
          ".published," +
          namespace +
          ".publication_events," +
          namespace +
          ".audit_events TO fixture_publisher; SET ROLE fixture_publisher;",
      );
      assert.equal(await publish(pg, id, 2), true);
      await pg.exec("RESET ROLE;");
      assert.equal(
        (await namedProjection(pg)).publication_events.length,
        prior.publication_events.length + 1,
      );
    },
    (sqlite) => {
      const { id } = sqlite.createDraft(post("held-slug"), actor, now - 20);
      sqlite.publish(id, 1, actor, now - 15);
      sqlite.updateDraft(id, 1, post("different-slug"), actor, now - 10);
      const { id: other } = sqlite.createDraft(
        post("held-slug"),
        actor,
        now - 5,
      );
      return { id, other };
    },
  ));

test("嵌入引擎单连接并发投递不重复；失败事务不能覆盖公开快照", () =>
  useFixture(
    async ({ pg, fixture }) => {
      const { id, deleted } = fixture;
      await assert.rejects(publish(pg, deleted, 2), { code: "P7101" });
      const duplicates = await Promise.all(
        Array.from({ length: 8 }, () => publish(pg, id, 1)),
      );
      assert.equal(duplicates.filter(Boolean).length, 1);
      const contents = await namedProjection(pg);
      assert.equal(contents.published.length, 1);
      assert.equal(contents.publication_events.length, 1);
      assert.equal(
        contents.audit_events.filter((r) => r.at(-1) === "publish").length,
        1,
      );
      await pg.exec("BEGIN;");
      try {
        await pg.query(
          "UPDATE " +
            namespace +
            ".documents SET revision=2,title='不应留下' WHERE id=$1",
          [id],
        );
        assert.equal(await publish(pg, id, 2), true);
        await assert.rejects(pg.exec("SELECT 1/0;"), { code: "22012" });
      } finally {
        await pg.exec("ROLLBACK;");
      }
      assert.deepEqual(await namedProjection(pg), contents);
    },
    (sqlite) => {
      const { id } = sqlite.createDraft(post("race-one"), actor, now - 3);
      const { id: deleted } = sqlite.createDraft(
        post("deleted"),
        actor,
        now - 2,
      );
      sqlite.deleteDraft(deleted, 1, actor, now - 1);
      return { id, deleted };
    },
  ));
