# 隔离测试后台：持久短期 SQL 会话

`scripts/pg-migration/makers-stage-session-v1.sql` 是本机验过的候选，不是生产迁移。它要求既有隔离探针，使用 public 的两个专属表、RLS 和明确的 service_role 权限，不创建 schema，不切角色。禁止直接在生产库执行。真实隔离验证前仍须核对授权项目、目标数据库 ID 与后台绑定；探针不代替控制台核对。未知已存在结构不会被替换。

- 新签发：`portal_stage_admin_session_issue_v1(p_digest,p_csrf,p_now,p_expires_at)`。只存已生成的 SHA-256 摘要和验证用 CSRF，不存明文会话/口令；管理员在 SQL 固定为合成 ID 7600001。建议用服务端当前毫秒时间及 **15 分钟**，允许 10–30 分钟；严格边界还按数据库时间核验。重复摘要返回 false，不续期。
- 查询和撤销保留既有 `portal_admin_session_find_v1`/`portal_admin_session_revoke_v1` 合同，仅返回管理员 ID、过期毫秒文本和 CSRF；不返回摘要。已过期不返回；撤销已不存在也返回 true。
- `portal_stage_admin_login_admit_v1(p_now)`：用数据库时钟做单管理员、单分钟 5 次全局尝试。单行条件 upsert，超额 false，数据库异常不吞；服务端必须在核验口令前调用且错误时不放行。真实会话签发授权、重放防护和 Cookie 设置属于 HTTP 边界，不由本 SQL 提供。

设置 `PORTAL_PGLITE_MODULE` 并运行 `node --test tests/makers-stage-session-sql.test.mjs`。本机测试使用真实 PostgreSQL 引擎与现有 TypeScript 会话适配器；并非云端权限或多连接并发、真实网关的验证。
