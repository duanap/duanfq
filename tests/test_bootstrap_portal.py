"""首次自托管部署引导：迁移、初始站点设置发布、写回与首版构建编排。"""
from contextlib import closing, redirect_stdout
from io import StringIO
import json
import os
from pathlib import Path
import sqlite3
import sys
from tempfile import TemporaryDirectory
from types import SimpleNamespace
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "scripts"))
import bootstrap_portal as bootstrap_module  # noqa: E402
import live_release  # noqa: E402

SOURCE = "c" * 40


def migrated_database(path: Path, published: int | None = 1) -> None:
    with closing(sqlite3.connect(path)) as db, db:
        db.execute(
            "CREATE TABLE site_settings_state (id INTEGER PRIMARY KEY, published INTEGER)"
        )
        db.execute("INSERT INTO site_settings_state VALUES (1, ?)", (published,))


class BootstrapTests(unittest.TestCase):
    def setUp(self):
        self.temp = TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.base = Path(self.temp.name).absolute()
        self.database = self.base / "portal.sqlite"
        with closing(sqlite3.connect(self.database)) as db, db:
            db.execute("CREATE TABLE marker (value TEXT)")
            db.execute("INSERT INTO marker VALUES ('original')")
        self.media = self.base / "media"
        self.media.mkdir()
        self.root = self.base / "www"
        live_release.init_root(str(self.root))

    def run_bootstrap(self, *, helper_result=None, published=1, build_result=None, **kwargs):
        def fake_migration(source, out):
            self.assertEqual(Path(source), self.database)
            with closing(sqlite3.connect(source)) as original, closing(sqlite3.connect(out)) as target:
                original.backup(target)
            migrated_database(out, published)
            return {"blog": {"migrated": ["legacy"], "alreadyPresent": []}}

        helper = helper_result or SimpleNamespace(
            returncode=0,
            stdout='{"status":"published","revision":1,"updatedAt":1}\n',
            stderr="",
        )
        calls = {}

        def fake_run(args, **options):
            self.assertTrue(Path(args[2]).is_file())
            calls["helper"] = (args, options)
            return helper

        def fake_build(*args, **options):
            calls["build"] = (args, options)
            return build_result or {
                "status": "staged",
                "releaseId": "production-c-1",
                "sourceCommit": SOURCE,
                "contentRevision": "d" * 64,
                "builtAt": "2026-12-23T00:00:00.000Z",
            }

        options = {
            "node": "fake-node",
            "source_commit": SOURCE,
            "keep": 3,
            "activate": False,
        }
        options.update(kwargs)
        with patch.object(bootstrap_module, "migrate_chain", fake_migration), \
                patch.object(bootstrap_module.subprocess, "run", fake_run), \
                patch.object(bootstrap_module.live_release, "build_release", fake_build), \
                patch.object(bootstrap_module, "validate_frozen", lambda _path: None):
            result = bootstrap_module.bootstrap(
                self.database, "Owner", self.media, self.root, **options
            )
        return result, calls

    def test_migrates_publishes_settings_and_builds_first_release(self):
        result, calls = self.run_bootstrap()
        self.assertEqual(result["status"], "bootstrapped")
        self.assertEqual(result["publishedRevision"], 1)
        self.assertEqual(result["siteSettings"]["revision"], 1)
        self.assertEqual(result["migration"], {
            "blog": {"migrated": ["legacy"], "alreadyPresent": []}
        })
        self.assertEqual(result["release"]["status"], "staged")
        helper_args, helper_options = calls["helper"]
        self.assertEqual(helper_args[:2], ["fake-node", str(bootstrap_module.ROOT / "scripts" / "publish_site_settings.mjs")])
        self.assertFalse(Path(helper_args[2]).exists())
        self.assertEqual(helper_args[3], "owner")
        self.assertEqual(helper_options["cwd"], bootstrap_module.ROOT)
        self.assertEqual(helper_options["encoding"], "utf-8")
        with closing(sqlite3.connect(self.database)) as db:
            self.assertEqual(
                db.execute("SELECT count(*) FROM sqlite_schema WHERE name='site_settings_state'").fetchone(),
                (1,),
            )
            self.assertEqual(db.execute("SELECT value FROM marker").fetchone(), ("original",))
        build_args, build_options = calls["build"]
        self.assertEqual(Path(build_args[0]), self.database)
        self.assertEqual(Path(build_args[1]), self.media)
        self.assertEqual(Path(build_args[2]), self.root)
        self.assertEqual(build_options, {
            "mode": "production", "node": "fake-node",
            "source_commit": SOURCE, "keep": 3, "activate": False,
        })
        leftovers = [item.name for item in self.base.iterdir() if item.name.startswith(".portal-bootstrap-")]
        self.assertEqual(leftovers, [])

    def test_helper_failure_leaves_database_untouched(self):
        helper = SimpleNamespace(returncode=1, stdout="", stderr="管理员不存在\n")
        with self.assertRaisesRegex(bootstrap_module.PublishError, "管理员不存在"):
            self.run_bootstrap(helper_result=helper)
        with closing(sqlite3.connect(self.database)) as db:
            self.assertIsNone(db.execute(
                "SELECT 1 FROM sqlite_schema WHERE name='site_settings_state'"
            ).fetchone())
        leftovers = [item.name for item in self.base.iterdir() if item.name.startswith(".portal-bootstrap-")]
        self.assertEqual(leftovers, [])

    def test_helper_invalid_output_and_unpublished_settings_are_refused(self):
        bad_json = SimpleNamespace(returncode=0, stdout="not-json\n", stderr="")
        with self.assertRaisesRegex(bootstrap_module.PublishError, "发布结果无效"):
            self.run_bootstrap(helper_result=bad_json)
        unpublished = SimpleNamespace(
            returncode=0, stdout='{"status":"published","revision":1}\n', stderr=""
        )
        with self.assertRaisesRegex(bootstrap_module.PublishError, "尚未发布"):
            self.run_bootstrap(helper_result=unpublished, published=None)
        with closing(sqlite3.connect(self.database)) as db:
            self.assertIsNone(db.execute(
                "SELECT 1 FROM sqlite_schema WHERE name='site_settings_state'"
            ).fetchone())

    def test_refuses_invalid_inputs_before_running_helper(self):
        with self.assertRaisesRegex(bootstrap_module.PublishError, "管理员"):
            bootstrap_module.bootstrap(
                self.database, "  ", self.media, self.root,
                source_commit=SOURCE, activate=False,
            )
        with self.assertRaises(live_release.ops.OpsError):
            bootstrap_module.bootstrap(
                self.database, "owner", self.base / "missing", self.root,
                source_commit=SOURCE, activate=False,
            )
        other = self.base / "other"
        other.mkdir()
        with self.assertRaisesRegex(live_release.ops.OpsError, "尚未初始化"):
            bootstrap_module.bootstrap(
                self.database, "owner", self.media, other,
                source_commit=SOURCE, activate=False,
            )

    def test_cli_success_and_failure_print_single_json_line(self):
        fake_build = lambda *args, **options: {"status": "staged", "releaseId": "production-c-1"}
        with patch.object(bootstrap_module, "bootstrap",
                          return_value={"status": "bootstrapped", "release": fake_build()}):
            out = StringIO()
            with redirect_stdout(out):
                code = bootstrap_module.main([
                    "--database", str(self.database), "--admin", "owner",
                    "--media-dir", str(self.media), "--release-root", str(self.root),
                ])
        self.assertEqual(code, 0)
        self.assertEqual(json.loads(out.getvalue())["status"], "bootstrapped")
        out = StringIO()
        with redirect_stdout(out):
            code = bootstrap_module.main([
                "--database", str(self.base / "missing.sqlite"), "--admin", "owner",
                "--media-dir", str(self.media), "--release-root", str(self.root),
            ])
        self.assertEqual(code, 1)
        lines = out.getvalue().strip().splitlines()
        self.assertEqual(len(lines), 1)
        self.assertEqual(json.loads(lines[0])["status"], "failed")
        self.assertNotIn("Traceback", out.getvalue())


if __name__ == "__main__":
    unittest.main()
