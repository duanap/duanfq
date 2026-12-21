"""Build an isolated synthetic-only Astro Preview; never deploy."""
from argparse import ArgumentParser
from datetime import datetime, timezone
from hashlib import sha256
from io import BytesIO
import json
import os
from pathlib import Path
import re
import subprocess
from tempfile import TemporaryDirectory
from zipfile import ZipFile

from lifecycle_publish import ROOT, SNAPSHOTS, PublishError, encode
from receipt_media import collect_media_references
from record_local_release import record

PREVIEW_ORIGIN = "https://duanfq-web-staging.example.test"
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


def validate_output(site, synthetic_public):
    # Exact rendered route allowlist: historic articles/works and admin must never ship.
    known = {
        "index.html", "404.html", "about/index.html", "works/index.html",
        "activity/blog/index.html", "activity/blog/archive/index.html", "activity/moments/index.html",
        "links/index.html",
        f"blog/{POST}/index.html", f"activity/moments/{MOMENT}/index.html",
    }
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
    for slug, marker in [(POST, b"STAGING-SYNTHETIC-BLOG-BODY-92"),
                         (MOMENT, b"STAGING-SYNTHETIC-MOMENT-BODY-47")]:
        paths = [site / rel for rel in found if rel.endswith(f"/{slug}/index.html")]
        if len(paths) != 1 or marker not in paths[0].read_bytes():
            raise PublishError("合成详情未实际生成")
    return len(found)


def build(_database, out, *, node, mode, release_id, source_commit, live,
          include_media, imgbed_origin):
    if mode != "preview" or live or imgbed_origin or not include_media:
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
        for name, data in snapshots().items():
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
        media = collect_media_references(inputs, public_root=tree / "public")
        astro = ROOT / "node_modules/astro"
        bin_path = json.loads((astro / "package.json").read_text(encoding="utf-8"))["bin"]["astro"]
        subprocess.run([node, str(astro / bin_path), "build", "--outDir", str(out)],
                       cwd=tree, env=env, check=True, timeout=90)
        validate_output(out, tree / "public")
    return {"status": "isolated-candidate", "manifest": manifest, "mediaReferences": media}


def main():
    cli = ArgumentParser(description=__doc__)
    cli.add_argument("--node", required=True, type=Path)
    cli.add_argument("--release-id", required=True)
    args = cli.parse_args()
    if not args.node.is_absolute() or not args.node.is_file():
        cli.error("需要显式的本机 Node 22 绝对路径")
    parent = ROOT / "test-results"
    parent.mkdir(exist_ok=True)
    item = parent / args.release_id
    receipt = record(None, item, mode="preview", release_id=args.release_id,
                     node=str(args.node), builder=build)
    print(json.dumps({"fileCount": len(receipt["files"]), "deploymentId": None,
                      "site": str(item / "site"), "previewOnly": True}, ensure_ascii=False))


if __name__ == "__main__":
    main()
