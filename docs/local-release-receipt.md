# 本机候选收据与可审计前序

此工具不部署或切换任何站点。它用既有 SQLite 一致快照和严格的 Astro 候选构建，原子地在 `test-results` 中发布一个**本机记录目录**：

- `site/` 仅含通过四快照门禁生成的静态页面；私有清单、四份原始输入、数据库和收据均不得进这个目录。
- `candidate-receipt.json` 与站点目录同级，包括完整源码 SHA、内容修订、数据版本、模式、四项公开输入校验、文件长度/哈希和可选上一同模式本机候选标识。编译前后核对同一清洁 Git 提交，不能用历史 SHA 假冒工作树。
- 新版收据在同一份已校验的冻结输入上提取结构化媒体引用，与产物中的路径和 SHA-256 对照；不查看正文、草稿、作者回退或 CSS，不请求任何链接。永久主图只在显式传入已经授权的 `--imgbed-origin` 时接纳同源固定格式，清单不存在或本地文件没有生成即失败。旧收据可供本地核对，不会被冒充成已有媒体清单的新版。
- 收据只标记 `static-build-only` 和 `deploymentId: null`。不代表浏览器、远端、生产或现场访问已放行，不能作为自动发布凭据。上一记录必须在同一隔离目录，先复验全部文件；新一轮失败留下旧成功记录，不覆盖同 ID。
- 真正线上发布还需额外证据与授权；这个本机记录不能替代归档撤稿拒绝表。原来可审计还原的旧工件不被删除。

```sh
python scripts/record_local_release.py record --mode preview --release-id preview-001 \
  --database /absolute/synthetic.sqlite --out /project/test-results/preview-001
python scripts/record_local_release.py verify --candidate /project/test-results/preview-001
```

下一候选记录时可以另加 `--previous /project/test-results/preview-001`。使用已获授权的隔离数据库，不引用正式库。
