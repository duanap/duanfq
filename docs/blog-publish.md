# V1.7 博客发布联调切片

本切片在独立候选上联调博客，不改变正式域名、运行目录、数据库或现有作者文件。后续完整发布任务需要显式授权和独立验收。

## 本机演练命令

先使用项目唯一锁文件安装依赖。下列示例中的数据库必须是可以丢弃的开发数据库；三个输出路径必须尚不存在，父目录已经建好。工作树内仅允许把候选输出放到 `test-results` 下。

```text
python -B scripts/blog_publish.py migrate-authors --database /absolute/fixture.sqlite --out /absolute/migrated.sqlite
python -B scripts/blog_publish.py export --database /absolute/migrated.sqlite --out /absolute/blog.json
python -B scripts/blog_publish.py build-candidate --database /absolute/migrated.sqlite --out /absolute/blog-preview
```

- `migrate-authors` 使用 SQLite 在线备份 API 只读打开输入，先复制到独立库，再以事务写入原有作者 Markdown；冲突停止，不覆盖原文章或目标文件。完全相同且已迁移的原始稿可重用。原文章 slug、分类、日期、标签、封面、顺序保持，无草稿者才进入公开快照。
- `export` 只读 `published` 的博客内容及曾公开成功的修订标识，不读取编辑中的草稿正文。公开历史用于在下架时阻止旧作者文件重新出现；不能在后台悄悄重写已公开链接标识。如果确实要迁移旧链接，需要单独设计重定向。
- `build-candidate` 锁住本机同名新目标，临时生成可重复的公开快照、构建真实 Astro 目录，并检查应有路由；只有实际构建成功才产生新目录。默认构建无快照而沿用现有内容。任何失败不写现有候选或根目录 `dist`，不实施服务器发布或切换。
- 已迁移未修改的旧文章沿用原模板；已更新的文章或新增文章使用安全 Markdown。目录级别 `##`、段落、强调、无序列表及 fenced code 已实现；原生 HTML、Markdown 外部链接和图片本身不激活，本切片不提供完整 Markdown 组件体系。标题、标签、归档、目录、搜索结果均作为文字处理。
- 没有专用元数据编辑器时，后台已发布的 Markdown 可用 JSON 对象形式的 front matter（分隔线 `---`），支持 `category`、`publishedAt`、`tags`、`cover`、`featured`、`description`；没有头部则落在“随笔”。正文必须有实际可读内容；`cover` 只能引用仓库已有安全浅深主题资源或公共资源键。
- SQLite v1–v4 的博客相关列需匹配当前定义；实测 v1 与 v4。测试数据库、候选源快照、凭据、构建日志和临时文件不进入交付候选。后台“发布”目前保存数据库快照，未自动触发正式构建或上线。

## 验收证据

1. `python -B tests/test_blog_publish.py`：六项通过，覆盖仅导出已发布修订、原有文章迁移、草稿冲突拒绝、链接稳定、下架不复活及无效元数据拒绝。
2. `tests/blog-publish-e2e.py`：真实 SQLite 存储、Astro、静态 HTTP、静音 Chromium。无快照时与 `af19357` 的 32 页 HTML 和 Sitemap 对照一致，仅排除编译资源指纹；这不是对严格截图门禁的替代。
3. 从隔离库与 11 篇作者文件生成 33 页候选，验证首页精选点击、已发布链接刷新、目录、列表、强调、代码块、标题/标签按文本渲染、搜索、归档、标签筛选；草稿静态路径 404 且不出现在 Sitemap。
4. 撤回已迁移的 `home-design` 后，新候选移除了对应旧路由，编辑侧新标识未被发布。用只有标题而无有效段落的样本触发真实 Astro 失败，失败目录没有创建，已成功候选的整树哈希保持不变。

复跑需从 `af19357` 另建锁定依赖的静态基准，设置其绝对输出 `PORTAL_BLOG_BASELINE_DIST`，项目 Node 命令可用 `PORTAL_TEST_NODE` 指定，安装已锁定 Playwright 后执行 `python -B tests/blog-publish-e2e.py`。不访问正式 URL；回环端口动态分配。

## 还未覆盖

这份证据不包括全部后台内容类型、后台字段编辑器、独立媒体备源、真实站点动态互动、自动把定时发布推到生产、RSS 变更或完整移动端视觉回归；按后续联调记录继续验证。未推送，未切换生产。
