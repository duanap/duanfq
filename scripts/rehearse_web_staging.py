"""Build an isolated synthetic-only Astro Preview; never deploy."""
from argparse import ArgumentParser
from copy import deepcopy
from datetime import datetime, timezone
from functools import partial
from hashlib import sha256
from io import BytesIO
import json
import os
from pathlib import Path
import re
import subprocess
from tempfile import TemporaryDirectory
from zipfile import ZipFile

from blog_publish import unique_object
from lifecycle_publish import ROOT, SNAPSHOTS, PublishError, encode
from receipt_media import IMAGE_PATH, collect_media_references
from record_local_release import ops, record

PREVIEW_ORIGIN = "https://duanfq-web-staging.example.test"
IMGBED_FIXTURE_ORIGIN = "https://imgbed-fixture.example.invalid"
IMAGE_MOMENT_ID = 7600012
IMAGE_DRAFT_PREFIX = "Synthetic moment preview PNG "
IMAGE_CAPTION = "Synthetic moment with verified original."
POST = "staging-synthetic-post"
MOMENT = "staging-synthetic-moment"
CLEAN_ENV = {"SYSTEMROOT", "WINDIR", "COMSPEC", "TMP", "TEMP", "PATH", "PATHEXT",
             "HOME", "USERPROFILE", "LOCALAPPDATA", "APPDATA", "LANG"}
REPLACE_CONTENT = {
    "blogOrder.json": [],
    "moments.json": [],
    "projects.json": [],
    "linkGroups.json": [],
}
ART = ("article", "desk", "pet-wide", "pet-narrow", "pair", "flowers", "leaves")

STAGE_FIXTURE = {
    7600011: ("post", "portal-stage-blog-first", "Synthetic staging blog", "Synthetic blog body v1."),
    7600012: ("moment", "portal-stage-moment-first", "Synthetic staging moment", "Synthetic moment body v1."),
}
BROWSER_POST_ID = 7600110
BROWSER_FIXTURE = {
    BROWSER_POST_ID: ("post", "portal-stage-post-browser-go", "Synthetic React browser draft",
                      "Synthetic edited from React."),
}
ALL_FIXTURES = STAGE_FIXTURE | BROWSER_FIXTURE
PUBLISH_WINDOW = (
    int(datetime(2026, 12, 21, tzinfo=timezone.utc).timestamp()) * 1000,
    int(datetime(2028, 1, 1, tzinfo=timezone.utc).timestamp()) * 1000,
)
PROJECTION_KEYS = {"id", "kind", "slug", "title", "markdown", "revision", "published_at"}
PROJECTION_STATES = {
    "both": frozenset(STAGE_FIXTURE),
    "blog-withdrawn": frozenset({7600012}),
    "moment-withdrawn": frozenset({7600011}),
    "all-withdrawn": frozenset(),
    "browser-published": frozenset(ALL_FIXTURES),
    "moment-imgbed-published": frozenset(STAGE_FIXTURE),
    "moment-imgbed-withdrawn": frozenset({7600011}),
}


def imgbed_evidence(receipt, image):
    def reject():
        raise PublishError("合成图床原图验收凭证不匹配")

    with ops.existing(receipt, directory=False).open("rb") as handle:
        value = handle.read(1501)
    with ops.existing(image, directory=False).open("rb") as handle:
        pixels = handle.read(1025)
    try:
        if not 0 < len(value) <= 1500:
            reject()
        data = json.loads(value.decode("utf-8"), object_pairs_hook=unique_object)
        url = data["url"]
        if (set(data) != {"format", "kind", "url", "mime", "bytes", "sha256"}
            or type(data["format"]) is not int or data["format"] != 1
            or data["kind"] != "imgbed_main" or data["mime"] != "image/png"
            or not isinstance(url, str) or not url.startswith(IMGBED_FIXTURE_ORIGIN + "/")
            or not IMAGE_PATH.fullmatch(url[len(IMGBED_FIXTURE_ORIGIN):]) or not url.endswith(".png")
            or type(data["bytes"]) is not int or data["bytes"] != len(pixels)
            or not 8 < len(pixels) <= 1024 or not pixels.startswith(b"\x89PNG\r\n\x1a\n")
            or data["sha256"] != sha256(pixels).hexdigest()):
            reject()
        return url
    except (KeyError, TypeError, ValueError):
        reject()


def validated_projection(raw, *, state="both", verified_moment_url=None):
    expected = PROJECTION_STATES.get(state)
    if expected is None or state.startswith("moment-imgbed-") != bool(verified_moment_url):
        raise PublishError("未知的合成发布投影状态或缺少原图凭证")

    def refuse():
        raise PublishError("隔离投影和指定的合成公开状态不一致")

    def unique(pairs):
        result = dict(pairs)
        if len(result) != len(pairs):
            refuse()
        return result

    def decimal(value):
        if type(value) is int and 0 <= value <= 9_007_199_254_740_991:
            return value
        if isinstance(value, str) and re.fullmatch(r"(?:0|[1-9][0-9]{0,15})", value):
            number = int(value)
            if number <= 9_007_199_254_740_991:
                return number
        refuse()

    path = ops.existing(raw, directory=False)
    with path.open("rb") as source:
        data = source.read(8193)
    if len(data) > 8192:
        refuse()
    try:
        rows = json.loads(data.decode("utf-8"), object_pairs_hook=unique)
    except (ValueError, RecursionError):
        refuse()
    if not isinstance(rows, list) or len(rows) != len(expected):
        refuse()
    dates = {}
    for row in rows:
        if not isinstance(row, dict) or set(row) != PROJECTION_KEYS:
            refuse()
        key = decimal(row["id"])
        stamp = decimal(row["published_at"])
        media_moment = state == "moment-imgbed-published" and key == IMAGE_MOMENT_ID
        expected_entry = ALL_FIXTURES.get(key)
        if media_moment:
            expected_entry = (*expected_entry[:3], IMAGE_DRAFT_PREFIX + verified_moment_url)
        if (
            key in dates or key not in expected
            or decimal(row["revision"]) != (2 if key == BROWSER_POST_ID or media_moment else 1)
            or tuple(row[name] for name in ("kind", "slug", "title", "markdown")) != expected_entry
            or not PUBLISH_WINDOW[0] <= stamp < PUBLISH_WINDOW[1]
        ):
            refuse()
        dates[key] = datetime.fromtimestamp(stamp // 1000, tz=timezone.utc).date().isoformat()
    if dates.keys() != expected:
        refuse()
    return dates


def staging_inputs(released, verified_moment_url=None):
    baseline = snapshots()
    if released is None:
        return baseline
    baseline["site"]["settings"]["maintenanceNotice"] = "隔离 PostgreSQL 已发布合成投影，非正式站"
    for kind, section, collection in (("post", "blog", "posts"), ("moment", "moments", "moments")):
        view = baseline[section]
        template = view[collection][0]
        view[collection] = []
        view["managed"] = []
        for key in sorted(released):
            entry_kind, slug, title, body = ALL_FIXTURES[key]
            if entry_kind != kind:
                continue
            sample = deepcopy(template)
            media_moment = key == IMAGE_MOMENT_ID and verified_moment_url
            sample.update(id=slug, title=title, date=released[key],
                          revision=2 if key == BROWSER_POST_ID or media_moment else 1)
            if section == "blog":
                sample.update(description="隔离 PostgreSQL 已发布合成博客",
                              markdown="## 合成发布验证\n\n" + body)
            elif media_moment:
                reference = {"kind": "imgbed_main", "url": verified_moment_url}
                sample.update(text=IMAGE_CAPTION, photos=[reference], cover=reference)
            else:
                sample.update(text=body)
            view[collection].append(sample)
            view["managed"].append(slug)
    return baseline



def snapshots():
    return {
        "site": {"format": 1, "revision": 1, "settings": {
            "siteName": "合成前台预览", "shortName": "隔离测试",
            "origin": PREVIEW_ORIGIN, "description": "Synthetic staging fixture only",
            "theme": "system", "logo": "leaf", "favicon": "leaf", "shareImage": "article",
            "icp": "", "police": "", "copyrightYear": 2026, "search": True, "sitemap": True,
            "rss": False, "maintenanceNotice": "合成内容，非正式站",
            "profile": {"name": "合成访客", "intro": "合成样例", "about": "Synthetic profile",
                        "illustration": "article", "github": "https://example.test/",
                        "contactUrl": "", "showContact": False},
            "home": {"greetings": ["预览", "预览", "预览", "预览"], "desktop": "article",
                     "mobile": "article", "alternate": "article", "alternateFirst": False,
                     "featuredWorks": [], "recentBlogs": 1, "recentMoments": True,
                     "updates": 0, "tags": ["隔离验收"]},
            "anniversary": {"name": "合成纪念", "since": "2026-12-21", "target": "", "mode": "elapsed",
                            "public": True, "showOnHome": False, "demonstration": False,
                            "inclusive": False, "figure": "article", "zone": "Asia/Shanghai"},
            "music": {"mode": "sequential", "tracks": []},
        }},
        "blog": {"format": 1, "managed": [POST], "posts": [{
            "id": POST, "title": "Synthetic Staging Blog", "date": "2026-12-21", "revision": 1,
            "description": "Synthetic blog description", "category": "随笔", "tags": ["隔离验收"],
            "cover": "article", "featured": True,
            "markdown": "## Staging fixture\n\nSTAGING-SYNTHETIC-BLOG-BODY-92",
        }]},
        "moments": {"format": 1, "managed": [MOMENT], "moments": [{
            "id": MOMENT, "title": "Synthetic Staging Moment", "date": "2026-12-21",
            "revision": 1, "tags": ["隔离验收"], "photos": ["scene0"], "cover": "scene0",
            "text": "STAGING-SYNTHETIC-MOMENT-BODY-47",
        }]},
        "works": {"format": 1, "projects": [], "changelogs": [],
                  "managedProjects": [], "managedChangelogs": []},
    }


def shadow_source(path, commit):
    raw = subprocess.check_output(
        ["git", "archive", "--format=zip", commit, "src", "astro.config.mjs",
         "tsconfig.json", "package.json", "VERSION", "scripts/blog-author-projection.mjs",
         "scripts/works-author-projection.mjs", "scripts/release-snapshots.mjs"],
        cwd=ROOT,
    )
    with ZipFile(BytesIO(raw)) as archive:
        for entry in archive.infolist():
            if entry.is_dir() or entry.filename.startswith("src/content/"):
                continue
            target = path / entry.filename
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes(archive.read(entry))
    content = path / "src/content"
    (content / "blog").mkdir(parents=True)
    for name, value in REPLACE_CONTENT.items():
        (content / name).write_bytes(encode(value))
    contract = path / "src/lib/site-contract.ts"
    original = contract.read_text(encoding="utf-8")
    source, edits = re.subn(
        r"(export const portalDefaults: PortalSettings = )\{[\s\S]*?\n\};",
        lambda match: match[1] + json.dumps(snapshots()["site"]["settings"], ensure_ascii=False) + ";",
        original,
    )
    if edits != 1:
        raise PublishError("未能隔离内置正式资料")
    contract.write_text(source, encoding="utf-8")
    for relative, pairs in {
        "src/lib/published-works.ts": [("https://github.com/duanap/", "https://example.test/"),
                                       ("https://play.duanap.cn", PREVIEW_ORIGIN)],
        "src/lib/view.js": [("GitHub · duanap", "GitHub · Preview")],
    }.items():
        file = path / relative
        text = file.read_text(encoding="utf-8")
        for before, after in pairs:
            text = text.replace(before, after)
        file.write_text(text, encoding="utf-8")
    (path / "public").mkdir()
    (path / "public/robots.txt").write_text("User-agent: *\nDisallow: /\n", encoding="ascii")


def generated_media(path, node, env):
    code = """
const fs = require('node:fs/promises'), path = require('node:path');
const sharp = require('node:module').createRequire(process.argv[1])('sharp');
const root = process.argv[2], names = JSON.parse(process.argv[3]);
const image = () => sharp({create:{width:160,height:96,channels:3,background:'#64947e'}});
(async () => {
  for (const theme of ['light','dark']) {
    const dir = path.join(root, 'assets/art', theme);
    await fs.mkdir(dir, {recursive:true});
    for (const name of names) {
      await image().webp().toFile(path.join(dir, name+'.webp'));
      if (['desk','pet-wide','pet-narrow'].includes(name))
        await image().avif().toFile(path.join(dir, name+'.avif'));
    }
    await fs.writeFile(path.join(dir,'leaf.svg'),'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><circle cx="5" cy="5" r="4" fill="#64947e"/></svg>');
  }
  await image().webp().toFile(path.join(root,'assets/art/scene0.webp'));
})().catch(() => {process.exitCode=1;});
"""
    subprocess.run([node, "-e", code, str(ROOT / "apps/api/package.json"),
                    str(path), json.dumps(ART)], env=env, cwd=ROOT, check=True)


def validate_output(site, synthetic_public, content):
    posts = content["blog"]["posts"]
    moments = content["moments"]["moments"]
    # Exact rendered route allowlist: historic articles/works and admin must never ship.
    known = {
        "index.html", "404.html", "about/index.html", "works/index.html",
        "activity/blog/index.html", "activity/blog/archive/index.html", "activity/moments/index.html",
        "links/index.html",
    } | {f"blog/{post['id']}/index.html" for post in posts} | {
        f"activity/moments/{moment['id']}/index.html" for moment in moments
    }
    expected_ids = {row["id"] for row in posts + moments}
    missing = {POST, MOMENT, *(row[1] for row in ALL_FIXTURES.values())} - expected_ids
    static = {str(p.relative_to(synthetic_public).as_posix())
              for p in synthetic_public.rglob("*") if p.is_file()}
    found = set()
    for path in site.rglob("*"):
        if not path.is_file():
            continue
        rel = path.relative_to(site).as_posix()
        found.add(rel)
        if rel in static:
            if path.read_bytes() != (synthetic_public / rel).read_bytes():
                raise PublishError("合成公开素材不匹配")
        elif rel not in known and rel != "sitemap.xml" and not re.fullmatch(r"_astro/[A-Za-z0-9_.-]+\.(css|js)", rel):
            raise PublishError("出现未批准的预览输出路径：" + rel)

        if path.suffix in {".html", ".css", ".js", ".xml", ".txt"}:
            text = path.read_bytes()
            if re.search(rb"(?:duanap\.cn|github\.com/duanap|182827046|2023002747|53050202000823)", text, re.I):
                raise PublishError("预览输出含正式站标识：" + rel)
            if any(slug.encode("ascii") in text for slug in missing):
                raise PublishError("预览输出含未发布合成记录路径：" + rel)
    if not known.issubset(found):
        raise PublishError("预览缺少规定页面")
    markers = [(post["id"], post["markdown"].split("\n\n")[1]) for post in posts]
    markers.extend((moment["id"], moment["text"]) for moment in moments)
    for slug, value in markers:
        marker = value.encode("utf-8")
        paths = [site / rel for rel in found if rel.endswith(f"/{slug}/index.html")]
        if len(paths) != 1 or marker not in paths[0].read_bytes():
            raise PublishError("合成详情未实际生成")
    return len(found)


def build(_database, out, *, node, mode, release_id, source_commit, live,
          include_media, imgbed_origin, released=None, read_only_comments=False, read_only_friends=False,
          verified_moment_url=None):
    if (mode != "preview" or live or not include_media or
        imgbed_origin not in (None, IMGBED_FIXTURE_ORIGIN) or
        bool(imgbed_origin) != bool(verified_moment_url)):
        raise PublishError("本工具仅允许合成静态预览")
    env = {k: v for k, v in os.environ.items() if k.upper() in CLEAN_ENV}
    env["ASTRO_TELEMETRY_DISABLED"] = "1"
    parent = ROOT / "test-results"
    with TemporaryDirectory(prefix="synthetic-web-stage-", dir=parent) as temp:
        tree = Path(temp) / "source"
        inputs = Path(temp) / "inputs"
        inputs.mkdir()
        shadow_source(tree, source_commit)
        generated_media(tree / "public", node, env)
        hashes = {}
        content = staging_inputs(released, verified_moment_url)
        for name, data in content.items():
            raw = encode(data)
            (inputs / (name + ".json")).write_bytes(raw)
            hashes[name] = sha256(raw).hexdigest()
        manifest = {
            "format": 1, "mode": mode, "sourceCommit": source_commit, "schemaVersion": 5,
            "releaseId": release_id, "snapshots": hashes,
            "contentRevision": sha256("".join(f"{k}:{hashes[k]}\n" for k in SNAPSHOTS).encode("ascii")).hexdigest(),
            "builtAt": datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z"),
        }
        marker = inputs / "release-manifest.json"
        marker.write_bytes(encode(manifest))
        env.update(PORTAL_BUILD_MODE="preview", PORTAL_RELEASE_MANIFEST=str(marker))
        if read_only_comments:
            env["PUBLIC_PORTAL_READ_ONLY_COMMENTS"] = "1"
        if read_only_friends:
            env["PUBLIC_PORTAL_READ_ONLY_FRIENDS"] = "1"
        if imgbed_origin:
            env["PORTAL_PREVIEW_IMGBED_ORIGIN"] = imgbed_origin
        media = collect_media_references(inputs, public_root=tree / "public", imgbed_origin=imgbed_origin)
        if verified_moment_url:
            expected = [verified_moment_url] if IMAGE_MOMENT_ID in released else []
            if media["permanent"] != expected:
                raise PublishError("原图凭证与候选公开投影不一致")
        astro = ROOT / "node_modules/astro"
        bin_path = json.loads((astro / "package.json").read_text(encoding="utf-8"))["bin"]["astro"]
        subprocess.run([node, str(astro / bin_path), "build", "--outDir", str(out)],
                       cwd=tree, env=env, check=True, timeout=90)
        validate_output(out, tree / "public", content)
    return {"status": "isolated-candidate", "manifest": manifest, "mediaReferences": media}


def main():
    cli = ArgumentParser(description=__doc__)
    cli.add_argument("--node", required=True, type=Path)
    cli.add_argument("--release-id", required=True)
    cli.add_argument("--published-projection", type=Path)
    cli.add_argument("--previous", type=Path)
    cli.add_argument("--verified-moment-receipt", type=Path)
    cli.add_argument("--verified-moment-png", type=Path)
    cli.add_argument("--read-only-comments", action="store_true", help="仅在真实合成投影预览里加载同源只读评论")
    cli.add_argument("--read-only-friends", action="store_true", help="仅在合成预览里加载同源已审核友链")
    cli.add_argument("--projection-state", choices=PROJECTION_STATES, default="both")
    args = cli.parse_args()
    if not args.node.is_absolute() or not args.node.is_file():
        cli.error("需要显式的本机 Node 22 绝对路径")
    parent = ROOT / "test-results"
    parent.mkdir(exist_ok=True)
    source_label = "postgres-published-synthetic" if args.published_projection else "baseline-synthetic"
    if not args.release_id.startswith(source_label + "-"):
        cli.error("release-id 须以 " + source_label + "- 开头")
    if (args.read_only_comments or args.read_only_friends) and not args.published_projection:
        cli.error("只读互动验收必须提供实际 PostgreSQL 公开投影")
    if args.projection_state != "both" and not args.published_projection:
        cli.error("必须提供实际 PostgreSQL 公开投影，不能从 Demo 构建撤回状态")
    is_media_state = args.projection_state.startswith("moment-imgbed-")
    media_evidence = args.verified_moment_receipt or args.verified_moment_png
    if (is_media_state != bool(media_evidence)
        or (media_evidence and not (args.verified_moment_receipt and args.verified_moment_png))):
        cli.error("合成原图状态必须同时提供已验证凭证与原图文件")
    verified_url = imgbed_evidence(args.verified_moment_receipt, args.verified_moment_png) if media_evidence else None
    released = (
        validated_projection(args.published_projection, state=args.projection_state, verified_moment_url=verified_url)
        if args.published_projection else None
    )
    item = parent / args.release_id
    receipt = record(None, item, mode="preview", release_id=args.release_id,
                     node=str(args.node), previous=args.previous,
                     imgbed_origin=IMGBED_FIXTURE_ORIGIN if verified_url else None,
                     builder=partial(build, released=released, read_only_comments=args.read_only_comments,
                         read_only_friends=args.read_only_friends, verified_moment_url=verified_url))
    print(json.dumps({"fileCount": len(receipt["files"]), "deploymentId": None,
                      "site": str(item / "site"), "previewOnly": True,
                      "inputKind": source_label, "projectionState":
                      args.projection_state if args.published_projection else None}, ensure_ascii=False))


if __name__ == "__main__":
    main()
