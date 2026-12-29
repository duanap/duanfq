"""Real API, separate builder checkout and production wire protocol; SSH transport replaced in CI."""
import json
import os
from pathlib import Path
import socket
import subprocess
import sys
import time
from urllib.request import Request, urlopen
from urllib.error import HTTPError

ROOT = Path(__file__).resolve().parents[1]


def exercise(lab, database, media, local_http):
    import live_release
    target = lab / "auto"
    live_release.init_root(target)
    status = lab / "auto-status.json"
    transport = lab / "ssh"
    builder = Path(os.environ["PORTAL_CI_BUILDER"])
    assert builder.resolve() != ROOT.resolve()
    transport.write_text("""#!/usr/bin/env python3
import os, sys, pathlib
assert sys.argv[-2:] == ["private-ci", "portal-build"]
assert "PORTAL_DATABASE" not in os.environ
base = pathlib.Path(__file__).parent
if (base / "offline").exists():
    sys.exit(42)
payload = sys.stdin.buffer.read()
assert b"private-synthetic-fixture" not in payload and b"never-send-private" not in payload
import subprocess
os.environ["SSH_ORIGINAL_COMMAND"]="portal-build"
with (base/"builder.log").open("ab") as log:
    sys.exit(subprocess.run([sys.executable, "-B", "scripts/remote_build.py"],
             cwd=BUILDER, input=payload, stderr=log).returncode)
""".replace("cwd=BUILDER", "cwd=" + repr(str(builder))))
    transport.chmod(0o700)
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        port = sock.getsockname()[1]
    origin = f"http://127.0.0.1:{port}"
    headers = {"Origin": origin, "Content-Type": "application/json"}

    def api(path, data=None, method="POST"):
        req = Request(origin + "/api/v1/admin/" + path, headers=headers,
                      data=json.dumps(data).encode(), method=method)
        with urlopen(req, timeout=10) as response:
            if response.status == 204:
                return
            result = json.load(response)["data"]
            if path == "login":
                headers.update({"Cookie":response.headers["Set-Cookie"].split(";")[0],
                                "x-csrf-token":result["csrf"]})
            return result

    def wait(state="ready", previous=None):
        for _ in range(900):
            if proc.poll() is not None:
                raise AssertionError("API exited")
            if status.exists():
                item = json.loads(status.read_text())
                if item["state"] == state and (not previous or item["releaseId"] != previous):
                    return item["releaseId"]
            time.sleep(.1)
        raise AssertionError(status.read_text() if status.exists() else "missing status")

    with local_http(target / "current") as front, (lab/"server.log").open("wb") as log:
        env = dict(os.environ, PATH=str(lab)+os.pathsep+os.environ["PATH"],
                   PORTAL_RELEASE_ROOT=str(target), PORTAL_BUILD_SSH="private-ci",
                   PORTAL_RELEASE_SOURCE=str(ROOT), PORTAL_RELEASE_STATUS=str(status),
                   PORTAL_DATABASE=str(database), PORTAL_MEDIA=str(media), PORTAL_ORIGIN=origin,
                   PORTAL_PORT=str(port), PORTAL_FRONT_HEALTH=front,
                   PORTAL_API_HEALTH=origin+"/health")
        def start():
            return subprocess.Popen(["node", "apps/api/src/server.ts"], cwd=ROOT,
                                    env=env, stdout=log, stderr=log)
        def stop():
            proc.terminate()
            proc.wait(timeout=15)
        proc = start()
        try:
            first = wait()
            api("login", {"username":"test-owner","password":"private-synthetic-fixture"})
            def post(slug, title):
                return dict(slug=slug,title=title,markdown="synthetic article")
            api("content", dict(kind="post", **post("hidden-private","never-send-private")))
            row = api("content", dict(kind="post", **post("auto-check","AutoFirst")))
            path = "content/"+str(row["id"])
            url = front + "/blog/auto-check/"
            api(path+"/publish", {"revision":row["revision"]})
            second = wait(previous=first)
            assert b"AutoFirst" in urlopen(url).read()
            updated = api(path, dict(revision=row["revision"], **post("auto-check","AutoSecond")), "PATCH")
            assert b"AutoSecond" not in urlopen(url).read()
            data = {"revision":updated["revision"]}
            api(path+"/publish",data)
            third = wait(previous=second)
            assert b"AutoSecond" in urlopen(url).read()
            offline = lab/"offline"
            offline.touch()
            api(path+"/withdraw",data)
            wait("failed")
            assert (target/".withdraw-pending").exists()
            offline.unlink()
            fourth = wait(previous=third)
            assert not (target/".withdraw-pending").exists()
            try:
                urlopen(url)
                raise AssertionError("withdrawn page served")
            except HTTPError as error:
                assert error.code == 404
            offline.touch()
            api(path+"/publish",data)
            wait("failed")
            stop()
            offline.unlink()
            proc = start()
            wait(previous=fourth)
            assert b"AutoSecond" in urlopen(url).read()
            print("AUTO-OK publish edit withdraw retry restart private-draft")
        except Exception:
            for name in ("server.log","builder.log"):
                if (lab/name).exists():
                    print((lab/name).read_text()[-1200:], file=sys.stderr)
            raise
        finally:
            stop()
