-- 仅用于临时 PostgreSQL 回环联测，不应在托管资源运行或云端打包。
BEGIN;
DO $install$
DECLARE lab_marker text;
BEGIN
  IF pg_catalog.to_regprocedure('public.portal_stage_probe_v1()') IS NULL
     OR pg_catalog.to_regclass('portal_migration_v1.stage_reviewable_comments_v1') IS NULL
     OR pg_catalog.to_regrole('portal_local_comment_writer') IS NULL THEN
    RAISE EXCEPTION 'missing local isolated fixtures';
  END IF;
  SELECT marker INTO STRICT lab_marker FROM public.portal_stage_probe_v1();
  IF lab_marker IS DISTINCT FROM 'portal-stage-synthetic-v1' THEN
    RAISE EXCEPTION 'unexpected isolated staging marker';
  END IF;
END
$install$;

CREATE FUNCTION public.portal_local_submit_comment_v1(
  p_kind text, p_nickname text, p_text text, p_now bigint
) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog
AS $rpc$
DECLARE topic_id bigint; new_id bigint;
BEGIN
  IF p_kind IS NULL OR p_kind NOT IN ('post','moment')
     OR p_nickname IS NULL OR pg_catalog.char_length(p_nickname) NOT BETWEEN 11 AND 40
     OR p_nickname COLLATE "C" !~ '^Synthetic [ -~]+$'
     OR p_text IS NULL OR pg_catalog.char_length(p_text) NOT BETWEEN 11 AND 410
     OR p_text COLLATE "C" !~ '^Synthetic [ -~]+$'
     OR p_now IS NULL OR p_now < 60000 THEN
    RAISE EXCEPTION USING ERRCODE='22023', MESSAGE='invalid synthetic input';
  END IF;
  -- 发布、下架、审核和提交共用锁，计数与插入不可分开。
  PERFORM pg_catalog.pg_advisory_xact_lock(34084170);
  SELECT p.document_id INTO topic_id FROM portal_migration_v1.published p
    WHERE p.kind=p_kind AND
      ((p.document_id=7600011 AND p.kind='post' AND p.slug='portal-stage-blog-first')
        OR (p.document_id=7600012 AND p.kind='moment' AND p.slug='portal-stage-moment-first'));
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='P7201', MESSAGE='missing fixture'; END IF;
  IF EXISTS (SELECT 1 FROM portal_migration_v1.closed_comment_threads c WHERE c.document_id=topic_id)
     OR EXISTS (SELECT 1 FROM portal_migration_v1.interaction_policy i WHERE i.key='comments' AND i.enabled=0) THEN
    RAISE EXCEPTION USING ERRCODE='P7203', MESSAGE='closed discussion';
  END IF;
  IF EXISTS (
    SELECT 1
    FROM portal_migration_v1.comments c WHERE c.id BETWEEN 7610101 AND 7610120 AND c.created_at > p_now-60000
    HAVING count(*) FILTER (WHERE c.document_id=topic_id) >= 3 OR count(*) >= 5
  ) THEN RAISE EXCEPTION USING ERRCODE='P7202', MESSAGE='rate limited'; END IF;
  SELECT fixture.id INTO new_id FROM pg_catalog.generate_series(7610101,7610120) AS fixture(id)
    WHERE NOT EXISTS (SELECT 1 FROM portal_migration_v1.comments c WHERE c.id=fixture.id)
    ORDER BY fixture.id LIMIT 1;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='P7204', MESSAGE='local fixture capacity exhausted'; END IF;
  INSERT INTO portal_migration_v1.comments(id,document_id,nickname,text,state,created_at)
    VALUES(new_id,topic_id,p_nickname,p_text,'pending',p_now);
  RETURN true;
END
$rpc$;

REVOKE ALL ON FUNCTION public.portal_local_submit_comment_v1(text,text,text,bigint)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.portal_local_submit_comment_v1(text,text,text,bigint)
  TO portal_local_comment_writer;
COMMIT;
