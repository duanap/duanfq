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
