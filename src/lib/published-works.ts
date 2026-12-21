declare const __PORTAL_WORKS_AUTHORS__: {
  projects: (Omit<Project, "changelog"> & { sort: number })[];
  changelogs: (ProjectChangelog & {
    id: string;
    project: string;
    legacyNumber: number;
  })[];
};
import type {
  Project,
  ProjectCategory,
  ProjectChangelog,
} from "../types/content";

const id = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const assetName = /^[a-z0-9][a-z0-9-]{0,95}$/;
const categories = new Set(["游戏开发", "工具", "前端"]);
type WorkGroup = "game" | "windows" | "other";

export type PublishedLog = ProjectChangelog & {
  id: string;
  project: string;
  revision: number;
  version: string | null;
  date: string | null;
  markdown: string;
  type: string;
  formal: boolean;
  homeOrder: number | null;
  releaseUrl: string | null;
  sort: number;
  legacyNumber: number | null;
};
export type PublishedWork = Omit<Project, "changelog"> & {
  revision: number;
  changelog: PublishedLog[];
  description: string;
  group: WorkGroup;
  catalog: boolean;
  featuredOrder: number | null;
  sort: number;
  listLabel: string;
  visible: boolean;
  techStack: string[];
  status: string | null;
  version: string | null;
  github: string | null;
  online: string | null;
  download: string | null;
  publishedAt: string | null;
  updatedAt: string | null;
  seoTitle: string | null;
  seoDescription: string | null;
  icon: string;
  homepageArt: string;
  parameters: { label: string; values: string[] }[];
};

const original = __PORTAL_WORKS_AUTHORS__;
const listLabels: Record<string, string> = {
  polytour: "多人在线地产桌游",
  hearts: "经典 2.5D 牌桌",
  autohidecn: "桌面整理",
  mouseside: "快捷操作",
};
const homeOrder: Record<string, number> = { polytour: 1, hearts: 2, portal: 3 };

const legacyChangelogs: PublishedLog[] = original.changelogs.map((log) => ({
  ...log,
  revision: 1,
  version: null,
  date: null,
  markdown: "",
  type: "更新",
  formal: false,
  homeOrder: log.legacyNumber === 1 ? (homeOrder[log.project] ?? null) : null,
  releaseUrl: null,
  sort: log.legacyNumber,
}));
const legacy: PublishedWork[] = original.projects.map((p) => ({
  ...p,
  revision: 1,
  description: "",
  group:
    p.category === "游戏开发"
      ? "game"
      : p.category === "工具"
        ? "windows"
        : "other",
  catalog: Object.hasOwn(listLabels, p.slug),
  featuredOrder: ["polytour", "hearts"].includes(p.slug)
    ? homeOrder[p.slug]
    : null,
  sort: p.sort,
  listLabel: listLabels[p.slug] ?? p.summary,
  visible: true,
  techStack: [],
  status: null,
  version: null,
  github: p.slug === "portal" ? null : "https://github.com/duanap/" + p.name,
  online: p.slug === "polytour" ? "https://play.duanap.cn" : null,
  download: null,
  publishedAt: null,
  updatedAt: null,
  seoTitle: null,
  seoDescription: null,
  icon: p.gallery[0],
  parameters: [],
  homepageArt:
    (
      { polytour: "board", hearts: "cards", portal: "pet-wide" } as Record<
        string,
        string
      >
    )[p.slug] ?? p.gallery[0],
  changelog: legacyChangelogs.filter((log) => log.project === p.slug),
}));

function invalid(name: string): never {
  throw new Error("作品快照格式不合法：" + name);
}
function record(v: unknown, key: string) {
  if (typeof v !== "object" || v === null || Array.isArray(v))
    return invalid(key);
  return v as Record<string, unknown>;
}
function short(v: unknown, key: string, max: number, empty = false) {
  if (
    typeof v !== "string" ||
    (!empty && !v.trim()) ||
    v.length > max ||
    /[\u0000-\u001f\u007f]/u.test(v)
  )
    return invalid(key);
  return v;
}
function nullable(v: unknown, key: string, max: number) {
  return v === null ? null : short(v, key, max, true);
}
function md(v: unknown, key: string) {
  if (
    typeof v !== "string" ||
    v.length > 20000 ||
    /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/u.test(v)
  )
    return invalid(key);
  return v;
}
function slug(v: unknown, key: string) {
  const value = short(v, key, 96);
  return id.test(value) ? value : invalid(key);
}
function picture(v: unknown, key: string) {
  const value = short(v, key, 96);
  return assetName.test(value) ? value : invalid(key);
}
function integer(v: unknown, key: string, max = 50000) {
  if (typeof v !== "number" || !Number.isSafeInteger(v) || v < 1 || v > max)
    return invalid(key);
  return v;
}
function optionalNumber(v: unknown, key: string) {
  return v === null ? null : integer(v, key);
}
function boolean(v: unknown, key: string) {
  if (typeof v !== "boolean") return invalid(key);
  return v;
}
function array<T>(
  v: unknown,
  key: string,
  max: number,
  validate: (e: unknown, k: string) => T,
  min = 0,
) {
  if (!Array.isArray(v) || v.length < min || v.length > max)
    return invalid(key);
  return v.map((e, i) => validate(e, key + "[" + i + "]"));
}
function link(v: unknown, key: string) {
  if (v === null) return null;
  const input = short(v, key, 600);
  try {
    const parsed = new URL(input);
    if (
      parsed.protocol !== "https:" ||
      !parsed.hostname.includes(".") ||
      parsed.username ||
      parsed.password ||
      parsed.port ||
      input.includes("\\")
    )
      return invalid(key);
  } catch {
    return invalid(key);
  }
  return input;
}
function iso(v: unknown, key: string) {
  if (v === null) return null;
  const s = short(v, key, 10);
  return /^(20[0-9]{2}|2100)-[0-9]{2}-[0-9]{2}$/.test(s) &&
    Number.isFinite(Date.parse(s)) &&
    new Date(s).toISOString().startsWith(s)
    ? s
    : invalid(key);
}
function keepWork(input: unknown, key: string): PublishedWork {
  const p = record(input, key);
  const category = short(p.category, key, 24);
  const group = short(p.group, key, 8);
  if (
    !categories.has(category) ||
    !["game", "windows", "other"].includes(group)
  )
    return invalid(key);
  return {
    slug: slug(p.slug, key),
    revision: integer(p.revision, key, Number.MAX_SAFE_INTEGER),
    name: short(p.name, key, 80),
    translatedName: short(p.translatedName, key, 160),
    summary: short(p.summary, key, 220),
    description: md(p.description, key),
    category: category as ProjectCategory,
    group: group as WorkGroup,
    catalog: boolean(p.catalog, key),
    featuredOrder: optionalNumber(p.featuredOrder, key),
    listLabel: short(p.listLabel, key, 160),
    sort: integer(p.sort, key),
    visible: boolean(p.visible, key),
    gallery: array(p.gallery, key, 12, picture, 1),
    specs: array(p.specs, key, 30, (v, k) => short(v, k, 320), 1),
    techStack: array(p.techStack, key, 20, (v, k) => short(v, k, 70)),
    parameters: array(p.parameters, key, 20, (entry, name) => {
      const group = record(entry, name);
      return {
        label: short(group.label, name, 60),
        values: array(group.values, name, 12, (v, k) => short(v, k, 200), 1),
      };
    }),
    status: nullable(p.status, key, 60),
    version: nullable(p.version, key, 80),
    github: link(p.github, key),
    online: link(p.online, key),
    download: link(p.download, key),
    publishedAt: iso(p.publishedAt, key),
    updatedAt: iso(p.updatedAt, key),
    seoTitle: nullable(p.seoTitle, key, 120),
    seoDescription: nullable(p.seoDescription, key, 240),
    icon: picture(p.icon, key),
    homepageArt: picture(p.homepageArt, key),
    changelog: [],
  };
}
function keepLog(input: unknown, key: string): PublishedLog {
  const r = record(input, key);
  return {
    id: slug(r.id, key),
    project: slug(r.project, key),
    revision: integer(r.revision, key, Number.MAX_SAFE_INTEGER),
    title: short(r.title, key, 160),
    version: nullable(r.version, key, 80),
    date: iso(r.date, key),
    description: short(r.description, key, 520),
    markdown: md(r.markdown, key),
    type: short(r.type, key, 20),
    homeOrder: optionalNumber(r.homeOrder, key),
    formal: boolean(r.formal, key),
    releaseUrl: link(r.releaseUrl, key),
    sort: integer(r.sort, key),
    legacyNumber: optionalNumber(r.legacyNumber, key),
  };
}
function unique(values: string[], key: string) {
  if (new Set(values).size !== values.length) return invalid(key);
  return new Set(values);
}

export function resolveWorks(input: unknown) {
  if (input == null) return legacy;
  const body = record(input, "根");
  if (body.format !== 1) return invalid("版本");
  const hiddenWorks = unique(
    array(body.managedProjects, "作品公开历史", 780, slug),
    "作品公开历史",
  );
  const hiddenLogs = unique(
    array(body.managedChangelogs, "日志公开历史", 780, slug),
    "日志公开历史",
  );
  const projected = array(body.projects, "作品", 180, keepWork);
  const updates = array(body.changelogs, "更新日志", 600, keepLog);
  unique(
    projected.map((p) => p.slug),
    "作品 slug",
  );
  unique(
    updates.map((r) => r.id),
    "日志 ID",
  );
  if (
    projected.some((p) => !hiddenWorks.has(p.slug)) ||
    updates.some((r) => !hiddenLogs.has(r.id))
  )
    return invalid("缺少公开历史");
  const visible = [
    ...legacy.filter((p) => !hiddenWorks.has(p.slug)),
    ...projected.filter((p) => p.visible),
  ].sort((a, b) => a.sort - b.sort || a.slug.localeCompare(b.slug, "en"));
  const visibleIds = new Set(visible.map((p) => p.slug));
  if (updates.some((r) => !visibleIds.has(r.project)))
    return invalid("无公开关联作品");
  const legacyLogs = legacyChangelogs.filter((r) => !hiddenLogs.has(r.id));
  return visible.map((project) => ({
    ...project,
    changelog: [...legacyLogs, ...updates]
      .filter((r) => r.project === project.slug)
      .sort((a, b) => a.sort - b.sort || a.id.localeCompare(b.id, "en")),
  }));
}

export const workAnchor = (entry: PublishedLog) =>
  entry.legacyNumber !== null ? "rel" + entry.legacyNumber : "rel-" + entry.id;
export function workRelease(project: PublishedWork, value: string | null) {
  return value === null
    ? project.changelog[0]
    : project.changelog.find(
        (log) =>
          log.id === value ||
          (log.legacyNumber !== null && String(log.legacyNumber) === value),
      );
}
export const workReleasePath = (slug: string, id: string) =>
  "works/" + slug + "?release=" + encodeURIComponent(id);
