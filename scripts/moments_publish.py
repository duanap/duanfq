"""只读生成朋友圈公开快照、迁移作者文件至独立副本、构建隔离候选。"""
from __future__ import annotations

import argparse
from contextlib import closing
from datetime import date, datetime, time
import hashlib
import json
import os
from pathlib import Path
import sqlite3
import subprocess
import sys
from tempfile import TemporaryDirectory

from blog_publish import (
    BLOG, FRONT, MAX_POSTS, MAX_TOTAL_BYTES, PRIVATE_PARTS, ROOT, TZ,
    PublishError, assert_schema, db_input, dest_path, encode, published_date,
    read_db, read_snapshot as read_blog_snapshot, slug_ok, text, unique_object,
    valid_cover, COVER, SERVER_IMAGE,
)


def normalize(row):
    slug, title, markdown, revision, instant = row
    if not slug_ok(slug) or type(revision) is not int or not 1 <= revision <= 2**53 - 1:
        raise PublishError("动态标识或修订号不合法")
    title = text(title, 160, "标题")
    if not isinstance(markdown, str) or not 1 <= len(markdown) <= 16_384:
        raise PublishError(f"{slug} 动态正文缺失或过长")
    markdown = markdown.replace("\r\n", "\n").replace("\r", "\n")
    if any(ord(c) < 32 and c not in ("\n", "\t") or ord(c) == 127 for c in markdown):
        raise PublishError(f"{slug} 动态正文包含不允许的控制字符")
    meta = {"date": published_date(instant), "tags": ["生活"], "photos": [], "cover": ""}
    header = FRONT.match(markdown)
    if markdown.startswith("---\n"):
        if not header:
            raise PublishError(f"{slug} 动态元数据边界不完整")
        try:
            fields = json.loads(header[1], object_pairs_hook=unique_object)
        except (ValueError, TypeError) as exc:
            raise PublishError(f"{slug} 动态元数据不是唯一键 JSON 对象") from exc
        if not isinstance(fields, dict) or set(fields) - set(meta):
            raise PublishError(f"{slug} 动态元数据只允许日期、标签、照片、封面")
        meta.update(fields)
        markdown = markdown[header.end():]
    try:
        day = date.fromisoformat(meta["date"])
    except (ValueError, TypeError) as exc:
        raise PublishError(f"{slug} 动态日期无效") from exc
    if day.isoformat() != meta["date"] or not 2000 <= day.year <= 2100:
        raise PublishError(f"{slug} 动态日期不合法")
    tags = meta["tags"]
    if not isinstance(tags, list) or not 1 <= len(tags) <= 16:
        raise PublishError(f"{slug} 动态需要 1–16 个标签")
    tags = list(dict.fromkeys(text(tag, 32, "标签") for tag in tags))
    photos = meta["photos"]
    if not isinstance(photos, list) or len(photos) > 9 or any(
        not isinstance(key, str) or not COVER.fullmatch(key) or not (SERVER_IMAGE.fullmatch(key) or valid_cover(key)) for key in photos
    ):
        raise PublishError(f"{slug} 动态照片必须是服务器图片或仓库内现有安全素材")
    cover = meta["cover"]
    if not isinstance(cover, str) or cover and cover not in photos:
        raise PublishError(f"{slug} 动态封面只能选用同一条动态的照片")
    body = markdown.strip()
    if not body or len(body) > 4000:
        raise PublishError(f"{slug} 动态须有 1–4000 字符的纯文本正文")
    return {
        "id": slug, "title": title, "date": day.isoformat(), "text": body,
        "tags": tags, "photos": photos, "cover": cover or (photos[0] if photos else ""),
        "revision": revision,
    }


def author_items():
    legacy = json.loads((BLOG / "moments.json").read_text(encoding="utf-8"))
    items = {}
    for m in legacy:
        slug = m["id"]
        if slug in items:
            raise PublishError("原动态文件有重复标识")
        stamp = int(datetime.combine(date.fromisoformat(m["date"]), time(), TZ).timestamp() * 1000)
        metadata = {key: m[key] for key in ("date", "tags", "photos")}
        # 原照片顺序和默认封面不变；只写受控字段，不带演示点赞数字。
        if m.get("cover"):
            metadata["cover"] = m["cover"]
        markdown = "---\n" + json.dumps(metadata, ensure_ascii=False, sort_keys=True) + "\n---\n\n" + m["text"]
        normalize((slug, m["title"], markdown, 1, stamp))
        items[slug] = (m["title"], markdown, stamp)
    return items


def read_snapshot(database):
    with closing(read_db(database)) as conn:
        assert_schema(conn)
        conn.execute("BEGIN")
        rows = conn.execute(
            "SELECT document_id,slug,title,markdown,revision,published_at FROM published WHERE kind='moment' "
            "ORDER BY published_at DESC, document_id DESC LIMIT ?", (MAX_POSTS + 1,),
        ).fetchall()
        formerly_visible = conn.execute(
            "SELECT DISTINCT e.document_id,r.slug FROM publication_events e "
            "JOIN documents d ON d.id=e.document_id AND d.kind='moment' "
            "JOIN revisions r ON r.document_id=e.document_id AND r.revision=e.revision "
            "WHERE e.action='publish' ORDER BY e.document_id,r.slug LIMIT ?", (MAX_POSTS + 1,),
        ).fetchall()
    if max(len(rows), len(formerly_visible)) > MAX_POSTS:
        raise PublishError("朋友圈公开快照超出本机候选数量限制")
    stable = {}
    for document, slug in [*formerly_visible, *((row[0], row[1]) for row in rows)]:
        if not slug_ok(slug) or document in stable and stable[document] != slug:
            raise PublishError("动态修改了既有公开链接标识，拒绝构建")
        stable[document] = slug
    published = [normalize(row[1:]) for row in rows]
    by_id = {x["id"]: x for x in published}
    if len(by_id) != len(published):
        raise PublishError("朋友圈快照含重复公开标识")
    source = author_items()
    order = [by_id[key] for key in source if key in by_id]
    order.extend(x for x in published if x["id"] not in source)
    snap = {"format": 1, "moments": order, "managed": sorted(set(stable.values()))}
    if len(encode(snap)) > MAX_TOTAL_BYTES:
        raise PublishError("朋友圈快照超过 2 MiB 限制")
    return snap


def migrate_authors(database, target):
    source, out = db_input(database), dest_path(target)
    inserted, already = [], []
    with TemporaryDirectory(prefix=".moments-author-", dir=out.parent) as root:
        work = Path(root) / "migrated.sqlite"
        with closing(read_db(source)) as src, closing(sqlite3.connect(work, timeout=3)) as conn:
            assert_schema(src)
            src.backup(conn)
            if conn.execute("PRAGMA journal_mode=DELETE").fetchone() != ("delete",):
                raise PublishError("不能生成独立的迁移数据库")
            conn.execute("PRAGMA foreign_keys=ON")
            with conn:
                for slug, (title, markdown, stamp) in author_items().items():
                    current = conn.execute(
                        "SELECT id,title,markdown,revision,deleted_at FROM documents WHERE kind='moment' AND slug=?",
                        (slug,)
                    ).fetchone()
                    published = conn.execute(
                        "SELECT document_id,title,markdown,revision,published_at FROM published WHERE kind='moment' AND slug=?",
                        (slug,)
                    ).fetchone()
                    history = conn.execute(
                        "SELECT 1 FROM publication_events e JOIN revisions r ON r.document_id=e.document_id "
                        "AND r.revision=e.revision JOIN documents d ON d.id=e.document_id "
                        "WHERE e.action='publish' AND d.kind='moment' AND r.slug=? LIMIT 1", (slug,)
                    ).fetchone()
                    if current or published or history:
                        if current and current[1:] == (title, markdown, 1, None) and published == (current[0], title, markdown, 1, stamp):
                            already.append(slug)
                            continue
                        raise PublishError(f"{slug} 已有独立草稿、公开稿或下架记录；不会覆盖或恢复")
                    document = conn.execute(
                        "INSERT INTO documents(kind,slug,title,markdown,revision,updated_at) VALUES('moment',?,?,?,1,?)",
                        (slug, title, markdown, stamp)
                    ).lastrowid
                    conn.execute(
                        "INSERT INTO revisions(document_id,revision,slug,title,markdown,created_at) VALUES(?,1,?,?,?,?)",
                        (document, slug, title, markdown, stamp)
                    )
                    conn.execute(
                        "INSERT INTO published(document_id,kind,slug,title,markdown,revision,published_at) "
                        "VALUES(?,'moment',?,?,?,1,?)", (document, slug, title, markdown, stamp)
                    )
                    conn.execute(
                        "INSERT INTO publication_events(document_id,revision,action,occurred_at) VALUES(?,1,'publish',?)",
                        (document, stamp)
                    )
                    inserted.append(slug)
                if conn.execute("PRAGMA integrity_check").fetchall() != [("ok",)] or conn.execute("PRAGMA foreign_key_check").fetchone():
                    raise PublishError("独立动态库完整性核验失败")
        read_snapshot(work)
        with work.open("r+b") as stream:
            os.fsync(stream.fileno())
        work.chmod(0o600)
        os.link(work, out)
    return {"migrated": inserted, "alreadyPresent": already}


def build_candidate(database, target, *, node="node", with_blog=False, live_interactions=False):
    out = dest_path(target)
    snapshot = read_snapshot(database)
    blog = read_blog_snapshot(database) if with_blog else None
    package = ROOT / "node_modules" / "astro"
    manifest = package / "package.json"
    cli = package / json.loads(manifest.read_text(encoding="utf-8"))["bin"]["astro"] if manifest.is_file() else None
    if cli is None or not cli.is_file():
        raise PublishError("请先按锁文件安装已有 Astro 依赖")
    lock = out.parent / ("." + out.name + ".moments-candidate-lock")
    lock.mkdir()
    try:
        with TemporaryDirectory(prefix=".moments-build-", dir=out.parent) as root:
            temp = Path(root)
            payload, built = temp / "moments.json", temp / "rendered"
            blob = encode(snapshot)
            payload.write_bytes(blob)
            env = {**os.environ, "ASTRO_TELEMETRY_DISABLED": "1", "PORTAL_MOMENTS_SNAPSHOT": str(payload)}
            env.pop("PORTAL_BLOG_SNAPSHOT", None)
            env.pop("PUBLIC_PORTAL_INTERACTIONS", None)
            if blog is not None:
                blog_file = temp / "blog.json"
                blog_file.write_bytes(encode(blog))
                env["PORTAL_BLOG_SNAPSHOT"] = str(blog_file)
            if live_interactions:
                env["PUBLIC_PORTAL_INTERACTIONS"] = "1"
            ran = subprocess.run([node,str(cli),"build","--outDir",str(built)], cwd=ROOT, env=env, check=False)
            if ran.returncode:
                raise PublishError("Astro 构建失败，未发布新候选")
            required = {"index.html", "activity/moments/index.html", "sitemap.xml"}
            required.update(f"activity/moments/{item['id']}/index.html" for item in snapshot["moments"])
            if blog is not None:
                required.update(f"blog/{article['id']}/index.html" for article in blog["posts"])
            if any(not (built / key).is_file() for key in required):
                raise PublishError("生成的候选缺少公开动态或文章路径")
            public = {item["id"] for item in snapshot["moments"]}
            if any((built / "activity" / "moments" / slug).exists() for slug in set(snapshot["managed"]) - public):
                raise PublishError("生成的候选包含应下架的动态")
            if any(
                part in PRIVATE_PARTS or part.startswith(".") or part.endswith((".sqlite",".sqlite-wal",".db",".env",".log"))
                for file in built.rglob("*") for part in file.relative_to(built).parts
            ):
                raise PublishError("生成的候选包含内部文件")
            if os.path.lexists(out):
                raise PublishError("构建中出现同名候选，不覆盖")
            os.rename(built,out)
    finally:
        lock.rmdir()
    return {"format":1, "moments":len(snapshot["moments"]), "snapshotSha256":hashlib.sha256(blob).hexdigest()}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    subs = parser.add_subparsers(dest="command", required=True)
    for name in ("export","migrate-authors","build-candidate"):
        op = subs.add_parser(name)
        op.add_argument("--database", required=True)
        op.add_argument("--out", required=True)
        if name == "build-candidate":
            op.add_argument("--node", default="node")
            op.add_argument("--with-blog", action="store_true")
            op.add_argument("--live-interactions", action="store_true")
    args = parser.parse_args()
    try:
        if args.command == "migrate-authors":
            info = migrate_authors(args.database,args.out)
        elif args.command == "export":
            out = dest_path(args.out)
            snapshot = read_snapshot(args.database)
            fd = os.open(out, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
            with os.fdopen(fd, "wb") as stream:
                stream.write(encode(snapshot))
            info = {"format":1,"moments":len(snapshot["moments"])}
        else:
            info = build_candidate(args.database,args.out,node=args.node,with_blog=args.with_blog,live_interactions=args.live_interactions)
        print(json.dumps(info,ensure_ascii=False,sort_keys=True))
        return 0
    except (PublishError,sqlite3.Error,OSError) as exc:
        print(str(exc) if isinstance(exc,PublishError) else f"隔离朋友圈操作失败：{type(exc).__name__}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
