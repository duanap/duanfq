"""本地隔离演练：SQLite 一致性备份、恢复和静态版本切换。仅使用标准库。"""

from __future__ import annotations

import argparse
from contextlib import closing, contextmanager
import ctypes
import hashlib
import http.client
import json
import os
from pathlib import Path, PurePosixPath
import re
import secrets
import shutil
import sqlite3
import stat
import sys
import time
from urllib.parse import urlsplit

MANIFEST = "manifest.json"
POINTERS = {"current", "previous"}
MARKER = ".portal-ops-rehearsal"
VERSION_FILE = "release-version.json"
ID = re.compile(r"[a-z0-9][a-z0-9.-]{0,63}\Z")
HEX = re.compile(r"[0-9a-f]{64}\Z")
SQLITE_COPY_LIMIT = 30.0


class OpsError(RuntimeError):
    """演练未执行或核验未通过。"""


def ident(value: str) -> str:
    if not isinstance(value, str) or not ID.fullmatch(value) or ".." in value:
        raise OpsError("版本标识必须是小写 ASCII 字母、数字、点或连字符")
    return value


def linked(path: Path) -> bool:
    s = path.lstat()
    return stat.S_ISLNK(s.st_mode) or bool(
        getattr(s, "st_file_attributes", 0) & getattr(stat, "FILE_ATTRIBUTE_REPARSE_POINT", 0)
    )


def absolute(raw: str | Path) -> Path:
    path = Path(raw)
    if not path.is_absolute() or path == Path(path.anchor) or ".." in path.parts:
        raise OpsError("仅允许非根绝对路径，且不能包含上级路径")
    for part in (*reversed(path.parents), path):
        if os.path.lexists(part) and linked(part):
            raise OpsError("路径不可经过软链接或重解析点")
    return path


def existing(raw: str | Path, *, directory: bool) -> Path:
    path = absolute(raw)
    if not (path.is_dir() if directory else path.is_file()):
        raise OpsError("输入不是所需的普通文件或目录")
    return path


def exclusive(raw: str | Path) -> Path:
    path = absolute(raw)
    if not path.parent.is_dir() or os.path.lexists(path):
        raise OpsError("输出必须不存在、父目录必须已存在")
    return path


def disjoint(left: Path, right: Path) -> None:
    if left == right or left in right.parents or right in left.parents:
        raise OpsError("源与目标不能相同或互相包含")


def private_dir(path: Path) -> None:
    path.mkdir(mode=0o700)


def safe_relative(name: str) -> PurePosixPath:
    if not isinstance(name, str) or "\\" in name or ":" in name or "\x00" in name:
        raise OpsError("不安全的清单路径")
    key = PurePosixPath(name)
    if not key.parts or key.is_absolute() or name != key.as_posix() or any(
        part in (".", "..") or part.endswith((" ", ".")) or
        part.split(".", 1)[0].upper() in {"CON", "PRN", "AUX", "NUL", *(f"COM{i}" for i in range(1, 10)), *(f"LPT{i}" for i in range(1, 10))}
        for part in key.parts
    ):
        raise OpsError("不安全的清单路径")
    return key


def files_in(root: Path):
    seen = set()
    for dirpath, dirs, files in os.walk(root):
        dirs.sort()
        files.sort()
        directory = Path(dirpath)
        for name in dirs + files:
            path = directory / name
            key = safe_relative(path.relative_to(root).as_posix()).as_posix()
            folded = key.casefold()
            if folded in seen or linked(path):
                raise OpsError("目录含不可移植的重名项目或软链接")
            seen.add(folded)
            if name in files:
                if not path.is_file():
                    raise OpsError("目录含特殊文件")
                yield key, path


def digest(path: Path) -> tuple[int, str]:
    with path.open("rb") as stream:
        return path.stat().st_size, hashlib.file_digest(stream, "sha256").hexdigest()


def sync_dir(path: Path) -> None:
    if os.name == "nt":
        return
    fd = os.open(path, os.O_DIRECTORY)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def copy_file(source: Path, output: Path, mode: int) -> None:
    fd = os.open(output, os.O_WRONLY | os.O_CREAT | os.O_EXCL, mode)
    with os.fdopen(fd, "wb") as dest, source.open("rb") as origin:
        shutil.copyfileobj(origin, dest)
        dest.flush()
        os.fsync(dest.fileno())


def copy_tree(source: Path, output: Path, *, private=True, allowed=None) -> None:
    dir_mode, file_mode = (0o700, 0o600) if private else (0o755, 0o644)
    output.mkdir(mode=dir_mode)
    for key, source_file in files_in(source):
        if allowed:
            allowed(key)
        path = output / Path(key)
        path.parent.mkdir(parents=True, exist_ok=True, mode=dir_mode)
        copy_file(source_file, path, file_mode)
    for dirpath, _, _ in os.walk(output, topdown=False):
        sync_dir(Path(dirpath))


def write_json(path: Path, payload, *, mode=0o600) -> None:
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, mode)
    with os.fdopen(fd, "w", encoding="utf-8", newline="\n") as stream:
        json.dump(payload, stream, ensure_ascii=False, sort_keys=True, indent=2)
        stream.write("\n")
        stream.flush()
        os.fsync(stream.fileno())


@contextmanager
def output_lock(destination: Path):
    lock = destination.parent / f".{destination.name}.portal-ops-lock"
    try:
        lock.mkdir(mode=0o700)
    except FileExistsError as exc:
        raise OpsError("发现同名任务锁；确认没有任务运行之前不要移除") from exc
    try:
        if os.path.lexists(destination):
            raise OpsError("输出已存在，不会覆盖")
        yield
    finally:
        lock.rmdir()


def rename_new(source: Path, target: Path) -> None:
    """原子发布新目录，不覆盖竞态中出现的目标。"""
    if os.name == "nt":
        os.rename(source, target)  # Windows 不覆盖已有目标。
        return
    if sys.platform != "linux":
        raise OpsError("此平台未验证原子不覆盖目录发布")
    api = getattr(ctypes.CDLL(None, use_errno=True), "renameat2", None)
    if api is None:
        raise OpsError("当前 Linux 未提供原子不覆盖目录发布")
    api.argtypes = [ctypes.c_int, ctypes.c_char_p, ctypes.c_int, ctypes.c_char_p, ctypes.c_uint]
    api.restype = ctypes.c_int
    if api(-100, os.fsencode(source), -100, os.fsencode(target), 1) != 0:
        code = ctypes.get_errno()
        raise OSError(code, os.strerror(code))


@contextmanager
def staged(destination: Path):
    # 临时目录创建在输出同级；异常保留以便诊断，绝不递归删除用户路径。
    partial = destination.parent / f".{destination.name}.partial-{secrets.token_hex(6)}"
    private_dir(partial)
    yield partial
    if os.path.lexists(destination):
        raise OpsError("输出在运行中出现，保留临时目录而不覆盖")
    sync_dir(partial)
    rename_new(partial, destination)
    sync_dir(destination.parent)


def integrity(db: sqlite3.Connection) -> dict[str, int]:
    if db.execute("PRAGMA integrity_check").fetchall() != [("ok",)]:
        raise OpsError("SQLite 完整性检查失败")
    if db.execute("PRAGMA foreign_key_check").fetchone():
        raise OpsError("SQLite 外键检查失败")
    counts = {}
    for (table,) in db.execute("SELECT name FROM sqlite_schema WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name"):
        quoted = '"' + table.replace('"', '""') + '"'
        counts[table] = db.execute(f"SELECT count(*) FROM {quoted}").fetchone()[0]
    return counts


def read_db(db: Path):
    return sqlite3.connect(db.as_uri() + "?mode=ro", uri=True, timeout=3)


def db_snapshot(src: Path, dest: Path) -> dict[str, int]:
    deadline = time.monotonic() + SQLITE_COPY_LIMIT

    def check(_status: int, _remaining: int, _page_count: int):
        if time.monotonic() > deadline:
            raise OpsError("SQLite 在线备份超时，未发布结果")

    marker = os.open(dest, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
    os.close(marker)
    with closing(read_db(src)) as origin, closing(sqlite3.connect(dest, timeout=3)) as target:
        origin.backup(target, pages=128, progress=check, sleep=0.025)
        # 备份只交付数据库主文件，转换目标不触碰源文件的 WAL。
        journal = target.execute("PRAGMA journal_mode=DELETE").fetchone()[0]
        if journal != "delete":
            raise OpsError("未能封存独立 SQLite 快照")
        data = integrity(target)
    with dest.open("r+b") as stream:
        os.fsync(stream.fileno())
    return data


def backup(database: str, output: str, version: str, media=None, config=None):
    started = time.perf_counter()
    src, target, version = existing(database, directory=False), exclusive(output), ident(version)
    disjoint(src, target)
    trees = {name: existing(raw, directory=True) for name, raw in {"media": media, "config": config}.items() if raw}
    for path in trees.values():
        disjoint(path, target)
    with output_lock(target), staged(target) as partial:
        counts = db_snapshot(src, partial / "portal.sqlite")
        for name, path in trees.items():
            copy_tree(path, partial / name)
        listing = {}
        for name, path in files_in(partial):
            size, sha256 = digest(path)
            listing[name] = {"size": size, "sha256": sha256}
        write_json(partial / MANIFEST, {"format": 1, "version": version, "tables": counts,
                                       "created_unix": int(time.time()), "files": listing})
    return {"version": version, "files": len(listing), "bytes": sum(v["size"] for v in listing.values()),
            "tables": counts, "manifest_sha256": digest(target / MANIFEST)[1],
            "seconds": round(time.perf_counter() - started, 3)}


def validated(target: Path) -> dict:
    manifest = target / MANIFEST
    if not manifest.is_file() or linked(manifest) or manifest.stat().st_size > 16 * 1024 * 1024:
        raise OpsError("缺少有效备份清单")
    data = json.loads(manifest.read_text(encoding="utf-8"))
    if not isinstance(data, dict) or type(data.get("format")) is not int or data["format"] != 1:
        raise OpsError("不支持的备份清单格式")
    ident(data.get("version"))
    listing = data.get("files")
    if not isinstance(listing, dict) or "portal.sqlite" not in listing:
        raise OpsError("备份缺少数据库")
    paths = {}
    for key, item in listing.items():
        path = safe_relative(key)
        if key != "portal.sqlite" and (len(path.parts) < 2 or path.parts[0] not in ("config", "media")):
            raise OpsError("备份清单包含未知目录")
        if not isinstance(item, dict) or type(item.get("size")) is not int or item["size"] < 0 or not isinstance(item.get("sha256"), str) or not HEX.fullmatch(item["sha256"]):
            raise OpsError("无效的逐文件校验值")
        paths[key] = (item["size"], item["sha256"])
    actual = {key: path for key, path in files_in(target)}
    if set(actual) != set(paths) | {MANIFEST}:
        raise OpsError("备份文件集合与清单不符")
    for key, path in actual.items():
        if key != MANIFEST and digest(path) != paths[key]:
            raise OpsError("备份文件内容校验失败")
    db = read_db(target / "portal.sqlite")
    try:
        if integrity(db) != data.get("tables"):
            raise OpsError("数据库记录计数与清单不符")
    finally:
        db.close()
    return data


def inspect_backup(directory: str):
    target = existing(directory, directory=True)
    data = validated(target)
    return {"version": data["version"], "files":len(data["files"]), "tables":data["tables"],
            "manifest_sha256":digest(target / MANIFEST)[1]}


def restore(source: str, output: str):
    started = time.perf_counter()
    origin = existing(source, directory=True)
    target = exclusive(output)
    disjoint(origin, target)
    data = validated(origin)
    with output_lock(target), staged(target) as partial:
        for key, path in files_in(origin):
            output_file = partial / Path(key)
            output_file.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
            copy_file(path, output_file, 0o600)
        data = validated(partial)
        for dirpath, _, _ in os.walk(partial, topdown=False):
            sync_dir(Path(dirpath))
    return {"version": data["version"], "tables": data["tables"],
            "manifest_sha256": digest(target / MANIFEST)[1],
            "seconds": round(time.perf_counter() - started, 3)}


def init(raw: str):
    root = exclusive(raw)
    with output_lock(root), staged(root) as partial:
        write_json(partial / MARKER, {"format": 1, "purpose": "isolated-rehearsal"})
        (partial / "releases").mkdir(mode=0o755)
        sync_dir(partial / "releases")
        # 目录是否允许运行用户穿越由演练操作者决定，不自行放宽系统权限。
    return {"initialized": True}


def release_root(raw: str) -> Path:
    root = existing(raw, directory=True)
    marker = root / MARKER
    if not marker.is_file() or linked(marker) or marker.stat().st_size > 256:
        raise OpsError("此目录未初始化为隔离演练目录")
    if json.loads(marker.read_text(encoding="utf-8")) != {"format": 1, "purpose": "isolated-rehearsal"}:
        raise OpsError("此目录未初始化为隔离演练目录")
    existing(root / "releases", directory=True)
    return root


def static_allowed(key: str):
    rel = safe_relative(key)
    parts = [part.lower() for part in rel.parts]
    if any(p.startswith(".") or p.endswith((".sqlite", ".sqlite-wal", ".sqlite-shm", ".db", ".db-wal", ".db-shm", ".log", ".pem", ".key", ".pfx")) or p in {"node_modules", "backup", "runtime", MANIFEST} for p in parts):
        raise OpsError("静态包含隐藏项、运行目录、数据库、日志或敏感配置")
    if key == VERSION_FILE:
        raise OpsError("静态包不可自带受控版本文件")


REQUIRED = ("index.html", "404.html", "sitemap.xml", "admin/index.html")


def release_stage(raw: str, source: str, version: str):
    root, src, version = release_root(raw), existing(source, directory=True), ident(version)
    disjoint(root, src)
    target = exclusive(root / "releases" / version)
    for page in REQUIRED:
        existing(src / page, directory=False)
    with output_lock(target), staged(target) as partial:
        for key, source_file in files_in(src):
            static_allowed(key)
            output = partial / Path(key)
            output.parent.mkdir(mode=0o755, parents=True, exist_ok=True)
            copy_file(source_file, output, 0o644)
        for page in REQUIRED:
            existing(partial / page, directory=False)
        write_json(partial / VERSION_FILE, {"version": version}, mode=0o644)
        partial.chmod(0o755)
        for dirpath, _, _ in os.walk(partial, topdown=False):
            sync_dir(Path(dirpath))
    return {"staged": version}


@contextmanager
def release_lock(root: Path):
    lock = root / ".release-lock"
    try:
        lock.mkdir(mode=0o700)
    except FileExistsError as exc:
        raise OpsError("发现切换锁；不得重复启动或自动移除") from exc
    try:
        yield
    finally:
        lock.rmdir()


def get_pointer(root: Path, name: str) -> str | None:
    if name not in POINTERS:
        raise OpsError("无效的切换指针")
    path = root / name
    if not os.path.lexists(path):
        return None
    if not path.is_symlink():
        raise OpsError("切换指针不是本工具创建的软链接，拒绝覆盖")
    target = PurePosixPath(os.readlink(path))
    if len(target.parts) != 2 or target.parts[0] != "releases":
        raise OpsError("切换指针越出版本目录")
    version = ident(target.parts[1])
    check_release(root, version)
    return version


def pointer(root: Path, name: str, version: str | None):
    old = get_pointer(root, name)
    if version is None:
        if old is not None:
            (root / name).unlink()
            sync_dir(root)
        return
    check_release(root, version)
    work = root / f".{name}-{secrets.token_hex(8)}.new"
    os.symlink(f"releases/{version}", work, target_is_directory=True)
    try:
        os.replace(work, root / name)
        sync_dir(root)
    finally:
        if work.is_symlink():
            work.unlink()


def check_release(root: Path, version: str):
    path = existing(root / "releases" / ident(version), directory=True)
    for page in REQUIRED:
        existing(path / page, directory=False)
    marker = existing(path / VERSION_FILE, directory=False)
    if marker.stat().st_size > 256 or json.loads(marker.read_text(encoding="utf-8")) != {"version": version}:
        raise OpsError("版本目录内的版本身份与参数不一致")


def loopback(url: str):
    dest = urlsplit(url)
    if dest.scheme != "http" or dest.hostname not in ("127.0.0.1", "::1") or (
        dest.username or dest.password or dest.query or dest.fragment or not dest.port or dest.port < 1024
    ):
        raise OpsError("仅允许带非特权端口的 HTTP 回环地址作为探针")
    return dest


def expect_json(dest, path: str, required: dict):
    connection = http.client.HTTPConnection(dest.hostname, dest.port, timeout=3)
    try:
        # 不跟随重定向；防止从隔离回环跳到外部。
        connection.request("GET", path, headers={"Accept": "application/json", "Cache-Control":"no-cache"})
        reply = connection.getresponse()
        body = reply.read(4097)
        if reply.status != 200 or len(body) > 4096:
            raise OpsError("回环健康探针未返回有效响应")
        payload = json.loads(body)
        if not isinstance(payload, dict) or any(payload.get(key) != value for key, value in required.items()):
            raise OpsError("回环健康探针不匹配")
    finally:
        connection.close()


def swap(raw: str, target: str | None, probe: str, api: str | None):
    root, front = release_root(raw), loopback(probe)
    if front.path not in ("", "/"):
        raise OpsError("静态探针必须指向本机演练根地址")
    endpoint = loopback(api) if api else None
    if endpoint and endpoint.path != "/health":
        raise OpsError("API 探针只允许 /health")
    if os.name == "nt":
        raise OpsError("原子软链切换在 Linux 演练，Windows 只执行备份、验证和恢复")
    with release_lock(root):
        old = get_pointer(root, "current")
        prev = get_pointer(root, "previous")
        target = ident(target) if target is not None else prev
        if target is None:
            raise OpsError("没有可回滚的稳定版本")
        check_release(root, target)
        if target == old:
            # 可以重做探针，但不会破坏上一版本指针。
            expect_json(front, "/" + VERSION_FILE, {"version": target})
            if endpoint:
                expect_json(endpoint, "/health", {"data": {"healthy": True}})
            return {"current": old, "previous": prev, "already_active": True}
        pointer(root, "previous", old)
        try:
            pointer(root, "current", target)
            expect_json(front, "/" + VERSION_FILE, {"version": target})
            if endpoint:
                expect_json(endpoint, "/health", {"data": {"healthy": True}})
        except Exception as failure:
            try:
                pointer(root, "current", old)
                pointer(root, "previous", prev)
                if old is not None:
                    expect_json(front, "/" + VERSION_FILE, {"version": old})
            except Exception as revert_failure:
                raise OpsError("发生切换失败，恢复指针或复检也未成功，保留两个版本；需本机人工核查") from revert_failure
            raise OpsError("候选探针失败，已恢复原静态指针；数据库未改") from failure
        return {"current": target, "previous": old}


def main(argv=None):
    cli = argparse.ArgumentParser(description=__doc__)
    cmd = cli.add_subparsers(dest="command", required=True)
    p = cmd.add_parser("backup")
    p.add_argument("--database", required=True)
    p.add_argument("--output", required=True)
    p.add_argument("--version", required=True)
    p.add_argument("--media")
    p.add_argument("--config")
    p = cmd.add_parser("verify")
    p.add_argument("--backup", required=True)
    p = cmd.add_parser("restore")
    p.add_argument("--backup", required=True)
    p.add_argument("--output", required=True)
    p = cmd.add_parser("init-release-root")
    p.add_argument("--root", required=True)
    p = cmd.add_parser("stage")
    p.add_argument("--root", required=True)
    p.add_argument("--source", required=True)
    p.add_argument("--version", required=True)
    for m in ("activate", "rollback"):
        p = cmd.add_parser(m)
        p.add_argument("--root", required=True)
        if m == "activate":
            p.add_argument("--version", required=True)
        p.add_argument("--probe", required=True)
        p.add_argument("--api-health")
    args = cli.parse_args(argv)
    try:
        if args.command == "backup":
            result = backup(args.database, args.output, args.version, args.media, args.config)
        elif args.command == "verify":
            result = inspect_backup(args.backup)
        elif args.command == "restore":
            result = restore(args.backup, args.output)
        elif args.command == "init-release-root":
            result = init(args.root)
        elif args.command == "stage":
            result = release_stage(args.root, args.source, args.version)
        else:
            result = swap(args.root, getattr(args, "version", None), args.probe, args.api_health)
        print(json.dumps(result, ensure_ascii=False, sort_keys=True))
    except (OpsError, OSError, sqlite3.Error, json.JSONDecodeError, ValueError, http.client.HTTPException) as exc:
        prefix = str(exc) if isinstance(exc, OpsError) else f"输入或本机 I/O 操作失败：{type(exc).__name__}"
        print(prefix, file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
