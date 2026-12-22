# 后台发布：Node20 HTTP 到持久 SQL 的隔离联调

设置本机已核实的 `PORTAL_PGLITE_MODULE`，在安装仓库锁定依赖后用 Node 20 执行 `node --test tests/makers-native-http-sql-e2e.test.mjs`。测试构建真实 Makers 原生路由，在短期回环地址监听 HTTP，使用当前站点安全门禁、数据库会话/限流 SQL、固定合成草稿和真实发布/公开读取 SQL。只替换 PostgREST 的网络传输和响应编码，不伪造 SQL 结果，也不接触云服务或生产。

验证未登录与缺 CSRF 拒绝、成功登录后真实会话只存摘要、两次发布与两次重复请求只产生两条公开版本记录和两条审计、匿名投影从 0 到两条、退出后会话在库内消失且旧 Cookie 返回 401。可显式指定 `PORTAL_SYNTHETIC_PROJECTION_OUT` 到全新本机测试文件，输出经过断言的两条合成公开行，再通过 `scripts/rehearse_web_staging.py --published-projection` 做严格隔离 Astro 构建。默认不写投影文件。

回环 HTTP 用配置的合成 HTTPS 来源构造 Cloud Functions 的 Request，不代表实际 TLS、云网关的 Host/Origin、PostgREST 响应、外围 ACL 或 EdgeOne 部署通过。不跑视觉，也不会推送、绑定、上线。
