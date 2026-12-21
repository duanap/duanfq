"""独立本机静态工件保留与复验；不控制 DNS、站点、EdgeOne 或数据库。

restore-local 仅供归档审计、保留历史和本机取证，恢复目录不能当作发布候选。
rollback-preflight / restore-candidate 需要明确提供私有撤稿清单 --withdrawals：
{"format":1,"blocked_content_sha256":["某个包含已隐私撤回版本的64位快照SHA-256"]}
清单由负责撤回的人逐个登记所有包含撤回版本的快照，留在隔离受控目录；
不同工件 ID 引用同一已登记快照时一并阻断。只有确认为无撤回时才提供空列表，
不把缺失和空清单等同。预检不会对清单未登记的内容作保证，更不是在线切换许可。
隔离成功输出仍不得挂载到线上。既有云部署、CDN 缓存和第三方已下载内容
不在本工具控制范围；本工具不删除它们，也不能承诺它们已被清除。
"""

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
POLICY_LIMIT = 1024 * 1024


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


def _assets(site, *, frontend=False):
    site = ops.existing(site, directory=True)
    found = {}
    for key, path in ops.files_in(site):
        _static_allowed(key)
        size, sha = ops.digest(path)
        found[key] = {"bytes": size, "sha256": sha}
    required = (set(ops.REQUIRED) - {"admin/index.html"}) | {"works/index.html", "activity/moments/index.html", "activity/blog/index.html"} if frontend else set(ops.REQUIRED)
    if not required <= set(found):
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
    frontend = isinstance(report, dict) and report.get("format") == 2
    if frontend:
        keys.add("artifact_scope")
    if not isinstance(report, dict) or set(report) != keys:
        raise ops.OpsError("无法识别工件清单格式")
    if (report["format"] not in (1, 2) or report["id"] != release_id or (frontend and report["artifact_scope"] != "public-frontend")):
        raise ops.OpsError("工件身份或清单版本不一致")
    _meta(report["source_commit"], report["content_sha256"])
    if not isinstance(report["created_utc"], str):
        raise ops.OpsError("归档时刻无效")
    if datetime.fromisoformat(report["created_utc"]).tzinfo != timezone.utc:
        raise ops.OpsError("归档时刻不在 UTC")
    if _assets(location / "site", frontend=frontend) != report["files"]:
        raise ops.OpsError("工件的文件集合、长度或 SHA-256 不一致")
    return report


def save(raw, sources, release_id, commit, content_sha, *, expected_files=None, frontend=False):
    root, src, key = _root(raw), ops.existing(sources, directory=True), ops.ident(release_id)
    _meta(commit, content_sha)
    ops.disjoint(root, src)
    dest = ops.exclusive(root / "versions" / key)
    expected = _assets(src, frontend=frontend)
    if expected_files is not None and expected != expected_files:
        raise ops.OpsError("候选收据和待归档文件不一致")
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
        if frontend:
            record.update(format=2, artifact_scope="public-frontend")
        ops.write_json(partial / MANIFEST, record)
        _verify(partial, key)
    return {"archived": key, "fileCount": len(expected)}


def inventory(raw):
    root = _root(raw)
    verified = []
    frontends = []
    for path in sorted((root / "versions").iterdir()):
        # 同一工具在原子入库失败时留下诊断副本，永远不把半成品计为可恢复。
        if path.name.startswith(".") and (".partial-" in path.name or path.name.endswith(".portal-ops-lock")):
            continue
        key = ops.ident(path.name)
        record = _verify(ops.existing(path, directory=True), key)
        (frontends if record["format"] == 2 else verified).append({"id": key, "utc": record["created_utc"]})
    return {"verified": sorted(verified, key=lambda x: (x["utc"], x["id"])), "publicFrontendOnly": frontends, "minimum": MINIMUM, "meetsMinimum": len(verified) >= MINIMUM}


def _withdrawal_policy(raw):
    if raw is None:
        raise ops.OpsError("未提供撤稿清单，不能作为回退候选")

    def unique_fields(pairs):
        result = dict(pairs)
        if len(result) != len(pairs):
            raise ops.OpsError("撤稿清单含重复字段")
        return result

    path = ops.existing(raw, directory=False)
    with path.open("rb") as stream:
        data = stream.read(POLICY_LIMIT + 1)
    if len(data) > POLICY_LIMIT:
        raise ops.OpsError("撤稿清单过大")
    try:
        policy = json.loads(data.decode("utf-8"), object_pairs_hook=unique_fields)
    except (ValueError, RecursionError) as error:
        raise ops.OpsError("撤稿清单不是有效 JSON") from error
    if (
        not isinstance(policy, dict)
        or set(policy) != {"format", "blocked_content_sha256"}
        or type(policy["format"]) is not int
        or policy["format"] != 1
        or not isinstance(policy["blocked_content_sha256"], list)
    ):
        raise ops.OpsError("无法识别撤稿清单格式")
    hashes = policy["blocked_content_sha256"]
    if any(not isinstance(item, str) or not ops.HEX.fullmatch(item) for item in hashes):
        raise ops.OpsError("撤稿清单只能包含有效快照 SHA-256")
    blocked = set(hashes)
    if len(blocked) != len(hashes):
        raise ops.OpsError("撤稿清单含重复快照")
    return blocked


def _require_not_withdrawn(report, withdrawals):
    if report["content_sha256"] in _withdrawal_policy(withdrawals):
        raise ops.OpsError("快照涉及隐私撤回，不得作为回退候选")


def rollback_preflight(raw, release_id, withdrawals=None):
    root, key = _root(raw), ops.ident(release_id)
    version = ops.existing(root / "versions" / key, directory=True)
    _require_not_withdrawn(_verify(version, key), withdrawals)
    return {"id": key, "isolatedCandidateEligible": True, "onlineSwitchAuthorized": False}


def _restore(raw, release_id, output, verify_candidate=None):
    root, key, dest = _root(raw), ops.ident(release_id), ops.exclusive(output)
    ops.disjoint(root, dest)
    version = ops.existing(root / "versions" / key, directory=True)
    report = _verify(version, key)
    if verify_candidate:
        verify_candidate(report)  # 拒绝时不创建锁、临时目录或恢复目录。
    with ops.output_lock(dest), ops.staged(dest) as partial:
        copy = partial / "site"
        ops.copy_tree(version / "site", copy, allowed=_static_allowed)
        if _assets(copy, frontend=report["format"] == 2) != report["files"]:
            raise ops.OpsError("恢复目录和归档哈希不一致")
        ops.write_json(partial / MANIFEST, report)
        if verify_candidate:
            # 复制期间清单改变时，在原子公布隔离目录前再读一次。
            verify_candidate(report)
    return {"restored": key, "fileCount": len(report["files"])}


def restore_local(raw, release_id, output):
    return _restore(raw, release_id, output)


def restore_candidate(raw, release_id, output, withdrawals=None):
    result = _restore(
        raw, release_id, output, lambda report: _require_not_withdrawn(report, withdrawals)
    )
    return {**result, "onlineSwitchAuthorized": False}


def main(argv=None):
    cli = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    actions = cli.add_subparsers(dest="action", required=True)
    for name in ("init", "save", "inventory", "restore-local", "rollback-preflight", "restore-candidate"):
        parser = actions.add_parser(name)
        parser.add_argument("--root", required=True)
        if name in ("save", "restore-local", "rollback-preflight", "restore-candidate"):
            parser.add_argument("--id", required=True)
        if name == "save":
            parser.add_argument("--source", required=True)
            parser.add_argument("--commit", required=True)
            parser.add_argument("--content-sha256", required=True)
        if name in ("restore-local", "restore-candidate"):
            parser.add_argument("--output", required=True)
        if name in ("rollback-preflight", "restore-candidate"):
            parser.add_argument("--withdrawals", required=True)
    args = cli.parse_args(argv)
    try:
        match args.action:
            case "init":
                result = _init(args.root)
            case "save":
                result = save(args.root, args.source, args.id, args.commit, args.content_sha256)
            case "restore-local":
                result = restore_local(args.root, args.id, args.output)
            case "rollback-preflight":
                result = rollback_preflight(args.root, args.id, args.withdrawals)
            case "restore-candidate":
                result = restore_candidate(args.root, args.id, args.output, args.withdrawals)
            case _:
                result = inventory(args.root)
        print(json.dumps(result, ensure_ascii=False))
        return 0 if args.action != "inventory" or result["meetsMinimum"] else 1
    except (ops.OpsError, ValueError, OSError) as error:
        print(str(error) if isinstance(error, ops.OpsError) else type(error).__name__, file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
