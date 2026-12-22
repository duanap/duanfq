// 本机回环的一次消费，不启动时钟、计划任务或自动重试。
import { timingSafeEqual } from "node:crypto";

export const localQueueTickPath = "/internal/portal-stage/queue/tick";
const tokenPattern = /^[A-Za-z0-9_-]{43}$/;
const response = (value, status, extra = {}) =>
  Response.json(value, {
    status,
    headers: {
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer",
      ...extra,
    },
  });
const failure = (status, message, headers) =>
  response({ error: { code: status, message } }, status, headers);
const hidden = () => failure(404, "路径不存在");

export function localQueueTick(options = {}) {
  let origin;
  try {
    origin = new URL(options.origin);
  } catch {
    return async () => hidden();
  }
  const { token, consume, limit = 3, now = Date.now } = options;
  if (
    options.enabled !== true ||
    origin.origin !== options.origin ||
    origin.protocol !== "http:" ||
    origin.hostname !== "127.0.0.1" ||
    !origin.port ||
    typeof token !== "string" ||
    !tokenPattern.test(token) ||
    typeof consume !== "function" ||
    typeof now !== "function" ||
    !Number.isInteger(limit) ||
    limit < 1 ||
    limit > 12
  )
    return async () => hidden();
  const workerToken = Buffer.from(token, "ascii");

  return async (request) => {
    const path = new URL(request.url);
    if (
      path.origin !== origin.origin ||
      path.pathname !== localQueueTickPath ||
      path.hash
    )
      return hidden();
    // 仅本机 worker 调用，不把 bearer 或内部操作交给浏览器。
    if (request.headers.has("origin") || request.headers.has("sec-fetch-site"))
      return failure(403, "仅接受本机 worker 请求");
    const header = request.headers.get("authorization");
    const supplied = header?.match(/^Bearer ([A-Za-z0-9_-]{43})$/)?.[1];
    if (
      !supplied ||
      !timingSafeEqual(workerToken, Buffer.from(supplied, "ascii"))
    )
      return failure(401, "需要有效的 worker 凭据", {
        "WWW-Authenticate": "Bearer",
      });
    if (request.method !== "POST")
      return failure(405, "请求方法不支持", { Allow: "POST" });
    if (
      path.search ||
      request.body !== null ||
      request.headers.has("transfer-encoding") ||
      ![null, "0"].includes(request.headers.get("content-length"))
    )
      return failure(400, "触发请求不使用客户端参数");

    try {
      const at = now();
      if (!Number.isSafeInteger(at) || at < 1) throw new Error("invalid clock");
      const data = await consume({ at, limit });
      if (
        !data ||
        Object.keys(data).sort().join(",") !== "done,stale" ||
        !Number.isInteger(data.done) ||
        data.done < 0 ||
        !Number.isInteger(data.stale) ||
        data.stale < 0 ||
        data.done + data.stale > limit
      )
        throw new Error("invalid sweep result");
      return response({ data: { done: data.done, stale: data.stale } }, 200);
    } catch {
      return failure(503, "到期任务暂不可用");
    }
  };
}
