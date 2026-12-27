# 第一阶段现状与 V1.4 基准

- 所有改动始于远端 main `0df6a204d5f08448683d411be6135412e6fddb9c`。新工作区与既有本地项目隔离；开始时无开放 PR 或其他远端开发分支。
- 原始视觉基准固定为 `413c5ebc5191a35ca98c98aeb507fff4550d4b5a`，不替换。
- 首轮 [GitHub Actions](https://github.com/duanap/duanfq/actions/runs/50703352323) 失败。任务没有步骤，工作日志 404，不能把它归因为应用代码或额度；仓库尚无注册的自托管 runner。
- Windows Node 22.23.3 / Python 3.12.10：原版阶段一静态检查通过。原始视觉脚本遇到桌面深色首页像素差异、390 × 844 作品详情横向溢出并中止。原报告没有将其标为全绿。
- 原工程依次加载 glass → mint → optics → pages，导航使用 hash，CSS 断点决定桌面或底部导航；浅色/深色展现独立插画。原 CSS 和素材的 Git 历史保留。
- 既有 `mint.*` 包括 mode、tab、reading、like、love + 动态 ID、reply + 动态 ID。演示评论只写浏览器本地。
- 音频为三个本地 MP3，同一页面生命周期保留 Audio 对象；图库、筛选、返回滚动、折射必须在真实浏览器验收。
