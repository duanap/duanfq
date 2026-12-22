import { readFileSync } from "node:fs";

const names = [
  "administrators", "documents", "revisions", "published",
  "publication_events", "audit_events",
];
const pattern = names.join("|");
const physical = (name) => "public.portal_stage_" + name;
const clean = (source) => source.split("\n").filter((line) => !line.trimStart().startsWith("--")).join("\n").trim();
const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8").replace(/\r\n/g, "\n");
const scoped = (sql) => sql.replace(new RegExp("\\bportal_migration_v1\\.(" + pattern + ")\\b", "g"), (_, name) => physical(name));
function budget(sql) {
  if (Buffer.byteLength(sql, "utf8") > 10_000 || /^(?:BEGIN|COMMIT);$/m.test(sql))
    throw Error("不能提交超出托管 SQL 请求限制的隔离单元");
  return sql;
}

export function makersManagedStageQueueSql() {
  return budget(scoped(clean(read("./makers-stage-queue-v1.sql")))
    .replaceAll("portal_migration_v1.stage_publication_queue","public.portal_stage_publication_queue"));
}

export function makersManagedNewDraftTransitionSql() {
  return budget(scoped(clean(read("./makers-stage-new-draft-transition-v1.sql"))));
}

export function makersManagedStageDraftEditSql() {
  return budget(scoped(clean(read("./makers-stage-draft-edit-v1.sql"))));
}

export function makersManagedStageRestoreSql() {
  return budget(scoped(clean(read("./makers-stage-restore-v1.sql"))));
}

export function makersManagedStageWithdrawSql() {
  return budget(scoped(clean(read("./makers-stage-withdraw-v1.sql"))));
}

export function makersManagedStageDraftStatusSql() {
  return budget(scoped(clean(read("./makers-stage-draft-status-v1.sql"))));
}

export function makersManagedStageSql() {
  const rawBase = read("./postgres-v1.sql");
  const rows = rawBase.split("\n").filter((s) => new RegExp("^\\s*CREATE TABLE (" + pattern + ")\\(", "i").test(s));
  if (rows.length !== names.length || rows.some((s) => !s.endsWith(";")))
    throw Error("固定门户测试表声明变化，先复核");
  const base = rows.join("\n").replace(new RegExp("\\b(CREATE TABLE|REFERENCES) (" + pattern + ")\\b", "g"),
    (_, operation, name) => operation + " " + physical(name));
  const version = clean(read("./publish-rpc-v1.sql"));
  const found = version.match(/^BEGIN;\s*([\s\S]+?)\s*COMMIT;$/);
  if (!found) throw Error("固定发布函数声明变化，先复核");
  const publish = scoped(found[1]).replaceAll(
    "portal_migration_v1.publish_document_v1", "public.portal_publish_document_v1",
  );
  const observe = scoped(clean(read("../edge-lab/portal-public-read-rehearsal.sql")))
    .replace("CREATE OR REPLACE FUNCTION ", "CREATE FUNCTION ");
  const relations = names.map(physical);
  const exists = relations.map((name) => `to_regclass('${name}') IS NOT NULL`).join(" OR ");
  const rls = relations.map((name) => `ALTER TABLE ${name} ENABLE ROW LEVEL SECURITY;`).join("\n  ");
  const seed = scoped(clean(read("./makers-stage-synthetic-seed-v1.sql")));
  const chunks = [base, publish, observe];
  if (chunks.some((part) => /\$stage_(?:managed|ddl)\$/.test(part)) || /portal_migration_v1\./.test(seed))
    throw Error("检测到待复核的 SQL 源变更");
  const install = `DO $stage_managed$
DECLARE lab_marker text;
BEGIN
  IF to_regprocedure('public.portal_stage_probe_v1()') IS NULL
     OR to_regprocedure('public.portal_publish_document_v1(bigint,bigint,bigint,bigint)') IS NOT NULL
     OR to_regprocedure('public.portal_public_content_read_v1(text,text,integer,integer)') IS NOT NULL
     OR ${exists} THEN
    RAISE EXCEPTION 'staging marker missing or installed objects are present';
  END IF;
  SELECT marker INTO STRICT lab_marker FROM public.portal_stage_probe_v1();
  IF lab_marker IS DISTINCT FROM 'portal-stage-synthetic-v1' THEN
    RAISE EXCEPTION 'unexpected probe marker';
  END IF;
  ${chunks.map((s) => `EXECUTE $stage_ddl$\n${s}\n$stage_ddl$;`).join("\n")}
  ${rls}
  REVOKE ALL ON TABLE ${relations.join(", ")} FROM PUBLIC, anon, authenticated;
  REVOKE ALL ON FUNCTION public.portal_publish_document_v1(bigint,bigint,bigint,bigint), public.portal_public_content_read_v1(text,text,integer,integer) FROM PUBLIC, anon, authenticated;
  GRANT SELECT, UPDATE (revision) ON public.portal_stage_documents TO service_role;
  GRANT SELECT, INSERT, UPDATE ON public.portal_stage_published TO service_role;
  GRANT SELECT, INSERT ON public.portal_stage_publication_events, public.portal_stage_audit_events TO service_role;
  GRANT EXECUTE ON FUNCTION public.portal_publish_document_v1(bigint,bigint,bigint,bigint), public.portal_public_content_read_v1(text,text,integer,integer) TO service_role;
END
$stage_managed$;`;
  return { install: budget(install), seed: budget(seed) };
}
