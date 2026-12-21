import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { test } from "node:test";
import { schema, tables } from "../scripts/pg-migration/layout-v1.mjs";
import { buildSnapshot } from "../scripts/pg-migration/snapshot.mjs";
import { importRehearsal } from "../scripts/pg-migration/rehearsal.mjs";
import {
  exportLogicalBackup,
  restoreLogicalBackup,
} from "../scripts/pg-migration/logical-backup.mjs";

const lib = process.env.PORTAL_PGLITE_MODULE;
assert.ok(lib, "需要核实后的本机 PostgreSQL WASM 模块，不能替换成假数据库");
const { PGlite } = await import(pathToFileURL(resolve(lib)).href);
const publishDdl = readFileSync(
  new URL("../scripts/pg-migration/publish-rpc-v1.sql", import.meta.url),
  "utf8",
);
const id = "9007199254740999";
const now = "1788000000000";

async function fixture(run) {
  const source = await PGlite.create();
  const target = await PGlite.create();
  const initial = Object.fromEntries(tables.map((table) => [table.name, []]));
  initial.administrators.push({ id: 7, username: "仅本机合成身份" });
  initial.documents.push({
    id,
    kind: "post",
    slug: "logical-example",
    title: "合成稿",
    markdown: "合成正文\n保留中文和换行",
    revision: 1,
    updated_at: now,
    deleted_at: null,
  });
  initial.revisions.push({
    document_id: id,
    revision: 1,
    slug: "logical-example",
    title: "合成稿",
    markdown: "合成正文\n保留中文和换行",
    created_at: now,
  });
  initial.interaction_policy.push({ key: "comments", enabled: 1 });
  initial.closed_comment_threads.push({ document_id: id });
  initial.comments.push({
    id: 1,
    document_id: id,
    parent_id: null,
    nickname: "合成昵称",
    text: "待审核",
    contact: "fictional@example.invalid",
    state: "pending",
    pinned: 0,
    administrator: 0,
    created_at: now,
    moderated_at: null,
  });
  initial.reactions.push({
    document_id: id,
    visitor_digest: "fictional-digest",
    created_at: now,
  });
  initial.friend_applications.push({
    id: 1,
    url: "https://friend.example.invalid",
    name: "合成友链",
    summary: "测试",
    contact: null,
    state: "pending",
    created_at: now,
    moderated_at: null,
  });
  initial.image_media.push({
    id: "local-img",
    mime: "image/png",
    bytes: 200,
    served_bytes: 180,
    width: 2,
    height: 3,
    frames: 1,
    label: "合成图片",
    alt: "",
    description: "",
    category: "",
    visible: 0,
    created_at: now,
  });
  initial.publication_schedule.push({
    id: 1,
    document_id: id,
    revision: 1,
    administrator_id: 7,
    run_at: now,
    created_at: now,
    completed_at: null,
    state: "queued",
  });
  initial.site_settings_history.push({
    revision: 1,
    payload: '{"fictional":true}',
    updated_at: now,
    administrator_id: 7,
  });
  initial.site_settings_state.push({ id: 1, draft: 1, published: 1 });
  initial.site_settings_publications.push({
    revision: 1,
    payload: '{"fictional":true}',
    updated_at: now,
    administrator_id: 7,
  });
  const snapshot = buildSnapshot(initial);
  try {
    await importRehearsal(source, snapshot);
    await run(source, target, snapshot.sha256);
  } finally {
    await source.close();
    await target.close();
  }
}

function observedReadOnly(pg, observations) {
  return {
    transaction: (run) =>
      pg.transaction((sql) =>
        run({
          query: (...args) => sql.query(...args),
          exec: async (statement) => {
            const result = await sql.exec(statement);
            observations.push(
              (
                await sql.query(
                  "SELECT current_setting('transaction_read_only') AS ro, current_setting('transaction_isolation') AS iso",
                )
              ).rows[0],
            );
            await assert.rejects(
              sql.exec(
                "SAVEPOINT read_only_probe; DELETE FROM " +
                  schema +
                  ".documents WHERE FALSE;",
              ),
              { code: "25006" },
            );
            await sql.exec("ROLLBACK TO SAVEPOINT read_only_probe;");
            return result;
          },
        }),
      ),
  };
}

test("从已实际发布的本机 PG 只读导出，通过独立空 PG 完整回读 16 表", () =>
  fixture(async (source, target, initialFingerprint) => {
    await source.exec(publishDdl);
    await source.query("SELECT " + schema + ".publish_document_v1($1,1,7,$2)", [
      id,
      now,
    ]);
    await source.exec(
      "CREATE TABLE " +
        schema +
        ".sessions(session_secret TEXT); " +
        "INSERT INTO " +
        schema +
        ".sessions VALUES ('fixture-session-do-not-export');",
    );
    const beforeReceipt = (
      await source.query("SELECT * FROM " + schema + ".migration_receipt")
    ).rows[0];
    const observed = [];
    const backup = await exportLogicalBackup(
      observedReadOnly(source, observed),
    );
    assert.deepEqual(observed, [{ ro: "on", iso: "repeatable read" }]);
    assert.notEqual(backup.payload.sha256, initialFingerprint);
    assert.equal(backup.payload.tables.length, 16);
    assert.ok(backup.payload.tables.every((entry) => entry.count > 0));
    const bytes = JSON.stringify(backup);
    assert.doesNotMatch(
      bytes,
      /fixture-session-do-not-export|password_hash|sessions/,
    );
    assert.deepEqual(
      (await source.query("SELECT * FROM " + schema + ".migration_receipt"))
        .rows[0],
      beforeReceipt,
    );
    assert.equal(JSON.stringify(await exportLogicalBackup(source)), bytes);

    assert.equal(
      (await restoreLogicalBackup(target, JSON.parse(bytes))).status,
      "imported",
    );
    assert.equal(
      (await restoreLogicalBackup(target, JSON.parse(bytes))).status,
      "unchanged",
    );
    const downloaded = await exportLogicalBackup(target);
    assert.deepEqual(downloaded, backup);
    const row = (
      await target.query(
        "SELECT document_id::text, markdown FROM " + schema + ".published",
      )
    ).rows[0];
    assert.deepEqual(row, {
      document_id: id,
      markdown: "合成正文\n保留中文和换行",
    });
    assert.equal(
      (
        await target.query("SELECT to_regclass($1) AS ignored", [
          schema + ".sessions",
        ])
      ).rows[0].ignored,
      null,
    );
  }));

test("拒绝源结构版本变化、缺字段和未知敏感列，不写源或目标", () =>
  fixture(async (source, target) => {
    await source.exec(
      "UPDATE " + schema + ".migration_receipt SET format='future/999';",
    );
    await assert.rejects(exportLogicalBackup(source), /版本不受支持/);
    await source.exec(
      "UPDATE " +
        schema +
        ".migration_receipt SET format='duanfq.sqlite-v5.portable/1';",
    );
    await source.exec(
      "ALTER TABLE " + schema + ".documents RENAME COLUMN title TO title_new;",
    );
    await assert.rejects(exportLogicalBackup(source), /列结构缺失.*documents/);
    await source.exec(
      "ALTER TABLE " + schema + ".documents RENAME COLUMN title_new TO title;",
    );
    await source.exec(
      "ALTER TABLE " +
        schema +
        ".administrators ADD COLUMN password_hash TEXT DEFAULT 'fixture-unknown-column';",
    );
    await assert.rejects(
      exportLogicalBackup(source),
      /列结构缺失.*administrators/,
    );
    const control = (
      await source.query(
        "SELECT password_hash FROM " + schema + ".administrators",
      )
    ).rows[0];
    assert.deepEqual(control, { password_hash: "fixture-unknown-column" });
    await assert.rejects(exportLogicalBackup(target), /缺少.*回执/);
    assert.equal(
      (await target.query("SELECT to_regnamespace($1) AS namespace", [schema]))
        .rows[0].namespace,
      null,
    );
  }));

test("拒绝文件版本、外来表与内容污染；已有不同数据不被覆盖", () =>
  fixture(async (source, target) => {
    const backup = await exportLogicalBackup(source);
    assert.throws(
      () => restoreLogicalBackup(target, { ...backup, sourceVersion: 2 }),
      /不受支持/,
    );
    const tainted = structuredClone(backup);
    tainted.payload.tables.push({
      name: "sessions",
      count: 1,
      sha256: "invalid",
      rows: [["fixture-secret"]],
    });
    assert.throws(() => restoreLogicalBackup(target, tainted), /不受支持/);
    const damaged = structuredClone(backup);
    damaged.payload.tables
      .find((entry) => entry.name === "documents")
      .rows[0].pop();
    assert.throws(() => restoreLogicalBackup(target, damaged), /行列数不正确/);
    assert.equal(
      (await target.query("SELECT to_regnamespace($1) AS namespace", [schema]))
        .rows[0].namespace,
      null,
    );
    assert.equal(
      (await restoreLogicalBackup(target, backup)).status,
      "imported",
    );
    await target.exec(
      "UPDATE " + schema + ".documents SET title='已经存在的另一次操作'",
    );
    await assert.rejects(restoreLogicalBackup(target, backup), /漂移/);
    assert.equal(
      (await target.query("SELECT title FROM " + schema + ".documents")).rows[0]
        .title,
      "已经存在的另一次操作",
    );
  }));
