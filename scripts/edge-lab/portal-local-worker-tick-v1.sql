-- 仅本机临时托管形态库。调用已有合成队列，不需托管定时器。
BEGIN;
DO $install$
DECLARE lab_marker text;
BEGIN
  IF pg_catalog.to_regprocedure('public.portal_stage_probe_v1()') IS NULL
     OR pg_catalog.to_regprocedure('public.portal_stage_queue_sweep_v1(bigint,integer)') IS NULL
     OR pg_catalog.to_regrole('portal_local_queue_worker') IS NULL THEN
    RAISE EXCEPTION 'missing isolated queue worker fixtures';
  END IF;
  SELECT marker INTO STRICT lab_marker FROM public.portal_stage_probe_v1();
  IF lab_marker IS DISTINCT FROM 'portal-stage-synthetic-v1' THEN
    RAISE EXCEPTION 'unexpected isolated staging marker';
  END IF;
END
$install$;

CREATE FUNCTION public.portal_local_queue_tick_v1(p_now bigint,p_limit integer)
RETURNS TABLE(done integer,stale integer)
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog
AS $tick$
  SELECT next.done,next.stale FROM public.portal_stage_queue_sweep_v1(p_now,p_limit) AS next;
$tick$;

REVOKE ALL ON FUNCTION public.portal_local_queue_tick_v1(bigint,integer)
  FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.portal_local_queue_tick_v1(bigint,integer)
  TO portal_local_queue_worker;
COMMIT;
