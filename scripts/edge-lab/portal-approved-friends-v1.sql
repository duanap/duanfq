-- 仅隔离 PostgreSQL 演练：匿名用户只读已审核的可公开 HTTPS 友链。
BEGIN;
CREATE VIEW public.portal_approved_friends_v1 WITH (security_barrier=true) AS
SELECT a.name,a.url,a.summary
FROM portal_migration_v1.friend_applications a
WHERE a.state='approved' AND pg_catalog.length(a.name) BETWEEN 1 AND 80
  AND pg_catalog.length(a.summary) BETWEEN 1 AND 500
  AND pg_catalog.length(a.url) BETWEEN 1 AND 1024
  AND a.url COLLATE "C" ~ '^https://([A-Za-z0-9-]+[.])+[A-Za-z][A-Za-z0-9-]*([/?][!-~]*)?$'
  AND pg_catalog.split_part(pg_catalog.split_part(pg_catalog.lower(a.url),'/',3),'?',1)
      COLLATE "C" !~ '[.](local|localhost|internal|lan)$'
ORDER BY a.created_at DESC,a.id DESC;

CREATE FUNCTION public.portal_public_approved_friends_v1(p_limit integer,p_offset integer)
RETURNS TABLE(name text,url text,summary text)
LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog
AS $friends$
  SELECT v.name,v.url,v.summary FROM public.portal_approved_friends_v1 v
  WHERE p_limit BETWEEN 2 AND 31 AND p_offset BETWEEN 0 AND 29970
  LIMIT GREATEST(0,LEAST(p_limit,31)) OFFSET GREATEST(0,LEAST(p_offset,29970));
$friends$;
REVOKE ALL ON public.portal_approved_friends_v1 FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.portal_public_approved_friends_v1(integer,integer) FROM PUBLIC,anon,authenticated;
GRANT SELECT ON public.portal_approved_friends_v1 TO anon;
GRANT EXECUTE ON FUNCTION public.portal_public_approved_friends_v1(integer,integer) TO anon;
COMMIT;
