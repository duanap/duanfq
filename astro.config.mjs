import { defineConfig } from "astro/config";
import react from "@astrojs/react";
import { readFileSync, statSync } from "node:fs";
import { isAbsolute } from "node:path";

function readBlogSnapshot() {
  const file = process.env.PORTAL_BLOG_SNAPSHOT;
  if (file == null) return null;
  if (
    !isAbsolute(file) ||
    !statSync(file).isFile() ||
    statSync(file).size > 2 * 1024 * 1024
  ) {
    throw new Error("只能使用体积受限的本地博客快照文件");
  }
  return JSON.parse(readFileSync(file, "utf-8"));
}

const blogSnapshot = readBlogSnapshot();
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
    },
  },
});
