"""Prepare a verified Astro + React + Fastify server bundle, without deploying it."""
import argparse
import json
from pathlib import Path
import subprocess
import sys

import portal_ops as ops

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "scripts"))
from record_local_release import clean_head, verify  # noqa: E402
from blog_publish import PublishError  # noqa: E402

ADMIN_SOURCE = ROOT / "apps" / "admin"
REQUIRED = ("index.html", "404.html", "sitemap.xml")
FORBIDDEN = {"api", "admin", "runtime", "_private", "candidate-receipt.json"}
API_FILES = (
    "package.json", "pnpm-lock.yaml", "pnpm-workspace.yaml",
    "apps/api/package.json", "apps/admin/package.json",
    "src/lib/site-contract.ts", "src/lib/admin-overview-contract.ts",
)
TEMPLATES = (
    "portal-server.service.example",
    "portal-server.nginx.conf.example",
    "portal-server.env.example",
    "portal_ops.py",
)


def build_admin(out: Path, node: str):
    vite = ADMIN_SOURCE / "node_modules" / "vite" / "bin" / "vite.js"
    subprocess.run(
        [node, str(vite), "build", "--outDir", str(out)],
        cwd=ADMIN_SOURCE, check=True,
    )


def copy_runtime(target: Path):
    target.mkdir(mode=0o700)
    runtime = ROOT / "apps/api/src"
    # Exclude the dormant serverless adapters from the deployed server tree.
    files = (*API_FILES, *(
        path.relative_to(ROOT).as_posix()
        for path in sorted(runtime.glob("*.ts"))
        if not path.name.endswith(".test.ts")
        and not path.name.startswith(("makers-", "edge-", "imgbed-"))
    ))
    for name in files:
        source = ops.existing(ROOT / name, directory=False)
        path = target / name
        path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
        ops.copy_file(source, path, 0o600)
    for name in TEMPLATES:
        path = target / "deploy" / name
        path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
        ops.copy_file(ops.existing(ROOT / "deploy" / name, directory=False), path, 0o600)


def public_path(name: str):
    ops.static_allowed(name)
    if ops.safe_relative(name).parts[0].casefold() in FORBIDDEN:
        raise ops.OpsError("前台构建包混入后台、API、运行时或私有收据")


def admin_path(name: str):
    ops.static_allowed(name)
    if name != "index.html" and not (
        name.startswith("assets/") and Path(name).suffix in {".js", ".css", ".svg", ".png", ".webp", ".woff2"}
    ):
        raise ops.OpsError("管理端出现非预期文件，拒绝打包")


def prepare(candidate, output, node, *, mode, builder=build_admin, verify_receipt=verify, get_head=clean_head):
    source = ops.existing(candidate, directory=True)
    target = ops.exclusive(output)
    ops.disjoint(source, target)
    if mode not in {"preview", "production"}:
        raise ops.OpsError("必须明确区分 preview 与 production")
    if target.is_relative_to(ROOT) and not target.is_relative_to(ROOT / "test-results"):
        raise ops.OpsError("仓库内输出仅允许 test-results，不污染源码")
    report = verify_receipt(source)
    item = report["candidate"]
    commit = get_head()
    if report["format"] != 2 or item["mode"] != mode or item["sourceCommit"] != commit:
        raise ops.OpsError("必须使用本次干净源码的同模式新版严格收据")
    if report.get("mediaReferences", {}).get("permanent"):
        raise ops.OpsError("服务器候选不能依赖第三方图床引用")
    for page in REQUIRED:
        ops.existing(source / "site" / page, directory=False)
    with ops.output_lock(target), ops.staged(target) as staging:
        site = staging / "site"
        ops.copy_tree(source / "site", site, private=False, allowed=public_path)
        for name, path in ops.files_in(site):
            byte_count, sha256 = ops.digest(path)
            if name not in report["files"] or report["files"][name] != {"bytes": byte_count, "sha256": sha256}:
                raise ops.OpsError("前台复制后的文件与私有收据不匹配")
        if len(list(ops.files_in(site))) != len(report["files"]):
            raise ops.OpsError("前台复制期间文件集合改变")
        scratch = staging / "admin-build"
        builder(scratch, node)
        existing_admin = ops.existing(scratch, directory=True)
        ops.existing(existing_admin / "index.html", directory=False)
        for name, _ in ops.files_in(existing_admin):
            admin_path(name)
        existing_admin.rename(site / "admin")
        copy_runtime(staging / "api")
        if commit != get_head():
            raise ops.OpsError("构建期间源码改变，不发布候选")
        files = {}
        for name, path in ops.files_in(staging):
            byte_count, sha256 = ops.digest(path)
            files[name] = {"bytes": byte_count, "sha256": sha256}
        ops.write_json(staging / "SERVER-BUNDLE.json", {
            "format": 1, "scope": "prepared-not-deployed", "mode": mode,
            "sourceCommit": commit, "releaseId": item["releaseId"],
            "contentRevision": item["contentRevision"], "files": files,
        })
    return {"status": "prepared-not-deployed", "siteFiles": sum(x.startswith("site/") for x in files), "apiFiles": sum(x.startswith("api/") for x in files), "commit": commit}


def main():
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("--candidate", required=True)
    cli.add_argument("--out", required=True)
    cli.add_argument("--mode", choices=["preview", "production"], required=True)
    cli.add_argument("--node", default="node")
    args = cli.parse_args()
    try:
        print(json.dumps(prepare(args.candidate, args.out, args.node, mode=args.mode), ensure_ascii=False))
    except (PublishError, ops.OpsError, OSError, ValueError, subprocess.CalledProcessError) as error:
        cli.exit(1, "未生成可部署候选：" + str(error) + "\n")


if __name__ == "__main__":
    main()
