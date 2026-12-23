"""原子记录隔离候选及其独立收据，不切换发布环境。"""
from __future__ import annotations

import argparse
from datetime import datetime, timezone
from hashlib import sha256
from urllib.parse import urlsplit
import json
from pathlib import Path
import re
import subprocess
import sys

from blog_publish import unique_object
from lifecycle_publish import (
    PRIVATE_INPUT_NAMES,
    ROOT,
    SNAPSHOTS,
    PublishError,
    build_candidate,
    git_head,
    target,
)

sys.path.insert(0, str(ROOT / "deploy"))
import portal_ops as ops
from portal_release_archive import _static_allowed, save as save_archive
from receipt_media import ORIGIN, IMAGE_PATH

RECEIPT = "candidate-receipt.json"
RECEIPT_MAX = 16 * 1024 * 1024
NEEDED = {"index.html", "404.html", "works/index.html", "activity/moments/index.html",
          "activity/blog/index.html", "sitemap.xml"}
METADATA = {"format", "mode", "sourceCommit", "schemaVersion", "contentRevision",
            "releaseId", "snapshots", "builtAt"}
ID = re.compile(r"[a-z0-9]+(?:-[a-z0-9]+)*")
GIT = re.compile(r"[0-9a-f]{40}")


def clean_head():
    status = subprocess.run(
        ["git", "status", "--porcelain", "--untracked-files=all"],
        cwd=ROOT, check=True, capture_output=True,
    )
    if status.stdout:
        raise PublishError("候选必须使用已清洁提交的源码，不能用旧 Git SHA 标记未提交文件")
    return git_head()


def allowed_id(value):
    if not isinstance(value, str) or len(value) > 64 or not ID.fullmatch(value):
        raise PublishError("候选 ID 应使用小写字母、数字和连字符")
    return value


def public_manifest(data):
    if not isinstance(data, dict) or set(data) != METADATA:
        raise PublishError("候选凭证只接受现有公开清单字段")
    values = data["snapshots"]
    if (
        data["mode"] not in ("preview", "production")
        or type(data["format"]) is not int or data["format"] != 1
        or type(data["schemaVersion"]) is not int or data["schemaVersion"] != 5
        or not isinstance(data["sourceCommit"], str) or not GIT.fullmatch(data["sourceCommit"])
        or not isinstance(data["builtAt"], str)
        or not isinstance(values, dict) or set(values) != set(SNAPSHOTS)
        or any(not isinstance(x, str) or not ops.HEX.fullmatch(x) for x in values.values())
    ):
        raise PublishError("候选凭证的模式、版本或摘要不合法")
    allowed_id(data["releaseId"])
    if not data["builtAt"].endswith("Z") or datetime.fromisoformat(data["builtAt"]).tzinfo != timezone.utc:
        raise PublishError("候选凭证构建戳必须是 UTC")
    ordered = "".join(f"{name}:{values[name]}\n" for name in SNAPSHOTS).encode("ascii")
    if sha256(ordered).hexdigest() != data["contentRevision"]:
        raise PublishError("候选内容修订与四项摘要不匹配")
    return data


def public_files(site):
    rows = {}
    for key, entry in ops.files_in(ops.existing(site, directory=True)):
        _static_allowed(key)
        if {part.lower() for part in Path(key).parts} & PRIVATE_INPUT_NAMES or entry.name.lower() == RECEIPT:
            raise PublishError("私有快照输入或凭证不能在静态公开目录")
        size, digest = ops.digest(entry)
        rows[key] = {"bytes": size, "sha256": digest}
    if not NEEDED <= rows.keys():
        raise PublishError("候选静态文件缺少关键页面")
    return rows


def check_media(data, files):
    if (
        not isinstance(data, dict) or set(data) not in ({"format", "local", "permanent"}, {"format", "local", "permanent", "server"})
        or type(data["format"]) is not int or data["format"] != 1
        or any(not isinstance(data[name], list)
               or not all(isinstance(path, str) for path in data[name])
               or data[name] != sorted(set(data[name]))
               for name in ("local", "permanent"))
    ):
        raise PublishError("媒体回执结构或顺序无效")
    if "server" in data:
        server = data["server"]
        if (not isinstance(server, dict) or not 1 <= len(server) <= 3000
                or any(not isinstance(digest, str) or not re.fullmatch(r"[0-9a-f]{64}", digest)
                       or not re.fullmatch(r"[0-9a-f]{64}", asset) for asset, digest in server.items())):
            raise PublishError("服务器媒体回执不合法")
    if any(not path.startswith("/") or path[1:] not in files for path in data["local"]):
        raise PublishError("公开快照引用的本地素材没有进入候选")
    origins = set()
    for address in data["permanent"]:
        url = urlsplit(address)
        origin = url.scheme + "://" + url.netloc
        if not ORIGIN.fullmatch(origin) or not IMAGE_PATH.fullmatch(url.path) or address != origin + url.path:
            raise PublishError("媒体回执出现无效永久主图")
        origins.add(origin)
    if len(origins) > 1:
        raise PublishError("媒体回执混用未统一授权的图床")
    return data


def prior_identity(manifest):
    return {name: manifest[name] for name in ("releaseId", "sourceCommit", "contentRevision")}


def verify(directory):
    item = ops.existing(directory, directory=True)
    if sorted(node.name for node in item.iterdir()) != [RECEIPT, "site"]:
        raise PublishError("候选目录必须只含私有收据和静态产物")
    file = ops.existing(item / RECEIPT, directory=False)
    with file.open("rb") as source:
        raw = source.read(RECEIPT_MAX + 1)
    if not 0 < len(raw) <= RECEIPT_MAX:
        raise PublishError("候选收据体积不合法")
    try:
        report = json.loads(raw.decode("utf-8"), object_pairs_hook=unique_object)
    except (ValueError, RecursionError):
        raise PublishError("候选收据 JSON 格式不合法或字段重复") from None
    keys = {"candidate", "scope", "validation", "deploymentId", "previousLocal", "files", "format"}
    if isinstance(report, dict) and report.get("format") == 2:
        keys.add("mediaReferences")
    if (
        not isinstance(report, dict)
        or set(report) != keys
        or report["scope"] != "local-candidate"
        or report["validation"] != "static-build-only"
        or report["deploymentId"] is not None
        or type(report["format"]) is not int or report["format"] not in {1, 2}
    ):
        raise PublishError("候选收据不符合本机静态构建范围")
    current = public_manifest(report["candidate"])
    if current["releaseId"] != item.name:
        raise PublishError("候选目录和凭证 ID 不一致")
    earlier = report["previousLocal"]
    if earlier is not None and (
        not isinstance(earlier, dict)
        or set(earlier) != {"releaseId", "sourceCommit", "contentRevision"}
        or not isinstance(earlier["sourceCommit"], str) or not GIT.fullmatch(earlier["sourceCommit"])
        or not isinstance(earlier["contentRevision"], str) or not ops.HEX.fullmatch(earlier["contentRevision"])
        or allowed_id(earlier["releaseId"]) == current["releaseId"]
    ):
        raise PublishError("前一成功候选的标识不合法")
    if public_files(item / "site") != report["files"]:
        raise PublishError("静态产物与本机收据的长度或 SHA-256 不一致")
    if report["format"] == 2:
        check_media(report["mediaReferences"], report["files"])
    return report


def record(database, directory, *, mode, release_id, previous=None, node="node", live=False, imgbed_origin=None, media_dir=None, builder=build_candidate):
    head = clean_head()
    dest = target(directory)
    allowed_id(release_id)
    if mode not in ("preview", "production") or dest.name != release_id:
        raise PublishError("候选输出名称须与严格模式发行 ID 一致")
    before = None
    if previous is not None:
        earlier_dir = ops.existing(previous, directory=True)
        if earlier_dir.parent != dest.parent or earlier_dir == dest:
            raise PublishError("前一候选必须是同一隔离目录中的独立版本")
        old = verify(earlier_dir)["candidate"]
        if old["mode"] != mode:
            raise PublishError("不同构建模式不能互相指作前一候选")
        before = prior_identity(old)
    with ops.output_lock(dest), ops.staged(dest) as draft:
        outputs = draft / "site"
        raw = builder(database, outputs, node=node, live=live, mode=mode, release_id=release_id, source_commit=head, include_media=True, imgbed_origin=imgbed_origin, **({"media_dir": media_dir} if media_dir is not None else {}))
        if not isinstance(raw, dict) or raw.get("status") != "isolated-candidate":
            raise PublishError("构建没有返回合法的本机候选")
        current = public_manifest(raw.get("manifest"))
        if current["releaseId"] != release_id or current["mode"] != mode or current["sourceCommit"] != head:
            raise PublishError("候选结果与已选模式或清洁源码不匹配")
        files = public_files(outputs)
        media = check_media(raw.get("mediaReferences"), files)
        report = {
            "format": 2, "candidate": current, "scope": "local-candidate",
            "validation": "static-build-only", "deploymentId": None,
            "previousLocal": before, "files": files, "mediaReferences": media,
        }
        if clean_head() != head:
            raise PublishError("源码在构建期间变化，不记录新候选")
        ops.write_json(draft / RECEIPT, report)
    return verify(dest)


def archive_record(directory, root):
    item = ops.existing(directory, directory=True)
    scope = (ROOT / "test-results").resolve()
    archive_root = ops.existing(root, directory=True)
    if not item.is_relative_to(scope) or not archive_root.is_relative_to(scope):
        raise PublishError("归档录入仅允许隔离演练目录")
    report = verify(item)
    current = report["candidate"]
    result = save_archive(
        archive_root, item / "site", current["releaseId"], current["sourceCommit"],
        current["contentRevision"], expected_files=report["files"], frontend=True,
    )
    return {**result, "scope": "local-candidate", "onlineSwitchAuthorized": False}


def main(argv=None):
    cli = argparse.ArgumentParser(description=__doc__)
    action = cli.add_subparsers(dest="action", required=True)
    emit = action.add_parser("record")
    emit.add_argument("--database", required=True)
    emit.add_argument("--out", required=True)
    emit.add_argument("--mode", choices=("preview", "production"), required=True)
    emit.add_argument("--release-id", required=True)
    emit.add_argument("--previous")
    emit.add_argument("--node", default="node")
    emit.add_argument("--imgbed-origin", help="only an explicitly approved HTTPS origin")
    emit.add_argument("--media-dir", help="private server media directory; required if any published server image is referenced")
    emit.add_argument("--live-interactions", action="store_true")
    check = action.add_parser("verify")
    check.add_argument("--candidate", required=True)
    archive = action.add_parser("archive")
    archive.add_argument("--candidate", required=True)
    archive.add_argument("--root", required=True)
    args = cli.parse_args(argv)
    try:
        if args.action == "archive":
            print(json.dumps(archive_record(args.candidate, args.root), ensure_ascii=False))
            return 0
        report = (verify(args.candidate) if args.action == "verify" else
                  record(args.database, args.out, mode=args.mode, release_id=args.release_id,
                         previous=args.previous, node=args.node, live=args.live_interactions,
                         imgbed_origin=args.imgbed_origin, media_dir=args.media_dir))
        print(json.dumps({k: v for k, v in report.items() if k != "files"}, ensure_ascii=False))
        return 0
    except (OSError, ValueError, subprocess.SubprocessError, ops.OpsError, PublishError) as error:
        print("本机候选未记录或核验失败：" + (
            str(error) if isinstance(error, (PublishError, ops.OpsError)) else type(error).__name__), file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
