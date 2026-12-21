import { readFileSync } from "node:fs";

const load = (path) =>
  readFileSync(new URL(path, import.meta.url), "utf8").replace(/\r\n/g, "\n");
const unwrap = (path) => {
  const content = load(path);
  const part = content.match(/^(?:--[^\n]*\n)*\s*BEGIN;\n([\s\S]+)\nCOMMIT;\s*$/);
  if (!part) throw new Error("固定隔离发布 SQL 形态变化，先人工复核");
  return part[1];
};

// Fixed repository DDL; refuses occupied/non-staging databases. The caller must
// independently re-check the approved backend, bound database ID and free plan.
export function makersStageSchemaUnit() {
  const base = load("./postgres-v1.sql");
  const inner = unwrap("./publish-rpc-v1.sql");
  const outer = unwrap("./makers-publish-rpc-v1.sql");
  const read = load("../edge-lab/portal-public-read-rehearsal.sql");
  const parts = [base, inner, outer, read];
  if (parts.some((part) => /\$stage_(?:schema|ddl)\$/.test(part))) {
    throw new Error("SQL 模板包含不允许的包装分隔符");
  }
  const chunks = parts.map((part) => `EXECUTE $stage_ddl$\n${part}\n$stage_ddl$;`);
  const sql = `DO $stage_schema$
DECLARE
  lab_marker text;
BEGIN
  IF to_regprocedure('public.portal_stage_probe_v1()') IS NULL
     OR to_regnamespace('portal_migration_v1') IS NOT NULL
     OR to_regprocedure('public.portal_publish_document_v1(bigint,bigint,bigint,bigint)') IS NOT NULL
     OR to_regprocedure('public.portal_public_content_read_v1(text,text,integer,integer)') IS NOT NULL THEN
    RAISE EXCEPTION 'staging marker missing or schema occupied';
  END IF;
  SELECT marker INTO STRICT lab_marker FROM public.portal_stage_probe_v1();
  IF lab_marker IS DISTINCT FROM 'portal-stage-synthetic-v1' THEN
    RAISE EXCEPTION 'unexpected probe marker';
  END IF;
  CREATE SCHEMA portal_migration_v1;
  REVOKE ALL ON SCHEMA portal_migration_v1 FROM public, anon, authenticated;
  PERFORM set_config('search_path','portal_migration_v1, pg_catalog', true);
  ${chunks.join("\n")}
  GRANT USAGE ON SCHEMA portal_migration_v1 TO service_role;
  GRANT SELECT, UPDATE (revision) ON portal_migration_v1.documents TO service_role;
  GRANT SELECT, INSERT, UPDATE ON portal_migration_v1.published TO service_role;
  GRANT SELECT, INSERT ON portal_migration_v1.publication_events, portal_migration_v1.audit_events TO service_role;
  GRANT EXECUTE ON FUNCTION portal_migration_v1.publish_document_v1(bigint,bigint,bigint,bigint), public.portal_publish_document_v1(bigint,bigint,bigint,bigint), public.portal_public_content_read_v1(text,text,integer,integer) TO service_role;
END
$stage_schema$;`;
  if (Array.from(sql).length > 10_000) {
    throw new Error("隔离库安装 SQL 超过单次 10,000 字符");
  }
  return sql;
}
