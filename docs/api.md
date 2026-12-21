# 门户后台与公开 API

本阶段本地 API 路径以 `/api/v1` 开头，正式服务器未启用。服务仅监听回环。正式通过 Nginx 同源转发；对浏览器可见的站点协议域名由 `PORTAL_ORIGIN` 明确配置。不要在浏览器 localStorage 保存管理员令牌。

| 请求                                          | 能力                                                                |
| --------------------------------------------- | ------------------------------------------------------------------- |
| GET /health                                   | 服务健康，不返回服务器路径或数据库信息                              |
| GET /api/v1/content?kind=post&page=1&limit=20 | 分页读取已发布快照                                                  |
| GET /api/v1/content/:kind/:slug               | 单条公开快照                                                        |
| POST /api/v1/admin/login                      | 管理员账号和口令验证，通过时签发 HttpOnly Cookie 并返回短时 CSRF 值 |
| GET /api/v1/admin/session                     | 读取当前浏览器会话的 CSRF 值，禁止缓存                              |
| POST /api/v1/admin/logout                     | 撤销服务端会话并清理 Cookie                                         |
| GET /api/v1/admin/content?kind=post           | 管理员草稿列表，不混用公开查询                                      |
| POST /api/v1/admin/content                    | 创建草稿；传 kind、slug、title、markdown                            |
| GET /api/v1/admin/content/:id                 | 读草稿                                                              |
| PATCH /api/v1/admin/content/:id               | 提供当前 revision 和编辑字段；旧 revision 响应 409                  |
| GET /api/v1/admin/content/:id/revisions       | 读取保存的历史                                                      |
| POST /api/v1/admin/content/:id/restore        | 提供 revision 与历史版本 from，恢复为新草稿，不直接改公开内容       |
| POST /api/v1/admin/content/:id/publish        | 提供 revision，原子更新公开快照，同版重复发布不重写                 |
| POST /api/v1/admin/content/:id/withdraw       | 提供 revision，下架公开快照                                         |
| POST /api/v1/admin/content/:id/delete         | 提供 revision，软删除草稿，并撤回已发布内容                         |

管理员所有写请求必须提供匹配的 Origin，否则拒绝；登录后另外提供会话 Cookie 和 `x-csrf-token`。错误使用 `{error:{code,message,requestId}}`，不会返回异常明细。此页仅记录已实现的基础，不代表媒体、互动、友链工作流和静态发布已完成。

## 访客互动和媒体

- GET/POST /api/v1/comments/:kind/:slug：仅可读取已发布博客和动态的已审核评论；新提交待审，联系方式仅管理员可见。默认开启评论，支持全站和单篇开关。
- GET/PUT /api/v1/reactions/:kind/:slug：按不使用指纹的匿名浏览器 Cookie 恢复点赞状态。重复相同请求幂等，同一匿名浏览器可取消。清除 Cookie 后不再识别原身份。
- GET /api/v1/friends 与 POST /api/v1/friend-applications：仅展示已审核链接，申请入口默认关闭。不会访问申请链接或联系站长，非公开联系方式仅供审核。
- /api/v1/admin/interactions：管理员可查看待审状态、通过/拒绝/隐藏/删除、置顶和写管理员回复。删除清除联系信息，状态变动保留操作记录。
- POST /api/v1/admin/media：以真实图片字节上传，图像最大 8 MiB，JPEG/PNG/WebP/AVIF/GIF。先验证格式和解码范围，再重新编码生成去除元数据的安全副本。
- GET /api/v1/admin/media、PATCH /api/v1/admin/media/:id、GET /api/v1/admin/media/:id/preview：搜索图片、编辑说明和分类、授权预览。原始文件与产物分开，原文件不由 HTTP 提供。
- PUT /api/v1/admin/media/:id/visibility 与 GET /api/v1/media/:id：经管理员公开后才能匿名读取。仍有引用的图片不能撤下。当前仅实现本地存储，不依赖在线图床，未实现物理删除、MP3 上传或图床容灾验收。

## 定时发布

GET/POST /api/v1/admin/content/:id/schedule：读计划，或按 UTC 毫秒传入 runAt 和已保存的 revision，替换该内容的现有待执行计划。DELETE 同路径下 /:job 取消。服务启动与每 15 秒消费到期任务，同一事务更新已发布快照及任务状态，修订变动后保持未发布并标记过期。执行阶段只更新 API 数据库快照，不直接切换静态站。
