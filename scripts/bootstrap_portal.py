"""首次自托管部署引导：迁移初始作者公开内容、发布初始站点设置并构建首个静态版本。

数据库须已由 apps/api/src/bootstrap.ts 初始化并建立首个管理员；运行前保持 API 停止。
重复执行可重试发布：已迁移且相同的文章会跳过，已发布的站点设置不会重复写入。
"""
from __future__ import annotations

import argparse
from contextlib import closing
import json
import os
from pathlib import Path
import sqlite3
import subprocess
import sys
from tempfile import TemporaryDirectory

from blog_publish import PublishError, ROOT, dest_path
from lifecycle_publish import migrate_chain, validate_frozen
import live_release


def _published_revision(database: Path) -> int | None:
    with closing(sqlite3.connect(f"file:{database}?mode=ro", uri=True)) as conn:
        table = conn.execute(
            "SELECT 1 FROM sqlite_schema WHERE type='table' AND name='site_settings_state'"
        ).fetchone()
        if not table:
            return None
        row = conn.execute(
            "SELECT published FROM site_settings_state WHERE id=1"
        ).fetchone()
        return None if not row or row[0] is None else int(row[0])


def bootstrap(
    database,
    admin,
    media_dir,
    release_root,
    *,
    node: str = "node",
    source_commit: str | None = None,
    keep: int = live_release.DEFAULT_KEEP,
    activate: bool = True,
    initialize_only: bool = False,
) -> dict:
    db = live_release.ops.existing(database, directory=False)
    media = live_release.ops.existing(media_dir, directory=True)
    root = live_release.release_root(release_root)
    username = admin.strip().lower() if isinstance(admin, str) else ""
    if not username:
        raise PublishError("必须指定已有管理员用户名")
    if initialize_only:
        if any((root / "releases").iterdir()) or any(media.iterdir()):
            raise PublishError("新站初始化需要空发布目录和空媒体目录")
        with closing(sqlite3.connect(db.as_uri() + "?mode=ro", uri=True)) as conn:
            try:
                admins = conn.execute("SELECT username FROM administrators").fetchall()
                used = any(conn.execute("SELECT 1 FROM " + table + " LIMIT 1").fetchone()
                           for table in ("documents", "published", "publication_events", "image_media"))
            except sqlite3.Error as error:
                raise PublishError("必须使用本项目新建的管理员库") from error
        if admins != [(username,)] or used or _published_revision(db) is not None:
            raise PublishError("拒绝对已有内容或管理员不匹配的数据库执行新站初始化")
    helper = ROOT / "scripts" / "publish_site_settings.mjs"
    if not helper.is_file():
        raise PublishError("缺少站点设置发布辅助脚本")
    with TemporaryDirectory(prefix=".portal-bootstrap-", dir=db.parent) as scratch:
        migrated = dest_path(Path(scratch) / "seed.sqlite")
        migration = migrate_chain(db, migrated)
        result = subprocess.run(
            [node, str(helper), str(migrated), username],
            cwd=ROOT, capture_output=True, text=True, encoding="utf-8", check=False,
        )
        if result.returncode:
            detail = (result.stderr or result.stdout or "").strip().splitlines()
            raise PublishError(detail[-1] if detail else "初始站点设置发布失败")
        try:
            published = json.loads(result.stdout.strip().splitlines()[-1])
        except (ValueError, IndexError) as error:
            raise PublishError("站点设置发布结果无效") from error
        revision = _published_revision(migrated)
        if revision is None:
            raise PublishError("初始站点设置尚未发布")
        validate_frozen(migrated)
        # 仅在校验通过后用 SQLite 在线备份写回原数据库；不替换正在使用的路径。
        with closing(sqlite3.connect(migrated)) as source, closing(sqlite3.connect(db)) as target:
            source.backup(target)
        validate_frozen(db)
    if initialize_only:
        return {"status": "initialized", "publishedRevision": revision, "siteSettings": published,
                "seed": migration}
    build = live_release.build_release(
        db, media, root, mode="production", node=node,
        source_commit=source_commit, keep=keep, activate=activate,
    )
    return {
        "status": "bootstrapped",
        "migration": migration,
        "siteSettings": published,
        "publishedRevision": revision,
        "release": build,
    }


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--database", required=True)
    parser.add_argument("--admin", required=True)
    parser.add_argument("--media-dir", required=True)
    parser.add_argument("--release-root", required=True)
    parser.add_argument("--node", default="node")
    parser.add_argument("--source-commit")
    parser.add_argument("--keep", type=int, default=live_release.DEFAULT_KEEP)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--initialize-only", action="store_true", help="仅将仓库内置内容写入新站管理员库，不构建、不切换")
    mode.add_argument("--staged-only", action="store_true", help="仅构建并暂存，不切换指针（排障用）")
    args = parser.parse_args(argv)
    try:
        os.umask(0o022)
        result = bootstrap(
            args.database, args.admin, args.media_dir, args.release_root,
            node=args.node, source_commit=args.source_commit,
            keep=args.keep, activate=not args.staged_only, initialize_only=args.initialize_only,
        )
    except Exception as error:  # noqa: BLE001 - 不向终端泄露内部堆栈
        print(json.dumps(
            {"status": "failed", "error": live_release.failure_message(error)},
            ensure_ascii=True, separators=(",", ":"),
        ))
        return 1
    print(json.dumps(result, ensure_ascii=True, separators=(",", ":")))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
