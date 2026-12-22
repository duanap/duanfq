import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  readBuildSnapshots,
  forbidProductionAuthorFallback,
} from "../scripts/release-snapshots.mjs";

const blank = () => ({
  site: { format: 1, revision: 2, settings: {} },
  blog: { format: 1, managed: ["removed-blog"], posts: [] },
  moments: { format: 1, managed: ["removed-moment"], moments: [] },
  works: {
    format: 1,
    managedProjects: [],
    managedChangelogs: [],
    projects: [],
    changelogs: [],
  },
});

function fixture(t, mode = "production") {
  const folder = mkdtempSync(join(tmpdir(), "portal-release-input-"));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const path = join(folder, "release-manifest.json");
  const env = { PORTAL_BUILD_MODE: mode, PORTAL_RELEASE_MANIFEST: path };
  const initial = {
    format: 1,
    mode,
    sourceCommit: "1".repeat(40),
    schemaVersion: 5,
    contentRevision: "2".repeat(64),
    releaseId: "test-rc-1",
    builtAt: "2026-12-21T08:00:00.000Z",
  };
  const save = (value = blank(), patch = {}) => {
    const snapshots = {};
    for (const [name, content] of Object.entries(value)) {
      const bytes = JSON.stringify(content);
      snapshots[name] = createHash("sha256").update(bytes).digest("hex");
      writeFileSync(join(folder, name + ".json"), bytes);
    }
    const joined = ["site", "blog", "moments", "works"]
      .map((name) => name + ":" + snapshots[name] + "\n")
      .join("");
    const contentRevision = createHash("sha256")
      .update(joined, "ascii")
      .digest("hex");
    writeFileSync(
      path,
      JSON.stringify({ ...initial, snapshots, contentRevision, ...patch }),
    );
  };
  save();
  return { folder, path, env, save };
}

test("开发默认仍兼容，无意生产构建不会使用作者回退/逐项环境变量", (t) => {
  const { folder, env } = fixture(t);
  assert.deepEqual(readBuildSnapshots({}), {
    mode: "development",
    content: { site: null, blog: null, moments: null, works: null },
  });
  const blog = join(folder, "blog.json");
  assert.deepEqual(
    readBuildSnapshots({ PORTAL_BLOG_SNAPSHOT: blog }).content.blog,
    blank().blog,
  );
  assert.throws(
    () =>
      readBuildSnapshots({
        PORTAL_BUILD_MODE: "demo",
        PORTAL_BLOG_SNAPSHOT: blog,
      }),
    /不得混用/,
  );
  assert.throws(
    () =>
      readBuildSnapshots({
        PORTAL_BUILD_MODE: "demo",
        PUBLIC_PORTAL_INTERACTIONS: "1",
      }),
    /互动/,
  );
  assert.throws(
    () => readBuildSnapshots({ PORTAL_BUILD_MODE: "production" }),
    /清单/,
  );
  assert.throws(
    () => readBuildSnapshots({ ...env, PORTAL_BLOG_SNAPSHOT: blog }),
    /逐项覆盖/,
  );
});

test("只读评论仅可与严格预览清单一起启用，不能与可写互动混用", (t) => {
  const preview = fixture(t, "preview");
  const enabled = { PUBLIC_PORTAL_READ_ONLY_COMMENTS: "1" };
  assert.equal(
    readBuildSnapshots({ ...preview.env, ...enabled }).mode,
    "preview",
  );
  for (const mode of ["demo", "development", "production"]) {
    assert.throws(
      () => readBuildSnapshots({ PORTAL_BUILD_MODE: mode, ...enabled }),
      /只读评论只允许在严格预览启用/,
    );
  }
  assert.throws(
    () =>
      readBuildSnapshots({
        ...preview.env,
        ...enabled,
        PUBLIC_PORTAL_INTERACTIONS: "1",
      }),
    /不能同时启用实际互动/,
  );
  assert.throws(
    () =>
      readBuildSnapshots({
        PORTAL_BUILD_MODE: "preview",
        ...enabled,
      }),
    /清单/,
  );
});

test("只读友链仅能在明确的严格预览清单开启", (t) => {
  const preview = fixture(t, "preview");
  const enabled = { PUBLIC_PORTAL_READ_ONLY_FRIENDS: "1" };
  assert.equal(
    readBuildSnapshots({ ...preview.env, ...enabled }).mode,
    "preview",
  );
  assert.throws(
    () =>
      readBuildSnapshots({
        ...preview.env,
        ...enabled,
        PUBLIC_PORTAL_INTERACTIONS: "1",
      }),
    /不能同时启用实际互动/,
  );
  for (const mode of ["demo", "development", "production"])
    assert.throws(
      () => readBuildSnapshots({ PORTAL_BUILD_MODE: mode, ...enabled }),
      /只读友链只允许在严格预览启用/,
    );
});

test("同一个有效清单解析四类；缺块、摘要、清单结构和版本不一致失败", (t) => {
  const f = fixture(t, "preview");
  assert.deepEqual(readBuildSnapshots(f.env).content, blank());
  assert.throws(
    () => readBuildSnapshots({ ...f.env, PORTAL_BUILD_MODE: "production" }),
    /模式/,
  );
  const site = join(f.folder, "site.json");
  writeFileSync(site, "{}");
  assert.throws(() => readBuildSnapshots(f.env), /摘要/);
  unlinkSync(site);
  assert.throws(() => readBuildSnapshots(f.env), /site不可读取/);
  const bad = blank();
  bad.blog.format = 2;
  f.save(bad);
  assert.throws(() => readBuildSnapshots(f.env), /版本不兼容/);
  f.save(blank(), { contentRevision: "4".repeat(64) });
  assert.throws(() => readBuildSnapshots(f.env), /统一公开内容版本/);
  f.save(blank(), { schemaVersion: 4 });
  assert.throws(() => readBuildSnapshots(f.env), /版本/);
});

test("重新计算 SHA 仍不能使损坏作品关联或未纳管 ID 变成合法", (t) => {
  const f = fixture(t);
  const bad = blank();
  bad.works.changelogs = [{ id: "released", project: "not-public" }];
  bad.works.managedChangelogs = ["released"];
  f.save(bad);
  assert.throws(() => readBuildSnapshots(f.env), /当前公开作品/);
  const next = blank();
  next.blog.posts = [{ id: "unmanaged-item" }];
  f.save(next);
  assert.throws(() => readBuildSnapshots(f.env), /标识或关联/);
});

test("生产不允许不完整快照使旧作者稿成为回退，显式撤回空列表允许", () => {
  const projections = {
    blog: { sources: {} },
    moments: [],
    works: { projects: [], changelogs: [] },
  };
  assert.doesNotThrow(() =>
    forbidProductionAuthorFallback("production", projections),
  );
  const older = { ...projections, blog: { sources: { legacy: "fixture" } } };
  assert.throws(
    () => forbidProductionAuthorFallback("production", older),
    /不可回退/,
  );
  assert.doesNotThrow(() => forbidProductionAuthorFallback("preview", older));
});

test("原图演练只接受严格预览与一个固定合成源", (t) => {
  const scoped = fixture(t, "preview");
  const env = {
    PORTAL_PREVIEW_IMGBED_ORIGIN: "https://imgbed-fixture.example.invalid",
  };
  assert.equal(readBuildSnapshots({ ...scoped.env, ...env }).mode, "preview");
  assert.throws(
    () => readBuildSnapshots({ ...env, PORTAL_BUILD_MODE: "development" }),
    /固定合成图床/,
  );
  assert.throws(
    () =>
      readBuildSnapshots({
        ...scoped.env,
        PORTAL_PREVIEW_IMGBED_ORIGIN: "https://different.example.invalid",
      }),
    /固定合成图床/,
  );
});
