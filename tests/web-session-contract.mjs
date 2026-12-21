import { strict as assert } from "node:assert";
import { spawnSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";

const path = process.env.PORTAL_WEB_SESSION_JS;
assert.ok(path, "请先编译会话合同到独立 JavaScript 目录");
const { createWebSessionGate } = await import(
  pathToFileURL(resolve(path, "web-session.js"))
);
const { sessionToken, tokenDigest } = await import(
  pathToFileURL(resolve(path, "auth.js"))
);

const origin = "https://portal-fixture.example.test";
const session = "/api/v1/admin/session";
const logout = "/api/v1/admin/logout";
const epoch = 1_800_000_000_000;

const fixtureSqlite = [
  "import json,sqlite3,sys",
  "from contextlib import closing",
  "file, action = sys.argv[1:]",
  "params=json.load(sys.stdin)",
  "with closing(sqlite3.connect(file, timeout=3)) as db, db:",
  "    if action == 'init':",
  "        db.execute('CREATE TABLE sessions(token_digest TEXT PRIMARY KEY, administrator_id INTEGER NOT NULL, csrf TEXT NOT NULL, expires_at INTEGER NOT NULL)')",
  "        db.execute('INSERT INTO sessions VALUES(?,?,?,?)', params)",
  "    elif action == 'find':",
  "        db.row_factory=sqlite3.Row",
  "        row=db.execute('SELECT administrator_id AS administratorId,csrf,expires_at AS expiresAt FROM sessions WHERE token_digest=? AND expires_at>?',params).fetchone()",
  "        print(json.dumps(dict(row) if row else None))",
  "    elif action == 'revoke':",
  "        db.execute('DELETE FROM sessions WHERE token_digest=?',params)",
  "    elif action == 'count':",
  "        print(db.execute('SELECT count(*) FROM sessions').fetchone()[0])",
].join("\n");

async function useSqlite(t) {
  const home = await mkdtemp(join(tmpdir(), "portal-web-session-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const file = join(home, "session.sqlite");
  const py = process.env.PORTAL_TEST_PYTHON ?? "python";
  const token = sessionToken(),
    csrf = sessionToken(),
    digest = tokenDigest(token);
  function call(action, ...params) {
    const child = spawnSync(py, ["-B", "-c", fixtureSqlite, file, action], {
      input: JSON.stringify(params),
      encoding: "utf-8",
      windowsHide: true,
      timeout: 6000,
    });
    assert.equal(child.status, 0, child.error?.message ?? child.stderr);
    return child.stdout.trim() ? JSON.parse(child.stdout) : undefined;
  }
  call("init", digest, 7, csrf, epoch + 5000);
  return {
    token,
    csrf,
    digest,
    cookie: "__Host-portal_session=" + token,
    count: () => call("count"),
    sessions: {
      async findActive(digestArg, now) {
        return call("find", digestArg, now);
      },
      async revoke(digestArg) {
        call("revoke", digestArg);
      },
    },
  };
}

const get = (suffix, headers = {}, absolute = origin) =>
  new Request(absolute + suffix, { headers });
const post = (suffix, headers = {}, absolute = origin) =>
  new Request(absolute + suffix, { method: "POST", headers });

test("真实 Node 20：兼容同源 GET 会话响应，禁止缓存和会话泄露", async (t) => {
  const f = await useSqlite(t);
  const gate = createWebSessionGate({
    origin,
    sessions: f.sessions,
    now: () => epoch,
  });
  const response = await gate.handle(
    get(session, { Cookie: f.cookie, "Sec-Fetch-Site": "same-origin" }),
  );
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("set-cookie"), null);
  assert.equal(response.headers.get("cache-control"), "private, no-store");
  assert.equal(
    response.headers.get("cross-origin-resource-policy"),
    "same-origin",
  );
  assert.equal(response.headers.get("access-control-allow-origin"), null);
  const body = await response.text();
  assert.deepEqual(JSON.parse(body), { data: { csrf: f.csrf } });
  assert.ok(!body.includes(f.token));
  assert.ok(!body.includes(f.digest));
  assert.equal(f.count(), 1);
});

test("精确 Origin、Fetch Metadata 和唯一 Cookie：不信任旁站、转发头或重复 Cookie", async (t) => {
  const f = await useSqlite(t);
  let accesses = 0;
  const checked = {
    ...f.sessions,
    async findActive(...args) {
      accesses++;
      return f.sessions.findActive(...args);
    },
  };
  const gate = createWebSessionGate({
    origin,
    sessions: checked,
    now: () => epoch,
  });
  const requests = [
    [get(session, { Cookie: f.cookie, Origin: "null" }), 403],
    [
      get(session, { Cookie: f.cookie, Origin: "https://peer.example.test" }),
      403,
    ],
    [get(session, { Cookie: f.cookie, "Sec-Fetch-Site": "same-site" }), 403],
    [get(session, { Cookie: f.cookie, "Sec-Fetch-Site": "cross-site" }), 403],
    [
      get(
        session,
        { Cookie: f.cookie, "X-Forwarded-Host": "portal-fixture.example.test" },
        "https://other-fixture.example.test",
      ),
      403,
    ],
    [get(session, { Cookie: f.cookie + "; " + f.cookie }), 401],
    [
      get(session, {
        Cookie: "__Host-portal_session=" + JSON.stringify(f.token),
      }),
      401,
    ],
    [get(session, { Cookie: "portal_session=" + f.token }), 401],
    [get(session + "?preview=1", { Cookie: f.cookie }), 404],
    [get(logout, { Cookie: f.cookie }), 405],
    [
      new Request(origin + session, {
        method: "OPTIONS",
        headers: { Origin: origin, Cookie: f.cookie },
      }),
      405,
    ],
  ];
  for (const [request, status] of requests) {
    const response = await gate.handle(request);
    assert.equal(response.status, status, request.url);
    assert.equal(response.headers.get("access-control-allow-origin"), null);
    assert.equal(response.headers.get("set-cookie"), null);
    assert.ok(!JSON.stringify(await response.json()).includes(f.token));
  }
  assert.equal(accesses, 0);
  assert.equal(f.count(), 1);
});

test("可复用写门禁只返回管理员标识，不消费业务请求体", async (t) => {
  const f = await useSqlite(t);
  const gate = createWebSessionGate({
    origin,
    sessions: f.sessions,
    now: () => epoch,
  });
  const headers = {
    Origin: origin,
    Cookie: f.cookie,
    "X-CSRF-Token": f.csrf,
    "Content-Type": "application/json",
  };
  const input = new Request(origin + "/api/v1/admin/content/guard-fixture", {
    method: "PATCH",
    headers,
    body: '{"revision":1}',
  });
  assert.deepEqual(await gate.authorizeMutation(input), { administratorId: 7 });
  assert.deepEqual(await input.json(), { revision: 1 });
  await assert.rejects(
    () =>
      gate.authorizeMutation(
        post(logout, { Cookie: f.cookie, "X-CSRF-Token": f.csrf }),
      ),
    { status: 403 },
  );
  await assert.rejects(
    () =>
      gate.authorizeMutation(
        post(logout, { Origin: origin, Cookie: f.cookie }),
      ),
    { status: 403 },
  );
  await assert.rejects(
    () =>
      gate.authorizeMutation(
        post(logout, {
          Origin: origin,
          Cookie: f.cookie,
          "X-CSRF-Token": sessionToken(),
        }),
      ),
    { status: 403 },
  );
  await assert.rejects(() => gate.authorizeMutation(get(session, headers)), {
    status: 405,
  });
  assert.equal(f.count(), 1);
});

test("服务端持久退出：独立运行实例共享撤销，清 Cookie 仅发生在撤销成功后", async (t) => {
  const f = await useSqlite(t);
  const first = createWebSessionGate({
    origin,
    sessions: f.sessions,
    now: () => epoch,
  });
  const second = createWebSessionGate({
    origin,
    sessions: f.sessions,
    now: () => epoch,
  });
  const headers = { Cookie: f.cookie, Origin: origin, "X-CSRF-Token": f.csrf };
  assert.equal(
    (await first.handle(get(session, { Cookie: f.cookie }))).status,
    200,
  );
  assert.equal(
    (await second.handle(get(session, { Cookie: f.cookie }))).status,
    200,
  );
  assert.equal(
    (
      await first.handle(
        post(logout, { ...headers, "X-CSRF-Token": sessionToken() }),
      )
    ).status,
    403,
  );
  assert.equal(f.count(), 1);
  const result = await first.handle(post(logout, headers));
  assert.equal(result.status, 204);
  assert.equal(await result.text(), "");
  const clear = result.headers.get("set-cookie");
  assert.ok(clear?.startsWith("__Host-portal_session=;"));
  for (const attr of [
    "Secure",
    "HttpOnly",
    "SameSite=Strict",
    "Max-Age=0",
    "Path=/",
  ])
    assert.ok(clear.includes(attr));
  assert.ok(!clear.includes("Domain="));
  assert.ok(!clear.includes(f.token));
  assert.equal(
    (await second.handle(get(session, { Cookie: f.cookie }))).status,
    401,
  );
  assert.equal(f.count(), 0);
});

test("过期和存储故障失败关闭，不泄露内部值或虚假清 Cookie", async (t) => {
  const f = await useSqlite(t);
  const expired = createWebSessionGate({
    origin,
    sessions: f.sessions,
    now: () => epoch + 5000,
  });
  assert.equal(
    (await expired.handle(get(session, { Cookie: f.cookie }))).status,
    401,
  );
  let calls = 0;
  const delayed = createWebSessionGate({
    origin,
    now: () => (calls++ ? epoch + 5000 : epoch),
    sessions: {
      ...f.sessions,
      findActive: async () => ({
        administratorId: 7,
        csrf: f.csrf,
        expiresAt: epoch + 5000,
      }),
    },
  });
  assert.equal(
    (await delayed.handle(get(session, { Cookie: f.cookie }))).status,
    401,
  );
  const failingRead = createWebSessionGate({
    origin,
    sessions: {
      ...f.sessions,
      findActive: async () => {
        throw new Error("fixture-internal-detail");
      },
    },
    now: () => epoch,
  });
  const problem = await failingRead.handle(get(session, { Cookie: f.cookie }));
  assert.equal(problem.status, 503);
  assert.ok(!(await problem.text()).includes("fixture-internal-detail"));
  const failingRevoke = createWebSessionGate({
    origin,
    sessions: {
      ...f.sessions,
      revoke: async () => {
        throw new Error("fixture-internal-detail");
      },
    },
    now: () => epoch,
  });
  const prevented = await failingRevoke.handle(
    post(logout, { Origin: origin, Cookie: f.cookie, "X-CSRF-Token": f.csrf }),
  );
  assert.equal(prevented.status, 503);
  assert.equal(prevented.headers.get("set-cookie"), null);
  assert.ok(!(await prevented.text()).includes("fixture-internal-detail"));
  assert.equal(f.count(), 1);
});

test("非回环禁止 HTTP，只有显式启用的本机测试使用开发 Cookie", async (t) => {
  const f = await useSqlite(t);
  assert.throws(() =>
    createWebSessionGate({
      origin: "http://127.0.0.1:18460",
      sessions: f.sessions,
    }),
  );
  assert.throws(() =>
    createWebSessionGate({
      origin: "http://portal-fixture.example.test",
      sessions: f.sessions,
      allowLocalHttp: true,
    }),
  );
  assert.throws(() =>
    createWebSessionGate({ origin: origin + "/api", sessions: f.sessions }),
  );
  const local = "http://127.0.0.1:18460";
  const loopback = createWebSessionGate({
    origin: local,
    sessions: f.sessions,
    allowLocalHttp: true,
    now: () => epoch,
  });
  const response = await loopback.handle(
    post(
      logout,
      {
        Cookie: "portal_session=" + f.token,
        Origin: local,
        "X-CSRF-Token": f.csrf,
      },
      local,
    ),
  );
  assert.equal(response.status, 204);
  assert.ok(response.headers.get("set-cookie").startsWith("portal_session=;"));
  assert.ok(!response.headers.get("set-cookie").includes("Secure"));
});
