import type { FastifyInstance, FastifyRequest, FastifyReply } from "fastify";
import type { Store } from "./db.ts";
import { parsePortalSettings } from "../../../src/lib/site-contract.ts";

type Options = {
  store: Store;
  now: () => number;
  authorizeRead: (r: FastifyRequest) => unknown;
  authorizeWrite: (r: FastifyRequest) => number;
  onPublished?: () => void;
  fail: (status: number, message: string) => never;
};
const privateResponse = (reply: FastifyReply) =>
  reply.header("Cache-Control", "private, no-store");
const revision = {
  type: "integer",
  minimum: 1,
  maximum: Number.MAX_SAFE_INTEGER,
};
const body = (properties: Record<string, unknown>) => ({
  type: "object",
  properties,
  required: Object.keys(properties),
  additionalProperties: false,
});

export function siteSettingsRoutes(
  app: FastifyInstance,
  { store, now, authorizeRead, authorizeWrite, onPublished, fail }: Options,
) {
  const path = "/api/v1/admin/site-settings";
  app.get("/api/v1/site-settings", async (_request, reply) => {
    reply.header("Cache-Control", "no-cache");
    return { data: store.siteSettings.public() };
  });
  app.get(path, async (request, reply) => {
    privateResponse(reply);
    authorizeRead(request);
    return { data: store.siteSettings.draft() };
  });
  app.get(path + "/history", async (request, reply) => {
    privateResponse(reply);
    authorizeRead(request);
    return { data: store.siteSettings.list() };
  });
  app.put<{ Body: { revision: number; settings: unknown } }>(
    path,
    { schema: { body: body({ revision, settings: { type: "object" } }) } },
    async (request, reply) => {
      privateResponse(reply);
      const admin = authorizeWrite(request);
      let settings;
      try {
        settings = parsePortalSettings(request.body.settings);
      } catch (error) {
        return fail(
          400,
          error instanceof Error ? error.message : "站点设置无效",
        );
      }
      return {
        data: store.siteSettings.change(
          request.body.revision,
          settings,
          admin,
          now(),
        ),
      };
    },
  );
  app.post<{ Body: { revision: number; source: number } }>(
    path + "/restore",
    { schema: { body: body({ revision, source: revision }) } },
    async (request, reply) => {
      privateResponse(reply);
      const admin = authorizeWrite(request);
      return {
        data: store.siteSettings.restore(
          request.body.revision,
          request.body.source,
          admin,
          now(),
        ),
      };
    },
  );
  app.post<{ Body: { revision: number } }>(
    path + "/publish",
    { schema: { body: body({ revision }) } },
    async (request, reply) => {
      privateResponse(reply);
      const admin = authorizeWrite(request);
      const published = store.siteSettings.publish(
        request.body.revision,
        admin,
        now(),
      );
      onPublished?.();
      return { data: published };
    },
  );
}
