import assert from "node:assert/strict";
import { test } from "node:test";
import { createStageProbe } from "../staging/makers-admin-probe/cloud-functions/api/v1/staging/ready.js";

const HOST = "makers-abcdefgh.ap-guangzhou.pg.edgeone.site";
const TOKEN = "1".repeat(64);
const SECRET = "sk_synthetic_local_only_not_a_key";
const ENV = {
  PORTAL_STAGE_PROBE_ENABLED: "1",
  PORTAL_STAGE_PROBE_TOKEN: TOKEN,
  PORTAL_STAGE_PROBE_EXPIRES_MS: String(Date.now() + 7 * 60 * 1000),
  PORTAL_STAGE_DB_HOST: HOST,
  DUANFQ_PG_URL: "https://" + HOST + "/rest/v1",
  DUANFQ_PG_SECRET_KEY: SECRET,
};
const URL = "https://isolated.invalid/api/v1/staging/ready";
const good = [{ marker: "portal-stage-synthetic-v1" }];

test("disabled, foreign path, query and write methods do not reach the database", async () => {
  let calls = 0;
  const entry = createStageProbe(async () => { calls++; throw Error("unreachable"); }, "20.20.2");
  for (const [url, method, env] of [
    [URL, "GET", {}], [URL + "?a=1", "GET", ENV], [URL + "/x", "GET", ENV],
    [URL, "POST", ENV], ["https://isolated.invalid/api/v1/admin", "GET", ENV],
  ]) {
    const res = await entry({ request: new Request(url, { method, headers: { "x-portal-probe-token": TOKEN } }), env });
    assert.equal(res.status, 404);
    assert.equal(res.headers.get("Cache-Control"), "no-store");
    assert.match(res.headers.get("X-Robots-Tag"), /noindex/);
  }
  assert.equal(calls, 0);
});

test("requires Node 20 and the exact authorized provider host and HTTPS path", async () => {
  const entry = createStageProbe(() => assert.fail("binding must be rejected before HTTP"), "20.20.2");
  for (const value of [
    "https://production.invalid/rest/v1", "http://" + HOST + "/rest/v1",
    "https://other." + HOST + "/rest/v1", "https://user@" + HOST + "/rest/v1",
    "https://" + HOST + "/api", "https://" + HOST + "/rest/v1?q=1",
    "https://" + HOST + ":1234/rest/v1", "https://" + HOST + "/rest/v1#hash",
  ]) {
    const res = await entry({ request: new Request(URL, { headers: { "x-portal-probe-token": TOKEN } }), env: { ...ENV, DUANFQ_PG_URL: value } });
    assert.equal(res.status, 503);
  }
  const res = await createStageProbe(() => assert.fail("wrong runtime"), "22.23.4")({ request: new Request(URL, { headers: { "x-portal-probe-token": TOKEN } }), env: ENV });
  assert.equal(res.status, 503);
});

test("successful synthetic RPC responds without secret or provider metadata", async () => {
  let calls = 0;
  const entry = createStageProbe(async (url, args) => {
    calls++;
    assert.equal(url, "https://" + HOST + "/rest/v1/rpc/portal_stage_probe_v1");
    assert.equal(args.method, "POST");
    assert.equal(args.headers.apikey, SECRET);
    assert.equal(args.headers.Authorization, "Bearer " + SECRET);
    assert.equal(args.redirect, "error");
    assert.equal(args.body, "{}");
    return Response.json(good);
  }, "20.20.2");
  const res = await entry({ request: new Request(URL, { headers: { "x-portal-probe-token": TOKEN } }), env: ENV });
  const text = await res.text();
  assert.equal(calls, 1);
  assert.equal(res.status, 200);
  assert.deepEqual(JSON.parse(text), { ok: true, capability: "isolated-postgres-ping", nodeMajor: 20 });
  assert.equal(text.includes(SECRET) || text.includes(HOST) || text.includes("synthetic-v1"), false);
});

test("denied, unavailable, malformed, large and unrelated responses safely fail without retry", async () => {
  for (const response of [
    () => new Response(SECRET, { status: 403 }),
    () => new Response(SECRET, { status: 429 }),
    () => new Response("{"),
    () => new Response("X".repeat(500)),
    () => Response.json([{ marker: "production-fixture" }]),
    () => Response.json([...good, ...good]),
    () => { throw new Error(SECRET); },
  ]) {
    let calls = 0;
    const entry = createStageProbe(() => { calls++; return response(); }, "20.20.2");
    const res = await entry({ request: new Request(URL, { headers: { "x-portal-probe-token": TOKEN } }), env: ENV });
    assert.equal(res.status, 503);
    assert.deepEqual(await res.json(), { error: "stage_not_ready" });
    assert.equal(calls, 1);
  }
});

test("anonymous or wrong-token callers cannot trigger an upstream request", async () => {
  const entry = createStageProbe(() => assert.fail("anonymous upstream call"), "20.20.2");
  for (const headers of [{}, { "x-portal-probe-token": "0".repeat(64) }, { "x-portal-probe-token": "x".repeat(120) }]) {
    const response = await entry({ request: new Request(URL, { headers }), env: ENV });
    assert.equal(response.status, 404);
    assert.deepEqual(await response.json(), { error: "not_found" });
  }
});

test("probe token expires and cannot be configured as long lived", async () => {
  const request = new Request(URL, { headers: { "x-portal-probe-token": TOKEN } });
  const entry = createStageProbe(() => assert.fail("expired upstream call"), "20.20.2");
  for (const deadline of [undefined, "invalid", String(Date.now() - 1), String(Date.now() + 9 * 60 * 1000)]) {
    const result = await entry({ request, env: { ...ENV, PORTAL_STAGE_PROBE_EXPIRES_MS: deadline } });
    assert.equal(result.status, 404);
  }
});
