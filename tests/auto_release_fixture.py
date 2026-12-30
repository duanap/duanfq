"""Real API, separate builder checkout and production wire protocol; ephemeral loopback SSH server in CI."""
import asyncio
import json
import threading
import asyncssh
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
    builder = Path(os.environ["PORTAL_CI_BUILDER"])
    assert builder.resolve() != ROOT.resolve()
    config = lab / "ssh_config"
    key = asyncssh.generate_private_key("ssh-ed25519")
    host = asyncssh.generate_private_key("ssh-ed25519")
    private = lab / "identity"
    private.write_bytes(key.export_private_key())
    private.chmod(0o600)
    known = lab / "known_hosts"
    ready = threading.Event()
    loop = asyncio.new_event_loop()

    class Server(asyncssh.SSHServer):
        def begin_auth(self, username):
            return True

        def public_key_auth_supported(self):
            return True

        def validate_public_key(self, username, public):
            return username == "fixture" and public == key.convert_to_public()

    async def handle(channel):
        try:
            assert channel.command == "portal-build"
            if (lab / "offline").exists():
                channel.exit(42)
                return
            payload = await channel.stdin.read()
            assert b"private-synthetic-fixture" not in payload and b"never-send-private" not in payload
            with (lab/"builder.log").open("ab") as log:
                proc = await asyncio.create_subprocess_exec(
                    sys.executable, "-B", "scripts/remote_build.py", cwd=builder,
                    env={"PATH":os.environ["PATH"], "HOME":os.environ["HOME"],
                         "SSH_ORIGINAL_COMMAND":channel.command},
                    stdin=asyncio.subprocess.PIPE, stdout=asyncio.subprocess.PIPE,
                    stderr=log)
                output, _ = await proc.communicate(payload)
                channel.stdout.write(output)
                await channel.stdout.drain()
                channel.exit(proc.returncode)
        except Exception:
            channel.exit(1)
            raise

    async def listen():
        listener = await asyncssh.create_server(Server, "127.0.0.1", 0,
                    server_host_keys=[host], process_factory=handle, encoding=None)
        port = listener.get_port()
        known.write_bytes(f"[127.0.0.1]:{port} ".encode() + host.export_public_key())
        config.write_text(f"Host private-ci\n HostName 127.0.0.1\n Port {port}\n User fixture\n"
                          f" IdentityFile {private}\n IdentitiesOnly yes\n UserKnownHostsFile {known}\n")
        ready.set()
        return listener

    def serve():
        listener = loop.run_until_complete(listen())
        loop.run_forever()
        listener.close()
        loop.run_until_complete(listener.wait_closed())
        loop.close()

    thread = threading.Thread(target=serve, daemon=True)
    thread.start()
    assert ready.wait(10)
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
        nonlocal peak
        for _ in range(900):
            rows = subprocess.check_output(["ps", "-eo", "sid=,rss="], text=True)
            peak = max(peak, sum(int(row.split()[1]) for row in rows.splitlines()
                                 if int(row.split()[0]) == proc.pid))
            if proc.poll() is not None:
                raise AssertionError("API exited")
            if status.exists():
                item = json.loads(status.read_text())
                if item["state"] == state and (not previous or item["releaseId"] != previous):
                    return item["releaseId"]
            time.sleep(.1)
        raise AssertionError(status.read_text() if status.exists() else "missing status")

    peak = 0
    with local_http(target / "current") as front, (lab/"server.log").open("wb") as log:
        env = dict(os.environ, PORTAL_BUILD_SSH_CONFIG=str(config),
                   PORTAL_RELEASE_ROOT=str(target), PORTAL_BUILD_SSH="private-ci",
                   PORTAL_RELEASE_SOURCE=str(ROOT), PORTAL_RELEASE_STATUS=str(status),
                   PORTAL_DATABASE=str(database), PORTAL_MEDIA=str(media), PORTAL_ORIGIN=origin,
                   PORTAL_PORT=str(port), PORTAL_FRONT_HEALTH=front,
                   PORTAL_API_HEALTH=origin+"/health")
        def start():
            return subprocess.Popen(["node", "apps/api/src/server.ts"], cwd=ROOT,
                                    env=env, stdout=log, stderr=log, start_new_session=True)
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
            def protected_page(path):
                return urlopen(Request(origin+"/withdrawal-view", headers={"x-portal-path":path}))
            assert b"AutoSecond" not in protected_page("/").read()
            assert protected_page("/blog/home-design/").status == 200
            try:
                protected_page("/blog/auto-check/")
                raise AssertionError("withdrawn page exposed while offline")
            except HTTPError as error:
                assert error.code == 404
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
            print(f"AUTO-OK SSH publish edit withdraw retry restart private-draft peak RSS {peak} KiB")
            assert 0 < peak < 384 * 1024
        except Exception:
            for name in ("server.log","builder.log"):
                if (lab/name).exists():
                    print((lab/name).read_text()[-1200:], file=sys.stderr)
            raise
        finally:
            stop()
            loop.call_soon_threadsafe(loop.stop)
            thread.join(timeout=10)
