# 四批次第一批：隔离工作区与离线 CI

- 起点为私有远端 `dev/portal-v2-offline-checkpoint` 的 `f9740e5`；独立本地分支 `dev/portal-v2-edgeone-staging`。原检查点与 main 不修改。
- 真正云端准入：必须确认独立免费工作空间、门户测试项目/数据库及余量，再操作。官方 CLI 只读查询返回未授权，浏览器尚不能接管；准入前不尝试建库、绑定资源或访问当前生产。用官方安全登录，不需要在聊天提供密钥。
- 新增 `portal-offline.yml` 仅作为可落地的独立检验入口，不替换现有 CI。手动触发、精确分支、专用 Linux 自托管标签，不用 GitHub 托管分钟，不部署，不允许 Git 凭据残留。仓库当前没有已注册的专用运行器；定义保留为待执行，不触发或排队。
- GitHub 手动工作流的默认分支须已有该定义才能触发（参见 [官方触发说明](https://docs.github.com/en/actions/using-workflows/events-that-trigger-workflows#workflow_dispatch)）。在不改 main 的当前阶段，先本机用相同命令验；不建 PR 来获得免费执行机会，也不虚报远端。
- 原严格视觉仍 27/32，实际手机验收尚未执行。新入口只检验离线工程，不能替代原视觉和真实云发布。
