"""Private CNB commit assets. Authenticated envelopes are bound to job, direction and commit."""
import io
import json
import os
import re
import secrets
import time
import urllib.error
import urllib.parse
import urllib.request
from cryptography.hazmat.primitives.ciphers.aead import AESGCM

API = "https://api.cnb.cool"
LIMIT = 24 << 20
SLUG = re.compile(r"[A-Za-z0-9_.-]+(?:/[A-Za-z0-9_.-]+)+")


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args):
        return None


def http(method, url, token=None, data=None, binary=False):
    parts = urllib.parse.urlsplit(url)
    if parts.scheme != "https" or not parts.hostname or parts.username or parts.password:
        raise ValueError("invalid endpoint")
    headers = {}
    if token:
        if not url.startswith(API + "/"):
            raise ValueError("invalid API host")
        headers["Accept"] = "application/vnd.cnb.api+json"
        headers["Authorization"] = "Bearer " + token
    if data is not None and not binary:
        data = json.dumps(data).encode()
        headers["Content-Type"] = "application/json"
    request = urllib.request.Request(url, data=data, method=method, headers=headers)
    try:
        response = urllib.request.build_opener(NoRedirect()).open(request, timeout=25)
    except urllib.error.HTTPError as exc:
        if method == "GET" and exc.code == 302 and binary and token:
            return http("GET", exc.headers["Location"], binary=True)
        raise RuntimeError(f"CNB HTTP {exc.code} {method} api={bool(token)}") from None
    with response:
        raw = response.read(LIMIT + 1)
        if len(raw) > LIMIT:
            raise ValueError("response too large")
        return raw if binary else json.loads(raw) if raw else {}


class Assets:
    def __init__(self, repo, commit, job, token, key):
        if not (SLUG.fullmatch(repo) and not {"..", "."}.intersection(repo.split("/"))
                and re.fullmatch("[a-f0-9]{40}", commit) and re.fullmatch("[a-f0-9]{32}", job)
                and token and re.fullmatch("[a-f0-9]{64}", key)):
            raise ValueError("invalid job configuration")
        self.base = f"{API}/{repo}/-"
        self.commit, self.job, self.token = commit, job, token
        self.url = f"{self.base}/git/commit-assets/{commit}"
        self.cipher = AESGCM(bytes.fromhex(key))

    def name(self, kind):
        return f"portal-{self.job}-{kind}.bin"

    def aad(self, kind):
        return f"{self.url}/{self.name(kind)}".encode()

    def seal(self, kind, data):
        nonce = secrets.token_bytes(12)
        return nonce + self.cipher.encrypt(nonce, data, self.aad(kind))

    def open(self, kind, raw):
        return self.cipher.decrypt(raw[:12], raw[12:], self.aad(kind))

    def upload(self, kind, data):
        if len(data) + 28 > LIMIT:
            raise ValueError("artifact too large")
        raw = self.seal(kind, data)
        form = {"asset_name": self.name(kind), "size": len(raw), "ttl": 1}
        urls = http("POST", self.url + "/asset-upload-url", self.token, form)
        http("PUT", urls["upload_url"], data=raw, binary=True)
        url = urllib.parse.urljoin(API, urls["verify_url"])
        if not url.startswith(self.url + "/asset-upload-confirmation/"):
            raise ValueError("unexpected verify endpoint")
        http("POST", url + ("&" if "?" in url else "?") + "ttl=1", self.token)

    def download(self, kind):
        url = f"{self.base}/commit-assets/download/{self.commit}/{self.name(kind)}"
        return self.open(kind, http("GET", url, self.token, binary=True))

    def delete(self, kind):
        for asset in http("GET", self.url, self.token):
            if asset["name"] == self.name(kind) and str(asset["id"]).isdigit():
                http("DELETE", self.url + "/" + str(asset["id"]), self.token)


def render(data, commit):
    from remote_build import receive_tree, send_tree, MAX_OUTPUT, live
    from lifecycle_publish import MANIFEST_NAME
    from record_local_release import clean_head
    from tempfile import TemporaryDirectory
    from pathlib import Path
    root = live.ROOT
    scratch = root / "test-results"
    scratch.mkdir(exist_ok=True)
    with TemporaryDirectory(dir=scratch) as tmp:
        inputs, output = Path(tmp)/"inputs", Path(tmp)/"site"
        meta = receive_tree(io.BytesIO(data), inputs)
        if (meta != json.loads((inputs/MANIFEST_NAME).read_bytes()) or meta["mode"] != "production"
                or meta["sourceCommit"] != commit or clean_head() != commit):
            raise ValueError("unexpected source")
        env = {k: os.environ[k] for k in ("PATH","HOME","LANG") if k in os.environ}
        env.update(PORTAL_BUILD_MODE="production", PORTAL_RELEASE_MANIFEST=str(inputs/MANIFEST_NAME),
                   PUBLIC_PORTAL_INTERACTIONS="1", ASTRO_TELEMETRY_DISABLED="1",
                   RAYON_NUM_THREADS="2", GOMAXPROCS="2")
        live.render_static(root, "node", env, output)
        live.validate_rendered(output)
        reply = io.BytesIO()
        send_tree(reply, output, (k for k, _ in live.ops.files_in(output)), meta, MAX_OUTPUT)
        return reply.getvalue()


def worker(assets):
    if not 0 <= time.time() - int(os.environ["PORTAL_ISSUED"]) <= 600:
        raise ValueError("expired")
    raw = assets.download("input")
    assets.delete("input")
    reply = render(raw, assets.commit)
    assets.upload("output", reply)
    print("CNB encrypted artifact ready", len(reply))


if __name__ == "__main__":
    try:
        worker(Assets(os.environ["CNB_REPO_SLUG"], os.environ["CNB_COMMIT"],
                      os.environ["PORTAL_JOB"], os.environ["CNB_TOKEN"], os.environ["PORTAL_CHANNEL_KEY"]))
    except Exception as error:
        raise SystemExit("CNB worker: " + type(error).__name__ + (str(error) if isinstance(error, RuntimeError) else ""))
