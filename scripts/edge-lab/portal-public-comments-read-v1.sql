-- 本机合成演练：匿名角色只能读公开视图，不能读原始互动表。
BEGIN;
CREATE VIEW public.portal_visible_comment_topics_v1 WITH (security_barrier=true) AS
  SELECT p.document_id,p.kind,p.slug
  FROM portal_migration_v1.published p
  WHERE p.kind IN ('post','moment');

CREATE VIEW public.portal_approved_comments_v1 WITH (security_barrier=true) AS
  SELECT t.document_id,t.kind,t.slug,c.id,
    CASE WHEN EXISTS (
      SELECT 1 FROM portal_migration_v1.comments parent
      WHERE parent.id=c.parent_id AND parent.document_id=t.document_id AND parent.state='approved'
    ) THEN c.parent_id ELSE NULL END AS parent_id,
    c.nickname,c.text,c.pinned,c.administrator AS by_administrator,c.created_at
  FROM public.portal_visible_comment_topics_v1 t
  JOIN portal_migration_v1.comments c ON c.document_id=t.document_id
  WHERE c.state='approved' AND pg_catalog.length(c.nickname)<=40 AND pg_catalog.length(c.text)<=2000;

CREATE FUNCTION public.portal_public_approved_comments_v1(
  p_kind text,p_slug text,p_limit integer,p_offset integer
) RETURNS TABLE(comments jsonb)
LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog
AS $approved_comments$
  SELECT COALESCE(pg_catalog.jsonb_agg(
    pg_catalog.jsonb_build_object(
      'id', selected.id::text,
      'parent_id', selected.parent_id::text,
      'nickname', selected.nickname,
      'text', selected.text,
      'pinned', selected.pinned,
      'by_administrator', selected.by_administrator,
      'created_at', selected.created_at::text
    ) ORDER BY selected.pinned DESC,selected.created_at DESC,selected.id DESC
  ) FILTER (WHERE selected.id IS NOT NULL),'[]'::jsonb) AS comments
  FROM public.portal_visible_comment_topics_v1 topic
  LEFT JOIN LATERAL (
    SELECT c.id,c.parent_id,c.nickname,c.text,c.pinned,c.by_administrator,c.created_at
    FROM public.portal_approved_comments_v1 c
    WHERE c.document_id=topic.document_id
    ORDER BY c.pinned DESC,c.created_at DESC,c.id DESC
    LIMIT GREATEST(0,LEAST(p_limit,31)) OFFSET GREATEST(0,LEAST(p_offset,29970))
  ) selected ON true
  WHERE p_kind IN ('post','moment') AND topic.kind=p_kind AND topic.slug=p_slug
    AND p_slug COLLATE "C" ~ '^[a-z0-9]+(-[a-z0-9]+)*$' AND pg_catalog.length(p_slug)<=96
    AND p_limit BETWEEN 2 AND 31 AND p_offset BETWEEN 0 AND 29970
  GROUP BY topic.document_id;
$approved_comments$;

REVOKE ALL ON public.portal_visible_comment_topics_v1,public.portal_approved_comments_v1 FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.portal_public_approved_comments_v1(text,text,integer,integer) FROM PUBLIC,anon,authenticated;
GRANT SELECT ON public.portal_visible_comment_topics_v1,public.portal_approved_comments_v1 TO anon;
GRANT EXECUTE ON FUNCTION public.portal_public_approved_comments_v1(text,text,integer,integer) TO anon;
COMMIT;
