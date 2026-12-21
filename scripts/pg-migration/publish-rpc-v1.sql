-- 合成 PostgreSQL 演练；不部署到 EdgeOne，不包含身份验证和授权绑定。
BEGIN;

CREATE FUNCTION portal_migration_v1.publish_document_v1(
  p_id BIGINT,
  p_expected_revision BIGINT,
  p_actor BIGINT,
  p_now BIGINT
) RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog
AS $rpc$
DECLARE
  draft portal_migration_v1.documents%ROWTYPE;
  current_public_revision BIGINT;
BEGIN
  IF p_id IS NULL OR p_expected_revision IS NULL OR p_actor IS NULL OR p_now IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = '22004', MESSAGE = 'missing publish argument';
  END IF;

  -- 演练表没有序列。所有发布 RPC 都先取锁，再分配审计/发布编号。
  PERFORM pg_catalog.pg_advisory_xact_lock(34084170);
  SELECT * INTO draft FROM portal_migration_v1.documents WHERE id = p_id FOR UPDATE;
  IF NOT FOUND OR draft.deleted_at IS NOT NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'P7101', MESSAGE = 'missing document';
  END IF;
  IF draft.revision <> p_expected_revision THEN
    RAISE EXCEPTION USING ERRCODE = 'P7102', MESSAGE = 'stale document revision';
  END IF;

  SELECT revision INTO current_public_revision
    FROM portal_migration_v1.published WHERE document_id = p_id;
  IF current_public_revision = p_expected_revision THEN
    RETURN FALSE;
  END IF;

  INSERT INTO portal_migration_v1.published
    (document_id, kind, slug, title, markdown, revision, published_at)
  VALUES (p_id, draft.kind, draft.slug, draft.title, draft.markdown, p_expected_revision, p_now)
  ON CONFLICT (document_id) DO UPDATE SET
    slug = EXCLUDED.slug, title = EXCLUDED.title, markdown = EXCLUDED.markdown,
    revision = EXCLUDED.revision, published_at = EXCLUDED.published_at;

  INSERT INTO portal_migration_v1.publication_events (id, document_id, revision, action, occurred_at)
    SELECT COALESCE(MAX(id), 0) + 1, p_id, p_expected_revision, 'publish', p_now
      FROM portal_migration_v1.publication_events;
  INSERT INTO portal_migration_v1.audit_events (id, administrator_id, action, subject_id, occurred_at)
    SELECT COALESCE(MAX(id), 0) + 1, p_actor, 'publish', p_id, p_now
      FROM portal_migration_v1.audit_events;
  RETURN TRUE;
END;
$rpc$;

REVOKE ALL ON FUNCTION portal_migration_v1.publish_document_v1(BIGINT, BIGINT, BIGINT, BIGINT) FROM PUBLIC;

COMMIT;
