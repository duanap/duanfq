// 管理端、Node API、Astro 共用同一个严格数据契约。此处不依赖浏览器或服务器模块。
export const decorAssets = [
  "leaf",
  "desk",
  "pet-wide",
  "pet-narrow",
  "pair",
  "leaves",
  "flowers",
  "scene0",
  "board",
  "cards",
  "ocean",
  "article",
  "autohidecn",
  "hearts",
  "mouseside",
  "polytour",
  "quicksharecn",
] as const;
export const favoritesDefault = [
  "Polytour",
  "Hearts",
  "设计",
  "前端",
  "游戏开发",
  "随笔",
  "学习",
  "摄影",
  "生活",
];
type Asset = (typeof decorAssets)[number];
export type Theme = "system" | "light" | "dark";
export const supportedMusicPaths = [
  "/assets/audio/song0.mp3",
  "/assets/audio/song1.mp3",
  "/assets/audio/song2.mp3",
] as const;
type MusicPath = (typeof supportedMusicPaths)[number];
export interface ManagedTrack {
  title: string;
  author: string;
  cover: Asset;
  src: MusicPath;
  enabled: boolean;
}
export interface PortalSettings {
  siteName: string;
  shortName: string;
  origin: string;
  description: string;
  theme: Theme;
  logo: "leaf";
  favicon: "leaf" | "favicon-32" | "favicon-180" | "favicon-512";
  shareImage: Asset;
  icp: string;
  police: string;
  copyrightYear: number;
  search: boolean;
  sitemap: boolean;
  rss: boolean;
  maintenanceNotice: string;
  profile: {
    name: string;
    intro: string;
    about: string;
    illustration: Asset;
    github: string;
    contactUrl: string;
    showContact: boolean;
  };
  home: {
    greetings: [string, string, string, string];
    desktop: Asset;
    mobile: Asset;
    alternate: Asset;
    alternateFirst: boolean;
    featuredWorks: string[];
    recentBlogs: number;
    recentMoments: boolean;
    updates: number;
    tags: string[];
  };
  anniversary: {
    name: string;
    since: string;
    target: string;
    mode: "elapsed" | "countdown";
    public: boolean;
    showOnHome: boolean;
    demonstration: boolean;
    inclusive: boolean;
    figure: Asset;
    zone: string;
  };
  music: { mode: "sequential" | "shuffle" | "loop"; tracks: ManagedTrack[] };
}

export const portalDefaults: PortalSettings = {
  siteName: "个人门户",
  shortName: "duanfq",
  origin: "https://duanap.cn",
  description: "用代码和创意，做一些有趣的游戏与小作品。",
  theme: "system",
  logo: "leaf",
  favicon: "leaf",
  shareImage: "pet-wide",
  icp: "滇ICP备2023002747号-3",
  police: "滇公网安备53050202000823号",
  copyrightYear: 2026,
  search: true,
  sitemap: true,
  rss: false,
  maintenanceNotice: "",
  profile: {
    name: "duanfq",
    intro: "用代码和创意，做一些有趣的游戏与小作品。",
    about: "喜欢做能和朋友一起玩的游戏，\n也写一些让日常操作更顺手的小工具。",
    illustration: "desk",
    github: "https://github.com/duanap",
    contactUrl: "",
    showContact: false,
  },
  home: {
    greetings: [
      "Good Night 🌙",
      "Good Morning ☀️",
      "Good Afternoon ☀️",
      "Good Evening 🌙",
    ],
    desktop: "pet-wide",
    mobile: "pet-narrow",
    alternate: "desk",
    alternateFirst: false,
    featuredWorks: ["polytour", "hearts"],
    recentBlogs: 3,
    recentMoments: true,
    updates: 3,
    tags: favoritesDefault,
  },
  anniversary: {
    name: "我们相恋了",
    since: "2023-05-17",
    target: "",
    mode: "elapsed",
    public: false,
    showOnHome: true,
    demonstration: true,
    inclusive: true,
    figure: "pair",
    zone: "Asia/Shanghai",
  },
  music: {
    mode: "sequential",
    tracks: ["草地微风", "窗边小憩", "森林萤火"].map((title, index) => ({
      title,
      author: "duanfq",
      cover: "ocean",
      src: supportedMusicPaths[index],
      enabled: true,
    })),
  },
};

function shape(value: unknown, keys: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error("配置必须是对象");
  const actual = value as Record<string, unknown>;
  const expected = keys.split(" ").sort();
  if (Object.keys(actual).sort().join(" ") !== expected.join(" "))
    throw new Error("配置字段缺失或包含未定义字段");
  return actual;
}
function plain(value: unknown, limit: number, allowEmpty = false): string {
  if (
    typeof value !== "string" ||
    (!allowEmpty && !value.trim()) ||
    value.length > limit ||
    /[\u0000-\u0008\u000B\u000C\u000E-\u001F<>]/.test(value)
  )
    throw new Error("文本为空、超出长度或含不支持字符");
  return value.trim();
}
function exactly<T extends string>(value: unknown, allowed: readonly T[]): T {
  if (typeof value !== "string" || !allowed.includes(value as T))
    throw new Error("枚举值或素材不存在");
  return value as T;
}
function flag(value: unknown) {
  if (typeof value !== "boolean") throw new Error("开关值无效");
  return value;
}
function number(value: unknown, min: number, max: number) {
  if (
    typeof value !== "number" ||
    !Number.isInteger(value) ||
    value < min ||
    value > max
  )
    throw new Error("数值超出范围");
  return value;
}
function list<T>(
  value: unknown,
  minimum: number,
  maximum: number,
  as: (value: unknown) => T,
): T[] {
  if (!Array.isArray(value) || value.length < minimum || value.length > maximum)
    throw new Error("项目数量超出范围");
  return value.map(as);
}
function unique<T>(items: T[]) {
  if (new Set(items).size !== items.length)
    throw new Error("列表不能有重复项目");
  return items;
}
function date(value: unknown, mayEmpty = false) {
  const candidate = plain(value, 10, mayEmpty);
  if (!candidate && mayEmpty) return candidate;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(candidate)) throw new Error("日期格式无效");
  const parsed = new Date(candidate + "T00:00:00.000Z");
  if (
    !Number.isFinite(parsed.getTime()) ||
    parsed.toISOString().slice(0, 10) !== candidate
  )
    throw new Error("日期无效");
  return candidate;
}
function secureUrl(value: unknown, origin = false, mayEmpty = false) {
  const text = plain(value, 300, mayEmpty);
  if (!text && mayEmpty) return "";
  const u = new URL(text);
  if (
    u.protocol !== "https:" ||
    u.username ||
    u.password ||
    !u.hostname.includes(".") ||
    u.port ||
    (origin && (u.origin !== text || u.search || u.hash))
  )
    throw new Error("只能使用无凭据的 HTTPS 地址");
  return origin ? u.origin : u.href;
}
function asset(value: unknown) {
  return exactly(value, decorAssets);
}
function slug(value: unknown) {
  const v = plain(value, 96);
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(v)) throw new Error("作品标识无效");
  return v;
}

export function parsePortalSettings(raw: unknown): PortalSettings {
  const v = shape(
    raw,
    "siteName shortName origin description theme logo favicon shareImage icp police copyrightYear search sitemap rss maintenanceNotice profile home anniversary music",
  );
  const p = shape(
    v.profile,
    "name intro about illustration github contactUrl showContact",
  );
  const h = shape(
    v.home,
    "greetings desktop mobile alternate alternateFirst featuredWorks recentBlogs recentMoments updates tags",
  );
  const a = shape(
    v.anniversary,
    "name since target mode public showOnHome demonstration inclusive figure zone",
  );
  const m = shape(v.music, "mode tracks");
  const icp = plain(v.icp, 44, true),
    police = plain(v.police, 44, true);
  if (
    (icp && !/^[\p{Script=Han}]+ICP备\d+号(?:-\d+)?$/u.test(icp)) ||
    (police && !/^[\p{Script=Han}]+公网安备\d{14}号$/u.test(police))
  )
    throw new Error("备案号格式无效");
  const zone = plain(a.zone, 45);
  try {
    new Intl.DateTimeFormat("zh-CN", { timeZone: zone }).format(0);
  } catch {
    throw new Error("时区无效");
  }
  const tracks = list(m.tracks, 0, 3, (entry): ManagedTrack => {
    const t = shape(entry, "title author cover src enabled");
    return {
      title: plain(t.title, 80),
      author: plain(t.author, 80),
      cover: asset(t.cover),
      src: exactly(t.src, supportedMusicPaths),
      enabled: flag(t.enabled),
    };
  });
  unique(tracks.map((t) => t.src));
  const mode = exactly(a.mode, ["elapsed", "countdown"] as const);
  const demonstration = flag(a.demonstration),
    isPublic = flag(a.public);
  const since = date(a.since, !isPublic || mode === "countdown"),
    target = date(a.target, !isPublic || mode === "elapsed");
  if (isPublic && demonstration)
    throw new Error("演示纪念日不能发布成真实信息");
  const contactUrl = secureUrl(p.contactUrl, false, true),
    showContact = flag(p.showContact);
  if (showContact && !contactUrl)
    throw new Error("开启公开联系入口前必须提供地址");
  return {
    siteName: plain(v.siteName, 45),
    shortName: plain(v.shortName, 35),
    origin: secureUrl(v.origin, true),
    description: plain(v.description, 240),
    theme: exactly(v.theme, ["system", "light", "dark"] as const),
    logo: exactly(v.logo, ["leaf"] as const),
    favicon: exactly(v.favicon, [
      "leaf",
      "favicon-32",
      "favicon-180",
      "favicon-512",
    ] as const),
    shareImage: asset(v.shareImage),
    icp,
    police,
    copyrightYear: number(v.copyrightYear, 2000, 2100),
    search: flag(v.search),
    sitemap: flag(v.sitemap),
    rss: flag(v.rss),
    maintenanceNotice: plain(v.maintenanceNotice, 160, true),
    profile: {
      name: plain(p.name, 45),
      intro: plain(p.intro, 160),
      about: plain(p.about, 6000),
      illustration: asset(p.illustration),
      github: secureUrl(p.github),
      contactUrl,
      showContact,
    },
    home: {
      greetings: list(h.greetings, 4, 4, (g) =>
        plain(g, 55),
      ) as PortalSettings["home"]["greetings"],
      desktop: asset(h.desktop),
      mobile: asset(h.mobile),
      alternate: asset(h.alternate),
      alternateFirst: flag(h.alternateFirst),
      featuredWorks: unique(list(h.featuredWorks, 0, 6, slug)),
      recentBlogs: number(h.recentBlogs, 0, 10),
      recentMoments: flag(h.recentMoments),
      updates: number(h.updates, 0, 6),
      tags: unique(list(h.tags, 0, 18, (t) => plain(t, 24))),
    },
    anniversary: {
      name: plain(a.name, 45),
      since,
      target,
      mode,
      public: isPublic,
      showOnHome: flag(a.showOnHome),
      demonstration,
      inclusive: flag(a.inclusive),
      figure: asset(a.figure),
      zone,
    },
    music: {
      mode: exactly(m.mode, ["sequential", "shuffle", "loop"] as const),
      tracks,
    },
  };
}

export function publicSettings(input: PortalSettings): PortalSettings {
  const safe = structuredClone(input);
  if (!safe.profile.showContact) safe.profile.contactUrl = "";
  if (!safe.anniversary.public || safe.anniversary.demonstration) {
    safe.anniversary = {
      ...safe.anniversary,
      name: "纪念日",
      since: "",
      target: "",
      public: false,
      showOnHome: false,
    };
  }
  safe.music.tracks = safe.music.tracks.filter((song) => song.enabled);
  return safe;
}

export function calendarDifference(
  config: PortalSettings["anniversary"],
  now: number,
) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    timeZone: config.zone,
  }).formatToParts(new Date(now));
  const num = (kind: string) =>
    Number(parts.find((p) => p.type === kind)?.value);
  const today = Date.UTC(num("year"), num("month") - 1, num("day"));
  const target = Date.parse(
    (config.mode === "elapsed" ? config.since : config.target) +
      "T00:00:00.000Z",
  );
  const difference = Math.floor(
    (config.mode === "elapsed" ? today - target : target - today) / 86_400_000,
  );
  return Number.isFinite(difference)
    ? Math.max(0, difference + Number(config.inclusive))
    : 0;
}
