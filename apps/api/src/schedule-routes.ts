import type { FastifyInstance, FastifyRequest, FastifyReply } from "fastify";
import type { Store } from "./db.ts";
import { scheduleHorizon } from "./schedule.ts";

const id = { type: "integer", minimum: 1, maximum: Number.MAX_SAFE_INTEGER };
const schema = (properties: Record<string, unknown>) => ({
  type: "object",
  properties,
  required: Object.keys(properties),
  additionalProperties: false,
});
type Options = {
  store: Store;
  now: () => number;
  authorizeRead: (req: FastifyRequest) => unknown;
  authorizeWrite: (req: FastifyRequest) => number;
  fail: (status: number, message: string) => never;
};
const privateResponse = (reply: FastifyReply) =>
  reply.header("Cache-Control", "private, no-store");

export function scheduleRoutes(
  app: FastifyInstance,
  { store, now, authorizeRead, authorizeWrite, fail }: Options,
) {
  const path = "/api/v1/admin/content/:id/schedule";
  app.get<{ Params: { id: number } }>(
    path,
    { schema: { params: schema({ id }) } },
    async (request, reply) => {
      privateResponse(reply);
      authorizeRead(request);
      if (!store.entry(request.params.id)) return fail(404, "内容不存在");
      return {
        data: store.schedule
          .list(request.params.id)
          .map(({ administratorId: _, ...safe }) => safe),
      };
    },
  );
  app.post<{
    Params: { id: number };
    Body: { revision: number; runAt: number };
  }>(
    path,
    {
      schema: {
        params: schema({ id }),
        body: schema({ revision: id, runAt: id }),
      },
    },
    async (request, reply) => {
      privateResponse(reply);
      const admin = authorizeWrite(request),
        time = now(),
        { revision, runAt } = request.body;
      if (runAt <= time || runAt > time + scheduleHorizon)
        return fail(400, "请选择将来一年内的发布时间");
      const { administratorId: _, ...data } = store.schedule.add(
        request.params.id,
        revision,
        runAt,
        admin,
        time,
      );
      return { data };
    },
  );
  app.delete<{ Params: { id: number; job: number } }>(
    path + "/:job",
    { schema: { params: schema({ id, job: id }) } },
    async (request, reply) => {
      privateResponse(reply);
      store.schedule.cancel(
        request.params.id,
        request.params.job,
        authorizeWrite(request),
        now(),
      );
      return reply.code(204).send();
    },
  );
}
