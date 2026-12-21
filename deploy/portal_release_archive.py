"""独立本机静态工件保留与复验；不控制 DNS、站点、EdgeOne 或数据库。"""

from __future__ import annotations

import argparse
from datetime import datetime, timezone
import json
from pathlib import Path
import re
import sys

import portal_ops as ops

ROOT_MARKER = {"format": 1, "purpose": "portal-separate-static-archive"}
MANIFEST = "artifact-manifest.json"
MINIMUM = 20
GIT = re.compile(r"[0-9a-f]{40}")


def _load(path: Path, limit: int):
    path = ops.existing(path, directory=False)
    if path.stat().st_size > limit:
        raise ops.OpsError("清单过大")
    return json.loads(path.read_text(encoding="utf-8"))


def _init(raw):
    root = ops.exclusive(raw)
    with ops.output_lock(root), ops.staged(root) as partial:
        ops.write_json(partial / ops.MARKER, ROOT_MARKER)
        ops.private_dir(partial / "versions")
    return {"initialized": True}


def _root(raw):
    root = ops.existing(raw, directory=True)
    if _load(root / ops.MARKER, 256) != ROOT_MARKER:
        raise ops.OpsError("不是独立的静态工件保留目录")
    ops.existing(root / "versions", directory=True)
    return root


STATIC_SUFFIX = {".html", ".xml", ".txt", ".json", ".js", ".mjs", ".css", ".woff", ".woff2", ".jpg", ".jpeg", ".png", ".gif", ".svg", ".avif", ".webp", ".mp3", ".ico"}


def _static_allowed(key):
    ops.static_allowed(key)
    if Path(key).suffix.lower() not in STATIC_SUFFIX:
        raise ops.OpsError("只保留已生成的静态前后台工件")


def _assets(site):
    site = ops.existing(site, directory=True)
    found = {}
    for key, path in ops.files_in(site):
        _static_allowed(key)
        size, sha = ops.digest(path)
        found[key] = {"bytes": size, "sha256": sha}
    if not set(ops.REQUIRED) <= set(found):
        raise ops.OpsError("归档缺少必需的静态页面")
    return found


def _meta(commit, content_sha):
    if not isinstance(commit, str) or not GIT.fullmatch(commit):
        raise ops.OpsError("必须提供完整 Git 提交标识")
    if not isinstance(content_sha, str) or not ops.HEX.fullmatch(content_sha):
        raise ops.OpsError("必须提供公开内容快照的 SHA-256")


def _verify(location, release_id):
    if sorted(item.name for item in location.iterdir()) != [MANIFEST, "site"]:
        raise ops.OpsError("工件目录含缺失或多余项目")
    report = _load(location / MANIFEST, 16 * 1024 * 1024)
    keys = {"format", "id", "source_commit", "content_sha256", "created_utc", "files"}
    if not isinstance(report, dict) or set(report) != keys:
        raise ops.OpsError("无法识别工件清单格式")
    if report["format"] != 1 or report["id"] != release_id:
        raise ops.OpsError("工件身份或清单版本不一致")
    _meta(report["source_commit"], report["content_sha256"])
    if not isinstance(report["created_utc"], str):
        raise ops.OpsError("归档时刻无效")
    if datetime.fromisoformat(report["created_utc"]).tzinfo != timezone.utc:
        raise ops.OpsError("归档时刻不在 UTC")
    if _assets(location / "site") != report["files"]:
        raise ops.OpsError("工件的文件集合、长度或 SHA-256 不一致")
    return report


def save(raw, sources, release_id, commit, content_sha):
    root, src, key = _root(raw), ops.existing(sources, directory=True), ops.ident(release_id)
    _meta(commit, content_sha)
    ops.disjoint(root, src)
    dest = ops.exclusive(root / "versions" / key)
    expected = _assets(src)
    with ops.output_lock(dest), ops.staged(dest) as partial:
        ops.copy_tree(src, partial / "site", allowed=_static_allowed)
        record = {
            "format": 1,
            "id": key,
            "source_commit": commit,
            "content_sha256": content_sha,
            "created_utc": datetime.now(timezone.utc).isoformat(),
            "files": expected,
        }
        ops.write_json(partial / MANIFEST, record)
        _verify(partial, key)
    return {"archived": key, "fileCount": len(expected)}


def inventory(raw):
    root = _root(raw)
    verified = []
    for path in sorted((root / "versions").iterdir()):
        # 同一工具在原子入库失败时留下诊断副本，永远不把半成品计为可恢复。
        if path.name.startswith(".") and (".partial-" in path.name or path.name.endswith(".portal-ops-lock")):
            continue
        key = ops.ident(path.name)
        record = _verify(ops.existing(path, directory=True), key)
        verified.append({"id": key, "utc": record["created_utc"]})
    return {"verified": sorted(verified, key=lambda x: (x["utc"], x["id"])), "minimum": MINIMUM, "meetsMinimum": len(verified) >= MINIMUM}


def restore_local(raw, release_id, output):
    root, key, dest = _root(raw), ops.ident(release_id), ops.exclusive(output)
    ops.disjoint(root, dest)
    version = ops.existing(root / "versions" / key, directory=True)
    report = _verify(version, key)
    with ops.output_lock(dest), ops.staged(dest) as partial:
        copy = partial / "site"
        ops.copy_tree(version / "site", copy, allowed=_static_allowed)
        if _assets(copy) != report["files"]:
            raise ops.OpsError("恢复目录和归档哈希不一致")
        ops.write_json(partial / MANIFEST, report)
    return {"restored": key, "fileCount": len(report["files"])}


def main(argv=None):
    cli = argparse.ArgumentParser(description=__doc__)
    actions = cli.add_subparsers(dest="action", required=True)
    for name in ("init", "save", "inventory", "restore-local"):
        parser = actions.add_parser(name)
        parser.add_argument("--root", required=True)
        if name in ("save", "restore-local"):
            parser.add_argument("--id", required=True)
        if name == "save":
            parser.add_argument("--source", required=True)
            parser.add_argument("--commit", required=True)
            parser.add_argument("--content-sha256", required=True)
        if name == "restore-local":
            parser.add_argument("--output", required=True)
    args = cli.parse_args(argv)
    try:
        match args.action:
            case "init":
                result = _init(args.root)
            case "save":
                result = save(args.root, args.source, args.id, args.commit, args.content_sha256)
            case "restore-local":
                result = restore_local(args.root, args.id, args.output)
            case _:
                result = inventory(args.root)
        print(json.dumps(result, ensure_ascii=False))
        return 0 if args.action != "inventory" or result["meetsMinimum"] else 1
    except (ops.OpsError, ValueError, OSError) as error:
        print(str(error) if isinstance(error, ops.OpsError) else type(error).__name__, file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
