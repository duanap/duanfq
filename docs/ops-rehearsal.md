# 个人门户隔离部署演练

这一套工具只为**本机预演**准备，不连接腾讯云、宝塔、GitHub、DNS、EdgeOne 或正式域名。不修改系统配置，不上传媒体，不安装常驻服务。正式站切换、数据迁移与密钥操作仍需另行授权。

## 运行方式

依赖 Python 3.12+ 标准库。代码、数据库、备份与真实日志分别存放。用独立的、操作者专用的临时父目录；所有参数必须是绝对路径，目标不存在，父目录已存在。Windows 可以跑 SQLite 备份、验证、恢复；原子软链指针在 Linux（本机 WSL）演练。

### SQLite 在线备份

只传临时或明确获准的数据库、媒体和配置绝对路径：

    python deploy/portal_ops.py backup --database "$TMP/isolated.sqlite" \
      --output "$TMP/backup-01" --version 2.0.0-rc.1 \
      --media "$TMP/fixture-media" --config "$TMP/fixture-config"
    python deploy/portal_ops.py verify --backup "$TMP/backup-01"
    python deploy/portal_ops.py restore --backup "$TMP/backup-01" --output "$TMP/recovered-01"

- 用 SQLite 在线备份 API 读取最新已提交状态，即使 WAL 尚未 checkpoint；不复制正在写入的主文件充当快照。硬超时后失败，不能当作成功备份。
- 备份和恢复均校验 SQLite 完整性、外键、表记录数、逐文件 SHA-256 和大小；恢复拒绝覆盖已存在目的地。
- SQLite 与外部媒体/配置没有跨系统事务。正式运行时应在短暂静止的提交窗口或使用已冻结的发布媒体清单，以处理数据库引用与外部文件不处于同一时刻的问题。
- POSIX 上新备份以私有目录、文件权限创建；Windows 依赖专用父目录继承的 ACL。备份含原始数据库及可能敏感的配置文件：不打入网站静态目录，不复制到共享目录，哈希清单用于查错，不代替防篡改签名、数据加密或异地备份。日志仅输出汇总，不输出数据内容。
- 失败的临时目录、上一个版本和当前候选均保留，不自动删除任何已有数据。发现残留任务锁时先核实进程状态，再由操作者处置；不可用重复运行或删锁掩盖失败。
- 正式保留 7 日/4 周/3 月为待确认建议。异地备份及恢复演练尚不等同于本机快照。

### 静态版本切换

候选包应在同一目录内包含前台 index.html、404.html、sitemap.xml、管理端 admin/index.html 及各自静态资源。管理端静态资源在 /admin/ 下，API 不打进静态目录，由独立回环服务提供。

    python deploy/portal_ops.py init-release-root --root "$TMP/rehearsal"
    python deploy/portal_ops.py stage --root "$TMP/rehearsal" \
      --source "$TMP/candidate" --version 2.0.0-rc.1

另开终端，启动仅绑定 127.0.0.1 的本地静态服务，其 document root 指向固定路径 rehearsal/current。演练中可使用 Python 临时服务器；正式部署不使用该服务器，也不把整个 rehearsal 目录交给 Web 服务器。

    python -m http.server 18462 --bind 127.0.0.1 --directory "$TMP/rehearsal/current"
    python deploy/portal_ops.py activate --root "$TMP/rehearsal" \
      --version 2.0.0-rc.1 --probe http://127.0.0.1:18462
    python deploy/portal_ops.py rollback --root "$TMP/rehearsal" \
      --probe http://127.0.0.1:18462

- 前端切换仅原子替换 current 相对软链；此前成功版本保留在 previous；正常重复激活仅探测，保持 previous。
- 激活验证候选自己的版本标识；可选同时加 --api-health http://127.0.0.1:18460/health 验证回环 API 健康，失败时立即恢复静态指针并复检。探针拒绝公网、非回环、用户信息、查询和重定向。
- 只有静态指针是原子操作；API 进程更替、跨版本模式兼容、正式流量与缓存策略是独立验收。OS 断电或进程被强杀时可能遗留锁，需核对 current、previous 和真实健康结果后人工恢复；不要声称自动完成线上灾备。
- 回滚不会改数据库或媒体，不以恢复旧数据库替代代码回滚。碰到不可逆数据库迁移必须先制定兼容方案，不自动执行迁移。

## 验证

    python -B deploy/test_portal_ops.py

覆盖真实 SQLite WAL 与打开的写事务、附件、外键、清单校验、文件篡改、重名与旧目标保护；Linux 加测真实 HTTP 读取同一回环端口的成功激活、幂等激活、回滚及失败自动还原。测试仅合成数据，不代表实体或生产服务验证。
