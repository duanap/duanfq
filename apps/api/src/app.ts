import { withdrawalView } from "./withdrawal-view.ts";
import { siteSettingsRoutes } from "./site-settings-routes.ts";
import { scheduleRoutes } from "./schedule-routes.ts";
import { mediaRoutes } from "./media-routes.ts";
import type { makeLocalMedia } from "./media.ts";
import Fastify from "fastify";
import type { FastifyReply, FastifyRequest } from "fastify";
import cookie from "@fastify/cookie";
import { interactionRoutes } from "./interaction-routes.ts";
import rateLimit from "@fastify/rate-limit";
import { DataError } from "./db.ts";
import type { ReleaseManager } from "./release.ts";
import type { AdminOverview } from "../../../src/lib/admin-overview-contract.ts";
import { disabledReleaseStatus } from "../../../src/lib/admin-overview-contract.ts";
import { kinds, publicContent, publicRules } from "./public-content.ts";
import type { ContentInput, Kind, Store } from "./db.ts";
import {
  sameToken,
  sessionToken,
  tokenDigest,
  usernameValid,
  verifyPassword,
} from "./auth.ts";

const ageMs = 8 * 60 * 60 * 1000;
const enumKind = { type: "string", enum: [...kinds] };
const slug = {
  type: "string",
  minLength: 1,
  maxLength: publicRules.maxSlug,
  pattern: publicRules.slug,
};
const positive = {
  type: "integer",
  minimum: 1,
  maximum: Number.MAX_SAFE_INTEGER,
};
const fields = {
  slug,
  title: { type: "string", minLength: 1, maxLength: 160, pattern: "\\S" },
  markdown: { type: "string", maxLength: 65536 },
};
const object = (
  properties: Record<string, unknown>,
  required = Object.keys(properties),
) => ({ type: "object", additionalProperties: false, required, properties });
const pageQuery = object(
  {
    kind: enumKind,
    page: { ...positive, maximum: publicRules.maxPage },
    limit: { ...positive, maximum: publicRules.maxLimit },
  },
  ["kind"],
);
const adminPageQuery = object(
  {
    kind: enumKind,
    page: { ...positive, maximum: publicRules.maxPage },
    limit: { ...positive, maximum: publicRules.maxLimit },
    project: slug,
    version: { type: "string", minLength: 1, maxLength: 80 },
    order: { enum: ["updated", "date"] },
  },
  ["kind"],
);
const idParams = object({ id: positive });
const idRevision = object({ revision: positive });
const editFields = object({ ...fields, revision: positive });
const createFields = object({ ...fields, kind: enumKind });
type Page = { kind: Kind; page?: number; limit?: number };
type AdminPage = Page & {
  project?: string;
  version?: string;
  order?: "updated" | "date";
};
type ById = { id: number };
type Revision = { revision: number };
type WithEdit = Omit<ContentInput, "kind"> & Revision;

export interface AppOptions {
  store: Store;
  origin: string;
  now?: () => number;
  log?: boolean;
  localProxy?: boolean;
  localMedia?: Awaited<ReturnType<typeof makeLocalMedia>>;
  release?: Pick<ReleaseManager, "trigger" | "status" | "retry" | "protectWithdrawal">;
}
class RequestError extends Error {
  statusCode: number;
  code: string;
  constructor(statusCode: number, code: string) {
    super(code);
    this.statusCode = statusCode;
    this.code = code;
  }
}
export async function makeApp({
  store,
  origin,
  now = Date.now,
  log = false,
  localProxy = false,
  localMedia,
  release,
}: AppOptions) {
  const releaseStatus = () =>
    release ? release.status() : disabledReleaseStatus();
  const parsedOrigin = new URL(origin);
  if (
    parsedOrigin.origin !== origin ||
    !["http:", "https:"].includes(parsedOrigin.protocol)
  )
    throw new Error("必须提供不含路径的 HTTP(S) 同源地址");
  const secure = parsedOrigin.protocol === "https:";
  if (
    !secure &&
    !["localhost", "127.0.0.1", "[::1]"].includes(parsedOrigin.hostname)
  )
    throw new Error("非本机必须使用 HTTPS");
  const cookieName = secure ? "__Host-portal_session" : "portal_session";
  const opts = {
    httpOnly: true,
    secure,
    sameSite: "strict" as const,
    path: "/",
    maxAge: ageMs / 1000,
  };
  const app = Fastify({
    bodyLimit: 96 * 1024,
    logger: log,
    logController: new Fastify.LogController({ disableRequestLogging: true }),
    // Only the local Nginx hop may supply the single, overwritten client address.
    trustProxy: localProxy
      ? (address: string, hop: number) => hop === 0 && address === "127.0.0.1"
      : false,
    ajv: { customOptions: { removeAdditional: false, allErrors: false } },
  });
  function auth(request: FastifyRequest) {
    const token = request.cookies[cookieName];
    const digest =
      token && /^[A-Za-z0-9_-]{43}$/.test(token)
        ? tokenDigest(token)
        : undefined;
    const current = digest && store.session(digest, now());
    if (!digest || !current) throw new RequestError(401, "需要登录");
    return { ...current, digest };
  }
  function checkOrigin(request: FastifyRequest) {
    if (request.headers.origin !== origin)
      throw new RequestError(403, "请求来源不符");
  }
  function authorizeWrite(request: FastifyRequest) {
    checkOrigin(request);
    const authenticated = auth(request);
    const sent = request.headers["x-csrf-token"];
    if (typeof sent !== "string" || !sameToken(sent, authenticated.csrf))
      throw new RequestError(403, "会话验证失败");
    return authenticated;
  }
  function protectedWrite(request: FastifyRequest) {
    return authorizeWrite(request).administratorId;
  }
  function ok<T>(data: T) {
    return { data };
  }
  function page(rows: unknown[], current: number, limit: number) {
    return {
      data: rows.slice(0, limit),
      pagination: { page: current, limit, hasMore: rows.length > limit },
    };
  }
  function missing(): never {
    throw new RequestError(404, "内容不存在");
  }
  function noStore(
    _request: FastifyRequest,
    reply: FastifyReply,
    done: () => void,
  ) {
    reply.header("Cache-Control", "private, no-store");
    done();
  }
  app.addHook("onRequest", (_request, reply, done) => {
    reply.header("X-Content-Type-Options", "nosniff");
    reply.header("Referrer-Policy", "no-referrer");
    done();
  });
  app.setErrorHandler((error, request, reply) => {
    const status =
      error instanceof DataError
        ? error.code === "missing"
          ? 404
          : 409
        : (error instanceof Error && "statusCode" in error
            ? Number(error.statusCode)
            : 0) || 500;
    const message =
      error instanceof RequestError
        ? error.code
        : ((
            {
              400: "参数不符合要求",
              401: "需要登录",
              403: "访问被拒绝",
              404: "内容不存在",
              409: "内容冲突，请刷新后再试",
              413: "请求内容超限",
              415: "请求格式不受支持",
              429: "请求过于频繁",
            } as Record<number, string>
          )[status] ?? "服务暂不可用");
    if (status >= 500)
      request.log.error({ requestId: request.id }, "处理接口失败");
    return reply
      .code(status)
      .header("Cache-Control", "no-store")
      .send({ error: { code: status, message, requestId: request.id } });
  });
  app.setNotFoundHandler((request, reply) =>
    reply
      .code(404)
      .header("Cache-Control", "no-store")
      .send({
        error: { code: 404, message: "路径不存在", requestId: request.id },
      }),
  );
  await app.register(cookie);
  await app.register(rateLimit, {
    max: 150,
    timeWindow: "1 minute",
    skipOnError: false,
  });
  app.get("/health", async () => ok({ healthy: true }));
  withdrawalView(app, store);
  const publicRead = publicContent(store);
  app.get<{ Querystring: Page }>(
    "/api/v1/content",
    { schema: { querystring: pageQuery } },
    async ({ query }) => publicRead.list(query),
  );
  app.get<{ Params: { kind: Kind; slug: string } }>(
    "/api/v1/content/:kind/:slug",
    { schema: { params: object({ kind: enumKind, slug }) } },
    async ({ params }) =>
      (await publicRead.detail(params.kind, params.slug)) ?? missing(),
  );
  await app.register(
    async function adminRoutes(router) {
      router.addHook("onRequest", noStore);
      router.post<{ Body: { username: string; password: string } }>(
        "/login",
        {
          config: { rateLimit: { max: 6, timeWindow: "1 minute" } },
          schema: {
            body: object({
              username: { type: "string", maxLength: 32 },
              password: { type: "string", maxLength: 256 },
            }),
          },
        },
        async (request, reply) => {
          checkOrigin(request);
          const username = request.body.username.trim().toLowerCase();
          const admin = usernameValid(username)
            ? store.admin(username)
            : undefined;
          if (
            !(await verifyPassword(
              request.body.password,
              admin?.passwordHash,
            )) ||
            !admin
          )
            throw new RequestError(401, "用户名或口令不正确");
          const token = sessionToken(),
            csrf = sessionToken(),
            started = now();
          const previous = request.cookies[cookieName];
          if (previous && /^[A-Za-z0-9_-]{43}$/.test(previous))
            store.removeSession(tokenDigest(previous));
          store.addSession(
            tokenDigest(token),
            admin.id,
            csrf,
            started + ageMs,
            started,
          );
          reply.setCookie(cookieName, token, opts);
          return ok({ csrf });
        },
      );
      router.get("/session", async (request) =>
        ok({ csrf: auth(request).csrf }),
      );
      router.get("/overview", async (request) => {
        auth(request);
        const overview: AdminOverview = {
          ...store.overview(),
          release: releaseStatus(),
        };
        return ok(overview);
      });
      router.get("/release", async (request) => {
        auth(request);
        return ok(releaseStatus());
      });
      router.post("/release/retry", async (request) => {
        authorizeWrite(request);
        if (!release || !release.status().enabled)
          throw new RequestError(409, "本机静态重建未启用");
        return ok(release.retry());
      });
      router.post("/logout", async (request, reply) => {
        store.removeSession(authorizeWrite(request).digest);
        reply.clearCookie(cookieName, {
          httpOnly: true,
          secure,
          sameSite: "strict",
          path: "/",
        });
        return reply.code(204).send();
      });
      router.get<{ Querystring: AdminPage }>(
        "/content",
        { schema: { querystring: adminPageQuery } },
        async (request) => {
          auth(request);
          const {
            kind,
            page: num = 1,
            limit = 20,
            project,
            version,
            order,
          } = request.query;
          return page(
            store.drafts(kind, limit + 1, (num - 1) * limit, {
              project,
              version,
              order,
            }),
            num,
            limit,
          );
        },
      );
      router.get<{ Params: ById }>(
        "/content/:id",
        { schema: { params: idParams } },
        async (request) => {
          auth(request);
          const entry = store.entry(request.params.id);
          return ok(entry && entry.deletedAt === null ? entry : missing());
        },
      );
      router.get<{ Params: ById }>(
        "/content/:id/revisions",
        { schema: { params: idParams } },
        async (request) => {
          auth(request);
          store.entry(request.params.id) ?? missing();
          return ok(store.history(request.params.id));
        },
      );
      router.post<{ Body: ContentInput }>(
        "/content",
        { schema: { body: createFields } },
        async (request, reply) => {
          const result = store.createDraft(
            request.body,
            protectedWrite(request),
            now(),
          );
          return reply.code(201).send(ok(result));
        },
      );
      router.patch<{ Params: ById; Body: WithEdit }>(
        "/content/:id",
        { schema: { params: idParams, body: editFields } },
        async (request) => {
          const { revision, ...data } = request.body;
          return ok(
            store.updateDraft(
              request.params.id,
              revision,
              data,
              protectedWrite(request),
              now(),
            ),
          );
        },
      );
      router.post<{ Params: ById; Body: Revision & { from: number } }>(
        "/content/:id/restore",
        {
          schema: {
            params: idParams,
            body: object({ revision: positive, from: positive }),
          },
        },
        async (request) =>
          ok(
            store.restoreRevision(
              request.params.id,
              request.body.revision,
              request.body.from,
              protectedWrite(request),
              now(),
            ),
          ),
      );
      for (const action of ["publish", "withdraw", "deleteDraft"] as const) {
        const path = action === "deleteDraft" ? "delete" : action;
        router.post<{ Params: ById; Body: Revision }>(
          `/content/:id/${path}`,
          { schema: { params: idParams, body: idRevision } },
          async (request, reply) => {
            const admin = protectedWrite(request);
            const undo = action === "publish" ? undefined : release?.protectWithdrawal?.();
            try {
              store[action](request.params.id, request.body.revision, admin, now());
            } catch (error) {
              undo?.();
              throw error;
            }
            release?.trigger(action);
            return reply.code(204).send();
          },
        );
      }
    },
    { prefix: "/api/v1/admin" },
  );
  interactionRoutes(app, {
    store,
    secure,
    now,
    checkOrigin,
    authorizeRead: auth,
    authorizeWrite: protectedWrite,
    fail: (status, message) => {
      throw new RequestError(status, message);
    },
  });
  if (localMedia) {
    await app.register(async (router) =>
      mediaRoutes(router, {
        store,
        file: localMedia,
        now,
        authorizeRead: auth,
        authorizeWrite: protectedWrite,
        fail: (status, message) => {
          throw new RequestError(status, message);
        },
      }),
    );
  }
  scheduleRoutes(app, {
    store,
    now,
    authorizeRead: auth,
    authorizeWrite: protectedWrite,
    fail: (status, message) => {
      throw new RequestError(status, message);
    },
  });
  siteSettingsRoutes(app, {
    store,
    now,
    authorizeRead: auth,
    authorizeWrite: protectedWrite,
    onPublished: () => release?.trigger("site-settings"),
    fail: (status, message) => {
      throw new RequestError(status, message);
    },
  });
  return app;
}
