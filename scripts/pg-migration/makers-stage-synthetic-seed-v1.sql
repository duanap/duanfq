-- 只能用于已核对项目/数据库绑定的隔离库；没有真实内容、凭据或授权。
DO $synthetic$
DECLARE
  lab_marker text;
  item record;
  owner_id CONSTANT bigint := 7600001;
  created CONSTANT bigint := 1788000000000;
BEGIN
  IF pg_catalog.to_regprocedure('public.portal_stage_probe_v1()') IS NULL
     OR pg_catalog.to_regclass('portal_migration_v1.documents') IS NULL THEN
    RAISE EXCEPTION 'missing isolated staging marker or schema';
  END IF;
  SELECT marker INTO STRICT lab_marker FROM public.portal_stage_probe_v1();
  IF lab_marker IS DISTINCT FROM 'portal-stage-synthetic-v1' THEN
    RAISE EXCEPTION 'unexpected isolated staging marker';
  END IF;

  INSERT INTO portal_migration_v1.administrators(id, username)
    VALUES (owner_id, 'portal-stage-synthetic') ON CONFLICT DO NOTHING;
  IF NOT EXISTS (SELECT 1 FROM portal_migration_v1.administrators
                 WHERE id=owner_id AND username='portal-stage-synthetic') THEN
    RAISE EXCEPTION 'synthetic administrator identity conflict';
  END IF;

  FOR item IN SELECT * FROM (VALUES
    (7600011::bigint, 'post'::text, 'portal-stage-blog-first'::text, 'Synthetic staging blog'::text, 'Synthetic blog body v1.'::text),
    (7600012::bigint, 'moment'::text, 'portal-stage-moment-first'::text, 'Synthetic staging moment'::text, 'Synthetic moment body v1.'::text)
  ) AS fixture(id, kind, slug, title, markdown) LOOP
    INSERT INTO portal_migration_v1.documents(id, kind, slug, title, markdown, revision, updated_at, deleted_at)
      VALUES (item.id,item.kind,item.slug,item.title,item.markdown,1,created,NULL) ON CONFLICT DO NOTHING;
    IF NOT EXISTS (SELECT 1 FROM portal_migration_v1.documents
                   WHERE id=item.id AND kind=item.kind AND slug=item.slug AND title=item.title
                     AND markdown=item.markdown AND revision=1 AND updated_at=created AND deleted_at IS NULL) THEN
      RAISE EXCEPTION 'synthetic draft identity or content conflict';
    END IF;
    INSERT INTO portal_migration_v1.revisions(document_id,revision,slug,title,markdown,created_at)
      VALUES (item.id,1,item.slug,item.title,item.markdown,created) ON CONFLICT DO NOTHING;
    IF NOT EXISTS (SELECT 1 FROM portal_migration_v1.revisions WHERE document_id=item.id AND revision=1
                   AND slug=item.slug AND title=item.title AND markdown=item.markdown AND created_at=created) THEN
      RAISE EXCEPTION 'synthetic revision conflict';
    END IF;
  END LOOP;
END
$synthetic$;
