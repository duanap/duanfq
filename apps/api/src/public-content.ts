export const kinds = [
  "post",
  "moment",
  "project",
  "project-changelog",
  "tag",
  "category",
  "link",
  "link-category",
  "media",
  "music",
  "anniversary",
  "home",
  "profile",
  "site",
] as const;
export type Kind = (typeof kinds)[number];

export interface ContentInput {
  kind: Kind;
  slug: string;
  title: string;
  markdown: string;
}

export interface PublicEntry extends ContentInput {
  id: number;
  revision: number;
  publishedAt: number;
}

type ReadResult<T> = T | Promise<T>;

// 输入只作用于已发布的独立投影，不能用草稿表作后备。
export interface PublicContentSource {
  publicList(
    kind: Kind,
    limit: number,
    offset: number,
  ): ReadResult<PublicEntry[]>;
  publicDetail(
    kind: Kind,
    slug: string,
  ): ReadResult<PublicEntry | null | undefined>;
}

export type PublicPage = { kind: Kind; page?: number; limit?: number };

export const publicRules = {
  slug: "^[a-z0-9]+(?:-[a-z0-9]+)*$",
  maxSlug: 96,
  maxPage: 10_000,
  maxLimit: 50,
} as const;

function publicShape(row: PublicEntry): PublicEntry {
  const { id, kind, slug, title, markdown, revision, publishedAt } = row;
  return { id, kind, slug, title, markdown, revision, publishedAt };
}

export function publicContent(source: PublicContentSource) {
  return {
    async list({ kind, page = 1, limit = 20 }: PublicPage) {
      const rows = await source.publicList(kind, limit + 1, (page - 1) * limit);
      return {
        data: rows.slice(0, limit).map(publicShape),
        pagination: { page, limit, hasMore: rows.length > limit },
      };
    },
    async detail(kind: Kind, slug: string) {
      const row = await source.publicDetail(kind, slug);
      return row ? { data: publicShape(row) } : undefined;
    },
  };
}
