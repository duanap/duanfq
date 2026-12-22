-- 仅用于本机临时数据库，不在 Makers 工件或托管数据库启用。
BEGIN;
DO $install$
DECLARE lab_marker text;
BEGIN
  IF pg_catalog.to_regprocedure('public.portal_stage_probe_v1()') IS NULL
     OR pg_catalog.to_regclass('portal_migration_v1.reactions') IS NULL
     OR pg_catalog.to_regrole('portal_local_reaction_actor') IS NULL THEN
    RAISE EXCEPTION 'missing isolated reaction fixtures';
  END IF;
  SELECT marker INTO STRICT lab_marker FROM public.portal_stage_probe_v1();
  IF lab_marker IS DISTINCT FROM 'portal-stage-synthetic-v1' THEN
    RAISE EXCEPTION 'unexpected isolated staging marker';
  END IF;
END
$install$;

CREATE FUNCTION public.portal_local_reaction_v1(
  p_digest text, p_active boolean, p_now bigint
) RETURNS TABLE (count integer, active boolean)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog
AS $rpc$
DECLARE target bigint;
BEGIN
  IF p_digest IS NULL OR p_digest COLLATE "C" !~ '^[a-f0-9]{64}$'
     OR p_now IS NULL OR p_now <= 0 THEN
    RAISE EXCEPTION USING ERRCODE='22023', MESSAGE='invalid synthetic reaction';
  END IF;
  -- 发布、撤回、点赞写入和返回聚合共享事务顺序。
  PERFORM pg_catalog.pg_advisory_xact_lock(34084170);
  SELECT p.document_id INTO target FROM portal_migration_v1.published p
    WHERE p.document_id=7600012 AND p.kind='moment' AND p.slug='portal-stage-moment-first';
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='P7301', MESSAGE='missing fixture'; END IF;
  IF p_active IS NOT NULL AND EXISTS (
    SELECT 1 FROM portal_migration_v1.interaction_policy WHERE key='likes' AND enabled=0
  ) THEN RAISE EXCEPTION USING ERRCODE='P7302', MESSAGE='reactions closed'; END IF;
  IF p_active IS TRUE THEN
    INSERT INTO portal_migration_v1.reactions(document_id,visitor_digest,created_at)
      VALUES(target,p_digest,p_now)
      ON CONFLICT (document_id,visitor_digest) DO NOTHING;
  ELSIF p_active IS FALSE THEN
    DELETE FROM portal_migration_v1.reactions r WHERE r.document_id=target AND r.visitor_digest=p_digest;
  END IF;

  RETURN QUERY SELECT pg_catalog.count(*)::integer,
    COALESCE(pg_catalog.bool_or(r.visitor_digest=p_digest),false)
    FROM portal_migration_v1.reactions r WHERE r.document_id=target;
END
$rpc$;

REVOKE ALL ON FUNCTION public.portal_local_reaction_v1(text,boolean,bigint)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.portal_local_reaction_v1(text,boolean,bigint)
  TO portal_local_reaction_actor;
COMMIT;
