"""用真实 WAL 数据库、二进制附件、回环 HTTP 和 Linux 软链验证演练。"""

from __future__ import annotations

from contextlib import contextmanager
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import sqlite3
import sys
from tempfile import TemporaryDirectory
from threading import Thread
import unittest
from unittest.mock import patch
from urllib.error import HTTPError
from urllib.request import urlopen

import portal_ops as ops


class FixtureHandler(SimpleHTTPRequestHandler):
    def do_GET(self):
        if self.path == "/health":
            self.reply({"data": {"healthy": True}})
            return
        if self.path == "/bad-health":
            self.send_error(503)
            return
        if self.path == "/" + ops.VERSION_FILE:
            marker = Path(self.directory) / ops.VERSION_FILE
            if marker.exists() and json.loads(marker.read_text(encoding="utf-8"))["version"] == "broken":
                self.send_error(503)
                return
        super().do_GET()

    def log_message(self, *_args):
        pass

    def reply(self, payload):
        raw = json.dumps(payload).encode("utf-8")
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)


@contextmanager
def local_http(path):
    server = ThreadingHTTPServer(("127.0.0.1", 0), partial(FixtureHandler, directory=str(path)))
    thread = Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        yield f"http://127.0.0.1:{server.server_address[1]}"
    finally:
        server.shutdown()
        thread.join()
        server.server_close()


def fixture_static(root, label):
    paths = list(ops.REQUIRED) + ["assets/style.css"]
    for name in paths:
        path = root / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(label + " " + name, encoding="utf-8")
    return root


class OpsTests(unittest.TestCase):
    def setUp(self):
        self.temp = TemporaryDirectory(prefix="duanfq-ops-rehearsal-")
        self.addCleanup(self.temp.cleanup)
        self.path = Path(self.temp.name).resolve()

    def make_database(self):
        file = self.path / "fixture.sqlite"
        live = sqlite3.connect(file)
        self.addCleanup(live.close)
        live.executescript("""
            PRAGMA journal_mode=WAL;
            PRAGMA wal_autocheckpoint=0;
            PRAGMA foreign_keys=ON;
            CREATE TABLE documents(id INTEGER PRIMARY KEY, kind TEXT NOT NULL);
            CREATE TABLE comments(id INTEGER PRIMARY KEY, document_id INTEGER NOT NULL REFERENCES documents(id));
            CREATE TABLE reactions(id INTEGER PRIMARY KEY, document_id INTEGER NOT NULL REFERENCES documents(id));
            CREATE TABLE administrators(id INTEGER PRIMARY KEY, username TEXT);
            CREATE TABLE site_settings(key TEXT PRIMARY KEY, value TEXT);
            INSERT INTO documents VALUES(1, 'post'),(2,'moment'),(3,'project');
            INSERT INTO comments VALUES(1,1);
            INSERT INTO reactions VALUES(1,2);
            INSERT INTO administrators VALUES(1,'isolated-example');
            INSERT INTO site_settings VALUES('site_title','隔离演练');
        """)
        return file, live

    def test_wal_with_open_writer_round_trip(self):
        db, live = self.make_database()
        live.execute("BEGIN IMMEDIATE")
        live.execute("INSERT INTO documents VALUES(4,'uncommitted')")
        media, config = self.path / "uploads", self.path / "settings"
        media.mkdir()
        config.mkdir()
        (media / "fixture.bin").write_bytes(b"\0\1\2\3")
        (config / "sample.txt").write_text("只用于测试", encoding="utf-8")
        backup, restore = self.path / "checkpoint", self.path / "recovered"
        saved = ops.backup(str(db), str(backup), "2.0.0-rc.1", str(media), str(config))
        self.assertEqual(saved["tables"]["documents"], 3, "备份不允许读取未提交写入")
        live.rollback()
        live.execute("INSERT INTO documents VALUES(4,'published_after_backup')")
        live.commit()
        self.assertEqual(ops.inspect_backup(str(backup))["manifest_sha256"], saved["manifest_sha256"])
        recovered = ops.restore(str(backup), str(restore))
        self.assertEqual(recovered["manifest_sha256"], saved["manifest_sha256"])
        self.assertFalse((backup / "portal.sqlite-wal").exists())
        self.assertEqual((restore / "media/fixture.bin").read_bytes(), b"\0\1\2\3")
        self.assertTrue((restore / "config/sample.txt").is_file())
        target = sqlite3.connect(restore / "portal.sqlite")
        try:
            self.assertEqual(target.execute("SELECT kind FROM documents ORDER BY id").fetchall(), [("post",),("moment",),("project",)])
            self.assertEqual(target.execute("SELECT value FROM site_settings").fetchone()[0], "隔离演练")
        finally:
            target.close()
        self.assertEqual(live.execute("SELECT count(*) FROM documents").fetchone()[0], 4)
        with self.assertRaises(ops.OpsError):
            ops.restore(str(backup), str(restore))
        with self.assertRaises(ops.OpsError):
            ops.backup(str(db), str(backup), "2.0.0-rc.1")
        print(f"\n实际演练：备份 {saved['seconds']} 秒，恢复 {recovered['seconds']} 秒，逐文件 {saved['bytes']} 字节；清单 SHA-256 {saved['manifest_sha256']}")

    def test_tamper_and_traversal_refused(self):
        db, _ = self.make_database()
        media = self.path / "uploads"
        media.mkdir()
        (media / "fixture.bin").write_bytes(b"good")
        backup = self.path / "checkpoint"
        ops.backup(str(db), str(backup), "test-v1", str(media))
        (backup / "media/fixture.bin").write_bytes(b"evil")
        with self.assertRaisesRegex(ops.OpsError, "校验"):
            ops.restore(str(backup), str(self.path / "never-created"))
        self.assertFalse((self.path / "never-created").exists())
        manifest = backup / ops.MANIFEST
        payload = json.loads(manifest.read_text(encoding="utf-8"))
        payload["files"]["media/../outside"] = {"size": 0, "sha256": "0" * 64}
        manifest.write_text(json.dumps(payload), encoding="utf-8")
        with self.assertRaisesRegex(ops.OpsError, "路径"):
            ops.inspect_backup(str(backup))

    def test_source_target_overlap_and_lock(self):
        db, _ = self.make_database()
        media = self.path / "uploads"
        media.mkdir()
        with self.assertRaisesRegex(ops.OpsError, "包含"):
            ops.backup(str(db), str(media / "within"), "r1", str(media))
        lock = self.path / ".busy.portal-ops-lock"
        lock.mkdir()
        with self.assertRaisesRegex(ops.OpsError, "任务锁"):
            ops.backup(str(db), str(self.path / "busy"), "r1")
        self.assertTrue(lock.is_dir())
        self.assertFalse((self.path / "busy").exists())

    def test_foreign_key_failure(self):
        bad = self.path / "bad.sqlite"
        live = sqlite3.connect(bad)
        try:
            live.executescript("CREATE TABLE p(id INTEGER PRIMARY KEY); CREATE TABLE c(id INTEGER REFERENCES p(id)); INSERT INTO c VALUES(99);")
        finally:
            live.close()
        with self.assertRaisesRegex(ops.OpsError, "外键"):
            ops.backup(str(bad), str(self.path / "invalid-fk"), "r1")
        self.assertFalse((self.path / "invalid-fk").exists())

    def test_static_stage_does_not_copy_config(self):
        root = self.path / "rehearsal"
        ops.init(str(root))
        src = fixture_static(self.path / "candidate", "candidate")
        (src / ".env").write_text("THIS_TEST_IS_NOT_A_SECRET", encoding="utf-8")
        with self.assertRaisesRegex(ops.OpsError, "隐藏项"):
            ops.release_stage(str(root), str(src), "candidate")
        self.assertFalse((root / "releases/candidate").exists())
        self.assertFalse(os.path.lexists(root / "current"))

    @unittest.skipIf(os.name == "nt", "原子软链切换在 Debian/Linux 执行")
    def test_no_clobber_at_final_rename(self):
        source=self.path/"candidate"
        target=self.path/"touched"
        source.mkdir()
        target.mkdir()
        with self.assertRaises(FileExistsError):
            ops.rename_new(source, target)
        self.assertTrue(source.is_dir())
        self.assertTrue(target.is_dir())

    @unittest.skipIf(os.name == "nt", "原子软链切换在 Debian/Linux 执行")
    def test_real_http_activate_rollback_failure_no_database_touch(self):
        db, live = self.make_database()
        root = self.path / "rehearsal"
        ops.init(str(root))
        for version in ("stable", "candidate", "broken"):
            src = fixture_static(self.path / version, version)
            ops.release_stage(str(root), str(src), version)
        with local_http(root / "current") as url:
            self.assertEqual(ops.swap(str(root), "stable", url, url+"/health")["current"], "stable")
            self.assertTrue((root / "current/index.html").read_text(encoding="utf-8").startswith("stable"))
            self.assertEqual(ops.swap(str(root), "candidate", url, url+"/health")["previous"], "stable")
            self.assertTrue(ops.swap(str(root), "candidate", url, None)["already_active"])
            self.assertEqual(ops.swap(str(root), None, url, None)["current"], "stable")
            self.assertEqual(ops.get_pointer(root, "previous"), "candidate")
            with self.assertRaisesRegex(ops.OpsError, "已恢复"):
                ops.swap(str(root), "broken", url, url+"/health")
            self.assertEqual(ops.get_pointer(root, "current"), "stable")
            self.assertEqual(ops.get_pointer(root, "previous"), "candidate")
            self.assertTrue((root / "releases/broken").exists())
            with patch.object(ops, "expect_json", side_effect=[None, ops.OpsError("模拟 API 不健康"), None]):
                with self.assertRaisesRegex(ops.OpsError, "已恢复"):
                    ops.swap(str(root), "candidate", url, url+"/health")
            for unsafe in ["http://example.com:18461", "http://127.0.0.1:80", "http://u@127.0.0.1:18461",
                           "http://127.0.0.1:18461?redirect=on", "https://127.0.0.1:18461"]:
                with self.assertRaises(ops.OpsError):
                    ops.swap(str(root), "candidate", unsafe, None)
        self.assertTrue(db.is_file())
        self.assertEqual(live.execute("SELECT count(*) FROM documents").fetchone()[0], 3)

    @unittest.skipIf(os.name == "nt", "原子软链切换在 Debian/Linux 执行")
    def test_first_activation_failure_keeps_site_unpublished(self):
        root = self.path / "rehearsal"
        ops.init(str(root))
        for version in ("broken", "stable"):
            src = fixture_static(self.path / version, version)
            ops.release_stage(str(root), str(src), version)

        with local_http(root / "current") as url:
            with self.assertRaisesRegex(ops.OpsError, "没有可回滚的稳定版本"):
                ops.swap(str(root), None, url, None)
            with self.assertRaisesRegex(ops.OpsError, "已恢复原静态指针"):
                ops.swap(str(root), "broken", url, url + "/health")
            self.assertFalse(os.path.lexists(root / "current"))
            self.assertFalse(os.path.lexists(root / "previous"))
            self.assertFalse((root / ".release-lock").exists())
            self.assertTrue((root / "releases/broken/index.html").is_file())
            with self.assertRaises(HTTPError) as failed:
                urlopen(url + "/" + ops.VERSION_FILE, timeout=3)
            self.assertEqual(failed.exception.code, 404)
            failed.exception.close()

            self.assertEqual(
                ops.swap(str(root), "stable", url, url + "/health"),
                {"current": "stable", "previous": None},
            )
            self.assertEqual(ops.get_pointer(root, "current"), "stable")
            self.assertIsNone(ops.get_pointer(root, "previous"))


if __name__ == "__main__":
    unittest.main(verbosity=2)
