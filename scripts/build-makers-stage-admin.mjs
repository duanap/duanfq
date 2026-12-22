import { createHash } from "node:crypto";
import {
  cp,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  writeFile,
} from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const repo = fileURLToPath(new URL("../", import.meta.url));
const require = createRequire(
  new URL("../apps/api/package.json", import.meta.url),
);
const ts = require("typescript");
const inputs = [
  "auth",
  "bounded-http-json",
  "web-session",
  "edge-cloud-admin-publish",
  "makers-publish",
  "makers-web-session",
  "edge-cloud-stage-admin",
];

export async function buildMakersStageAdmin() {
  const out = await mkdtemp(join(tmpdir(), "duanfq-stage-admin-preview-"));
  const lib = join(out, "cloud-functions", "lib", "stage-admin");
  await mkdir(lib, { recursive: true });
  for (const rel of [
    "package.json",
    "index.html",
    "cloud-functions/api/v1/admin/[[admin]].js",
  ]) {
    const target = join(out, rel);
    await mkdir(dirname(target), { recursive: true });
    await cp(join(repo, "staging", "makers-admin-write", rel), target, {
      errorOnExist: true,
      force: false,
    });
  }
  for (const stem of inputs) {
    const source = await readFile(
      join(repo, "apps", "api", "src", stem + ".ts"),
      "utf8",
    );
    const compiled = ts.transpileModule(source, {
      fileName: stem + ".ts",
      compilerOptions: {
        module: ts.ModuleKind.ESNext,
        target: ts.ScriptTarget.ES2022,
        rewriteRelativeImportExtensions: true,
        sourceMap: false,
      },
      reportDiagnostics: true,
    });
    if (
      compiled.diagnostics?.length ||
      /from ["'][^"']+\.ts["']/.test(compiled.outputText)
    )
      throw new Error("Makers Node 20 模块构建失败");
    await writeFile(join(lib, stem + ".js"), compiled.outputText, {
      flag: "wx",
    });
  }
  const entries = await readdir(out, { recursive: true, withFileTypes: true });
  const files = [];
  for (const entry of entries
    .filter((part) => part.isFile())
    .sort((a, b) => a.name.localeCompare(b.name))) {
    const file = join(entry.parentPath, entry.name);
    const data = await readFile(file);
    files.push({
      path: file.slice(out.length + 1).replaceAll("\\", "/"),
      bytes: data.length,
      sha256: createHash("sha256").update(data).digest("hex"),
    });
  }
  if (files.length !== inputs.length + 3)
    throw new Error("隔离后台工件文件数量不符");
  return { out, files };
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
)
  console.log(JSON.stringify(await buildMakersStageAdmin(), null, 2));
