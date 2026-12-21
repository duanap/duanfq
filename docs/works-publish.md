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
- 后台当前使用已有的作品/更新日志草稿工作流。作品标题字段是中文/展示名称，正文存结构化 JSON（其规范由 scripts/works_publish.py 的字段列表约束）；日志的后台标题字段是更新标题。通用后台的草稿、修订、撤下和定时发布继续可用，静态候选单独构建。
- 现有仓库单双主题资源按键选择，暂不接受任意图像 URL、外部抓取或未经验证的正式图床。Markdown 详情使用安全渲染；正文 HTML 不执行。未真实接触 GitHub Release、正式媒体、服务器或线上站点。

## 验收

在保留原工作树 Astro 静态基线（test-results/works-native-before）的前提下设定 PORTAL_TEST_NODE 指向所用 Node 可执行文件，执行 python -B tests/works-publish-e2e.py。

1. 默认 32 页 HTML + 站点地图与真实基线逐个一致，仅排除 CSS、JS 构建资源指纹。
2. 实际应用 SQLite 仓储导入 6 作品、17 日志；比对全部作品原顺序和画廊键、验证重复导入与原库不写。通过公开快照实际构建 Astro。
3. Chromium 回环实测作品列表和筛选、原日志数字锚、新稳定日志从首页跳转、缩略图及放大、作品可编辑参数、站点地图随下架变化、390px 单列且不横向溢出，以及字面 HTML 不执行。
4. 实际制造隔离 Astro 构建失败、验证旧候选的逐文件哈希不变。发布不安全 URL 被拒绝。下架后不会被作者文件复活。
5. 真机、全部严格视觉矩阵、正式媒体和正式部署不是本次验收项。
