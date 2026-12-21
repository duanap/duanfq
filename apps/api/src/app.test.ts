import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { makeApp } from "./app.ts";
import { hashPassword } from "./auth.ts";
import { openStore } from "./db.ts";
const origin = "http://127.0.0.1:18460";
const password = "local-only-portal-fixture";
const fakeNow = 1788000000000;

test("登录、会话来源、草稿隔离、修订、幂等发布、重启与撤销", async (t) => {
  const home = await mkdtemp(join(tmpdir(), "portal-api-test-"));

  const path = join(home, "test.sqlite");
  let now = fakeNow;
  let store = openStore(path);
  assert.equal(
    store.createFirstAdmin("owner", await hashPassword(password)),
    1,
  );
  assert.throws(() => store.createFirstAdmin("another", "unused"), {
    code: "conflict",
  });
  let app = await makeApp({ store, origin, now: () => now });
  let open = true;
  t.after(async () => {
    if (open) {
      await app.close();
      store.close();
    }
    await rm(home, { recursive: true, force: true });
  });
  const admin = "/api/v1/admin";
  const write = (csrf: string, session: string) => ({
    origin,
    cookie: session,
    "x-csrf-token": csrf,
  });
  const article = "/api/v1/content/post/test-article";
  const loginPayload = { username: "owner", password };
  const anonymous = await app.inject({ url: admin + "/content?kind=post" });
  assert.equal(anonymous.statusCode, 401);
  assert.equal(anonymous.headers["cache-control"], "no-store");

  assert.equal(
    (
      await app.inject({
        method: "POST",
        url: admin + "/login",
        payload: loginPayload,
      })
    ).statusCode,
    403,
  );
  const wrong = await app.inject({
    method: "POST",
    url: admin + "/login",
    headers: { origin },
    payload: { ...loginPayload, password: "another-local-password" },
  });
  assert.equal(wrong.statusCode, 401);
  const login = await app.inject({
    method: "POST",
    url: admin + "/login",
    headers: { origin },
    payload: loginPayload,
  });
  assert.equal(login.statusCode, 200, login.body);
  assert.match(
    String(login.headers["set-cookie"]),
    /HttpOnly; SameSite=Strict/,
  );
  const session = String(login.headers["set-cookie"]).split(";", 1)[0];
  const csrf = login.json().data.csrf as string;
  const headers = write(csrf, session);
  assert.equal(
    (
      await app.inject({
        url: admin + "/session",
        headers: { cookie: session },
      })
    ).json().data.csrf,
    csrf,
  );
  const draft = {
    kind: "post",
    slug: "test-article",
    title: "隔离测试文章",
    markdown: "# 第一版草稿",
  };
  assert.equal(
    (
      await app.inject({
        method: "POST",
        url: admin + "/content",
        headers: { origin, cookie: session },
        payload: draft,
      })
    ).statusCode,
    403,
  );
  assert.equal(
    (
      await app.inject({
        method: "POST",
        url: admin + "/content",
        headers,
        payload: { ...draft, internal: "不可接受字段" },
      })
    ).statusCode,
    400,
  );
  const created = await app.inject({
    method: "POST",
    url: admin + "/content",
    headers,
    payload: draft,
  });
  assert.equal(created.statusCode, 201, created.body);
  const id = created.json().data.id as number;
  const edit = admin + `/content/${id}`;
  assert.equal((await app.inject({ url: article })).statusCode, 404);
  assert.equal(
    (await app.inject({ url: "/api/v1/content?kind=post" })).json().data.length,
    0,
  );
  const patch = {
    slug: draft.slug,
    title: draft.title,
    markdown: "# 准备发布",
    revision: 1,
  };
  assert.equal(
    (
      await app.inject({ method: "PATCH", url: edit, headers, payload: patch })
    ).json().data.revision,
    2,
  );
  assert.equal(
    (await app.inject({ method: "PATCH", url: edit, headers, payload: patch }))
      .statusCode,
    409,
  );
  for (let index = 0; index < 2; index++) {
    assert.equal(
      (
        await app.inject({
          method: "POST",
          url: edit + "/publish",
          headers,
          payload: { revision: 2 },
        })
      ).statusCode,
      204,
    );
  }
  assert.equal(
    (await app.inject({ url: article })).json().data.markdown,
    "# 准备发布",
  );
  assert.equal(
    (
      await app.inject({
        method: "POST",
        url: edit + "/restore",
        headers,
        payload: { revision: 2, from: 1 },
      })
    ).json().data.revision,
    3,
  );
  assert.equal(
    (await app.inject({ url: article })).json().data.markdown,
    "# 准备发布",
    "恢复草稿不得覆盖线上快照",
  );
  assert.equal(
    (
      await app.inject({
        url: edit + "/revisions",
        headers: { cookie: session },
      })
    ).json().data.length,
    3,
  );
  await app.close();
  store.close();
  open = false;
  store = openStore(path);
  app = await makeApp({ store, origin, now: () => now });
  open = true;
  const readOnly = new DatabaseSync(path, { readOnly: true });
  try {
    assert.equal(
      readOnly
        .prepare(
          "SELECT COUNT(*) AS n FROM publication_events WHERE action='publish'",
        )
        .get()?.n,
      1,
    );
    const sessionId = readOnly
      .prepare("SELECT token_digest FROM sessions")
      .get()?.token_digest;
    assert.notEqual(sessionId, session.split("=")[1]);
  } finally {
    readOnly.close();
  }
  assert.equal((await app.inject({ url: article })).statusCode, 200);
  assert.equal(
    (
      await app.inject({
        method: "POST",
        url: edit + "/withdraw",
        headers,
        payload: { revision: 3 },
      })
    ).statusCode,
    204,
  );
  assert.equal((await app.inject({ url: article })).statusCode, 404);
  assert.equal(
    (
      await app.inject({
        method: "POST",
        url: edit + "/delete",
        headers,
        payload: { revision: 3 },
      })
    ).statusCode,
    204,
  );
  assert.equal(
    (await app.inject({ url: edit, headers: { cookie: session } })).statusCode,
    404,
  );
  now += 8 * 60 * 60 * 1000;
  assert.equal(
    (
      await app.inject({
        url: admin + "/session",
        headers: { cookie: session },
      })
    ).statusCode,
    401,
  );
});

test("主动退出后会话不可继续使用，并对公网源使用 Secure Cookie", async (t) => {
  const store = openStore(":memory:");
  t.after(() => store.close());
  store.createFirstAdmin("owner", await hashPassword(password));
  const secureOrigin = "https://portal.example.test";
  const app = await makeApp({ origin: secureOrigin, store });
  t.after(async () => app.close());
  const login = await app.inject({
    method: "POST",
    url: "/api/v1/admin/login",
    headers: { origin: secureOrigin },
    payload: { username: "owner", password },
  });
  assert.equal(login.statusCode, 200, login.body);
  const raw = String(login.headers["set-cookie"]);
  assert.match(raw, /^__Host-portal_session=/);
  assert.match(raw, /Secure/);
  const cookies = raw.split(";", 1)[0];
  const logout = await app.inject({
    method: "POST",
    url: "/api/v1/admin/logout",
    headers: {
      origin: secureOrigin,
      cookie: cookies,
      "x-csrf-token": login.json().data.csrf,
    },
  });
  assert.equal(logout.statusCode, 204);
  assert.equal(
    (
      await app.inject({
        url: "/api/v1/admin/session",
        headers: { cookie: cookies },
      })
    ).statusCode,
    401,
  );
});

test("未知数据库版本不修改；第二次迁移保持完整", async () => {
  const home = await mkdtemp(join(tmpdir(), "portal-api-version-test-"));
  try {
    const path = join(home, "test.sqlite");
    const database = new DatabaseSync(path);
    database.exec("PRAGMA user_version=99;");
    database.close();
    assert.throws(() => openStore(path), /安全停止/);
    const check = new DatabaseSync(path);
    try {
      assert.equal(
        check.prepare("PRAGMA user_version").get()?.user_version,
        99,
      );
    } finally {
      check.close();
    }
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});
