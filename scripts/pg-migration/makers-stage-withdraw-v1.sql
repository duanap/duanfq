-- 仅限合成前台撤回演练；旧 Preview 不需要安装这个增量。
DO $stage_withdraw_install$
DECLARE lab_marker text;
BEGIN
  IF pg_catalog.to_regprocedure('public.portal_stage_probe_v1()') IS NULL
     OR pg_catalog.to_regclass('portal_migration_v1.documents') IS NULL
     OR pg_catalog.to_regclass('portal_migration_v1.published') IS NULL
     OR pg_catalog.to_regclass('portal_migration_v1.publication_events') IS NULL
     OR pg_catalog.to_regclass('portal_migration_v1.audit_events') IS NULL THEN
    RAISE EXCEPTION 'missing isolated staging marker or schema';
  END IF;
  SELECT marker INTO STRICT lab_marker FROM public.portal_stage_probe_v1();
  IF lab_marker IS DISTINCT FROM 'portal-stage-synthetic-v1' THEN
    RAISE EXCEPTION 'unexpected isolated staging marker';
  END IF;
  EXECUTE $stage_withdraw_ddl$
CREATE FUNCTION public.portal_stage_withdraw_document_v1(
  p_id bigint,
  p_expected_revision bigint,
  p_actor bigint,
  p_now bigint
) RETURNS boolean
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog
AS $rpc$
DECLARE active_revision bigint;
BEGIN
  IF p_id IS NULL OR p_id NOT IN (7600011,7600012)
     OR p_actor IS DISTINCT FROM 7600001 THEN
    RAISE EXCEPTION USING ERRCODE = 'P7101', MESSAGE = 'missing document';
  END IF;
  IF p_expected_revision IS NULL OR p_expected_revision < 1
     OR p_now IS NULL OR p_now < 0 THEN
    RAISE EXCEPTION USING ERRCODE = '22004', MESSAGE = 'invalid withdrawal argument';
  END IF;

  -- 与发布通用锁，公开投影及两条审计都以同一个数据库事务为边界。
  PERFORM pg_catalog.pg_advisory_xact_lock(34084170);
  SELECT d.revision INTO active_revision
    FROM portal_migration_v1.documents d
    WHERE d.id = p_id AND d.deleted_at IS NULL
      AND (
        (d.id=7600011 AND d.kind='post' AND d.slug='portal-stage-blog-first')
        OR (d.id=7600012 AND d.kind='moment' AND d.slug='portal-stage-moment-first')
      )
    FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'P7101', MESSAGE = 'missing document';
  END IF;
  IF active_revision <> p_expected_revision THEN
    RAISE EXCEPTION USING ERRCODE = 'P7102', MESSAGE = 'stale document revision';
  END IF;

  DELETE FROM portal_migration_v1.published WHERE document_id = p_id;
  IF NOT FOUND THEN RETURN false; END IF;
  INSERT INTO portal_migration_v1.publication_events
    (id, document_id, revision, action, occurred_at)
    SELECT COALESCE(MAX(id), 0) + 1, p_id, p_expected_revision, 'withdraw', p_now
      FROM portal_migration_v1.publication_events;
  INSERT INTO portal_migration_v1.audit_events
    (id, administrator_id, action, subject_id, occurred_at)
    SELECT COALESCE(MAX(id), 0) + 1, p_actor, 'withdraw', p_id, p_now
      FROM portal_migration_v1.audit_events;
  RETURN true;
END;
$rpc$;
$stage_withdraw_ddl$;
  REVOKE ALL ON FUNCTION public.portal_stage_withdraw_document_v1(bigint,bigint,bigint,bigint)
    FROM PUBLIC, anon, authenticated;
  GRANT EXECUTE ON FUNCTION public.portal_stage_withdraw_document_v1(bigint,bigint,bigint,bigint)
    TO service_role;
  GRANT DELETE ON portal_migration_v1.published TO service_role;
END
$stage_withdraw_install$;
