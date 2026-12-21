import { readFileSync } from "node:fs";

// Fixed, checked-in rehearsal DDL only; never pass SQL from users, the network or a database.
export function rehearsalConsoleUnits() {
  return ["publish-rpc-v1.sql", "makers-publish-rpc-v1.sql"].map((file) => {
    const original = readFileSync(
      new URL(file, import.meta.url),
      "utf8",
    ).replace(/\r\n/g, "\n");
    const matched = original.match(
      /^(?:--[^\n]*\n)*\s*BEGIN;\n([\s\S]+)\nCOMMIT;\s*$/,
    );
    if (
      !matched ||
      matched[1].includes("$portal_unit$") ||
      matched[1].includes("$portal_ddl$")
    )
      throw new Error("隔离 SQL 模板格式已变化，必须重新复核");
    const statement =
      "DO $portal_unit$\nBEGIN\n  EXECUTE $portal_ddl$\n" +
      matched[1] +
      "\n$portal_ddl$;\nEND\n$portal_unit$;\n";
    if (Array.from(statement).length > 10000)
      throw new Error("隔离 SQL 模板超过每单元 10,000 字符");
    return { file, statement };
  });
}
