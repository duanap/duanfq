# Makers 隔离后台合成写入包

这是一条专门的 **合成数据接口验收** 路径，不是正式后台，也不修改已有只读探针 Preview；专用测试项目为 `独立测试资源`。网页只显示验收标识，不提供真实管理数据。未配置时全部管理路由不可访问。

- 构建：使用仓库的 TypeScript 版本，执行 `node scripts/build-makers-stage-admin.mjs`。输出至独占临时目录，含平台入口、静态标识和五个依赖及一个业务模块；附逐文件 SHA-256，不包含 Git、真实内容、环境变量、凭据或数据库。普通正式站构建不调用此脚本。
- 平台：按 [Makers Node Functions 官方路由](https://makers.edgeone.link/document/node-functions) 使用 `cloud-functions/api/v1/admin/[[admin]].js`，辅助模块不导出路由入口。运行时为 Node 20.x。只允许测试预览的精确同源 HTTPS、以及现有 `DUANFQ_PG` 的**专用测试数据库**官方 HTTPS API；不读取通配 Host、请求指定的数据库名、跨域或重定向。
- 发布前：再确认准确 workspace、测试项目、专属测试数据库 ID、项目的 **Preview only** 部署和免费额度。不包含生产切换。需要先按 `docs/makers-stage-session-sql.md` 验证并应用该测试库的会话 RPC，然后核对匿名及普通角色仍拒绝、两份合成草稿未发布。一次短效合成凭据的摘要和最长 24 小时的硬截止只注入测试 Preview 服务端；实际验收缩短至所需窗口，不能使用账号/数据库真实密码或在构建包、Git、日志写入秘密。先核实 Preview 精确 Origin 能通过平台注入/绑定，**无法核实时不开启写入**。当前只有探针授权的真实云运行，不等同写入部署。
- 验收：先验证未授权与错误来源拦截，再登录取得 Secure/HttpOnly 15 分钟会话和 CSRF。访问 session 后分别经 HTTP 发布两个已批准的合成草稿；不得用托管 SQL 直接写来代替。验证幂等、撤销，再使用打包的严格 Astro 测试前台验证文章与动态。跑完关闭写入入口或等短效窗口失效。图床仍不写，真实手机验收另计。
- 已本地验证：本仓库 API 类型；登录、跨域、CSRF、撤销、固定 actor、仅两个草稿 ID、过期、存储失败共 3 个 HTTP 回归；会话 RLS 与限流共 2 个 PGlite 回归；官方 Node 20 原生产物 HTTPS 合约 1 项（只对合成 fetch，不是云验收）。
