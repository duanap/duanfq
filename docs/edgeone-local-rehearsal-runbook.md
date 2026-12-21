# 八阶段新增代码的独立本机复验

原 GitHub Actions 仍按仓库既有流程执行，包括冻结视觉门槛。本工具只把新增的 Node20/Web 合同、PostgreSQL WASM、SQLite 合成迁移、逻辑导出恢复、图床回环，以及可恢复静态归档和 Astro 候选保护连成一次本机运行。不跑、替代或放宽冻结视觉，也不创建额外远端工作流。

先用锁定依赖准备本地工作树，并核对正式供应链来源的 Makers SDK 0.0.2、PGlite 0.6.3，以及 Node 20/22。以下参数都是已核验本机绝对路径，测试不需要真实令牌、云数据库、付费账户、SSH、浏览器登录或公网图片。工具本身不下载依赖；任一检查失败以非零退出，该组只运行一次。失败的 Node20 编译将显式阻塞它的测试，其余并行可做的检查照常走。合成数据库或项目 build 输出仅在本机隔离目录。

```sh
python scripts/rehearse_edgeone_local.py \
  --node22 /local/verified/node22 \
  --node20 /local/verified/node20 \
  --corepack /local/verified/corepack.js \
  --sdk-package /local/verified/makers-pg/package \
  --pglite-module /local/verified/pglite/package/dist/index.js
```

最终 JSON 的 `scope` 始终应为 `local-only`，不是托管数据库或生产验收。开发、真实远端门禁、正式部署和实体用户验收需要分别记录。原严格截图和 CI 日志都不由这个工具修改。
