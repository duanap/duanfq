"""同一个 SQLite 快照的博客、动态、作品、站点设置联合预演，不切生产。"""
import argparse
from contextlib import closing
from datetime import datetime, timezone
from hashlib import file_digest, sha256
import json
import os
from pathlib import Path
import re
import sqlite3
import subprocess
from tempfile import TemporaryDirectory
from uuid import uuid4

from blog_publish import ROOT, PublishError, dest_path, encode, migrate_authors as migrate_blog, read_db, read_snapshot as read_blog
from moments_publish import migrate_authors as migrate_moments, read_snapshot as read_moments
from works_publish import migrate as migrate_works, read_snapshot as read_works


STRICT_MODES = {"preview", "production"}
SNAPSHOTS = {
    "site": "PORTAL_SITE_SNAPSHOT",
    "blog": "PORTAL_BLOG_SNAPSHOT",
    "moments": "PORTAL_MOMENTS_SNAPSHOT",
    "works": "PORTAL_WORKS_SNAPSHOT",
}
MANIFEST_NAME = "release-manifest.json"
PRIVATE_INPUT_NAMES = {MANIFEST_NAME, *(name + ".json" for name in SNAPSHOTS)}
RELEASE_ID = re.compile(r"[a-z0-9]+(?:-[a-z0-9]+)*")
FULL_SHA = re.compile(r"[0-9a-f]{40}")


def target(path):
    out=dest_path(path)
    scope=(ROOT/"test-results").resolve()
    if not out.parent.is_relative_to(scope):
        raise PublishError("联合构建仅允许输出至本地 test-results 的隔离目录")
    return out


def migrate_chain(database, out):
    """把旧作者稿合并迁移到指定新 SQLite；调用方须保证 out 为新输出路径。"""
    with TemporaryDirectory(prefix=".lifecycle-migration-",dir=out.parent) as temp:
        phase=Path(temp)
        blogs=phase/"blog.sqlite"
        moments=phase/"moments.sqlite"
        works=phase/"works.sqlite"
        book=migrate_blog(database,blogs)
        timeline=migrate_moments(blogs,moments)
        portfolio=migrate_works(moments,works)
        with closing(sqlite3.connect(works)) as verify:
            if verify.execute("PRAGMA integrity_check").fetchall()!=[("ok",)] or verify.execute("PRAGMA foreign_key_check").fetchone():
                raise PublishError("联合迁移完整性检查失败")
        # 硬链接只能创建新目标，且各单项步骤全部成功才转交。
        os.link(works,out)
    return {"blog":book,"moments":timeline,"works":portfolio}


def stage_migration(database,path):
    out=target(path)
    return migrate_chain(database,out)


def git_head(expected=None):
    result=subprocess.run(
        ["git","rev-parse","--verify","HEAD^{commit}"],
        cwd=ROOT, check=False, capture_output=True, text=True,
    )
    commit=result.stdout.strip()
    if result.returncode or not FULL_SHA.fullmatch(commit):
        raise PublishError("严格候选必须确认当前 Git 工作树的完整提交")
    if expected is not None and expected != commit:
        raise PublishError("指定的源码 Git SHA 与当前 HEAD 不一致")
    return commit


def freeze(database,frozen):
    with closing(read_db(database)) as origin,closing(sqlite3.connect(frozen)) as immutable:
        size=origin.execute("PRAGMA page_size").fetchone()[0]*origin.execute("PRAGMA page_count").fetchone()[0]
        if size>64*1024*1024:
            raise PublishError("隔离演练数据库超出 64 MiB")
        origin.backup(immutable)
        if immutable.execute("PRAGMA journal_mode=DELETE").fetchone()!=("delete",):
            raise PublishError("无法冻结一份不依赖 WAL 的 SQLite 副本")


def validate_frozen(frozen):
    with closing(read_db(frozen)) as conn:
        conn.execute("BEGIN")
        if conn.execute("PRAGMA user_version").fetchone()!=(5,):
            raise PublishError("严格候选只接受隔离 SQLite v5")
        if conn.execute("PRAGMA integrity_check").fetchall()!=[("ok",)] or conn.execute("PRAGMA foreign_key_check").fetchone():
            raise PublishError("冻结 SQLite 完整性或外键校验失败")
        if conn.execute("""
            SELECT 1 FROM published p
            LEFT JOIN documents d ON d.id=p.document_id
            LEFT JOIN revisions r ON r.document_id=p.document_id AND r.revision=p.revision
            WHERE d.id IS NULL OR d.deleted_at IS NOT NULL OR d.kind<>p.kind OR p.revision>d.revision
               OR r.revision IS NULL OR r.slug<>p.slug OR r.title<>p.title OR r.markdown<>p.markdown
               OR NOT EXISTS (SELECT 1 FROM publication_events e
                  WHERE e.document_id=p.document_id AND e.revision=p.revision AND e.action='publish')
            LIMIT 1
        """).fetchone():
            raise PublishError("公开内容与已发布修订的关系不一致")
        if conn.execute("""
            SELECT 1 FROM publication_events e
            LEFT JOIN revisions r ON r.document_id=e.document_id AND r.revision=e.revision
            WHERE r.revision IS NULL LIMIT 1
        """).fetchone():
            raise PublishError("历史发布事件缺少对应修订，拒绝回填")
    with frozen.open("rb") as stream:
        return file_digest(stream, "sha256").hexdigest()


def stage_inputs(frozen,directory,*,node,env,mode=None,allow_legacy_site=False,source_commit=None,release_id=None,commit=None):
    if mode is not None:
        if mode not in STRICT_MODES or allow_legacy_site:
            raise PublishError("严格候选的 mode 只允许 preview 或 production，禁止旧站点回填")
        if commit is not None:
            if not isinstance(commit,str) or not FULL_SHA.fullmatch(commit):
                raise PublishError("严格候选必须确认完整 40 位源码提交")
            if source_commit is not None and source_commit != commit:
                raise PublishError("指定的源码 Git SHA 与当前 HEAD 不一致")
        else:
            commit=git_head(source_commit)
        frozen_digest=validate_frozen(frozen)
        release_id = f"{mode}-{commit[:8]}-{uuid4().hex[:16]}" if release_id is None else release_id
        if not isinstance(release_id,str) or len(release_id)>96 or not RELEASE_ID.fullmatch(release_id):
            raise PublishError("Release ID 只能用小写字母、数字和单个连字符")
    elif source_commit is not None or release_id is not None:
        raise PublishError("Release 元数据需要显式 preview 或 production 模式")

    directory.mkdir(mode=0o700)
    site=directory/"site.json"
    with closing(read_db(frozen)) as lookup:
        exists=lookup.execute("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='site_settings_state'").fetchone()
        managed=exists and lookup.execute("SELECT published FROM site_settings_state WHERE id=1").fetchone()
    paths={}
    if managed and managed[0] is not None:
        exporter=ROOT/"apps/api/src/site-export.ts"
        outcome=subprocess.run([node,str(exporter),str(frozen),str(site)],cwd=ROOT,env=env,check=False,capture_output=True)
        if outcome.returncode or not site.is_file():
            raise PublishError("站点设置公开快照导出失败")
        paths["site"]=site
    elif not allow_legacy_site:
        raise PublishError("必须先确认并发布隔离库的站点设置；不会把编辑中的配置当公开设置")

    snapshots={"blog":read_blog(frozen),"moments":read_moments(frozen),"works":read_works(frozen)}
    if mode is not None:
        works=snapshots["works"]
        public_works={entry["slug"] for entry in works["projects"]}
        if any(log["project"] not in public_works for log in works["changelogs"]):
            raise PublishError("严格候选的作品日志找不到同一快照中的公开作品")
        settings=json.loads(site.read_text(encoding="utf-8"))["settings"]
        if set(settings["home"]["featuredWorks"])-public_works:
            raise PublishError("严格候选的首页精选关联了未公开作品")
    for key,value in snapshots.items():
        output=directory/(key+".json")
        with output.open("xb") as stream:
            stream.write(encode(value))
        paths[key]=output

    hashes={key:sha256(path.read_bytes()).hexdigest() for key,path in paths.items()}
    fingerprint={SNAPSHOTS[key]: value for key,value in hashes.items()}
    manifest=None
    if mode is not None:
        if set(hashes)!=set(SNAPSHOTS):
            raise PublishError("严格候选缺少必需快照")
        with frozen.open("rb") as stream:
            if file_digest(stream, "sha256").hexdigest()!=frozen_digest:
                raise PublishError("读取快照期间冻结 SQLite 发生变化")
        public_digest=sha256("".join(f"{key}:{hashes[key]}\n" for key in SNAPSHOTS).encode("ascii")).hexdigest()
        manifest={
            "format":1,"mode":mode,"sourceCommit":commit,"schemaVersion":5,
            "contentRevision":public_digest,"releaseId":release_id,"snapshots":hashes,
            "builtAt":datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00","Z"),
        }
        manifest_path=directory/MANIFEST_NAME
        with manifest_path.open("xb") as stream:
            stream.write(encode(manifest))
        env.update(PORTAL_BUILD_MODE=mode,PORTAL_RELEASE_MANIFEST=str(manifest_path))
        for path in (*paths.values(),manifest_path):
            path.chmod(0o400)
    else:
        env.update({SNAPSHOTS[key]:str(path) for key,path in paths.items()})
    return fingerprint,manifest


def build_candidate(database,path,*,node="node",live=False,allow_legacy_site=False,mode=None,source_commit=None,release_id=None,include_media=False,media_dir=None):
    out=target(path)
    lock=out.parent/("."+out.name+".lifecycle-lock")
    lock.mkdir()
    try:
        with TemporaryDirectory(prefix=".lifecycle-release-",dir=out.parent) as temp:
            root=Path(temp)
            static=root/"rendered"
            frozen=root/"release.sqlite"
            freeze(database,frozen)
            env={key:value for key,value in os.environ.items() if key not in {
                *SNAPSHOTS.values(),"PORTAL_BUILD_MODE","PORTAL_RELEASE_MANIFEST","PUBLIC_PORTAL_INTERACTIONS"}}
            env["ASTRO_TELEMETRY_DISABLED"]="1"
            if live:
                env["PUBLIC_PORTAL_INTERACTIONS"]="1"
            fingerprint,manifest=stage_inputs(
                frozen,root/"inputs",node=node,env=env,mode=mode,allow_legacy_site=allow_legacy_site,
                source_commit=source_commit,release_id=release_id,
            )
            media=None
            if include_media:
                if manifest is None:
                    raise PublishError("媒体回执只能来自同一份严格公开快照")
                from receipt_media import collect_media_references
                media=collect_media_references(root/"inputs",server_db=frozen,media_dir=media_dir)
            astro_package=ROOT/"node_modules/astro"
            info=astro_package/"package.json"
            if not info.is_file():
                raise PublishError("请先从唯一锁文件安装依赖")
            astro=astro_package/json.loads(info.read_text(encoding="utf-8"))["bin"]["astro"]
            result=subprocess.run([node,str(astro_package/astro),"build","--outDir",str(static)],cwd=ROOT,env=env,check=False)
            if result.returncode:
                raise PublishError("组合 Astro 构建失败，没有改变上一版")
            if not all((static/name).is_file() for name in [
                "index.html","404.html","works/index.html","activity/moments/index.html","activity/blog/index.html","sitemap.xml"
            ]):
                raise PublishError("联合构建缺少关键静态页面")
            if any(
                item.is_symlink() or any(
                    part.startswith(".") or part.endswith((".sqlite",".db",".env",".log"))
                    or (manifest is not None and part.lower() in PRIVATE_INPUT_NAMES)
                    for part in item.relative_to(static).parts
                )
                for item in static.rglob("*")
            ):
                raise PublishError("构建包含内部运维文件，停止交付")
            if os.path.lexists(out):
                raise PublishError("目标候选已存在，不覆盖")
            os.rename(static,out)
    finally:
        lock.rmdir()
    result={"status":"isolated-candidate","sha256":fingerprint,"liveInteractions":live}
    if manifest is not None:
        result["manifest"]=manifest
    if media is not None:
        result["mediaReferences"]=media
    return result


def main(argv=None):
    parser=argparse.ArgumentParser(description=__doc__)
    sub=parser.add_subparsers(dest="action",required=True)
    for action in ("migrate","build"):
        cli=sub.add_parser(action)
        cli.add_argument("--database",required=True)
        cli.add_argument("--out",required=True)
        if action=="build":
            cli.add_argument("--node",default="node")
            cli.add_argument("--live-interactions",action="store_true")
            cli.add_argument("--allow-legacy-site",action="store_true")
            cli.add_argument("--mode",choices=sorted(STRICT_MODES))
            cli.add_argument("--source-commit")
            cli.add_argument("--release-id")
    args=parser.parse_args(argv)
    try:
        if args.action=="migrate":
            result=stage_migration(args.database,args.out)
        else:
            result=build_candidate(
                args.database,args.out,node=args.node,live=args.live_interactions,
                allow_legacy_site=args.allow_legacy_site,mode=args.mode,
                source_commit=args.source_commit,release_id=args.release_id,
            )
        print(json.dumps(result,ensure_ascii=False))
        return 0
    except (PublishError,OSError,sqlite3.Error) as error:
        print("联合预演停止："+str(error))
        return 1


if __name__=="__main__":
    raise SystemExit(main())
