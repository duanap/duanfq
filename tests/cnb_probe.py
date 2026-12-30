"""CNB metered publishing probe: synthetic database only, no production endpoint."""
import io
import os
import secrets
import sys
import subprocess
import time
from pathlib import Path
from tempfile import TemporaryDirectory
ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT/"scripts"))
from cnb_assets import Assets, worker
from lifecycle_publish import PRIVATE_INPUT_NAMES, stage_inputs, stage_migration, freeze
from remote_build import send_tree, receive_tree, MAX_INPUT
from record_local_release import clean_head


def main():
    commit = clean_head()
    print("pinned", commit, flush=True)
    assets = Assets(os.environ["CNB_REPO_SLUG"], commit, secrets.token_hex(16),
                    os.environ["CNB_TOKEN"], secrets.token_hex(32))
    scratch = ROOT / "test-results"
    scratch.mkdir(exist_ok=True)
    with TemporaryDirectory(dir=scratch) as tmp:
        lab = Path(tmp)
        subprocess.run(["node","--input-type=module","-e","""
        import {openStore} from './apps/api/src/db.ts';
        import {hashPassword} from './apps/api/src/auth.ts';
        const db=openStore(process.argv[1]),now=Date.now();
        const admin=db.createFirstAdmin('test-owner',await hashPassword('synthetic-only-secret'));
        const draft=db.siteSettings.draft();
        db.siteSettings.publish(draft.revision,admin,now);
        db.createDraft({kind:'post',slug:'secret-draft',title:'never-share-draft',markdown:'private-only'},admin,now);
        const post=db.createDraft({kind:'post',slug:'sample-cnb',title:'CNB-automatic',markdown:'public-only'},admin,now);
        db.publish(post.id,post.revision,admin,now);
        db.close();
        """,str(lab/"seed")],check=True)
        stage_migration(lab/"seed",lab/"ready")
        freeze(lab/"ready",lab/"frozen")
        _,meta=stage_inputs(lab/"frozen",lab/"inputs",node="node",env=os.environ.copy(),mode="production",commit=commit)
        stream=io.BytesIO()
        send_tree(stream,lab/"inputs",PRIVATE_INPUT_NAMES,meta,MAX_INPUT)
        assert b"never-share-draft" not in stream.getvalue()
        os.environ["PORTAL_ISSUED"]=str(int(time.time()))
        try:
            print("input upload",flush=True)
            assets.upload("input",stream.getvalue())
            print("worker",flush=True)
            worker(assets)
            receive_tree(io.BytesIO(assets.download("output")),lab/"result",meta)
            assert "CNB-automatic" in (lab/"result/blog/sample-cnb/index.html").read_text()
            print("CNB synthetic publish passed",flush=True)
        finally:
            for kind in ("input","output"):
                try:
                    assets.delete(kind)
                except Exception:
                    print("cleanup failed",kind)


if __name__=="__main__":
    try:
        main()
    except Exception as e:
        print(type(e).__name__,str(e)[:120] if isinstance(e,(ValueError,RuntimeError)) else "")
        import traceback
        for frame in traceback.extract_tb(e.__traceback__):
            print(Path(frame.filename).name,frame.lineno)
        sys.exit(1)
