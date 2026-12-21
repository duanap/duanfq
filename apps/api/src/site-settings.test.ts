import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { makeApp } from "./app.ts";
import { hashPassword } from "./auth.ts";
import { openStore } from "./db.ts";
import { exportSite } from "./site-export.ts";
import {
  calendarDifference,
  parsePortalSettings,
  portalDefaults,
} from "../../../src/lib/site-contract.ts";

test("站点配置导入实际默认值，草稿与公开快照隔离，并可恢复历史", async () => {
  const folder = await mkdtemp(join(tmpdir(), "portal-site-test-"));
  const database = join(folder, "site.sqlite");
  const store = openStore(database);
  const origin = "http://127.0.0.1:18460";
  const pass = "portal-isolated-site-test-password";
  store.createFirstAdmin("local-owner", await hashPassword(pass));
  const app = await makeApp({ store, origin });
  try {
    const admin = "/api/v1/admin/site-settings";
    const published = "/api/v1/site-settings";
    const social = "/api/v1/admin/interactions/policy";
    assert.equal((await app.inject({ url: admin })).statusCode, 401);
    assert.equal((await app.inject({ url: published })).json().data, null);
    assert.throws(
      () => exportSite(database, join(folder, "draft.json")),
      /尚无已发布/,
    );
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
    const before = (await app.inject({ url: admin, headers: staff })).json()
      .data;
    assert.equal(before.settings.profile.name, "duanfq");
    assert.equal(before.settings.anniversary.demonstration, true);
    assert.equal(
      before.settings.music.tracks[0].src,
      "/assets/audio/song0.mp3",
    );
    const fixture = structuredClone(portalDefaults);
    fixture.shortName = "独立预演站";
    fixture.profile.contactUrl = "https://unlisted.example.test/contact";
    fixture.anniversary.since = "2030-02-03";
    fixture.music.tracks[0].enabled = false;
    fixture.rss = true;
    function save(
      settings: unknown,
      revision: number,
      headers: Record<string, string> = staff,
    ) {
      return app.inject({
        method: "PUT",
        url: admin,
        headers,
        payload: { settings, revision },
      });
    }
    assert.equal((await save(fixture, 1, { origin })).statusCode, 401);
    assert.equal(
      (await save({ ...fixture, token: "test-only-field-not-allowed" }, 1))
        .statusCode,
      400,
    );
    assert.equal(
      (await save({ ...fixture, origin: "javascript:example" }, 1)).statusCode,
      400,
    );
    const invalid = structuredClone(fixture);
    invalid.anniversary.public = true;
    assert.equal((await save(invalid, 1)).statusCode, 400);
    const saved = await save(fixture, 1);
    assert.equal(saved.statusCode, 200, saved.body);
    assert.equal(saved.json().data.revision, 2);
    assert.equal((await save(fixture, 1)).statusCode, 409);
    assert.equal((await app.inject({ url: published })).json().data, null);
    const live = await app.inject({
      method: "POST",
      url: admin + "/publish",
      headers: staff,
      payload: { revision: 2 },
    });
    assert.equal(live.statusCode, 200, live.body);
    assert.equal(live.json().data.settings.shortName, "独立预演站");
    assert.equal(live.json().data.settings.music.tracks.length, 2);
    assert.doesNotMatch(live.body, /unlisted\.example|2030-02-03/);

    const target = join(folder, "public.json");
    assert.equal(exportSite(database, target), 2);
    const raw = await readFile(target, "utf8");
    assert.doesNotMatch(raw, /unlisted\.example|2030-02-03/);
    assert.equal(JSON.parse(raw).revision, 2);
    assert.throws(() => exportSite(database, target), /EEXIST/);
    const restored = await app.inject({
      method: "POST",
      url: admin + "/restore",
      headers: staff,
      payload: { revision: 2, source: 1 },
    });
    assert.equal(restored.statusCode, 200, restored.body);
    assert.equal(restored.json().data.revision, 3);
    assert.equal(restored.json().data.settings.shortName, "duanfq");
    assert.equal(
      (await app.inject({ url: published })).json().data.settings.shortName,
      "独立预演站",
    );

    const moment = store.createDraft(
      {
        kind: "moment",
        slug: "visible-moment",
        title: "隔离测试",
        markdown: "合成动态",
      },
      1,
      Date.now(),
    );
    store.publish(moment.id, 1, 1, Date.now());
    assert.equal(
      (await app.inject({ url: social, headers: staff })).json().data.likes,
      true,
    );
    const disabled = await app.inject({
      method: "PUT",
      url: social + "/likes",
      headers: staff,
      payload: { enabled: false },
    });
    assert.equal(disabled.statusCode, 204, disabled.body);
    const reaction = await app.inject({
      method: "PUT",
      url: "/api/v1/reactions/moment/visible-moment",
      headers: { origin },
      payload: { active: true },
    });
    assert.equal(reaction.statusCode, 403, reaction.body);
  } finally {
    await app.close();
    store.close();
    await rm(folder, { recursive: true, force: true });
  }
});

test("纪念日按显式时区使用日历日期，而不是把屏幕时区或时长小时混用", () => {
  const config = {
    ...portalDefaults.anniversary,
    zone: "Asia/Shanghai",
    since: "2026-12-20",
    inclusive: true,
  };
  assert.equal(
    calendarDifference(config, Date.parse("2026-12-20T15:59:59Z")),
    1,
  );
  assert.equal(
    calendarDifference(config, Date.parse("2026-12-20T16:00:00Z")),
    2,
  );
  assert.equal(
    calendarDifference(
      { ...config, mode: "countdown", target: "2026-12-23", inclusive: false },
      Date.parse("2026-12-20T16:00:00Z"),
    ),
    2,
  );
  assert.throws(() =>
    parsePortalSettings({
      ...portalDefaults,
      anniversary: { ...config, since: "2026-02-31" },
    }),
  );
});
