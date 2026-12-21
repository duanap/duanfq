import { createHash } from "node:crypto";
import { isAbsolute } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { format, identifier, tables } from "./layout-v1.mjs";

const hash = (value) =>
  createHash("sha256").update(JSON.stringify(value), "utf8").digest("hex");
const MIN = -(2n ** 63n);
const MAX = 2n ** 63n - 1n;
const fieldError = (table, column) =>
  new Error("非法字段：" + table + "." + column);

function normalise(column, value, name) {
  if (value === null && column.nullable) return null;
  if (column.type === "text") {
    if (
      typeof value === "string" &&
      !value.includes("\0") &&
      Buffer.from(value, "utf8").toString("utf8") === value
    )
      return value;
  } else {
    if (
      typeof value === "bigint" ||
      Number.isSafeInteger(value) ||
      (typeof value === "string" && /^-?(0|[1-9][0-9]{0,18})$/.test(value))
    ) {
      const exact = BigInt(value);
      if (exact >= MIN && exact <= MAX) return String(exact);
    }
  }
  throw fieldError(name, column.name);
}

export function buildSnapshot(rowsByName) {
  const imports = tables.map((table) => {
    const positions = table.key.map((key) =>
      table.columns.findIndex((col) => col.name === key),
    );
    const seen = new Set();
    const rows = rowsByName[table.name]
      .map((row) => {
        const values = table.columns.map((column) =>
          normalise(column, row[column.name], table.name),
        );
        const key = JSON.stringify(
          positions.map((position) => values[position]),
        );
        if (seen.has(key)) throw new Error("重复主键：" + table.name);
        seen.add(key);
        return { key, values };
      })
      .sort((a, b) => (a.key === b.key ? 0 : a.key < b.key ? -1 : 1))
      .map((row) => row.values);
    return { name: table.name, count: rows.length, sha256: hash(rows), rows };
  });
  const summary = imports.map(({ name, count, sha256 }) => ({
    name,
    count,
    sha256,
  }));
  return {
    format,
    sourceSchema: 5,
    sha256: hash([format, 5, summary]),
    tables: imports,
  };
}

export function verifySnapshot(snapshot) {
  if (
    !snapshot ||
    snapshot.format !== format ||
    snapshot.sourceSchema !== 5 ||
    !Array.isArray(snapshot.tables) ||
    snapshot.tables.length !== tables.length
  )
    throw new Error("不受支持的 SQLite v5 快照契约");
  const objects = Object.fromEntries(
    tables.map((table, i) => {
      const input = snapshot.tables[i];
      if (input?.name !== table.name || !Array.isArray(input.rows))
        throw new Error("迁移表顺序或数据结构不正确：" + table.name);
      return [
        table.name,
        input.rows.map((row) => {
          if (!Array.isArray(row) || row.length !== table.columns.length)
            throw new Error("迁移行列数不正确：" + table.name);
          return Object.fromEntries(
            table.columns.map((col, j) => [col.name, row[j]]),
          );
        }),
      ];
    }),
  );
  const checked = buildSnapshot(objects);
  if (
    snapshot.sha256 !== checked.sha256 ||
    snapshot.tables.some(
      (value, i) =>
        value.count !== checked.tables[i].count ||
        value.sha256 !== checked.tables[i].sha256 ||
        JSON.stringify(value.rows) !== JSON.stringify(checked.tables[i].rows),
    )
  )
    throw new Error("迁移快照计数、类型、行序或 SHA-256 不一致");
  return checked;
}

export function exportSqliteV5(path) {
  if (typeof path !== "string" || !isAbsolute(path))
    throw new Error("源 SQLite 需要本机绝对路径");
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    db.exec(
      "PRAGMA trusted_schema=OFF; PRAGMA query_only=ON; PRAGMA busy_timeout=5000; BEGIN;",
    );
    if (db.prepare("PRAGMA user_version").get().user_version !== 5)
      throw new Error("只支持 SQLite 结构版本 5");
    if (db.prepare("PRAGMA quick_check").get().quick_check !== "ok")
      throw new Error("源 SQLite 完整性校验失败");
    if (db.prepare("PRAGMA foreign_key_check").get())
      throw new Error("源 SQLite 有无效外键");
    const rows = Object.fromEntries(
      tables.map((table) => {
        if (
          db
            .prepare("SELECT type FROM sqlite_schema WHERE name=?")
            .get(table.name)?.type !== "table"
        )
          throw new Error("源 SQLite 缺少实体表：" + table.name);
        const source = db.prepare(
          "SELECT " +
            table.columns
              .map((col) => identifier(table.name) + "." + identifier(col.name))
              .join(",") +
            " FROM " +
            identifier(table.name),
        );
        source.setReadBigInts(true);
        return [table.name, source.all()];
      }),
    );
    db.exec("COMMIT;");
    return buildSnapshot(rows);
  } finally {
    db.close();
  }
}
