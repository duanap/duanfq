"""把既有作品及独立日志迁入隔离 SQLite，并构建只读公开快照。"""
from __future__ import annotations
import argparse
from contextlib import closing
from datetime import date
import hashlib
import json
import os
from pathlib import Path
import re
import sqlite3
import subprocess
import sys
from tempfile import TemporaryDirectory
from urllib.parse import urlsplit

from blog_publish import (
    ROOT, PRIVATE_PARTS, PublishError, assert_schema, db_input, dest_path, encode,
    read_db, slug_ok, text, unique_object, valid_cover,
)

SOURCE = ROOT / "src/content/projects.json"
KINDS = ("project", "project-changelog")
CATEGORIES = {"游戏开发", "工具", "前端"}
GROUPS = {"game", "windows", "other"}
LOG_TYPES = {"更新", "发布", "修复", "改进"}
SAFE_ASSET = re.compile(r"[a-z0-9][a-z0-9-]{0,95}\Z")
RAW_LIMIT = 65_536
MAX_PROJECTS = 180
MAX_LOGS = 600
MAX_DATA_BYTES = 2 * 1024 * 1024
FIXTURE_INSTANT = 1_767_225_600_000  # 技术写入时间；不是作者的发布日期，页面不显示。


def obj(raw, name, keys):
    if not isinstance(raw, dict) or set(raw) != set(keys):
        raise PublishError(f"{name}字段不完整或包含未知字段")
    return raw


def string(raw, name, size, *, optional=False):
    if optional and raw in (None, ""):
        return raw
    return text(raw, size, name)


def ident(raw, name):
    if not slug_ok(raw):
        raise PublishError(f"{name}不是稳定链接标识")
    return raw


def date_or_none(raw, name):
    if raw is None:
        return None
    try:
        value = date.fromisoformat(raw)
    except (TypeError, ValueError, OverflowError) as exc:
        raise PublishError(f"{name}日期不合法") from exc
    if raw != value.isoformat() or not 2000 <= value.year <= 2100:
        raise PublishError(f"{name}日期超出约定范围")
    return raw


def https_url(raw, name):
    if raw is None:
        return raw
    raw = text(raw, 600, name)
    try:
        parts = urlsplit(raw)
        if (parts.scheme != "https" or not parts.hostname or not "." in parts.hostname or
            parts.username is not None or parts.password is not None or
            parts.port not in (None, 443) or any(ord(c) <= 32 for c in raw) or "\\" in raw or
            not re.fullmatch(r"[A-Za-z0-9.-]+", parts.hostname)):
            raise ValueError
    except ValueError as exc:
        raise PublishError(f"{name}必须是明确的 HTTPS 公共链接") from exc
    return raw


def number(raw, name, *, optional=False):
    if optional and raw is None:
        return raw
    if type(raw) is not int or not 1 <= raw <= 50_000:
        raise PublishError(f"{name}排序值应为正整数")
    return raw


def boolean(raw, name):
    if type(raw) is not bool:
        raise PublishError(f"{name}必须为布尔值")
    return raw


def asset(raw, name):
    if (not isinstance(raw, str) or not SAFE_ASSET.fullmatch(raw) or
        not valid_cover(raw)):
        raise PublishError(f"{name}不存在对应的现有公共素材")
    return raw


def paragraphs(raw, name):
    if not isinstance(raw, str) or len(raw) > 20_000 or "\x00" in raw:
        raise PublishError(f"{name}过长或不合法")
    if any(ord(c) < 32 and c not in "\n\t\r" for c in raw):
        raise PublishError(f"{name}含控制字符")
    return raw.replace("\r\n", "\n").replace("\r", "\n").strip()


WORK_FIELDS = (
    "name", "translatedName", "summary", "description", "category", "group", "catalog",
    "featuredOrder", "listLabel", "sort", "visible", "gallery", "specs", "techStack",
    "status", "version", "github", "online", "download", "publishedAt", "updatedAt", "parameters",
    "seoTitle", "seoDescription", "icon", "homepageArt",
)
LOG_FIELDS = (
    "project", "version", "date", "description", "markdown", "type", "homeOrder",
    "formal", "releaseUrl", "sort", "legacyNumber",
)


def parse_fields(value, key):
    if not isinstance(value, str) or len(value) > RAW_LIMIT or "\x00" in value:
        raise PublishError(f"{key}内容类型不正确或过长")
    try:
        return json.loads(value, object_pairs_hook=unique_object)
    except (ValueError, TypeError, RecursionError) as exc:
        raise PublishError(f"{key}需要不含重复字段的 JSON 对象") from exc


def decode_work(slug, title, raw, revision):
    ident(slug, "作品")
    f = obj(parse_fields(raw, slug), slug, WORK_FIELDS)
    if not isinstance(f["category"], str) or f["category"] not in CATEGORIES:
        raise PublishError(f"{slug}作品分类不受支持")
    if not isinstance(f["group"], str) or f["group"] not in GROUPS:
        raise PublishError(f"{slug}作品列表类别不受支持")
    gallery, specs, tech = f["gallery"], f["specs"], f["techStack"]
    if not isinstance(gallery, list) or not 1 <= len(gallery) <= 12:
        raise PublishError(f"{slug}需要 1–12 张画廊图片")
    if not isinstance(specs, list) or not 1 <= len(specs) <= 30:
        raise PublishError(f"{slug}作品参数应为有序文本")
    if not isinstance(tech, list) or len(tech) > 20:
        raise PublishError(f"{slug}技术栈应为有序文本")
    parameters = f["parameters"]
    if not isinstance(parameters, list) or len(parameters) > 20:
        raise PublishError(f"{slug}自定义参数应为少量键值组")
    clean_parameters = []
    for entry in parameters:
        pair = obj(entry, "参数", ("label", "values"))
        if not isinstance(pair["values"], list) or not 1 <= len(pair["values"]) <= 12:
            raise PublishError("自定义参数必须有至少一个值")
        clean_parameters.append({"label": string(pair["label"], "参数名称", 60),
                                 "values": [string(v, "参数值", 200) for v in pair["values"]]})
    return {
        "parameters": clean_parameters, "slug": slug, "revision": revision, "name": string(f["name"], "名称", 80),
        "translatedName": string(title, "中文名", 160), "summary": string(f["summary"], "简介", 220),
        "description": paragraphs(f["description"], "详细介绍"), "category": f["category"], "group": f["group"],
        "catalog": boolean(f["catalog"], "在列表展示"), "featuredOrder": number(f["featuredOrder"], "精选", optional=True),
        "listLabel": string(f["listLabel"], "列表文案", 160), "sort": number(f["sort"], "作品"),
        "visible": boolean(f["visible"], "公开可见"), "gallery": [asset(v, "画廊") for v in gallery],
        "specs": [string(v, "作品参数", 320) for v in specs], "techStack": [string(v, "技术栈", 70) for v in tech],
        "status": string(f["status"], "状态", 60, optional=True), "version": string(f["version"], "版本", 80, optional=True),
        "github": https_url(f["github"], "GitHub"), "online": https_url(f["online"], "在线体验"),
        "download": https_url(f["download"], "下载"), "publishedAt": date_or_none(f["publishedAt"], "作品发布"),
        "updatedAt": date_or_none(f["updatedAt"], "作品更新"), "seoTitle": string(f["seoTitle"], "SEO 标题", 120, optional=True),
        "seoDescription": string(f["seoDescription"], "SEO 描述", 240, optional=True),
        "icon": asset(f["icon"], "作品图标"), "homepageArt": asset(f["homepageArt"], "首页素材"),
    }


def decode_log(slug, title, raw, revision):
    ident(slug, "更新日志")
    f = obj(parse_fields(raw, slug), slug, LOG_FIELDS)
    if not isinstance(f["type"], str) or f["type"] not in LOG_TYPES:
        raise PublishError(f"{slug}更新类型不受支持")
    return {
        "id": slug, "revision": revision, "title": string(title, "日志标题", 160),
        "project": ident(f["project"], "关联作品"), "version": string(f["version"], "发布版本", 80, optional=True),
        "date": date_or_none(f["date"], "日志"),
        "description": string(f["description"], "更新摘要", 520),
        "markdown": paragraphs(f["markdown"], "更新详情"),
        "type": f["type"], "homeOrder": number(f["homeOrder"], "首页日志", optional=True),
        "formal": boolean(f["formal"], "正式发布"),
        "releaseUrl": https_url(f["releaseUrl"], "关联 Release"),
        "sort": number(f["sort"], "更新日志"),
        "legacyNumber": number(f["legacyNumber"], "旧日志", optional=True),
    }


def source_rows():
    original = json.loads(SOURCE.read_text(encoding="utf-8"), object_pairs_hook=unique_object)
    labels = {"polytour": "多人在线地产桌游", "hearts": "经典 2.5D 牌桌", "autohidecn": "桌面整理", "mouseside": "快捷操作"}
    home_order = {"polytour": 1, "hearts": 2, "portal": 3}
    keys = []
    for k, p in enumerate(original, 1):
        slug = ident(p["slug"], "作品")
        if slug in keys:
            raise PublishError("作者作品重复")
        keys.append(slug)
        data = {
            "name": p["name"], "translatedName": p["translatedName"], "summary": p["summary"],
            "description": "", "category": p["category"], "catalog": slug in labels,
            "group": "game" if p["category"] == "游戏开发" else "windows" if p["category"] == "工具" else "other",
            "featuredOrder": home_order.get(slug) if slug in {"polytour", "hearts"} else None,
            "listLabel": labels.get(slug, p["summary"]), "sort": k, "visible": True,
            "gallery": p["gallery"], "specs": p["specs"], "techStack": [], "status": None, "version": None,
            "github": f"https://github.com/duanap/{p['name']}" if slug != "portal" else None,
            "online": "https://play.duanap.cn" if slug == "polytour" else None,
            "download": None, "publishedAt": None, "updatedAt": None, "seoTitle": None, "seoDescription": None, "parameters": [],
            "icon": p["gallery"][0], "homepageArt": {"polytour":"board", "hearts":"cards","portal":"pet-wide"}.get(slug, p["gallery"][0]),
        }
        raw = encode(data).decode().strip()
        decode_work(slug, p["translatedName"], raw, 1)
        yield "project", slug, p["translatedName"], raw
        for n, update in enumerate(p["changelog"], 1):
            uid = f"{slug}-update-{n}"
            f = {
                "project": slug, "version": None, "date": None, "description": update["description"],
                "markdown": "", "type": "更新", "homeOrder": home_order.get(slug) if n == 1 else None,
                "formal": False, "releaseUrl": None, "sort": n, "legacyNumber": n,
            }
            item = encode(f).decode().strip()
            decode_log(uid, update["title"], item, 1)
            yield "project-changelog", uid, update["title"], item


def read_snapshot(database):
    with closing(read_db(database)) as c:
        assert_schema(c)
        c.execute("BEGIN")
        rows = c.execute(
            "SELECT document_id,kind,slug,title,markdown,revision FROM published WHERE kind IN (?,?) "
            "ORDER BY document_id LIMIT ?", (*KINDS, MAX_PROJECTS + MAX_LOGS + 1),
        ).fetchall()
        history = c.execute(
            "SELECT DISTINCT d.id,d.kind,r.slug FROM publication_events e JOIN documents d ON d.id=e.document_id "
            "JOIN revisions r ON r.document_id=e.document_id AND r.revision=e.revision "
            "WHERE d.kind IN (?,?) AND e.action='publish' ORDER BY d.id LIMIT ?", (*KINDS, MAX_PROJECTS + MAX_LOGS + 1),
        ).fetchall()
    if max(len(rows), len(history)) > MAX_PROJECTS + MAX_LOGS:
        raise PublishError("作品公开记录超出隔离快照限制")
    stable, managed, used = {}, {kind: set() for kind in KINDS}, set()
    for doc, kind, slug in [*history, *(r[:3] for r in rows)]:
        ident(slug, "公开历史标识")
        key = (kind, doc)
        if key in stable and stable[key] != slug:
            raise PublishError(f"{slug} 修改了已公开标识；请恢复公开 slug 再生成快照")
        stable[key] = slug
        managed[kind].add(slug)
    projects, logs = [], []
    seeds = list(source_rows())
    legacy_authors = {key: parse_fields(raw, key) for kind, key, _, raw in seeds if kind == "project-changelog"}
    legacy_slots = set()
    authors = {key for kind, key, _, _ in seeds if kind == "project"}
    for _, kind, slug, title, raw, revision in rows:
        if type(revision) is not int or not 1 <= revision <= 2**53-1 or (kind, slug) in used:
            raise PublishError("作品快照含无效或重复的修订")
        used.add((kind, slug))
        if kind == "project":
            projects.append(decode_work(slug, title, raw, revision))
        else:
            entry = decode_log(slug, title, raw, revision)
            legacy = legacy_authors.get(slug)
            if legacy and (entry["project"], entry["legacyNumber"]) != (legacy["project"], legacy["legacyNumber"]):
                raise PublishError(f"{slug}不能修改旧日志的关联作品或数字锚点")
            if not legacy and entry["legacyNumber"] is not None:
                raise PublishError(f"{slug}为新增日志，不能占用旧数字锚点")
            if legacy:
                slot = (entry["project"], entry["legacyNumber"])
                if slot in legacy_slots:
                    raise PublishError("同一作品的旧日志锚点重复")
                legacy_slots.add(slot)
            logs.append(entry)
    ids, visible_ids = {w["slug"] for w in projects}, {w["slug"] for w in projects if w["visible"]}
    if len(projects) > MAX_PROJECTS or len(logs) > MAX_LOGS:
        raise PublishError("作品数量超出静态候选限制")
    # 已撤回/隐藏作品的日志不能泄露进公开构建；写错归属则拒绝构建。
    if any(r["project"] not in ids | managed["project"] | authors for r in logs):
        raise PublishError("找不到更新日志关联的作品")
    logs = [r for r in logs if r["project"] in visible_ids or
            r["project"] in authors - managed["project"]]
    snapshot = {
        "format": 1, "projects": sorted((p for p in projects if p["visible"]), key=lambda x: (x["sort"], x["slug"])),
        "changelogs": sorted(logs, key=lambda x: (x["project"], x["sort"], x["id"])),
        "managedProjects": sorted(managed["project"]), "managedChangelogs": sorted(managed["project-changelog"]),
    }
    if len(encode(snapshot)) > MAX_DATA_BYTES:
        raise PublishError("作品快照超过 2 MiB")
    return snapshot


def migrate(database, target):
    out = dest_path(target)
    existing = db_input(database)
    if out == existing:
        raise PublishError("不能覆盖数据库源")
    counts = {}
    with TemporaryDirectory(prefix=".works-migration-", dir=out.parent) as scratch:
        temporary = Path(scratch) / "candidate.sqlite"
        with closing(read_db(existing)) as origin, closing(sqlite3.connect(temporary, timeout=3)) as c:
            assert_schema(origin)
            origin.backup(c)
            if c.execute("PRAGMA journal_mode=DELETE").fetchone() != ("delete",):
                raise PublishError("无法生成独立工作库")
            c.execute("PRAGMA foreign_keys=ON")
            with c:
                for kind, slug, title, raw in source_rows():
                    old = c.execute(
                        "SELECT id,title,markdown,revision,deleted_at FROM documents WHERE kind=? AND slug=?", (kind, slug)
                    ).fetchone()
                    pub = c.execute(
                        "SELECT document_id,title,markdown,revision,published_at FROM published WHERE kind=? AND slug=?", (kind, slug)
                    ).fetchone()
                    if old or pub:
                        if old and pub and old[1:] == (title, raw, 1, None) and pub == (old[0], title, raw, 1, FIXTURE_INSTANT):
                            counts["unchanged"] = counts.get("unchanged", 0) + 1
                            continue
                        raise PublishError(f"{slug} 有独立后台记录，不覆盖，也不复活已撤下内容")
                    doc = c.execute(
                        "INSERT INTO documents(kind,slug,title,markdown,revision,updated_at) VALUES(?,?,?,?,1,?)",
                        (kind, slug, title, raw, FIXTURE_INSTANT)
                    ).lastrowid
                    c.execute("INSERT INTO revisions(document_id,revision,slug,title,markdown,created_at) VALUES(?,1,?,?,?,?)",
                              (doc, slug, title, raw, FIXTURE_INSTANT))
                    c.execute("INSERT INTO published(document_id,kind,slug,title,markdown,revision,published_at) VALUES(?,?,?,?,?,1,?)",
                              (doc, kind, slug, title, raw, FIXTURE_INSTANT))
                    c.execute("INSERT INTO publication_events(document_id,revision,action,occurred_at) VALUES(?,1,'publish',?)",
                              (doc, FIXTURE_INSTANT))
                    counts[kind] = counts.get(kind, 0) + 1
                if c.execute("PRAGMA integrity_check").fetchall() != [("ok",)] or c.execute("PRAGMA foreign_key_check").fetchone():
                    raise PublishError("迁移候选库完整性检查失败")
        read_snapshot(temporary)
        with temporary.open("r+b") as stream:
            os.fsync(stream.fileno())
        os.link(temporary, out)
    return counts


def build_candidate(database, target, *, node="node"):
    out = dest_path(target)
    snapshot = read_snapshot(database)
    package = ROOT / "node_modules" / "astro"
    installed = package / "package.json"
    relative = json.loads(installed.read_text(encoding="utf-8"))["bin"]["astro"] if installed.is_file() else ""
    astro = package / relative
    if not astro.is_file():
        raise PublishError("请先使用锁文件安装现有依赖")
    lock = out.parent / ("." + out.name + ".works-candidate-lock")
    lock.mkdir()
    try:
        with TemporaryDirectory(prefix=".works-candidate-", dir=out.parent) as work:
            tmp = Path(work)
            snapshot_path = tmp / "works.json"
            blob = encode(snapshot)
            snapshot_path.write_bytes(blob)
            rendered = tmp / "rendered"
            env = {**os.environ, "PORTAL_WORKS_SNAPSHOT": str(snapshot_path), "ASTRO_TELEMETRY_DISABLED": "1"}
            result = subprocess.run([node, str(astro), "build", "--outDir", str(rendered)], env=env, cwd=ROOT, check=False)
            if result.returncode:
                raise PublishError("Astro 作品构建失败，旧候选不受影响")
            paths = ["index.html", "works/index.html", "sitemap.xml"] + [
                f"works/{p['slug']}/index.html" for p in snapshot["projects"]
            ]
            if any(not (rendered / r).is_file() for r in paths):
                raise PublishError("作品候选缺少已公开路由")
            if any((part in PRIVATE_PARTS or part.startswith(".") or part.endswith((".sqlite", ".sqlite-wal", ".db", ".env", ".log")))
                   for file in rendered.rglob("*") for part in file.relative_to(rendered).parts):
                raise PublishError("作品候选包含内部文件")
            if os.path.lexists(out):
                raise PublishError("目标候选已出现，不覆盖")
            os.rename(rendered, out)
            return {"works": len(snapshot["projects"]), "changelogs": len(snapshot["changelogs"]), "snapshotSha256": hashlib.sha256(blob).hexdigest()}
    finally:
        lock.rmdir()


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    subs = parser.add_subparsers(dest="mode", required=True)
    for name in ("migrate-authors", "export", "build-candidate"):
        p = subs.add_parser(name)
        p.add_argument("--database", required=True)
        p.add_argument("--out", required=True)
        if name == "build-candidate":
            p.add_argument("--node", default="node")
    args = parser.parse_args(argv)
    try:
        if args.mode == "migrate-authors":
            result = migrate(args.database, args.out)
        elif args.mode == "build-candidate":
            result = build_candidate(args.database, args.out, node=args.node)
        else:
            target = dest_path(args.out)
            content = read_snapshot(args.database)
            with target.open("xb") as file:
                file.write(encode(content))
            result = {"works": len(content["projects"]), "changelogs": len(content["changelogs"])}
        print(json.dumps(result, ensure_ascii=False, sort_keys=True))
        return 0
    except (PublishError, sqlite3.Error, OSError, TypeError, ValueError) as exc:
        print(f"作品候选未生成：{exc}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
