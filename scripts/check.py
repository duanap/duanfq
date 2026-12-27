"""检查私有门户的版本同步、演示内容与构建静态资源。"""
import argparse
import json
from datetime import date
from pathlib import Path
import re

ROOT = Path(__file__).resolve().parents[1]
BASE = "413c5ebc5191a35ca98c98aeb507fff4550d4b5a"
ART = ROOT / "public/assets/art"
CONTENT = ROOT / "src/content"


def read(name):
    return (ROOT / name).read_text(encoding="utf-8").strip()


def unique(values):
    assert len(set(values)) == len(values), values


def cover_exists(name):
    return not name or (ART / (name + ".webp")).is_file() or all(
        (ART / theme / (name + ".webp")).is_file() for theme in ["light", "dark"]
    )


def main():
    args = argparse.ArgumentParser()
    args.add_argument("--sync", action="store_true")
    sync = args.parse_args().sync
    version = read("VERSION")
    assert re.fullmatch(r"\d+\.\d+\.\d+(?:-rc\.\d+)?", version)
    path = ROOT / "package.json"
    package = json.loads(read("package.json"))
    if sync:
        package["version"] = version
        path.write_text(json.dumps(package, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    assert package["private"] is True and package["version"] == version
    assert re.search(rf"^## (?:(?:v|V)?)\[?{re.escape(version)}(?:\]|\s|$)", read("CHANGELOG.md"), re.M)
    assert read("tests/baseline.txt") == BASE
    project_records = json.loads(read("src/content/projects.json"))
    assert len(project_records) == 6
    unique([project["slug"] for project in project_records])
    for project in project_records:
        assert re.fullmatch(r"[a-z0-9-]+", project["slug"])
        assert project["name"] and project["summary"] and project["category"]
        assert project["gallery"] and all(map(cover_exists, project["gallery"]))
        assert all(entry["title"] and entry["description"] for entry in project["changelog"])
    moment_records = json.loads(read("src/content/moments.json"))
    unique([moment["id"] for moment in moment_records])
    for moment in moment_records:
        date.fromisoformat(moment["date"])
        assert moment["tags"] and moment["text"] and all(map(cover_exists, moment["photos"]))
    posts = []
    for file in (CONTENT / "blog").glob("*.md"):
        _, front, body = file.read_text(encoding="utf-8").split("---", 2)
        article = json.loads(front)
        date.fromisoformat(article["publishedAt"])
        assert article["description"] and article["title"] and article["tags"]
        assert len(re.findall(r"^## ", body, re.M)) == 3
        assert file.stem == article["slug"] and cover_exists(article["cover"])
        posts.append(article["slug"])
    assert sorted(posts) == sorted(json.loads(read("src/content/blogOrder.json")))
    print(f"{version}：版本、内容、封面和基准检查通过（{len(posts)} 篇文章、{len(moment_records)} 条动态）")


if __name__ == "__main__":
    main()
