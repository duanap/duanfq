import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test, { type TestContext } from "node:test";
import { sessionToken, tokenDigest } from "./auth.ts";
import {
  createCloudAdminPublishEntry,
  type CloudPublishCommand,
} from "./edge-cloud-admin-publish.ts";
import { createWebSessionGate, WebSessionError } from "./web-session.ts";
import type { ActiveWebSession, PersistentWebSessions } from "./web-session.ts";

const origin = "https://portal.example.test";
const publishPath = "/api/v1/admin/content/32/publish";
const time = 1_795_000_000_000;

function fixture(t: TestContext) {
  const directory = mkdtempSync(join(tmpdir(), "portal-publish-contract-"));
  const file = join(directory, "fixture.sqlite");
  const cookie = sessionToken();
  const csrf = sessionToken();
  const administratorId = 7;
  let now = time;
  let databaseDown = false;
  let publishError: Error | undefined;
  let reply: "published" | "unchanged" | "not_found" | "conflict" = "published";
  const calls: CloudPublishCommand[] = [];

  function withDb<T>(action: (db: DatabaseSync) => T) {
    const db = new DatabaseSync(file);
    try {
      return action(db);
    } finally {
      db.close();
    }
  }
  withDb((db) => {
    db.exec(
      "CREATE TABLE sessions (digest TEXT PRIMARY KEY, administratorId INTEGER, csrf TEXT, expiresAt INTEGER)",
    );
    db.prepare("INSERT INTO sessions VALUES (?, ?, ?, ?)").run(
      tokenDigest(cookie),
      administratorId,
      csrf,
      time + 60_000,
    );
  });
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const sessions: PersistentWebSessions = {
    async findActive(digest, now) {
      if (databaseDown) throw new Error("fixture database unavailable");
      return withDb(
        (db) =>
          (db
            .prepare(
              "SELECT administratorId, csrf, expiresAt FROM sessions WHERE digest = ? AND expiresAt > ?",
            )
            .get(digest, now) as unknown as ActiveWebSession | undefined) ??
          null,
      );
    },
    async revoke(digest) {
      withDb((db) =>
        db.prepare("DELETE FROM sessions WHERE digest = ?").run(digest),
      );
    },
  };
  const session = { origin, sessions, now: () => now };
  const entry = createCloudAdminPublishEntry({
    enabled: true,
    session,
    async publish(command) {
      calls.push(command);
      if (publishError) throw publishError;
      return reply;
    },
  });
  function request({
    body = '{"revision":3}',
    headers,
    url = origin + publishPath,
    method = "POST",
  }: {
    body?: string | null;
    headers?: Record<string, string | null>;
    url?: string;
    method?: string;
  } = {}) {
    const merged = new Headers({
      "content-type": "application/json",
      origin,
      "sec-fetch-site": "same-origin",
      cookie: "__Host-portal_session=" + cookie,
      "x-csrf-token": csrf,
    });
    for (const [name, value] of Object.entries(headers ?? {})) {
      if (value === null) merged.delete(name);
      else merged.set(name, value);
    }
    return new Request(url, {
      method,
      headers: merged,
      body: method === "POST" ? body : undefined,
    });
  }
  return {
    entry,
    session,
    request,
    csrf,
    cookie,
    calls,
    administratorId,
    change({
      outcome,
      at,
      unavailable,
      error,
    }: {
      outcome?: typeof reply;
      at?: number;
      unavailable?: boolean;
      error?: Error;
    }) {
      if (outcome) reply = outcome;
      if (at !== undefined) now = at;
      if (unavailable !== undefined) databaseDown = unavailable;
      if (error) publishError = error;
    },
  };
}

test("发布不默认开启；只接受指定路由和 POST", async (t) => {
  const f = fixture(t);
  let called = false;
  const disabled = createCloudAdminPublishEntry({
    session: f.session,
    async publish() {
      called = true;
      return "published";
    },
  });
  assert.equal((await disabled(f.request())).status, 404);
  assert.equal((await createCloudAdminPublishEntry()(f.request())).status, 404);
  const wrongMethod = await f.entry(f.request({ method: "OPTIONS" }));
  assert.equal(wrongMethod.status, 405);
  assert.equal(wrongMethod.headers.get("Allow"), "POST");
  assert.equal(wrongMethod.headers.get("Access-Control-Allow-Origin"), null);
  assert.equal(
    (await f.entry(f.request({ url: origin + publishPath + "?actor=99" })))
      .status,
    404,
  );
  assert.equal(
    (
      await f.entry(
        f.request({
          url: origin + publishPath.replace("/32/", "/9007199254740992/"),
        }),
      )
    ).status,
    400,
  );
  assert.equal(called, false);
  assert.equal(f.calls.length, 0);
});

test("真实持久登录行和服务端时刻产生准确的单次发布调用", async (t) => {
  const f = fixture(t);
  f.change({ at: time + 2000 });
  const response = await f.entry(f.request());
  assert.equal(response.status, 204);
  assert.equal(await response.text(), "");
  assert.equal(response.headers.get("cache-control"), "private, no-store");
  assert.equal(response.headers.get("set-cookie"), null);
  assert.deepEqual(f.calls, [
    {
      id: 32,
      revision: 3,
      administratorId: f.administratorId,
      now: time + 2000,
    },
  ]);
});

test("跨来源、缺失或不同 CSRF、未登录的合成会话，都不接触发布仓库", async (t) => {
  const f = fixture(t);
  const invalid: [Request, number][] = [
    [f.request({ headers: { origin: "https://elsewhere.example.test" } }), 403],
    [f.request({ headers: { origin: null } }), 403],
    [f.request({ headers: { "sec-fetch-site": "same-site" } }), 403],
    [f.request({ url: "https://elsewhere.example.test" + publishPath }), 403],
    [f.request({ headers: { "x-csrf-token": null } }), 403],
    [f.request({ headers: { "x-csrf-token": sessionToken() } }), 403],
    [f.request({ headers: { cookie: null } }), 401],
    [
      f.request({
        headers: { cookie: "__Host-portal_session=" + sessionToken() },
      }),
      401,
    ],
  ];
  for (const [request, expected] of invalid) {
    assert.equal((await f.entry(request)).status, expected);
    assert.equal(request.bodyUsed, false);
  }
  assert.equal(f.calls.length, 0);
});

test("跨入口撤销、会话过期或会话存储故障都不会写发布", async (t) => {
  const f = fixture(t);
  f.change({ at: time + 60_000 });
  assert.equal((await f.entry(f.request())).status, 401);
  f.change({ at: time, unavailable: true });
  assert.equal((await f.entry(f.request())).status, 503);
  f.change({ unavailable: false });
  const logout = await createWebSessionGate(f.session).handle(
    f.request({ url: origin + "/api/v1/admin/logout" }),
  );
  assert.equal(logout.status, 204);
  assert.equal((await f.entry(f.request())).status, 401);
  assert.equal(f.calls.length, 0);
});

test("只接收一个有效修订字段，不接受客户端提供身份或时刻", async (t) => {
  const f = fixture(t);
  for (const body of [
    null,
    "{}",
    "broken json",
    "[]",
    '{"revision":"3"}',
    '{"revision":0}',
    '{"revision":1.1}',
    '{"revision":9007199254740992}',
    '{"revision":3,"administratorId":99}',
    '{"revision":3,"now":0}',
  ]) {
    assert.equal((await f.entry(f.request({ body }))).status, 400);
  }
  assert.equal(
    (await f.entry(f.request({ headers: { "content-type": "text/plain" } })))
      .status,
    415,
  );
  assert.equal(
    (await f.entry(f.request({ body: " ".repeat(1100) + '{"revision":3}' })))
      .status,
    413,
  );
  assert.equal(f.calls.length, 0);
});

test("冲突立即且只调用一次，不重试；同修订、找不到保持原语语义", async (t) => {
  const f = fixture(t);
  for (const [outcome, status] of [
    ["conflict", 409],
    ["unchanged", 204],
    ["not_found", 404],
  ] as const) {
    const start = f.calls.length;
    f.change({ outcome });
    assert.equal((await f.entry(f.request())).status, status);
    assert.equal(f.calls.length - start, 1);
  }
});

test("发布存储错误响应不回显 Cookie、CSRF 或底层错误", async (t) => {
  const f = fixture(t);
  f.change({
    error: new WebSessionError(
      401,
      "private mock detail " + f.cookie + " " + f.csrf,
    ),
  });
  const response = await f.entry(f.request());
  assert.equal(response.status, 503);
  assert.deepEqual(await response.json(), {
    error: { code: 503, message: "发布服务暂不可用" },
  });
  assert.equal(f.calls.length, 1);
});
