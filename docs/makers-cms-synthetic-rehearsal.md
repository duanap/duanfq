# 博客和朋友圈：合成 PostgreSQL 迁移及发布合同

以临时 SQLite 创建固定的博客、朋友圈、未发表新稿及未发布的版本，使用已验证的 PostgreSQL 演练 DDL 迁移到本机 PGlite。测试通过现有 Makers 命名发布 RPC 和公开读取 RPC 验证匿名/普通用户无法写入或读到草稿，错误整笔回滚，重复发布不重复登记。原始 SQLite 哈希不变；不读取任何真实文章、凭据、服务器或云库。

`scripts/pg-migration/makers-local-console-units.mjs` 仅识别版本库已有两份发布 DDL 外壳，把其固定语句变成两个可单独审查的 `DO` 单元。每单元限制 10,000 字符、没有顶层 BEGIN/COMMIT，同一单元中创建函数并撤销 PUBLIC 权限。运行器不接受外部 SQL，不附带云角色 GRANT，不调用控制台；演练库先由既有 PostgreSQL 导入器建表。两个单元的组合不声称跨控制台执行原子，也不代表平台实际接受该 DDL；严禁直接在正式站执行。

设置 `PORTAL_PGLITE_MODULE`，运行 `node --test tests/makers-cms-content-synthetic.test.mjs`。角色、访问和回滚只在本地 PostgreSQL 引擎验证；EdgeOne 账号权限、额度、HTTP 形状、真实并发和上线仍未验收。
