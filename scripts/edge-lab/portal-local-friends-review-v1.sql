-- 本机隔离友链：不在托管 DB 安装，不添加公网申请。
BEGIN;
DO $install$
DECLARE lab_marker text;
BEGIN
  IF pg_catalog.to_regprocedure('public.portal_stage_probe_v1()') IS NULL
     OR pg_catalog.to_regrole('portal_local_friend_writer') IS NULL
     OR pg_catalog.to_regclass('portal_migration_v1.friend_applications') IS NULL THEN
    RAISE EXCEPTION 'missing isolated friend fixtures';
  END IF;
  SELECT marker INTO STRICT lab_marker FROM public.portal_stage_probe_v1();
  IF lab_marker IS DISTINCT FROM 'portal-stage-synthetic-v1' THEN
    RAISE EXCEPTION 'unexpected isolated staging marker';
  END IF;
END
$install$;

CREATE VIEW portal_migration_v1.stage_reviewable_friends_v1
WITH (security_barrier=true, security_invoker=true) AS
SELECT f.id,f.name,f.url,f.summary,f.state,f.created_at
FROM portal_migration_v1.friend_applications f
WHERE f.id BETWEEN 7620001 AND 7620020 AND f.state <> 'deleted'
  AND f.url COLLATE "C" ~ '^https://portal-friend-[a-z0-9]{1,24}[.]example[.]test/$'
  AND f.name COLLATE "C" ~ '^Synthetic [ -~]{1,50}$'
  AND pg_catalog.length(f.summary) BETWEEN 11 AND 410
  AND f.summary COLLATE "C" ~ '^Synthetic [ -~]+$';

CREATE FUNCTION public.portal_local_submit_friend_v1(
  p_name text,p_url text,p_summary text,p_now bigint
) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog
AS $rpc$
DECLARE new_id bigint;
BEGIN
  IF p_name IS NULL OR p_name COLLATE "C" !~ '^Synthetic [ -~]{1,50}$'
    OR p_summary IS NULL OR pg_catalog.length(p_summary) NOT BETWEEN 11 AND 410
    OR p_summary COLLATE "C" !~ '^Synthetic [ -~]+$'
    OR p_url IS NULL OR p_url COLLATE "C" !~ '^https://portal-friend-[a-z0-9]{1,24}[.]example[.]test/$'
    OR p_now IS NULL OR p_now < 60000 THEN
    RAISE EXCEPTION USING ERRCODE='22023', MESSAGE='invalid synthetic friend';
  END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(34084170);
  IF EXISTS (SELECT 1 FROM portal_migration_v1.interaction_policy i WHERE i.key='friends' AND i.enabled=0) THEN
    RAISE EXCEPTION USING ERRCODE='P7203', MESSAGE='closed application';
  END IF;
  IF EXISTS (SELECT 1 FROM portal_migration_v1.friend_applications f WHERE f.url=p_url AND f.state IN ('pending','approved')) THEN
    RAISE EXCEPTION USING ERRCODE='P7205', MESSAGE='existing application';
  END IF;
  IF (SELECT count(*) FROM portal_migration_v1.friend_applications f
    WHERE f.id BETWEEN 7620001 AND 7620020 AND f.created_at > p_now-60000) >= 3 THEN
    RAISE EXCEPTION USING ERRCODE='P7202', MESSAGE='rate limited';
  END IF;
  SELECT slot.id INTO new_id FROM pg_catalog.generate_series(7620001,7620020) AS slot(id)
    WHERE NOT EXISTS (SELECT 1 FROM portal_migration_v1.friend_applications f WHERE f.id=slot.id)
    ORDER BY slot.id LIMIT 1;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='P7204', MESSAGE='fixture capacity exhausted'; END IF;
  INSERT INTO portal_migration_v1.friend_applications (id,name,url,summary,state,created_at)
    VALUES(new_id,p_name,p_url,p_summary,'pending',p_now);
  RETURN true;
END
$rpc$;

CREATE FUNCTION public.portal_stage_review_friends_list_v1(p_actor bigint,p_state text,p_limit integer,p_offset integer)
RETURNS TABLE(id text,name text,url text,summary text,state text)
LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path=pg_catalog
AS $rpc$
BEGIN
  IF p_actor IS DISTINCT FROM 7600001 OR p_state IS NULL OR p_state NOT IN ('pending','approved','rejected','hidden')
    OR p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 11 OR p_offset IS NULL OR p_offset NOT BETWEEN 0 AND 20 THEN
    RAISE EXCEPTION USING ERRCODE='22023', MESSAGE='invalid synthetic moderation';
  END IF;
  RETURN QUERY SELECT f.id::text,f.name,f.url,f.summary,f.state
    FROM portal_migration_v1.stage_reviewable_friends_v1 f WHERE f.state=p_state
    ORDER BY f.created_at DESC,f.id DESC LIMIT p_limit OFFSET p_offset;
END
$rpc$;

CREATE FUNCTION public.portal_stage_review_friend_v1(p_actor bigint,p_id bigint,p_state text,p_now bigint)
RETURNS boolean
LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog
AS $rpc$
DECLARE previous text;
BEGIN
  IF p_actor IS DISTINCT FROM 7600001 OR p_id IS NULL OR p_id NOT BETWEEN 7620001 AND 7620020 THEN
    RAISE EXCEPTION USING ERRCODE='P7101', MESSAGE='unknown synthetic application';
  END IF;
  IF p_state IS NULL OR p_state NOT IN ('approved','rejected','hidden') OR p_now IS NULL OR p_now <= 0 THEN
    RAISE EXCEPTION USING ERRCODE='22023', MESSAGE='invalid moderation request';
  END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(34084170);
  SELECT f.state INTO previous FROM portal_migration_v1.stage_reviewable_friends_v1 f WHERE f.id=p_id;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='P7101', MESSAGE='unknown synthetic application'; END IF;
  IF previous=p_state THEN RETURN false; END IF;
  IF p_state='hidden' AND previous <> 'approved' THEN
    RAISE EXCEPTION USING ERRCODE='P7102', MESSAGE='invalid transition';
  END IF;
  UPDATE portal_migration_v1.friend_applications f SET state=p_state,moderated_at=p_now WHERE f.id=p_id;
  INSERT INTO portal_migration_v1.audit_events(id,administrator_id,action,subject_id,occurred_at)
    SELECT COALESCE(MAX(id),0)+1,p_actor,'friend:'||p_state,p_id,p_now
     FROM portal_migration_v1.audit_events;
  RETURN true;
EXCEPTION WHEN unique_violation THEN
  RAISE EXCEPTION USING ERRCODE='P7102', MESSAGE='conflicting active application';
END
$rpc$;

REVOKE ALL ON portal_migration_v1.stage_reviewable_friends_v1 FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.portal_local_submit_friend_v1(text,text,text,bigint)
  FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION public.portal_stage_review_friends_list_v1(bigint,text,integer,integer),
  public.portal_stage_review_friend_v1(bigint,bigint,text,bigint) FROM PUBLIC,anon,authenticated,portal_local_friend_writer;
GRANT EXECUTE ON FUNCTION public.portal_local_submit_friend_v1(text,text,text,bigint) TO portal_local_friend_writer;
GRANT EXECUTE ON FUNCTION public.portal_stage_review_friends_list_v1(bigint,text,integer,integer),
  public.portal_stage_review_friend_v1(bigint,bigint,text,bigint) TO service_role;
GRANT USAGE ON SCHEMA portal_migration_v1 TO service_role;
GRANT SELECT ON portal_migration_v1.stage_reviewable_friends_v1 TO service_role;
GRANT SELECT(id,name,url,summary,state,created_at), UPDATE(state,moderated_at)
  ON portal_migration_v1.friend_applications TO service_role;
GRANT SELECT(id), INSERT ON portal_migration_v1.audit_events TO service_role;
COMMIT;
