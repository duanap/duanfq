import { publicRules } from "./public-content.ts";

export const makersPublicCommentsRpc = "portal_public_approved_comments_v1";
const topicRoute = /^\/api\/v1\/comments\/(post|moment)\/([^/]+)$/;
const slugPattern = new RegExp(publicRules.slug);
type CommentKind = "post" | "moment";

export interface AnonymousMakersCommentsReader {
  rpc(
    name: typeof makersPublicCommentsRpc,
    args: {
      p_kind: CommentKind;
      p_slug: string;
      p_limit: number;
      p_offset: number;
    },
  ): PromiseLike<unknown>;
}

function dictionary(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function positive(value: unknown, zero = false) {
  if (typeof value !== "string" || !/^(0|[1-9][0-9]{0,15})$/.test(value))
    throw new Error("invalid integer");
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < (zero ? 0 : 1))
    throw new Error("invalid integer");
  return parsed;
}

function publicRow(value: unknown) {
  const row = dictionary(value);
  if (
    !row ||
    Object.keys(row).length !== 7 ||
    typeof row.nickname !== "string" ||
    [...row.nickname].length > 40 ||
    typeof row.text !== "string" ||
    [...row.text].length > 2000 ||
    (row.pinned !== 0 && row.pinned !== 1) ||
    (row.by_administrator !== 0 && row.by_administrator !== 1)
  )
    throw new Error("invalid public comment");
  return {
    id: positive(row.id),
    parentId: row.parent_id === null ? null : positive(row.parent_id),
    nickname: row.nickname,
    text: row.text,
    pinned: row.pinned,
    byAdministrator: row.by_administrator,
    createdAt: positive(row.created_at, true),
  };
}

// 仅阅读已审核评论。不要将此接口用作允许提交或登录的云端互动。
export function createMakersPublicCommentsEntry(
  client: AnonymousMakersCommentsReader,
  requestId: () => string = () => crypto.randomUUID(),
) {
  const reply = (
    body: object,
    status = 200,
    headers?: Record<string, string>,
  ) =>
    Response.json(body, {
      status,
      headers: {
        "Cache-Control": "private, no-store",
        "X-Content-Type-Options": "nosniff",
        "Referrer-Policy": "no-referrer",
        ...headers,
      },
    });
  const failure = (
    status: number,
    message: string,
    headers?: Record<string, string>,
  ) =>
    reply(
      { error: { code: status, message, requestId: requestId() } },
      status,
      headers,
    );
  return async (request: Request) => {
    const url = new URL(request.url);
    const match = topicRoute.exec(url.pathname);
    if (!match) return failure(404, "路径不存在");
    if (request.method !== "GET")
      return failure(405, "现阶段仅可读取公开评论", { Allow: "GET" });
    if (
      url.search.length > 64 ||
      [...url.searchParams.keys()].some(
        (key) =>
          !["page", "limit"].includes(key) ||
          url.searchParams.getAll(key).length !== 1,
      )
    )
      return failure(400, "分页参数不正确");
    let slug: string;
    let page: number;
    let limit: number;
    try {
      slug = decodeURIComponent(match[2]!);
      if (slug.length > publicRules.maxSlug || !slugPattern.test(slug))
        return failure(400, "内容地址不正确");
      page = positive(url.searchParams.get("page") ?? "1");
      limit = positive(url.searchParams.get("limit") ?? "20");
      if (page > 1000 || limit > 30) return failure(400, "分页参数不正确");
    } catch {
      return failure(400, "参数不正确");
    }
    try {
      const result = dictionary(
        await client.rpc(makersPublicCommentsRpc, {
          p_kind: match[1] as CommentKind,
          p_slug: slug,
          p_limit: limit + 1,
          p_offset: (page - 1) * limit,
        }),
      );
      if (
        !result ||
        result.error !== null ||
        !Array.isArray(result.data) ||
        result.data.length > 1
      )
        throw new Error("invalid public response");
      if (result.data.length === 0) return failure(404, "内容未发布或不存在");
      const group = dictionary(result.data[0]);
      if (
        !group ||
        Object.keys(group).length !== 1 ||
        !Array.isArray(group.comments) ||
        group.comments.length > limit + 1
      )
        throw new Error("invalid public response");
      const data = group.comments.map(publicRow);
      if (new Set(data.map((item) => item.id)).size !== data.length)
        throw new Error("duplicate comment");
      // Never promise a write that this adapter deliberately doesn't provide.
      return reply({
        data: data.slice(0, limit),
        pagination: { page, limit, hasMore: data.length > limit },
        canComment: false,
      });
    } catch {
      return failure(503, "评论读取暂不可用");
    }
  };
}
