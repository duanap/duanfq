import { createHmac, timingSafeEqual } from "node:crypto";

const route = "/api/v1/staging/runtime-shape";
const platformHost =
  /^https:\/\/(?:duanfq-admin-staging|duanfq-runtime-diagnostic)-[a-z0-9]{6,32}\.edgeone\.run$/;
const pgHost =
  /^makers-[a-z0-9-]+\.ap-(?:guangzhou|singapore)\.pg\.edgeone\.site$/;
const hex = /^[a-f0-9]{64}$/;
const millis = /^\d{13}$/;
const headers = {
  "Cache-Control": "private, no-store",
  "X-Robots-Tag": "noindex, nofollow, noarchive",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
};

function equalHex(a, b) {
  return (
    typeof a === "string" &&
    typeof b === "string" &&
    hex.test(a) &&
    hex.test(b) &&
    timingSafeEqual(Buffer.from(a, "hex"), Buffer.from(b, "hex"))
  );
}

function inWindow(value, now, max) {
  if (typeof value !== "string" || !millis.test(value)) return false;
  const remaining = Number(value) - now;
  return remaining > 0 && remaining <= max;
}

function boundEndpoint(env) {
  try {
    const u = new URL(env.DUANFQ_PG_URL);
    return (
      pgHost.test(env.PORTAL_STAGE_DB_HOST ?? "") &&
      u.origin === "https://" + env.PORTAL_STAGE_DB_HOST &&
      ["/rest/v1", "/rest/v1/"].includes(u.pathname) &&
      !u.username &&
      !u.password &&
      !u.search &&
      !u.hash
    );
  } catch {
    return false;
  }
}

export function createReadOnlyDiagnostic({
  now = Date.now,
  version = process.versions.node,
} = {}) {
  return async ({ request, env }) => {
    const url = new URL(request.url);
    const time = now();
    if (
      request.method !== "GET" ||
      url.pathname !== route ||
      url.search ||
      env?.PORTAL_STAGE_DIAGNOSTIC_ENABLED !== "1" ||
      !inWindow(env.PORTAL_STAGE_DIAGNOSTIC_EXPIRES_MS, time, 8 * 60_000) ||
      !equalHex(
        request.headers.get("x-portal-stage-diagnostic-token"),
        env.PORTAL_STAGE_DIAGNOSTIC_TOKEN,
      )
    )
      return new Response(null, { status: 404, headers });

    // Only the authenticated test process supplies the control-plane URL.
    // It is evidence for a comparison, never trusted to authorize a session.
    const expected = request.headers.get("x-portal-stage-expected-origin");
    const proof = request.headers.get("x-portal-stage-origin-proof");
    const key = env.PORTAL_STAGE_ADMIN_ORIGIN_PROOF_KEY;
    const keyUsable = typeof key === "string" && hex.test(key);
    function proofMatches(origin) {
      return (
        keyUsable &&
        equalHex(
          proof,
          createHmac("sha256", Buffer.from(key, "hex"))
            .update("portal-stage-admin-v1\n" + origin)
            .digest("hex"),
        )
      );
    }
    return Response.json(
      {
        node20: version.startsWith("20."),
        adminFlagPresentAndValid: env.PORTAL_STAGE_ADMIN_ENABLED === "1",
        adminWindowValid: inWindow(
          env.PORTAL_STAGE_ADMIN_EXPIRES_MS,
          time,
          30 * 60_000,
        ),
        passwordHashShapeValid: /^scrypt-v1:[a-f0-9]{32}:[a-f0-9]{128}$/.test(
          env.PORTAL_STAGE_ADMIN_PASSWORD_HASH ?? "",
        ),
        pgBindingShapeValid:
          boundEndpoint(env) &&
          /^sk_[A-Za-z0-9._=-]{8,512}$/.test(env.DUANFQ_PG_SECRET_KEY ?? ""),
        proofKeyShapeValid: keyUsable,
        proofHeaderShapeValid: typeof proof === "string" && hex.test(proof),
        runtimeRequestIsHttps: url.protocol === "https:",
        runtimeRequestMatchesExpected:
          typeof expected === "string" &&
          platformHost.test(expected) &&
          url.origin === expected,
        clientOriginMatchesExpected:
          typeof expected === "string" &&
          platformHost.test(expected) &&
          request.headers.get("origin") === expected,
        proofMatchesExpectedOrigin:
          typeof expected === "string" &&
          platformHost.test(expected) &&
          proofMatches(expected) === true,
        proofMatchesRuntimeOrigin: proofMatches(url.origin) === true,
      },
      { headers },
    );
  };
}

export const onRequestGet = createReadOnlyDiagnostic();
