-- 合成隔离 PostgreSQL 队列。没有 HTTP 路由、Cron 或启动行为。
DO $stage_queue_install$
DECLARE marker text;
BEGIN
  IF pg_catalog.to_regprocedure('public.portal_stage_probe_v1()') IS NULL
     OR pg_catalog.to_regprocedure('public.portal_stage_new_draft_transition_v1(bigint,bigint,bigint,bigint,text)') IS NULL
     OR pg_catalog.to_regclass('portal_migration_v1.documents') IS NULL
     OR pg_catalog.to_regclass('portal_migration_v1.administrators') IS NULL
     OR pg_catalog.to_regclass('portal_migration_v1.audit_events') IS NULL THEN
    RAISE EXCEPTION 'missing isolated staging marker or schema';
  END IF;
  SELECT p.marker INTO STRICT marker FROM public.portal_stage_probe_v1() p;
  IF marker IS DISTINCT FROM 'portal-stage-synthetic-v1' THEN
    RAISE EXCEPTION 'unexpected isolated staging marker';
  END IF;
  EXECUTE $stage_queue_ddl$
CREATE TABLE portal_migration_v1.stage_publication_queue (
  id bigint PRIMARY KEY,
  document_id bigint NOT NULL REFERENCES portal_migration_v1.documents(id),
  revision bigint NOT NULL CHECK(revision>=1),
  actor bigint NOT NULL REFERENCES portal_migration_v1.administrators(id),
  run_at bigint NOT NULL,
  created_at bigint NOT NULL,
  completed_at bigint,
  state text NOT NULL DEFAULT 'queued' CHECK(state IN ('queued','done','stale','cancelled')),
  CHECK(run_at>created_at),
  CHECK((state='queued')=(completed_at IS NULL))
);
CREATE UNIQUE INDEX stage_publication_queue_pending_one ON portal_migration_v1.stage_publication_queue(document_id) WHERE state='queued';
CREATE INDEX stage_publication_queue_due ON portal_migration_v1.stage_publication_queue(run_at,id) WHERE state='queued';
ALTER TABLE portal_migration_v1.stage_publication_queue ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON portal_migration_v1.stage_publication_queue FROM PUBLIC,anon,authenticated;
GRANT SELECT,INSERT,UPDATE(state,completed_at) ON portal_migration_v1.stage_publication_queue TO service_role;

CREATE FUNCTION public.portal_stage_queue_plan_v1(p_doc bigint,p_revision bigint,p_run_at bigint,p_actor bigint,p_now bigint)
RETURNS bigint LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog
AS $plan$
DECLARE rev bigint; previous_id bigint; previous_revision bigint; previous_run_at bigint; new_id bigint;
BEGIN
  IF p_actor IS DISTINCT FROM 7600001 OR p_doc IS NULL OR p_doc NOT BETWEEN 7600101 AND 7600120 THEN
    RAISE EXCEPTION USING ERRCODE='P7101', MESSAGE='missing document';
  END IF;
  IF p_revision IS NULL OR p_revision NOT BETWEEN 1 AND 9007199254740990
     OR p_now IS NULL OR p_now NOT BETWEEN 1 AND 9007199254740991
     OR p_run_at IS NULL OR p_run_at<=p_now OR p_run_at>p_now+31622400000 OR p_run_at>9007199254740991 THEN
    RAISE EXCEPTION USING ERRCODE='22004', MESSAGE='invalid run time';
  END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(34084170);
  SELECT d.revision INTO rev FROM portal_migration_v1.documents d
    WHERE d.id=p_doc AND d.deleted_at IS NULL AND d.kind='post'
      AND pg_catalog.length(d.slug)<=55 AND d.slug COLLATE "C" ~ '^portal-stage-post-[a-z0-9]+(-[a-z0-9]+)*$'
      AND d.title COLLATE "C" ~ '^Synthetic [ -~]{1,118}$'
      AND d.markdown COLLATE "C" ~ '^Synthetic [ -~]+$' AND pg_catalog.length(d.markdown)<=1024
    FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='P7101', MESSAGE='missing document'; END IF;
  IF rev<>p_revision THEN RAISE EXCEPTION USING ERRCODE='P7102', MESSAGE='stale revision'; END IF;
  SELECT q.id,q.revision,q.run_at INTO previous_id,previous_revision,previous_run_at
    FROM portal_migration_v1.stage_publication_queue q WHERE q.document_id=p_doc AND q.state='queued';
  IF FOUND THEN
    IF previous_revision=p_revision AND previous_run_at=p_run_at THEN RETURN previous_id; END IF;
    UPDATE portal_migration_v1.stage_publication_queue q SET state='cancelled',completed_at=p_now WHERE q.id=previous_id;
  END IF;
  SELECT COALESCE(MAX(q.id),0)+1 INTO new_id FROM portal_migration_v1.stage_publication_queue q;
  INSERT INTO portal_migration_v1.stage_publication_queue(id,document_id,revision,actor,run_at,created_at)
    VALUES(new_id,p_doc,p_revision,p_actor,p_run_at,p_now);
  INSERT INTO portal_migration_v1.audit_events(id,administrator_id,action,subject_id,occurred_at)
    SELECT COALESCE(MAX(a.id),0)+1,p_actor,'schedule.create',p_doc,p_now FROM portal_migration_v1.audit_events a;
  RETURN new_id;
END;
$plan$;

CREATE FUNCTION public.portal_stage_queue_cancel_v1(p_doc bigint,p_job bigint,p_actor bigint,p_now bigint)
RETURNS boolean LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog
AS $cancel$
DECLARE current_state text;
BEGIN
  IF p_actor IS DISTINCT FROM 7600001 OR p_doc IS NULL OR p_doc NOT BETWEEN 7600101 AND 7600120
     OR p_job IS NULL OR p_job<1 OR p_now IS NULL OR p_now NOT BETWEEN 1 AND 9007199254740991 THEN
    RAISE EXCEPTION USING ERRCODE='P7101', MESSAGE='missing scheduled job';
  END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(34084170);
  SELECT q.state INTO current_state FROM portal_migration_v1.stage_publication_queue q
    WHERE q.id=p_job AND q.document_id=p_doc FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='P7101', MESSAGE='missing scheduled job'; END IF;
  IF current_state='cancelled' THEN RETURN false; END IF;
  IF current_state<>'queued' THEN RAISE EXCEPTION USING ERRCODE='P7102', MESSAGE='job no longer pending'; END IF;
  UPDATE portal_migration_v1.stage_publication_queue q SET state='cancelled',completed_at=p_now WHERE q.id=p_job;
  INSERT INTO portal_migration_v1.audit_events(id,administrator_id,action,subject_id,occurred_at)
    SELECT COALESCE(MAX(a.id),0)+1,p_actor,'schedule.cancel',p_doc,p_now FROM portal_migration_v1.audit_events a;
  RETURN true;
END;
$cancel$;

CREATE FUNCTION public.portal_stage_queue_cancel_for_content_v1(p_doc bigint,p_actor bigint,p_now bigint)
RETURNS boolean LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog
AS $cancel_content$
DECLARE job_id bigint;
BEGIN
  PERFORM pg_catalog.pg_advisory_xact_lock(34084170);
  SELECT q.id INTO job_id FROM portal_migration_v1.stage_publication_queue q
    WHERE q.document_id=p_doc AND q.state='queued';
  IF NOT FOUND THEN RETURN false; END IF;
  RETURN public.portal_stage_queue_cancel_v1(p_doc,job_id,p_actor,p_now);
END;
$cancel_content$;

CREATE FUNCTION public.portal_stage_queue_sweep_v1(p_now bigint,p_limit integer)
RETURNS TABLE(done integer,stale integer) LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog
AS $sweep$
DECLARE job record;
BEGIN
  IF p_now IS NULL OR p_now NOT BETWEEN 1 AND 9007199254740991 OR p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 12 THEN
    RAISE EXCEPTION USING ERRCODE='22004', MESSAGE='invalid sweep inputs';
  END IF;
  done:=0; stale:=0;
  IF NOT pg_catalog.pg_try_advisory_xact_lock(34084170) THEN RETURN NEXT; RETURN; END IF;
  FOR job IN SELECT q.id,q.document_id,q.revision,q.actor FROM portal_migration_v1.stage_publication_queue q
    WHERE q.state='queued' AND q.run_at<=p_now ORDER BY q.run_at,q.id LIMIT p_limit
  LOOP
    BEGIN
      PERFORM public.portal_stage_new_draft_transition_v1(job.document_id,job.revision,job.actor,p_now,'publish');
      UPDATE portal_migration_v1.stage_publication_queue q SET state='done',completed_at=p_now WHERE q.id=job.id;
      done:=done+1;
    EXCEPTION WHEN SQLSTATE 'P7101' OR SQLSTATE 'P7102' THEN
      UPDATE portal_migration_v1.stage_publication_queue q SET state='stale',completed_at=p_now WHERE q.id=job.id;
      INSERT INTO portal_migration_v1.audit_events(id,administrator_id,action,subject_id,occurred_at)
        SELECT COALESCE(MAX(a.id),0)+1,job.actor,'schedule.stale',job.document_id,p_now FROM portal_migration_v1.audit_events a;
      stale:=stale+1;
    END;
  END LOOP;
  RETURN NEXT;
END;
$sweep$;
$stage_queue_ddl$;
  REVOKE ALL ON FUNCTION public.portal_stage_queue_plan_v1(bigint,bigint,bigint,bigint,bigint),
    public.portal_stage_queue_cancel_v1(bigint,bigint,bigint,bigint),
    public.portal_stage_queue_cancel_for_content_v1(bigint,bigint,bigint),
    public.portal_stage_queue_sweep_v1(bigint,integer) FROM PUBLIC,anon,authenticated;
  GRANT EXECUTE ON FUNCTION public.portal_stage_queue_plan_v1(bigint,bigint,bigint,bigint,bigint),
    public.portal_stage_queue_cancel_v1(bigint,bigint,bigint,bigint),
    public.portal_stage_queue_cancel_for_content_v1(bigint,bigint,bigint),
    public.portal_stage_queue_sweep_v1(bigint,integer) TO service_role;
END
$stage_queue_install$;
