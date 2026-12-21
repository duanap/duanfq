-- 仅本机隔离合成演练：公开模式命名，不授公共角色执行权限。
BEGIN;

CREATE FUNCTION public.portal_publish_document_v1(
  p_id BIGINT,
  p_expected_revision BIGINT,
  p_actor BIGINT,
  p_now BIGINT
) RETURNS BOOLEAN
LANGUAGE sql
SECURITY INVOKER
SET search_path = pg_catalog
AS $rpc$
  SELECT portal_migration_v1.publish_document_v1($1, $2, $3, $4);
$rpc$;

REVOKE ALL ON FUNCTION public.portal_publish_document_v1(BIGINT, BIGINT, BIGINT, BIGINT) FROM PUBLIC;

COMMIT;
