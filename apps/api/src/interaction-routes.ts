import type { FastifyInstance, FastifyRequest, FastifyReply } from "fastify";
import type { Store } from "./db.ts";
import { statuses } from "./interactions.ts";
import type { ModerationStatus } from "./interactions.ts";
import { sessionToken, tokenDigest } from "./auth.ts";

type Topic = { kind: "post" | "moment"; slug: string };
type Page = { page?: number; limit?: number };
type NewComment = {
  nickname: string;
  text: string;
  contact?: string;
  parent?: number;
};
type NewLink = { url: string; name: string; summary: string; contact?: string };
const shape = (
  properties: Record<string, unknown>,
  required = Object.keys(properties),
) => ({ type: "object", additionalProperties: false, properties, required });
const id = { type: "integer", minimum: 1, maximum: Number.MAX_SAFE_INTEGER };
const topic = shape({
  kind: { type: "string", enum: ["post", "moment"] },
  slug: {
    type: "string",
    minLength: 1,
    maxLength: 96,
    pattern: "^[a-z0-9]+(?:-[a-z0-9]+)*$",
  },
});
const reviewState = { type: "string", enum: [...statuses] };
const flag = { type: "boolean" };
const words = (maxLength: number) => ({
  type: "string",
  minLength: 1,
  maxLength,
  pattern: "\\S",
});
const optionalContact = { type: "string", maxLength: 128 };
const page = { page: { ...id, maximum: 10000 }, limit: { ...id, maximum: 50 } };
const requestLimit = (max: number) => ({
  rateLimit: { max, timeWindow: "1 minute" },
});
const ok = <T>(data: T) => ({ data });
const privateResponse = (reply: FastifyReply) =>
  reply.header("Cache-Control", "private, no-store");

interface RouteOptions {
  store: Store;
  secure: boolean;
  now: () => number;
  checkOrigin: (r: FastifyRequest) => void;
  authorizeRead: (r: FastifyRequest) => unknown;
  authorizeWrite: (r: FastifyRequest) => number;
  fail: (status: number, message: string) => never;
}

export function interactionRoutes(
  app: FastifyInstance,
  {
    store,
    secure,
    now,
    checkOrigin,
    authorizeRead,
    authorizeWrite,
    fail,
  }: RouteOptions,
) {
  const cookieKey = secure ? "__Host-portal_visitor" : "portal_visitor";
  const currentVisitor = (request: FastifyRequest) => {
    const value = request.cookies[cookieKey];
    return value && /^[A-Za-z0-9_-]{43}$/.test(value) ? value : undefined;
  };
  const digestFrom = (request: FastifyRequest) => {
    const token = currentVisitor(request);
    return token ? tokenDigest(token) : undefined;
  };
  function requireTopic(input: Topic) {
    return (
      store.interactions.topic(input.kind, input.slug) ??
      fail(404, "内容不存在")
    );
  }
  function paginate<T>(query: Page, get: (n: number, offset: number) => T[]) {
    const { page: current = 1, limit = 20 } = query;
    const data = get(limit + 1, (current - 1) * limit);
    return {
      data: data.slice(0, limit),
      pagination: { page: current, limit, hasMore: data.length > limit },
    };
  }
  function linkURL(input: string) {
    let url: URL;
    try {
      url = new URL(input);
    } catch {
      return fail(400, "网站地址无效");
    }
    if (
      !["http:", "https:"].includes(url.protocol) ||
      url.username ||
      url.password ||
      !url.hostname.includes(".")
    )
      return fail(400, "网站地址无效");
    url.hash = "";
    return url.href;
  }
  app.get<{ Params: Topic; Querystring: Page }>(
    "/api/v1/comments/:kind/:slug",
    { schema: { params: topic, querystring: shape(page, []) } },
    async (request, reply) => {
      privateResponse(reply);
      const document = requireTopic(request.params);
      return {
        ...paginate(request.query, (n, o) =>
          store.interactions.comments(document, n, o),
        ),
        canComment: store.interactions.threadOpen(document),
      };
    },
  );
  app.post<{ Params: Topic; Body: NewComment }>(
    "/api/v1/comments/:kind/:slug",
    {
      config: requestLimit(5),
      schema: {
        params: topic,
        body: shape(
          {
            nickname: words(40),
            text: words(2000),
            contact: optionalContact,
            parent: id,
          },
          ["nickname", "text"],
        ),
      },
    },
    async (request, reply) => {
      privateResponse(reply);
      checkOrigin(request);
      const body = request.body;
      const result = store.interactions.addComment(
        requireTopic(request.params),
        {
          ...body,
          nickname: body.nickname.trim(),
          text: body.text.trim(),
          contact: body.contact?.trim(),
        },
        now(),
      );
      if ("error" in result)
        return result.error === "parent"
          ? fail(400, "被回复的评论不存在")
          : fail(403, "评论已关闭");
      return reply.code(201).send(ok(result));
    },
  );
  app.get<{ Params: Topic }>(
    "/api/v1/reactions/:kind/:slug",
    { schema: { params: topic } },
    async (request, reply) => {
      privateResponse(reply);
      return ok(
        store.interactions.reaction(
          requireTopic(request.params),
          digestFrom(request),
        ),
      );
    },
  );
  app.put<{ Params: Topic; Body: { active: boolean } }>(
    "/api/v1/reactions/:kind/:slug",
    {
      config: requestLimit(30),
      schema: { params: topic, body: shape({ active: flag }) },
    },
    async (request, reply) => {
      privateResponse(reply);
      checkOrigin(request);
      const document = requireTopic(request.params);
      if (!store.interactions.policy("likes")) return fail(403, "点赞已关闭");
      let token = currentVisitor(request);
      if (!token) {
        if (!request.body.active)
          return ok(store.interactions.reaction(document));
        token = sessionToken();
        reply.setCookie(cookieKey, token, {
          httpOnly: true,
          path: "/",
          secure,
          sameSite: "strict",
          maxAge: 180 * 24 * 60 * 60,
        });
      }
      return ok(
        store.interactions.react(
          document,
          tokenDigest(token),
          request.body.active,
          now(),
        ),
      );
    },
  );
  app.get<{ Querystring: Page }>(
    "/api/v1/friends",
    { schema: { querystring: shape(page, []) } },
    async (request) => ({
      ...paginate(request.query, (n, o) =>
        store.interactions.approvedFriends(n, o),
      ),
      canApply: store.interactions.policy("friends"),
    }),
  );
  app.post<{ Body: NewLink }>(
    "/api/v1/friend-applications",
    {
      config: requestLimit(4),
      schema: {
        body: shape(
          {
            url: words(1024),
            name: words(80),
            summary: words(500),
            contact: optionalContact,
          },
          ["url", "name", "summary"],
        ),
      },
    },
    async (request, reply) => {
      privateResponse(reply);
      checkOrigin(request);
      const { url, name, summary, contact } = request.body;
      const result = store.interactions.friendApplication(
        {
          url: linkURL(url),
          name: name.trim(),
          summary: summary.trim(),
          contact: contact?.trim(),
        },
        now(),
      );
      if ("error" in result)
        return result.error === "closed"
          ? fail(403, "友链申请已关闭")
          : fail(409, "该网站已有待审或已通过的申请");
      return reply.code(201).send(ok(result));
    },
  );
  app.get("/api/v1/admin/interactions/policy", async (request, reply) => {
    privateResponse(reply);
    authorizeRead(request);
    return ok({
      comments: store.interactions.policy("comments"),
      friends: store.interactions.policy("friends"),
      likes: store.interactions.policy("likes"),
    });
  });
  app.put<{
    Params: { type: "comments" | "friends" | "likes" };
    Body: { enabled: boolean };
  }>(
    "/api/v1/admin/interactions/policy/:type",
    {
      schema: {
        params: shape({
          type: { type: "string", enum: ["comments", "friends", "likes"] },
        }),
        body: shape({ enabled: flag }),
      },
    },
    async (request, reply) => {
      privateResponse(reply);
      store.interactions.configure(
        request.params.type,
        request.body.enabled,
        authorizeWrite(request),
        now(),
      );
      return reply.code(204).send();
    },
  );
  app.put<{ Params: { id: number }; Body: { enabled: boolean } }>(
    "/api/v1/admin/interactions/thread/:id",
    {
      schema: { params: shape({ id }), body: shape({ enabled: flag }) },
    },
    async (request, reply) => {
      privateResponse(reply);
      if (
        !store.interactions.configureThread(
          request.params.id,
          request.body.enabled,
          authorizeWrite(request),
          now(),
        )
      )
        return fail(404, "内容不存在");
      return reply.code(204).send();
    },
  );
  app.post<{ Params: Topic; Body: { parent: number; text: string } }>(
    "/api/v1/admin/interactions/reply/:kind/:slug",
    {
      schema: { params: topic, body: shape({ parent: id, text: words(2000) }) },
    },
    async (request, reply) => {
      privateResponse(reply);
      const admin = authorizeWrite(request);
      const result = store.interactions.addComment(
        requireTopic(request.params),
        { ...request.body, nickname: "管理员", text: request.body.text.trim() },
        now(),
        admin,
      );
      if ("error" in result) return fail(400, "无法回复该评论");
      return reply.code(201).send(ok(result));
    },
  );
  app.get<{
    Params: { type: "comments" | "friends" };
    Querystring: Page & { state?: ModerationStatus };
  }>(
    "/api/v1/admin/interactions/:type",
    {
      schema: {
        params: shape({
          type: { type: "string", enum: ["comments", "friends"] },
        }),
        querystring: shape({ ...page, state: reviewState }, []),
      },
    },
    async (request, reply) => {
      privateResponse(reply);
      authorizeRead(request);
      return paginate(request.query, (n, o) =>
        store.interactions.moderationQueue(
          request.params.type,
          request.query.state ?? "pending",
          n,
          o,
        ),
      );
    },
  );
  app.put<{
    Params: { type: "comments" | "friends"; id: number };
    Body: { state: ModerationStatus; pinned?: boolean };
  }>(
    "/api/v1/admin/interactions/:type/:id",
    {
      schema: {
        params: shape({
          type: { type: "string", enum: ["comments", "friends"] },
          id,
        }),
        body: shape({ state: reviewState, pinned: flag }, ["state"]),
      },
    },
    async (request, reply) => {
      privateResponse(reply);
      const admin = authorizeWrite(request),
        { type, id } = request.params;
      const { state, pinned = false } = request.body;
      if (type === "comments") {
        if (
          !store.interactions.moderateComment(id, state, pinned, admin, now())
        )
          return fail(404, "评论不存在");
      } else {
        const result = store.interactions.moderateFriend(
          id,
          state,
          admin,
          now(),
        );
        if (result === "missing") return fail(404, "申请不存在");
        if (result === "conflict")
          return fail(409, "该网站已有待审或已通过的申请");
      }
      return reply.code(204).send();
    },
  );
}
