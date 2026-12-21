import { kinds, publicContent, publicRules } from "./public-content.ts";
import type {
  Kind,
  PublicContentSource,
  PublicPage,
} from "./public-content.ts";

function isKind(kind: string): kind is Kind {
  return kinds.some((item) => item === kind);
}

const slugPattern = new RegExp(publicRules.slug);
const route = "/api/v1/content";
const headers = {
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
};

function parsePage(params: URLSearchParams): PublicPage | null {
  const seen = new Set<string>();
  for (const [key] of params) {
    if (seen.has(key) || !["kind", "page", "limit"].includes(key)) return null;
    seen.add(key);
  }
  const kind = params.get("kind");
  if (!kind || !isKind(kind)) return null;
  const result: PublicPage = { kind };
  for (const [key, max] of [
    ["page", publicRules.maxPage],
    ["limit", publicRules.maxLimit],
  ] as const) {
    const text = params.get(key);
    if (text === null) continue;
    const n = Number(text);
    if (!Number.isInteger(n) || n < 1 || n > max) return null;
    result[key] = n;
  }
  return result;
}

// 这不是部署入口。由宿主显式注入读取源，并生成不可由用户填充的追踪编号。
export function makeEdgePublicContent(
  source: PublicContentSource,
  requestId: () => string,
) {
  const read = publicContent(source);
  return async (request: Request): Promise<Response> => {
    const url = new URL(request.url);
    const reply = (
      json: unknown,
      status = 200,
      extra: Record<string, string> = {},
    ) => Response.json(json, { status, headers: { ...headers, ...extra } });
    const error = (
      code: number,
      message: string,
      extra?: Record<string, string>,
    ) =>
      reply({ error: { code, message, requestId: requestId() } }, code, extra);
    if (url.pathname !== route && !url.pathname.startsWith(route + "/"))
      return error(404, "路径不存在");
    if (request.method !== "GET")
      return error(405, "请求方法不受支持", { Allow: "GET" });
    if (url.pathname === route) {
      const page = parsePage(url.searchParams);
      if (!page) return error(400, "参数不符合要求");
      try {
        return reply(await read.list(page));
      } catch {
        return error(500, "服务暂不可用");
      }
    }
    const parts = url.pathname.slice(route.length + 1).split("/");
    if (parts.length !== 2 || !parts.every(Boolean))
      return error(404, "路径不存在");
    let kind: string, slug: string;
    try {
      [kind, slug] = parts.map(decodeURIComponent);
    } catch {
      return error(400, "参数不符合要求");
    }
    if (
      !isKind(kind) ||
      slug.length > publicRules.maxSlug ||
      !slugPattern.test(slug)
    )
      return error(400, "参数不符合要求");
    try {
      const result = await read.detail(kind, slug);
      return result ? reply(result) : error(404, "内容不存在");
    } catch {
      return error(500, "服务暂不可用");
    }
  };
}
