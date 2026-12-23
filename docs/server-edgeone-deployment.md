# 自有服务器部署：EdgeOne 仅加速

第一条交付线使用 Astro 静态前台、React 管理端、回环 Fastify、SQLite 和本地媒体存储。Makers/PostgreSQL 的源码仍保留，后续另行验收；这里不调用 Makers、不开通收费资源，不在 CNB/GitHub 自动部署。

## 生成独立服务器候选

先用 Node 22.23.4、锁定 pnpm、Python 3.12 安装锁定依赖，核验源码提交和现有门禁。先用合成 SQLite 跑 preview；不要把演练数据库或示例密码复制到正式站。正式候选要从经过清点且冻结的业务 SQLite 生成，使用 production 模式（防止静态构建偷偷回填演示稿）。

1. 在干净工作树执行 scripts/record_local_release.py 的 record 子命令，根据 --help 指定独立 SQLite、明确模式、同名 release-id 及 test-results 下独立输出。
2. 本机只准备产物：
   ~~~bash
   python deploy/prepare_portal_server.py \
       --candidate "$PWD/test-results/<release-id>" \
       --out "$PWD/test-results/server-<release-id>" --mode preview
   ~~~
   真正上线候选必须明确改为 --mode production；不能拿 preview 替代。
3. 候选输出包含 **site/**、独立 **api/** 和 **SERVER-BUNDLE.json**。仅把 site/ 作为公开静态候选；API 源码与锁文件安装到网站目录外。核对包清单 SHA-256，绝不把整个父目录、收据、数据库、媒体原件或环境配置当作 Nginx 根目录。
4. 服务单独使用无登录权限的 portal 账号，确认回环 API 端口不冲突。先复制且查验现有站点配置、发布版本和回退入口；在独立目录安装同架构、同版本 Node 及 API 依赖，不替换机器上的默认 Node。SQLite、媒体与环境文件分开放，首次管理员通过受控本地 bootstrap 录入，不写示例密码或提交凭据。

## 隔离验收到正式切换

- 模板在 deploy/portal-server.*.example。生产 HTTPS 虚拟主机、证书及 EdgeOne 源站保持已有配置；模板只给门户的 location，不用于覆盖已有主站或其他站点。API 不监听外网，配置与 SQLite 仅让门户账号读写。
- 用现有 portal_ops.py 做 SQLite 在线一致快照，再在独立空目录验证恢复。用独立原站端口实测静态首页、作品、管理端、API、登陆/退出及真实上传；检查错误探针能恢复上一静态版本。正式若已有不同应用，先保留旧应用、旧 vhost 和数据，不以「上一静态候选」代替旧应用的回退步骤。
- EdgeOne 对 /admin/、/api/v1/、HTML 和版本标记不得缓存。仅可长缓存内容哈希命名的 Astro 静态产物。检查源站和 CDN 公网响应，二者的版本、页面、Cookie/no-store、不可访问的私有路径均需真验；不因为源站 200 就宣称公网已切成功。
- 发布、撤回和资源变更需要生成新严格快照并受控切换；现有 SQLite 队列处理不是前台已经更新的证明。静态回滚不回写数据库，不允许把已撤回记录重新公开。API 代码及数据变更分开回退。
- 任何生产切换只能在静态视觉、API/包、数据备份、完整服务演练、源站和回退全部验证后进行。CNB 成功不是发布批准。


## 同站媒体与发布边界

- 手机后台「朋友圈」可直接上传照片。应用验明格式、安全重编码，将原件和可服务文件写进私有持久化媒体目录，并在 SQLite 留索引。只保存草稿不会公开；内置素材仍然可用。
- 朋友圈照片和博客封面的内容链接由本站 /api/v1/content-image/ 提供。该入口不复用媒体库独立公开开关，必须有当前公开内容的精确结构化引用；撤回最后一条引用立即变为 404，不能回滚为公开。响应禁止缓存；管理员仍可以预览。
- 引用服务器图片时，严格构建需明确指定同一私有媒体目录（record_local_release.py record 的 --media-dir），并校验 SQLite 索引和转码文件，SHA-256 写入私有收据。静态包不带数据库或图片原件。服务器运行包不带 Makers、Edge Functions 和第三方图床的适配入口，不需要对应凭据。
- 实际发布先更新 SQLite，再从同一服务器严格构建、归档并受控切换新静态内容。后台标记已发布或定时任务已处理，都不能代替公网已更新的验证。旧版本回滚先按撤回记录检查，静态回滚不回写 SQLite。
- portal_ops.py 的 backup 支持 --media，将 SQLite 一致快照与独立媒体目录一起备份。恢复在隔离目录验证，不能覆盖运行中的旧站。EdgeOne 若启用，仅作加速；对管理端和全部 API（包括内容图片）不缓存。
