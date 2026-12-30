"""CNB metered publishing probe: synthetic database only, no production endpoint."""
import io
import os
import secrets
import sys
import subprocess
import json
from unittest.mock import patch

from pathlib import Path
from tempfile import TemporaryDirectory
ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT/"scripts"))
import cnb_publish as publish
from cnb_assets import Assets, worker
from lifecycle_publish import PRIVATE_INPUT_NAMES, stage_inputs, stage_migration, freeze
from remote_build import send_tree, MAX_INPUT
import live_release as live
from test_portal_ops import local_http
from record_local_release import clean_head


def main():
    commit = clean_head()
    print("pinned", commit, flush=True)
    cfg = dict(repo=os.environ["CNB_REPO_SLUG"], assetToken=os.environ["CNB_TOKEN"],
               key=secrets.token_hex(32), quotaToken="synthetic", buildToken="synthetic")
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
        # The real API trigger is the enclosing metered job. No nested paid job.
        def controller(method, url, token, data=None):
            if url.endswith("/quota"):
                return {k:{"total":n,"free":n} for k,n in
                        (("ci_in_sec",576000),("git_in_byte",100<<30),("object_in_byte",100<<30))}
            if url.endswith("/volume"):
                return dict(ci_in_sec=10,git_in_byte=1,object_in_byte=1)
            if url.endswith("/start"):
                assert data["sha"] == commit and data["event"] == "api_trigger_portal"
                os.environ.update(data["env"])
                worker(Assets(cfg["repo"], commit, os.environ["PORTAL_JOB"], cfg["assetToken"], cfg["key"]))
                return dict(success=True,sn="probe")
            assert url.endswith("/status/probe")
            return dict(status="success",pipelinesStatus={"probe":dict(status="success",metricCoreHours=0,metricDuration=0)})
        root=lab/"portal"
        media=lab/"media"
        media.mkdir()
        live.init_root(root)
        with local_http(root/"current") as front, patch.dict(os.environ, {
                "PORTAL_CNB_FILE":"synthetic-only", "PORTAL_FRONT_HEALTH":front, "PORTAL_API_HEALTH":front+"/health"
        }), patch.object(publish,"credentials",return_value=cfg), patch.object(publish,"http",controller):
            result=live.build_release(lab/"ready",media,root)
            assert result["contentRevision"]==meta["contentRevision"]
            assert "CNB-automatic" in (root/"current/blog/sample-cnb/index.html").read_text()
            with patch.object(publish,"dispatch",side_effect=AssertionError("duplicate dispatch")):
                assert live.build_release(lab/"ready",media,root)["releaseId"]==result["releaseId"]
            assert not json.loads((root/".cnb-ledger.json").read_text())["attempts"]
        print("CNB synthetic publish passed",flush=True)


if __name__=="__main__":
    try:
        main()
    except Exception as e:
        print(type(e).__name__,str(e)[:120] if isinstance(e,(ValueError,RuntimeError)) else "")
        import traceback
        for frame in traceback.extract_tb(e.__traceback__):
            print(Path(frame.filename).name,frame.lineno)
        sys.exit(1)
