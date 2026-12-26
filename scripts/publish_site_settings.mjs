import { existsSync, statSync } from "node:fs";
import { isAbsolute } from "node:path";
import { openStore } from "../apps/api/src/db.ts";

// 仅在本机部署初始化时使用：发布当前站点设置草稿（通常是自动迁移生成的修订 1）。
const [rawPath, rawUser] = process.argv.slice(2);
if (
  !rawPath ||
  !rawUser ||
  !isAbsolute(rawPath) ||
  !existsSync(rawPath) ||
  !statSync(rawPath).isFile()
) {
  console.error(
    "用法：node scripts/publish_site_settings.mjs <绝对 SQLite 文件> <管理员用户名>",
  );
  process.exit(2);
}
const username = rawUser.trim().toLowerCase();
let store;
try {
  store = openStore(rawPath);
  const admin = store.admin(username);
  if (!admin) throw new Error("管理员不存在");
  const current = store.siteSettings.public();
  const draft = store.siteSettings.draft();
  const published =
    current ?? store.siteSettings.publish(draft.revision, admin.id, Date.now());
  if (!published) throw new Error("站点设置发布失败");
  console.log(
    JSON.stringify({
      status: "published",
      revision: published.revision,
      updatedAt: published.updatedAt,
    }),
  );
} catch (error) {
  console.error(error instanceof Error ? error.message : "站点设置发布失败");
  process.exitCode = 1;
} finally {
  store?.close();
}
