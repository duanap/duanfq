# SQLite v5 → PostgreSQL 数据迁移演练

本地第二阶段第一切片，不连接 EdgeOne、不需要 Docker、不会启动现有数据库。用 PGlite 官方 PostgreSQL WASM 引擎执行真实 SQL；不是 SQLite 模拟，也**不等于已通过 EdgeOne 托管验证**。辅助工具和测试不改变站点现有 API、运行配置、SQLite 或 GitHub 工作流。

## 契约与顺序

`duanfq.sqlite-v5.portable/1`：源 `user_version=5`，单一只读事务内读取已提交 WAL；先通过完整性和外键检查，不自动升级、checkpoint 或修改源库。布局按静态白名单固定 16 表，以依赖顺序写入：管理员身份、文档及修订、当前公开投影及发布事件、审计、互动政策与关闭记录、评论/点赞/友链、媒体元数据、定时作业、站点设置历史和指针。每表按规范主键排好，显式记录行数和按 UTF‑8 JSON 计算的 SHA‑256；清单总哈希包括格式和 SQLite schema 版本。数值以规范十进制文本带旧主键、可空值和 UTC 毫秒，避开 JavaScript 安全整数范围和时区转换。重复/篡改/类型不符/未知格式均停止；目标读回重做逐表校验。

迁移包含旧 slug、修订、审核/撤回状态、独立公开表和到期作业，但**不会执行排程、发布或重新发通知**。不带管理员密码哈希、不带登录会话、CSRF 或服务密钥；真实迁移前应另行配置新的管理员认证并使旧会话失效，确认审计身份映射。同源访客假名摘要和评论联系方式随各表搬移，故完整快照属私有数据：不要提交 Git、发送到日志、静态资产或公开存储。若生产生成点赞摘要的策略/密钥不同，应单独验证旧访客重连后是否仍可取消点赞。此切片只搬媒体数据库记录，图片文件/对象备份的哈希核验另做。

## 原子性、幂等、回滚

版本锁和演练命名空间 `portal_migration_v1` 使用同一事务；schema、表、数据和回执同步提交。检查非即时父评论外键、历史修订关联以及公开数据未来自软删除文档；失败时不留下演练 schema。写入采用固定标识符与绑定参数。已存在同名且无正确回执会拒绝；同一清单只核验/返回 unchanged，不重复写；目标漂移、不同快照均拒绝覆盖。和应用适配器的正式表/认证模式暂不绑定，不能把本演练 schema 当生产业务库。

演练可直接关闭本地临时引擎并从原 SQLite 重新生成；正式切换前必须另验冻结写入窗口、私有同版本 SQLite 备份与恢复、目标最少权限、身份和媒体映射、真正的托管数据库原子迁移/回读、发布排程与会话隔离。真实托管实现需在单次事务/RPC 内完成，不允许用多次独立 HTTP 请求模拟事务。不允许根据此演练开启双写，或 PostgreSQL 故障时悄悄改写旧 SQLite。

## 本地运行

1. 使用固定 npm 包 [PGlite 0.6.3](https://registry.npmjs.org/@electric-sql/pglite/-/pglite-0.6.3.tgz)，核对 SHA‑512：`iTCYXXUbH81ZxLZ2A79/pOSpVfPlP2lzxmWSCKTfvI6C6MoXuouHPl/PJwSPbvdq9YzJX+Vqp0SmsmykrUAYOQ==`（Base64）。仅解压到忽略目录，项目未新增生产依赖。参见 [PGlite 官方说明](https://pglite.dev/docs/about)。
2. 用 Node.js 22.23.4 或支持 TypeScript stripping 的新版本，将 `PORTAL_PGLITE_MODULE` 指向本机解包后 `package/dist/index.js`，运行 `node --test tests/pg-migration.test.mjs`。测试不读取 SQLite/PG URL、密钥或用户数据库配置，自行创建合成 SQLite 和内存 PostgreSQL，运行完自动关闭。
3. 保留本地通过与托管验收的分界。EdgeOne 网络、身份权限/RLS、SQL/RPC 接入限制、延时/容量、大仓迁移、定时作业和备份恢复没有通过本项验证。
