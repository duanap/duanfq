import { pathToFileURL } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { isAbsolute } from "node:path";
import { writeFileSync } from "node:fs";
import { readPublicSite } from "./site-settings.ts";

export function exportSite(database: string, out: string) {
  if (!isAbsolute(database) || !isAbsolute(out) || !out.endsWith(".json"))
    throw new Error("请输入隔离 SQLite 与独立快照的本地绝对路径");
  const db = new DatabaseSync(database, { readOnly: true });
  try {
    const site = readPublicSite(db);
    if (!site) throw new Error("尚无已发布设置；不会读取草稿代替");
    const data =
      JSON.stringify({
        format: 1,
        revision: site.revision,
        settings: site.settings,
      }) + "\n";
    writeFileSync(out, data, { flag: "wx", mode: 0o600 });
    return site.revision;
  } finally {
    db.close();
  }
}

if (
  process.argv[1] &&
  pathToFileURL(process.argv[1]).href === import.meta.url
) {
  const [database, out] = process.argv.slice(2);
  if (!database || !out)
    throw new Error(
      "用法：node site-export.ts <隔离数据库绝对路径> <未存在的站点快照.json>",
    );
  console.log(JSON.stringify({ publishedRevision: exportSite(database, out) }));
}
