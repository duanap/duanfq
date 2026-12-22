-- 仅服务有测试标识的合成数据库，不写 published。
DO $stage_draft_edit_install$
DECLARE marker text;
BEGIN
  IF pg_catalog.to_regprocedure('public.portal_stage_probe_v1()') IS NULL
     OR pg_catalog.to_regclass('portal_migration_v1.documents') IS NULL
     OR pg_catalog.to_regclass('portal_migration_v1.revisions') IS NULL
     OR pg_catalog.to_regclass('portal_migration_v1.audit_events') IS NULL THEN
    RAISE EXCEPTION 'missing isolated staging marker or schema';
  END IF;
  SELECT p.marker INTO STRICT marker FROM public.portal_stage_probe_v1() p;
  IF marker IS DISTINCT FROM 'portal-stage-synthetic-v1' THEN
    RAISE EXCEPTION 'unexpected isolated staging marker';
  END IF;
  EXECUTE $stage_draft_ddl$
CREATE FUNCTION public.portal_stage_draft_read_v1(p_id bigint,p_actor bigint)
RETURNS TABLE(id text,kind text,slug text,title text,markdown text,revision text,updated_at text)
LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path=pg_catalog
AS $draft$
BEGIN
  IF p_id IS NULL OR (p_id NOT IN (7600011,7600012) AND p_id NOT BETWEEN 7600101 AND 7600120) OR p_actor IS DISTINCT FROM 7600001 THEN
    RAISE EXCEPTION USING ERRCODE='P7101', MESSAGE='missing document';
  END IF;
  RETURN QUERY SELECT d.id::text,d.kind,d.slug,d.title,d.markdown,d.revision::text,d.updated_at::text
    FROM portal_migration_v1.documents d WHERE d.id=p_id AND d.deleted_at IS NULL
      AND ((d.id=7600011 AND d.kind='post' AND d.slug='portal-stage-blog-first')
        OR (d.id=7600012 AND d.kind='moment' AND d.slug='portal-stage-moment-first')
        OR (d.id BETWEEN 7600101 AND 7600120 AND d.kind='post' AND pg_catalog.length(d.slug)<=55
          AND d.slug COLLATE "C" ~ '^portal-stage-post-[a-z0-9]+(-[a-z0-9]+)*$'))
      AND d.title COLLATE "C" ~ '^Synthetic [ -~]{1,118}$'
      AND d.markdown COLLATE "C" ~ '^Synthetic [ -~]+$' AND pg_catalog.length(d.markdown)<=1024
      AND d.revision BETWEEN 1 AND 9007199254740991
      AND d.updated_at BETWEEN 1 AND 9007199254740991;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='P7101', MESSAGE='missing document'; END IF;
END;
$draft$;

CREATE FUNCTION public.portal_stage_draft_edit_v1(
  p_id bigint,p_expected_revision bigint,p_expected_slug text,p_title text,p_markdown text,p_actor bigint,p_now bigint
) RETURNS TABLE(id text,kind text,slug text,title text,markdown text,revision text,updated_at text)
LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog
AS $edit$
DECLARE draft_kind text; draft_slug text; rev bigint;
BEGIN
  IF p_id IS NULL OR (p_id NOT IN (7600011,7600012) AND p_id NOT BETWEEN 7600101 AND 7600120) OR p_actor IS DISTINCT FROM 7600001 THEN
    RAISE EXCEPTION USING ERRCODE='P7101', MESSAGE='missing document';
  END IF;
  IF p_expected_revision IS NULL OR p_expected_revision < 1 OR p_expected_revision >= 9007199254740991
     OR p_now IS NULL OR p_now < 1 OR p_now > 9007199254740991
     OR p_title IS NULL OR p_title COLLATE "C" !~ '^Synthetic [ -~]{1,118}$'
     OR p_markdown IS NULL OR (pg_catalog.length(p_markdown)>1024 OR p_markdown COLLATE "C" !~ '^Synthetic [ -~]+$') THEN
    RAISE EXCEPTION USING ERRCODE='22004', MESSAGE='invalid draft edit';
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(34084170);
  SELECT d.kind,d.slug,d.revision INTO draft_kind,draft_slug,rev
    FROM portal_migration_v1.documents d WHERE d.id=p_id AND d.deleted_at IS NULL
      AND ((d.id=7600011 AND d.kind='post' AND d.slug='portal-stage-blog-first')
        OR (d.id=7600012 AND d.kind='moment' AND d.slug='portal-stage-moment-first')
        OR (d.id BETWEEN 7600101 AND 7600120 AND d.kind='post' AND pg_catalog.length(d.slug)<=55
          AND d.slug COLLATE "C" ~ '^portal-stage-post-[a-z0-9]+(-[a-z0-9]+)*$'))
      AND d.title COLLATE "C" ~ '^Synthetic [ -~]{1,118}$'
      AND d.markdown COLLATE "C" ~ '^Synthetic [ -~]+$' AND pg_catalog.length(d.markdown)<=1024
       AND d.slug=p_expected_slug
    FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='P7101', MESSAGE='missing document'; END IF;
  IF rev <> p_expected_revision THEN RAISE EXCEPTION USING ERRCODE='P7102', MESSAGE='stale document revision'; END IF;
  rev:=rev+1;

  UPDATE portal_migration_v1.documents d SET title=p_title,markdown=p_markdown,revision=rev,updated_at=p_now
    WHERE d.id=p_id;
  INSERT INTO portal_migration_v1.revisions(document_id,revision,slug,title,markdown,created_at)
    VALUES (p_id,rev,draft_slug,p_title,p_markdown,p_now);
  INSERT INTO portal_migration_v1.audit_events(id,administrator_id,action,subject_id,occurred_at)
    SELECT COALESCE(MAX(a.id),0)+1,p_actor,'draft.update',p_id,p_now
      FROM portal_migration_v1.audit_events a;
  RETURN QUERY SELECT p_id::text,draft_kind,draft_slug,p_title,p_markdown,rev::text,p_now::text;
END;
$edit$;
CREATE FUNCTION public.portal_stage_draft_create_v1(
  p_kind text,p_slug text,p_title text,p_markdown text,p_actor bigint,p_now bigint
) RETURNS TABLE(id text,kind text,slug text,title text,markdown text,revision text,updated_at text)
LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog
AS $draft_create$
DECLARE assigned bigint; inserted bigint;
BEGIN
  IF p_actor IS DISTINCT FROM 7600001 THEN
    RAISE EXCEPTION USING ERRCODE='P7101', MESSAGE='missing actor';
  END IF;
  IF p_kind IS DISTINCT FROM 'post' OR p_slug IS NULL OR pg_catalog.length(p_slug)>55
     OR p_slug COLLATE "C" !~ '^portal-stage-post-[a-z0-9]+(-[a-z0-9]+)*$'
     OR p_now IS NULL OR p_now < 1 OR p_now > 9007199254740991
     OR p_title IS NULL OR p_title COLLATE "C" !~ '^Synthetic [ -~]{1,118}$'
     OR p_markdown IS NULL OR pg_catalog.length(p_markdown)>1024
     OR p_markdown COLLATE "C" !~ '^Synthetic [ -~]+$' THEN
    RAISE EXCEPTION USING ERRCODE='22004', MESSAGE='invalid draft input';
  END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(34084170);
  SELECT ids.num INTO assigned FROM pg_catalog.generate_series(7600101,7600120) ids(num)
    WHERE NOT EXISTS (SELECT 1 FROM portal_migration_v1.documents d WHERE d.id=ids.num)
    ORDER BY ids.num LIMIT 1;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='P7103', MESSAGE='fixture capacity'; END IF;
  INSERT INTO portal_migration_v1.documents AS d(id,kind,slug,title,markdown,revision,updated_at)
    VALUES (assigned,p_kind,p_slug,p_title,p_markdown,1,p_now) ON CONFLICT DO NOTHING RETURNING d.id INTO inserted;
  IF inserted IS NULL THEN RAISE EXCEPTION USING ERRCODE='P7102', MESSAGE='duplicate path'; END IF;
  INSERT INTO portal_migration_v1.revisions (document_id,revision,slug,title,markdown,created_at)
    VALUES (inserted,1,p_slug,p_title,p_markdown,p_now);
  INSERT INTO portal_migration_v1.audit_events (id,administrator_id,action,subject_id,occurred_at)
    SELECT COALESCE(MAX(a.id),0)+1,p_actor,'draft.create',inserted,p_now FROM portal_migration_v1.audit_events a;
  RETURN QUERY SELECT inserted::text,p_kind,p_slug,p_title,p_markdown,'1'::text,p_now::text;
END;
$draft_create$;

CREATE FUNCTION public.portal_stage_draft_list_v1(p_kind text,p_offset integer,p_limit integer,p_actor bigint)
RETURNS TABLE(id text,kind text,slug text,title text,revision text,updated_at text)
LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog
AS $draft_list$
  SELECT d.id::text,d.kind,d.slug,d.title,d.revision::text,d.updated_at::text
  FROM portal_migration_v1.documents d
  WHERE p_actor=7600001 AND p_kind IN ('post','moment') AND p_offset BETWEEN 0 AND 190
    AND p_limit BETWEEN 2 AND 11 AND d.kind=p_kind AND d.deleted_at IS NULL
    AND ((d.id=7600011 AND d.kind='post' AND d.slug='portal-stage-blog-first')
      OR (d.id=7600012 AND d.kind='moment' AND d.slug='portal-stage-moment-first')
      OR (d.id BETWEEN 7600101 AND 7600120 AND d.kind='post' AND pg_catalog.length(d.slug)<=55
        AND d.slug COLLATE "C" ~ '^portal-stage-post-[a-z0-9]+(-[a-z0-9]+)*$'))
    AND d.title COLLATE "C" ~ '^Synthetic [ -~]{1,118}$'
  ORDER BY d.updated_at DESC,d.id DESC
  OFFSET GREATEST(0,LEAST(p_offset,190)) LIMIT GREATEST(0,LEAST(p_limit,11));
$draft_list$;
$stage_draft_ddl$;
  REVOKE ALL ON FUNCTION public.portal_stage_draft_create_v1(text,text,text,text,bigint,bigint),
    public.portal_stage_draft_list_v1(text,integer,integer,bigint) FROM PUBLIC,anon,authenticated;
  GRANT EXECUTE ON FUNCTION public.portal_stage_draft_create_v1(text,text,text,text,bigint,bigint),
    public.portal_stage_draft_list_v1(text,integer,integer,bigint) TO service_role;
  GRANT INSERT ON portal_migration_v1.documents TO service_role;
  REVOKE ALL ON FUNCTION public.portal_stage_draft_read_v1(bigint,bigint),
    public.portal_stage_draft_edit_v1(bigint,bigint,text,text,text,bigint,bigint)
    FROM PUBLIC,anon,authenticated;
  GRANT EXECUTE ON FUNCTION public.portal_stage_draft_read_v1(bigint,bigint),
    public.portal_stage_draft_edit_v1(bigint,bigint,text,text,text,bigint,bigint) TO service_role;
  GRANT UPDATE (revision,title,markdown,updated_at) ON portal_migration_v1.documents TO service_role;
  GRANT INSERT ON portal_migration_v1.revisions TO service_role;
END
$stage_draft_edit_install$;
