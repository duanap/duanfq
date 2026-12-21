DO $bootstrap$
BEGIN
  IF (SELECT count(*) FROM pg_catalog.pg_roles WHERE rolname IN ('service_role', 'anon', 'authenticated')) <> 3
     OR to_regprocedure('public.portal_stage_probe_v1()') IS NOT NULL THEN
    RAISE EXCEPTION 'refusing unexpected staging configuration';
  END IF;
  EXECUTE $statement$
    CREATE FUNCTION public.portal_stage_probe_v1()
    RETURNS TABLE (marker text)
    LANGUAGE SQL STABLE SECURITY INVOKER
    SET search_path = pg_catalog
    AS $body$ SELECT 'portal-stage-synthetic-v1'::text $body$
  $statement$;
  REVOKE ALL ON FUNCTION public.portal_stage_probe_v1() FROM PUBLIC, anon, authenticated;
  GRANT EXECUTE ON FUNCTION public.portal_stage_probe_v1() TO service_role;
END
$bootstrap$;
