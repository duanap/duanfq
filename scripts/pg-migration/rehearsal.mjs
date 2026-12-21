import { readFileSync } from "node:fs";
import { format, identifier, schema, tables } from "./layout-v1.mjs";
import { buildSnapshot, verifySnapshot } from "./snapshot.mjs";

const versionSql = readFileSync(
  new URL("./postgres-v1.sql", import.meta.url),
  "utf8",
);
const namespace = identifier(schema);

const columnsFor = (table) =>
  table.columns.map((column) => identifier(column.name));

async function readTarget(sql) {
  const result = {};
  for (const table of tables) {
    const fields = table.columns
      .map((col) => {
        const name = identifier(col.name);
        return col.type === "integer" ? name + "::text AS " + name : name;
      })
      .join(",");
    result[table.name] = (
      await sql.query("SELECT " + fields + " FROM " + identifier(table.name))
    ).rows;
  }
  return buildSnapshot(result);
}

async function assertRevisionReferences(sql) {
  for (const table of [
    "documents",
    "published",
    "publication_events",
    "publication_schedule",
  ]) {
    const ref = table === "documents" ? "t.id" : "t.document_id";
    // deleteDraft increments the document revision without creating a new body.
    const revision =
      table === "documents"
        ? "CASE WHEN t.deleted_at IS NULL THEN t.revision ELSE t.revision-1 END"
        : "t.revision";
    const result = await sql.query(
      "SELECT 1 FROM " +
        identifier(table) +
        " AS t LEFT JOIN revisions AS r ON r.document_id=" +
        ref +
        " AND r.revision=" +
        revision +
        " WHERE r.document_id IS NULL LIMIT 1",
    );
    if (result.rows.length) throw new Error("找不到对应内容修订：" + table);
  }
  const mismatched = await sql.query(
    "SELECT 1 FROM published AS p JOIN documents AS d ON p.document_id=d.id WHERE p.kind<>d.kind OR d.deleted_at IS NOT NULL LIMIT 1",
  );
  if (mismatched.rows.length)
    throw new Error("公开内容与文档种类或撤回状态不一致");
}

// The caller supplies only a newly created disposable local database; no endpoint or credentials are accepted.
export function importRehearsal(pg, snapshot) {
  const verified = verifySnapshot(snapshot);
  return pg.transaction(async (sql) => {
    await sql.exec("SELECT pg_advisory_xact_lock(34084170)");
    const existing = await sql.query(
      "SELECT 1 FROM pg_namespace WHERE nspname=$1",
      [schema],
    );
    if (!existing.rows.length) await sql.exec("CREATE SCHEMA " + namespace);
    await sql.exec("SET LOCAL search_path TO " + namespace + ", pg_catalog");
    if (existing.rows.length) {
      const ledger = await sql.query("SELECT to_regclass($1) AS tab", [
        schema + ".migration_receipt",
      ]);
      if (!ledger.rows[0].tab)
        throw new Error("目标已有同名结构，没有迁移回执；拒绝覆盖");
      const row = (
        await sql.query(
          "SELECT format, fingerprint FROM migration_receipt WHERE id=1",
        )
      ).rows[0];
      if (row?.format !== format || row?.fingerprint !== verified.sha256)
        throw new Error("目标已有不同迁移或缺失回执；拒绝覆盖");
      if ((await readTarget(sql)).sha256 !== verified.sha256)
        throw new Error("目标计数或 SHA-256 已漂移；拒绝覆盖");
      return { status: "unchanged", sha256: verified.sha256 };
    }

    await sql.exec(versionSql);
    for (const [i, table] of tables.entries()) {
      const columns = columnsFor(table);
      const insert =
        "INSERT INTO " +
        identifier(table.name) +
        " (" +
        columns.join(",") +
        ") VALUES (" +
        columns.map((_, j) => "$" + (j + 1)).join(",") +
        ")";
      for (const values of verified.tables[i].rows)
        await sql.query(insert, values);
    }
    await sql.exec("SET CONSTRAINTS ALL IMMEDIATE");
    await assertRevisionReferences(sql);
    if ((await readTarget(sql)).sha256 !== verified.sha256)
      throw new Error("目标计数或 SHA-256 与源快照不符");
    await sql.exec(
      "CREATE TABLE migration_receipt(id SMALLINT PRIMARY KEY CHECK(id=1), format TEXT NOT NULL, fingerprint TEXT NOT NULL, completed_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP)",
    );
    await sql.query(
      "INSERT INTO migration_receipt(id,format,fingerprint) VALUES (1,$1,$2)",
      [format, verified.sha256],
    );
    return { status: "imported", sha256: verified.sha256 };
  });
}
