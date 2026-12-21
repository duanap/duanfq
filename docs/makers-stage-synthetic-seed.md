# 隔离库首篇草稿：固定合成对照

**禁止用于生产、已有真实业务数据或绑定不明的库。** 实际上云前在官方控制台分别核对已授权的测试 Workspaces、测试项目、数据库 ID（不能只看名称）及网站/Cloud Functions 的数据库绑定，两处 ID 必须一致且确认非生产。只在独立测试库、已有受限探针和本地演练 schema 兼容、得到执行授权后采用。SQL 内仅核对探针标记，不能代替控制台数据库 ID 核对；此文件没有调用 API、写云或授予角色。

`scripts/pg-migration/makers-stage-synthetic-seed-v1.sql` 是一个固定、低于 10,000 字符且无顶层 BEGIN/COMMIT 的 DO 单元。只插入零凭据合成身份和以下两份草稿，不读取数据库正文、不改变 ACL、不发布：

| kind | ID | slug | revision |
| --- | ---: | --- | ---: |
| post | 7600011 | portal-stage-blog-first | 1 |
| moment | 7600012 | portal-stage-moment-first | 1 |

通过既有已授权的隔离发布服务逐条发布，匿名与普通用户的公开读取应从每类 0 变成对应 1；不能直接写表或读草稿。重复执行相同 SQL 不增加数据、不撤稿；ID/slug、正文、版本或历史冲突时整单元回滚，不覆盖他人内容。身份 ID 7600001 仅为本机验收数据，不是生产账号；真实测试服务端应从已授权会话映射其临时角色，不能由访客传入。

本机验证：配置已核实的 `PORTAL_PGLITE_MODULE`，运行 `node --test tests/makers-stage-synthetic-seed.test.mjs`，验证无/坏探针拒绝、冲突回滚、幂等、两篇实际发布/公开读取。此测试不证明真实网关、账号权限或额度。
