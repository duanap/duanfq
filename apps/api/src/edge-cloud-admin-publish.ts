import { boundedHttpJson, HttpBodyTooLarge } from "./bounded-http-json.ts";
import { createWebSessionGate, WebSessionError } from "./web-session.ts";
import type { WebSessionOptions } from "./web-session.ts";

const route =
  /^\/api\/v1\/admin\/content\/([1-9]\d{0,15})\/(publish|withdraw|delete)$/;
const maxBody = 1024;

export interface CloudPublishCommand {
  readonly id: number;
  readonly revision: number;
  readonly administratorId: number;
  readonly now: number;
}

export type CloudPublishRepository = (
  command: CloudPublishCommand,
) => Promise<"published" | "unchanged" | "not_found" | "conflict">;

export type CloudWithdrawRepository = (
  command: CloudPublishCommand,
) => Promise<"withdrawn" | "unchanged" | "not_found" | "conflict">;

export type CloudDeleteDraftRepository = (
  command: CloudPublishCommand,
) => Promise<"deleted" | "unchanged" | "not_found" | "conflict">;

interface Options {
  readonly enabled?: boolean;
  readonly session: WebSessionOptions;
  /** Exactly one atomic publish call; never invoke separate projection/audit writes. */
  readonly publish: CloudPublishRepository;
  /** Opt-in until the storage adapter supports atomic withdrawal and scheduling. */
  readonly withdraw?: CloudWithdrawRepository;
  readonly deleteDraft?: CloudDeleteDraftRepository;
}

function result(
  status: number,
  message?: string,
  additions?: HeadersInit,
): Response {
  const headers = new Headers(additions);
  headers.set("Cache-Control", "private, no-store");
  headers.set("Vary", "Origin, Cookie");
  headers.set("X-Content-Type-Options", "nosniff");
  headers.set("Cross-Origin-Resource-Policy", "same-origin");
  headers.set("Referrer-Policy", "no-referrer");
  return status === 204
    ? new Response(null, { status, headers })
    : Response.json({ error: { code: status, message } }, { status, headers });
}

class InvalidPublishBody extends Error {
  readonly status: 400 | 413 | 415;
  constructor(status: InvalidPublishBody["status"], message: string) {
    super(message);
    this.status = status;
  }
}

async function revisionOf(request: Request): Promise<number> {
  const contentType = request.headers.get("content-type");
  if (contentType?.split(";")[0]?.trim().toLowerCase() !== "application/json")
    throw new InvalidPublishBody(415, "请求必须使用 JSON");
  const declared = request.headers.get("content-length");
  if (
    declared !== null &&
    (!/^\d+$/.test(declared) || Number(declared) > maxBody)
  )
    throw new InvalidPublishBody(413, "发布请求体过大或长度不正确");
  try {
    const item = await boundedHttpJson(request, maxBody);
    if (
      !item ||
      typeof item !== "object" ||
      Object.keys(item).length !== 1 ||
      !("revision" in item) ||
      typeof item.revision !== "number" ||
      !Number.isSafeInteger(item.revision) ||
      item.revision < 1
    )
      throw new InvalidPublishBody(400, "只能提交当前修订号");
    return item.revision;
  } catch (error) {
    if (error instanceof InvalidPublishBody) throw error;
    if (error instanceof HttpBodyTooLarge)
      throw new InvalidPublishBody(413, "发布请求过大");
    throw new InvalidPublishBody(400, "发布请求须为有效的 JSON");
  }
}

export function createCloudAdminPublishEntry(options?: Options) {
  if (options?.enabled !== true) {
    return async (_request: Request) => result(404, "路径不存在");
  }

  const gate = createWebSessionGate(options.session);
  const clock = options.session.now ?? Date.now;
  const { publish, withdraw, deleteDraft } = options;

  return async (request: Request): Promise<Response> => {
    const url = new URL(request.url);
    const path = route.exec(url.pathname);
    if (!path || url.href.includes("?") || url.hash)
      return result(404, "路径不存在");
    const transition =
      path[2] === "withdraw"
        ? withdraw
        : path[2] === "delete"
          ? deleteDraft
          : publish;
    if (!transition) return result(404, "路径不存在");
    if (request.method !== "POST")
      return result(405, "请求方法不允许", { Allow: "POST" });
    const id = Number(path[1]);
    if (!Number.isSafeInteger(id)) return result(400, "文档编号不正确");

    try {
      const { administratorId } = await gate.authorizeMutation(request);
      const revision = await revisionOf(request);
      const now = clock();
      if (!Number.isSafeInteger(now) || now < 0)
        return result(503, "发布服务暂不可用");

      let outcome: Awaited<ReturnType<typeof transition>>;
      try {
        outcome = await transition({ id, revision, administratorId, now });
      } catch {
        return result(503, "发布服务暂不可用");
      }
      switch (outcome) {
        case "published":
        case "withdrawn":
        case "deleted":
        case "unchanged":
          return result(204);
        case "not_found":
          return result(404, "文档不存在");
        case "conflict":
          return result(409, "内容已更新，请重新载入");
        default:
          return result(503, "发布服务暂不可用");
      }
    } catch (error) {
      if (
        error instanceof WebSessionError ||
        error instanceof InvalidPublishBody
      )
        return result(error.status, error.message);
      return result(503, "发布服务暂不可用");
    }
  };
}
