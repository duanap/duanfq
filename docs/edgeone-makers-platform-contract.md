# EdgeOne Makers PostgreSQL 与云函数：能力核验及隔离方案

核对依据：2026-12-21 可访问的腾讯云/EdgeOne 官方文档、官方示例仓库及公开 npm 包元数据。**用户说明已有获批资格；这轮未登录云账号、读取已获批数据库、创建资源、绑定项目、调用控制面写接口或部署。** 下文区分文档能力、实际本机验证和未验事项。

## §6.3：数据库与平台限制

| 能力 | 确认的边界 |
| --- | --- |
| 数据库形态 | Makers 提供 HTTPS Data API，兼容 PostgREST 风格，只暴露 `public` 内的表和 SQL 函数。不提供传统 PostgreSQL TCP 连接；不能把 `pg`、直接 ORM、连接池或 `pg_dump` 当作目标服务的接入方式。 |
| 地域 | 数据库为广州、新加坡两种选择，创建后不支持改地域。免费 Cloud Functions 根据项目加速范围走默认广州或新加坡，不能任意改函数地域。主受众在中国大陆时，建议先验证广州/广州的延迟和保留方案；不是对该账号当前地域的判断。 |
| 免费和变更风险 | PostgreSQL 目前为 Beta，公布的免费版是工作空间最多 2 个库、每库 100 MB；达到容量变为只读。免费库连续 7 天无数据库请求会暂停，平台从备份重建的恢复需控制台操作；删除数据库后的数据不承诺恢复。未来收费和个人工作空间余量均未确认。 |
| 请求上限 | 托管 SQL 控制面执行 API 的默认频率为 20 次/秒；匿名、登录和服务端免费 Data API 语句超时分别为 3、8、30 秒，托管 SQL 语句超时 15 秒。控制台 SQL 编辑器 10,000 字符、返回前 200 行；控制台浏览分 50 行。未在当前公开文档找到 Data API 的账号总请求量、QPS 数值、行数上限或独立响应大小，不能沿用控制台或控制面数值。 |
| SQL 与迁移 | 托管 SQL 以所有者权限执行；控制台不支持顶层事务控制、`CREATE EXTENSION` 或 `COPY`。Data API 单次业务请求是单语句，多表操作折叠为一个受控 SQL RPC 单事务。官方示例以 `integrations.postgres.migrations` 指向 `db/migrations`；没有实测其迁移记录、并发锁、部分失败后的恢复及整体事务边界。独立预览先用幂等、小批 SQL 复核，再决定是否启用自动迁移。 |
| 配额分开看 | Cloud Functions 免费文档为 100 万次/月、500,000 GB-s/月、128 MB 代码包、6 MB 请求/响应，默认 30 秒、上限 120 秒；免费构建 500 次/月、并发 1、每次最多 20 分钟。以上不是 PostgreSQL Data API 的额度。套餐周期额度耗尽可能暂停相应能力，不预设自动升付费。 |
| 版本和协议 | 官方 `@edgeone/makers-pg` npm 0.0.2（MIT、要求 Node>=18、无运行依赖）；平台函数 Node.js 默认 v20，当前仓库 Fastify/SQLite 代码和发布 worker 不能为了云运行而整体强行移植。云函数只编译可运行的无状态业务子集。 |

依据：[数据库管理与限制](https://cloud.tencent.com.cn/document/product/1552/142057)、[快速开始](https://makers.edgeone.link/document/postgresql-quick-start)、[托管 SQL 控制面](https://pages.edgeone.ai/zh/document/api-86981)、[Cloud Functions](https://pages.edgeone.ai/document/cloud-functions)、[免费额度](https://pages.edgeone.ai/document/limits-and-quotas)、[免费版用量规则](https://pages.edgeone.ai/document/billing-free-plan)、[官方迁移示例配置](https://github.com/TencentEdgeOne/makers-pg-example/blob/main/edgeone.json)。

## §8：函数迁移、会话和调度

1. 维持同源路径 `/api/v1`，前台 Astro 静态输出、React 管理端和静态公开包不依赖数据库才能启动。不引入 Keystatic。单独以 Web `Request`/`Response` 的 Node Cloud Functions 适配器承接已拆的业务逻辑，禁止在云端启动常驻 Fastify、`node:sqlite`、本地发布目录指针或进程内计时。当前现有 Fastify/SQLite 保留为经测试退路，不默认双写或故障时无声写回旧库。
2. 互斥的写入步骤由数据库函数事务化：锁定当前发布修订、核对数据版本/幂等键、更新公开快照、登记审计和持久任务；外部部署调用不能在数据库事务里执行。任务由数据库持久化租约/状态领取，超时可见、条件更新防重复，不做盲目重试。只允许服务端调用受控 RPC；`private` 不对 Data API 可见。公开读路径只放行发布快照，授权和 RLS 分别核对。显式审查 RPC 的执行权限与固定对象引用，不依赖服务端行策略替代鉴权。
3. 项目绑定后要重新部署才能注入 `<前缀>_URL`、`<前缀>_PUBLISHABLE_KEY`、`<前缀>_SECRET_KEY`。服务端私钥对应 `service_role`，不受 RLS 约束；不得出现在 Astro 构建参数、浏览器、日志或包里。Makers 不提供本站用户注册/登录；保留单管理员及现有服务端密码哈希、持久会话、HttpOnly/Secure cookie、同源校验和 CSRF。若将来需要 Data API 用户级角色，官方短时用户令牌要求 UUID 的 `sub`，默认 1 小时、最高 24 小时；不把它作为管理会话撤销的替代品，不默认向浏览器发数据库令牌。
4. 官方 `schedules` 承认 cron 周期性触发，但同页既展示小时示例，又说明实际最小间隔一天；精度包含分钟字段不等于能每分钟跑。预览只规划明确时区 `Asia/Shanghai` 的日级运营任务，未验证来源签名/请求标记就不开放调度管理端点，也不把密钥写入 cron 配置。精准预约发布仍走现有隔离 worker 或以后授权且确证免费可用的独立调度。一组新预览里验证日级实际投递、鉴权防止外部点按、并发领取、重复保护、失败可见及时间精度，才可替换。
5. 交互暂不可用时保持已发布静态内容，展示评论/点赞失败或只读提示。SDK 0.0.2 自身不重试；应用读取错误时兼容官方 `RATE_LIMITED` 和本机实测无错误体 429 的 `RATE_LIMIT_EXCEEDED`，另外单独识别容量错误 `DATABASE_STORAGE_FULL`。

依据：[权限与安全](https://cloud.tencent.com.cn/document/product/1552/142056)、[SDK 参考](https://cloud.tencent.com.cn/document/product/1552/142055)、[Node Functions](https://pages.edgeone.ai/document/node-functions)、[定时任务](https://cloud.tencent.com.cn/document/product/1552/127389#schedules)。

## §12：备份、迁移可携带与恢复

- 保留并复用已经独立验证的 SQLite 一致性备份及绝不覆盖的恢复流程。官方免费库的休眠备份是平台恢复功能，不是随时下载的完整导出；未在该产品文档找到 PITR、跨地域复制、通用 `pg_dump`、自助全库快照导出或可选时间点恢复。其他腾讯云 PostgreSQL 实例的文档不适用于 Makers。
- 新增逻辑备份之后应分为两个授权不同的产物：**公开可携带内容包**仅包括当前已发布 Markdown、图床引用、清单和文件摘要；**受控数据库备份**含业务关系、版本与审计，记录 SQL 结构版本、迁移文件摘要、快照记录数及恢复验证结果。完整备份只通过已授权的独立私有存储加密保护，不能将管理密钥、活跃会话、恢复凭证或访客隐私塞进公开 Git/构建包。
- 业务导出使用稳定主键分页；多表一致性须在独立库实测单快照 RPC 或短时间停止写入后核对，不以多个漂移中的分表请求假冒一致备份。Data API 无法直接读 `private`；需要导出的后台私有表由最小权限的认证控制面小批读取或经独立审查的专用流程处理，不能开放为常规公开视图。浏览器页面上线的只读快照不是数据库备份。
- 恢复只进通过明确授权的空隔离库：重放已验证迁移 → 幂等导入 → 比对数量、关系、可见性、引用完整性 → 核对新建草稿、审核、互动和静态构建 → 并记录实际 RTO/RPO。仅确认了文档与本地协议，本阶段没有云端备份或恢复成效可报告。

## §13：最小隔离部署检查表

1. 首先本机冻结并校验默认静态包、数据库迁移、前台公开 API 合同和现有备份，无需云资源。当前提交提供本机 SDK 回环合同，不会运行外部命令。每条视觉门禁继续执行。
2. 经授权后才选择独立 `duanfq-staging` 项目、该项目唯一的 `duanfq_staging` 数据库、`DUANFQ_PG` 前缀，不查看或挪用现有库，也绝不借用图床数据库/KV。先核实用户实际额度和地区，避免 Preview 因同项目变量继承连接正式库。选择不可预先确定的名字和地域，且禁止提前启用自动迁移。
3. 后续隔离脚手架只需 `cloud-functions/api/v1/.../*.js` 的服务端入口和固定版本 SDK；首个 GET 只读合成的数据或只读 RPC，绑定缺失失败关闭，返回固定健康状态并仅记录脱敏诊断。固定版本不可写成兼容所有平台，部署后记录真实 Node 版本、冷启动、并发、大小及限流证据。最初不绑定任何正式域名、自动钩子或线上数据。
4. EdgeOne 提供 Git 触发、手动部署、部署钩子和 Preview；钩子 URL 本身是凭据。正式触发必须审批后只由后台与经过验证的构建服务执行，候选健康不好保留原件。官方生产回滚仅可切换历史成功的 Production 记录；它不恢复数据库、定时调度状态或历史 CDN 缓存。正式切换前做向后兼容迁移及快照校验；最终回滚应选择已验证摘要的上一产物，不改库结构来掩盖失败。

依据：[触发部署](https://cloud.tencent.com/document/product/1552/127395)、[Preview](https://pages.edgeone.ai/resources/pages-new-feature-preview-deployments)、[生产回滚 API](https://cloud.tencent.com/document/api/1847/141598)。

## 本机已经验证、仍未验证

- 本机 Windows 使用与官方默认函数同大版本的 Node 20.20.2 便携二进制。公开 SDK 包与 Node 便携 npm 包均对比 npm registry SHA-512；SDK ESM 文件另固定 SHA-256。不运行任何包的安装脚本，不加入生产依赖锁。
- `tests/edgeone-makers-sdk-contract.mjs` 硬限制 HTTP 回环。真实 npm 客户端的 GET 范围分页、只读 RPC、非公开模式/无筛选写入的本机拦截、429/503 错误与无自动重试四项均通过。模拟响应不是云 DB 权限或 SQL 执行的证据。
- 未验证：此账号配额、地区、真实 SDK 鉴权/绑定、匿名/RLS/角色、Data API 行数和频率、迁移执行及回退、原生调度最小间隔和可信来源、Node 运行时补丁、真实冷启动/函数、实际备份导出/导入、预览或回滚。不要将这些写成已验或用测试账号之外的资源自行试错。
- 独立复跑方式：从公开 npm 获取定版包，在临时目录只解包。令 `PORTAL_MAKERS_PG_PACKAGE` 指向已核验的 `package` 目录，再执行 `node --test tests/edgeone-makers-sdk-contract.mjs`。测试不接受真实数据库 URL 或真实私钥。
