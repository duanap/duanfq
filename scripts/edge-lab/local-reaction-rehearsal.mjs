// 本机回环点赞演练；隔离云工件不会加载此模块。
import {
  createHash,
  createHmac,
  randomBytes,
  timingSafeEqual,
} from "node:crypto";

const topic = "/api/v1/reactions/moment/portal-stage-moment-first";
const cookieName = "portal_lab_visitor";
const cookiePath = "/api/v1/reactions/";
const encoded = /^[A-Za-z0-9_-]{43}$/;

export function localReaction(
  origin,
  { signingKey, repository, readJson, tooLarge, now = Date.now },
) {
  const url = new URL(origin);
  if (
    url.origin !== origin ||
    url.protocol !== "http:" ||
    url.hostname !== "127.0.0.1" ||
    !url.port ||
    !(signingKey instanceof Uint8Array) ||
    signingKey.byteLength !== 32
  )
    throw new Error("合成点赞仅支持独立本机回环地址和独立会话密钥");
  const sign = (token) =>
    createHmac("sha256", signingKey)
      .update("portal-local-reaction-v1:")
      .update(token)
      .digest();
  const digest = (token) => createHash("sha256").update(token).digest("hex");
  function findCookie(request) {
    const value = request.headers.get("cookie");
    if (!value || value.length > 2048) return null;
    const entries = value
      .split(";")
      .map((pair) => pair.trim())
      .filter((pair) => pair.startsWith(cookieName + "="));
    if (entries.length !== 1) return null;
    const [token, signature, extra] = entries[0]
      .slice(cookieName.length + 1)
      .split(".");
    if (
      extra !== undefined ||
      !encoded.test(token ?? "") ||
      !encoded.test(signature ?? "")
    )
      return null;
    const actual = Buffer.from(signature, "base64url");
    if (
      actual.toString("base64url") !== signature ||
      !timingSafeEqual(sign(token), actual)
    )
      return null;
    return token;
  }
  return async (request) => {
    const uri = new URL(request.url);
    const headers = {
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer",
      Vary: "Cookie, Origin",
    };
    const reply = (body, status = 200) =>
      Response.json(body, { status, headers });
    const fail = (status, message) =>
      reply({ error: { code: status, message } }, status);
    if (
      uri.origin !== origin ||
      uri.pathname !== topic ||
      uri.search ||
      uri.hash
    )
      return fail(404, "内容未发布或不存在");
    const read = request.method === "GET";
    if (!read && request.method !== "PUT") {
      headers.Allow = "GET, PUT";
      return fail(405, "请求方法不支持");
    }
    const declared = request.headers.get("origin");
    const site = request.headers.get("sec-fetch-site");
    if (
      (declared !== null && declared !== origin) ||
      (!read && declared !== origin) ||
      (site !== null && site !== "same-origin")
    )
      return fail(403, "请求来源不符");
    const at = now();
    if (!Number.isSafeInteger(at) || at <= 0)
      return fail(503, "点赞状态暂不可用");

    let token = findCookie(request);
    let setCookie;
    let desired = null;
    if (read && !token) {
      token = randomBytes(32).toString("base64url");
      setCookie =
        cookieName +
        "=" +
        token +
        "." +
        sign(token).toString("base64url") +
        "; Path=" +
        cookiePath +
        "; HttpOnly; SameSite=Strict; Max-Age=86400";
    } else if (!read) {
      if (!token) return fail(409, "请先载入点赞状态");
      const contentType = request.headers
        .get("content-type")
        ?.split(";")[0]
        ?.trim()
        .toLowerCase();
      if (contentType !== "application/json")
        return fail(415, "点赞请求需要 JSON");
      const encoding = request.headers.get("content-encoding");
      if (encoding && encoding.toLowerCase().trim() !== "identity")
        return fail(415, "不接受压缩的点赞请求");
      let body;
      try {
        body = await readJson(request, 128);
      } catch (error) {
        return error instanceof tooLarge
          ? fail(413, "请求过大")
          : fail(400, "请求无效");
      }
      if (
        !body ||
        typeof body !== "object" ||
        Array.isArray(body) ||
        !Object.hasOwn(body, "active") ||
        typeof body.active !== "boolean" ||
        Object.keys(body).length !== 1
      )
        return fail(400, "点赞状态无效");
      desired = body.active;
    }
    try {
      const result = await repository({
        digest: digest(token),
        active: desired,
        at,
      });
      if (
        !result ||
        Object.keys(result).length !== 2 ||
        typeof result.active !== "boolean" ||
        !Number.isSafeInteger(result.count) ||
        result.count < Number(result.active)
      )
        return fail(503, "点赞状态暂不可用");
      if (setCookie) headers["Set-Cookie"] = setCookie;
      return reply({ data: { count: result.count, active: result.active } });
    } catch (error) {
      if (error?.code === "P7301") return fail(404, "内容未发布或不存在");
      if (error?.code === "P7302") return fail(403, "点赞已关闭");
      return fail(503, "点赞状态暂不可用");
    }
  };
}
