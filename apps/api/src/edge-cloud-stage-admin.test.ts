import assert from "node:assert/strict";
import { test } from "node:test";
import { hashPassword, sessionToken, tokenDigest } from "./auth.ts";
import {
  createCloudStageAdminEntry,
  stageLoginName,
} from "./edge-cloud-stage-admin.ts";

const origin = "https://duanfq-admin-staging-test123.edgeone.run";
const authRoute = "/api/v1/admin/login";
const publishRoute = "/api/v1/admin/content/7600011/publish";
const sessionRoute = "/api/v1/admin/session";
const logoutRoute = "/api/v1/admin/logout";

function req(
  path: string,
  method: string,
  body?: object,
  overrides?: HeadersInit,
) {
  const headers = new Headers({
    origin,
    "sec-fetch-site": "same-origin",
    "content-type": "application/json",
  });
  new Headers(overrides).forEach((v, k) => headers.set(k, v));
  return new Request(origin + path, {
    method,
    headers,
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
}

async function fakeStore() {
  let at = Date.UTC(2030, 0, 1);
  const loginUntil = at + 60 * 60 * 1000;
  const password = sessionToken();
  const passwordHash = await hashPassword(password);
  const log: {
    name: string;
    args: Readonly<Record<string, string | number>>;
  }[] = [];
  const sessions = new Map<
    string,
    { administrator_id: string; csrf: string; expires_at: string }
  >();
  let admit: boolean | "bad-reply" = true;
  let issue: boolean = true;
  let actor = "7600001";
  let publishCalls = 0;
  const client = {
    async rpc(name: string, args: Readonly<Record<string, string | number>>) {
      log.push({ name, args });
      let data: unknown[] = [];
      switch (name) {
        case "portal_stage_admin_login_admit_v1":
          data = [admit];
          break;
        case "portal_stage_admin_session_issue_v1":
          if (issue)
            sessions.set(String(args.p_digest), {
              administrator_id: actor,
              csrf: String(args.p_csrf),
              expires_at: String(args.p_expires_at),
            });
          data = [issue];
          break;
        case "portal_admin_session_find_v1": {
          const entry = sessions.get(String(args.p_digest));
          if (entry && Number(entry.expires_at) > Number(args.p_now))
            data = [entry];
          break;
        }
        case "portal_admin_session_revoke_v1":
          sessions.delete(String(args.p_digest));
          data = [true];
          break;
        case "portal_publish_document_v1":
          data = [++publishCalls === 1];
          break;
        default:
          throw new Error("unexpected RPC");
      }
      return { data, error: null };
    },
  };
  const options = {
    enabled: true,
    origin,
    passwordHash,
    loginUntil,
    now: () => at,
    client,
  } as const;
  const handle = createCloudStageAdminEntry(options);
  const login = (username = stageLoginName, submittedPassword = password) =>
    handle(req(authRoute, "POST", { username, password: submittedPassword }));
  return {
    handle,
    log,
    options,
    login,
    advance: (ms: number) => (at += ms),
    limit: (setting: typeof admit) => (admit = setting),
    denyIssue: () => (issue = false),
    unexpectedActor: () => (actor = "7600002"),
  };
}

async function browserSession(response: Response) {
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "private, no-store");
  const [{ data }, cookie] = await Promise.all([
    response.json(),
    response.headers.get("set-cookie"),
  ]);
  assert.match(
    cookie ?? "",
    /^__Host-portal_session=[A-Za-z0-9_-]{43}; Path=\/; Secure; HttpOnly; SameSite=Strict; Max-Age=900$/,
  );
  assert.deepEqual(Object.keys(data), ["csrf"]);
  const pair = cookie!.split(";")[0]!;
  return { cookie: pair, csrf: data.csrf, raw: pair.split("=")[1]! };
}

test("isolated admin: sign in, resume session, authorized fixture publish, revoke", async () => {
  const fixture = await fakeStore();
  const { handle, log } = fixture;
  assert.equal(
    (await handle(req(publishRoute, "POST", { revision: 1 }))).status,
    401,
  );
  const { cookie, csrf, raw } = await browserSession(await fixture.login());
  assert.equal(log[1]?.args.p_digest, tokenDigest(raw));
  assert.ok(!JSON.stringify(log).includes(raw));
  assert.deepEqual(
    await (
      await handle(req(sessionRoute, "GET", undefined, { cookie }))
    ).json(),
    { data: { csrf } },
  );
  assert.equal(
    (await handle(req(publishRoute, "POST", { revision: 1 }, { cookie })))
      .status,
    403,
  );
  assert.equal(
    (
      await handle(
        req(
          publishRoute,
          "POST",
          { revision: 1 },
          { cookie, "x-csrf-token": csrf, origin: "https://duanap.cn" },
        ),
      )
    ).status,
    403,
  );
  assert.equal(
    (
      await handle(
        req(
          publishRoute.replace("7600011", "7600030"),
          "POST",
          { revision: 1 },
          { cookie, "x-csrf-token": csrf },
        ),
      )
    ).status,
    404,
  );
  assert.ok(!log.some((entry) => entry.name === "portal_publish_document_v1"));
  assert.equal(
    (
      await handle(
        req(
          publishRoute,
          "POST",
          { revision: 1 },
          { cookie, "x-csrf-token": csrf },
        ),
      )
    ).status,
    204,
  );
  assert.equal(
    (
      await handle(
        req(
          publishRoute,
          "POST",
          { revision: 1 },
          { cookie, "x-csrf-token": csrf },
        ),
      )
    ).status,
    204,
  );
  assert.equal(
    log.find((entry) => entry.name === "portal_publish_document_v1")?.args
      .p_actor,
    7600001,
  );
  const logout = await handle(
    req(logoutRoute, "POST", undefined, { cookie, "x-csrf-token": csrf }),
  );
  assert.equal(logout.status, 204);
  assert.match(logout.headers.get("set-cookie") ?? "", /Max-Age=0/);
  assert.equal(
    (await handle(req(sessionRoute, "GET", undefined, { cookie }))).status,
    401,
  );
});

test("isolated admin: fails closed on production origin, expiry, malformed body and unexpected account", async () => {
  const fixture = await fakeStore();
  const { handle, options, log } = fixture;
  assert.equal(
    (
      await createCloudStageAdminEntry({
        ...options,
        origin: "https://duanap.cn",
      })(req(authRoute, "POST"))
    ).status,
    404,
  );
  assert.equal(
    (
      await createCloudStageAdminEntry({ ...options, enabled: false })(
        req(authRoute, "POST"),
      )
    ).status,
    404,
  );
  assert.equal(
    (
      await createCloudStageAdminEntry({ ...options, passwordHash: "wrong" })(
        req(authRoute, "POST"),
      )
    ).status,
    404,
  );
  assert.equal(
    (
      await handle(
        req(
          authRoute,
          "POST",
          { username: stageLoginName, password: sessionToken() },
          { "sec-fetch-site": "cross-site" },
        ),
      )
    ).status,
    403,
  );
  assert.equal(
    (
      await handle(
        req(
          authRoute,
          "POST",
          { username: stageLoginName, password: sessionToken() },
          { "content-type": "text/plain" },
        ),
      )
    ).status,
    415,
  );
  assert.equal(
    (await handle(req(authRoute, "POST", { username: "a".repeat(1100) })))
      .status,
    400,
  );
  assert.equal(log.length, 0);
  fixture.unexpectedActor();
  const { cookie } = await browserSession(await fixture.login());
  assert.equal(
    (await handle(req(sessionRoute, "GET", undefined, { cookie }))).status,
    401,
  );
  fixture.advance(60 * 60 * 1000);
  assert.equal((await fixture.login()).status, 404);
  assert.equal(
    (await handle(req(sessionRoute, "GET", undefined, { cookie }))).status,
    404,
  );
});

test("isolated admin: wrong credentials, rate limit, store failure and expiry never issue a cookie", async () => {
  const fixture = await fakeStore();
  assert.equal((await fixture.login("other-synthetic")).status, 401);
  assert.equal(
    (await fixture.login(stageLoginName, sessionToken())).status,
    401,
  );
  const { cookie } = await browserSession(await fixture.login());
  fixture.advance(15 * 60 * 1000);
  assert.equal(
    (await fixture.handle(req(sessionRoute, "GET", undefined, { cookie })))
      .status,
    401,
  );
  fixture.limit(false);
  let response = await fixture.login();
  assert.equal(response.status, 429);
  assert.equal(response.headers.get("set-cookie"), null);
  fixture.limit("bad-reply");
  response = await fixture.login();
  assert.equal(response.status, 503);
  assert.equal(response.headers.get("set-cookie"), null);
  fixture.limit(true);
  fixture.denyIssue();
  response = await fixture.login();
  assert.equal(response.status, 503);
  assert.equal(response.headers.get("set-cookie"), null);
});
