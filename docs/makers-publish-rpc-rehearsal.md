# Makers 命名的本机 SQL 发布演练

先在隔离本机 PostgreSQL 演练库执行 `publish-rpc-v1.sql`，再执行 `makers-publish-rpc-v1.sql`。兼容 SDK 要求的名字、四个命名参数与布尔结果；包装器原样调用既有原子发布，不补写表或捕获 PostgreSQL 错误。两个函数均用 SECURITY INVOKER，默认撤销 PUBLIC 执行权。仅授包装器不足以接触内层函数或表；测试中的特批角色是临时合成角色，不是生产授权策略。

按 [PGlite 演练说明](postgres-migration-rehearsal.md) 设置 `PORTAL_PGLITE_MODULE`，运行 `node --test tests/makers-publish-rpc-sql.test.mjs`。本次只验证本机 SQL 命名、权限、事务与错误传播；未验证 EdgeOne 云端部署、RLS、数据库额度、实际 HTTP 网关响应与多会话，不应直接安装到生产。
