import { defineConfig } from "astro/config";
import react from "@astrojs/react";
import { readFileSync, statSync } from "node:fs";
import { isAbsolute } from "node:path";

function readSnapshot(file, name) {
  if (file == null) return null;
  if (
    !isAbsolute(file) ||
    !statSync(file).isFile() ||
    statSync(file).size > 2 * 1024 * 1024
  ) {
    throw new Error("只能使用体积受限的本地" + name + "快照文件");
  }
  return JSON.parse(readFileSync(file, "utf-8"));
}

function readSiteSnapshot() {
  const file = process.env.PORTAL_SITE_SNAPSHOT;
  if (file == null) return null;
  if (
    !isAbsolute(file) ||
    !statSync(file).isFile() ||
    statSync(file).size > 64 * 1024
  )
    throw new Error("只能使用体积受限的本地站点设置快照");
  return JSON.parse(readFileSync(file, "utf-8"));
}
const siteSnapshot = readSiteSnapshot();
const blogSnapshot = readSnapshot(process.env.PORTAL_BLOG_SNAPSHOT, "博客");
const momentsSnapshot = readSnapshot(
  process.env.PORTAL_MOMENTS_SNAPSHOT,
  "朋友圈",
);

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

export default defineConfig({
  integrations: [react()],
  output: "static",
  site: "https://duanap.cn",
  trailingSlash: "always",
  build: { inlineStylesheets: "never" },
  vite: {
    build: { cssMinify: false },
    define: {
      __PORTAL_BLOG_SNAPSHOT__: JSON.stringify(blogSnapshot),
      __PORTAL_SITE_SNAPSHOT__: JSON.stringify(siteSnapshot),
      __PORTAL_MOMENTS_SNAPSHOT__: JSON.stringify(momentsSnapshot),
      __PORTAL_MOMENTS_AUTHOR_ORDER__: JSON.stringify(
        authorMoments.map((entry) => entry.id),
      ),
      __PORTAL_MOMENTS_AUTHOR_FALLBACK__: JSON.stringify(fallbackMoments),
    },
  },
});
