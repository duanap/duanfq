import type { FastifyInstance } from "fastify";
import { publicContent, type PublicContentSource } from "./public-content.ts";

const escape = (text: string) =>
  text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;").replaceAll("'", "&#39;");

// Current public projections only. Never serve a stale HTML page, search index or script.
export function withdrawalView(app: FastifyInstance, source: PublicContentSource) {
  const content = publicContent(source);
  app.get("/withdrawal-view", async (request, reply) => {
    const raw = request.headers["x-portal-path"];
    const path = typeof raw === "string" ? raw.split("?")[0] : "";
    reply.header("Cache-Control", "private, no-store")
      .header("Content-Security-Policy", "default-src 'none'; frame-ancestors 'none'; base-uri 'none'")
      .header("X-Content-Type-Options", "nosniff")
      .header("X-Robots-Tag", "noindex")
      .type("text/html; charset=utf-8");
    const wrap = (body: string) =>
      '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>门户 · 阅读模式</title><main><p><a href="/">首页</a> · 内容更新中，暂用阅读模式</p>' +
      body + "</main></html>";
    const sections = [
      ["post", "blog", "博客"], ["project", "works", "作品"], ["moment", "moments", "动态"],
    ] as const;
    for (const [kind, prefix] of sections) {
      const match = path?.match(new RegExp("^/" + prefix + "/([a-z0-9-]{1,96})/?$"));
      if (!match) continue;
      const entry = (await content.detail(kind, match[1]!))?.data;
      if (!entry) break;
      const body = entry.markdown.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, "");
      return wrap("<h1>" + escape(entry.title) + "</h1><p>" +
        escape(body).replaceAll("\n", "<br>") + "</p>");
    }
    if (!["/", "/index.html", "/works/", "/activity/blog/", "/activity/moments/", "/blog/", "/moments/"].includes(path ?? ""))
      return reply.code(404).send(wrap("<p>此内容当前不可用。</p>"));
    let body = "";
    for (const [kind, prefix, label] of sections) {
      const rows = (await content.list({ kind, limit: 50 })).data;
      body += "<h2>" + label + "</h2><ul>" + rows.map(row =>
        '<li><a href="/' + prefix + '/' + encodeURIComponent(row.slug) + '/">' +
        escape(row.title) + "</a></li>").join("") + "</ul>";
    }
    return wrap(body);
  });
}
