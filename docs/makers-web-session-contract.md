# Makers 无状态后台会话存储合同

模块默认关闭。明确开启时，将服务端已认证的 Makers SDK 注入 `createMakersWebSessions({ client, enabled: true })`，再接入原 `createWebSessionGate` 的 `sessions`。没有进程内会话缓存，不改变登录签发、Fastify、本地 SQLite 或任何部署配置。浏览器 Cookie 原值不传给数据 API，只发送已按既有方案计算的 SHA-256 摘要。

- 读取只调用一次预留 RPC `portal_admin_session_find_v1(p_digest, p_now)`。未来 SQL 必须按唯一摘要和服务端毫秒时刻过滤，并严格只投影 `administrator_id`（十进制字符串）、`csrf`、`expires_at`（十进制毫秒字符串）。SDK 数组应为零行或一行；过期视为未登录，多行、额外字段、越界数值或错误均不可用。
- 撤销只调用一次预留 RPC `portal_admin_session_revoke_v1(p_digest)`。SQL 事务持久删除或确定记录已经不存在后须返回布尔真，SDK 0.0.2 将其包装成 `[true]`。其他任何响应均拒绝，门禁不给浏览器清 Cookie 的成功响应。不重复读回、不重试。
- 无真实 SQL 或平台暴露、授权、账号验证。实际接入前要在授权隔离项验证角色只能调用所需 RPC、未授权角色不可读写、撤销事务、平台真实 cookie/proxy、跨进程即时撤销和实例故障。避免在日志输出摘要、CSRF、Cookie、服务端密钥或 RPC 正文。

`node --test apps/api/src/makers-web-session.test.ts` 使用合成凭证与注入 SDK 响应，覆盖真实 WebSessionGate 的注销执行路径，不连公网、数据库或新建云资源。
