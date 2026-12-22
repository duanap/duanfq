-- 只在合成隔离库开通新草稿的发布、下架及软删除，默认关闭。
DO $stage_new_transition_install$
DECLARE marker text;
BEGIN
  IF pg_catalog.to_regprocedure('public.portal_stage_probe_v1()') IS NULL
     OR pg_catalog.to_regprocedure('public.portal_publish_document_v1(bigint,bigint,bigint,bigint)') IS NULL
     OR pg_catalog.to_regclass('portal_migration_v1.documents') IS NULL
     OR pg_catalog.to_regclass('portal_migration_v1.published') IS NULL
     OR pg_catalog.to_regclass('portal_migration_v1.publication_events') IS NULL
     OR pg_catalog.to_regclass('portal_migration_v1.audit_events') IS NULL THEN
    RAISE EXCEPTION 'missing isolated staging marker or schema';
  END IF;
  SELECT p.marker INTO STRICT marker FROM public.portal_stage_probe_v1() p;
  IF marker IS DISTINCT FROM 'portal-stage-synthetic-v1' THEN
    RAISE EXCEPTION 'unexpected isolated staging marker';
  END IF;
  EXECUTE $stage_new_transition_ddl$
CREATE FUNCTION public.portal_stage_new_draft_transition_v1(
  p_id bigint,p_expected_revision bigint,p_actor bigint,p_now bigint,p_action text
) RETURNS boolean
LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog
AS $transition$
DECLARE rev bigint; was_public boolean;
BEGIN
  IF p_id IS NULL OR p_id NOT BETWEEN 7600101 AND 7600120 OR p_actor IS DISTINCT FROM 7600001 THEN
    RAISE EXCEPTION USING ERRCODE='P7101', MESSAGE='missing document';
  END IF;
  IF p_expected_revision IS NULL OR p_expected_revision < 1 OR p_expected_revision >= 9007199254740991
     OR p_now IS NULL OR p_now < 1 OR p_now > 9007199254740991
     OR p_action IS NULL OR p_action NOT IN ('publish','withdraw','delete') THEN
    RAISE EXCEPTION USING ERRCODE='22004', MESSAGE='invalid transition';
  END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(34084170);
  SELECT d.revision INTO rev FROM portal_migration_v1.documents d
    WHERE d.id=p_id AND d.deleted_at IS NULL AND d.kind='post' AND pg_catalog.length(d.slug)<=55
      AND d.slug COLLATE "C" ~ '^portal-stage-post-[a-z0-9]+(-[a-z0-9]+)*$'
      AND d.title COLLATE "C" ~ '^Synthetic [ -~]{1,118}$'
      AND d.markdown COLLATE "C" ~ '^Synthetic [ -~]+$' AND pg_catalog.length(d.markdown)<=1024
    FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='P7101', MESSAGE='missing document'; END IF;
  IF rev <> p_expected_revision THEN RAISE EXCEPTION USING ERRCODE='P7102', MESSAGE='stale document revision'; END IF;

  IF p_action='publish' THEN
    RETURN public.portal_publish_document_v1(p_id,p_expected_revision,p_actor,p_now);
  END IF;

  IF pg_catalog.to_regprocedure('public.portal_stage_queue_cancel_for_content_v1(bigint,bigint,bigint)') IS NOT NULL THEN
    PERFORM public.portal_stage_queue_cancel_for_content_v1(p_id,p_actor,p_now);
  END IF;
  DELETE FROM portal_migration_v1.published WHERE document_id=p_id;
  was_public:=FOUND;
  IF was_public THEN
    INSERT INTO portal_migration_v1.publication_events(document_id,id,revision,action,occurred_at)
      SELECT p_id,COALESCE(MAX(e.id),0)+1,rev,'withdraw',p_now
        FROM portal_migration_v1.publication_events e;
  END IF;
  IF p_action='delete' THEN
    UPDATE portal_migration_v1.documents d SET deleted_at=p_now,updated_at=p_now,revision=rev+1
      WHERE d.id=p_id;
  ELSIF NOT was_public THEN
    RETURN false;
  END IF;

  INSERT INTO portal_migration_v1.audit_events(id,administrator_id,action,subject_id,occurred_at)
    SELECT COALESCE(MAX(a.id),0)+1,p_actor,
      CASE WHEN p_action='delete' THEN 'draft.delete' ELSE 'withdraw' END,p_id,p_now
      FROM portal_migration_v1.audit_events a;
  RETURN true;
END;
$transition$;
$stage_new_transition_ddl$;
  REVOKE ALL ON FUNCTION public.portal_stage_new_draft_transition_v1(bigint,bigint,bigint,bigint,text)
    FROM PUBLIC,anon,authenticated;
  GRANT EXECUTE ON FUNCTION public.portal_stage_new_draft_transition_v1(bigint,bigint,bigint,bigint,text)
    TO service_role;
  GRANT UPDATE (deleted_at,updated_at,revision) ON portal_migration_v1.documents TO service_role;
  GRANT DELETE ON portal_migration_v1.published TO service_role;
END
$stage_new_transition_install$;
