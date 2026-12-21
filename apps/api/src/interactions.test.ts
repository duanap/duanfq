import { test } from "node:test";
import assert from "node:assert/strict";
import { makeApp } from "./app.ts";
import { openStore } from "./db.ts";
import { hashPassword } from "./auth.ts";

test("评论审核与联系信息隔离、匿名点赞幂等、友链申请与开关", async (t) => {
  const store = openStore(":memory:");
  const local = "http://127.0.0.1:18460";
  const password = "portal-interaction-fixture";
  const adminId = store.createFirstAdmin(
    "local-owner",
    await hashPassword(password),
  );
  const now = 1816000000000;
  const doc = store.createDraft(
    { kind: "moment", slug: "demo", title: "动态", markdown: "临时文字" },
    adminId,
    now,
  );
  store.publish(doc.id, doc.revision, adminId, now);

  const app = await makeApp({ store, origin: local, now: () => now });
  t.after(async () => {
    await app.close();
    store.close();
  });
  const comments = "/api/v1/comments/moment/demo";
  const reactions = "/api/v1/reactions/moment/demo";
  const admin = "/api/v1/admin/interactions";
  const friends = "/api/v1/friend-applications";
  const origin = { origin: local };
  const login = await app.inject({
    method: "POST",
    url: "/api/v1/admin/login",
    headers: origin,
    payload: { username: "local-owner", password },
  });
  assert.equal(login.statusCode, 200, login.body);
  const staff = {
    ...origin,
    cookie: String(login.headers["set-cookie"]).split(";", 1)[0],
    "x-csrf-token": login.json().data.csrf,
  };
  const post = (
    url: string,
    payload: Record<string, unknown>,
    headers: Record<string, string> = origin,
  ) => app.inject({ method: "POST", url, headers, payload });
  const put = (
    url: string,
    payload: Record<string, unknown>,
    headers: Record<string, string> = origin,
  ) => app.inject({ method: "PUT", url, headers, payload });

  const waiting = await post(comments, {
    nickname: "读者",
    text: "待审核评论",
    contact: "private@example.test",
  });
  assert.equal(waiting.statusCode, 201, waiting.body);
  assert.equal(waiting.json().data.state, "pending");
  const first = waiting.json().data.id as number;
  assert.deepEqual((await app.inject({ url: comments })).json().data, []);
  assert.equal(
    (await app.inject({ url: admin + "/comments" })).statusCode,
    401,
  );
  assert.equal(
    (await app.inject({ url: admin + "/comments", headers: staff })).json()
      .data[0].contact,
    "private@example.test",
  );
  assert.equal(
    (
      await put(admin + "/comments/" + first, {
        state: "approved",
        pinned: true,
      })
    ).statusCode,
    401,
  );
  assert.equal(
    (
      await put(
        admin + "/comments/" + first,
        { state: "approved", pinned: true },
        staff,
      )
    ).statusCode,
    204,
  );
  const visible = (await app.inject({ url: comments })).json().data[0];
  assert.equal(visible.text, "待审核评论");
  assert.equal(visible.pinned, 1);
  assert.ok(!("contact" in visible));
  assert.equal(
    (
      await post(
        admin + "/reply/moment/demo",
        { parent: first, text: "管理员回复" },
        staff,
      )
    ).statusCode,
    201,
  );
  assert.equal(
    (await app.inject({ url: comments })).json().data[1].byAdministrator,
    1,
  );
  assert.equal(
    (await put(admin + "/thread/" + doc.id, { enabled: false }, staff))
      .statusCode,
    204,
  );
  assert.equal(
    (await post(comments, { nickname: "读者", text: "关闭后不能提交" }))
      .statusCode,
    403,
  );
  assert.equal(
    (await put(admin + "/comments/" + first, { state: "deleted" }, staff))
      .statusCode,
    204,
  );
  assert.equal(
    (await app.inject({ url: comments })).json().data[0].parentId,
    null,
  );
  assert.equal(
    (
      await app.inject({
        url: admin + "/comments?state=deleted",
        headers: staff,
      })
    ).json().data[0].contact,
    null,
  );

  const like = await put(reactions, { active: true });
  assert.equal(like.statusCode, 200, like.body);
  const visitor = {
    ...origin,
    cookie: String(like.headers["set-cookie"]).split(";", 1)[0],
  };
  assert.equal(like.json().data.count, 1);
  const same = await Promise.all([
    put(reactions, { active: true }, visitor),
    put(reactions, { active: true }, visitor),
  ]);
  assert.ok(same.every((result) => result.json().data.count === 1));
  assert.equal(
    (await app.inject({ url: reactions, headers: visitor })).json().data.active,
    true,
  );
  assert.equal(
    (await app.inject({ url: reactions })).json().data.active,
    false,
  );
  assert.equal(
    (await put(reactions, { active: false }, visitor)).json().data.count,
    0,
  );
  assert.equal(
    (await put(reactions, { active: false }, visitor)).json().data.count,
    0,
  );

  const form = {
    url: "https://example.test/#part",
    name: "示例站",
    summary: "仅本地测试",
    contact: "friend@example.test",
  };
  assert.equal((await post(friends, form)).statusCode, 403);
  assert.equal(
    (await put(admin + "/policy/friends", { enabled: true }, staff)).statusCode,
    204,
  );
  const applicant = await post(friends, form);
  assert.equal(applicant.statusCode, 201, applicant.body);
  assert.equal(
    (await post(friends, { ...form, url: "https://example.test/" })).statusCode,
    409,
  );
  assert.deepEqual(
    (await app.inject({ url: "/api/v1/friends" })).json().data,
    [],
  );
  assert.equal(
    (
      await put(
        admin + "/friends/" + applicant.json().data.id,
        { state: "approved" },
        staff,
      )
    ).statusCode,
    204,
  );
  const friend = (await app.inject({ url: "/api/v1/friends" })).json().data[0];
  assert.equal(friend.url, "https://example.test/");
  assert.ok(!("contact" in friend));

  store.withdraw(doc.id, doc.revision, adminId, now);
  assert.equal((await app.inject({ url: reactions })).statusCode, 404);
  assert.equal((await app.inject({ url: comments })).statusCode, 404);
});
