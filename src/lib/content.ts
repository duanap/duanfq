import { hasManagedSite, managedSite } from "./published-site";
import type {
  BlogPost,
  LinkCategory,
  Moment,
  MusicTrack,
  NavigationItem,
  SiteConfig,
} from "../types/content";
import { selectPublishedMoments } from "./published-moments";
import { resolveWorks, workReleasePath } from "./published-works";
import linkGroupsJson from "../content/linkGroups.json";
import blogOrder from "../content/blogOrder.json";
import {
  markdownExcerpt,
  markdownSections,
  publishedManagedIds,
  validatedPosts,
} from "./published-blog";

declare const __PORTAL_BLOG_SNAPSHOT__: unknown;
declare const __PORTAL_MOMENTS_SNAPSHOT__: unknown;
declare const __PORTAL_MOMENTS_AUTHOR_ORDER__: string[];
declare const __PORTAL_MOMENTS_AUTHOR_FALLBACK__: Moment[];
declare const __PORTAL_WORKS_SNAPSHOT__: unknown;

const markdown = import.meta.glob<string>("../content/blog/*.md", {
  eager: true,
  query: "?raw",
  import: "default",
});
export const hasWorksSnapshot = __PORTAL_WORKS_SNAPSHOT__ != null;
const allProjects = resolveWorks(__PORTAL_WORKS_SNAPSHOT__);
export const momentsSnapshotEnabled = __PORTAL_MOMENTS_SNAPSHOT__ != null;
const allMoments: Moment[] = selectPublishedMoments(
  __PORTAL_MOMENTS_SNAPSHOT__,
  __PORTAL_MOMENTS_AUTHOR_FALLBACK__,
  __PORTAL_MOMENTS_AUTHOR_ORDER__,
);
const linkGroups: LinkCategory[] = linkGroupsJson;
interface Metadata {
  title: string;
  slug: string;
  description: string;
  publishedAt: string;
  category: BlogPost["category"];
  tags: string[];
  cover: string;
  featured: boolean;
  draft: boolean;
}

const authorArticles = blogOrder.map((id): BlogPost => {
  const source = markdown["../content/blog/" + id + ".md"];
  if (!source) throw new Error("缺少博客文章：" + id);
  const parsed = source
    .replace(/\r\n/g, "\n")
    .match(/^---\n([\s\S]+?)\n---\n([\s\S]*)$/);
  if (!parsed) throw new Error("博客元数据格式错误：" + id);
  const m: Metadata = JSON.parse(parsed[1]);
  if (m.slug !== id) throw new Error("博客 slug 与文件名不一致：" + id);
  const body = Array.from(
    parsed[2].matchAll(/^## ([^\n]+)\n\n([\s\S]*?)(?=\n## |$)/gm),
    ([, heading, text]): [string, string] => [heading, text.trim()],
  );
  return {
    id,
    title: m.title,
    date: m.publishedAt,
    tags: m.tags,
    category: m.category,
    cover: m.cover,
    body,
    featured: m.featured,
    draft: m.draft,
  };
});

export const authorPublishedIds = authorArticles
  .filter((post) => !post.draft)
  .map((post) => post.id);
const postsFromSnapshot = new Map(
  validatedPosts(__PORTAL_BLOG_SNAPSHOT__).map((entry): [string, BlogPost] => {
    const body = markdownSections(entry.markdown);
    if (body.length === 0)
      throw new Error("发布文章缺少 Markdown 段落：" + entry.id);
    return [
      entry.id,
      {
        id: entry.id,
        title: entry.title,
        date: entry.date,
        tags: entry.tags,
        category: entry.category,
        cover: entry.cover,
        body,
        featured: entry.featured,
        draft: false,
        snapshot: {
          description: entry.description,
          excerpt: markdownExcerpt(body[0][1]),
        },
      },
    ];
  }),
);
const managedIds = publishedManagedIds(__PORTAL_BLOG_SNAPSHOT__);
const allArticles = authorArticles
  .filter((post) => !managedIds.has(post.id) || postsFromSnapshot.has(post.id))
  .map((post) => {
    const replacement = postsFromSnapshot.get(post.id);
    if (!replacement) return post;
    postsFromSnapshot.delete(post.id);
    // 作者文件复制进候选库后，不以新的模板重画内容完全相同的旧文章。
    if (
      !post.draft &&
      post.title === replacement.title &&
      post.date === replacement.date &&
      post.category === replacement.category &&
      post.cover === replacement.cover &&
      post.featured === replacement.featured &&
      JSON.stringify(post.tags) === JSON.stringify(replacement.tags) &&
      JSON.stringify(post.body) === JSON.stringify(replacement.body)
    )
      return post;
    return replacement;
  })
  .concat([...postsFromSnapshot.values()]);

export const getProjects = () => allProjects;
export const getProjectBySlug = (slug: string) =>
  allProjects.find((p) => p.slug === slug);
export const getProjectChangelogs = (slug: string) =>
  getProjectBySlug(slug)?.changelog ?? [];
export const getRecentChangelogs = () =>
  allProjects
    .flatMap((work) =>
      work.changelog
        .filter((entry) => entry.homeOrder !== null)
        .map((entry) => ({
          ...entry,
          slug: work.slug,
          workName: work.name,
          artwork: work.homepageArt,
          path: workReleasePath(work.slug, entry.id),
        })),
    )
    .sort(
      (a, b) =>
        a.homeOrder! - b.homeOrder! ||
        a.sort - b.sort ||
        a.id.localeCompare(b.id, "en"),
    );
export const getHomeWorks = () =>
  allProjects
    .filter((p) => p.featuredOrder !== null)
    .sort(
      (a, b) =>
        a.featuredOrder! - b.featuredOrder! ||
        a.sort - b.sort ||
        a.slug.localeCompare(b.slug, "en"),
    );
export const getMoments = () => allMoments;
export const getBlogPosts = () => allArticles.filter((post) => !post.draft);
export const getBlogPostBySlug = (slug: string) =>
  getBlogPosts().find((post) => post.id === slug);
export const getFeaturedPosts = () =>
  getBlogPosts().filter((post) => post.featured);
export const getTags = () => [
  ...new Set([...getBlogPosts(), ...getMoments()].flatMap((item) => item.tags)),
];
export const getCategories = () => [
  ...new Set(getBlogPosts().map((post) => post.category)),
];
export const getLinks = () => linkGroups;
export const getFriendLinks = () =>
  linkGroups.find((group) => group.name === "友链")?.items ?? [];

export const articles = getBlogPosts();
export const moments = getMoments();
// 定稿标记仍由共享渲染器使用；所有内容只在 content 中维护。
export const projects = allProjects.map((p) => [
  p.name,
  p.summary,
  p.changelog[0]?.title ?? "",
  p.changelog[0]?.description ?? "",
  p.category,
]);
export const workNames = allProjects.map((p) => p.translatedName);
export const slugs = allProjects.map((p) => p.slug);
export const specs = allProjects.map((p) => p.specs);
export const galleries = allProjects.map((p) => p.gallery);
export const histories = allProjects.map((p) =>
  p.changelog.slice(1).map((entry) => [entry.title, entry.description]),
);
export const groups = linkGroups.map((group) => [
  group.name,
  group.items.map((item) => [item.name, item.description, item.host]),
]);
export const cats = articles.map((post) => post.category);
export const getHomePosts = () =>
  hasManagedSite
    ? [
        ...getFeaturedPosts(),
        ...getBlogPosts().filter((post) => !post.featured),
      ].slice(0, managedSite.home.recentBlogs)
    : getFeaturedPosts();
export const homePosts = getHomePosts().map((post) => [
  post.title,
  post.date.slice(5),
]);
export const inWork = (i: number) => "works/" + slugs[i];
export const blogPath = "activity/blog";
export const social = "activity/moments";

export const musicTracks: (MusicTrack & { author?: string; cover?: string })[] =
  hasManagedSite
    ? managedSite.music.tracks
    : ["草地微风", "窗边小调", "月下萤火"].map((title, i) => ({
        title,
        src: "/assets/audio/song" + i + ".mp3",
      }));
export const navigation: NavigationItem[] = [
  { label: "首页", route: "", icon: "home" },
  { label: "作品", route: "works", icon: "game" },
  { label: "动态", route: social, icon: "people" },
  { label: "好站", route: "links", icon: "book" },
  { label: "关于", route: "about", icon: "person" },
];

export const site: SiteConfig = {
  origin: managedSite.origin,
  profile: {
    name: managedSite.profile.name,
    description: managedSite.description,
  },
  anniversary: { since: managedSite.anniversary.since },
};

export const staticRoutes = [
  "",
  "works",
  ...slugs.map((slug) => "works/" + slug),
  social,
  ...moments.map((moment) => social + "/" + moment.id),
  blogPath,
  blogPath + "/archive",
  ...articles.map((post) => "blog/" + post.id),
  "links",
  "about",
];
