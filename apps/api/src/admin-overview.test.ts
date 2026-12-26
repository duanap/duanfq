import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { AdminOverview } from "../../../src/lib/admin-overview-contract.ts";
import { disabledReleaseStatus } from "../../../src/lib/admin-overview-contract.ts";
import { makeApp } from "./app.ts";
import { hashPassword } from "./auth.ts";
import { openStore } from "./db.ts";

const origin = "http://127.0.0.1:18460";
const password = "local-overview-test-fixture";
const now = 1788000000000;
const route = "/api/v1/admin/overview";

test("工作台只对登录管理员开放，真实统计修订、审核与排程，不返回敏感字段", async (t) => {
  const home = await mkdtemp(join(tmpdir(), "portal-admin-overview-"));
  const path = join(home, "fixture.sqlite");
  const store = openStore(path);
  const admin = store.createFirstAdmin("owner", await hashPassword(password));
  const app = await makeApp({ store, origin, now: () => now });
  t.after(async () => {
    await app.close();
    store.close();
    await rm(home, { recursive: true, force: true });
  });
  const denied = await app.inject({ url: route });
  assert.equal(denied.statusCode, 401);
  assert.equal(denied.headers["cache-control"], "no-store");
  const publicResponse = await app.inject({ url: "/api/v1/overview" });
  assert.equal(publicResponse.statusCode, 404);
  const login = await app.inject({
    method: "POST",
    url: "/api/v1/admin/login",
    headers: { origin },
    payload: { username: "owner", password },
  });
  assert.equal(login.statusCode, 200, login.body);
  const cookie = String(login.headers["set-cookie"]).split(";", 1)[0];
  const read = async () => {
    const response = await app.inject({ url: route, headers: { cookie } });
    assert.equal(response.statusCode, 200, response.body);
    assert.equal(response.headers["cache-control"], "private, no-store");
    assert.doesNotMatch(
      response.body,
      /private-markdown-body|secret-contact|secret-user/,
    );
    return response.json<{ data: AdminOverview }>().data;
  };
  assert.deepEqual(await read(), {
    content: {
      post: { published: 0, drafts: 0 },
      moment: { published: 0, drafts: 0 },
      project: { published: 0, drafts: 0 },
      "project-changelog": { published: 0, drafts: 0 },
    },
    pending: { comments: 0, friends: 0, schedules: 0 },
    recent: [],
    scheduled: [],
    release: disabledReleaseStatus(),
  });
  const content = (
    kind: "post" | "project" | "moment" | "category",
    slug: string,
    title: string,
  ) =>
    store.createDraft(
      { kind, slug, title, markdown: "private-markdown-body" },
      admin,
      now,
    );
  const post = content("post", "readable", "可读文章");
  store.publish(post.id, 1, admin, now);
  store.updateDraft(
    post.id,
    1,
    {
      slug: post.slug,
      title: "修改后尚未发布",
      markdown: "private-markdown-body",
    },
    admin,
    now + 1,
  );
  const project = content("project", "public-project", "公开作品");
  store.publish(project.id, 1, admin, now);
  const unpublished = content("moment", "unpublished", "待发布朋友圈");
  store.schedule.add(unpublished.id, 1, now + 120000, admin, now);
  const cancelled = store.schedule.add(post.id, 2, now + 180000, admin, now);
  store.schedule.cancel(post.id, cancelled.id, admin, now + 2);
  const gone = content("moment", "gone", "已删朋友圈");
  store.deleteDraft(gone.id, 1, admin, now + 5);
  content("category", "category", "分类不能影响主页数量");

  const raw = new DatabaseSync(path);
  try {
    raw.exec("PRAGMA foreign_keys=ON;");
    const comment = raw.prepare(
      "INSERT INTO comments(document_id,nickname,text,contact,state,created_at) VALUES(?,?,?,?,?,?)",
    );
    comment.run(
      post.id,
      "secret-user",
      "private-markdown-body",
      "secret-contact",
      "pending",
      now,
    );
    comment.run(
      post.id,
      "secret-user",
      "private-markdown-body",
      "secret-contact",
      "approved",
      now,
    );
    const friend = raw.prepare(
      "INSERT INTO friend_applications(url,name,summary,contact,state,created_at) VALUES(?,?,?,?,?,?)",
    );
    friend.run(
      "https://pending.example.invalid",
      "secret-user",
      "private-markdown-body",
      "secret-contact",
      "pending",
      now,
    );
    friend.run(
      "https://rejected.example.invalid",
      "secret-user",
      "private-markdown-body",
      "secret-contact",
      "rejected",
      now,
    );
  } finally {
    raw.close();
  }

  const result = await read();
  assert.deepEqual(result.content, {
    post: { published: 1, drafts: 1 },
    moment: { published: 0, drafts: 1 },
    project: { published: 1, drafts: 0 },
    "project-changelog": { published: 0, drafts: 0 },
  });
  assert.deepEqual(result.pending, { comments: 1, friends: 1, schedules: 1 });
  assert.deepEqual(
    result.recent.map((item) => item.title),
    ["修改后尚未发布", "待发布朋友圈", "公开作品"],
  );
  assert.deepEqual(
    result.scheduled.map((item) => [item.documentId, item.runAt]),
    [[unpublished.id, now + 120000]],
  );
  store.publish(post.id, 2, admin, now + 3);
  assert.deepEqual((await read()).content.post, { published: 1, drafts: 0 });

  const logout = await app.inject({
    method: "POST",
    url: "/api/v1/admin/logout",
    headers: { origin, cookie, "x-csrf-token": login.json().data.csrf },
  });
  assert.equal(logout.statusCode, 204);
  assert.equal(
    (await app.inject({ url: route, headers: { cookie } })).statusCode,
    401,
  );
});
