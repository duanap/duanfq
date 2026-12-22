export const makersPublicFriendsRpc = "portal_public_approved_friends_v1";
export interface AnonymousMakersFriendsReader {
  rpc(
    name: typeof makersPublicFriendsRpc,
    args: {
      p_limit: number;
      p_offset: number;
    },
  ): PromiseLike<unknown>;
}

const boundedInteger = (
  part: string | null,
  fallback: number,
  limit: number,
) => {
  if (part === null) return fallback;
  if (!/^[1-9][0-9]{0,3}$/.test(part) || Number(part) > limit)
    throw new Error("invalid page");
  return Number(part);
};
const fields = ["name", "summary", "url"] as const;
function approved(row: unknown) {
  if (
    !row ||
    typeof row !== "object" ||
    Object.keys(row).sort().join(",") !== fields.join(",")
  )
    return null;
  const { name, summary, url } = row as Record<string, unknown>;
  if (
    typeof name !== "string" ||
    name.length > 80 ||
    !name.trim() ||
    typeof summary !== "string" ||
    summary.length > 500 ||
    !summary.trim() ||
    typeof url !== "string" ||
    url.length > 1024 ||
    /[^!-~]/.test(url)
  )
    return null;
  try {
    const link = new URL(url);
    if (
      link.protocol !== "https:" ||
      link.username ||
      link.password ||
      link.port ||
      !/^([a-z0-9-]+\.)+[a-z][a-z0-9-]*$/.test(link.hostname) ||
      /\.(?:local|localhost|internal|lan)$/.test(link.hostname)
    )
      return null;
    link.hash = "";
    return { name, summary, url: link.href };
  } catch {
    return null;
  }
}

export function createMakersPublicFriendsEntry(
  client: AnonymousMakersFriendsReader,
  requestId: () => string,
) {
  const reply = (
    value: object,
    status: number,
    headers?: Record<string, string>,
  ) =>
    Response.json(value, {
      status,
      headers: {
        "Cache-Control": "private, no-store",
        "X-Content-Type-Options": "nosniff",
        "Referrer-Policy": "no-referrer",
        ...headers,
      },
    });
  const fail = (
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
    if (url.pathname !== "/api/v1/friends") return fail(404, "路径不存在");
    if (request.method !== "GET")
      return fail(405, "当前只提供公开友链", { Allow: "GET" });
    if (
      url.search.length > 64 ||
      Array.from(url.searchParams.keys()).some(
        (key) =>
          !["page", "limit"].includes(key) ||
          url.searchParams.getAll(key).length !== 1,
      )
    )
      return fail(400, "分页参数不正确");
    let page: number, limit: number;
    try {
      page = boundedInteger(url.searchParams.get("page"), 1, 1000);
      limit = boundedInteger(url.searchParams.get("limit"), 20, 30);
    } catch {
      return fail(400, "分页参数不正确");
    }
    try {
      const result = await client.rpc(makersPublicFriendsRpc, {
        p_limit: limit + 1,
        p_offset: (page - 1) * limit,
      });
      if (
        !result ||
        typeof result !== "object" ||
        !("error" in result) ||
        result.error !== null ||
        !("data" in result) ||
        !Array.isArray(result.data) ||
        result.data.length > limit + 1
      )
        throw new Error("invalid public rows");
      const data = result.data
        .slice(0, limit)
        .map(approved)
        .filter((row) => row !== null);
      return reply(
        {
          data,
          pagination: { page, limit, hasMore: result.data.length > limit },
          canApply: false,
        },
        200,
      );
    } catch {
      return fail(503, "友链读取暂不可用");
    }
  };
}
