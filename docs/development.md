# 开发与验证

## 目录与加载顺序

| 路径 | 职责 |
| --- | --- |
| index.html | 根入口、首页结构、共享导航和弹窗 |
| src/css/ | 依次加载 glass、mint、optics、pages。后加载的规则可能覆盖前面的规则 |
| src/js/ | app.js 提供首页数据和共享函数，pages.js 随后注册路由与交互 |
| assets/art/ | 公共插画及 light、dark 对应素材 |
| assets/audio/ | 三首本地试听音乐 |
| scripts/、tests/ | 静态校验、版本同步、原版快照与当前页面对比 |
| .github/workflows/ | 主分支推送、拉取请求及手动触发的检查 |

站内链接按 URL 片段切换，资源相对 index.html 解析。修改项目数据时同步核对作品索引、图册、更新日志和搜索结果。

## 版本管理

VERSION 为唯一版本输入，接受 X.Y.Z 或 X.Y.Z-rc.N。日常变更记入 CHANGELOG.md 的「尚未发布」。准备新版本时更新 VERSION，增加同版本的二级标题及日期，然后执行以下命令。补丁位为 0 的正式版本在页面省略末尾的 .0，所以 1.4.0 仍显示 V1.4。脚本只同步两个标题，不改历史记录或回归基准。

```sh
python scripts/check.py --sync
git diff
```

## 本地检查

从含完整历史的仓库根目录运行，建议使用 Python 3.12、Node.js 22、Git 和中文字体。浅克隆需先执行 `git fetch --unshallow`。普通静态检查无需第三方 Python 包。

```sh
python scripts/check.py
python -m pip install -r tests/requirements.txt
python -m playwright install chromium
python tests/visual.py
```

Linux 缺少系统依赖时可改用 `python -m playwright install --with-deps chromium`。可设置 CHROME_BIN 指定本机浏览器程序。

## 视觉回归

tests/baseline.txt 固定 V1.4 原始提交。测试从 Git 历史读取该快照，拦截浏览器请求并分别从原版和当前工作树提供静态文件，不访问线上站点。固定上海时区、中文语言与模拟时间，等待字体、插画及玻璃折射稳定后截图。

覆盖 README 中的八个页面，作品详情取 Polytour，博客阅读取个人主页设计思路。使用 1440 × 900 和 390 × 844 视口，分别渲染浅色、深色，共 32 组。任何整页尺寸或 RGB 像素差异、页面脚本错误、缺失资源、横向溢出都应排查。不同尺寸下保存原图与实测图，同尺寸下另附差异图。失败图片写入 test-results/，CI 保留五天。

基准独立于 VERSION。仅在设计变更经过确认后，单独评审基准提交变更。自动截图不能验证真机触控、音乐播放或所有弹窗，提交前还应手动检查主题切换、项目筛选与返回、日志展开、动态切换、阅读目录、好站分类和移动导航。
