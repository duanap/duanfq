# 自有服务器部署：EdgeOne 仅加速

第一条交付线使用 Astro 静态前台、React 管理端、回环 Fastify、SQLite 和本地媒体存储。当前发布流程仅使用自托管组件；这里不调用 Makers、不开通收费资源，不在 CNB/GitHub 自动部署。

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


### 低内存自动发布（推荐）

一次性配置后，后台发布、修改后重新发布、撤回、站点设置和定时发布自动触发构建。仅保存草稿不会改变公开版本。已打开的页面需刷新才能看到新内容。生产构建使用自管的可信 Linux 构建机，不调用公有 CI，不把数据库、环境文件、会话或媒体原件传给构建机。CNB 仅用合成数据测试。

1. 新站先按下文第 1 步完成初始化。宝塔登记单实例 PM2 API 和反向代理。准备独立构建用户、与 API 完全相同且干净的 Git 提交、锁定依赖和可写的 test-results、.astro 缓存目录。升级先同步两端代码。构建机账号不持有生产库、生产 SSH 登录权或发布目录写权限。
2. 使用专用密钥和固定主机指纹。API 运行用户的 OpenSSH 配置定义 portal-builder 别名，设 HostName、User、IdentityFile、IdentitiesOnly yes、UserKnownHostsFile。构建端 authorized_keys 对该公钥使用 restrict 和强制命令，例如 restrict,command="/srv/portal-builder/run" 后接公钥。run 是受保护的脚本，显式设置 Node 和 Python 的 PATH，进入干净源码目录后 exec python3 -B scripts/remote_build.py。只允许 portal-build 命令，禁止输出欢迎文字。构建机须可信，SSH 认证传输端，文件摘要用于检查损坏，不能防御已失陷的构建机。
3. 在 API 私有配置同时设置 PORTAL_RELEASE_ROOT、PORTAL_BUILD_SSH=portal-builder、PORTAL_BUILD_SSH_CONFIG=/srv/portal/config/ssh_config 及前台和 API 回环探针。只设 ROOT 会在本机打包，低内存主机不要这样配置。首次启动与重启都会重建最新已发布快照。生产入口必须使用匹配实际路径的撤回保护规则，禁用 HTML、接口和可撤回内容的 CDN 缓存，确认版本探针独立可用。
4. 站点只发送四份公开快照和清单。构建机执行 Astro 和 Vite，返回静态文件。站点核对版本、逐文件摘要、路径和发布水位，再切换并探测。输入上限 64 MiB，输出上限 256 MiB，单次 SSH 等待 300 秒。失败不会退回本机打包；按 5 秒起、最长 5 分钟间隔重试，连续操作合并到最新状态。工作台可见时每 5 秒读取发布状态。
5. 撤回或删除时，通过 .withdraw-pending 使 Nginx 暂停普通前台请求并返回 503，后台、API 和版本探针保持可用。最新发布成功后自动解除。长期故障须检查 SSH、磁盘和探针，不能直接删除保护标记。切换失败仍按原有规则回退，历史版本收据及手动回滚保留。若需手动回滚，先暂停自动发布触发和业务写入，重启会按当前源码重新构建。

### 低内存手动交付（备用）

本流程将构建与交付分离。站点只有一个 API 实例，不使用其他站点的数据库、媒体、凭据或定时器。不会把生产内容发给公有 CI。示例在 Linux 执行，均须先核实目录、版本、权限与环境变量。外部发布模式不设置 PORTAL_RELEASE_ROOT，后台操作仅改变内容快照；静态页面要等可信私有构建机重新交付。撤回时先封禁对应 URL 和清缓存，确认新版已生效才能解除。

1. 使用专属非特权 portal 账号，私有数据目录权限 0700。首次从空目录开始，PORTAL_DATABASE 指向尚不存在的新文件。用交互式终端运行 node apps/api/src/bootstrap.ts "$OWNER" 设置首个管理员。保持 API 停止，用 live_release.py init 初始化新根，再运行 bootstrap_portal.py --initialize-only。该模式只写本项目自带的文章、作品、动态和初始设置，不运行 Astro 或 Vite，不适用于已有业务库。没有从旧站导入任何内容。若不希望公开内置稿，先在隔离环境审核、撤回并重新生成快照。
2. 私有构建机使用审核过的同一提交和锁定依赖，输入为停写期间制作的 SQLite 一致副本及媒体副本。构建机不可公开，任务结束清理敏感副本。初始化独立根，运行 publish --staged-only，保存返回的 releaseId、sourceCommit、contentRevision 和 receiptSha256。发布人通过独立可信渠道记录收据摘要，不能直接相信下载包内附带的摘要。
3. 仅传输发布根标记、对应版本的 releases 子目录和根目录下 .receipt-版本.json 到新的私有收件目录。站点根目录只读 www/current。收件目录只允许发布用户写入，禁止软链接、共享写入及外部访问。目标端使用同提交的完整校验代码、Node 和 Python；不启动打包器。设置探针并保证 API 服务健康、锁定业务写入和定时任务。保留最近五个版本及对应收据。首次传 --initial，后续必须传 --expected-current 和先前记录的当前版本。
4. 用 curl 验证版本、后台、主要页面、匿名访问和媒体权限。正式回滚仅允许 previous，且重新导出的公开内容摘要、服务器媒体和文件清单都要匹配。旧版无收据、内容变化、收据不可信时禁止回滚，应以当前公开快照重建已知良好的代码。探针失败恢复原指针，仍需检查页面是否含已撤回内容；若不安全则维持维护页。命令不回写数据库，不替换 API，不执行 CDN 刷新。失败后若该目录已暂存，重新交付使用新版本号，禁止覆盖。

~~~bash
# 新站，先准备管理员库与空媒体目录
python3 scripts/live_release.py init --root "$LIVE"
python3 scripts/bootstrap_portal.py --initialize-only --database "$PORTAL_DATABASE" --admin "$OWNER" --media-dir "$MEDIA" --release-root "$LIVE"

# 可信构建机，BUILD 为全新独立目录
python3 scripts/live_release.py init --root "$BUILD"
python3 scripts/live_release.py publish --staged-only --mode production --database "$COPY_DB" --media-dir "$COPY_MEDIA" --release-root "$BUILD"

# 目标端。先导出 PORTAL_FRONT_HEALTH、PORTAL_API_HEALTH。下例为非首次交付。
python3 scripts/live_release.py promote --from-root "$INBOX" --database "$PORTAL_DATABASE" --media-dir "$MEDIA" --release-root "$LIVE" --version "$NEXT" --receipt-sha256 "$NEXT_HASH" --expected-current "$CURRENT"

# 仅在确需回滚时单独执行
python3 scripts/live_release.py rollback --database "$PORTAL_DATABASE" --media-dir "$MEDIA" --release-root "$LIVE" --version "$CURRENT" --receipt-sha256 "$CURRENT_HASH" --expected-current "$NEXT"
~~~

限流默认按直连地址。只有 Nginx 独占回环代理入口、可信源范围准确、边缘真实地址经验证且 Nginx 覆盖来访转发头后才设 PORTAL_LOCAL_PROXY=1。进行伪造头、多客户端隔离和直连绕过复验。PM2 模板显式使用 portal 用户与组，须先创建并检查运行身份；宝塔登记项目和反向代理，PM2 单实例，不重复拉起。

### 自托管运行方式

- 在宝塔登记 Node 项目，由 PM2 按 deploy/ecosystem.config.cjs 管理一个 API 实例。宝塔反向代理管理域名，Nginx 根目录仅指向 www/current。不要并行启动 systemd 服务或定时发布器。
- 自动重建需要完整且锁定依赖的源码树，包括 scripts、deploy 和前后台依赖。仅复制独立 API 产物不能重建。环境文件放在站点外，权限 0600。使用 deploy/portal-server.env.example 指定路径和探针。移除 PORTAL_RELEASE_ROOT 可关闭自动发布。
- 新建专属发布目录使用 python scripts/live_release.py init --root <绝对路径>。新站只用本项目内置内容，不接入旧站数据库。首次可用 bootstrap_portal.py --staged-only 验证构建，暂存不切换。此脚本仍会写入指定数据库。
- 发布、撤回、删除、站点设置和定时任务由 API 触发，概览可查看状态和重试。构建锁覆盖冻结、构建、切换和清理。发现遗留锁先确认进程状态。切换后校验回环根地址下的 release-version.json 和 API /health，失败恢复原指针。撤回后若重建失败，仍需检查旧 HTML 和缓存。
- scripts/publish_server_once.py 仅用于独立归档演练，使用 portal_ops 初始化的隔离目录，不能与 live_release.py 共用发布根。tests/server-publish-e2e.py 在 Linux 临时目录验证归档、重复发布、实际 Node 调用 Python、健康探针与回退。生产流程保留历史静态目录，另行备份数据库和媒体。
