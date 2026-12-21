# 云函数后台单篇发布合同

此切片只提供 Node Web Request 入口，不注册 EdgeOne 路由、不新增环境开关、不改现有 Fastify 或数据库。缺省未开启。隔离组合才可构造 `createCloudAdminPublishEntry({ enabled: true, session, publish })`；`session` 由 `createWebSessionGate` 检查线上同源 Origin、持久会话及 CSRF，真实请求只经服务端读取管理员身份。

只接受 `POST /api/v1/admin/content/:id/publish`、安全正整数 ID，以及不超过 1 KiB 的 JSON `{"revision":3}`。不得从浏览器、代理头、路径查询或正文接收管理员 ID、时刻。入口在验证通过后把 `{id, revision, administratorId, now}` 传给一次、且仅一次的 `publish` 仓库调用。时间为服务端毫秒。落地须由服务端组合一条经过授权的原子 RPC，不分开更新公开投影、发布记录或审计。已提交同修订返回 204，仓库对并行请求的幂等由已验原语承担；本入口不重试。登录撤销会拒绝后续调用，不保证中止已经通过校验并进入事务的正在处理请求。

| 仓库结果                   | HTTP                                    |
| -------------------------- | --------------------------------------- |
| `published` 或 `unchanged` | 204，无正文                             |
| `not_found`                | 404                                     |
| `conflict`                 | 409，要求客户端重新加载而不是服务端重试 |
| 未知结果、持久服务故障     | 503，通用错误，不含底层详情             |

测试以每例独立的临时 SQLite 保存合成会话，查询和撤销以不同连接读写；发布仓库用注入端口验证调用参数、拒绝路径和次数，不接触实际云账号、Cookie 或 SQL。另见 [发布原语演练](postgres-publish-rpc-rehearsal.md)：本切片没有给真实 EdgeOne 安装或授权 PostgreSQL SQL，没有验证真实云并发、登录签发、管理员账号或完整后台。
