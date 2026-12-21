# 独立前台合成预览

仅用于资源表中的 `独立测试资源`。这不是正式前台、视觉基线或实际云验收。该工具不会连接 EdgeOne、绑定域名、开通付费、读取数据库或推送。

## 本机构建与收据验真

在干净的已提交工作树，使用仓库锁文件和本机 Node 22.23.4：

```powershell
corepack pnpm install --offline --frozen-lockfile
python scripts/rehearse_web_staging.py --node "C:\path\to\node.exe" --release-id baseline-synthetic-local-001
python scripts/record_local_release.py verify --candidate "<仓库绝对路径>/test-results/baseline-synthetic-local-001"
```

影子源只读取提交内的模板与代码。真实文章、朋友圈、作品、好站列表和整个原始 public 不会复制进影子树；内置站点配置与预设外链只在影子树使用合成配置。合成博客、动态及测试素材由脚本生成，直接通过原 Astro strict preview 的统一清单和四份内容摘要进入模板。只保留允许的页面与脚本，扫描正式域名与身份标识，合成素材须与生成文件逐字节相符。无后台、文件数据、真实媒体或线上互动。空作者集合的构建提示正常。

候选仅在整个构建和扫描通过后才出现；`candidate-receipt.json` 与 `site/` 同级，收据私有。`site/` 含独立构建产物，`deploymentId` 明确为 null。开发前台、正式前台、被冻结的视觉基准和 CSS 均不变。用 Python 本机静态服务只挂载 `site/`，可选任意空闲端口：

```
python -m http.server 0 --bind 127.0.0.1 --directory "<候选目录>/site"
```

验证首页、`/blog/staging-synthetic-post/`、`/activity/moments/staging-synthetic-moment/` 均能直达；`/admin/`、`/api/v1/admin/session`、`/candidate-receipt.json` 与历史博客必须不出现在静态目录。

## 下一轮仅可在独立项目 Preview

只把已验真的 `site/` **目录内容作为根目录**打包或上传，不得上传上一级、整个源码或诊断目录。Windows 可在校验后运行 `Compress-Archive -Path '<候选目录>\site\*' -DestinationPath '<未存在的隔离 ZIP 路径>'` 并检查 ZIP 没有 `site/` 包裹层、私有收据或后台；Linux 可在 `site/` 内 `zip -r <外部路径> .`。包须保留 `robots.txt`，但它不是访问控制。

实际预览域名尚未绑定；当前 canonical 使用保留的 `.example.test`，可验证页面不引用正式域名。取得实名认证的独立测试地址后另行验证 canonical 与站点地图，再按计划决定是否接受合成前台预览。不要更改正式 DNS、正式部署或自动从 Git 分支拉取整个源码。需要单独核对云项目、额度、证书、异网访问以及真实 HTTPS，不能把本机构建或 HTTP 回环当作 EdgeOne 验收。
## 从已发布隔离投影还原合成预览

只接收运行人员通过授权隔离库**只读导出**的 JSON 数组；工具不连接数据库。数组须正好包含 7600011（博客）与 7600012（动态）已批准合成记录。两行均仅允许 id、kind、slug、title、markdown、revision 与 published_at；正文、标题、slug、类别及第一修订精确匹配合成 seed；时间限 2026-12-21 至 2027-12-31 UTC 的安全整数毫秒，按实际记录日期出页面。

运行 python scripts/rehearse_web_staging.py --node <Node绝对路径> --release-id postgres-published-synthetic-first --published-projection <导出绝对路径>。输出与收据命名会区别 baseline-synthetic 与 postgres-published-synthetic。未通过校验不构建；原始导出不会打包。离线测试数据不是云数据库已发布证据；云端仍由授权核查单独提供。