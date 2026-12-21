# Makers 后台发布仓库桥接合同

默认关闭，仅用于已获准的隔离组合。服务端可把 `createMakersPublishRepository({ client, enabled: true })` 注入 [单篇发布门禁](cloud-admin-publish-contract.md)；`client` 必须是已认证并且只在后端使用的 SDK 客户端。模块既不读取、生成或回传真实密钥，也不传递客户端 Cookie。不开启时不会发出调用。

一次已通过门禁的请求，仅发一个 SDK `rpc("portal_publish_document_v1", { p_id, p_expected_revision, p_actor, p_now })` 调用。不分开刷新投影、写审计或做其他请求。四个参数都必须是安全整数，管理员 ID 和时间来自服务端。SDK 0.0.2 规范化后的 `[true]` 表示新发布，`[false]` 表示同一修订已发布；只识别带 `data: null` 的 `P7101`（文档不存在）与 `P7102`（修订冲突）。其他结果、多行、权限或网络异常都只报不可用，不重试，也不透传错误正文。

`portal_publish_document_v1` 是未来的公开模式调用名称，不等于本机演练 SQL 的 `portal_migration_v1.publish_document_v1`。SDK 不接受带模式的函数名；此切片**未创建**别名、安装或公开 SQL 调用、设 RLS/授权、接入真实云项目、改变 Fastify 或生产配置。上线前须明确授权，并实测境内隔离项目的 RPC SQL 权限、跨会话并发、平台实际错误形状和账号生命周期，不能由回环测试替代。

## 离线复验

- Node 22：`node --test apps/api/src/makers-publish.test.ts`。
- 官方 SDK 回环合同：参见 [SDK 平台合同](edgeone-makers-platform-contract.md) 准备 `PORTAL_MAKERS_PG_PACKAGE` 的 SDK 0.0.2 只读目录；用 TypeScript 将 `apps/api/src/makers-publish.ts` 编译到与仓库同 ESM 类型的隔离输出（NodeNext、ES2022、rewriteRelativeImportExtensions），设置 `PORTAL_MAKERS_PUBLISH_JS` 到编译出的文件，然后用 Node 20 执行 `node --test tests/makers-publish-sdk-contract.mjs`。只请求回环端口、使用合成授权，验证客户端请求和 SDK 返回形状，不证明真实 EdgeOne 数据面可用。
