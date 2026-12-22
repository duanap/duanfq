import assert from "node:assert/strict";
import { createHmac, randomBytes } from "node:crypto";
import { test } from "node:test";
import { createReadOnlyDiagnostic } from "../staging/makers-admin-diagnostic/cloud-functions/api/v1/staging/runtime-shape.js";

const endpoint = "/api/v1/staging/runtime-shape";
const host = "https://duanfq-runtime-diagnostic-example1.edgeone.run";
const pg = "makers-example1.ap-guangzhou.pg.edgeone.site";
const clock = 1797840000000;
const key = randomBytes(32).toString("hex");
const token = randomBytes(32).toString("hex");
const proof = createHmac("sha256", Buffer.from(key, "hex"))
  .update("portal-stage-admin-v1\n" + host)
  .digest("hex");
const env = {
  PORTAL_STAGE_DIAGNOSTIC_ENABLED: "1",
  PORTAL_STAGE_DIAGNOSTIC_EXPIRES_MS: String(clock + 300000),
  PORTAL_STAGE_DIAGNOSTIC_TOKEN: token,
  PORTAL_STAGE_ADMIN_ENABLED: "1",
  PORTAL_STAGE_ADMIN_EXPIRES_MS: String(clock + 900000),
  PORTAL_STAGE_ADMIN_ORIGIN_PROOF_KEY: key,
  PORTAL_STAGE_ADMIN_PASSWORD_HASH:
    "scrypt-v1:" +
    randomBytes(16).toString("hex") +
    ":" +
    randomBytes(64).toString("hex"),
  PORTAL_STAGE_DB_HOST: pg,
  DUANFQ_PG_URL: "https://" + pg + "/rest/v1",
  DUANFQ_PG_SECRET_KEY: "sk_" + randomBytes(32).toString("base64url"),
};
const handle = createReadOnlyDiagnostic({ now: () => clock });
function request(
  origin = host,
  overrides = {},
  method = "GET",
  suffix = endpoint,
) {
  return new Request(origin + suffix, {
    method,
    headers: {
      origin: host,
      "x-portal-stage-expected-origin": host,
      "x-portal-stage-origin-proof": proof,
      "x-portal-stage-diagnostic-token": token,
      ...overrides,
    },
  });
}
async function valid(input, config = env) {
  const response = await handle({ request: input, env: config });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "private, no-store");
  const raw = await response.text();
  for (const value of [host, pg, token, key, proof, env.DUANFQ_PG_SECRET_KEY])
    assert.ok(!raw.includes(value));
  const result = JSON.parse(raw);
  assert.ok(Object.values(result).every((value) => typeof value === "boolean"));
  return result;
}

test("isolated diagnostic is unreachable with missing, wrong, expired or excessively long authorization", async () => {
  assert.match(process.versions.node, /^20\./);
  for (const [req, config] of [
    [request(), {}],
    [request(host, { "x-portal-stage-diagnostic-token": "0".repeat(64) }), env],
    [
      request(),
      { ...env, PORTAL_STAGE_DIAGNOSTIC_EXPIRES_MS: String(clock - 1) },
    ],
    [
      request(),
      { ...env, PORTAL_STAGE_DIAGNOSTIC_EXPIRES_MS: String(clock + 480001) },
    ],
    [request(host, {}, "POST"), env],
    [request(host, {}, "GET", endpoint + "?x=1"), env],
  ]) {
    const result = await handle({ request: req, env: config });
    assert.equal(result.status, 404);
    assert.equal(await result.text(), "");
  }
});

test("authorized read-only diagnostic separates signed origin, rewritten URL, missing config and stripped headers", async () => {
  assert.ok(Object.values(await valid(request())).every(Boolean));
  const rewrite = await valid(request("http://127.0.0.1:8123"));
  assert.equal(rewrite.runtimeRequestIsHttps, false);
  assert.equal(rewrite.runtimeRequestMatchesExpected, false);
  assert.equal(rewrite.proofMatchesRuntimeOrigin, false);
  assert.equal(rewrite.proofMatchesExpectedOrigin, true);
  assert.equal(rewrite.clientOriginMatchesExpected, true);
  const noBinding = await valid(request(), {
    ...env,
    DUANFQ_PG_SECRET_KEY: undefined,
  });
  assert.equal(noBinding.pgBindingShapeValid, false);
  assert.equal(noBinding.proofMatchesRuntimeOrigin, true);
  const noProof = await valid(
    request(host, { "x-portal-stage-origin-proof": "" }),
  );
  assert.equal(noProof.proofHeaderShapeValid, false);
  assert.equal(noProof.proofMatchesExpectedOrigin, false);
  assert.equal(noProof.runtimeRequestMatchesExpected, true);
  const badOrigin = await valid(
    request(host, { origin: "https://elsewhere.example.test" }),
  );
  assert.equal(badOrigin.proofMatchesRuntimeOrigin, true);
  assert.equal(badOrigin.clientOriginMatchesExpected, false);
});
