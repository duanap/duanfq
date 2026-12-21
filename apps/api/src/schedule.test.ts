import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { mkdtemp, rm } from "node:fs/promises";
import { openStore } from "./db.ts";
import { makeApp } from "./app.ts";
import { hashPassword } from "./auth.ts";

test("定时发布按锁定修订执行，跨重启、取消及重复处理不会误发", async () => {
  const home = await mkdtemp(join(tmpdir(), "portal-schedule-"));
  const path = join(home, "schedule-test.sqlite");
  let store = openStore(path);
  try {
    const start = 1816000000000;
    const pass = "portal-schedule-fixture";
    const user = store.createFirstAdmin(
      "local-owner",
      await hashPassword(pass),
    );
    const backup = store.createDraft(
      {
        kind: "post",
        slug: "scheduled",
        title: "定时发布",
        markdown: "锁定的版本",
      },
      user,
      start,
    );
    const stale = store.createDraft(
      { kind: "post", slug: "stale", title: "误发保护", markdown: "旧版本" },
      user,
      start,
    );
    const stop = store.createDraft(
      { kind: "moment", slug: "cancelled", title: "取消", markdown: "不发布" },
      user,
      start,
    );
    const origin = "http://127.0.0.1:18460";
    const app = await makeApp({ store, origin, now: () => start });
    try {
      const login = await app.inject({
        method: "POST",
        url: "/api/v1/admin/login",
        headers: { origin },
        payload: { username: "local-owner", password: pass },
      });
      assert.equal(login.statusCode, 200, login.body);
      const staff = {
        origin,
        cookie: String(login.headers["set-cookie"]).split(";", 1)[0],
        "x-csrf-token": login.json().data.csrf,
      };
      const suffix = (id: number) => `/api/v1/admin/content/${id}/schedule`;
      const schedule = (id: number, runAt: number) =>
        app.inject({
          method: "POST",
          url: suffix(id),
          headers: staff,
          payload: { revision: 1, runAt },
        });
      assert.equal((await schedule(backup.id, start)).statusCode, 400);
      const first = await schedule(backup.id, start + 500);
      const repeat = await schedule(backup.id, start + 500);
      assert.equal(first.statusCode, 200, first.body);
      assert.equal(first.json().data.id, repeat.json().data.id);
      assert.equal((await schedule(stale.id, start + 500)).statusCode, 200);
      store.updateDraft(
        stale.id,
        1,
        { slug: "stale", title: "未审版本", markdown: "新内容不得自动发布" },
        user,
        start + 1,
      );
      const finish = await schedule(stop.id, start + 500);
      assert.equal(
        (
          await app.inject({
            method: "DELETE",
            url: suffix(stop.id) + "/" + finish.json().data.id,
            headers: staff,
          })
        ).statusCode,
        204,
      );
      assert.equal(
        (await app.inject({ url: suffix(backup.id) })).statusCode,
        401,
      );
    } finally {
      await app.close();
    }
    assert.deepEqual(store.schedule.sweep(start + 499), {
      published: 0,
      stale: 0,
    });
    store.close();
    store = openStore(path);
    assert.deepEqual(store.schedule.sweep(start + 501), {
      published: 1,
      stale: 1,
    });
    assert.deepEqual(store.schedule.sweep(start + 501), {
      published: 0,
      stale: 0,
    });
    assert.equal(
      store.publicDetail("post", "scheduled")?.markdown,
      "锁定的版本",
    );
    assert.equal(store.publicDetail("post", "stale"), undefined);
    assert.equal(store.publicDetail("moment", "cancelled"), undefined);
    assert.equal(store.schedule.list(backup.id)[0].state, "done");
    assert.equal(store.schedule.list(stale.id)[0].state, "stale");
    assert.equal(store.schedule.list(stop.id)[0].state, "cancelled");
  } finally {
    store.close();
    await rm(home, { recursive: true, force: true });
  }
});
