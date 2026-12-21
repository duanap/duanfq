# 朋友圈结构化编辑控件

`apps/admin/src/moments-fields.tsx` 不修改公共管理页，由管理页在朋友圈类型使用。示例：

```tsx
<MomentsFields
  key={entry?.id ?? "new-moment"}
  value={form.markdown}
  onChange={(markdown) => setForm((prior) => ({ ...prior, markdown }))}
  disabled={busy}
  onValidityChange={setMomentPublishReady}
/>
```

- `value` 保持现有后台表单的 Markdown 字段，主表单的标题、标识、草稿保存、审核与发布路径不变。实体改变或主动重置时请更新 React key；后台可将 readiness 接到即时发布和定时发布门禁。
- 结构化视图会回显日期、标签、照片及显式封面。默认封面取当前首张，照片支持排序和删除。结构化编辑只在字段通过验证时生成 JSON 头部以及纯文本正文，不会把照片键当成网址。原文在没有编辑的情况下不被重写。
- 原 Markdown 模式仍可读写；未知字段、重复键、无效资源不会被静默转换。无效原文可留作草稿，但 readiness 返回 false；已存储的正文仍须经过静态发布侧的独立验证。只读预览如需排除头部可用 `parseMomentFields(value)?.body ?? value`，不要把正文交给 HTML 插入接口。
- 公开资源选择只含现有仓库键，根目录公共图片和浅深色 WebP 已通过真实文件校验。增加新资源时应同步更新清单；正式图床、上传、部署与公共管理页整合不属于此组件提交。

隔离复跑：设置锁定 Node（如需要，`PORTAL_TEST_NODE`），安装项目依赖及其 Chromium 浏览器后执行 `python -B tests/moments-fields-e2e.py`。测试临时构建独立 React 页面且只绑定回环，模拟移动视口，不触碰其他后台功能或生产环境。
