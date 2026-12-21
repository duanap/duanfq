import { defineConfig } from "vite";
export default defineConfig({
  base: "/admin/",
  server: {
    host: "127.0.0.1",
    port: 18461,
    strictPort: true,
    proxy: { "/api/v1": "http://127.0.0.1:18460" },
  },
  build: { sourcemap: false },
});
