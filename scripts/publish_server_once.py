"""在专用本机门户发布根中按 SQLite 水位构建、归档并安全切换。"""
from __future__ import annotations

import argparse
from contextlib import closing
import json
import os
from pathlib import Path
import secrets
import sqlite3
import subprocess
import sys

from blog_publish import PublishError, read_db
from blog_release_worker import JobError, acquire, atomic_json
from lifecycle_publish import ROOT, freeze
from record_local_release import archive_record, clean_head, record

sys.path.insert(0, str(ROOT / "deploy"))
import portal_ops as ops
from prepare_portal_server import prepare


def watermark(database):
    with closing(read_db(database)) as conn:
        conn.execute("BEGIN")
        event = conn.execute("SELECT COALESCE(MAX(id),0) FROM publication_events").fetchone()[0]
        site = conn.execute("SELECT published FROM site_settings_state WHERE id=1").fetchone()
        if not site or site[0] is None:
            raise PublishError("站点设置尚未发布；不会对外使用默认稿")
        return [event, site[0]]


def deliver(database, media, root, archive, front_health, api_health, *, node="node",
            build=record, package=prepare, switch=ops.swap, workspace=None):
    # This target must be an explicitly initialized new portal release tree. The
    # API process never receives permissions to write or switch this tree.
    live = ops.release_root(root)
    if ops.loopback(front_health).path not in ("", "/") or ops.loopback(api_health).path != "/health":
        raise PublishError("发布必须使用门户回环根路径和 API /health 探针")
    workspace = Path(workspace) if workspace is not None else ROOT / "test-results" / "server-worker"
    if not workspace.is_relative_to(ROOT / "test-results"):
        raise PublishError("发布工作区必须在专用源码树的 test-results 下")
    workspace.mkdir(mode=0o700, exist_ok=True)
    workspace = ops.existing(workspace, directory=True)
    ops.disjoint(workspace, live)
    archive = ops.existing(archive, directory=True)
    ops.disjoint(archive, live)
    journal = workspace / "publisher-state.json"
    with acquire(workspace):
        commit = clean_head()
        observed = watermark(database)
        active = ops.get_pointer(live, "current")
        signature = {"target": str(live), "source": commit, "watermark": observed}
        prior = None
        if os.path.lexists(journal):
            previous = ops.existing(journal, directory=False)
            if previous.stat().st_size > 8192:
                raise PublishError("本机发布状态不合法")
            prior = json.loads(previous.read_text(encoding="utf-8"))
            if prior.get("target") != str(live):
                raise PublishError("发布工作区已绑定其他站点专用目录")
        if prior and all(prior.get(key) == val for key, val in signature.items()):
            if prior.get("status") == "ready" and prior.get("release") == active:
                return {"status": "unchanged", "release": active}
            if prior.get("status") in {"failed", "processing"}:
                return {"status": "previous-build-failed-or-interrupted", "release": active}

        release = "server-" + commit[:8] + "-" + secrets.token_hex(8)
        atomic_json(journal, {**signature, "status": "processing", "release": release})
        batch = workspace / release
        batch.mkdir(mode=0o700)
        copied = batch / "source.sqlite"
        candidate = batch / release
        bundle = batch / "bundle"
        try:
            freeze(database, copied)
            if watermark(copied) != observed:
                atomic_json(journal, {**signature, "status": "superseded", "release": release})
                return {"status": "superseded", "release": active}
            build(copied, candidate, mode="production", release_id=release, node=node, live=True, media_dir=media)
            package(candidate, bundle, node, mode="production")
            if watermark(database) != observed or ops.get_pointer(live, "current") != active:
                atomic_json(journal, {**signature, "status": "superseded", "release": release})
                return {"status": "superseded", "release": active}
            archive_record(candidate, archive)
            ops.release_stage(live, bundle / "site", release)
            if watermark(database) != observed or ops.get_pointer(live, "current") != active:
                atomic_json(journal, {**signature, "status": "superseded", "release": release})
                return {"status": "superseded", "release": active}
            result = switch(live, release, front_health, api_health)
            atomic_json(journal, {**signature, "status": "ready", "release": release})
            return {"status": "ready", **result}
        except Exception:
            atomic_json(journal, {**signature, "status": "failed", "release": release})
            raise
        finally:
            # A frozen working copy may contain draft data and is never retained
            # in a release archive; only checked front-end output leaves the builder.
            if copied.is_file():
                copied.unlink()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    def required(name):
        return parser.add_argument("--" + name, required=True)
    required("database")
    required("media")
    required("root")
    required("archive")
    required("front-health")
    required("api-health")
    parser.add_argument("--node", default="node")
    args = parser.parse_args()
    try:
        result = deliver(args.database, args.media, args.root, args.archive, args.front_health, args.api_health, node=args.node)
        print(json.dumps(result, ensure_ascii=False))
        return 1 if result["status"] == "previous-build-failed-or-interrupted" else 0
    except (OSError, ValueError, sqlite3.Error, subprocess.SubprocessError, ops.OpsError, PublishError, JobError) as error:
        message = str(error) if isinstance(error, (ops.OpsError, PublishError, JobError)) else type(error).__name__
        print("本机发布停止；未修改数据库：" + message, file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
