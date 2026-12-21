import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { openStore } from "../apps/api/src/db.ts";
import { schema, tables } from "../scripts/pg-migration/layout-v1.mjs";
import {
  buildSnapshot,
  exportSqliteV5,
  verifySnapshot,
} from "../scripts/pg-migration/snapshot.mjs";
import { importRehearsal } from "../scripts/pg-migration/rehearsal.mjs";

const lib = process.env.PORTAL_PGLITE_MODULE;
assert.ok(lib, "需要明确指定本地已核实的 PGlite 模块，禁止替换为假数据库");
const { PGlite } = await import(pathToFileURL(resolve(lib)).href);

async function fixture(run) {
  const dir = await mkdtemp(join(tmpdir(), "duanfq-pg-migration-"));
  const path = join(dir, "synthetic-data.sqlite");
  const store = openStore(path);
  const sql = new DatabaseSync(path);
  try {
    sql.exec(`PRAGMA foreign_keys=ON;
      INSERT INTO administrators VALUES (7,'合成管理员','fixture-do-not-transfer-password-hash');
      INSERT INTO sessions VALUES ('fixture-do-not-transfer-token',7,'fixture-do-not-transfer-csrf',1999999999999);
      INSERT INTO documents VALUES
        (9007199254740999,'post','old-chinese-slug','历史博客','新草稿',2,1750000001000,NULL),
        (2,'moment','moment-one','朋友圈','正文',1,1750000000000,NULL),
        (3,'link','removed-link','已撤稿','历史稿',1,1750000000000,NULL);
      INSERT INTO revisions VALUES
        (9007199254740999,1,'old-chinese-slug','已发布博客','中文😀'||char(10)||'换行　及空格 ',1750000000000),
        (9007199254740999,2,'old-chinese-slug','历史博客','新草稿',1750000001000),
        (2,1,'moment-one','朋友圈','正文',1750000000000),
        (3,1,'removed-link','已撤稿','历史稿',1750000000000);
      INSERT INTO published SELECT r.document_id,d.kind,r.slug,r.title,r.markdown,r.revision,r.created_at
        FROM revisions r JOIN documents d ON d.id=r.document_id WHERE d.deleted_at IS NULL AND r.revision=1;
      INSERT INTO publication_events VALUES (1,9007199254740999,1,'publish',1750000000000);
      INSERT INTO audit_events VALUES (1,7,'schedule-document',9007199254740999,1750000002000);
      INSERT INTO closed_comment_threads VALUES (2);
      INSERT INTO comments VALUES
        (9,9007199254740999,NULL,'访客','父级',NULL,'approved',1,0,1750000000500,1750000001000),
        (4,9007199254740999,9,'测试','子级','fictional@example.invalid','pending',0,0,1750000000600,NULL);
      INSERT INTO reactions VALUES (9007199254740999,'synthetic-private-visitor-digest',1750000002000);
      INSERT INTO friend_applications VALUES (1,'https://friend.example.invalid','友链','说明',NULL,'approved',1750000000000,1750000002000);
      INSERT INTO image_media VALUES ('sample-img','image/png',100,80,21,10,1,'合成图片','替代文本','图片描述','photo',1,1750000000000);
      INSERT INTO publication_schedule VALUES
        (1,9007199254740999,2,7,1750010000000,1750001000000,NULL,'queued'),
        (2,9007199254740999,1,7,1750000000000,1749900000000,1750000100000,'done');
      UPDATE site_settings_state SET published=draft WHERE id=1;
      INSERT INTO site_settings_publications SELECT revision,payload,updated_at,7 FROM site_settings_history;
    `);
    store.deleteDraft(3, 1, 7, 1750000002000);
    await run({ path, sql });
  } finally {
    sql.close();
    store.close();
    await rm(dir, { recursive: true, force: true });
  }
}

async function inPg(run) {
  const pg = await PGlite.create();
  try {
    await run(pg);
  } finally {
    await pg.close();
  }
}

const absent = async (pg) =>
  assert.equal(
    (
      await pg.query(
        "SELECT count(*)::int AS n FROM pg_namespace WHERE nspname=$1",
        [schema],
      )
    ).rows[0].n,
    0,
  );

const alterVerified = (snapshot, mutate) =>
  buildSnapshot(
    Object.fromEntries(
      tables.map((table, i) => {
        const rows = snapshot.tables[i].rows.map((row) =>
          Object.fromEntries(table.columns.map((col, j) => [col.name, row[j]])),
        );
        mutate(table.name, rows);
        return [table.name, rows];
      }),
    ),
  );

test("真 SQLite v5 WAL 读取、真 PostgreSQL SQL 引擎逐表验收、幂等和拒绝覆盖", () =>
  fixture(async ({ path, sql }) => {
    const snapshot = exportSqliteV5(path);
    assert.equal(snapshot.tables.length, 16);
    assert.doesNotMatch(JSON.stringify(snapshot), /do-not-transfer/);
    assert.equal(verifySnapshot(snapshot).sha256, snapshot.sha256);
    const docs = snapshot.tables.find((table) => table.name === "documents");
    assert.ok(docs.rows.some((r) => r[0] === "9007199254740999"));
    await inPg(async (pg) => {
      const version = (await pg.query("SHOW server_version")).rows[0]
        .server_version;
      assert.match(version, /^[1-9]\d+\./);
      assert.deepEqual(await importRehearsal(pg, snapshot), {
        status: "imported",
        sha256: snapshot.sha256,
      });
      assert.deepEqual(await importRehearsal(pg, snapshot), {
        status: "unchanged",
        sha256: snapshot.sha256,
      });
      const published = (
        await pg.query(
          "SELECT slug,markdown FROM " +
            schema +
            ".published WHERE kind='post'",
        )
      ).rows[0];
      const tombstone = (
        await pg.query(
          "SELECT revision::int, deleted_at::text AS deleted FROM " +
            schema +
            ".documents WHERE id=3",
        )
      ).rows[0];
      assert.deepEqual(tombstone, { revision: 2, deleted: "1750000002000" });
      assert.deepEqual(published, {
        slug: "old-chinese-slug",
        markdown: "中文😀\n换行　及空格 ",
      });
      assert.equal(
        (
          await pg.query(
            "SELECT parent_id::text FROM " + schema + ".comments WHERE id=4",
          )
        ).rows[0].parent_id,
        "9",
      );
      assert.equal(
        (
          await pg.query(
            "SELECT count(*)::int AS n FROM " +
              schema +
              ".publication_schedule WHERE state='queued'",
          )
        ).rows[0].n,
        1,
      );
      assert.equal(
        (
          await pg.query(
            "SELECT count(*)::int AS n FROM " +
              schema +
              ".published WHERE slug='removed-link'",
          )
        ).rows[0].n,
        0,
      );
      const changed = alterVerified(snapshot, (table, rows) => {
        if (table === "documents") rows[0].title = "另一个迁移";
      });
      await assert.rejects(importRehearsal(pg, changed), /拒绝覆盖/);
      await pg.exec(
        "UPDATE " + schema + ".documents SET title='独立修改' WHERE id=2;",
      );
      await assert.rejects(importRehearsal(pg, snapshot), /漂移/);
      assert.equal(
        (
          await pg.query(
            "SELECT title FROM " + schema + ".documents WHERE id=2",
          )
        ).rows[0].title,
        "独立修改",
      );
      assert.equal(exportSqliteV5(path).sha256, snapshot.sha256);
      assert.equal(
        sql.prepare("SELECT count(*) AS n FROM sessions").get().n,
        1,
      );
      console.log("隔离 PostgreSQL WASM 引擎：" + version);
    });
  }));

test("外键或修订错误回滚整个演练结构，原库和其它命名空间保持不变", () =>
  fixture(async ({ path }) => {
    const snapshot = exportSqliteV5(path);
    await inPg(async (pg) => {
      await pg.exec(
        "CREATE TABLE migration_control(v TEXT); INSERT INTO migration_control VALUES ('unrelated');",
      );
      for (const [badTable, field, expected] of [
        ["comments", "parent_id", /foreign key constraint/],
        ["publication_schedule", "revision", /找不到对应内容修订/],
      ]) {
        const bad = alterVerified(snapshot, (table, rows) => {
          if (table === badTable) rows[0][field] = "666";
        });
        await assert.rejects(importRehearsal(pg, bad), expected);
        await absent(pg);
        assert.equal(
          (await pg.query("SELECT v FROM migration_control")).rows[0].v,
          "unrelated",
        );
      }
      assert.equal((await importRehearsal(pg, snapshot)).status, "imported");
    });
  }));

test("破坏清单、重复主键、无效版本或已有目标均拒绝，且不重置目标", () =>
  fixture(async ({ path, sql }) => {
    const snapshot = exportSqliteV5(path);
    const tampered = structuredClone(snapshot);
    tampered.tables[2].rows[0][0] = "tampered";
    assert.throws(() => verifySnapshot(tampered), /非法字段|不一致/);
    assert.throws(
      () =>
        alterVerified(snapshot, (table, rows) => {
          if (table === "comments") rows.push(rows[0]);
        }),
      /重复主键/,
    );
    await inPg(async (pg) => {
      await pg.exec(
        "CREATE SCHEMA " +
          schema +
          "; CREATE TABLE " +
          schema +
          ".existing(v TEXT);",
      );
      await assert.rejects(importRehearsal(pg, snapshot), /已有同名结构/);
      assert.equal(
        (
          await pg.query(
            "SELECT count(*)::int AS n FROM " + schema + ".existing",
          )
        ).rows[0].n,
        0,
      );
    });
    sql.exec("PRAGMA user_version=6;");
    assert.throws(() => exportSqliteV5(path), /只支持/);
    sql.exec(
      "PRAGMA user_version=5; PRAGMA foreign_keys=OFF; UPDATE comments SET parent_id=123456 WHERE id=4;",
    );
    assert.throws(() => exportSqliteV5(path), /无效外键/);
  }));
