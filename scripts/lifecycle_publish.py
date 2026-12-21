"""同一个 SQLite 快照的博客、动态、作品、站点设置联合预演，不切生产。"""
import argparse
from contextlib import closing
from hashlib import sha256
import json
import os
from pathlib import Path
import sqlite3
import subprocess
from tempfile import TemporaryDirectory

from blog_publish import ROOT, PublishError, dest_path, encode, migrate_authors as migrate_blog, read_db, read_snapshot as read_blog
from moments_publish import migrate_authors as migrate_moments, read_snapshot as read_moments
from works_publish import migrate as migrate_works, read_snapshot as read_works


def target(path):
    out=dest_path(path)
    scope=(ROOT/"test-results").resolve()
    if not out.parent.is_relative_to(scope):
        raise PublishError("联合构建仅允许输出至本地 test-results 的隔离目录")
    return out


def stage_migration(database,path):
    out=target(path)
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


def build_candidate(database,path,*,node="node",live=False,allow_legacy_site=False):
    out=target(path)
    lock=out.parent/("."+out.name+".lifecycle-lock")
    lock.mkdir()
    try:
        with TemporaryDirectory(prefix=".lifecycle-release-",dir=out.parent) as temp:
            root=Path(temp)
            static=root/"rendered"
            frozen=root/"release.sqlite"
            with closing(read_db(database)) as origin,closing(sqlite3.connect(frozen)) as immutable:
                size=origin.execute("PRAGMA page_size").fetchone()[0]*origin.execute("PRAGMA page_count").fetchone()[0]
                if size>64*1024*1024:
                    raise PublishError("隔离演练数据库超出 64 MiB")
                origin.backup(immutable)
            env={key:value for key,value in os.environ.items() if key not in {
                "PORTAL_BLOG_SNAPSHOT","PORTAL_MOMENTS_SNAPSHOT","PORTAL_WORKS_SNAPSHOT","PORTAL_SITE_SNAPSHOT","PUBLIC_PORTAL_INTERACTIONS"}}
            env["ASTRO_TELEMETRY_DISABLED"]="1"
            if live:
                env["PUBLIC_PORTAL_INTERACTIONS"]="1"
            sources={
                "PORTAL_BLOG_SNAPSHOT":read_blog(frozen),
                "PORTAL_MOMENTS_SNAPSHOT":read_moments(frozen),
                "PORTAL_WORKS_SNAPSHOT":read_works(frozen),
            }
            fingerprint={}
            for key,value in sources.items():
                output=root/(key.lower()+".json")
                raw=encode(value)
                output.write_bytes(raw)
                env[key]=str(output)
                fingerprint[key]=sha256(raw).hexdigest()
            with closing(read_db(frozen)) as lookup:
                exists=lookup.execute("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='site_settings_state'").fetchone()
                managed=exists and lookup.execute("SELECT published FROM site_settings_state WHERE id=1").fetchone()
            if managed and managed[0] is not None:
                site=root/"site.json"
                exporter=ROOT/"apps/api/src/site-export.ts"
                snapshot=subprocess.run([node,str(exporter),str(frozen),str(site)],cwd=ROOT,env=env,check=False,capture_output=True)
                if snapshot.returncode:
                    raise PublishError("站点设置公开快照导出失败")
                env["PORTAL_SITE_SNAPSHOT"]=str(site)
                fingerprint["PORTAL_SITE_SNAPSHOT"]=sha256(site.read_bytes()).hexdigest()
            elif not allow_legacy_site:
                raise PublishError("必须先确认并发布隔离库的站点设置；不会把编辑中的配置当公开设置")
            astro_package=ROOT/"node_modules/astro"
            info=astro_package/"package.json"
            if not info.is_file():
                raise PublishError("请先从唯一锁文件安装依赖")
            astro=astro_package/json.loads(info.read_text(encoding="utf-8"))["bin"]["astro"]
            result=subprocess.run([node,str(astro),"build","--outDir",str(static)],cwd=ROOT,env=env,check=False)
            if result.returncode:
                raise PublishError("组合 Astro 构建失败，没有改变上一版")
            if not all((static/name).is_file() for name in [
                "index.html","404.html","works/index.html","activity/moments/index.html","activity/blog/index.html","sitemap.xml"
            ]):
                raise PublishError("联合构建缺少关键静态页面")
            if any(
                item.is_symlink() or any(part.startswith(".") or part.endswith((".sqlite",".db",".env",".log")) for part in item.relative_to(static).parts)
                for item in static.rglob("*")
            ):
                raise PublishError("构建包含内部运维文件，停止交付")
            if os.path.lexists(out):
                raise PublishError("目标候选已存在，不覆盖")
            os.rename(static,out)
    finally:
        lock.rmdir()
    return {"status":"isolated-candidate","sha256":fingerprint,"liveInteractions":live}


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
    args=parser.parse_args(argv)
    try:
        if args.action=="migrate":
            result=stage_migration(args.database,args.out)
        else:
            result=build_candidate(args.database,args.out,node=args.node,live=args.live_interactions,allow_legacy_site=args.allow_legacy_site)
        print(json.dumps(result,ensure_ascii=False))
        return 0
    except (PublishError,OSError,sqlite3.Error) as error:
        print("联合预演停止："+str(error))
        return 1


if __name__=="__main__":
    raise SystemExit(main())
