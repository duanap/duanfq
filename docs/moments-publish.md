# 朋友圈结构化迁移与静态发布

从 `src/content/moments.json` 迁移作者内容到**新的隔离数据库副本**，不覆盖源库，也不修改原作者文件。原 7 条动态保留链接 ID、相对顺序、日期、标签、照片顺序及默认首图；新动态按日期插入，同时不颠倒原动态的相对顺序。原型点赞数不进入迁移数据、公开快照、动态 API 或新候选页面。

## 隔离复跑

安装项目锁定依赖，以下路径都用绝对路径，输出必须不存在：

```text
python -B scripts/moments_publish.py migrate-authors --database /absolute/fixture.sqlite --out /absolute/migrated.sqlite
python -B scripts/moments_publish.py export --database /absolute/migrated.sqlite --out /absolute/moments.json
python -B scripts/moments_publish.py build-candidate --database /absolute/migrated.sqlite --out /absolute/moments-preview --with-blog --live-interactions
```

- 可独立只构建动态，也可用 `--with-blog` 包含博客公开快照。若管理员在两次读取之间同时发布不同内容，两类快照可能来自不同时间；跨内容全站发布时应先提供冻结的数据库检查点。
- `--live-interactions` 显式使用同源真实点赞、评论 API。首页的动态若未开启真实互动，不显示模拟点赞入口。无配置普通 Astro 构建继续使用原作者文件和原界面。
- 新动态正文按纯文本渲染，不执行其中的 HTML。可选 JSON 头部仅支持日期 `date`、标签 `tags`、照片 `photos` 和同一照片集合内的 `cover`，仅接受仓库现有公开浅深色素材键。未接入真实图床或上传端点。
- 仅导出当前已发布正文及历史已公开标识，不导出草稿文本、草稿 slug、审核记录或访客身份。下架后不回退原作者文本；原正文在构建段剔除，不进入新候选的浏览器模块。重复迁移时，若该旧链接已经下架或存在不同内容，则拒绝，不恢复旧内容。
- 分别对旧候选和新候选生成目录。旧修订下架请求失败不会切换目录；快照数据不合法也不会创建或覆盖候选。在隔离候选人工检查后，才可由既有发布流程决定是否激活。目前未接到正式发布 worker。

## 已设验收

- `python -B tests/test_moments_publish.py` 比对 7 条作者顺序、既有照片、封面、日期、零演示点赞、重复迁移、静态下架、旧 ID 固定和无效照片拒绝。
- `pnpm test` 校验原型回退、受管撤回、新旧动态日期顺序。
- `tests/moments-publish-e2e.py` 需要 `PORTAL_MOMENTS_BASELINE_DIST` 指向未改动组合提交 `89bc012` 的 Astro 基准；可通过 `PORTAL_TEST_NODE` 指定固定 Node 可执行文件。安装现有锁定 Playwright 后运行。测试使用独立端口、临时 SQLite 和真实 API/Chromium；不会访问真实图床、正式域名或生产数据。无配置 HTML 比对仅排除构建资源指纹，不代替 V1.4 严格截图验收。

本切片不包含结构化后台字段编辑器、定时触发静态发布或生产部署。
