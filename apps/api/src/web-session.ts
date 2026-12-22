import { sameToken, tokenDigest } from "./auth.ts";

export interface ActiveWebSession {
  readonly administratorId: number;
  readonly csrf: string;
  readonly expiresAt: number;
}

export interface PersistentWebSessions {
  /** 必须以现存记录及 expires_at > now 判定，不能用跨请求内存缓存。 */
  findActive(digest: string, now: number): Promise<ActiveWebSession | null>;
  /** 只能在服务端持久撤销完成（或记录已撤销）后 resolve。失败须 reject。 */
  revoke(digest: string): Promise<void>;
}

export interface WebSessionOptions {
  readonly origin: string;
  readonly sessions: PersistentWebSessions;
  readonly now?: () => number;
  /** 仅本机回环调试；未显式允许时不接受 HTTP。 */
  readonly allowLocalHttp?: boolean;
}

export class WebSessionError extends Error {
  readonly status: 401 | 403 | 405 | 503;
  constructor(status: WebSessionError["status"], message: string) {
    super(message);
    this.status = status;
  }
}

const tokenPattern = /^[A-Za-z0-9_-]{43}$/;
const mutationMethods = new Set(["POST", "PUT", "PATCH", "DELETE"]);
const sessionPath = "/api/v1/admin/session";
const logoutPath = "/api/v1/admin/logout";

function responseHeaders(additions?: HeadersInit) {
  const headers = new Headers(additions);
  headers.set("Cache-Control", "private, no-store");
  headers.set("Vary", "Origin, Cookie");
  headers.set("Pragma", "no-cache");
  headers.set("X-Content-Type-Options", "nosniff");
  headers.set("Cross-Origin-Resource-Policy", "same-origin");
  headers.set("Referrer-Policy", "no-referrer");
  return headers;
}

function unavailable() {
  return new WebSessionError(503, "会话服务暂不可用");
}

function denied() {
  return new WebSessionError(403, "请求来源不符");
}

function cookieToken(request: Request, key: string): string | null {
  const raw = request.headers.get("cookie");
  if (!raw || raw.length > 8192) return null;
  let found: string | undefined;
  for (const segment of raw.split(";")) {
    const part = segment.trim();
    const separator = part.indexOf("=");
    const name = (separator < 0 ? part : part.slice(0, separator)).trim();
    if (name !== key) continue;
    if (separator < 0 || found !== undefined) return null;
    const value = part.slice(separator + 1);
    // 与现有签发器的原样 Base64URL 字节相配；重复、编码或引号形式不接受。
    if (!tokenPattern.test(value)) return null;
    found = value;
  }
  return found ?? null;
}

export function createWebSessionGate({
  origin,
  sessions,
  now = Date.now,
  allowLocalHttp = false,
}: WebSessionOptions) {
  const configured = new URL(origin);
  const secure = configured.protocol === "https:";
  if (
    configured.origin !== origin ||
    (!secure &&
      (configured.protocol !== "http:" ||
        !allowLocalHttp ||
        !["127.0.0.1", "[::1]", "localhost"].includes(configured.hostname)))
  )
    throw new Error(
      "会话服务仅支持明确配置的 HTTPS 同源地址，本机回环需显式启用",
    );

  const key = secure ? "__Host-portal_session" : "portal_session";

  function requestOrigin(request: Request, required: boolean) {
    const url = new URL(request.url);
    const declared = request.headers.get("origin");
    const site = request.headers.get("sec-fetch-site");
    // 不接收 Host/X-Forwarded-* 等客户端可伪造头对规范域名的覆盖。
    // 旧客户端可不带 Fetch Metadata，但写操作一律需要明确的 Origin。
    if (
      url.origin !== origin ||
      (required
        ? declared !== origin
        : declared !== null && declared !== origin) ||
      (site !== null && site !== "same-origin")
    )
      throw denied();
    return url;
  }

  async function activeSession(request: Request) {
    const token = cookieToken(request, key);
    if (!token) throw new WebSessionError(401, "需要登录");
    const digest = tokenDigest(token);
    let found: ActiveWebSession | null;
    try {
      found = await sessions.findActive(digest, now());
    } catch {
      throw unavailable();
    }
    if (found === null) throw new WebSessionError(401, "需要登录");
    if (
      !Number.isSafeInteger(found?.expiresAt) ||
      !Number.isSafeInteger(found?.administratorId) ||
      found.administratorId <= 0 ||
      typeof found.csrf !== "string" ||
      !tokenPattern.test(found.csrf)
    )
      throw unavailable();
    if (found.expiresAt <= now()) throw new WebSessionError(401, "需要登录");
    return { digest, id: found.administratorId, csrf: found.csrf };
  }

  async function authorizeRead(
    request: Request,
  ): Promise<{ administratorId: number }> {
    if (request.method !== "GET")
      throw new WebSessionError(405, "请求方法不允许");
    requestOrigin(request, false);
    const active = await activeSession(request);
    return { administratorId: active.id };
  }

  async function authenticatedWrite(request: Request) {
    if (!mutationMethods.has(request.method))
      throw new WebSessionError(405, "请求方法不允许");
    requestOrigin(request, true);
    const active = await activeSession(request);
    if (
      !sameToken(request.headers.get("x-csrf-token") ?? undefined, active.csrf)
    )
      throw new WebSessionError(403, "会话验证失败");
    return active;
  }

  async function authorizeMutation(
    request: Request,
  ): Promise<{ administratorId: number }> {
    const active = await authenticatedWrite(request);
    return { administratorId: active.id };
  }

  async function handle(request: Request): Promise<Response> {
    try {
      const url = requestOrigin(request, false);
      if (
        url.search ||
        (url.pathname !== sessionPath && url.pathname !== logoutPath)
      )
        return Response.json(
          { error: { code: 404, message: "路径不存在" } },
          {
            status: 404,
            headers: responseHeaders(),
          },
        );

      const allowed = url.pathname === sessionPath ? "GET" : "POST";
      if (request.method !== allowed)
        return Response.json(
          { error: { code: 405, message: "请求方法不允许" } },
          {
            status: 405,
            headers: responseHeaders({ Allow: allowed }),
          },
        );

      if (url.pathname === sessionPath) {
        const session = await activeSession(request);
        // 只返回给同源浏览器原先就需要的 CSRF 值；不包含管理员 ID、索引或 Cookie。
        return Response.json(
          { data: { csrf: session.csrf } },
          { headers: responseHeaders() },
        );
      }

      const active = await authenticatedWrite(request);
      try {
        await sessions.revoke(active.digest);
      } catch {
        throw unavailable();
      }
      const cleared =
        key +
        "=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT" +
        (secure ? "; Secure" : "");
      return new Response(null, {
        status: 204,
        headers: responseHeaders({ "Set-Cookie": cleared }),
      });
    } catch (failure) {
      const error =
        failure instanceof WebSessionError ? failure : unavailable();
      return Response.json(
        { error: { code: error.status, message: error.message } },
        {
          status: error.status,
          headers: responseHeaders(),
        },
      );
    }
  }

  return { handle, authorizeRead, authorizeMutation };
}
