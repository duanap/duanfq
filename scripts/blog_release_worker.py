"""一次性消费博客发布快照，生成隔离静态候选，不切正式站。"""
import argparse
from contextlib import closing,contextmanager
from hashlib import sha256
import json
import os
from pathlib import Path
from sqlite3 import Error as SQLiteError
import subprocess
from tempfile import TemporaryDirectory

from blog_publish import ROOT, PublishError, build_candidate, encode, read_db, read_snapshot


class JobError(RuntimeError):
    pass


def atomic_json(path, payload):
    temporary=path.with_name("." + path.name + ".tmp")
    with temporary.open("x",encoding="utf-8", newline="\n") as stream:
        json.dump(payload,stream,ensure_ascii=False,sort_keys=True)
        stream.write("\n")
        stream.flush()
        os.fsync(stream.fileno())
    os.replace(temporary,path)


@contextmanager
def acquire(parent, *, advisory=False):
    if os.name == "posix" and (advisory or (parent / ".portal-release-root").exists()):
        import fcntl
        if (parent / ".blog-worker-lock").exists():
            raise JobError("检测到旧发布锁，请先核实旧进程")
        fd = os.open(parent / ".portal-worker.lock", os.O_RDWR | os.O_CREAT | os.O_NOFOLLOW, 0o600)
        try:
            try:
                fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
            except BlockingIOError as error:
                raise JobError("已有发布任务；不会并发覆盖") from error
            yield
        finally:
            os.close(fd)
        return
    lock=parent/".blog-worker-lock"
    try:
        lock.mkdir()
    except FileExistsError as error:
        raise JobError("已有发布任务；不会并发覆盖。若进程异常退出，请先人工确认.") from error
    try:
        yield
    finally:
        lock.rmdir()


def choose_root(value):
    permitted=ROOT/"test-results"
    out=Path(value).resolve()
    if out.parent!=permitted.resolve() or Path(value).is_symlink():
        raise JobError("只能写本仓库 test-results 下的独立隔离目录")
    permitted.mkdir(exist_ok=True)
    out.mkdir(exist_ok=True)
    return out


def exact_commit():
    clean=subprocess.check_output(["git","status","--porcelain","--untracked-files=all"],cwd=ROOT)
    if clean.strip():
        raise JobError("先保存到本地提交，确保构建结果可复验")
    return subprocess.check_output(["git","rev-parse","HEAD"],cwd=ROOT,text=True).strip()


def freeze_database(database,target):
    # 一致性 SQLite backup：不复制纸面上同名的在线库，也不把临时库放进候选。
    from sqlite3 import connect
    with closing(read_db(database)) as source, closing(connect(target)) as dest:
        pages=source.execute("PRAGMA page_count").fetchone()[0]
        size=source.execute("PRAGMA page_size").fetchone()[0]
        if pages*size>64*1024*1024:
            raise JobError("隔离练习数据库超过 64 MiB")
        source.backup(dest)
    if target.stat().st_size>64*1024*1024:
        raise JobError("隔离练习数据库超过 64 MiB，拒绝将它用于此运行器")


def publication_generation(database):
    with closing(read_db(database)) as conn:
        return conn.execute(
            "SELECT COALESCE(MAX(e.id), 0) FROM publication_events e "
            "JOIN documents d ON d.id=e.document_id WHERE d.kind='post'"
        ).fetchone()[0]


def stale_publication(database, current_ready, snapshot, generation):
    if current_ready.exists():
        previous = json.loads(current_ready.read_text(encoding="utf-8"))
        prior = previous.get("publicationGeneration")
        if type(prior) is not int or prior < 0:
            # 旧清单没有单调水位，不能安全断定其先后。保留此目录。
            return "unverified-previous-generation"
        if generation < prior or (
            generation == prior and snapshot != previous.get("snapshotSha256")
        ):
            return "superseded"
    return "superseded" if publication_generation(database) != generation else None


def process_once(database,output,*,node="node",retry_failed=False,build=build_candidate,commit_fn=exact_commit):
    folder=choose_root(output)
    commit=commit_fn()
    with acquire(folder),TemporaryDirectory(prefix=".blog-job-",dir=folder) as path:
        work=Path(path)
        temp_db=work/"input.sqlite"
        try:
            freeze_database(database,temp_db)
            snapshot=read_snapshot(temp_db)
            generation=publication_generation(temp_db)
        except (PublishError,OSError,SQLiteError,JobError):
            return {"status":"invalid-input","message":"快照校验失败；未触碰已有候选"}
        snapshot_digest=sha256(encode(snapshot)).hexdigest()
        active_mode=os.environ.get("PUBLIC_PORTAL_INTERACTIONS","")=="1"
        identity=sha256(f"{commit}\0{int(active_mode)}\0{snapshot_digest}".encode("ascii")).hexdigest()
        destination=folder/("blog-"+identity)
        state=folder/("result-"+identity+".json")
        latest=folder/"latest-ready.json"
        blocked=stale_publication(database,latest,snapshot_digest,generation)
        if blocked:
            return {"status":blocked, "publicationGeneration":generation}
        if destination.exists():
            metadata=json.loads((destination/"build.json").read_text(encoding="utf-8"))
            if metadata.get("identity")!=identity or not (destination/"site/index.html").is_file():
                raise JobError("已存在状态与候选产物不一致；未自动覆盖")
            checked={**metadata,"publicationGeneration":generation}
            atomic_json(latest,checked)
            return {**checked,"status":"unchanged"}
        previous=json.loads(state.read_text(encoding="utf-8")) if state.exists() else {}
        if previous.get("status")=="failed" and not retry_failed:
            return {**previous,"status":"failed-without-rerun"}
        if previous.get("status")=="running" and not retry_failed:
            return {**previous,"status":"interrupted-without-rerun"}
        meta={"commit":commit,"identity":identity,"snapshotSha256":snapshot_digest,"itemCount":len(snapshot["posts"]),"liveInteractions":active_mode,"publicationGeneration":generation}
        atomic_json(state,{**meta,"status":"running"})
        ready=work/"ready"
        ready.mkdir()
        try:
            result=build(temp_db,ready/"site",node=node)
            if result.get("snapshotSha256") != snapshot_digest or not (ready/"site/index.html").is_file():
                raise JobError("构建内容与冻结快照不一致")
        except (PublishError,OSError,JobError):
            atomic_json(state,{**meta,"status":"failed","message":"博客静态候选构建失败，保留上一个产物"})
            return {**meta,"status":"failed"}
        success={**meta,"status":"ready","directory":destination.name}
        atomic_json(ready/"build.json",success)
        os.rename(ready,destination)
        blocked=stale_publication(database,latest,snapshot_digest,generation)
        if blocked:
            result={**success,"status":blocked}
            atomic_json(state,result)
            return result
        atomic_json(state,success)
        atomic_json(latest,success)
        return success


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--database",required=True)
    parser.add_argument("--out",required=True)
    parser.add_argument("--node",default="node")
    parser.add_argument("--retry-failed",action="store_true")
    args=parser.parse_args()
    try:
        result=process_once(args.database,args.out,node=args.node,retry_failed=args.retry_failed)
    except (JobError,PublishError,OSError,SQLiteError):
        print(json.dumps({"status":"blocked","message":"无法启动本地发布任务；已有站点与成功候选不变"},ensure_ascii=False))
        return 2
    print(json.dumps(result,ensure_ascii=False,sort_keys=True))
    return 0 if result.get("status") in {"ready","unchanged"} else 1


if __name__=="__main__":
    raise SystemExit(main())
