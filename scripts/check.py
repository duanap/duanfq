"""Validate static site paths and synchronize visible versions from VERSION."""
import argparse
import datetime
import re
import subprocess
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def check(ok, message):
    if not ok:
        raise SystemExit(message)


def read(path):
    return (ROOT / path).read_text(encoding="utf-8")


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--sync", action="store_true", help="同步两个网页标题中的版本号")
    args = parser.parse_args()
    version = read("VERSION").removesuffix("\n")
    number = r"(?:0|[1-9][0-9]*)"
    check(re.fullmatch(rf"{number}\.{number}\.{number}(?:-rc\.[1-9][0-9]*)?", version), "VERSION 格式错误")
    label = "V" + version.removesuffix(".0")
    for path in ("index.html", "src/js/pages.js"):
        text = read(path)
        synced, count = re.subn(r"个人门户 V[0-9.]+(?:-rc\.\d+)?", "个人门户 " + label, text)
        check(count == 1, f"{path} 标题版本位置异常")
        if synced != text and args.sync:
            (ROOT / path).write_bytes(synced.encode())
        else:
            check(synced == text, f"{path} 版本不一致，请运行 python scripts/check.py --sync")
    log = read("CHANGELOG.md")
    dates = re.findall(rf"^## {re.escape(version)} - (\d{{4}}-\d{{2}}-\d{{2}})$", log, re.M)
    check(len(dates) == 1 and "## 尚未发布" in log, "更新日志缺少版本、日期或尚未发布段落")
    datetime.date.fromisoformat(dates[0])
    check(re.fullmatch("[0-9a-f]{40}", read("tests/baseline.txt").strip()), "基准 SHA 无效")
    for js in (ROOT / "src/js").glob("*.js"):
        subprocess.run(["node", "--check", str(js)], check=True)
    paths = re.findall(r'(?:href|src)="([^"]+)"', read("index.html"))
    paths += re.findall(r'\]\(([^)]+)\)', read("README.md"))
    paths += [f"assets/audio/song{i}.mp3" for i in range(3)]
    paths += [f"assets/art/{key}.webp" for key in ["board", "cards", "ocean", *[f"scene{i}" for i in range(6)]]]
    for theme in ("light", "dark"):
        paths.append(f"assets/art/{theme}/leaf.svg")
        for name in "article autohidecn desk flowers hearts leaves mouseside pair pet-narrow pet-wide polytour quicksharecn".split():
            paths.append(f"assets/art/{theme}/{name}.webp")
    for path in paths:
        if path.startswith(("http:", "https:", "#")):
            continue
        file = ROOT / path.split("#")[0]
        check(file.is_file() and file.stat().st_size, f"文件不存在或为空 {path}")
    print(f"{version} 版本、日志、JS 语法和资源路径检查通过")


if __name__ == "__main__":
    main()
