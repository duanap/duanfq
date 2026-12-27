"""Linux：真实 SQLite、Astro/React、回环探针和原子发布；不接生产域。"""
from pathlib import Path
from tempfile import TemporaryDirectory
from urllib.request import urlopen
import os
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
        assert not list((lab/"worker").rglob("source.sqlite"))
    print("Linux 本机发布验收：SQLite 已发布→真实构建→归档→原子生效，水位不变不重建。")


if __name__ == "__main__":
    main()
