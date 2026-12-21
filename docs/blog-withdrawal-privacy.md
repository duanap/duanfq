# 博客撤回的静态包正文防护

在 `89bc012` 上用真实 v4 SQLite 创建独立候选：将 11 篇作者文件迁移，仅撤回 `home-design`，重新构建。旧文章路由和 Sitemap 正常移除，但原 `import.meta.glob(...?raw)` 仍把旧正文打进了 `_astro/PortalLayout.astro_astro_type_script_index_0_lang.*.js`。文章下架不能只核对浏览器路由，还要扫可交付包。

现由构建端读取作者文件。凡数据库已接管的 slug（包括撤回的旧文章），不再将旧 Markdown 投影进客户端入口；当前公开内容仍来自数据库公开快照。保留作者已公开标识提供 Astro 的内部内容集校验，并保留 `blogOrder` 规定的相对顺序。未配置快照依然使用原有公开作者稿；只有浏览未修改的已迁移稿才走原来的渲染样式。该防护不删除数据库中的管理历史，也不能清理过去已离线保存或 CDN 已缓存的对外旧包。

隔离回归：使用锁定 Node（可设置 `PORTAL_TEST_NODE`）执行 `python -B tests/blog-withdrawn-static.py`。如设置 `PORTAL_BLOG_PRIVACY_BASELINE_DIST` 为 `89bc012` 独立构建目录，也会比较无快照的全部 HTML 和 Sitemap，仅忽略构建资源指纹。扫描包含 HTML、JS、MJS、JSON、XML 与 map，校验目标正文 UTF-8 和 JSON 转义两种表示。此处没有生产切换或修改 CDN 缓存。
