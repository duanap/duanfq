"""单次运行个人门户新增的隔离云路线合同。不触发 CI、云端部署或视觉门槛。"""
from __future__ import annotations

import argparse
import json
import os
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory

ROOT = Path(__file__).resolve().parents[1]
PG_TESTS = (
    "tests/pg-migration.test.mjs",
    "tests/pg-publish-rpc.test.mjs",
    "tests/pg-logical-backup.test.mjs",
)
NODE20_SOURCES = (
    "apps/api/src/auth.ts",
    "apps/api/src/web-session.ts",
    "apps/api/src/edge-cloud-public-entry.test.ts",
    "apps/api/src/imgbed-upload.test.ts",
    "apps/api/src/makers-publish.ts",
)


def local_file(value):
    original = Path(value)
    if not original.is_absolute() or not original.is_file():
        raise argparse.ArgumentTypeError("需要已经验证的本机绝对文件路径")
    return original.resolve(strict=True)


def local_dir(value):
    original = Path(value)
    if not original.is_absolute() or not original.is_dir():
        raise argparse.ArgumentTypeError("需要已经验证的本机绝对目录")
    return original.resolve(strict=True)


def major(node):
    value = subprocess.check_output(
        [node, "-p", "process.versions.node"], cwd=ROOT, text=True
    ).strip()
    return int(value.split(".")[0])


def rehearse(args):
    if major(args.node22) != 22 or major(args.node20) != 20:
        raise ValueError("需要 Node 22 及官方云平台同主版本的 Node 20")
    if not (ROOT / "node_modules/typescript/bin/tsc").is_file():
        raise ValueError("仓库尚未安装锁定依赖；工具不自动安装")
    sdk_entry = args.sdk_package / "dist/index.js"
    if not sdk_entry.is_file():
        raise ValueError("未找到官方 SDK ESM 入口")
    scratch = ROOT / "test-results"
    scratch.mkdir(exist_ok=True)
    if scratch.is_symlink():
        raise ValueError("隔离目录不可为符号链接")

    # 不将用户可能用于真实环境的项目/云变量传进任何测试进程。
    deny = ("PORTAL_", "PUBLIC_PORTAL_", "MAKERS_", "DUANFQ_", "TENCENTCLOUD_", "EDGEONE_")
    env = {name: value for name, value in os.environ.items() if not name.upper().startswith(deny)}
    env["PYTHONUTF8"] = "1"
    env["PORTAL_TEST_NODE"] = str(args.node22)
    env["PORTAL_PGLITE_MODULE"] = str(args.pglite_module)
    env["PORTAL_MAKERS_PG_PACKAGE"] = str(args.sdk_package)
    env["PORTAL_TEST_PYTHON"] = sys.executable
    env["PATH"] = str(args.node22.parent) + os.pathsep + env.get("PATH", "")
    results = {}

    def step(label, command):
        print(f"== {label} ==", flush=True)
        try:
            result = subprocess.run(command, cwd=ROOT, env=env, timeout=240, check=False)
            results[label] = "passed" if result.returncode == 0 else f"failed ({result.returncode})"
        except (OSError, subprocess.TimeoutExpired) as error:
            results[label] = f"blocked: {type(error).__name__}"
        return results[label] == "passed"

    def pnpm(*tail):
        return [args.node22, args.corepack, "pnpm", *tail]

    def pg(*tail):
        return [args.node22, "--disable-warning=ExperimentalWarning", "--experimental-strip-types", *tail]

    with TemporaryDirectory(prefix="edgeone-local-rehearsal-", dir=scratch) as compiled:
        env["PORTAL_WEB_SESSION_JS"] = compiled
        env["PORTAL_MAKERS_PUBLISH_JS"] = str(Path(compiled) / "makers-publish.js")
        step("服务端和管理端类型", pnpm("-r", "typecheck"))
        step("本地 API", pnpm("--filter", "@duanfq/portal-api", "test"))
        step("PostgreSQL 迁移、发布和备份", pg("--test", *PG_TESTS))
        step("从 SQLite 到 PostgreSQL 与 SDK 的组合回环", pg(
            "tests/edge-public-content-pglite.mjs", sdk_entry, args.pglite_module,
        ))
        step("官方 Node20 SDK 合同", [
            args.node20, "--test", "tests/edgeone-makers-sdk-contract.mjs",
        ])
        if step("Node20 运行源文件编译", [
            args.node20, "node_modules/typescript/bin/tsc", *NODE20_SOURCES,
            "--target", "ES2022", "--module", "NodeNext", "--moduleResolution", "NodeNext",
            "--rewriteRelativeImportExtensions", "--typeRoots", "apps/api/node_modules/@types",
            "--strict", "--skipLibCheck", "--outDir", compiled,
        ]):
            step("Node20 会话、只读入口、图床、发布", [
                args.node20, "--test", "tests/web-session-contract.mjs",
                "tests/makers-publish-sdk-contract.mjs",
                str(Path(compiled) / "edge-cloud-public-entry.test.js"),
                str(Path(compiled) / "imgbed-upload.test.js"),
            ])
        else:
            results["Node20 会话、只读入口、图床、发布"] = "blocked: compile failed"
        step("本机静态归档", [sys.executable, "-B", "deploy/test_portal_release_archive.py"])
        step("本机候选收据", [sys.executable, "-B", "tests/test_record_local_release.py"])
        step("隔离发布与 Astro 候选前进水位", [sys.executable, "-B", "tests/blog-worker-e2e.py"])
    print(json.dumps({"scope": "local-only", "checks": results}, ensure_ascii=False, indent=2))
    return 0 if all(value == "passed" for value in results.values()) else 1


def main():
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("--node22", type=local_file, required=True)
    cli.add_argument("--node20", type=local_file, required=True)
    cli.add_argument("--corepack", type=local_file, required=True)
    cli.add_argument("--sdk-package", type=local_dir, required=True)
    cli.add_argument("--pglite-module", type=local_file, required=True)
    try:
        return rehearse(cli.parse_args())
    except (ValueError, OSError, subprocess.SubprocessError) as error:
        print(f"前置条件未满足：{type(error).__name__}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
