"""对四份已公开规范快照编制独立的媒体引用清单，不扫描正文或网络。"""
from contextlib import closing
from hashlib import file_digest
import json
from pathlib import Path
import re

from blog_publish import PublishError, ROOT, SERVER_IMAGE, path as absolute_path, read_db, unique_object


ART = re.compile(r"[a-z][a-z0-9-]{0,62}")
ID = re.compile(r"[a-z0-9]+(?:-[a-z0-9]+)*")
ORIGIN = re.compile(r"https://(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]*[a-z0-9])?")
IMAGE_PATH = re.compile(r"/i/20[0-9]{2}/(?:0[1-9]|1[0-2])/p_[a-f0-9]{32}\.(?:jpg|png|gif|webp)")
FAVICONS = {"leaf": "leaf.svg", **{f"favicon-{size}": f"favicon-{size}.png" for size in (32, 180, 512)}}
MUSIC = {f"/assets/audio/song{i}.mp3" for i in range(3)}
INPUTS = {
    "site": ("format revision settings", 64 * 1024),
    "blog": ("format posts managed", 2 * 1024 * 1024),
    "moments": ("format moments managed", 2 * 1024 * 1024),
    "works": ("format projects changelogs managedProjects managedChangelogs", 2 * 1024 * 1024),
}


def fail(label):
    # Never include raw URLs or content in an error.
    raise PublishError(f"媒体引用清单：{label}无效、非公开或无法读取")


def read_public_inputs(directory):
    data = {}
    for name, (keys, limit) in INPUTS.items():
        path = directory / (name + ".json")
        try:
            if path.is_symlink() or not path.is_file() or not 0 < path.stat().st_size <= limit:
                fail(name + "快照")
            with path.open("rb") as source:
                raw = source.read(limit + 1)
            if not 0 < len(raw) <= limit:
                fail(name + "快照")
            item = json.loads(raw.decode("utf-8"), object_pairs_hook=unique_object)
        except (OSError, ValueError, RecursionError):
            fail(name + "快照")
        if not isinstance(item, dict) or set(item) != set(keys.split()) or type(item["format"]) is not int or item["format"] != 1:
            fail(name + "快照结构")
        data[name] = item
    return data


def visible_rows(entries, managed, id_field, label):
    def valid_id(value):
        return isinstance(value, str) and len(value) <= 96 and ID.fullmatch(value)

    if (not isinstance(entries, list) or not isinstance(managed, list)
            or not all(valid_id(key) for key in managed) or len(managed) != len(set(managed))):
        fail(label + "公开条目")
    known, seen = set(managed), set()
    for row in entries:
        key = row.get(id_field) if isinstance(row, dict) else None
        if (not valid_id(key) or key not in known or key in seen
                or row.get("draft", False) is not False or row.get("visible", True) is not True):
            fail(label + "公开条目")
        seen.add(key)
        yield row


def collect_media_references(inputs_dir, *, public_root=ROOT / "public", imgbed_origin=None, server_db=None, media_dir=None):
    """Only call after snapshot digest validation, then attach the result to a private receipt."""
    if imgbed_origin is not None and (not isinstance(imgbed_origin, str) or not ORIGIN.fullmatch(imgbed_origin)):
        fail("已授权图床来源")
    content = read_public_inputs(Path(inputs_dir))
    root = Path(public_root).resolve()
    local, permanent, server_ids = set(), set(), set()

    def file_ref(value, label):
        path = root / value[1:]
        if not path.is_file() or path.is_symlink() or path.resolve() != path:
            fail(label + "本地文件")
        local.add(value)

    def image(value, label, *, empty=False, server=False):
        if value == "" and empty:
            return
        if isinstance(value, dict):
            url = value.get("url")
            if (set(value) != {"kind", "url"} or value["kind"] != "imgbed_main"
                    or imgbed_origin is None or not isinstance(url, str)
                    or not url.startswith(imgbed_origin + "/")
                    or not IMAGE_PATH.fullmatch(url[len(imgbed_origin):])):
                fail(label + "永久主图")
            permanent.add(url)
            return
        if server and isinstance(value, str) and (match := SERVER_IMAGE.fullmatch(value)):
            server_ids.add(match[1])
            return
        if not isinstance(value, str) or not ART.fullmatch(value):
            fail(label + "素材标识")
        if value.startswith("scene") or value in {"board", "cards", "ocean"}:
            file_ref(f"/assets/art/{value}.webp", label)
        else:
            suffix = "svg" if value == "leaf" else "webp"
            for theme in ("light", "dark"):
                file_ref(f"/assets/art/{theme}/{value}.{suffix}", label)

    def gallery(values, label, *, server=False):
        if not isinstance(values, list):
            fail(label)
        for value in values:
            image(value, label, server=server)

    site = content["site"]
    try:
        if type(site["revision"]) is not int or site["revision"] < 1:
            fail("站点修订")
        settings = site["settings"]
        if settings["logo"] != "leaf" or settings["favicon"] not in FAVICONS:
            fail("站点图标")
        image(settings["logo"], "站点标识")
        file_ref("/assets/art/light/" + FAVICONS[settings["favicon"]], "站点浏览器图标")
        image(settings["shareImage"], "分享图")
        if settings["profile"]["showContact"] is False and settings["profile"]["contactUrl"]:
            fail("公开资料中的私密联系字段")
        image(settings["profile"]["illustration"], "个人简介插图")
        for field in ("desktop", "mobile", "alternate"):
            image(settings["home"][field], "首页插图")
        anniversary = settings["anniversary"]
        if anniversary["showOnHome"] is True:
            if anniversary["public"] is not True or anniversary["demonstration"] is not False:
                fail("纪念日公开投影")
            image(anniversary["figure"], "公开纪念日图")
        tracks = settings["music"]["tracks"]
        if not isinstance(tracks, list):
            fail("公开音乐列表")
        for track in tracks:
            if track["enabled"] is not True or track["src"] not in MUSIC:
                fail("公开音轨")
            file_ref(track["src"], "公开音轨")
            image(track["cover"], "公开音乐封面")

        blog, moments, works = content["blog"], content["moments"], content["works"]
        for post in visible_rows(blog["posts"], blog["managed"], "id", "博客"):
            image(post["cover"], "博客封面", empty=True, server=True)
        for moment in visible_rows(moments["moments"], moments["managed"], "id", "朋友圈"):
            image(moment["cover"], "朋友圈封面", empty=True, server=True)
            gallery(moment["photos"], "朋友圈照片", server=True)
        for project in visible_rows(works["projects"], works["managedProjects"], "slug", "作品"):
            if project["visible"] is not True:
                fail("作品公开状态")
            image(project["icon"], "作品图标")
            image(project["homepageArt"], "作品首页图")
            gallery(project["gallery"], "作品画廊")
    except (KeyError, TypeError):
        fail("结构化媒体字段")
    result = {"format": 1, "local": sorted(local), "permanent": sorted(permanent)}
    if server_ids:
        if server_db is None or media_dir is None or len(server_ids) > 3000:
            fail("服务器媒体目录")
        media = absolute_path(media_dir)
        if not media.is_dir():
            fail("服务器媒体目录")
        verified = {}
        with closing(read_db(server_db)) as conn:
            for asset in sorted(server_ids):
                row = conn.execute("SELECT served_bytes FROM image_media WHERE id=?", (asset,)).fetchone()
                safe = absolute_path(media / (asset + ".safe"))
                if not row or not safe.is_file() or safe.stat().st_size != row[0] or not 0 < row[0] <= 8 * 1024 * 1024:
                    fail("服务器公开图片")
                with safe.open("rb") as stream:
                    verified[asset] = file_digest(stream, "sha256").hexdigest()
        result["server"] = verified
    return result
