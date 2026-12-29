"""Single-shot private builder. SSH transports only the public snapshot set and static files."""
from __future__ import annotations

import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
from tempfile import TemporaryDirectory, TemporaryFile

from blog_publish import PublishError, ROOT
from lifecycle_publish import PRIVATE_INPUT_NAMES, MANIFEST_NAME
import live_release as live

MAX_INPUT = 64 << 20
MAX_OUTPUT = 256 << 20
HEADER = 4 << 20


def send_tree(stream, folder, names, identity, limit):
    files = {name: live.ops.digest(folder / name) for name in sorted(names)}
    line = json.dumps([identity, files], separators=(",", ":")).encode() + b"\n"
    if len(line) > HEADER or sum(size for size, _ in files.values()) > limit:
        raise PublishError("构建快照或静态产物超过限制")
    stream.write(line)
    for name in files:
        with (folder / name).open("rb") as source:
            shutil.copyfileobj(source, stream, length=65536)


def receive_tree(stream, folder, expected=None):
    raw = stream.readline(HEADER + 1)
    if len(raw) > HEADER or not raw.endswith(b"\n"):
        raise PublishError("构建响应缺失或过大")
    identity, files = json.loads(raw)
    if not isinstance(files, dict) or len(files) > 20000:
        raise PublishError("文件清单无效")
    if expected is None:
        if set(files) != PRIVATE_INPUT_NAMES:
            raise PublishError("只接受四类公开快照和发布清单")
        remaining = MAX_INPUT
    else:
        if identity != expected:
            raise PublishError("远程产物与本次版本不匹配")
        remaining = MAX_OUTPUT
    folder.mkdir(mode=0o700)
    for name, (size, digest) in files.items():
        if expected is not None:
            (live.admin_path if name.startswith("admin/") else live.release_path)(name)
        if type(size) is not int or not 0 <= size <= remaining:
            raise PublishError("文件长度无效")
        remaining -= size
        path = folder / name
        path.parent.mkdir(parents=True, exist_ok=True)
        with path.open("xb") as dest:
            left = size
            while left:
                chunk = stream.read(min(left, 65536))
                if not chunk:
                    raise PublishError("构建数据不完整")
                dest.write(chunk)
                left -= len(chunk)
        if live.ops.digest(path)[1] != digest:
            raise PublishError("文件摘要校验失败")
    if stream.read(1):
        raise PublishError("构建响应含额外数据")
    return identity


def request_build(alias, inputs, manifest, rendered):
    if not re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9_.-]{0,100}", alias):
        raise PublishError("仅允许配置 SSH 主机别名")
    config = os.environ.get("PORTAL_BUILD_SSH_CONFIG")
    flags = ["-F", str(live.ops.existing(config, directory=False))] if config else []
    command = ["ssh", *flags, "-T", "-oBatchMode=yes", "-oStrictHostKeyChecking=yes",
               "-oForwardAgent=no", "-oClearAllForwardings=yes", "-oConnectTimeout=10",
               alias, "portal-build"]
    with TemporaryFile(dir=inputs.parent) as request, TemporaryFile(dir=inputs.parent) as reply:
        send_tree(request, inputs, PRIVATE_INPUT_NAMES, manifest, MAX_INPUT)
        request.seek(0)
        try:
            result = subprocess.run(command, stdin=request, stdout=reply, stderr=subprocess.DEVNULL,
                                    timeout=300, check=False,
                                    env={k: os.environ[k] for k in ("HOME", "USER", "PATH", "LANG") if k in os.environ})
        except subprocess.TimeoutExpired as error:
            raise PublishError("独立构建超时") from error
        if result.returncode or reply.tell() > MAX_OUTPUT + HEADER:
            raise PublishError("独立构建失败，请核查构建机及版本")
        reply.seek(0)
        receive_tree(reply, rendered, manifest)


def worker():
    from blog_release_worker import acquire
    from record_local_release import clean_head
    os.umask(0o077)
    if os.environ.get("SSH_ORIGINAL_COMMAND") != "portal-build":
        raise PublishError("构建命令无效")
    scratch = ROOT / "test-results"
    scratch.mkdir(mode=0o700, exist_ok=True)
    with acquire(scratch, advisory=True), TemporaryDirectory(dir=scratch) as work:
        inputs = Path(work) / "inputs"
        rendered = Path(work) / "rendered"
        manifest = receive_tree(sys.stdin.buffer, inputs)
        if (manifest != json.loads((inputs / MANIFEST_NAME).read_bytes())
                or manifest["mode"] != "production" or manifest["sourceCommit"] != clean_head()):
            raise PublishError("构建机源码或快照版本不符")
        env = {k: os.environ[k] for k in ("HOME", "PATH", "LANG") if k in os.environ}
        env.update(PORTAL_BUILD_MODE="production", PORTAL_RELEASE_MANIFEST=str(inputs / MANIFEST_NAME),
                   PUBLIC_PORTAL_INTERACTIONS="1", ASTRO_TELEMETRY_DISABLED="1",
                   RAYON_NUM_THREADS="1", GOMAXPROCS="1", UV_THREADPOOL_SIZE="2",
                   VIPS_CONCURRENCY="1", MALLOC_ARENA_MAX="2")
        live.render_static(ROOT, "node", env, rendered)
        live.validate_rendered(rendered)
        if clean_head() != manifest["sourceCommit"]:
            raise PublishError("构建期间源码发生变化")
        send_tree(sys.stdout.buffer, rendered, (key for key, _ in live.ops.files_in(rendered)),
                  manifest, MAX_OUTPUT)


if __name__ == "__main__":
    worker()
