import {
  format as migrationFormat,
  identifier,
  schema,
  tables,
} from "./layout-v1.mjs";
import { importRehearsal } from "./rehearsal.mjs";
import { buildSnapshot } from "./snapshot.mjs";

const format = "duanfq.postgresql-rehearsal.logical/1";
const namespace = identifier(schema);
const pgType = { integer: "bigint", text: "text" };
const qualified = (name) => namespace + "." + identifier(name);

async function verifyStructure(sql) {
  const marker = await sql.query(
    "SELECT to_regclass($1) IS NOT NULL AS present",
    [schema + ".migration_receipt"],
  );
  if (marker.rows[0]?.present !== true)
    throw new Error("源库缺少 PostgreSQL 演练版本回执");
  const versions = await sql.query(
    "SELECT format FROM " + qualified("migration_receipt") + " WHERE id=1",
  );
  if (versions.rows[0]?.format !== migrationFormat)
    throw new Error("源库 PostgreSQL 演练版本不受支持");
  const layout = await sql.query(
    "SELECT c.table_name,c.column_name,c.data_type,c.is_nullable FROM information_schema.columns AS c " +
      "JOIN information_schema.tables AS t USING (table_catalog,table_schema,table_name) " +
      "WHERE c.table_schema=$1 AND t.table_type='BASE TABLE'",
    [schema],
  );
  for (const table of tables) {
    const columns = layout.rows.filter(
      (info) => info.table_name === table.name,
    );
    if (
      columns.length !== table.columns.length ||
      table.columns.some(
        (field) =>
          !columns.some(
            (column) =>
              column.column_name === field.name &&
              column.data_type === pgType[field.type] &&
              column.is_nullable === (field.nullable ? "YES" : "NO"),
          ),
      )
    )
      throw new Error("源库列结构缺失或版本不匹配：" + table.name);
  }
}

// An existing local rehearsal handle is required. No connection string, file or environment is read here.
export async function exportLogicalBackup(pg) {
  return pg.transaction(async (sql) => {
    await sql.exec(
      "SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY",
    );
    await verifyStructure(sql);
    const rows = {};
    for (const table of tables) {
      const fields = table.columns
        .map((column) => {
          const name = identifier(column.name);
          return column.type === "integer" ? name + "::text AS " + name : name;
        })
        .join(",");
      rows[table.name] = (
        await sql.query("SELECT " + fields + " FROM " + qualified(table.name))
      ).rows;
    }
    return {
      format,
      sourceSchema: schema,
      sourceVersion: 1,
      payload: buildSnapshot(rows),
    };
  });
}

export function restoreLogicalBackup(pg, backup) {
  if (
    !backup ||
    backup.format !== format ||
    backup.sourceVersion !== 1 ||
    backup.sourceSchema !== schema ||
    Object.keys(backup).length !== 4
  )
    throw new Error("不受支持的 PostgreSQL 逻辑备份契约");
  return importRehearsal(pg, backup.payload);
}
