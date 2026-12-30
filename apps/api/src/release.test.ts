import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { makeApp } from "./app.ts";
import { hashPassword } from "./auth.ts";
import { openStore } from "./db.ts";
import {
  ReleaseError,
  makeReleaseManager,
  parseReleaseOutcome,
  releaseConfigFromEnv,
  sweepWithRelease,
} from "./release.ts";
import type {
  ReleaseOutcome,
  ReleaseRequest,
  ReleaseRunner,
} from "./release.ts";
import type { AdminReleaseStatus } from "../../../src/lib/admin-overview-contract.ts";
import { disabledReleaseStatus } from "../../../src/lib/admin-overview-contract.ts";

const outcome = (
  releaseId: string,
  previous: string | null = null,
): ReleaseOutcome => ({
  status: "published",
  releaseId,
  previous,
  sourceCommit: "a".repeat(40),
  contentRevision: "b".repeat(64),
  builtAt: "2026-12-23T00:00:00.000Z",
});

const flush = () => new Promise<void>((resolve) => setImmediate(resolve));

test("发布配置默认关闭，启用时要求绝对路径与合法保留数", () => {
  const folder = join(tmpdir(), "portal-release-config");
  const disabled = releaseConfigFromEnv(
    {},
    { database: join(folder, "portal.sqlite"), mediaDir: join(folder, "media") },
  );
  assert.equal(disabled.enabled, false);
  assert.equal(disabled.releaseRoot, null);
  assert.equal(disabled.keep, 5);
  assert.equal(disabled.statusFile, join(folder, "release-status.json"));
  const manager = makeReleaseManager(disabled);
  assert.deepEqual(manager.status(), disabledReleaseStatus());
  assert.equal(manager.trigger("publish").state, "disabled");
  assert.throws(
    () =>
      releaseConfigFromEnv(
        { PORTAL_RELEASE_ROOT: "relative/www" },
        { database: join(folder, "portal.sqlite"), mediaDir: join(folder, "media") },
      ),
    /绝对路径/,
  );
  assert.throws(
    () =>
      releaseConfigFromEnv(
        {
          PORTAL_RELEASE_ROOT: join(folder, "www"),
          PORTAL_RELEASE_KEEP: "1",
        },
        { database: join(folder, "portal.sqlite"), mediaDir: join(folder, "media") },
      ),
    /2–1000/,
  );
  assert.throws(
    () =>
      releaseConfigFromEnv(
        {
          PORTAL_RELEASE_ROOT: join(folder, "www"),
          PORTAL_RELEASE_KEEP: "3x",
        },
        { database: join(folder, "portal.sqlite"), mediaDir: join(folder, "media") },
      ),
    /2–1000/,
  );
});

test("单飞并合并重建请求，持久化成功与失败状态，关闭时中断在跑任务", async (t) => {
  const home = await mkdtemp(join(tmpdir(), "portal-release-manager-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const database = join(home, "portal.sqlite");
  const mediaDir = join(home, "media");
  const releaseRoot = join(home, "www");
  const config = releaseConfigFromEnv(
    {
      PORTAL_RELEASE_ROOT: releaseRoot,
      PORTAL_SOURCE_COMMIT: "c".repeat(40),
    },
    { database, mediaDir, sourceRoot: home },
  );
  assert.equal(config.enabled, true);
  assert.equal(config.releaseRoot, releaseRoot);
  const calls: Array<{
    request: ReleaseRequest;
    resolve: (value: ReleaseOutcome) => void;
    reject: (error: unknown) => void;
  }> = [];
  const runner: ReleaseRunner = (request, signal) =>
    new Promise<ReleaseOutcome>((resolve, reject) => {
      calls.push({ request, resolve, reject });
      signal.addEventListener("abort", () =>
        reject(new ReleaseError("服务已停止，重建中断")),
      );
    });
  const manager = makeReleaseManager(config, { runner });
  t.after(() => manager.close());

  assert.equal(manager.status().state, "idle");
  assert.equal(manager.status().enabled, true);
  assert.equal(manager.trigger("publish").state, "running");
  assert.equal(calls.length, 1);
  assert.equal(calls[0]!.request.reason, "publish");
  assert.equal(calls[0]!.request.mode, "production");
  assert.equal(calls[0]!.request.releaseRoot, releaseRoot);
  assert.equal(calls[0]!.request.sourceRoot, home);
  assert.equal(calls[0]!.request.keep, 5);

  // 重建期间的多次写入只合并为一次后续重建。
  manager.trigger("withdraw");
  const queued = manager.trigger("site-settings");
  assert.equal(queued.state, "running");
  assert.equal(queued.queued, true);
  assert.equal(calls.length, 1);
  const pendingFile = JSON.parse(
    await readFile(config.statusFile, "utf8"),
  ) as Record<string, unknown>;
  assert.equal(pendingFile.format, 1);
  assert.equal(pendingFile.state, "running");
  assert.equal(pendingFile.queued, true);

  calls[0]!.resolve(outcome("production-a-1"));
  await flush();
  assert.equal(calls.length, 2);
  assert.equal(calls[1]!.request.reason, "site-settings");
  const between = manager.status();
  assert.equal(between.state, "running");
  assert.equal(between.queued, false);
  assert.equal(between.releaseId, "production-a-1");
  assert.equal(between.error, null);

  manager.trigger("publish");
  calls[1]!.reject(new ReleaseError("联合构建失败，保留上一版"));
  await flush();
  assert.equal(calls.length, 3);
  assert.equal(calls[2]!.request.reason, "publish");
  const failedRun = manager.status();
  assert.equal(failedRun.state, "running");
  assert.equal(failedRun.releaseId, "production-a-1");

  calls[2]!.resolve(outcome("production-a-2", "production-a-1"));
  await flush();
  const ready = manager.status();
  assert.equal(ready.state, "ready");
  assert.equal(ready.queued, false);
  assert.equal(ready.releaseId, "production-a-2");
  assert.equal(ready.previousReleaseId, "production-a-1");
  assert.equal(ready.sourceCommit, "a".repeat(40));
  assert.equal(ready.contentRevision, "b".repeat(64));
  assert.equal(ready.error, null);
  const saved = JSON.parse(
    await readFile(config.statusFile, "utf8"),
  ) as Record<string, unknown>;
  assert.equal(saved.state, "ready");
  assert.equal(saved.releaseId, "production-a-2");
  assert.equal(saved.previousReleaseId, "production-a-1");

  // 新实例读取持久化结果，不重新构建。
  const reloaded = makeReleaseManager(config, { runner });
  assert.equal(reloaded.status().state, "ready");
  assert.equal(reloaded.status().releaseId, "production-a-2");
  assert.equal(calls.length, 3);
  await reloaded.close();

  // 失败后保留旧版本；手动重试可以再次运行。
  const failingRunner: ReleaseRunner = async () => {
    throw new ReleaseError("Astro 构建失败");
  };
  const failed = makeReleaseManager(
    { ...config, statusFile: join(home, "failed-status.json") },
    { runner: failingRunner },
  );
  failed.trigger("publish");
  await flush();
  assert.equal(failed.status().state, "failed");
  assert.equal(failed.status().error, "Astro 构建失败");
  assert.equal(failed.status().queued, false);
  await failed.close();

  const closing = makeReleaseManager(
    { ...config, statusFile: join(home, "closing-status.json") },
    { runner },
  );
  closing.trigger("publish");
  closing.trigger("retry");
  await closing.close();
  assert.equal(closing.status().state, "failed");
  assert.equal(closing.status().queued, false);
  assert.match(closing.status().error ?? "", /中断|停止/);
  assert.equal(calls.length, 4, "关闭后不再启动合并的后续构建");
});

test("服务重启会把未完成状态归为失败，损坏状态文件安全降级", async (t) => {
  const home = await mkdtemp(join(tmpdir(), "portal-release-load-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const database = join(home, "portal.sqlite");
  const config = releaseConfigFromEnv(
    { PORTAL_RELEASE_ROOT: join(home, "www") },
    { database, mediaDir: join(home, "media"), sourceRoot: home },
  );
  await writeFile(
    config.statusFile,
    JSON.stringify({
      format: 1,
      state: "running",
      queued: true,
      reason: "publish",
      releaseId: null,
      previousReleaseId: null,
      sourceCommit: null,
      contentRevision: null,
      builtAt: null,
      startedAt: 100,
      finishedAt: null,
      error: null,
    }),
    "utf8",
  );
  const manager = makeReleaseManager(config);
  assert.equal(manager.status().state, "failed");
  assert.equal(manager.status().queued, false);
  assert.match(manager.status().error ?? "", /服务停止/);
  const normalized = JSON.parse(
    await readFile(config.statusFile, "utf8"),
  ) as Record<string, unknown>;
  assert.equal(normalized.state, "failed");
  await manager.close();

  await writeFile(config.statusFile, "{not json", "utf8");
  const broken = makeReleaseManager(config);
  assert.equal(broken.status().state, "failed");
  assert.match(broken.status().error ?? "", /不可读取/);
  await broken.close();
});

test("发布结果解析拒绝伪造版本与缺失字段", () => {
  assert.deepEqual(parseReleaseOutcome({ ...outcome("production-a-1"), extra: 1 }), outcome("production-a-1"));
  for (const invalid of [
    null,
    { ...outcome("production-a-1"), status: "staged" },
    { ...outcome("production-a-1"), releaseId: "../escape" },
    { ...outcome("production-a-1"), sourceCommit: "short" },
    { ...outcome("production-a-1"), contentRevision: "short" },
    { ...outcome("production-a-1"), builtAt: "2026-12-23" },
    { ...outcome("production-a-1"), previous: "bad/id" },
  ])
    assert.throws(() => parseReleaseOutcome(invalid), ReleaseError);
});

test("定时队列只有实际发布新内容才触发重建", () => {
  const calls: string[] = [];
  const release = {
    trigger: (reason: string) => {
      calls.push(reason);
      return disabledReleaseStatus();
    },
  };
  assert.deepEqual(
    sweepWithRelease(() => ({ published: 0, stale: 2 }), release),
    { published: 0, stale: 2 },
  );
  assert.deepEqual(calls, []);
  assert.deepEqual(
    sweepWithRelease(() => ({ published: 2, stale: 0 }), release),
    { published: 2, stale: 0 },
  );
  assert.deepEqual(calls, ["schedule"]);
});

test("管理端发布、撤回、删除、站点设置发布、手动重试与状态接口", async (t) => {
  const home = await mkdtemp(join(tmpdir(), "portal-release-api-"));
  const database = join(home, "portal.sqlite");
  const store = openStore(database);
  const admin = store.createFirstAdmin("owner", await hashPassword("release-api-password"));
  const origin = "http://127.0.0.1:18460";
  const now = 1788000000000;
  const triggers: string[] = [];
  let status: AdminReleaseStatus = {
    enabled: true,
    state: "idle",
    queued: false,
    reason: null,
    releaseId: null,
    previousReleaseId: null,
    sourceCommit: null,
    contentRevision: null,
    builtAt: null,
    startedAt: null,
    finishedAt: null,
    error: null,
  };
  const release = {
    trigger: (reason: string) => {
      triggers.push(reason);
      return status;
    },
    status: () => status,
    retry: () => {
      triggers.push("retry");
      status = { ...status, state: "running", reason: "retry" };
      return status;
    },
  };
  const app = await makeApp({ store, origin, now: () => now, release });
  t.after(async () => {
    await app.close().catch(() => {});
    try {
      store.close();
    } catch {
      // 已关闭。
    }
    await rm(home, { recursive: true, force: true });
  });
  const login = await app.inject({
    method: "POST",
    url: "/api/v1/admin/login",
    headers: { origin },
    payload: { username: "owner", password: "release-api-password" },
  });
  assert.equal(login.statusCode, 200, login.body);
  const cookie = String(login.headers["set-cookie"]).split(";", 1)[0];
  const csrf = login.json<{ data: { csrf: string } }>().data.csrf;
  const headers = { cookie, origin, "x-csrf-token": csrf };

  assert.equal((await app.inject({ url: "/api/v1/admin/release" })).statusCode, 401);
  const readRelease = await app.inject({
    url: "/api/v1/admin/release",
    headers: { cookie },
  });
  assert.equal(readRelease.statusCode, 200);
  assert.equal(readRelease.headers["cache-control"], "private, no-store");
  assert.deepEqual(readRelease.json().data, status);

  assert.equal(
    (
      await app.inject({
        method: "POST",
        url: "/api/v1/admin/release/retry",
        headers: { cookie },
      })
    ).statusCode,
    403,
  );
  const retried = await app.inject({
    method: "POST",
    url: "/api/v1/admin/release/retry",
    headers,
  });
  assert.equal(retried.statusCode, 200, retried.body);
  assert.equal(retried.json().data.state, "running");
  assert.deepEqual(triggers, ["retry"]);

  const overview = await app.inject({
    url: "/api/v1/admin/overview",
    headers: { cookie },
  });
  assert.equal(overview.statusCode, 200);
  assert.equal(overview.json().data.release.state, "running");

  const created = store.createDraft(
    { kind: "post", slug: "release-trigger", title: "触发布局", markdown: "正文" },
    admin,
    now,
  );
  for (const action of ["publish", "withdraw", "delete"] as const) {
    const response = await app.inject({
      method: "POST",
      url: `/api/v1/admin/content/${created.id}/${action}`,
      headers,
      payload: { revision: created.revision },
    });
    assert.equal(response.statusCode, 204, response.body);
    const fallback = await app.inject({
      url: "/withdrawal-view", headers: { "x-portal-path": "/blog/release-trigger/" },
    });
    assert.equal(fallback.statusCode, action === "publish" ? 200 : 404);
    assert.equal(fallback.headers["cache-control"], "private, no-store");
    const home = await app.inject({ url: "/withdrawal-view", headers: { "x-portal-path": "/" } });
    assert.equal(home.statusCode, 200);
    assert.equal(home.body.includes("触发布局"), action === "publish");
  }
  const site = await app.inject({
    method: "POST",
    url: "/api/v1/admin/site-settings/publish",
    headers,
    payload: { revision: 1 },
  });
  assert.equal(site.statusCode, 200, site.body);
  assert.deepEqual(triggers, ["retry", "publish", "withdraw", "deleteDraft", "site-settings"]);

  // 未配置本机发布（或显式禁用）时接口明确返回未启用与禁用状态。
  const plainApp = await makeApp({ store, origin, now: () => now });
  try {
    for (const appInstance of [
      plainApp,
      await makeApp({
        store,
        origin,
        now: () => now,
        release: makeReleaseManager(releaseConfigFromEnv(
          {},
          { database, mediaDir: join(home, "media") },
        )),
      }),
    ]) {
      try {
        const disabled = await appInstance.inject({
          method: "POST",
          url: "/api/v1/admin/release/retry",
          headers,
        });
        assert.equal(disabled.statusCode, 409);
        assert.equal(disabled.json().error.message, "本机静态重建未启用");
        const disabledStatus = await appInstance.inject({
          url: "/api/v1/admin/release",
          headers: { cookie },
        });
        assert.deepEqual(disabledStatus.json().data, disabledReleaseStatus());
      } finally {
        if (appInstance !== plainApp) await appInstance.close();
      }
    }
  } finally {
    await plainApp.close();
  }
});

test("只接受显式启用的本机单跳代理，访客限流互相隔离", async (t) => {
  const home = await mkdtemp(join(tmpdir(), "portal-proxy-"));
  const store = openStore(join(home, "db.sqlite"));
  t.after(async () => {
    store.close();
    await rm(home, { recursive: true, force: true });
  });
  for (const [localProxy, remoteAddress, separate] of [
    [true, "127.0.0.1", true],
    [false, "127.0.0.1", false],
    [true, "192.0.2.1", false],
  ] as const) {
    const app = await makeApp({ store, origin: "https://portal.example", localProxy });
    try {
      const probe = async (client: string) => (await app.inject({
        method: "GET", url: "/health", remoteAddress,
        headers: { "x-forwarded-for": client },
      })).statusCode;
      for (let i = 0; i < 150; i++) assert.equal(await probe("192.0.2.10"), 200);
      assert.equal(await probe("192.0.2.11, 192.0.2.10"), 429);
      assert.equal(await probe("192.0.2.12"), separate ? 200 : 429);
    } finally {
      await app.close();
    }
  }
});
