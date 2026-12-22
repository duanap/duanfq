import { defineConfig } from "astro/config";
import react from "@astrojs/react";
import { readFileSync } from "node:fs";
import { worksAuthorProjection } from "./scripts/works-author-projection.mjs";
import { projectAuthorBlog } from "./scripts/blog-author-projection.mjs";

import {
  readBuildSnapshots,
  forbidProductionAuthorFallback,
} from "./scripts/release-snapshots.mjs";

const {
  mode,
  content: {
    site: siteSnapshot,
    blog: blogSnapshot,
    moments: momentsSnapshot,
    works: worksSnapshot,
  },
} = readBuildSnapshots(process.env);

// 构建端去掉数据库已管理的旧正文，连浏览器脚本也不携带撤回的作者内容。
const authorMoments = JSON.parse(
  readFileSync(new URL("./src/content/moments.json", import.meta.url), "utf-8"),
);
if (momentsSnapshot && !Array.isArray(momentsSnapshot.managed)) {
  throw new Error("朋友圈受管标识清单不合法");
}
const managedMomentIds = new Set(momentsSnapshot?.managed);
const fallbackMoments = authorMoments.filter(
  (entry) => !managedMomentIds.has(entry.id),
);
const worksAuthors = worksAuthorProjection(
  JSON.parse(
    readFileSync(
      new URL("./src/content/projects.json", import.meta.url),
      "utf8",
    ),
  ),
  worksSnapshot,
);
const authorBlog = projectAuthorBlog(
  new URL("./src/content/", import.meta.url),
  blogSnapshot,
);

forbidProductionAuthorFallback(mode, {
  blog: authorBlog,
  moments: fallbackMoments,
  works: worksAuthors,
});

export default defineConfig({
  integrations: [react()],
  output: "static",
  site: siteSnapshot?.settings?.origin ?? "https://duanap.cn",
  trailingSlash: "always",
  build: { inlineStylesheets: "never" },
  vite: {
    build: { cssMinify: false },
    define: {
      __PORTAL_PREVIEW_IMGBED_ORIGIN__: JSON.stringify(
        process.env.PORTAL_PREVIEW_IMGBED_ORIGIN ?? null,
      ),
      __PORTAL_BLOG_SNAPSHOT__: JSON.stringify(blogSnapshot),
      __PORTAL_SITE_SNAPSHOT__: JSON.stringify(siteSnapshot),
      __PORTAL_WORKS_SNAPSHOT__: JSON.stringify(worksSnapshot),
      __PORTAL_MOMENTS_SNAPSHOT__: JSON.stringify(momentsSnapshot),
      __PORTAL_MOMENTS_AUTHOR_ORDER__: JSON.stringify(
        authorMoments.map((entry) => entry.id),
      ),
      __PORTAL_MOMENTS_AUTHOR_FALLBACK__: JSON.stringify(fallbackMoments),
      __PORTAL_WORKS_AUTHORS__: JSON.stringify(worksAuthors),
      __PORTAL_BLOG_AUTHORS__: JSON.stringify(authorBlog),
    },
  },
});
