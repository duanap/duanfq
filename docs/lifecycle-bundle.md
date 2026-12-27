# 阶段组合包

组合包标为本地检查点，不是正式生产制品、远端 PR 或发行版。只在本地冻结工作树上生成。V1.5 严格视觉全部通过之前不会推送；不能使用本包替代真实生产验收。

```bash
pnpm install --frozen-lockfile
pnpm build
pnpm --filter @duanfq/portal-admin build
python scripts/package_lifecycle.py --web dist --admin apps/admin/dist --out test-results/lifecycle-checkpoint
```

- `source.zip` 是对应 Git 提交的源码。
- `web.zip` 是前台，`admin-static.zip` 的站点根路径包含 `/admin/`，`web-and-admin-static.zip` 是两者组合。生产 Node API 不放网站静态目录。
- `api-source-and-lock.zip` 包含 Node API 源码与唯一锁文件。运行需要已固定的 Node、pnpm 和相应平台的依赖缓存/依赖安装，非预装依赖离线镜像，亦没有任何生产配置或数据库。
- `manifest.json` 和 `SHA256SUMS.txt` 记录精确提交、包大小及校验值。包内容包含原始项目合法资产，但不包含用户数据库、测试产物和密钥。
- 组合包在关闭在线互动标记时保留原先离线演示。后台和真实访客互动的实际访问需要按隔离文档完整迁移相应内容，并以显式环境配置重新构建。
