-- 单独安装到已有合成标识的隔离库，兼容已初始化且有历史发布的测试库。
DO $stage_draft_status$
DECLARE lab_marker text;
BEGIN
  IF pg_catalog.to_regprocedure('public.portal_stage_probe_v1()') IS NULL
     OR pg_catalog.to_regclass('portal_migration_v1.documents') IS NULL
     OR pg_catalog.to_regclass('portal_migration_v1.published') IS NULL THEN
    RAISE EXCEPTION 'missing isolated staging marker or schema';
  END IF;
  SELECT marker INTO STRICT lab_marker FROM public.portal_stage_probe_v1();
  IF lab_marker IS DISTINCT FROM 'portal-stage-synthetic-v1' THEN
    RAISE EXCEPTION 'unexpected isolated staging marker';
  END IF;
  EXECUTE $stage_draft_ddl$
CREATE FUNCTION public.portal_stage_draft_status_v1()
RETURNS TABLE (id text, kind text, slug text, revision text, published_revision text)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = pg_catalog
AS $rpc$
  SELECT d.id::text, d.kind, d.slug, d.revision::text, p.revision::text
  FROM (VALUES
    (7600011::bigint, 'post', 'portal-stage-blog-first'),
    (7600012::bigint, 'moment', 'portal-stage-moment-first')
  ) AS expected(id, kind, slug)
  JOIN portal_migration_v1.documents d
    ON d.id = expected.id AND d.kind = expected.kind AND d.slug = expected.slug
    AND d.deleted_at IS NULL
  LEFT JOIN portal_migration_v1.published p
    ON p.document_id = d.id AND p.kind = d.kind AND p.slug = d.slug
  ORDER BY d.id;
$rpc$;
$stage_draft_ddl$;
  REVOKE ALL ON FUNCTION public.portal_stage_draft_status_v1() FROM PUBLIC, anon, authenticated;
  GRANT EXECUTE ON FUNCTION public.portal_stage_draft_status_v1() TO service_role;
END
$stage_draft_status$;
