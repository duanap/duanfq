# Cloud Functions Web Request 会话合同

八阶段中的离线窄切片，以 `171b2e1` 为起点。旧 Fastify 登录、密码校验、登录限流和 SQLite 部署入口维持不变。这一提交不部署 Cloud Functions、不访问真实帐号、真实库或正式数据，不打标签、不改生产域名。

## 接口

`apps/api/src/web-session.ts` 导出 `createWebSessionGate({ origin, sessions, now?, allowLocalHttp? })`：

- `handle(Request)` 处理 `GET /api/v1/admin/session` 和 `POST /api/v1/admin/logout`。会话查询沿用 `{data:{csrf}}`；不得返回原始 Cookie、其摘要、管理员 ID、数据库信息或错误细节。
- `authorizeMutation(Request)` 用于已校验路由的业务写请求，只返回 `{administratorId}`，不提前读取业务 body。允许的写方法为 POST、PUT、PATCH、DELETE；不承诺已开始执行的操作可被随后退出取消。要求撤销与敏感写严格串行的功能，业务事务应再核对会话或执行租约。
- `sessions.findActive(digest, now)` 实现方必须从权威持久存储查询未过期会话，返回 `{administratorId,csrf,expiresAt}` 或 null。时刻用毫秒、管理员标识为现有 API 的安全整数。门禁还会在查询完成后复核过期，不能用跨请求缓存跳过查询。
- `sessions.revoke(digest)` 只在持久撤销完成（或该记录已经撤销）后 resolve。若数据库不可达，返回通用 503，不误报退出、也不清 Cookie。可复用现有会话格式，但真实 PostgreSQL 存储适配、竞争写事务、恢复和在线验收仍未做。
- 不复制 scrypt 或会话密码学。仅调用现有 `auth.ts` 的摘要索引和常量时间 CSRF 比较；本地测试生成虚构会话。当前 Cookie 值保持现有 Base64URL 格式，歧义或重复 Cookie 不作宽松接受。

## 来源和浏览器

- 必须显式配置规范 HTTPS Origin；只有显式授权的 localhost / 127.0.0.1 / [::1] 允许 HTTP 调试。写操作精确匹配 Origin，不信任客户端转发的 Host。若浏览器提供 Fetch Metadata，则接受 same-origin；GET 兼容不发 Origin 的同源读取，不开放跨域凭据。
- 生产保留 `__Host-portal_session` 在 HttpOnly/Secure/SameSite=Strict Cookie 中；不创建 JS 可见的会话 Cookie 或本地存储副本。退出响应只过期该 Cookie，路径为根且没有 Domain 属性。CSRF 值仅由同源已认证 GET 提供，前端放请求头，不用作 Cookie。
- 所有响应禁止共享缓存，未添加 CORS 响应。平台预览须核对实际 Request URL 的规范 Origin、代理和 CDN 的缓存规则、默认域名及文件分流，禁止用宽松 CORS、缓存旁路 Cookie 或弱化来源检查来排查上线问题。

## 本机证据与复跑

Windows 离线编译后，用已单独核验的便携 Node 20.20.2 运行原生 Web Request/Response。注入的测试持久层由 Python 标准库 SQLite 写入独立临时文件，每次查询/撤销使用独立进程与连接，不接触现有应用数据库。六组断言均过：旧同源协议、严格来源/Fetch Metadata/重复 Cookie、CSRF 与正文可复用性、跨实例持久撤销、超时及故障失败关闭、显式回环调试隔离。

从仓库根目录安装锁定依赖后，用 Node 20 将 `apps/api/src/auth.ts` 和 `apps/api/src/web-session.ts` 编译为 NodeNext/ES2022 ESM（TypeScript 参数 `--rewriteRelativeImportExtensions`、`--typeRoots apps/api/node_modules/@types`、`--outDir test-results/web-session-node20`）。将 `PORTAL_WEB_SESSION_JS` 指向该绝对目录，再执行 `node --test tests/web-session-contract.mjs`。如需选择 Python，用 `PORTAL_TEST_PYTHON` 指定；没有外部网络服务。

这只是平台迁移候选模块。真实 Cloud Functions 运行、正式登录与浏览器 Cookie 发放、PostgreSQL/RLS、数据库会话审计、逐设备管理和退出、管理员恢复以及正式切流均未验证，不应将本机合同写成云端验收。
