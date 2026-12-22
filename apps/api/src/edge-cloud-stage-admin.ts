import {
  passwordValid,
  sessionToken,
  tokenDigest,
  usernameValid,
  verifyPassword,
} from "./auth.ts";
import { createCloudAdminPublishEntry } from "./edge-cloud-admin-publish.ts";
import { createMakersPublishRepository } from "./makers-publish.ts";
import { createMakersWebSessions } from "./makers-web-session.ts";
import { createWebSessionGate } from "./web-session.ts";

export const stageLoginName = "portal-stage-synthetic";
const stageActor = 7600001;
const maxBody = 1024;
const ttl = 15 * 60 * 1000;
const stageHost =
  /^https:\/\/(?:duanfq-admin-staging|duanfq-runtime-diagnostic)-[a-z0-9]{6,32}\.edgeone\.run$/;
const stagePublishPath =
  /^\/api\/v1\/admin\/content\/(7600011|7600012)\/publish$/;

interface StageOptions {
  readonly enabled?: boolean;
  readonly origin: string;
  readonly passwordHash: string;
  readonly loginUntil: number;
  readonly now?: () => number;
  // The platform binding supplies the service-only client, never a browser value.
  readonly client: {
    rpc(
      name: string,
      args: Readonly<Record<string, string | number>>,
    ): PromiseLike<unknown>;
  };
}

function result(status: number, value: object, additions?: HeadersInit) {
  const headers = new Headers(additions);
  headers.set("Cache-Control", "private, no-store");
  headers.set("Vary", "Origin, Cookie");
  headers.set("X-Content-Type-Options", "nosniff");
  headers.set("Cross-Origin-Resource-Policy", "same-origin");
  headers.set("Referrer-Policy", "no-referrer");
  return Response.json(value, { status, headers });
}

const failure = (status: number, message: string, headers?: HeadersInit) =>
  result(status, { error: { code: status, message } }, headers);
const hidden = () => failure(404, "路由不存在");
const offline = () => failure(503, "隔离验收服务暂不可用");

async function credentials(request: Request) {
  const reader = request.body?.getReader();
  if (!reader) return null;
  const bytes = new Uint8Array(maxBody);
  let size = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (size + value.byteLength > bytes.length) {
        void reader.cancel().catch(() => {});
        return null;
      }
      bytes.set(value, size);
      size += value.byteLength;
    }
    const value: unknown = JSON.parse(
      new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(0, size)),
    );
    if (
      !value ||
      typeof value !== "object" ||
      Object.keys(value).length !== 2 ||
      !("username" in value && "password" in value) ||
      typeof value.username !== "string" ||
      typeof value.password !== "string" ||
      !usernameValid(value.username) ||
      !passwordValid(value.password)
    )
      return null;
    return { username: value.username, password: value.password };
  } catch {
    return null;
  } finally {
    reader.releaseLock();
  }
}

export function createCloudStageAdminEntry(options?: StageOptions) {
  if (
    options?.enabled !== true ||
    !stageHost.test(options.origin) ||
    !/^scrypt-v1:[0-9a-f]{32}:[0-9a-f]{128}$/.test(options.passwordHash) ||
    !Number.isSafeInteger(options.loginUntil)
  ) {
    return async (_request: Request) => hidden();
  }
  const { client, origin, passwordHash, loginUntil, now = Date.now } = options;
  const databaseSessions = createMakersWebSessions({ enabled: true, client });
  const session = {
    origin,
    now,
    sessions: {
      findActive: async (digest: string, at: number) => {
        const active = await databaseSessions.findActive(digest, at);
        return active?.administratorId === stageActor ? active : null;
      },
      revoke: databaseSessions.revoke,
    },
  };
  const gate = createWebSessionGate(session);
  const publish = createCloudAdminPublishEntry({
    enabled: true,
    session,
    publish: createMakersPublishRepository({ enabled: true, client }),
  });

  async function booleanRpc(
    name: string,
    args: Readonly<Record<string, string | number>>,
  ) {
    const reply = await client.rpc(name, args);
    if (
      !reply ||
      typeof reply !== "object" ||
      !("error" in reply) ||
      reply.error !== null ||
      !("data" in reply) ||
      !Array.isArray(reply.data) ||
      reply.data.length !== 1 ||
      typeof reply.data[0] !== "boolean"
    )
      throw new Error("隔离会话不可用");
    return reply.data[0];
  }

  return async (request: Request): Promise<Response> => {
    const url = new URL(request.url);
    if (url.origin !== origin || url.href.includes("?") || url.hash)
      return hidden();
    const at = now();
    if (
      !Number.isSafeInteger(at) ||
      at < 1 ||
      at >= loginUntil ||
      loginUntil - at > 24 * 60 * 60 * 1000
    )
      return hidden();
    if (stagePublishPath.test(url.pathname)) return publish(request);
    if (
      url.pathname === "/api/v1/admin/session" ||
      url.pathname === "/api/v1/admin/logout"
    )
      return gate.handle(request);
    if (url.pathname !== "/api/v1/admin/login") return hidden();
    if (request.method !== "POST")
      return failure(405, "请求方法不支持", { Allow: "POST" });
    const site = request.headers.get("sec-fetch-site");
    if (
      request.headers.get("origin") !== origin ||
      (site !== null && site !== "same-origin")
    )
      return failure(403, "请求来源不符");
    if (
      request.headers
        .get("content-type")
        ?.split(";")[0]
        ?.trim()
        .toLowerCase() !== "application/json"
    )
      return failure(415, "登录请求须使用 JSON");
    const length = request.headers.get("content-length");
    if (length !== null && (!/^\d+$/.test(length) || Number(length) > maxBody))
      return failure(413, "登录请求过大");
    const submitted = await credentials(request);
    if (!submitted) return failure(400, "登录请求无效");

    try {
      if (
        !(await booleanRpc("portal_stage_admin_login_admit_v1", { p_now: at }))
      )
        return failure(429, "登录尝试过多，请稍后再试");
      if (
        !(await verifyPassword(
          submitted.password,
          submitted.username === stageLoginName ? passwordHash : undefined,
        ))
      )
        return failure(401, "帐号或密码不正确");
      const raw = sessionToken();
      const csrf = sessionToken();
      if (
        !(await booleanRpc("portal_stage_admin_session_issue_v1", {
          p_digest: tokenDigest(raw),
          p_csrf: csrf,
          p_now: at,
          p_expires_at: at + ttl,
        }))
      )
        return offline();
      return result(
        200,
        { data: { csrf } },
        {
          "Set-Cookie": `__Host-portal_session=${raw}; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=${ttl / 1000}`,
        },
      );
    } catch {
      return offline();
    }
  };
}
