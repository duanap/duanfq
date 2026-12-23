"""只读博客发布、在独立 SQLite 副本迁移作者文件、构建隔离候选。"""
from __future__ import annotations

import argparse
from contextlib import closing
from datetime import date, datetime, time, timedelta, timezone
import hashlib
import json
import os
from pathlib import Path
import re
import sqlite3
import subprocess
import sys
from tempfile import TemporaryDirectory

ROOT = Path(__file__).resolve().parents[1]
BLOG = ROOT / "src" / "content"
TZ = timezone(timedelta(hours=8))
SLUG = re.compile(r"[a-z0-9]+(?:-[a-z0-9]+)*\Z")
COVER = re.compile(r"[a-z0-9][a-z0-9-]{0,95}\Z")
SERVER_IMAGE = re.compile(r"server-image-([0-9a-f]{64})\Z")
FRONT = re.compile(r"\A---\n([\s\S]+?)\n---\n")
CATEGORIES = ("设计", "开发", "随笔")
MAX_POSTS = 300
MAX_TOTAL_BYTES = 2 * 1024 * 1024
PRIVATE_PARTS = {".git", "node_modules", "src", "tests", "runtime", "backups"}


class PublishError(RuntimeError):
    """输入不合格，未产生候选输出。"""


def slug_ok(value):
    return isinstance(value, str) and len(value) <= 96 and SLUG.fullmatch(value)


def text(value, size, field):
    if not isinstance(value, str) or not value.strip() or len(value) > size or any(ord(c) < 32 or ord(c) == 127 for c in value):
        raise PublishError(f"{field}字段格式不符")
    return value.strip()


def published_date(instant):
    if type(instant) is not int:
        raise PublishError("发布日期字段格式不符")
    try:
        result = datetime.fromtimestamp(instant / 1000, TZ).date()
    except (ValueError, OverflowError, OSError) as exc:
        raise PublishError("发布日期超出安全范围") from exc
    if not 2000 <= result.year <= 2100:
        raise PublishError("发布日期不在 2000–2100 年")
    return result.isoformat()


def valid_cover(cover):
    art = ROOT / "public" / "assets" / "art"
    if cover in {"board", "cards", "ocean"} or cover.startswith("scene"):
        return (art / f"{cover}.webp").is_file()
    return all((art / skin / f"{cover}.webp").is_file() for skin in ("light", "dark"))


def normalize(row):
    slug, title, markdown, rev, instant = row
    if not slug_ok(slug) or type(rev) is not int or rev < 1 or rev > 2**53 - 1:
        raise PublishError("文章标识或修订号不合法")
    title = text(title, 160, "标题")
    if not isinstance(markdown, str) or len(markdown) > 65_536 or "\x00" in markdown:
        raise PublishError("Markdown 正文不合法或超出大小限制")
    markdown = markdown.replace("\r\n", "\n").replace("\r", "\n")
    meta = {
        "title": title, "slug": slug, "description": "",
        "publishedAt": published_date(instant), "category": "随笔",
        "tags": ["随笔"], "cover": "", "featured": False, "draft": False,
    }
    found = FRONT.match(markdown)
    if markdown.startswith("---\n"):
        if not found:
            raise PublishError(f"{slug} 头部元数据边界不完整")
        try:
            fields = json.loads(found[1], object_pairs_hook=unique_object)
        except (ValueError, TypeError) as exc:
            raise PublishError(f"{slug} 头部需使用 JSON 对象且不能重复字段") from exc
        if not isinstance(fields, dict) or set(fields) - set(meta) or fields.get("slug", slug) != slug:
            raise PublishError(f"{slug} 头部字段或链接标识不符")
        meta.update(fields)
        markdown = markdown[found.end():]
    if meta["draft"] is not False or type(meta["featured"]) is not bool:
        raise PublishError(f"{slug} 发布快照不能携带草稿标志，精选必须为布尔值")
    if meta["category"] not in CATEGORIES:
        raise PublishError(f"{slug} 文章分类不受支持")
    try:
        date_value = date.fromisoformat(meta["publishedAt"])
    except (ValueError, TypeError) as exc:
        raise PublishError(f"{slug} 文章日期不合法") from exc
    if date_value.isoformat() != meta["publishedAt"] or not 2000 <= date_value.year <= 2100:
        raise PublishError(f"{slug} 文章日期范围或格式不合法")
    tags = meta["tags"]
    if not isinstance(tags, list) or not 1 <= len(tags) <= 16:
        raise PublishError(f"{slug} 需要 1–16 个标签")
    tags = list(dict.fromkeys(text(tag, 32, "标签") for tag in tags))
    cover = meta["cover"]
    if not isinstance(cover, str) or cover and (
        not COVER.fullmatch(cover) or
        not (SERVER_IMAGE.fullmatch(cover) or valid_cover(cover))
    ):
        raise PublishError(f"{slug} 封面不是服务器图片或仓库现有浅深色资源")
    desc = meta["description"]
    if desc != "":
        desc = text(desc, 450, "摘要")
    if not markdown.strip():
        raise PublishError(f"{slug} 缺少可发布正文")
    return {"id": slug, "title": title, "date": meta["publishedAt"], "revision": rev,
            "description": desc, "category": meta["category"], "tags": tags,
            "cover": cover, "featured": meta["featured"], "markdown": markdown.strip()}


def unique_object(pairs):
    obj = {}
    for key, val in pairs:
        if key in obj:
            raise ValueError("重复 JSON 键")
        obj[key] = val
    return obj


def path(raw):
    p = Path(raw)
    if not p.is_absolute() or p == Path(p.anchor) or ".." in p.parts:
        raise PublishError("仅允许非根绝对路径")
    if any(x.is_symlink() or getattr(x, "is_junction", lambda: False)() for x in (*p.parents, p)):
        raise PublishError("输入输出不能通过软链接或重解析目录")
    return p


def dest_path(raw):
    p = path(raw)
    if os.path.lexists(p) or not p.parent.is_dir():
        raise PublishError("输出必须为新位置且父目录已存在，不覆盖既有输出")
    if ROOT in p.parents and (ROOT / "test-results") not in p.parents:
        raise PublishError("工作树内仅允许写 test-results 下的一次性候选")
    return p


def db_input(raw):
    p = path(raw)
    if not p.is_file():
        raise PublishError("指定的隔离 SQLite 数据库不存在")
    return p


def read_db(raw):
    p = db_input(raw)
    return sqlite3.connect(p.as_uri() + "?mode=ro", uri=True, timeout=3)


def assert_schema(conn):
    version = conn.execute("PRAGMA user_version").fetchone()[0]
    if version not in {1, 2, 3, 4, 5}:
        raise PublishError("只支持已核实的 SQLite v1–v5 内容架构")
    expected = {
        "documents": {"id", "kind", "slug", "title", "markdown", "revision", "updated_at", "deleted_at"},
        "revisions": {"document_id", "revision", "slug", "title", "markdown", "created_at"},
        "published": {"document_id", "kind", "slug", "title", "markdown", "revision", "published_at"},
        "publication_events": {"id", "document_id", "revision", "action", "occurred_at"},
    }
    for table, columns in expected.items():
        actual = {row[1] for row in conn.execute(f"PRAGMA table_info({table})")}
        if not columns.issubset(actual):
            raise PublishError("SQLite 博客相关表结构不符合受控迁移版本")


def encode(snapshot):
    return (json.dumps(snapshot, ensure_ascii=False, sort_keys=True, separators=(",", ":")) + "\n").encode("utf-8")


def author_items():
    order = json.loads((BLOG / "blogOrder.json").read_text(encoding="utf-8"))
    if not isinstance(order, list) or not all(slug_ok(x) for x in order) or len(order) != len(set(order)):
        raise PublishError("原有文章顺序文件不合法")
    articles = {}
    for slug in order:
        raw = (BLOG / "blog" / f"{slug}.md").read_text(encoding="utf-8")
        header = FRONT.match(raw)
        if not header:
            raise PublishError(f"{slug} 缺少旧作者文件元数据")
        meta = json.loads(header[1], object_pairs_hook=unique_object)
        if not isinstance(meta, dict) or meta.get("slug") != slug or type(meta.get("draft")) is not bool:
            raise PublishError(f"{slug} 原有文章标识或草稿状态不合法")
        if meta["draft"]:
            continue
        stamp = int(datetime.combine(date.fromisoformat(meta["publishedAt"]), time(), TZ).timestamp() * 1000)
        normalize((slug, meta["title"], raw, 1, stamp))
        articles[slug] = (meta["title"], raw, stamp)
    return articles


def read_snapshot(database):
    with closing(read_db(database)) as conn:
        assert_schema(conn)
        conn.execute("BEGIN")
        rows = conn.execute(
            "SELECT document_id,slug,title,markdown,revision,published_at FROM published WHERE kind=? "
            "ORDER BY published_at DESC, document_id DESC LIMIT ?", ("post", MAX_POSTS + 1),
        ).fetchall()
        # 只读取历史公开修订的标识，不回退到当前草稿的标识或正文。
        released = conn.execute(
            "SELECT DISTINCT p.document_id,r.slug FROM publication_events p "
            "JOIN documents d ON d.id=p.document_id AND d.kind='post' "
            "JOIN revisions r ON r.document_id=p.document_id AND r.revision=p.revision "
            "WHERE p.action='publish' ORDER BY p.document_id, r.slug LIMIT ?", (MAX_POSTS + 1,)
        ).fetchall()
    if len(rows) > MAX_POSTS or len(released) > MAX_POSTS:
        raise PublishError("博客候选超出本地静态构建的记录上限")
    stable = {}
    for document_id, key in [*released, *((row[0], row[1]) for row in rows)]:
        if not slug_ok(key) or (document_id in stable and stable[document_id] != key):
            raise PublishError(f"{key} 修改了既有公开链接标识，拒绝构建；请先保存原标识")
        stable[document_id] = key
    posts = [normalize(row[1:]) for row in rows]
    post_by_id = {entry["id"]: entry for entry in posts}
    if len(post_by_id) != len(posts):
        raise PublishError("博客快照有重复标识")
    built_in = author_items()
    # 既有文章保留顺序和路由；新增只在原有文章之后按发布顺序出现。
    ordered = [post_by_id[key] for key in built_in if key in post_by_id]
    ordered += [entry for entry in posts if entry["id"] not in built_in]
    snap = {"format": 1, "posts": ordered, "managed": sorted(set(stable.values()))}
    if len(encode(snap)) > MAX_TOTAL_BYTES:
        raise PublishError("博客快照超出 2 MiB 候选限制")
    return snap


def migrate_authors(database, target):
    existing = db_input(database)
    out = dest_path(target)
    if existing == out:
        raise PublishError("不能覆盖数据库源")
    articles = author_items()
    migrated, skipped = [], []
    with TemporaryDirectory(prefix=".author-migration-", dir=out.parent) as work:
        tmp = Path(work) / "candidate.sqlite"
        with closing(read_db(existing)) as src, closing(sqlite3.connect(tmp, timeout=3)) as conn:
            assert_schema(src)
            src.backup(conn)
            if conn.execute("PRAGMA journal_mode=DELETE").fetchone() != ("delete",):
                raise PublishError("无法生成独立候选 SQLite")
            conn.execute("PRAGMA foreign_keys=ON")
            with conn:
                for slug, (title, raw, published) in articles.items():
                    old = conn.execute(
                        "SELECT id,title,markdown,revision,deleted_at FROM documents WHERE kind='post' AND slug=?", (slug,)
                    ).fetchone()
                    visible = conn.execute(
                        "SELECT document_id,title,markdown,revision,published_at FROM published WHERE kind='post' AND slug=?",
                        (slug,)
                    ).fetchone()
                    if old is not None or visible is not None:
                        if old and visible and old[1:] == (title, raw, 1, None) and visible == (old[0], title, raw, 1, published):
                            skipped.append(slug)
                            continue
                        raise PublishError(f"{slug} 已有独立数据；先人工对账，不覆盖")
                    id_number = conn.execute(
                        "INSERT INTO documents(kind,slug,title,markdown,revision,updated_at) VALUES('post',?,?,?,1,?)",
                        (slug, title, raw, published)
                    ).lastrowid
                    conn.execute(
                        "INSERT INTO revisions(document_id,revision,slug,title,markdown,created_at) VALUES(?,1,?,?,?,?)",
                        (id_number, slug, title, raw, published)
                    )
                    conn.execute(
                        "INSERT INTO published(document_id,kind,slug,title,markdown,revision,published_at) VALUES(?,'post',?,?,?,1,?)",
                        (id_number, slug, title, raw, published)
                    )
                    conn.execute(
                        "INSERT INTO publication_events(document_id,revision,action,occurred_at) VALUES(?,1,'publish',?)",
                        (id_number, published)
                    )
                    migrated.append(slug)
                if conn.execute("PRAGMA integrity_check").fetchall() != [("ok",)] or conn.execute("PRAGMA foreign_key_check").fetchone():
                    raise PublishError("独立迁移库完整性检查失败")
        read_snapshot(tmp)
        with tmp.open("r+b") as stream:
            os.fsync(stream.fileno())
        # 只发布到不存在的新文件名；不会覆盖竞态中出现的文件。
        os.link(tmp, out)
    return {"migrated": migrated, "alreadyPresent": skipped}


def build_candidate(database, target, *, node="node"):
    out = dest_path(target)
    snapshot = read_snapshot(database)
    package = ROOT / "node_modules" / "astro"
    installed = package / "package.json"
    relative = json.loads(installed.read_text(encoding="utf-8"))["bin"]["astro"] if installed.is_file() else ""
    astro = package / relative
    if not astro.is_file():
        raise PublishError("请先使用锁文件安装现有免费依赖")
    lock = out.parent / ("." + out.name + ".blog-candidate-lock")
    lock.mkdir()
    try:
        with TemporaryDirectory(prefix=".blog-candidate-", dir=out.parent) as work:
            temp = Path(work)
            payload = temp / "blog-snapshot.json"
            blob = encode(snapshot)
            payload.write_bytes(blob)
            scratch_dist = temp / "rendered"
            env = {**os.environ, "PORTAL_BLOG_SNAPSHOT": str(payload), "ASTRO_TELEMETRY_DISABLED": "1"}
            process = subprocess.run([node, str(astro), "build", "--outDir", str(scratch_dist)],
                                     env=env, cwd=ROOT, check=False)
            if process.returncode:
                raise PublishError("Astro 构建失败，未创建候选输出")
            routes = ["index.html", "activity/blog/index.html", "activity/blog/archive/index.html", "sitemap.xml"]
            routes += [f"blog/{post['id']}/index.html" for post in snapshot["posts"]]
            if any(not (scratch_dist / route).is_file() for route in routes):
                raise PublishError("静态构建不包含所有博客路径")
            if any((part in PRIVATE_PARTS or part.startswith(".") or part.endswith((".sqlite", ".sqlite-wal", ".db", ".env", ".log")))
                   for p in scratch_dist.rglob("*") for part in p.relative_to(scratch_dist).parts):
                raise PublishError("候选目录包含不允许交付的内部文件")
            mark = {"format": 1, "posts": len(snapshot["posts"]), "snapshotSha256": hashlib.sha256(blob).hexdigest()}
            if os.path.lexists(out):
                raise PublishError("候选输出在构建中出现，不进行覆盖")
            # 新候选目录，绝不改 dist、现有候选目录或生产位置。锁协调同名发布。
            os.rename(scratch_dist, out)
            return mark
    finally:
        lock.rmdir()


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    subs = parser.add_subparsers(dest="command", required=True)
    for name in ("export", "migrate-authors", "build-candidate"):
        item = subs.add_parser(name)
        item.add_argument("--database", required=True, help="隔离的 SQLite 数据库绝对路径")
        item.add_argument("--out", required=True, help="不存在的隔离输出绝对路径")
        if name == "build-candidate":
            item.add_argument("--node", default="node")
    args = parser.parse_args(argv)
    try:
        if args.command == "migrate-authors":
            result = migrate_authors(args.database, args.out)
        elif args.command == "build-candidate":
            result = build_candidate(args.database, args.out, node=args.node)
        else:
            target = dest_path(args.out)
            snapshot = read_snapshot(args.database)
            with target.open("xb") as stream:
                stream.write(encode(snapshot))
            result = {"posts": len(snapshot["posts"]), "format": 1}
        print(json.dumps(result, ensure_ascii=False, sort_keys=True))
        return 0
    except (PublishError, sqlite3.Error, OSError) as exc:
        print(str(exc) if isinstance(exc, PublishError) else f"隔离输入或输出失败：{type(exc).__name__}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
