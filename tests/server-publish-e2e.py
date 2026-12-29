"""Linux：真实 SQLite、Astro/React、回环探针和原子发布；不接生产域。"""
from pathlib import Path
from tempfile import TemporaryDirectory
from urllib.request import urlopen
import os
import json
import sqlite3
import time
import subprocess
import sys

ROOT = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ROOT / "scripts"), str(ROOT / "deploy")]
from lifecycle_publish import stage_migration
from portal_ops import init
from portal_release_archive import _init as init_archive
from publish_server_once import deliver
from test_portal_ops import local_http


def main():
    if os.name != "posix":
        raise SystemExit("Linux is required for an actual atomic link switch")
    scratch = ROOT / "test-results"
    scratch.mkdir(exist_ok=True)
    source = """
    import {openStore} from './apps/api/src/db.ts';
    import {hashPassword} from './apps/api/src/auth.ts';
    const store=openStore(process.argv[1]), now=Date.now();
    try {
      const admin=store.createFirstAdmin('test-owner',await hashPassword('private-synthetic-fixture'));
      const initial=store.siteSettings.draft();
      const draft=store.siteSettings.change(initial.revision,initial.settings,admin,now);
      store.siteSettings.publish(draft.revision,admin,now);
      const blog=store.createDraft({kind:'post',slug:'tested-server-worker',
        title:'本机出版流水线回归',markdown:'无需云服务的真实 SQLite 发布内容。'},admin,now);
      store.publish(blog.id,blog.revision,admin,now);
    } finally { store.close(); }
    """
    with TemporaryDirectory(prefix="portal-local-auto-",dir=scratch) as tmp:
        lab=Path(tmp)
        seed=lab/"seed.sqlite"
        subprocess.run(["node","--disable-warning=ExperimentalWarning","--input-type=module","-e",source,str(seed)],
                       cwd=ROOT,check=True)
        db=lab/"content.sqlite"
        stage_migration(seed,db)
        root=lab/"release-root"
        archive=lab/"archive"
        media=lab/"media"
        media.mkdir()
        init(root)
        init_archive(archive)
        with local_http(root/"current") as front:
            result=deliver(db,media,root,archive,front,front+"/health",workspace=lab/"worker")
            assert result["status"]=="ready" and result["current"]
            with urlopen(front+"/blog/tested-server-worker/",timeout=4) as page:
                assert page.status==200 and "本机出版流水线回归" in page.read().decode()
            assert (archive/"versions"/result["current"]/"artifact-manifest.json").is_file()
            same=deliver(db,media,root,archive,front,front+"/health",workspace=lab/"worker")
            assert same=={"status":"unchanged","release":result["current"]},same
            assert len(list((root/"releases").iterdir()))==1
        import live_release
        from unittest.mock import patch
        live = lab / "live"
        live_release.init_root(live)
        from bootstrap_portal import bootstrap
        fresh = lab / "fresh.sqlite"
        fresh_source = source.split("const initial=")[0] + "} finally { store.close(); }"
        subprocess.run(["node", "--input-type=module", "-e", fresh_source, str(fresh)], cwd=ROOT, check=True)
        init_cmd = [sys.executable, "-B", "scripts/bootstrap_portal.py", "--initialize-only",
                    "--database", str(fresh), "--admin", "test-owner", "--media-dir", str(media),
                    "--release-root", str(live), "--node", "node"]
        assert json.loads(subprocess.check_output(init_cmd, cwd=ROOT))["status"] == "initialized"
        assert not list((live / "releases").iterdir())
        repeated = subprocess.run(init_cmd, cwd=ROOT, capture_output=True)
        assert repeated.returncode and "已有内容" in json.loads(repeated.stdout)["error"]
        if os.environ.get("PORTAL_CI_BUILDER"):
            from auto_release_fixture import exercise
            exercise(lab, fresh, media, local_http)
        initial = lab / "initial.sqlite"
        unpublished = source.replace("store.siteSettings.publish(draft.revision,admin,now);", "")
        subprocess.run(["node", "--input-type=module", "-e", unpublished, str(initial)],
                       cwd=ROOT, check=True)
        first = bootstrap(initial, "test-owner", media, live, activate=False)
        assert first["publishedRevision"] and first["release"]["status"] == "staged"
        assert not os.path.lexists(live / "current")
        db = initial
        with local_http(live / "current") as front, patch.dict(os.environ, {
            "PORTAL_FRONT_HEALTH": front, "PORTAL_API_HEALTH": front + "/health",
        }):
            runner = """
            import {runLiveRelease} from './apps/api/src/release.ts';
            const [database, mediaDir, releaseRoot, python] = process.argv.slice(1);
            const result = await runLiveRelease({
              database, mediaDir, releaseRoot, python, sourceRoot: process.cwd(),
              mode: 'production', keep: 5, node: process.execPath, env: process.env, reason: 'publish',
            }, new AbortController().signal);
            if (result.status !== 'published' || result.previous !== null) throw Error('unexpected result');
            """
            subprocess.run(["node", "--input-type=module", "-e", runner,
                            str(db), str(media), str(live), sys.executable], cwd=ROOT, check=True, timeout=180)
            with urlopen(front + "/blog/tested-server-worker/", timeout=4) as page:
                assert "本机出版流水线回归" in page.read().decode()
            assert (live / "current" / "admin" / "index.html").is_file()
            original = os.readlink(live / "current")
            # FixtureHandler returns HTTP 503 for this version marker.
            try:
                live_release.build_release(db, media, live, release_id="broken")
            except live_release.ops.OpsError as error:
                assert "已恢复原指针" in str(error), error
                assert "回环健康探针" in str(error.__cause__), error.__cause__
            else:
                raise AssertionError("错误探针未阻止切换")
            assert os.readlink(live / "current") == original
            assert not os.path.lexists(live / "previous")
        # Production promotion must work without an Astro/Vite build on the target.
        target = lab / "target"
        live_release.init_root(target)
        a = first["release"]["releaseId"]
        b = Path(original).name
        def switch(action, version, current, *, error=None, digest=None):
            receipt = live_release.receipt_path(live, version)
            args = [sys.executable, "-B", "scripts/live_release.py", action,
                    "--database", str(db), "--media-dir", str(media),
                    "--release-root", str(target), "--version", version,
                    "--receipt-sha256", digest or live_release.ops.digest(receipt)[1]]
            if action == "promote":
                args.extend(["--from-root", str(live)])
            args.extend(["--expected-current", current] if current else ["--initial"])
            peak = 0
            started = time.monotonic()
            with subprocess.Popen(args, cwd=ROOT, stdout=subprocess.PIPE,
                                  text=True, start_new_session=True) as proc:
                while proc.poll() is None:
                    if time.monotonic() - started > 60:
                        proc.kill()
                        raise TimeoutError("切换命令超时")
                    rows = subprocess.check_output(["ps", "-eo", "sid=,rss="], text=True)
                    peak = max(peak, sum(int(row.split()[1]) for row in rows.splitlines()
                                         if int(row.split()[0]) == proc.pid))
                    time.sleep(.05)
                result = json.loads(proc.stdout.read())
            if error:
                assert proc.returncode and error in result["error"], result
                return
            assert proc.returncode == 0 and result["current"] == version, result
            assert 0 < peak < 256 * 1024, peak
            print(f"{action} peak RSS {peak} KiB")
        with local_http(target / "current") as front, patch.dict(os.environ, {
            "PORTAL_FRONT_HEALTH": front, "PORTAL_API_HEALTH": front + "/health",
        }):
            switch("promote", a, None, digest="0"*64, error="摘要")
            switch("promote", a, None)
            switch("promote", b, a)
            switch("rollback", a, a, error="预期")
            with patch.dict(os.environ, {"PORTAL_API_HEALTH": front + "/bad-health"}):
                switch("rollback", a, b, error="已恢复原指针")
            assert os.readlink(target / "current") == "releases/" + b
            assert os.readlink(target / "previous") == "releases/" + a
            switch("rollback", a, b)
            assert os.readlink(target / "current") == "releases/" + a
            assert os.readlink(target / "previous") == "releases/" + b
            html = target / "previous" / "index.html"
            saved = html.read_bytes()
            html.write_bytes(saved + b"changed")
            switch("rollback", b, a, error="文件清单")
            html.write_bytes(saved)
            with sqlite3.connect(db) as conn:
                assert conn.execute("DELETE FROM published WHERE slug='tested-server-worker'").rowcount == 1
            conn.close()
            switch("rollback", b, a, error="公开内容")
            assert os.readlink(target / "current") == "releases/" + a
            assert not list((target / "current").glob(".receipt*"))
        assert not list((lab/"worker").rglob("source.sqlite"))
    print("Linux 本机发布验收：SQLite 已发布→真实构建→归档→原子生效，水位不变不重建。")


if __name__ == "__main__":
    main()
