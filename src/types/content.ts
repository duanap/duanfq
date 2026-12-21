export type ProjectCategory = "游戏开发" | "工具" | "前端";
export type BlogCategory = "设计" | "开发" | "随笔";
export type Tag = string;
export type ProjectGallery = string[];
export interface ProjectChangelog {
  title: string;
  description: string;
}
export interface Project {
  slug: string;
  name: string;
  translatedName: string;
  summary: string;
  category: ProjectCategory;
  gallery: ProjectGallery;
  specs: string[];
  changelog: ProjectChangelog[];
}
export interface BlogPost {
  id: string;
  title: string;
  date: string;
  tags: Tag[];
  category: BlogCategory;
  cover: string;
  body: [string, string][];
  featured: boolean;
  draft: boolean;
  snapshot?: { description: string; excerpt: string };
}
export interface Moment {
  id: string;
  title: string;
  date: string;
  text: string;
  tags: Tag[];
  photos: string[];
  cover?: string;
  likes: number;
}
export interface LinkItem {
  name: string;
  description: string;
  host: string;
}
export interface LinkCategory {
  name: string;
  items: LinkItem[];
}
export type FriendLink = LinkItem;
export interface MusicTrack {
  title: string;
  src: string;
}
export interface Anniversary {
  since: string;
}
export interface Profile {
  name: string;
  description: string;
}
export interface SiteConfig {
  origin: string;
  profile: Profile;
  anniversary: Anniversary;
}
export interface NavigationItem {
  label: string;
  route: string;
  icon: string;
}
export interface SearchResult {
  category: "作品" | "博客" | "朋友圈" | "好站";
  title: string;
  href: string;
}
