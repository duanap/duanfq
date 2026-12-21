# 作品与更新日志的隔离迁移验证

本切片把原有六个作品、十七条更新日志分开持久化。没有真实发布日期、版本号、正式发布标签的旧记录保留为空，不从技术导入时间推算。作品名、原有四张目录卡片、类别筛选、六个详情直达地址、原排序、画廊、原有数字日志定位均保留。未设置作品快照时继续使用原数据，保持现有桌面和手机界面。

## 用法

在已由门户后台初始化的本地隔离 SQLite 副本上运行。源、输出使用绝对路径，输出必须不存在；不要指向正式库、现用候选或网站目录。

~~~text
python -B scripts/works_publish.py migrate-authors --database /absolute/fixture.sqlite --out /absolute/works.sqlite
python -B scripts/works_publish.py export --database /absolute/works.sqlite --out /absolute/works.json
python -B scripts/works_publish.py build-candidate --database /absolute/works.sqlite --out /absolute/works-preview
~~~

- 迁移复制一致性 SQLite 快照，分为 project 与 project-changelog；两类记录分别拥有公开修订及发布历史。重复运行可识别未修改的种子项；遇独立编辑或下架记录立即停止并保留原库。
- 作品使用公开 slug，作者旧日志使用稳定 ID（如 polytour-update-1）。原 /works/polytour/?release=1 仍可展开原日志；首页使用稳定 ID（如 /works/polytour/?release=polytour-update-1），新增或重排时不会指向别条。已公开过的链接和作者旧锚点不可随编辑替换。
- 只从 published 读公开修订，结合已发布历史判断撤下内容，不从旧作者文件把作品或日志带回。隐藏作品关联的日志不入公开输出。发布数量、URL、画廊键和类型受限。无法对账或构建失败时不替换旧候选。
- 作品卡片、详情、首页作品和首页日志共用同一快照。启用 /works 目录可单独设置；前四个原有作品保持目录入口，另外两个保留直接访问及搜索。聚合列表按每条日志显式精选顺序生成，不重复维护首页副本。
- 后台有独立的作品与更新日志表单。可填写作品参数、画廊键、发布日期、SEO、首页精选、发布版本、排序及关联日志；无须手动写 JSON。已有引用的 ID 首次保存后锁定；底层沿用项目通用草稿、修订、撤下和定时发布。更新日志可用所属作品链接标识、版本号过滤及按发布日期排序，查询发生于 SQLite 分页之前。静态候选单独构建。
- 现有仓库单双主题资源按键选择，暂不接受任意图像 URL、外部抓取或未经验证的正式图床。Markdown 详情使用安全渲染；正文 HTML 不执行。未真实接触 GitHub Release、正式媒体、服务器或线上站点。

## 验收

在保留原工作树 Astro 静态基线（test-results/works-native-before）的前提下设定 PORTAL_TEST_NODE 指向所用 Node 可执行文件，执行 python -B tests/works-publish-e2e.py。

1. 默认 32 页 HTML + 站点地图与真实基线逐个一致，仅排除 CSS、JS 构建资源指纹。
2. 实际应用 SQLite 仓储导入 6 作品、17 日志；比对全部作品原顺序和画廊键、验证重复导入与原库不写。通过公开快照实际构建 Astro。
3. Chromium 回环实测作品列表和筛选、原日志数字锚、新稳定日志从首页跳转、缩略图及放大、作品可编辑参数、站点地图随下架变化、390px 单列且不横向溢出，以及字面 HTML 不执行。
4. 实际制造隔离 Astro 构建失败、验证旧候选的逐文件哈希不变。发布不安全 URL 被拒绝。下架后不会被作者文件复活。
5. 真机、全部严格视觉矩阵、正式媒体和正式部署不是本次验收项。

## 管理端补验

现有隔离 API/React 测试夹具上，pnpm --filter @duanfq/portal-admin build 后执行 python -B tests/works-admin-e2e.py。真实浏览器填写结构化项目和日志，自定义字段进入公库，草稿公共 404，实际 SQLite 过滤、排序及清除通过。

## 撤下后不残留静态正文

Astro 在把数据交给 Vite 之前，先把受管作品的旧作者稿、已撤下作品全组日志、受管独立日志从作者回退数据移除。浏览器模块不再直接导入原项目 JSON。仍公开且独立的老日志保留原数字锚点，不依赖当前排序。

执行 node --test tests/works-author-projection.test.mjs 验证构建期投影规则；作品 Chromium 复验还会遍历每个真实候选的 HTML、JS、JSON 和 XML，检查正例与撤下/替换的原作者独有文本，包含 JS Unicode 转义及 HTML 实体。源码仓库仍保留原始数据用于私有迁移和历史回溯；此项不代表删除已在外部缓存或下载的旧版本。
