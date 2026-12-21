-- 只供合成 PGlite 演练。正式授予角色和目标表必须经过独立的 EdgeOne 实例验证。
CREATE OR REPLACE FUNCTION public.portal_public_content_read_v1(
  p_kind TEXT, p_slug TEXT, p_limit INTEGER, p_offset INTEGER
)
RETURNS TABLE (
  id TEXT, kind TEXT, slug TEXT, title TEXT,
  markdown TEXT, revision TEXT, published_at TEXT
)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = pg_catalog
AS $$
  SELECT p.document_id::TEXT, p.kind, p.slug, p.title, p.markdown,
         p.revision::TEXT, p.published_at::TEXT
  FROM portal_migration_v1.published AS p
  WHERE p.kind = p_kind AND (p_slug IS NULL OR p.slug = p_slug)
    AND p_limit BETWEEN 1 AND 51 AND p_offset BETWEEN 0 AND 499950
  ORDER BY p.published_at DESC, p.document_id DESC
  LIMIT LEAST(GREATEST(p_limit, 0), 51) OFFSET GREATEST(p_offset, 0)
$$;
REVOKE ALL ON FUNCTION public.portal_public_content_read_v1(TEXT, TEXT, INTEGER, INTEGER) FROM PUBLIC;
