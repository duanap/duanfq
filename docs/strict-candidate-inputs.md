# 严格候选的四类同源内容快照

将现有的快照交付方式用于隔离联调，不对外上传、不部署。先取隔离 SQLite v5 的单一本地备份，验证完整性、外键、公开内容与已发布修订的关系。然后复用既有站点设置、博客、朋友圈及作品导出器。输入都放在同一个私有临时目录 `inputs/`，清单与数据文件写完即设为只读，产物 `rendered/` 在另一目录。输入、原始数据库和清单不随静态产物交付。

```sh
python scripts/lifecycle_publish.py build --mode preview --database <隔离库绝对路径> --out <test-results 下尚不存在的绝对目录>
```

`--mode production` 在这里是相同的严格数据契约，不表示实际上线。`--source-commit` 如提供，必须与当前 HEAD 的完整 Git SHA 相同；`--release-id` 用小写字母、数字与连字符，不提供时生成候选标识。未显式指定模式时保留原联合演练兼容流程；仅兼容流程允许 `--allow-legacy-site`。严格模式只传递 `PORTAL_BUILD_MODE`、`PORTAL_RELEASE_MANIFEST`，不将四个旧快照环境变量作为兜底。

清单 `release-manifest.json` 列出 `site.json`、`blog.json`、`moments.json`、`works.json` 的原始字节 SHA‑256、模式、完整 Git SHA、SQLite schema 版本、候选 ID 和 UTC 生成时间。内容版本为下列 ASCII 内容按顺序（包括末尾换行）所计算的 SHA‑256：

```text
site:<hash>
blog:<hash>
moments:<hash>
works:<hash>
```

仅存草稿且未改变四份公开快照时，内容版本不变。核验冻结库前后是否变化的 SQLite 文件指纹不外发；候选命令的回执只保留清单元数据，不包含数据库或正文。缺站点设置、公开修订/作品关系损坏、坏目录、构建失败或输出已存在时停止，保留上一成功候选。缓存、旧部署、异地主机和正式切换不由此命令处理。

本地可用 `python tests/lifecycle-content-e2e.py --inputs-only` 单独验证 Python 合同（不调用 Astro 或浏览器）；不带该参数则需真实 Astro 清单加载器及 Chromium，才能验证静态页面、隐私和交互。
