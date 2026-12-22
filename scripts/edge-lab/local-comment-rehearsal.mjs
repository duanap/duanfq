// 本机隔离演练入口；不由 Cloud 打包器加载，不接触真实访客数据。
const topics = new Map([
  ["/api/v1/comments/post/portal-stage-blog-first", "post"],
  ["/api/v1/comments/moment/portal-stage-moment-first", "moment"],
]);
const synthetic = (value, max) =>
  typeof value === "string" &&
  value.startsWith("Synthetic ") &&
  value.length > 10 &&
  value.length <= max &&
  !/[^ -~]/.test(value);

const json = (data, status, extra) =>
  Response.json(data, {
    status,
    headers: {
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer",
      ...extra,
    },
  });

export function localCommentSubmission(
  origin,
  { insertPending, readJson, tooLarge, now = Date.now },
) {
  const target = new URL(origin);
  if (
    target.origin !== origin ||
    target.protocol !== "http:" ||
    target.hostname !== "127.0.0.1" ||
    !target.port
  )
    throw new Error("合成留言仅支持独立本机回环地址");
  return async (request) => {
    const fail = (status, message, headers) =>
      json({ error: { code: status, message } }, status, headers);
    const url = new URL(request.url);
    const kind = topics.get(url.pathname);
    if (!kind || url.origin !== origin || url.search || url.hash)
      return fail(404, "页面不存在");
    if (request.method !== "POST")
      return fail(405, "请求方法不支持", { Allow: "POST" });
    const site = request.headers.get("sec-fetch-site");
    if (
      request.headers.get("origin") !== origin ||
      (site !== null && site !== "same-origin")
    )
      return fail(403, "请求来源不符");
    const mime = request.headers
      .get("content-type")
      ?.split(";")[0]
      ?.trim()
      .toLowerCase();
    if (mime !== "application/json") return fail(415, "留言请求需要 JSON");
    const encoding = request.headers.get("content-encoding");
    if (encoding && encoding.toLowerCase().trim() !== "identity")
      return fail(415, "不接受压缩的留言请求");
    let body;
    try {
      body = await readJson(request, 640);
    } catch (error) {
      return error instanceof tooLarge
        ? fail(413, "留言请求过大")
        : fail(400, "留言请求无效");
    }
    if (
      !body ||
      typeof body !== "object" ||
      Array.isArray(body) ||
      Object.keys(body).length !== 2 ||
      !Object.hasOwn(body, "nickname") ||
      !Object.hasOwn(body, "text") ||
      !synthetic(body.nickname, 40) ||
      !synthetic(body.text, 410)
    )
      return fail(400, "本轮仅接收合成昵称和留言正文");
    const at = now();
    if (!Number.isSafeInteger(at) || at < 60000)
      return fail(503, "留言暂不可用");
    try {
      const outcome = await insertPending({
        kind,
        nickname: body.nickname,
        text: body.text,
        at,
      });
      if (outcome !== true) return fail(503, "留言暂不可用");
      return json({ data: { state: "pending" } }, 201);
    } catch (error) {
      if (error?.code === "P7201") return fail(404, "内容未发布或不存在");
      if (error?.code === "P7202")
        return fail(429, "留言过于频繁", { "Retry-After": "60" });
      if (error?.code === "P7203") return fail(403, "评论已关闭");
      return fail(503, "留言暂不可用");
    }
  };
}
