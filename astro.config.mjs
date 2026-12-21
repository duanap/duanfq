import { defineConfig } from "astro/config";
import react from "@astrojs/react";

export default defineConfig({
  integrations: [react()],
  output: "static",
  site: "https://duanap.cn",
  trailingSlash: "always",
  build: { inlineStylesheets: "never" },
  vite: { build: { cssMinify: false } },
});
