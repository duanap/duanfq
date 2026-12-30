"""自托管发布：冻结 SQLite 公开快照，构建前台与管理端静态产物，暂存并原子切换版本。

仅切换本地发布目录的 current/previous 软链接，不修改数据库、DNS 或 CDN 配置。
"""
from __future__ import annotations

import argparse
from contextlib import closing
from datetime import datetime, timezone
from hashlib import file_digest, sha256
import json
import os
from pathlib import Path
import re
import shutil
import sqlite3
import stat
import subprocess
import sys
from tempfile import mkdtemp, TemporaryDirectory
from uuid import uuid4

from blog_publish import PublishError, ROOT, read_db
from lifecycle_publish import (
    FULL_SHA,
    PRIVATE_INPUT_NAMES,
    RELEASE_ID,
    SNAPSHOTS,
    STRICT_MODES,
    freeze,
    stage_inputs,
    validate_frozen,
)
from receipt_media import collect_media_references

sys.path.insert(0, str(ROOT / "deploy"))
import portal_ops as ops  # noqa: E402

MARKER = ".portal-release-root"
MARKER_VALUE = {"format": 1, "purpose": "self-hosted-release"}
REQUIRED_PAGES = (
    "index.html",
    "404.html",
    "works/index.html",
    "activity/moments/index.html",
    "activity/blog/index.html",
    "sitemap.xml",
)
ADMIN_ASSETS = {".js", ".css", ".svg", ".png", ".webp", ".woff2"}
DEFAULT_KEEP = 5


def release_root(raw) -> Path:
    root = ops.existing(raw, directory=True)
    marker = root / MARKER
    if not marker.is_file() or ops.linked(marker) or marker.stat().st_size > 256:
        raise ops.OpsError("发布根目录尚未初始化；请先运行 live_release.py init --root <目录>")
    try:
        value = json.loads(marker.read_text(encoding="utf-8"))
    except (OSError, ValueError) as error:
        raise ops.OpsError("发布根目录标记不可读取") from error
    if value != MARKER_VALUE:
        raise ops.OpsError("发布根目录标记不匹配")
    releases = root / "releases"
    if not releases.is_dir() or ops.linked(releases):
        raise ops.OpsError("发布根目录缺少 releases 目录")
    return root


def init_root(raw) -> dict:
    root = ops.exclusive(raw)
    with ops.output_lock(root), ops.staged(root) as partial:
        ops.write_json(partial / MARKER, MARKER_VALUE, mode=0o644)
        releases = partial / "releases"
        releases.mkdir(mode=0o755)
        releases.chmod(0o755)
        ops.sync_dir(releases)
        partial.chmod(0o755)
    return {"initialized": True, "root": str(root)}


def release_path(key: str):
    ops.static_allowed(key)
    rel = ops.safe_relative(key)
    if any(part.casefold() in {name.casefold() for name in PRIVATE_INPUT_NAMES} for part in rel.parts):
        raise ops.OpsError("静态产物混入私有快照或凭证")
    return rel


def admin_path(key: str):
    ops.static_allowed(key)
    rel = ops.safe_relative(key)
    parts = rel.parts
    if parts and parts[0] == "admin":
        rest = parts[1:]
        if rest == ("index.html",):
            return rel
        if len(rest) == 2 and rest[0] == "assets" and Path(rest[1]).suffix in ADMIN_ASSETS:
            return rel
    if len(parts) == 2 and parts[0] == "assets" and Path(parts[1]).suffix in ADMIN_ASSETS:
        return rel
    if parts == ("index.html",):
        return rel
    raise ops.OpsError("管理端静态产物出现非预期文件")


def validate_rendered(rendered: Path) -> None:
    rendered = ops.existing(rendered, directory=True)
    for page in REQUIRED_PAGES:
        ops.existing(rendered / page, directory=False)
    ops.existing(rendered / "admin" / "index.html", directory=False)
    for key, _path in ops.files_in(rendered):
        if key.startswith("admin/"):
            admin_path(key)
        else:
            release_path(key)


def resolve_commit(explicit: str | None = None, *, source: Path = ROOT) -> str:
    value = explicit.strip() if explicit is not None else (os.environ.get("PORTAL_SOURCE_COMMIT") or "").strip()
    if value:
        if not FULL_SHA.fullmatch(value):
            raise PublishError("源码提交必须是 40 位小写十六进制 SHA")
        return value
    result = subprocess.run(
        ["git", "rev-parse", "--verify", "HEAD^{commit}"],
        cwd=source, check=False, capture_output=True, text=True,
    )
    commit = result.stdout.strip()
    if result.returncode or not FULL_SHA.fullmatch(commit):
        raise PublishError("无法确认源码 Git 提交；非 Git 部署请通过 PORTAL_SOURCE_COMMIT 提供 40 位提交 SHA")
    return commit


def new_release_id(mode: str, commit: str) -> str:
    stamp = datetime.now(timezone.utc).strftime("%Y%m%d%H%M%S")
    value = f"{mode}-{commit[:8]}-{stamp}-{uuid4().hex[:8]}"
    if len(value) > 64 or not RELEASE_ID.fullmatch(value):
        raise PublishError("自动生成的发行 ID 不合法")
    return ops.ident(value)


def stage_release(root: Path, rendered: Path, version: str, *, imported=False) -> Path:
    version = ops.ident(version)
    source = ops.existing(rendered, directory=True)
    target = ops.exclusive(root / "releases" / version)
    with ops.output_lock(target), ops.staged(target) as partial:
        for key, source_file in ops.files_in(source):
            if imported and key == ops.VERSION_FILE:
                continue
            if key.startswith("admin/"):
                admin_path(key)
            else:
                release_path(key)
            output = partial / Path(key)
            output.parent.mkdir(mode=0o755, parents=True, exist_ok=True)
            ops.copy_file(source_file, output, 0o644)
        for page in REQUIRED_PAGES:
            ops.existing(partial / page, directory=False)
        ops.existing(partial / "admin" / "index.html", directory=False)
        ops.write_json(partial / ops.VERSION_FILE, {"version": version}, mode=0o644)
        partial.chmod(0o755)
        ops.sync_dir(partial)
    return target


def activate_release(
    root: Path,
    version: str,
    *,
    pointer_fn=None,
    get_pointer_fn=None,
    verify=None,
) -> dict:
    """把 current 指向新版本，previous 指向原 current；失败时恢复原指针。"""
    pointer_fn = pointer_fn or ops.pointer
    get_pointer_fn = get_pointer_fn or ops.get_pointer
    if pointer_fn is ops.pointer and os.name == "nt":
        raise ops.OpsError("原子软链切换仅支持 Linux/Unix；Windows 仅可运行隔离构建测试")
    version = ops.ident(version)
    with ops.release_lock(root):
        old = get_pointer_fn(root, "current")
        previous = get_pointer_fn(root, "previous")
        ops.check_release(root, version)
        if old == version:
            return {"current": old, "previous": previous, "alreadyActive": True}
        next_previous = old if old is not None else previous
        switched_previous = False
        try:
            if next_previous != previous:
                pointer_fn(root, "previous", next_previous)
                switched_previous = True
            pointer_fn(root, "current", version)
            if verify:
                verify(version)
        except Exception as failure:
            try:
                pointer_fn(root, "current", old)
                if switched_previous:
                    pointer_fn(root, "previous", previous)
            except Exception as revert_failure:
                raise ops.OpsError("静态版本切换失败且恢复原指针也未成功；需人工核查") from revert_failure
            raise ops.OpsError("静态版本切换失败，已恢复原指针") from failure
        return {"current": version, "previous": next_previous}


def prune_releases(root: Path, keep: int, protect=()) -> list[str]:
    if type(keep) is not int or keep < 2:
        raise PublishError("保留版本数必须至少为 2，以保留当前版与上一版")
    releases = root / "releases"
    protected = {name for name in protect if isinstance(name, str)}
    valid = []
    for entry in sorted(releases.iterdir(), key=lambda item: item.name):
        if not ops.ID.fullmatch(entry.name) or ".." in entry.name:
            continue
        if ops.linked(entry) or not entry.is_dir():
            continue
        marker = entry / ops.VERSION_FILE
        try:
            if (not marker.is_file() or ops.linked(marker) or marker.stat().st_size > 256
                    or json.loads(marker.read_text(encoding="utf-8")) != {"version": entry.name}):
                continue
            if not all((entry / page).is_file() for page in (*REQUIRED_PAGES, "admin/index.html")):
                continue
        except (OSError, ValueError):
            continue
        valid.append(entry)
    protected_valid = {entry.name for entry in valid if entry.name in protected}
    budget = max(0, keep - len(protected_valid))
    valid.sort(key=lambda entry: (entry.stat().st_mtime_ns, entry.name), reverse=True)
    removed = []
    kept_extra = 0
    for entry in valid:
        if entry.name in protected:
            continue
        if kept_extra < budget:
            kept_extra += 1
            continue
        if entry.parent != releases or ops.linked(entry):
            continue
        try:
            shutil.rmtree(entry)
            removed.append(entry.name)
            receipt_path(root, entry.name).unlink(missing_ok=True)
        except OSError:
            continue
    return removed


def verify_live(version):
    front = ops.loopback(os.environ.get("PORTAL_FRONT_HEALTH", ""))
    api = ops.loopback(os.environ.get("PORTAL_API_HEALTH", ""))
    if front.path not in ("", "/") or api.path != "/health":
        raise PublishError("请配置前台回环根地址和 API /health 探针")
    ops.expect_json(front, "/" + ops.VERSION_FILE, {"version": version})
    ops.expect_json(api, "/health", {"data": {"healthy": True}})


def build_release(database, media_dir, release_root_dir, **options):
    from blog_release_worker import JobError, acquire
    root = release_root(release_root_dir)
    try:
        with acquire(root):
            return _build_release(database, media_dir, root, **options)
    except JobError as error:
        raise PublishError(str(error)) from error


def render_static(source, node, env, rendered):
    astro_package = source / "node_modules" / "astro"
    info = astro_package / "package.json"
    if not info.is_file():
        raise PublishError("请先在源码目录安装锁定依赖")
    astro = astro_package / json.loads(info.read_text(encoding="utf-8"))["bin"]["astro"]
    result = subprocess.run(
        [node, str(astro_package / astro), "build", "--outDir", str(rendered)],
        cwd=source, env=env, check=False, stdout=sys.stderr,
    )
    if result.returncode:
        raise PublishError("Astro 静态前台构建失败，保留上一版")
    admin_source = source / "apps" / "admin"
    vite_package = admin_source / "node_modules" / "vite"
    vite_info = vite_package / "package.json"
    if not vite_info.is_file():
        raise PublishError("请先在源码目录安装后台管理端依赖")
    vite_bin = json.loads(vite_info.read_text(encoding="utf-8")).get("bin")
    vite_entry = vite_bin.get("vite") if isinstance(vite_bin, dict) else vite_bin
    vite = vite_package / vite_entry if isinstance(vite_entry, str) else None
    if vite is None or not vite.is_file():
        raise PublishError("后台管理端构建入口无效")
    result = subprocess.run(
        [node, str(vite), "build", "--outDir", str(rendered / "admin"),
         "--configLoader", "native", "--bypass-lock"],
        cwd=admin_source, env=env, check=False, stdout=sys.stderr,
    )
    if result.returncode:
        raise PublishError("管理端静态构建失败，保留上一版")


def _build_release(
    database,
    media_dir,
    release_root_dir,
    *,
    mode: str = "production",
    node: str = "node",
    source_commit: str | None = None,
    release_id: str | None = None,
    keep: int = DEFAULT_KEEP,
    activate: bool = True,
    source: Path = ROOT,
) -> dict:
    if mode not in STRICT_MODES:
        raise PublishError("实时发布只允许 production 或 preview 模式")
    if type(keep) is not int or keep < 2:
        raise PublishError("保留版本数必须至少为 2，以保留当前版与上一版")
    root = release_root(release_root_dir)
    database = ops.existing(database, directory=False)
    media = Path(media_dir)
    if not media.is_absolute() or ".." in media.parts:
        raise PublishError("媒体目录必须是绝对路径")
    commit = resolve_commit(source_commit, source=source)
    version = ops.ident(release_id) if release_id is not None else new_release_id(mode, commit)
    if release_id is not None and (len(version) > 64 or not RELEASE_ID.fullmatch(version)):
        raise PublishError("发行 ID 只能使用小写字母、数字和单个连字符")
    temp = Path(mkdtemp(prefix=".live-build-", dir=root))
    try:
        frozen = temp / "release.sqlite"
        freeze(database, frozen)
        validate_frozen(frozen)
        with closing(read_db(frozen)) as conn:
            exists = conn.execute(
                "SELECT 1 FROM sqlite_schema WHERE type='table' AND name='site_settings_state'"
            ).fetchone()
            published = exists and conn.execute(
                "SELECT published FROM site_settings_state WHERE id=1"
            ).fetchone()
        if not (published and published[0] is not None):
            raise PublishError("站点设置尚未发布；请先在后台发布站点设置")
        env = {
            key: value for key, value in os.environ.items()
            if key not in {
                *SNAPSHOTS.values(), "PORTAL_BUILD_MODE", "PORTAL_RELEASE_MANIFEST",
                "PUBLIC_PORTAL_INTERACTIONS", "PUBLIC_PORTAL_READ_ONLY_COMMENTS",
                "PUBLIC_PORTAL_READ_ONLY_FRIENDS",
            }
        }
        env["ASTRO_TELEMETRY_DISABLED"] = "1"
        # Bound native worker pools independently of the host CPU count.
        env.update(RAYON_NUM_THREADS="1", GOMAXPROCS="1", UV_THREADPOOL_SIZE="2",
                   VIPS_CONCURRENCY="1", MALLOC_ARENA_MAX="2")
        env["PUBLIC_PORTAL_INTERACTIONS"] = "1"
        inputs = temp / "inputs"
        _fingerprint, manifest = stage_inputs(
            frozen, inputs, node=node, env=env, mode=mode,
            source_commit=commit, release_id=version, commit=commit,
        )
        media_receipt = collect_media_references(inputs, server_db=frozen, media_dir=media)
        rendered = temp / "rendered"
        builder = os.environ.get("PORTAL_BUILD_SSH", "").strip()
        if "PORTAL_CNB_FILE" in os.environ:
            if builder or mode != "production" or not activate:
                raise PublishError("CNB 模式与其他构建方式互斥")
            from cnb_publish import dispatch
            active = ops.get_pointer(root, "current")
            if active and receipt_path(root, active).is_file() and not (root / ".withdraw-pending").exists():
                old = json.loads(receipt_path(root, active).read_bytes())
                if (old.get("commit") == commit and old.get("revision") == manifest["contentRevision"]
                        and old.get("mode") == mode and old.get("media") == media_receipt
                        and old.get("files") == inventory(root / "releases" / active)):
                    verify_live(active)
                    from publish_server_once import watermark
                    if watermark(database) != watermark(frozen):
                        raise PublishError("发布内容已变更")
                    return dict(status="published", releaseId=active, sourceCommit=commit,
                                previous=ops.get_pointer(root,"previous"),
                                contentRevision=old["revision"], builtAt=old.get("builtAt", manifest["builtAt"]))
            manifest = dispatch(root, inputs, manifest, rendered)
            version = ops.ident(manifest["releaseId"])
        elif builder:
            from remote_build import request_build
            request_build(builder, inputs, manifest, rendered)
        else:
            render_static(source, node, env, rendered)
        validate_rendered(rendered)
        if activate:
            from publish_server_once import watermark
            if watermark(database) != watermark(frozen):
                raise PublishError("构建期间已发布内容发生变化，请重新发布")
        staged = stage_release(root, rendered, version)
        receipt_hash = save_receipt(root, version, {
            "format": 1, "mode": mode, "version": version, "commit": commit,
            "revision": manifest["contentRevision"], "media": media_receipt, "builtAt": manifest["builtAt"],
            "files": inventory(staged),
        })
        if activate:
            def verify_current(target):
                verify_live(target)
                if watermark(database) != watermark(frozen):
                    raise PublishError("切换期间发布内容已更新")
            pointers = activate_release(root, version, verify=verify_current)
            if "PORTAL_CNB_FILE" in os.environ:
                from cnb_publish import confirmed
                confirmed(root)
            prune_releases(root, keep, protect=(pointers["current"], pointers["previous"]))
        else:
            pointers = {"current": None, "previous": None}
        return {
            "status": "published" if activate else "staged",
            "releaseId": version,
            "receiptSha256": receipt_hash,
            "previous": pointers["previous"],
            "mode": mode,
            "sourceCommit": commit,
            "contentRevision": manifest["contentRevision"],
            "builtAt": manifest["builtAt"],
            "mediaReferences": {
                "local": len(media_receipt["local"]),
                "server": len(media_receipt.get("server", {})),
            },
        }
    finally:
        def unlock_and_remove(func, failed_path, _exc):
            try:
                os.chmod(failed_path, stat.S_IREAD | stat.S_IWRITE)
                func(failed_path)
            except OSError:
                pass

        # Windows 上冻结快照为只读，先补写权限再清理临时目录。
        try:
            if sys.version_info >= (3, 12):
                shutil.rmtree(temp, onexc=unlock_and_remove)
            else:
                shutil.rmtree(temp, onerror=unlock_and_remove)
        except OSError:
            # 临时目录清理失败不能掩盖构建结果或原始错误；残留目录位于私有发布根内。
            print(f"警告：无法清理临时构建目录 {temp.name}", file=sys.stderr)


def receipt_path(root, version):
    return root / (".receipt-" + ops.ident(version) + ".json")


def inventory(directory):
    return {key: list(ops.digest(path)) for key, path in ops.files_in(directory)}


def save_receipt(root, version, receipt):
    path = receipt_path(root, version)
    ops.write_json(path, receipt)
    return ops.digest(path)[1]


def check_content(database, media, root, receipt, node):
    from publish_server_once import watermark
    with TemporaryDirectory(dir=root, prefix=".verify-") as work:
        frozen = Path(work) / "snapshot.sqlite"
        inputs = Path(work) / "inputs"
        freeze(database, frozen)
        _, current = stage_inputs(frozen, inputs, node=node, env=os.environ.copy(),
                                  mode="production", commit=receipt["commit"],
                                  release_id=receipt["version"])
        if current["contentRevision"] != receipt["revision"]:
            raise PublishError("公开内容已改变，禁止恢复旧快照")
        if collect_media_references(inputs, server_db=frozen, media_dir=media) != receipt["media"]:
            raise PublishError("媒体引用或文件已改变")
        return watermark(frozen)


def switch_verified(args):
    """Operate only on a self-hosted root. Never restore a database or run a build."""
    from blog_release_worker import acquire, JobError
    from publish_server_once import watermark
    root = release_root(args.release_root)
    database = ops.existing(args.database, directory=False)
    media = ops.existing(args.media_dir, directory=True)
    importing = args.action == "promote"
    source = release_root(args.from_root) if importing else root
    if importing:
        ops.disjoint(source, root)
    version = ops.ident(args.version)
    try:
        with acquire(root):
            active = ops.get_pointer(root, "current")
            if active != args.expected_current or active == version:
                raise PublishError("当前版本与预期不一致或目标已生效")
            if not importing and (not active or ops.get_pointer(root, "previous") != version):
                raise PublishError("只允许回滚到已确认的上一版本")
            path = ops.existing(receipt_path(source, version), directory=False)
            with path.open("rb") as stream:
                raw = stream.read(8 * 1024 * 1024 + 1)
            if len(raw) > 8 * 1024 * 1024 or sha256(raw).hexdigest() != args.receipt_sha256:
                raise PublishError("版本收据摘要不匹配")
            receipt = json.loads(raw)
            if (receipt.get("format") != 1 or receipt.get("version") != version
                    or receipt.get("mode") != "production"):
                raise PublishError("目标不是对应的生产版本")
            ops.check_release(source, version)
            directory = ops.existing(source / "releases" / version, directory=True)
            if inventory(directory) != receipt["files"]:
                raise PublishError("产物文件清单不匹配")
            observed = check_content(database, media, root, receipt, args.node)
            if importing:
                staged = stage_release(root, directory, version, imported=True)
                if inventory(staged) != receipt["files"]:
                    raise PublishError("复制后文件不一致")
                ops.copy_file(path, receipt_path(root, version), 0o600)
                if ops.digest(receipt_path(root, version))[1] != args.receipt_sha256:
                    raise PublishError("复制后收据不一致")
            if watermark(database) != observed:
                raise PublishError("切换前内容已改变")
            def probe(target):
                verify_live(target)
                if watermark(database) != observed:
                    raise PublishError("切换期间内容已改变")
            result = activate_release(root, version, verify=probe)
            if importing:
                prune_releases(root, args.keep, result.values())
            return {"status": args.action, "sourceCommit": receipt["commit"], **result}
    except JobError as error:
        raise PublishError(str(error)) from error


def failure_message(error: BaseException) -> str:
    if isinstance(error, (PublishError, ops.OpsError, ValueError)):
        return str(error)
    if isinstance(error, OSError):
        return f"文件或系统操作失败：{error.strerror or type(error).__name__}"
    return f"发布过程发生内部错误：{type(error).__name__}"


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    sub = parser.add_subparsers(dest="action", required=True)
    init = sub.add_parser("init")
    init.add_argument("--root", required=True)
    publish = sub.add_parser("publish")
    publish.add_argument("--database", required=True)
    publish.add_argument("--media-dir", required=True)
    publish.add_argument("--release-root", required=True)
    publish.add_argument("--mode", choices=sorted(STRICT_MODES), default="production")
    publish.add_argument("--node", default="node")
    publish.add_argument("--source-commit")
    publish.add_argument("--release-id")
    publish.add_argument("--keep", type=int, default=DEFAULT_KEEP)
    publish.add_argument("--staged-only", action="store_true", help="仅构建并暂存，不切换指针（排障用）")
    for command in ("promote", "rollback"):
        switch = sub.add_parser(command)
        for option in ("database", "media-dir", "release-root", "version", "receipt-sha256"):
            switch.add_argument("--" + option, required=True)
        switch.add_argument("--node", default="node")
        guard = switch.add_mutually_exclusive_group(required=True)
        guard.add_argument("--expected-current")
        if command == "promote":
            guard.add_argument("--initial", action="store_true")
            switch.add_argument("--from-root", required=True)
            switch.add_argument("--keep", type=int, default=5)
    args = parser.parse_args(argv)
    try:
        # 服务 unit 使用 UMask=0077 保护数据库/媒体；公开静态产物必须按显式 0644/0755 创建，
        # 才能在纯只读源码的 systemd 沙箱中由 Nginx 读取。
        os.umask(0o022)
        if args.action == "init":
            result = init_root(args.root)
        elif args.action in ("promote", "rollback"):
            if getattr(args, "keep", 5) < 2:
                raise PublishError("至少保留两个版本")
            result = switch_verified(args)
        else:
            result = build_release(
                args.database, args.media_dir, args.release_root,
                mode=args.mode, node=args.node, source_commit=args.source_commit,
                release_id=args.release_id, keep=args.keep,
                activate=not args.staged_only,
            )
    except Exception as error:  # noqa: BLE001 - 返回受控状态，避免向后台泄露堆栈
        print(json.dumps({"status": "failed", "error": failure_message(error)}, ensure_ascii=True, separators=(",", ":")))
        return 1
    print(json.dumps(result, ensure_ascii=True, separators=(",", ":")))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
