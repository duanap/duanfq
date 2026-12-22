import { createHash } from "node:crypto";
import { lstatSync, readFileSync } from "node:fs";
import { dirname, isAbsolute, join } from "node:path";

const modes = new Set(["demo", "development", "preview", "production"]);
const hex = /^[0-9a-f]{64}$/;
const slug = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const inputs = {
  site: ["PORTAL_SITE_SNAPSHOT", 64 * 1024],
  blog: ["PORTAL_BLOG_SNAPSHOT", 2 * 1024 * 1024],
  moments: ["PORTAL_MOMENTS_SNAPSHOT", 2 * 1024 * 1024],
  works: ["PORTAL_WORKS_SNAPSHOT", 2 * 1024 * 1024],
};

function fail(reason) {
  throw new Error("门户发布快照无效：" + reason);
}

function object(value, label) {
  if (!value || typeof value !== "object" || Array.isArray(value)) fail(label);
  return value;
}

function exactKeys(item, keys, label) {
  if (
    Object.keys(object(item, label)).sort().join(" ") !==
    [...keys].sort().join(" ")
  )
    fail(label);
}

function bytes(path, size, label) {
  if (typeof path !== "string" || !isAbsolute(path))
    fail(label + "需要本地绝对文件");
  try {
    const info = lstatSync(path);
    if (!info.isFile() || info.size > size || !info.size)
      fail(label + "不是有界普通文件");
    const value = readFileSync(path);
    if (value.length > size || value.length !== info.size)
      fail(label + "在读取期间变化");
    return value;
  } catch {
    fail(label + "不可读取");
  }
}

function json(bytesValue, label) {
  try {
    return JSON.parse(
      new TextDecoder("utf-8", { fatal: true }).decode(bytesValue),
    );
  } catch {
    fail(label + "不是合法 UTF-8 JSON");
  }
}

function key(value) {
  return typeof value === "string" && value.length <= 96 && slug.test(value);
}

function managedList(values, label) {
  if (
    !Array.isArray(values) ||
    !values.every(key) ||
    new Set(values).size !== values.length
  )
    fail(label + "受管标识无效");
  return new Set(values);
}

function publicRows(rows, column, managed, label) {
  if (!Array.isArray(rows)) fail(label + "不是列表");
  const seen = new Set();
  for (const row of rows) {
    const id = object(row, label)[column];
    if (!key(id) || !managed.has(id) || seen.has(id))
      fail(label + "标识或关联无效");
    seen.add(id);
  }
  return seen;
}

function validateRelations(content) {
  for (const [name, value] of Object.entries(content)) {
    if (object(value, name).format !== 1) fail(name + "数据格式版本不兼容");
  }
  const { site, blog, moments, works } = content;
  exactKeys(site, ["format", "revision", "settings"], "站点快照字段");
  if (!Number.isSafeInteger(site.revision) || site.revision < 1)
    fail("站点公开版本无效");
  object(site.settings, "站点公开配置");
  exactKeys(blog, ["format", "posts", "managed"], "博客快照字段");
  exactKeys(moments, ["format", "moments", "managed"], "朋友圈快照字段");
  exactKeys(
    works,
    [
      "format",
      "projects",
      "changelogs",
      "managedProjects",
      "managedChangelogs",
    ],
    "作品快照字段",
  );
  publicRows(blog.posts, "id", managedList(blog.managed, "博客"), "公开博客");
  publicRows(
    moments.moments,
    "id",
    managedList(moments.managed, "朋友圈"),
    "公开朋友圈",
  );
  const projects = publicRows(
    works.projects,
    "slug",
    managedList(works.managedProjects, "作品"),
    "公开作品",
  );
  publicRows(
    works.changelogs,
    "id",
    managedList(works.managedChangelogs, "更新日志"),
    "公开更新日志",
  );
  if (
    works.projects.some((item) => item.visible !== true) ||
    works.changelogs.some((item) => !projects.has(item.project))
  )
    fail("公开日志必须属于当前公开作品");
}

function utc(value) {
  if (
    typeof value !== "string" ||
    !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(value)
  )
    return false;
  const when = new Date(value);
  return Number.isFinite(when.valueOf()) && when.toISOString() === value;
}

export function readBuildSnapshots(env) {
  const mode = env.PORTAL_BUILD_MODE ?? "development";
  if (!modes.has(mode)) fail("不支持的构建模式");
  const imgbedPreview = env.PORTAL_PREVIEW_IMGBED_ORIGIN;
  if (
    imgbedPreview !== undefined &&
    (mode !== "preview" ||
      imgbedPreview !== "https://imgbed-fixture.example.invalid")
  )
    fail("原图演练只允许在严格预览使用固定合成图床");
  if (
    env.PUBLIC_PORTAL_READ_ONLY_COMMENTS === "1" &&
    (mode !== "preview" || env.PUBLIC_PORTAL_INTERACTIONS === "1")
  )
    fail("独立只读评论只允许在严格预览启用，且不能同时启用实际互动");
  if (
    env.PUBLIC_PORTAL_READ_ONLY_FRIENDS === "1" &&
    (mode !== "preview" || env.PUBLIC_PORTAL_INTERACTIONS === "1")
  )
    fail("独立只读友链只允许在严格预览启用，且不能同时启用实际互动");
  const anyIndependent = Object.values(inputs).some(
    ([name]) => env[name] !== undefined,
  );
  const manifestPath = env.PORTAL_RELEASE_MANIFEST;
  const content = {};
  if (mode === "demo" || mode === "development") {
    if (manifestPath !== undefined || (mode === "demo" && anyIndependent))
      fail("演示或开发构建不接收严格发布清单，演示不得混用正式快照");
    if (mode === "demo" && env.PUBLIC_PORTAL_INTERACTIONS === "1")
      fail("演示构建不得启用实际互动接口");
    for (const [name, [variable, limit]] of Object.entries(inputs)) {
      const file = env[variable];
      content[name] =
        file === undefined ? null : json(bytes(file, limit, name), name);
    }
    return { mode, content };
  }

  if (anyIndependent) fail("预览/生产必须只用统一清单，禁止环境变量逐项覆盖");
  const manifest = json(bytes(manifestPath, 32 * 1024, "发布清单"), "发布清单");
  exactKeys(
    manifest,
    [
      "format",
      "mode",
      "sourceCommit",
      "schemaVersion",
      "contentRevision",
      "releaseId",
      "snapshots",
      "builtAt",
    ],
    "发布清单字段",
  );
  if (
    manifest.format !== 1 ||
    manifest.mode !== mode ||
    manifest.schemaVersion !== 5 ||
    typeof manifest.sourceCommit !== "string" ||
    !/^[0-9a-f]{40}$/.test(manifest.sourceCommit) ||
    typeof manifest.contentRevision !== "string" ||
    !hex.test(manifest.contentRevision) ||
    !key(manifest.releaseId) ||
    !utc(manifest.builtAt)
  )
    fail("发布清单版本、内容修订、构建模式或日期无效");
  exactKeys(manifest.snapshots, Object.keys(inputs), "发布清单的四类摘要");
  for (const [name, [, limit]] of Object.entries(inputs)) {
    const hash = manifest.snapshots[name];
    const raw = bytes(join(dirname(manifestPath), name + ".json"), limit, name);
    if (
      typeof hash !== "string" ||
      !hex.test(hash) ||
      createHash("sha256").update(raw).digest("hex") !== hash
    )
      fail(name + "摘要不匹配");
    content[name] = json(raw, name);
  }
  const snapshotIdentity = Object.keys(inputs)
    .map((name) => name + ":" + manifest.snapshots[name] + "\n")
    .join("");
  if (
    createHash("sha256").update(snapshotIdentity, "ascii").digest("hex") !==
    manifest.contentRevision
  )
    fail("统一公开内容版本与四类快照不匹配");
  validateRelations(content);
  return { mode, content };
}

export function forbidProductionAuthorFallback(mode, { blog, moments, works }) {
  if (
    mode === "production" &&
    (Object.keys(blog.sources).length ||
      moments.length ||
      works.projects.length ||
      works.changelogs.length)
  )
    fail("生产公开快照没有接管所有仍会显示的原作者内容；不可回退至原稿");
}
