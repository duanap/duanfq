<div align="center">

<img src="assets/art/light/leaf.svg" width="76" alt="">

# duanfq 个人门户

用一片草地、一只小狗和薄荷色的玻璃卡片，收录游戏、工具、博客与日常。

[![CI](https://github.com/duanap/duanfq/actions/workflows/ci.yml/badge.svg)](https://github.com/duanap/duanfq/actions/workflows/ci.yml)

[当前版本](VERSION) · [更新日志](CHANGELOG.md) · [开发与验证](docs/development.md) · [反馈问题](https://github.com/duanap/duanfq/issues/new)

</div>

![草地上的小狗](assets/art/light/pet-wide.webp)

## 本地运行

在仓库根目录执行以下命令，打开 [本地首页](http://127.0.0.1:8000/)。

```sh
python -m http.server 8000 --bind 127.0.0.1
```

页面直接加载静态文件，无需安装前端依赖。静态托管只需复制 `index.html`、`src/` 和 `assets/`，保留相对路径。请勿将包含 Git 历史的工作目录直接公开。

## 页面与交互

| 入口 | 试用路径 | 功能 |
| --- | --- | --- |
| 首页 | `#/` | 横幅、作品、更新日志、标签、纪念日与音乐 |
| 作品 | `#/works`、`#/works/polytour?release=1` | 分类筛选、项目画廊与日志定位 |
| 动态 | `#/activity/moments`、`#/activity/blog` | 朋友圈和博客独立浏览，支持日期与标签筛选 |
| 阅读 | `#/blog/home-design` | 章节目录、字号、上一篇与下一篇 |
| 好站 | `#/links` | 分类导航、站点链接与友链名片 |
| 关于 | `#/about` | 自我介绍与作品入口 |

桌面使用左侧导航，手机使用底部导航。搜索可用 Ctrl / ⌘ + K 打开。主题默认跟随系统，手动切换后在当前浏览器保存。

## 数据与维护

文章、动态、纪念日、更新记录和互动数字为演示数据。评论、点赞、阅读字号和主题保存在浏览器本地，清理站点数据会将其重置。友链名片只能在本地生成和复制。当前没有后台或跨设备同步。

- [首页与播放器](src/js/app.js) · [路由与页面数据](src/js/pages.js)
- [静态检查](scripts/check.py) · [视觉回归](tests/visual.py) · [自动检查配置](.github/workflows/ci.yml)
- [V1.4 原始提交](https://github.com/duanap/duanfq/commit/413c5ebc5191a35ca98c98aeb507fff4550d4b5a)
