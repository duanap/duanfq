# 本机候选收据与可审计前序

此工具不部署或切换任何站点。它用既有 SQLite 一致快照和严格的 Astro 候选构建，原子地在 `test-results` 中发布一个**本机记录目录**：

- `site/` 仅含通过四快照门禁生成的静态页面；私有清单、四份原始输入、数据库和收据均不得进这个目录。
- `candidate-receipt.json` 与站点目录同级，包括完整源码 SHA、内容修订、数据版本、模式、四项公开输入校验、文件长度/哈希和可选上一同模式本机候选标识。编译前后核对同一清洁 Git 提交，不能用历史 SHA 假冒工作树。
- 新版收据在同一份已校验的冻结输入上提取结构化媒体引用，与产物中的路径和 SHA-256 对照；不查看正文、草稿、作者回退或 CSS，不请求任何链接。永久主图只在显式传入已经授权的 `--imgbed-origin` 时接纳同源固定格式，清单不存在或本地文件没有生成即失败。旧收据可供本地核对，不会被冒充成已有媒体清单的新版。
- 收据只标记 `static-build-only` 和 `deploymentId: null`。不代表浏览器、远端、生产或现场访问已放行，不能作为自动发布凭据。上一记录必须在同一隔离目录，先复验全部文件；新一轮失败留下旧成功记录，不覆盖同 ID。
- 真正线上发布还需额外证据与授权；这个本机记录不能替代归档撤稿拒绝表。原来可审计还原的旧工件不被删除。
- 读取收据按实际读取字节限定为 16 MiB 并拒绝重复 JSON 字段、无法解析或非整数版本字段。损坏收据不能过核验、成为前序或进入归档，错误不回显内容。正常旧工件仍保留，任何回滚还须遵守现有撤回预检。

```sh
python scripts/record_local_release.py record --mode preview --release-id preview-001 \
  --database /absolute/synthetic.sqlite --out /project/test-results/preview-001
python scripts/record_local_release.py verify --candidate /project/test-results/preview-001
```

下一候选记录时可以另加 `--previous /project/test-results/preview-001`。使用已获授权的隔离数据库，不引用正式库。

本机归档已初始化后，可使用 `python scripts/record_local_release.py archive --candidate <本机候选绝对目录> --root <本机归档绝对目录>`。两个目录均限 `test-results` 内独立演练；归档命令不接受手填 SHA，而从已逐文件复验的候选收据绑定源码与内容版本。归档前再次核对文件，正式归档仍不允许覆盖。该记录仅含公开前台，不计入前后台联合归档保留 20 版的阈值；继续应用既有的撤稿回退预检，不获得上线权限。