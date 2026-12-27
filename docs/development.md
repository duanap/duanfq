# 开发与验证

- [迁移前的记录](current-state.md)
- [架构、内容与预览发布](architecture.md)
- [验收与差异说明](testing.md)

使用 Node.js 22.23.4+、Corepack 和 Python 3.12。浏览器测试保持 Playwright 1.56 的 Chromium 基准；Linux 需要 Noto CJK 字体。

```sh
corepack pnpm install --frozen-lockfile
python -m pip install -r tests/requirements.txt
python -m playwright install chromium
corepack pnpm lint
corepack pnpm format:check
corepack pnpm check
corepack pnpm check:content
corepack pnpm test
corepack pnpm build
corepack pnpm test:e2e
corepack pnpm test:visual
corepack pnpm check:package
```

`VERSION` 是版本来源；修改后执行 `python scripts/check.py --sync` 同步 package.json，并明确记录 CHANGELOG.md。`tests/baseline.txt` 固定视觉基准，不随版本同步。
