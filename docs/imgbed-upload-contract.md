# 门户图床上传接口合同

这不是上线开关。本切片仅提供 `apps/api/src/imgbed-upload.ts` 服务端适配器和永久引用类型，未改门户当前上传、媒体索引、后台 UI 或部署配置。与隔离图床本机源码 `43ee07f` 对照，测试使用固定合成图、注入响应和本机回环，不联网；未验证公网写入、CNB 持久化、访问可达、缓存或备份。

## 接入

- 先由门户现有解码、尺寸与元数据处理流程得出安全转码的图片字节。调用 `createImgbedUploader({ origin, uploadToken })` 并传入 `{ data, mime, requestKey }`；适配器不会重新解码图片。只支持 5 MiB 以内的 JPEG、PNG、GIF、WebP；原有本地 AVIF 不变。
- `origin` 为服务端配置的可信 HTTPS 原点，既是上传端点又是唯一允许引用的原点。不要从浏览器传入。使用独立的隔离图床和只上传的专用 PicGo 密钥，不使用 CNB 平台密钥、管理会话或现有主图片仓库。
- 向固定 `POST /api/upload/picgo` 发送单张 multipart `file` 和服务端 `Authorization: Basic api:<token>`（按标准编码）；不接受重定向，不带管理员 Cookie。服务端生成每次上传操作唯一、可稳定复用的 16–64 位 `[A-Za-z0-9_-]` 键并发 `Idempotency-Key`，同一键不得改文件。图床开启 CNB 永久链接目录时由 Node→登记层使用键；兼容上传模式本身不具有这项保证。
- HTTP 成功并返回 `{ success: true, result: [url] }` 时，只接受同原点、无查询/片段、且 MIME 扩展名一致的 `/i/20YY/MM/p_<32位小写十六进制>.(jpg|png|gif|webp)`；新类型只有 `{ kind: "imgbed_main", url }`。旧 `/api/img/...` 和现有 SQLite + 本地媒库保持原路径，不改写历史内容，不采纳为新永久引用。未开永久模式收到旧链接时，上游文件可能已经写入，须人工对账，不能宣布操作无副作用。
- 只读、未开上传、鉴权拒绝等明确返回 `write_unavailable`；冲突与网络不确定分别有固定错误码。不上报上游原文、不返回令牌，不自动回退到旧路径或其他存储，不自动补发。后续工作若要允许人工补发，应由服务端确认写入状态并复用本操作键，不将上传失败解释为一定没有写入。

## 离线复验

Node 22：`node --test apps/api/src/imgbed-upload.test.ts`。从真实图床开通隔离写入前，不能把本测试当作已上传、真实读回、备份或生产上线证据。
