import type { APIRoute, GetStaticPaths } from "astro";
import { articles } from "../lib/content";
import { managedSite } from "../lib/published-site";

export const getStaticPaths: GetStaticPaths = () =>
  managedSite.rss ? [{ params: { portalFeed: "rss" } }] : [];
const xml = (input: string) =>
  input.replace(
    /[<>&"']/g,
    (char) =>
      ({
        "<": "&lt;",
        ">": "&gt;",
        "&": "&amp;",
        '"': "&quot;",
        "'": "&apos;",
      })[char]!,
  );

export const GET: APIRoute = () => {
  const origin = managedSite.origin;
  const list = [...articles]
    .sort((a, b) => b.date.localeCompare(a.date))
    .slice(0, 30)
    .map((post) => {
      const url = origin + "/blog/" + post.id + "/";
      return (
        "<item><title>" +
        xml(post.title) +
        "</title><link>" +
        xml(url) +
        "</link><guid>" +
        xml(url) +
        "</guid><description>" +
        xml(
          post.snapshot?.description ||
            post.snapshot?.excerpt ||
            post.body[0]?.[1] ||
            "",
        ) +
        "</description></item>"
      );
    })
    .join("");
  return new Response(
    '<?xml version="1.0" encoding="UTF-8"?><rss version="2.0"><channel><title>' +
      xml(managedSite.siteName) +
      "</title><link>" +
      xml(origin) +
      "</link><description>" +
      xml(managedSite.description) +
      "</description>" +
      list +
      "</channel></rss>",
    { headers: { "Content-Type": "application/rss+xml; charset=utf-8" } },
  );
};
