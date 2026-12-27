import type { APIRoute } from "astro";
import { site, staticRoutes } from "../lib/content";
import { toRoutePath } from "../lib/routing";
import { managedSite } from "../lib/published-site";

export const GET: APIRoute = () => {
  const urls = (managedSite.sitemap ? staticRoutes : []).map(
    (route) => "<url><loc>" + site.origin + toRoutePath(route) + "</loc></url>",
  );
  return new Response(
    '<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">' +
      urls.join("") +
      "</urlset>",
    { headers: { "Content-Type": "application/xml" } },
  );
};
