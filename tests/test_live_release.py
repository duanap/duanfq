"""自托管发布构建器：初始化、暂存、校验、切换回滚与清理，不启动真实 Astro。"""
from contextlib import closing, redirect_stdout
from io import StringIO
import json
import os
from pathlib import Path
import shutil
import sqlite3
import stat
import sys
from tempfile import TemporaryDirectory
from types import SimpleNamespace
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "scripts"))
import live_release as live  # noqa: E402

REQUIRED = live.REQUIRED_PAGES
SOURCE = "a" * 40
CONTENT = "b" * 64
BUILT_AT = "2026-12-23T00:00:00.000Z"
MANIFEST = {"contentRevision": CONTENT, "builtAt": BUILT_AT}


def make_frontend(directory: Path) -> Path:
    directory.mkdir(parents=True, exist_ok=True)
    for page in REQUIRED:
        path = directory / page
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text("<html>" + page + "</html>", encoding="utf-8")
    (directory / "_astro").mkdir(exist_ok=True)
    (directory / "_astro" / "site-abc123.css").write_text("body{}", encoding="utf-8")
    return directory


def make_admin(directory: Path) -> Path:
    (directory / "assets").mkdir(parents=True, exist_ok=True)
    (directory / "index.html").write_text("<html>admin</html>", encoding="utf-8")
    (directory / "assets" / "admin-abc123.js").write_text("void 0;", encoding="utf-8")
    (directory / "assets" / "admin-abc123.css").write_text("body{}", encoding="utf-8")
    return directory


def make_rendered(directory: Path) -> Path:
    make_frontend(directory)
    make_admin(directory / "admin")
    return directory


def make_database(path: Path, *, published: str | None = '{"logo":"leaf"}') -> Path:
    with closing(sqlite3.connect(path)) as db, db:
        db.execute("CREATE TABLE site_settings_state(id INTEGER PRIMARY KEY, published TEXT)")
        db.execute("INSERT INTO site_settings_state VALUES (1, ?)", (published,))
    return path


def pointer_state():
    state: dict[str, str | None] = {"current": None, "previous": None}

    def get(root, name):
        assert name in state
        return state[name]

    def put(root, name, version):
        state[name] = version

    return state, get, put


class ReleaseRootTests(unittest.TestCase):
    def setUp(self):
        self.temp = TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.base = Path(self.temp.name).absolute()
        self.root = self.base / "www"

    def test_init_requires_free_directory_and_writes_fixed_marker(self):
        result = live.init_root(str(self.root))
        self.assertEqual(result, {"initialized": True, "root": str(self.root)})
        marker = self.root / live.MARKER
        self.assertEqual(json.loads(marker.read_text(encoding="utf-8")), live.MARKER_VALUE)
        self.assertTrue((self.root / "releases").is_dir())
        self.assertEqual(live.release_root(str(self.root)), self.root)
        with self.assertRaises(live.ops.OpsError):
            live.init_root(str(self.root))
        with self.assertRaises(live.ops.OpsError):
            live.init_root(str(self.base / "missing" / "www"))

    def test_wrong_or_missing_marker_is_refused(self):
        with self.assertRaisesRegex(live.ops.OpsError, "尚未初始化"):
            live.release_root(str(self.base))
        live.init_root(str(self.root))
        marker = self.root / live.MARKER
        marker.write_text('{"format":1,"purpose":"isolated-rehearsal"}', encoding="utf-8")
        with self.assertRaisesRegex(live.ops.OpsError, "标记不匹配"):
            live.release_root(str(self.root))
        marker.write_text("{broken", encoding="utf-8")
        with self.assertRaisesRegex(live.ops.OpsError, "标记不可读取"):
            live.release_root(str(self.root))
        (self.root / "releases").rmdir()
        marker.write_text(json.dumps(live.MARKER_VALUE), encoding="utf-8")
        with self.assertRaisesRegex(live.ops.OpsError, "缺少 releases"):
            live.release_root(str(self.root))

    def test_release_and_admin_paths_reject_private_or_unexpected_files(self):
        for name in ("release-manifest.json", "site.json", "blog.json", "moments.json", "works.json",
                     ".env", "data.sqlite", "nested/../escape", "a\\b"):
            with self.subTest(name=name):
                with self.assertRaises(live.ops.OpsError):
                    live.release_path(name)
        for name in ("assets/site-abc.css", "_astro/site-abc.js", "index.html", "works/index.html"):
            self.assertEqual(str(live.release_path(name)), name)
        for name in ("admin/index.html", "admin/assets/admin-abc123.js", "index.html",
                     "assets/admin-abc123.css"):
            self.assertEqual(str(live.admin_path(name)), name)
        for name in ("admin/secret.html", "admin/assets/notes.txt", "admin/manifest.json",
                     "admin/assets/app.js.map", "other/file.js"):
            with self.subTest(name=name):
                with self.assertRaises(live.ops.OpsError):
                    live.admin_path(name)

    def test_validate_rendered_requires_pages_and_rejects_snapshots(self):
        rendered = make_rendered(self.base / "rendered")
        live.validate_rendered(rendered)
        for page in REQUIRED:
            with self.subTest(missing=page):
                copy = self.base / ("copy-" + page.replace("/", "-"))
                shutil.copytree(rendered, copy)
                (copy / page).unlink()
                with self.assertRaises(live.ops.OpsError):
                    live.validate_rendered(copy)
        copy = self.base / "private"
        shutil.copytree(rendered, copy)
        (copy / "site.json").write_text("{}", encoding="utf-8")
        with self.assertRaises(live.ops.OpsError):
            live.validate_rendered(copy)
        copy2 = self.base / "bad-admin"
        shutil.copytree(rendered, copy2)
        (copy2 / "admin" / "extra.txt").write_text("x", encoding="utf-8")
        with self.assertRaises(live.ops.OpsError):
            live.validate_rendered(copy2)


class StageActivateTests(unittest.TestCase):
    def setUp(self):
        self.temp = TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.base = Path(self.temp.name).absolute()
        self.root = self.base / "www"
        live.init_root(str(self.root))
        self.rendered = make_rendered(self.base / "rendered")

    def test_stage_copies_only_release_files_and_refuses_existing_version(self):
        target = live.stage_release(self.root, self.rendered, "production-a-1")
        self.assertEqual(target, self.root / "releases" / "production-a-1")
        version = json.loads((target / live.ops.VERSION_FILE).read_text(encoding="utf-8"))
        self.assertEqual(version, {"version": "production-a-1"})
        for page in REQUIRED:
            self.assertTrue((target / page).is_file())
        self.assertTrue((target / "admin" / "index.html").is_file())
        self.assertTrue((target / "admin" / "assets" / "admin-abc123.js").is_file())
        self.assertFalse((target / "release-manifest.json").exists())
        with self.assertRaises(live.ops.OpsError):
            live.stage_release(self.root, self.rendered, "production-a-1")
        broken = make_rendered(self.base / "broken")
        (broken / "works.json").write_text("{}", encoding="utf-8")
        with self.assertRaises(live.ops.OpsError):
            live.stage_release(self.root, broken, "production-a-2")
        self.assertFalse((self.root / "releases" / "production-a-2").exists())

    def test_activation_switches_current_previous_and_rolls_back_on_failure(self):
        live.stage_release(self.root, self.rendered, "production-a-1")
        state, get, put = pointer_state()
        first = live.activate_release(self.root, "production-a-1", pointer_fn=put, get_pointer_fn=get)
        self.assertEqual(first, {"current": "production-a-1", "previous": None})
        self.assertEqual(state, {"current": "production-a-1", "previous": None})

        live.stage_release(self.root, self.rendered, "production-a-2")
        second = live.activate_release(self.root, "production-a-2", pointer_fn=put, get_pointer_fn=get)
        self.assertEqual(second, {"current": "production-a-2", "previous": "production-a-1"})
        self.assertEqual(state, {"current": "production-a-2", "previous": "production-a-1"})

        again = live.activate_release(self.root, "production-a-2", pointer_fn=put, get_pointer_fn=get)
        self.assertEqual(again, {"current": "production-a-2", "previous": "production-a-1",
                                 "alreadyActive": True})

        live.stage_release(self.root, self.rendered, "production-a-3")
        live.stage_release(self.root, self.rendered, "production-a-4")

        failed = {"count": 0}

        def flaky_put(root, name, version):
            if name == "current" and version == "production-a-4":
                failed["count"] += 1
                raise live.ops.OpsError("模拟切换失败")
            put(root, name, version)

        with self.assertRaisesRegex(live.ops.OpsError, "已恢复原指针"):
            live.activate_release(self.root, "production-a-4", pointer_fn=flaky_put, get_pointer_fn=get)
        self.assertEqual(failed["count"], 1)
        self.assertEqual(state, {"current": "production-a-2", "previous": "production-a-1"})

        def broken_revert(root, name, version):
            if name == "current" and version in {"production-a-5", "production-a-2"}:
                raise live.ops.OpsError("模拟回滚失败")
            put(root, name, version)

        live.stage_release(self.root, self.rendered, "production-a-5")
        with self.assertRaisesRegex(live.ops.OpsError, "需人工核查"):
            live.activate_release(self.root, "production-a-5", pointer_fn=broken_revert, get_pointer_fn=get)

    @unittest.skipIf(os.name == "nt", "原子软链切换在 Linux 实测，Windows 仅测注入指针")
    def test_activation_creates_real_symlinks_on_linux(self):
        live.stage_release(self.root, self.rendered, "production-a-1")
        live.stage_release(self.root, self.rendered, "production-a-2")
        first = live.activate_release(self.root, "production-a-1")
        self.assertEqual(first, {"current": "production-a-1", "previous": None})
        self.assertEqual(os.readlink(self.root / "current"), "releases/production-a-1")
        self.assertFalse(os.path.lexists(self.root / "previous"))
        second = live.activate_release(self.root, "production-a-2")
        self.assertEqual(second, {"current": "production-a-2", "previous": "production-a-1"})
        self.assertEqual(os.readlink(self.root / "current"), "releases/production-a-2")
        self.assertEqual(os.readlink(self.root / "previous"), "releases/production-a-1")

    def test_prune_removes_oldest_unprotected_releases_only(self):
        for index in range(1, 7):
            name = f"production-a-{index}"
            live.stage_release(self.root, self.rendered, name)
            path = self.root / "releases" / name
            timestamp = 1_800_000_000 + index
            os.utime(path / "index.html", (timestamp, timestamp))
            os.utime(path, (timestamp, timestamp))
        removed = live.prune_releases(
            self.root, 3, protect=("production-a-6", "production-a-5"))
        self.assertEqual(sorted(removed), ["production-a-1", "production-a-2", "production-a-3"])
        self.assertEqual(
            sorted(item.name for item in (self.root / "releases").iterdir()),
            ["production-a-4", "production-a-5", "production-a-6"],
        )
        (self.root / "releases" / "production-a-4" / "index.html").unlink()
        removed = live.prune_releases(self.root, 2, protect=("production-a-5",))
        self.assertEqual(removed, [])
        with self.assertRaises(live.PublishError):
            live.prune_releases(self.root, 1)


class BuildTests(unittest.TestCase):
    def setUp(self):
        self.temp = TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.base = Path(self.temp.name).absolute()
        self.root = self.base / "www"
        live.init_root(str(self.root))
        self.database = make_database(self.base / "portal.sqlite")
        self.media = self.base / "media"
        self.media.mkdir()
        self.source = self.base / "source"
        astro = self.source / "node_modules" / "astro"
        astro.mkdir(parents=True)
        (astro / "package.json").write_text(json.dumps({"bin": {"astro": "astro.js"}}), encoding="utf-8")
        (astro / "astro.js").write_text("// astro", encoding="utf-8")
        vite = self.source / "apps" / "admin" / "node_modules" / "vite"
        vite.mkdir(parents=True)
        (vite / "package.json").write_text(json.dumps({"bin": {"vite": "bin/vite.js"}}), encoding="utf-8")
        (vite / "bin").mkdir()
        (vite / "bin" / "vite.js").write_text("// vite", encoding="utf-8")

    def inputs_stub(self, frozen, inputs, *, node, env, mode, source_commit, release_id, commit):
        inputs.mkdir(parents=True)
        for name in ("site", "blog", "moments", "works"):
            (inputs / (name + ".json")).write_text("{}", encoding="utf-8")
        self.assertEqual(mode, "production")
        self.assertEqual(source_commit, SOURCE)
        self.assertEqual(release_id, "production-a-1")
        self.assertEqual(commit, SOURCE)
        self.assertEqual(env["PUBLIC_PORTAL_INTERACTIONS"], "1")
        self.assertEqual(env["ASTRO_TELEMETRY_DISABLED"], "1")
        self.assertNotIn("PORTAL_BLOG_SNAPSHOT", env)
        self.assertNotIn("PORTAL_RELEASE_MANIFEST", env)
        return "f" * 64, MANIFEST

    def fake_reader(self, frozen):
        return sqlite3.connect(frozen)

    def build(self, **options):
        options.setdefault("mode", "production")
        options.setdefault("source_commit", SOURCE)
        options.setdefault("release_id", "production-a-1")
        options.setdefault("source", self.source)
        return live.build_release(self.database, self.media, self.root, **options)

    def test_concurrent_builder_cannot_enter(self):
        from blog_release_worker import acquire
        with acquire(self.root), patch.object(live, "_build_release") as build:
            with self.assertRaisesRegex(live.PublishError, "已有发布任务"):
                self.build()
            build.assert_not_called()

    def test_content_change_while_building_never_stages_stale_html(self):
        def render(args, **kwargs):
            output = Path(args[args.index("--outDir") + 1])
            (make_frontend if kwargs["cwd"] == self.source else make_admin)(output)
            return SimpleNamespace(returncode=0)

        with (patch.object(live, "validate_frozen"),
              patch.object(live, "stage_inputs", self.inputs_stub),
              patch.object(live, "collect_media_references", return_value={"local": []}),
              patch.object(live, "subprocess", SimpleNamespace(run=render)),
              patch("publish_server_once.watermark", side_effect=[[2, 1], [1, 1]])):
            with self.assertRaisesRegex(live.PublishError, "构建期间"):
                self.build()
        self.assertFalse(os.path.lexists(self.root / "current"))
        self.assertFalse(list((self.root / "releases").iterdir()))

    def test_synthetic_build_stages_release_and_cleans_temp(self):
        async_calls = []

        def fake_run(args, **kwargs):
            async_calls.append((args, kwargs))
            target = Path(args[args.index("--outDir") + 1])
            if Path(kwargs["cwd"]) == self.source:
                make_frontend(target)
            else:
                make_admin(target)
            return SimpleNamespace(returncode=0)

        with patch.object(live, "validate_frozen", lambda _path: None), \
                patch.object(live, "stage_inputs", self.inputs_stub), \
                patch.object(live, "collect_media_references",
                             lambda *a, **k: {"format": 1, "local": ["/assets/art/ocean.webp"]}), \
                patch.object(live, "subprocess", SimpleNamespace(run=fake_run)):
            result = self.build(activate=False)
        self.assertEqual(result["status"], "staged")
        self.assertEqual(result["releaseId"], "production-a-1")
        self.assertEqual(result["sourceCommit"], SOURCE)
        self.assertEqual(result["contentRevision"], CONTENT)
        self.assertEqual(result["builtAt"], BUILT_AT)
        self.assertEqual(result["previous"], None)
        self.assertEqual(result["mediaReferences"], {"local": 1, "server": 0})
        staged = self.root / "releases" / "production-a-1"
        self.assertTrue((staged / "admin" / "index.html").is_file())
        self.assertEqual(os.listdir(self.root / "releases"), ["production-a-1"])
        self.assertEqual([item for item in self.root.iterdir() if item.name.startswith(".live-build-")], [])
        self.assertEqual(len(async_calls), 2)

    def test_failed_build_stages_nothing_and_cleans_readonly_temp(self):
        def broken_inputs(frozen, inputs, **kwargs):
            inputs.mkdir(parents=True)
            readonly = inputs / "site.json"
            readonly.write_text("{}", encoding="utf-8")
            os.chmod(readonly, stat.S_IREAD)
            raise live.PublishError("模拟快照校验失败")

        with patch.object(live, "validate_frozen", lambda _path: None), \
                patch.object(live, "stage_inputs", broken_inputs):
            with self.assertRaisesRegex(live.PublishError, "模拟快照校验失败"):
                self.build(activate=False)
        self.assertEqual(list((self.root / "releases").iterdir()), [])
        self.assertEqual([item for item in self.root.iterdir() if item.name.startswith(".live-build-")], [])

    def test_build_refuses_unpublished_settings_and_invalid_inputs(self):
        with patch.object(live, "validate_frozen", lambda _path: None):
            unpublished = make_database(self.base / "draft.sqlite", published=None)
            with self.assertRaisesRegex(live.PublishError, "站点设置尚未发布"):
                live.build_release(unpublished, self.media, self.root, mode="production",
                                   source_commit=SOURCE, source=self.source)
        self.assertEqual([item for item in self.root.iterdir() if item.name.startswith(".live-build-")], [])
        with self.assertRaisesRegex(live.PublishError, "production 或 preview"):
            self.build(mode="staging")
        with self.assertRaisesRegex(live.PublishError, "绝对路径"):
            live.build_release(self.database, Path("relative-media"), self.root,
                               mode="production", source_commit=SOURCE, source=self.source)
        with self.assertRaises(live.PublishError):
            live.build_release(self.database, self.media, self.root, mode="production",
                               source_commit="not-a-sha", source=self.source)
        with self.assertRaises(live.ops.OpsError):
            live.build_release(self.database, self.media, self.root, mode="preview",
                               source_commit=SOURCE, release_id="../escape", source=self.source)
        with self.assertRaises(live.PublishError):
            live.build_release(self.database, self.media, self.root, mode="production",
                               source_commit=SOURCE, keep=1, source=self.source)

    def test_resolution_defaults_and_error_env(self):
        self.assertEqual(live.resolve_commit(SOURCE), SOURCE)
        with patch.dict(os.environ, {"PORTAL_SOURCE_COMMIT": SOURCE}, clear=False):
            self.assertEqual(live.resolve_commit(None), SOURCE)
        with patch.dict(os.environ, {"PORTAL_SOURCE_COMMIT": ""}, clear=False), \
                patch.object(live.subprocess, "run",
                             lambda *a, **k: SimpleNamespace(returncode=1, stdout="")):
            with self.assertRaisesRegex(live.PublishError, "PORTAL_SOURCE_COMMIT"):
                live.resolve_commit(None, source=self.source)

    def test_cleanup_failure_does_not_hide_build_result(self):
        # 删除临时目录失败只保留诊断目录，不应替换成功的构建结果。
        def fake_run(args, **kwargs):
            target = Path(args[args.index("--outDir") + 1])
            if Path(kwargs["cwd"]) == self.source:
                make_frontend(target)
            else:
                make_admin(target)
            return SimpleNamespace(returncode=0)

        real_rmtree = shutil.rmtree

        def failing_rmtree(path, *args, **kwargs):
            # 首次调用模拟拒绝删除，随后正常清理。
            if not getattr(failing_rmtree, "failed", False):
                failing_rmtree.failed = True
                raise PermissionError("locked")
            return real_rmtree(path, *args, **kwargs)

        with patch.object(live, "validate_frozen", lambda _path: None), \
                patch.object(live, "stage_inputs", self.inputs_stub), \
                patch.object(live, "collect_media_references",
                             lambda *a, **k: {"format": 1, "local": []}), \
                patch.object(live, "subprocess", SimpleNamespace(run=fake_run)), \
                patch.object(live.shutil, "rmtree", failing_rmtree):
            result = self.build(activate=False)
        self.assertEqual(result["status"], "staged")


class CliTests(unittest.TestCase):
    def setUp(self):
        self.temp = TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.base = Path(self.temp.name).absolute()

    def test_init_and_publish_cli_output_json_only(self):
        out = StringIO()
        with redirect_stdout(out):
            self.assertEqual(live.main(["init", "--root", str(self.base / "www")]), 0)
        self.assertEqual(json.loads(out.getvalue()), {"initialized": True, "root": str(self.base / "www")})
        out = StringIO()
        with patch.object(live, "build_release", return_value={"status": "published", "releaseId": "x"}) as build:
            with redirect_stdout(out):
                self.assertEqual(live.main(["publish", "--database", str(self.base / "db"),
                                           "--media-dir", str(self.base / "media"),
                                           "--release-root", str(self.base / "www"),
                                           "--staged-only"]), 0)
        self.assertEqual(json.loads(out.getvalue()), {"status": "published", "releaseId": "x"})
        arguments = build.call_args
        self.assertIs(arguments.kwargs["activate"], False)
        self.assertEqual(arguments.kwargs["mode"], "production")

    def test_failure_prints_single_safe_json_line(self):
        out = StringIO()
        with redirect_stdout(out):
            code = live.main(["init", "--root", str(self.base / "www")])
        self.assertEqual(code, 0)
        out = StringIO()
        with redirect_stdout(out):
            code = live.main(["publish", "--database", str(self.base / "missing.sqlite"),
                              "--media-dir", str(self.base / "media"),
                              "--release-root", str(self.base / "www")])
        self.assertEqual(code, 1)
        lines = out.getvalue().strip().splitlines()
        self.assertEqual(len(lines), 1)
        payload = json.loads(lines[0])
        self.assertEqual(payload["status"], "failed")
        self.assertIn("输入不是所需的普通文件或目录", payload["error"])
        self.assertNotIn("Traceback", out.getvalue())
        out = StringIO()
        with redirect_stdout(out):
            code = live.main(["publish", "--database", str(self.base / "x"),
                              "--media-dir", str(self.base / "media"),
                              "--release-root", str(self.base / "www"),
                              "--mode", "production", "--keep", "1"])
        self.assertEqual(code, 1)
        self.assertEqual(json.loads(out.getvalue())["status"], "failed")


if __name__ == "__main__":
    unittest.main()
