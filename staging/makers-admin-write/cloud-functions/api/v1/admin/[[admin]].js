import { createHmac, timingSafeEqual } from "node:crypto";
import {
  createCloudStageAdminEntry,
  stageDraftsRpc,
  stageDraftReadRpc,
  stageDraftEditRpc,
  stageDraftCreateRpc,
  stageDraftListRpc,
  stageCommentListRpc,
  stageCommentReviewRpc,
  stageFriendListRpc,
  stageFriendReviewRpc,
  stageHistoryRpc,
  stageRestoreRpc,
} from "../../../lib/stage-admin/edge-cloud-stage-admin.js";

import {
  makersStageWithdrawRpc,
  makersStageNewDraftTransitionRpc,
} from "../../../lib/stage-admin/makers-publish.js";

const allowedRpc = new Map([
  [
    makersStageNewDraftTransitionRpc,
    ["p_action", "p_actor", "p_expected_revision", "p_id", "p_now"],
  ],
  [makersStageWithdrawRpc, ["p_actor", "p_expected_revision", "p_id", "p_now"]],
  [stageDraftsRpc, []],
  [stageDraftReadRpc, ["p_actor", "p_id"]],
  [
    stageDraftCreateRpc,
    ["p_actor", "p_kind", "p_markdown", "p_now", "p_slug", "p_title"],
  ],
  [stageDraftListRpc, ["p_actor", "p_kind", "p_limit", "p_offset"]],
  [stageFriendListRpc, ["p_actor", "p_limit", "p_offset", "p_state"]],
  [stageFriendReviewRpc, ["p_actor", "p_id", "p_now", "p_state"]],
  [stageCommentListRpc, ["p_actor", "p_limit", "p_offset", "p_state"]],
  [stageCommentReviewRpc, ["p_actor", "p_id", "p_now", "p_pinned", "p_state"]],
  [
    stageDraftEditRpc,
    [
      "p_actor",
      "p_expected_revision",
      "p_expected_slug",
      "p_id",
      "p_markdown",
      "p_now",
      "p_title",
    ],
  ],
  [stageHistoryRpc, ["p_actor", "p_id"]],
  [
    stageRestoreRpc,
    ["p_actor", "p_expected_revision", "p_from", "p_id", "p_now"],
  ],
  ["portal_stage_admin_login_admit_v1", ["p_now"]],
  [
    "portal_stage_admin_session_issue_v1",
    ["p_csrf", "p_digest", "p_expires_at", "p_now"],
  ],
  ["portal_admin_session_find_v1", ["p_digest", "p_now"]],
  ["portal_admin_session_revoke_v1", ["p_digest"]],
  [
    "portal_publish_document_v1",
    ["p_actor", "p_expected_revision", "p_id", "p_now"],
  ],
]);
const previewOrigin =
  /^https:\/\/(?:duanfq-admin-staging|duanfq-runtime-diagnostic)-[a-z0-9]{6,32}\.edgeone\.run$/;

function denied() {
  return new Response(null, {
    status: 404,
    headers: {
      "Cache-Control": "no-store",
      "X-Robots-Tag": "noindex, nofollow, noarchive",
    },
  });
}

function attestedOrigin(request, key, expires) {
  const origin =
    request.headers.get("x-portal-stage-expected-origin") ??
    new URL(request.url).origin;
  const proof = request.headers.get("x-portal-stage-origin-proof");
  // Deployment-specific hosts are allocated only after upload. The operator
  // must attest the exact origin obtained from the authenticated control plane.
  const remaining = Number(expires) - Date.now();
  if (
    remaining <= 0 ||
    remaining > 30 * 60 * 1000 ||
    !previewOrigin.test(origin) ||
    typeof key !== "string" ||
    !/^[a-f0-9]{64}$/.test(key) ||
    typeof proof !== "string" ||
    !/^[a-f0-9]{64}$/.test(proof)
  )
    return null;
  const expected = createHmac("sha256", Buffer.from(key, "hex"))
    .update("portal-stage-admin-v1\n" + origin)
    .digest();
  return timingSafeEqual(expected, Buffer.from(proof, "hex")) ? origin : null;
}

async function boundedJson(response, maxBytes = 4096) {
  const reader = response.body?.getReader();
  if (!reader) throw new Error("missing body");
  const bytes = new Uint8Array(maxBytes);
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (size + value.byteLength > bytes.length) {
        void reader.cancel().catch(() => {});
        throw new Error("response too large");
      }
      bytes.set(value, size);
      size += value.byteLength;
    }
    return JSON.parse(
      new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(0, size)),
    );
  } finally {
    reader.releaseLock();
  }
}

export function createStageAdminGateway(
  env,
  fetcher = fetch,
  nodeVersion = process.versions.node,
) {
  const origin = env?.PORTAL_STAGE_ADMIN_ORIGIN;
  const host = env?.PORTAL_STAGE_DB_HOST;
  const key = env?.DUANFQ_PG_SECRET_KEY;
  const expires = env?.PORTAL_STAGE_ADMIN_EXPIRES_MS;
  if (
    env?.PORTAL_STAGE_ADMIN_ENABLED !== "1" ||
    !nodeVersion.startsWith("20.") ||
    typeof host !== "string" ||
    !/^makers-[a-z0-9-]+\.ap-(?:guangzhou|singapore)\.pg\.edgeone\.site$/.test(
      host,
    ) ||
    typeof key !== "string" ||
    !/^sk_[A-Za-z0-9._=-]{8,512}$/.test(key) ||
    typeof expires !== "string" ||
    !/^\d{13}$/.test(expires)
  )
    return async () => denied();
  let endpoint;
  try {
    endpoint = new URL(env.DUANFQ_PG_URL);
    if (
      endpoint.origin !== `https://${host}` ||
      endpoint.username ||
      endpoint.password ||
      endpoint.search ||
      endpoint.hash ||
      !["/rest/v1", "/rest/v1/"].includes(endpoint.pathname)
    )
      return async () => denied();
  } catch {
    return async () => denied();
  }
  const entry = (trustedOrigin) =>
    createCloudStageAdminEntry({
      enabled: true,
      origin: trustedOrigin,
      loginUntil: Number(expires),
      passwordHash: env.PORTAL_STAGE_ADMIN_PASSWORD_HASH,
      enableSyntheticWithdrawal: env.PORTAL_STAGE_WITHDRAW_ENABLED === "1",
      enableSyntheticRestore: env.PORTAL_STAGE_RESTORE_ENABLED === "1",
      enableSyntheticDraft: env.PORTAL_STAGE_DRAFT_ENABLED === "1",
      enableSyntheticReview: env.PORTAL_STAGE_REVIEW_ENABLED === "1",
      enableSyntheticFriendReview:
        env.PORTAL_STAGE_FRIEND_REVIEW_ENABLED === "1",
      enableSyntheticNewDraftPublication:
        env.PORTAL_STAGE_NEW_DRAFT_PUBLICATION_ENABLED === "1",
      client: {
        async rpc(name, args) {
          const permitted = allowedRpc.get(name);
          if (
            !permitted ||
            Object.keys(args).sort().join(",") !== permitted.join(",")
          )
            throw new Error("unexpected RPC");
          const url = new URL(`/rest/v1/rpc/${name}`, endpoint.origin);
          const response = await fetcher(url.href, {
            method: "POST",
            redirect: "error",
            cache: "no-store",
            headers: {
              "Content-Type": "application/json",
              apikey: key,
              Authorization: `Bearer ${key}`,
            },
            body: JSON.stringify(args),
            signal: AbortSignal.timeout(4000),
          });
          if (response.redirected) throw new Error("unexpected redirect");
          const json = await boundedJson(
            response,
            [
              stageDraftListRpc,
              stageCommentListRpc,
              stageFriendListRpc,
            ].includes(name)
              ? 8192
              : 4096,
          );
          if (!response.ok) {
            return {
              data: null,
              error: {
                code: ["P7101", "P7102", "P7103"].includes(json?.code)
                  ? json.code
                  : "unavailable",
              },
            };
          }
          if (Array.isArray(json) || typeof json === "boolean") {
            return { data: Array.isArray(json) ? json : [json], error: null };
          }
          throw new Error("unexpected response");
        },
      },
    });
  if (typeof origin === "string") return entry(origin);
  return async (request) => {
    const trustedOrigin = attestedOrigin(
      request,
      env?.PORTAL_STAGE_ADMIN_ORIGIN_PROOF_KEY,
      expires,
    );
    if (!trustedOrigin) return denied();
    const internal = new URL(request.url);
    if (internal.origin === trustedOrigin) return entry(trustedOrigin)(request);
    // Makers can reconstruct the Request with an internal HTTP origin.
    // Only an operator proof over a pinned external Preview origin may
    // restore that origin; client Origin and security headers remain intact.
    const canonical = new URL(trustedOrigin);
    canonical.pathname = internal.pathname;
    canonical.search = internal.search;
    canonical.hash = internal.hash;
    // The request-shaped object supplied by the runtime can differ from
    // Node's RequestInit. Do not clone or reconstruct its body stream.
    const preserved = new Proxy(request, {
      get(target, property) {
        if (property === "url") return canonical.href;
        const value = Reflect.get(target, property, target);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    return entry(trustedOrigin)(preserved);
  };
}

export function onRequest({ request, env }) {
  return createStageAdminGateway(env)(request);
}
