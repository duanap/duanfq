import { timingSafeEqual } from 'node:crypto';

const PATH = "/api/v1/staging/ready";
const MARKER = "portal-stage-synthetic-v1";
const HEADERS = {
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
  "X-Robots-Tag": "noindex, nofollow, noarchive",
  "Referrer-Policy": "no-referrer",
};

function reply(status, body) {
  return Response.json(body, { status, headers: HEADERS });
}

function binding(env) {
  const endpoint = env?.DUANFQ_PG_URL;
  const secret = env?.DUANFQ_PG_SECRET_KEY;
  const expectedHost = env?.PORTAL_STAGE_DB_HOST;
  if (
    typeof expectedHost !== "string" ||
    !/^makers-[a-z0-9-]+\.ap-(?:guangzhou|singapore)\.pg\.edgeone\.site$/.test(expectedHost) ||
    typeof endpoint !== "string" ||
    typeof secret !== "string" ||
    !/^sk_[A-Za-z0-9._=-]{8,512}$/.test(secret)
  ) return null;
  try {
    const url = new URL(endpoint);
    if (
      url.origin !== `https://${expectedHost}` || url.username || url.password ||
      !["/rest/v1/", "/rest/v1"].includes(url.pathname) || url.search || url.hash
    ) return null;
    url.pathname = "/rest/v1/rpc/portal_stage_probe_v1";
    return { url: url.href, secret };
  } catch {
    return null;
  }
}

function operator(request, env) {
  const supplied = request.headers.get("x-portal-probe-token");
  const expected = env?.PORTAL_STAGE_PROBE_TOKEN;
  const deadline = env?.PORTAL_STAGE_PROBE_EXPIRES_MS;
  const expiry = typeof deadline === "string" && /^\d{13}$/.test(deadline) ? Number(deadline) : 0;
  const remaining = expiry - Date.now();
  return remaining > 0 && remaining <= 8 * 60 * 1000 &&
    typeof expected === "string" && /^[a-f0-9]{64}$/.test(expected) &&
    typeof supplied === "string" && /^[a-f0-9]{64}$/.test(supplied) &&
    timingSafeEqual(Buffer.from(supplied, "hex"), Buffer.from(expected, "hex"));
}
export function createStageProbe(fetcher = fetch, version = process.versions.node) {
  return async ({ request, env }) => {
    const url = new URL(request.url);
    if (url.pathname !== PATH || url.search || request.method !== "GET" || env?.PORTAL_STAGE_PROBE_ENABLED !== "1" || !operator(request, env)) {
      return reply(404, { error: "not_found" });
    }
    const unavailable = () => reply(503, { error: "stage_not_ready" });
    const target = binding(env);
    if (!target || !/^20\./.test(version)) return unavailable();
    try {
      const response = await fetcher(target.url, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          apikey: target.secret,
          Authorization: `Bearer ${target.secret}`,
        },
        body: "{}",
        cache: "no-store",
        redirect: "error",
        signal: AbortSignal.timeout(4000),
      });
      if (!response.ok || response.redirected || !response.body) return unavailable();
      const reader = response.body.getReader();
      const bytes = new Uint8Array(192);
      let length = 0;
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          if (length + value.byteLength > bytes.byteLength) {
            void reader.cancel().catch(() => {});
            return unavailable();
          }
          bytes.set(value, length);
          length += value.byteLength;
        }
      } finally {
        reader.releaseLock();
      }
      const value = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(0, length)));
      const row = Array.isArray(value) && value.length === 1 ? value[0] : null;
      if (!row || Object.keys(row).length !== 1 || row.marker !== MARKER) return unavailable();
      return reply(200, { ok: true, capability: "isolated-postgres-ping", nodeMajor: 20 });
    } catch {
      return unavailable();
    }
  };
}

export const onRequestGet = createStageProbe();
