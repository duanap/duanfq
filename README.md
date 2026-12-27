<div align="center">
<img src="public/assets/art/light/leaf.svg" width="76" alt="">
<h1>duanfq 个人门户</h1>
<p>用一片草地、一只小狗和薄荷色的玻璃卡片，收录游戏、工具、博客与日常。</p>
</div>

[![CI](https://github.com/duanap/duanfq/actions/workflows/ci.yml/badge.svg)](https://github.com/duanap/duanfq/actions/workflows/ci.yml/badge.svg)
[当前源码版本](VERSION) · [更新日志](CHANGELOG.md) · [开发与验证](docs/development.md)

![首页草地插画](public/assets/art/light/pet-wide.webp)

## 本地预览

依赖 Node.js 22.23.4+、仓库锁定的 pnpm。安装后运行开发预览，或构建后运行独立的生产产物预览。

```sh
corepack pnpm install --frozen-lockfile
corepack pnpm dev
corepack pnpm build
corepack pnpm preview
```

预览仅监听本机。生产包可静态托管，不依赖 Node.js 常驻服务。此开发分支未正式部署。

| 页面 | 标准入口 |
| --- | --- |
| 首页 | `/` |
| 作品与详情 | `/works/`、`/works/polytour/?release=1` |
| 朋友圈与博客 | `/activity/moments/`、`/activity/blog/` |
| 阅读 | `/blog/home-design/` |
| 好站 | `/links/` |
| 关于 | `/about/` |

历史 `/#/…` 链接仍能访问，页面内导航保持音乐连续播放。手机使用底部导航，桌面使用左侧导航。搜索快捷键为 Ctrl / ⌘ + K。主题、字号、点赞和评论只保存在当前浏览器；无 CMS、数据库、账号或后台同步。

个人故事、纪念日、评论与其他演示数据不应当作已核实个人信息。此私有仓库不会被本轮发布为公开仓库。
