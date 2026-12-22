import { strict as assert } from "node:assert";
import { createHmac, randomBytes } from "node:crypto";
import { test } from "node:test";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { buildMakersStageAdmin } from "../scripts/build-makers-stage-admin.mjs";

const origin = "https://duanfq-admin-staging-rehearsal.edgeone.run";
const db = "https://makers-synthetic.ap-guangzhou.pg.edgeone.site";
const route = "/api/v1/admin/login";

function submit(password) {
  return new Request(origin + route, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: origin },
    body: JSON.stringify({ username: "portal-stage-synthetic", password }),
  });
}

test("Makers native Node 20: compiled route signs in using bound HTTPS transport; no configuration is 404", async () => {
  assert.match(process.versions.node, /^20\./);
  const artifact = await buildMakersStageAdmin();
  assert.equal(artifact.files.length, 10);
  const load = (rel) => import(pathToFileURL(join(artifact.out, rel)).href);
  const [{ createStageAdminGateway }, { hashPassword, tokenDigest }] =
    await Promise.all([
      load("cloud-functions/api/v1/admin/[[admin]].js"),
      load("cloud-functions/lib/stage-admin/auth.js"),
    ]);
  const password = randomBytes(24).toString("base64url");
  const key = "sk_" + randomBytes(24).toString("base64url");
  const env = {
    PORTAL_STAGE_ADMIN_ENABLED: "1",
    PORTAL_STAGE_ADMIN_ORIGIN: origin,
    PORTAL_STAGE_ADMIN_EXPIRES_MS: String(Date.now() + 600000),
    PORTAL_STAGE_ADMIN_PASSWORD_HASH: await hashPassword(password),
    PORTAL_STAGE_DB_HOST: new URL(db).host,
    DUANFQ_PG_URL: db + "/rest/v1/",
    DUANFQ_PG_SECRET_KEY: key,
  };
  let transportCalls = 0;
  let rawSessionDigest;
  const fetcher = async (url, init) => {
    transportCalls++;
    const exact = url.replace(db + "/rest/v1/rpc/", "");
    assert.equal(url, db + "/rest/v1/rpc/" + exact);
    assert.equal(init.headers.apikey, key);
    assert.equal(init.redirect, "error");
    assert.ok(!init.body.includes(password));
    switch (exact) {
      case "portal_stage_admin_login_admit_v1":
        return Response.json(true);
      case "portal_stage_admin_session_issue_v1":
        rawSessionDigest = JSON.parse(init.body).p_digest;
        return Response.json(true);
      default:
        throw new Error("unexpected");
    }
  };
  assert.equal(
    (await createStageAdminGateway({}, fetcher)(submit(password))).status,
    404,
  );
  assert.equal(
    (
      await createStageAdminGateway(
        { ...env, DUANFQ_PG_URL: "https://wrong.example/rest/v1/" },
        fetcher,
      )(submit(password))
    ).status,
    404,
  );
  assert.equal(transportCalls, 0);
  const response = await createStageAdminGateway(
    env,
    fetcher,
  )(submit(password));
  assert.equal(response.status, 200);
  assert.equal(transportCalls, 2);
  const cookie = response.headers.get("set-cookie").split(";")[0].split("=")[1];
  assert.equal(tokenDigest(cookie), rawSessionDigest);
  assert.ok(!JSON.stringify(await response.json()).includes(cookie));
  const proofKey = randomBytes(32);
  const gateway = createStageAdminGateway(
    {
      ...env,
      PORTAL_STAGE_ADMIN_ORIGIN: undefined,
      PORTAL_STAGE_ADMIN_ORIGIN_PROOF_KEY: proofKey.toString("hex"),
    },
    fetcher,
  );
  const proof = createHmac("sha256", proofKey)
    .update("portal-stage-admin-v1\n" + origin)
    .digest("hex");
  assert.equal((await gateway(submit(password))).status, 404);
  const wrong = new Request(
    "https://duanfq-admin-staging-another.edgeone.run" + route,
    { headers: { "x-portal-stage-origin-proof": proof } },
  );
  assert.equal((await gateway(wrong)).status, 404);
  const proved = submit(password);
  proved.headers.set("x-portal-stage-origin-proof", proof);
  assert.equal((await gateway(proved)).status, 200);
});

test("Makers native Node 20: distinguish gateway closure from client Origin rejection", async () => {
  assert.match(process.versions.node, /^20\./);
  const artifact = await buildMakersStageAdmin();
  const { createStageAdminGateway } = await import(
    pathToFileURL(
      join(artifact.out, "cloud-functions/api/v1/admin/[[admin]].js"),
    ).href
  );
  const { hashPassword } = await import(
    pathToFileURL(join(artifact.out, "cloud-functions/lib/stage-admin/auth.js"))
      .href
  );
  const operatorKey = randomBytes(32);
  const proof = createHmac("sha256", operatorKey)
    .update("portal-stage-admin-v1\n" + origin)
    .digest("hex");
  const env = {
    PORTAL_STAGE_ADMIN_ENABLED: "1",
    PORTAL_STAGE_ADMIN_EXPIRES_MS: String(Date.now() + 600_000),
    PORTAL_STAGE_ADMIN_PASSWORD_HASH: await hashPassword(
      randomBytes(24).toString("base64url"),
    ),
    PORTAL_STAGE_ADMIN_ORIGIN_PROOF_KEY: operatorKey.toString("hex"),
    PORTAL_STAGE_DB_HOST: new URL(db).host,
    DUANFQ_PG_URL: db + "/rest/v1/",
    DUANFQ_PG_SECRET_KEY: "sk_" + randomBytes(24).toString("base64url"),
  };
  let fetches = 0;
  const fetcher = async () => {
    fetches++;
    throw new Error("A safe probe never reaches the database");
  };
  const session = "/api/v1/admin/session";
  const createRequest = (url = origin, headerOverrides = {}) =>
    new Request(url + session, {
      headers: {
        origin,
        "sec-fetch-site": "same-origin",
        "x-portal-stage-origin-proof": proof,
        ...headerOverrides,
      },
    });
  async function wrapperClosed(
    config,
    request,
    version = process.versions.node,
  ) {
    const response = await createStageAdminGateway(
      config,
      fetcher,
      version,
    )(request);
    assert.equal(response.status, 404);
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.equal(
      response.headers.get("x-robots-tag"),
      "noindex, nofollow, noarchive",
    );
    assert.equal(await response.text(), "");
  }
  for (const key of [
    "PORTAL_STAGE_ADMIN_ENABLED",
    "PORTAL_STAGE_ADMIN_EXPIRES_MS",
    "PORTAL_STAGE_ADMIN_ORIGIN_PROOF_KEY",
    "PORTAL_STAGE_DB_HOST",
    "DUANFQ_PG_URL",
    "DUANFQ_PG_SECRET_KEY",
  ])
    await wrapperClosed({ ...env, [key]: undefined }, createRequest());
  await wrapperClosed(
    { ...env, PORTAL_STAGE_ADMIN_EXPIRES_MS: String(Date.now() - 1000) },
    createRequest(),
  );
  await wrapperClosed(
    env,
    createRequest(undefined, { "x-portal-stage-origin-proof": "" }),
  );
  await wrapperClosed(
    env,
    createRequest(undefined, { "x-portal-stage-origin-proof": "0".repeat(64) }),
  );
  await wrapperClosed(env, createRequest(), "22.23.4");

  // Reported request URL can differ from the TLS public URL if a platform
  // reconstructs it at ingress. Neither Host nor X-Forwarded-* is proof.
  await wrapperClosed(
    env,
    createRequest("http://127.0.0.1:8787", {
      host: new URL(origin).host,
      "x-forwarded-host": new URL(origin).host,
      "x-forwarded-proto": "https",
    }),
  );

  const handler = createStageAdminGateway(env, fetcher);
  const genuine = await handler(createRequest());
  assert.equal(genuine.status, 401); // Session cookie is deliberately absent.
  assert.equal(genuine.headers.get("x-robots-tag"), null);
  assert.equal((await genuine.json()).error.code, 401);
  const wrongOrigin = await handler(
    createRequest(undefined, { origin: "https://another.example.test" }),
  );
  assert.equal(wrongOrigin.status, 403);
  assert.equal(wrongOrigin.headers.get("x-robots-tag"), null);
  assert.equal((await wrongOrigin.json()).error.code, 403);
  const wrongSite = await handler(
    createRequest(undefined, { "sec-fetch-site": "cross-site" }),
  );
  assert.equal(wrongSite.status, 403);
  assert.equal((await wrongSite.json()).error.code, 403);
  const wrongHash = await createStageAdminGateway(
    { ...env, PORTAL_STAGE_ADMIN_PASSWORD_HASH: "" },
    fetcher,
  )(createRequest());
  assert.equal(wrongHash.status, 404);
  assert.equal(wrongHash.headers.get("x-robots-tag"), null);
  assert.equal((await wrongHash.json()).error.code, 404);
  assert.equal(fetches, 0);
});

test("Makers rewritten stage URL restores only the attested official origin", async () => {
  const artifact = await buildMakersStageAdmin();
  const load = (p) => import(pathToFileURL(join(artifact.out, p)).href);
  const { createStageAdminGateway } = await load(
    "cloud-functions/api/v1/admin/[[admin]].js",
  );
  const { hashPassword } = await load(
    "cloud-functions/lib/stage-admin/auth.js",
  );
  const password = randomBytes(24).toString("base64url");
  const key = randomBytes(32);
  const env = {
    PORTAL_STAGE_ADMIN_ENABLED: "1",
    PORTAL_STAGE_ADMIN_EXPIRES_MS: String(Date.now() + 600_000),
    PORTAL_STAGE_ADMIN_PASSWORD_HASH: await hashPassword(password),
    PORTAL_STAGE_ADMIN_ORIGIN_PROOF_KEY: key.toString("hex"),
    PORTAL_STAGE_DB_HOST: new URL(db).host,
    DUANFQ_PG_URL: db + "/rest/v1/",
    DUANFQ_PG_SECRET_KEY: "sk_" + randomBytes(24).toString("base64url"),
  };
  const signed = (value) =>
    createHmac("sha256", key)
      .update("portal-stage-admin-v1\n" + value)
      .digest("hex");
  const valid = {
    origin,
    "sec-fetch-site": "same-origin",
    "content-type": "application/json",
    "x-portal-stage-expected-origin": origin,
    "x-portal-stage-origin-proof": signed(origin),
  };
  const internal = (headers) =>
    new Request("http://127.0.0.1:8787" + route, {
      method: "POST",
      headers,
      body: JSON.stringify({ username: "portal-stage-synthetic", password }),
    });
  let calls = 0;
  const fetcher = async (url, opts) => {
    calls++;
    assert.match(url, /portal_stage_admin_(?:login_admit|session_issue)_v1$/);
    assert.ok(!opts.body.includes(password));
    return Response.json(true);
  };
  const handle = createStageAdminGateway(env, fetcher);
  const notSigned = { ...valid };
  delete notSigned["x-portal-stage-origin-proof"];
  assert.equal((await handle(internal(notSigned))).status, 404);
  const spoof = "https://duanfq-admin-staging-spoof42.edgeone.run";
  assert.equal(
    (
      await handle(
        internal({
          ...valid,
          "x-portal-stage-expected-origin": spoof,
          "x-forwarded-host": new URL(spoof).host,
        }),
      )
    ).status,
    404,
  );
  const foreign = "https://duanap.cn";
  assert.equal(
    (
      await handle(
        internal({
          ...valid,
          origin: foreign,
          "x-portal-stage-expected-origin": foreign,
          "x-portal-stage-origin-proof": signed(foreign),
        }),
      )
    ).status,
    404,
  );
  const expire = {
    ...env,
    PORTAL_STAGE_ADMIN_EXPIRES_MS: String(Date.now() - 1000),
  };
  assert.equal(
    (await createStageAdminGateway(expire, fetcher)(internal(valid))).status,
    404,
  );
  assert.equal(
    (await handle(internal({ ...valid, origin: "https://other.example.test" })))
      .status,
    403,
  );
  assert.equal(calls, 0);
  const loggedIn = await handle(internal(valid));
  assert.equal(loggedIn.status, 200);
  assert.match(
    loggedIn.headers.get("set-cookie"),
    /^__Host-portal_session=.*; Secure; HttpOnly; SameSite=Strict;/,
  );
  assert.equal(calls, 2);

  // Runtime Request-like objects need not expose Node's RequestInit.duplex.
  const actual = internal(valid);
  const runtimeShape = {
    get url() {
      return actual.url;
    },
    get method() {
      return actual.method;
    },
    get headers() {
      return actual.headers;
    },
    get body() {
      return actual.body;
    },
  };
  assert.equal((await handle(runtimeShape)).status, 200);
  assert.equal(calls, 4);
  const tooLarge = new Request(actual.url, {
    method: "POST",
    headers: valid,
    body: "x".repeat(1025),
  });
  assert.equal((await handle(tooLarge)).status, 400);
  assert.equal(calls, 4);
});
