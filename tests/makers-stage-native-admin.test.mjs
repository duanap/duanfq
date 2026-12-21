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
  assert.equal(artifact.files.length, 9);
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
