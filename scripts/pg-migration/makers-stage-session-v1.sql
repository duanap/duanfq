-- 本机隔离合同；目标项目/数据库 ID 与绑定仍须另行核对。
DO $install$
DECLARE
  lab_marker text;
BEGIN
  IF (SELECT count(*) FROM pg_catalog.pg_roles WHERE rolname IN ('service_role','anon','authenticated')) <> 3
     OR pg_catalog.to_regprocedure('public.portal_stage_probe_v1()') IS NULL THEN
    RAISE EXCEPTION 'missing isolated staging prerequisites';
  END IF;
  SELECT marker INTO STRICT lab_marker FROM public.portal_stage_probe_v1();
  IF lab_marker IS DISTINCT FROM 'portal-stage-synthetic-v1' THEN
    RAISE EXCEPTION 'unexpected isolated staging marker';
  END IF;

  CREATE TABLE public.portal_stage_sessions_v1(
    token_digest TEXT PRIMARY KEY CHECK (token_digest ~ '^[0-9a-f]{64}$'),
    csrf TEXT NOT NULL CHECK (csrf ~ '^[A-Za-z0-9_-]{43}$'),
    administrator_id BIGINT NOT NULL CHECK (administrator_id=7600001),
    issued_at BIGINT NOT NULL,
    expires_at BIGINT NOT NULL,
    CHECK (expires_at::numeric-issued_at::numeric BETWEEN 600000 AND 1800000)
  );
  ALTER TABLE public.portal_stage_sessions_v1 ENABLE ROW LEVEL SECURITY;
  ALTER TABLE public.portal_stage_sessions_v1 FORCE ROW LEVEL SECURITY;
  REVOKE ALL ON public.portal_stage_sessions_v1 FROM PUBLIC, anon, authenticated, service_role;
  GRANT SELECT, INSERT, DELETE ON public.portal_stage_sessions_v1 TO service_role;
  CREATE POLICY stage_session_read ON public.portal_stage_sessions_v1 FOR SELECT TO service_role USING (true);
  CREATE POLICY stage_session_issue ON public.portal_stage_sessions_v1 FOR INSERT TO service_role WITH CHECK (true);
  CREATE POLICY stage_session_revoke ON public.portal_stage_sessions_v1 FOR DELETE TO service_role USING (true);

  CREATE TABLE public.portal_stage_admin_login_rate_v1(
    id SMALLINT PRIMARY KEY CHECK (id=1),
    minute_bucket BIGINT NOT NULL CHECK (minute_bucket>=0),
    attempts SMALLINT NOT NULL CHECK (attempts BETWEEN 1 AND 5)
  );
  ALTER TABLE public.portal_stage_admin_login_rate_v1 ENABLE ROW LEVEL SECURITY;
  ALTER TABLE public.portal_stage_admin_login_rate_v1 FORCE ROW LEVEL SECURITY;
  REVOKE ALL ON public.portal_stage_admin_login_rate_v1 FROM PUBLIC, anon, authenticated, service_role;
  GRANT SELECT, INSERT, UPDATE ON public.portal_stage_admin_login_rate_v1 TO service_role;
  CREATE POLICY stage_login_read ON public.portal_stage_admin_login_rate_v1 FOR SELECT TO service_role USING (true);
  CREATE POLICY stage_login_first ON public.portal_stage_admin_login_rate_v1 FOR INSERT TO service_role WITH CHECK (true);
  CREATE POLICY stage_login_count ON public.portal_stage_admin_login_rate_v1 FOR UPDATE TO service_role USING (true) WITH CHECK (true);

  CREATE FUNCTION public.portal_stage_admin_session_issue_v1(p_digest TEXT,p_csrf TEXT,p_now BIGINT,p_expires_at BIGINT)
  RETURNS BOOLEAN LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $issue$
  DECLARE
    clock_ms BIGINT := floor(extract(epoch FROM statement_timestamp())*1000)::bigint;
    inserted SMALLINT;
  BEGIN
    IF p_now IS NULL OR p_now NOT BETWEEN clock_ms-60000 AND clock_ms+60000
       OR p_digest IS NULL OR p_digest !~ '^[0-9a-f]{64}$'
       OR p_csrf IS NULL OR p_csrf !~ '^[A-Za-z0-9_-]{43}$' THEN
      RAISE EXCEPTION USING ERRCODE='22023', MESSAGE='invalid staging session parameters';
    END IF;
    IF p_expires_at IS NULL OR p_expires_at NOT BETWEEN p_now+600000 AND p_now+1800000
       OR p_expires_at NOT BETWEEN clock_ms+600000 AND clock_ms+1800000 THEN
      RAISE EXCEPTION USING ERRCODE='22023', MESSAGE='invalid staging session lifetime';
    END IF;
    INSERT INTO public.portal_stage_sessions_v1(token_digest,csrf,administrator_id,issued_at,expires_at)
    VALUES (p_digest,p_csrf,7600001,p_now,p_expires_at)
    ON CONFLICT (token_digest) DO NOTHING RETURNING 1 INTO inserted;
    RETURN inserted IS NOT NULL;
  END;
  $issue$;

  CREATE FUNCTION public.portal_admin_session_find_v1(p_digest TEXT,p_now BIGINT)
  RETURNS TABLE(administrator_id TEXT,expires_at TEXT,csrf TEXT)
  LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog AS $find$
    SELECT s.administrator_id::text,s.expires_at::text,s.csrf
    FROM public.portal_stage_sessions_v1 s
    WHERE s.token_digest=p_digest AND p_digest ~ '^[0-9a-f]{64}$' AND p_now>=0
      AND s.expires_at>greatest(p_now,floor(extract(epoch FROM statement_timestamp())*1000)::bigint)
  $find$;

  CREATE FUNCTION public.portal_admin_session_revoke_v1(p_digest TEXT)
  RETURNS BOOLEAN LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $revoke$
  BEGIN
    IF p_digest IS NULL OR p_digest !~ '^[0-9a-f]{64}$' THEN
      RAISE EXCEPTION USING ERRCODE='22023', MESSAGE='invalid staging session digest';
    END IF;
    DELETE FROM public.portal_stage_sessions_v1 WHERE token_digest=p_digest;
    RETURN true;
  END;
  $revoke$;

  CREATE FUNCTION public.portal_stage_admin_login_admit_v1(p_now BIGINT)
  RETURNS BOOLEAN LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $admit$
  DECLARE
    clock_ms BIGINT := floor(extract(epoch FROM statement_timestamp())*1000)::bigint;
    bucket BIGINT := clock_ms/60000;
    admitted SMALLINT;
  BEGIN
    IF p_now IS NULL OR p_now NOT BETWEEN clock_ms-60000 AND clock_ms+60000 THEN
      RAISE EXCEPTION USING ERRCODE='22023', MESSAGE='invalid staging login time';
    END IF;
    INSERT INTO public.portal_stage_admin_login_rate_v1 AS prior(id,minute_bucket,attempts)
      VALUES (1,bucket,1)
      ON CONFLICT(id) DO UPDATE SET minute_bucket=EXCLUDED.minute_bucket,
        attempts=CASE WHEN prior.minute_bucket<EXCLUDED.minute_bucket THEN 1 ELSE prior.attempts+1 END
      WHERE prior.minute_bucket<EXCLUDED.minute_bucket
         OR (prior.minute_bucket=EXCLUDED.minute_bucket AND prior.attempts<5)
      RETURNING 1 INTO admitted;
    RETURN admitted IS NOT NULL;
  END;
  $admit$;

  REVOKE ALL ON FUNCTION public.portal_stage_admin_session_issue_v1(TEXT,TEXT,BIGINT,BIGINT), public.portal_admin_session_find_v1(TEXT,BIGINT),
    public.portal_admin_session_revoke_v1(TEXT), public.portal_stage_admin_login_admit_v1(BIGINT) FROM PUBLIC, anon, authenticated, service_role;
  GRANT EXECUTE ON FUNCTION public.portal_stage_admin_session_issue_v1(TEXT,TEXT,BIGINT,BIGINT), public.portal_admin_session_find_v1(TEXT,BIGINT),
    public.portal_admin_session_revoke_v1(TEXT), public.portal_stage_admin_login_admit_v1(BIGINT) TO service_role;
END
$install$;
