import type { FastifyInstance, FastifyRequest, FastifyReply } from "fastify";
import type { Store } from "./db.ts";
import {
  imageHash,
  InvalidUpload,
  maxImageBytes,
  mediaMimes,
  sanitizeImage,
} from "./media.ts";
import type { makeLocalMedia } from "./media.ts";

type LocalMedia = Awaited<ReturnType<typeof makeLocalMedia>>;
const object = (
  properties: Record<string, unknown>,
  required = Object.keys(properties),
) => ({ type: "object", additionalProperties: false, properties, required });
const id = { type: "string", pattern: "^[0-9a-f]{64}$" };
const chars = (maxLength: number) => ({ type: "string", maxLength });
const params = object({ id });
const count = { type: "integer", minimum: 1, maximum: 50, default: 20 };
const offset = { type: "integer", minimum: 0, maximum: 100000, default: 0 };
interface Id {
  id: string;
}
interface Meta {
  label: string;
  alt: string;
  description: string;
  category: string;
}
interface RouteOptions {
  store: Store;
  file: LocalMedia;
  now: () => number;
  authorizeRead: (request: FastifyRequest) => unknown;
  authorizeWrite: (request: FastifyRequest) => number;
  fail: (status: number, message: string) => never;
}

export async function mediaRoutes(
  app: FastifyInstance,
  { store, file, now, authorizeRead, authorizeWrite, fail }: RouteOptions,
) {
  const privateResponse = (reply: FastifyReply) =>
    reply.header("Cache-Control", "private, no-store");
  for (const mime of mediaMimes)
    app.addContentTypeParser(
      mime,
      { parseAs: "buffer", bodyLimit: maxImageBytes },
      (_request, body, done) => done(null, body),
    );
  app.get<{ Querystring: { q?: string; limit?: number; offset?: number } }>(
    "/api/v1/admin/media",
    {
      schema: {
        querystring: object({ q: chars(120), limit: count, offset }, []),
      },
    },
    async (request, reply) => {
      privateResponse(reply);
      authorizeRead(request);
      const { limit = 20, offset = 0, q = "" } = request.query;
      const records = store.media.list(q.trim(), limit + 1, offset);
      return {
        data: records.slice(0, limit),
        pagination: { hasMore: records.length > limit, limit, offset },
      };
    },
  );
  app.post<{ Body: Buffer }>(
    "/api/v1/admin/media",
    {
      bodyLimit: maxImageBytes,
      config: { rateLimit: { max: 18, timeWindow: "1 minute" } },
    },
    async (request, reply) => {
      privateResponse(reply);
      const admin = authorizeWrite(request);
      const mime = mediaMimes.find(
        (option) => option === request.headers["content-type"],
      );
      if (!mime) return fail(415, "仅支持 JPEG、PNG、WebP、AVIF、GIF");
      if (!Buffer.isBuffer(request.body)) return fail(400, "图片格式无效");
      const raw = request.body;
      const id = imageHash(raw);
      const known = store.media.get(id);
      if (known) return { data: known, duplicate: true };
      let label = "";
      const encoded = request.headers["x-media-label"];
      if (typeof encoded === "string" && encoded.length <= 360) {
        try {
          label = decodeURIComponent(encoded)
            .replace(/[\\/\\x00-\\x1F]+/g, " ")
            .trim()
            .slice(0, 120);
        } catch {
          return fail(400, "图片名称编码无效");
        }
      }
      try {
        const cleaned = await sanitizeImage(raw, mime);
        await file.save(id, raw, cleaned.data);
        const record = store.media.add(
          {
            id,
            mime,
            bytes: raw.length,
            servedBytes: cleaned.data.length,
            width: cleaned.width,
            height: cleaned.height,
            frames: cleaned.frames,
            label: label || id.slice(0, 12),
            createdAt: now(),
          },
          admin,
        );
        return reply
          .code(record.created ? 201 : 200)
          .send({ data: record.asset, duplicate: !record.created });
      } catch (error) {
        if (error instanceof InvalidUpload) return fail(422, error.message);
        throw error;
      }
    },
  );
  app.patch<{ Params: Id; Body: Meta }>(
    "/api/v1/admin/media/:id",
    {
      schema: {
        params,
        body: object({
          label: { ...chars(120), minLength: 1, pattern: "\\S" },
          alt: chars(240),
          description: chars(1000),
          category: chars(50),
        }),
      },
    },
    async (request, reply) => {
      privateResponse(reply);
      const admin = authorizeWrite(request),
        { label, alt, description, category } = request.body;
      const data = store.media.edit(
        request.params.id,
        {
          label: label.trim(),
          alt: alt.trim(),
          description: description.trim(),
          category: category.trim(),
        },
        admin,
        now(),
      );
      if (!data) return fail(404, "图片不存在");
      return { data };
    },
  );
  app.put<{ Params: Id; Body: { visible: boolean } }>(
    "/api/v1/admin/media/:id/visibility",
    {
      schema: { params, body: object({ visible: { type: "boolean" } }) },
    },
    async (request, reply) => {
      privateResponse(reply);
      const result = store.media.visibility(
        request.params.id,
        request.body.visible,
        authorizeWrite(request),
        now(),
      );
      if (result === "missing") return fail(404, "图片不存在");
      if (result === "in-use")
        return fail(409, "图片仍被草稿、发布内容或历史修订引用");
      return reply.code(204).send();
    },
  );
  async function read(
    request: FastifyRequest<{ Params: Id }>,
    reply: FastifyReply,
    isAdmin: boolean,
    publishedContentOnly = false,
  ) {
    if (publishedContentOnly) privateResponse(reply);
    if (isAdmin) {
      privateResponse(reply);
      authorizeRead(request);
    }
    const found = store.media.get(request.params.id);
    if (!found || (!isAdmin && (publishedContentOnly
      ? !store.publishedMediaReferenced(request.params.id)
      : !found.visible))) return fail(404, "图片不存在");
    const body = await file.read(found.id);
    if (body.length !== found.servedBytes) return fail(503, "图片暂不可用");
    const etag = '"' + imageHash(body) + '"';
    reply
      .type(found.mime)
      .header("ETag", etag)
      .header("Content-Security-Policy", "default-src 'none'; sandbox");
    if (!isAdmin && !publishedContentOnly)
      reply.header("Cache-Control", "public, max-age=300, must-revalidate");
    if (request.headers["if-none-match"] === etag)
      return reply.code(304).send();
    return reply.send(body);
  }
  app.get<{ Params: Id }>(
    "/api/v1/admin/media/:id/preview",
    { schema: { params } },
    async (request, reply) => read(request, reply, true),
  );
  app.get<{ Params: Id }>(
    "/api/v1/media/:id",
    { schema: { params } },
    async (request, reply) => read(request, reply, false),
  );
  app.get<{ Params: Id }>(
    "/api/v1/content-image/:id",
    { schema: { params } },
    async (request, reply) => read(request, reply, false, true),
  );
}
