-- 隔离合成稿版本恢复：追加新修订，不对 published 或 publication_events 写入。
DO $stage_restore_install$
DECLARE lab_marker text;
BEGIN
  IF pg_catalog.to_regprocedure('public.portal_stage_probe_v1()') IS NULL
     OR pg_catalog.to_regclass('portal_migration_v1.documents') IS NULL
     OR pg_catalog.to_regclass('portal_migration_v1.revisions') IS NULL
     OR pg_catalog.to_regclass('portal_migration_v1.audit_events') IS NULL THEN
    RAISE EXCEPTION 'missing isolated staging marker or schema';
  END IF;
  SELECT marker INTO STRICT lab_marker FROM public.portal_stage_probe_v1();
  IF lab_marker IS DISTINCT FROM 'portal-stage-synthetic-v1' THEN
    RAISE EXCEPTION 'unexpected isolated staging marker';
  END IF;
  EXECUTE $stage_restore_ddl$
CREATE FUNCTION public.portal_stage_restore_revision_v1(
  p_id bigint, p_expected_revision bigint, p_from bigint, p_actor bigint, p_now bigint
) RETURNS TABLE(id text, kind text, slug text, title text, markdown text, revision text, updated_at text)
LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog
AS $rpc$
DECLARE
  doc_kind text;
  doc_slug text;
  current_revision bigint;
  past_title text;
  past_markdown text;
  next_revision bigint;
BEGIN
  IF p_id IS NULL OR p_id NOT IN (7600011,7600012)
     OR p_actor IS DISTINCT FROM 7600001 THEN
    RAISE EXCEPTION USING ERRCODE = 'P7101', MESSAGE = 'missing document';
  END IF;
  IF p_expected_revision IS NULL OR p_from IS NULL OR p_from < 1
     OR p_expected_revision <= p_from OR p_expected_revision >= 9007199254740991
     OR p_now IS NULL OR p_now < 1 OR p_now > 9007199254740991 THEN
    RAISE EXCEPTION USING ERRCODE = '22004', MESSAGE = 'invalid restore request';
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(34084170);
  SELECT d.kind, d.slug, d.revision INTO doc_kind, doc_slug, current_revision
    FROM portal_migration_v1.documents d
    WHERE d.id = p_id AND d.deleted_at IS NULL
      AND ((d.id=7600011 AND d.kind='post' AND d.slug='portal-stage-blog-first')
       OR (d.id=7600012 AND d.kind='moment' AND d.slug='portal-stage-moment-first'))
    FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'P7101', MESSAGE = 'missing document';
  END IF;
  IF current_revision <> p_expected_revision THEN
    RAISE EXCEPTION USING ERRCODE = 'P7102', MESSAGE = 'stale document revision';
  END IF;

  SELECT r.title, r.markdown INTO past_title, past_markdown
    FROM portal_migration_v1.revisions r
    WHERE r.document_id=p_id AND r.revision=p_from AND r.slug=doc_slug
      AND r.title LIKE 'Synthetic %' AND r.markdown LIKE 'Synthetic %'
      AND pg_catalog.length(r.title)<=128 AND pg_catalog.length(r.markdown)<=1024
      AND r.title COLLATE "C" ~ '^[ -~]+$' AND r.markdown COLLATE "C" ~ '^[ -~]+$';
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'P7101', MESSAGE = 'missing historical revision';
  END IF;
  next_revision := current_revision + 1;

  UPDATE portal_migration_v1.documents d SET title=past_title, markdown=past_markdown,
    revision=next_revision, updated_at=p_now WHERE d.id=p_id;
  INSERT INTO portal_migration_v1.revisions
    (document_id,revision,slug,title,markdown,created_at)
    VALUES (p_id,next_revision,doc_slug,past_title,past_markdown,p_now);
  INSERT INTO portal_migration_v1.audit_events
    (id,administrator_id,action,subject_id,occurred_at)
    SELECT COALESCE(MAX(a.id),0)+1,p_actor,'draft.restore',p_id,p_now
      FROM portal_migration_v1.audit_events a;
  RETURN QUERY SELECT p_id::text,doc_kind,doc_slug,past_title,past_markdown,next_revision::text,p_now::text;
END;
$rpc$;

CREATE FUNCTION public.portal_stage_revision_history_v1(p_id bigint,p_actor bigint)
RETURNS TABLE(revision text,title text,created_at text)
LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path = pg_catalog
AS $history$
DECLARE target_slug text;
BEGIN
  IF p_id IS NULL OR p_id NOT IN (7600011,7600012)
     OR p_actor IS DISTINCT FROM 7600001 THEN
    RAISE EXCEPTION USING ERRCODE = 'P7101', MESSAGE = 'missing document';
  END IF;
  SELECT d.slug INTO target_slug FROM portal_migration_v1.documents d
    WHERE d.id=p_id AND d.deleted_at IS NULL AND
      ((d.id=7600011 AND d.kind='post' AND d.slug='portal-stage-blog-first')
       OR (d.id=7600012 AND d.kind='moment' AND d.slug='portal-stage-moment-first'));
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'P7101', MESSAGE = 'missing document';
  END IF;
  RETURN QUERY SELECT r.revision::text,r.title,r.created_at::text
    FROM portal_migration_v1.revisions r
    WHERE r.document_id=p_id AND r.slug=target_slug
      AND r.revision BETWEEN 1 AND 9007199254740990
      AND r.created_at BETWEEN 1 AND 9007199254740991
      AND r.title COLLATE "C" ~ '^Synthetic [ -~]{1,118}$'
    ORDER BY r.revision DESC LIMIT 8;
END;
$history$;
$stage_restore_ddl$;
  REVOKE ALL ON FUNCTION public.portal_stage_revision_history_v1(bigint,bigint)
    FROM PUBLIC, anon, authenticated;
  GRANT EXECUTE ON FUNCTION public.portal_stage_revision_history_v1(bigint,bigint)
    TO service_role;
  REVOKE ALL ON FUNCTION public.portal_stage_restore_revision_v1(bigint,bigint,bigint,bigint,bigint)
    FROM PUBLIC, anon, authenticated;
  GRANT EXECUTE ON FUNCTION public.portal_stage_restore_revision_v1(bigint,bigint,bigint,bigint,bigint)
    TO service_role;
  GRANT UPDATE (title,markdown,updated_at) ON portal_migration_v1.documents TO service_role;
  GRANT SELECT,INSERT ON portal_migration_v1.revisions TO service_role;
END
$stage_restore_install$;
