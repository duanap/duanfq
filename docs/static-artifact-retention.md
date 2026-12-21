# 独立保留最近 20 份可恢复静态发布工件

Makers 预览与生产回滚能力不同；平台自动保留份数不能替代项目自己保留最近 20 个已发布版本的要求。正式切换继续按单独授权和正向/回退验收处理。此工具只处理独立文件目录，不访问控制台、不移动生产指针、不接触数据库，也不替代现有 PostgreSQL 备份计划。

- 归档版号、源代码完整提交、对应的公开内容快照 SHA-256 和每个构建文件长度/哈希；工件已经通过的校验仍由发布流程负责。
- 目标应放在未来明确授权的独立私有备份位置，不放在站点发布目录、公开仓库或同一个预览项目。不自动删减历史材料；要删除前需确保保留的版本数、上一个稳定版及回滚所需发布记录。
- 独立候选恢复到新目录，再使用现有静态演练和健康检查确认可访问。同一旧静态工件可以重新发布至另一独立预览；不依赖生产“回滚到预览”。数据库、媒体回切是不同事务，不能删去切换后新增内容。两类备份及完整敏感数据的加密和真正异地副本需单独保护。
- 保存的输入必须是已验证的公开前后台产物，包括首页、404、sitemap 和后台入口；工具拒绝隐蔽目录、软链接、数据库和非静态文件。它不是静态内容审计器，不能用来筛选含误嵌秘密的构建；先运行仓库的产物与隐私检查。
- 本机测试确实保留了 21 个独立合成工件，验证首末和损坏拒绝。20 个正式独立工件尚未实际产生或上传；账号允许的保留空间和异地恢复仍待实际验证。

隔离命令（参数必须使用各自绝对路径；`inventory` 不足 20 或存在损坏都返回失败）：

```sh
python deploy/portal_release_archive.py init --root /isolated/static-archive
python deploy/portal_release_archive.py save --root /isolated/static-archive --source /isolated/validated-site --id candidate-v2-0001 --commit "$COMMIT" --content-sha256 "$CONTENT_SNAPSHOT_SHA"
python deploy/portal_release_archive.py inventory --root /isolated/static-archive
python deploy/portal_release_archive.py restore-local --root /isolated/static-archive --id candidate-v2-0001 --output /isolated/restored-candidate
```
