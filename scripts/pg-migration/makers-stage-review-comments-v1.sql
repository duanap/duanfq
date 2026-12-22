-- 隔离演练专用。只让合成管理员审核约定 ID 范围的合成评论。
BEGIN;
DO $install$
DECLARE lab_marker text;
BEGIN
  IF pg_catalog.to_regprocedure('public.portal_stage_probe_v1()') IS NULL
     OR pg_catalog.to_regclass('portal_migration_v1.comments') IS NULL
     OR pg_catalog.to_regclass('portal_migration_v1.audit_events') IS NULL THEN
    RAISE EXCEPTION 'missing isolated staging marker or schema';
  END IF;
  SELECT marker INTO STRICT lab_marker FROM public.portal_stage_probe_v1();
  IF lab_marker IS DISTINCT FROM 'portal-stage-synthetic-v1' THEN
    RAISE EXCEPTION 'unexpected isolated staging marker';
  END IF;
END
$install$;

CREATE VIEW portal_migration_v1.stage_reviewable_comments_v1
WITH (security_barrier=true, security_invoker=true) AS
SELECT c.id,c.document_id,c.nickname,c.text,c.state,c.pinned,c.created_at,p.kind,p.slug
FROM portal_migration_v1.comments c
JOIN portal_migration_v1.published p ON p.document_id=c.document_id
WHERE (c.id BETWEEN 7610001 AND 7610020 OR c.id BETWEEN 7610101 AND 7610120)
  AND ((p.document_id=7600011 AND p.kind='post' AND p.slug='portal-stage-blog-first')
    OR (p.document_id=7600012 AND p.kind='moment' AND p.slug='portal-stage-moment-first'))
  AND c.nickname COLLATE "C" ~ '^Synthetic [ -~]{1,30}$'
  AND pg_catalog.char_length(c.text) BETWEEN 11 AND 410
  AND c.text COLLATE "C" ~ '^Synthetic [ -~]+$'
  AND c.administrator=0 AND c.state <> 'deleted';

CREATE FUNCTION public.portal_stage_review_comments_list_v1(
  p_actor bigint, p_state text, p_limit integer, p_offset integer
) RETURNS TABLE (id text,nickname text,text text,state text,pinned integer,kind text,slug text)
LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path = pg_catalog
AS $rpc$
BEGIN
  IF p_actor IS DISTINCT FROM 7600001 OR p_state IS NULL
    OR p_state NOT IN ('pending','approved','rejected','hidden')
    OR p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 11
    OR p_offset IS NULL OR p_offset NOT BETWEEN 0 AND 40 THEN
    RAISE EXCEPTION USING ERRCODE='22023', MESSAGE='invalid list arguments';
  END IF;
  RETURN QUERY SELECT r.id::text,r.nickname,r.text,r.state,r.pinned::integer,r.kind,r.slug
    FROM portal_migration_v1.stage_reviewable_comments_v1 r WHERE r.state=p_state
    ORDER BY r.created_at DESC,r.id DESC LIMIT p_limit OFFSET p_offset;
END
$rpc$;

CREATE FUNCTION public.portal_stage_review_comment_v1(
  p_actor bigint, p_id bigint, p_state text, p_pinned integer, p_now bigint
) RETURNS boolean
LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog
AS $rpc$
DECLARE old_state text; old_pinned bigint;
BEGIN
  IF p_actor IS DISTINCT FROM 7600001 OR p_id IS NULL OR (p_id NOT BETWEEN 7610001 AND 7610020 AND p_id NOT BETWEEN 7610101 AND 7610120) THEN
    RAISE EXCEPTION USING ERRCODE='P7101', MESSAGE='unknown fixture';
  END IF;
  IF p_state IS NULL OR p_state NOT IN ('approved','rejected','hidden') OR p_pinned IS NULL
    OR p_pinned NOT IN (0,1) OR (p_state <> 'approved' AND p_pinned <> 0)
    OR p_now IS NULL OR p_now < 1 THEN
    RAISE EXCEPTION USING ERRCODE='22023', MESSAGE='invalid review arguments';
  END IF;
  -- 和发布、下架共用事务锁，审核不会让已下架主题重新公开。
  PERFORM pg_catalog.pg_advisory_xact_lock(34084170);
  SELECT r.state,r.pinned INTO old_state,old_pinned
    FROM portal_migration_v1.stage_reviewable_comments_v1 r WHERE r.id=p_id;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='P7101', MESSAGE='unknown fixture'; END IF;
  IF old_state=p_state AND old_pinned=p_pinned THEN RETURN false; END IF;
  IF p_state='hidden' AND old_state <> 'approved' THEN
    RAISE EXCEPTION USING ERRCODE='P7102', MESSAGE='invalid review transition';
  END IF;
  UPDATE portal_migration_v1.comments c SET state=p_state,pinned=p_pinned,moderated_at=p_now WHERE c.id=p_id;
  INSERT INTO portal_migration_v1.audit_events
    (id,administrator_id,action,subject_id,occurred_at)
    SELECT COALESCE(MAX(id),0)+1,p_actor,'comment:'||p_state,p_id,p_now
      FROM portal_migration_v1.audit_events;
  RETURN true;
END
$rpc$;

REVOKE ALL ON portal_migration_v1.stage_reviewable_comments_v1 FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.portal_stage_review_comments_list_v1(bigint,text,integer,integer),
  public.portal_stage_review_comment_v1(bigint,bigint,text,integer,bigint) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.portal_stage_review_comments_list_v1(bigint,text,integer,integer),
  public.portal_stage_review_comment_v1(bigint,bigint,text,integer,bigint) TO service_role;
GRANT USAGE ON SCHEMA portal_migration_v1 TO service_role;
GRANT SELECT ON portal_migration_v1.stage_reviewable_comments_v1 TO service_role;
GRANT SELECT(id,document_id,nickname,text,state,pinned,created_at,administrator),
 UPDATE(state,pinned,moderated_at) ON portal_migration_v1.comments TO service_role;
GRANT SELECT(document_id,kind,slug) ON portal_migration_v1.published TO service_role;
GRANT SELECT(id), INSERT ON portal_migration_v1.audit_events TO service_role;
COMMIT;
