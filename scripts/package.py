"""验证独立静态部署包；构建报告不进入源码和部署包。"""
import argparse
import hashlib
from pathlib import Path
import subprocess
import tempfile
import zipfile

ROOT = Path(__file__).resolve().parents[1]
VERSION = (ROOT / "VERSION").read_text(encoding="utf-8").strip()
NAME = "duanfq-v" + VERSION
DELIVER = ROOT / "deliverables"


def make_zip(destination, base, files):
    with zipfile.ZipFile(destination, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=8) as z:
        for file in sorted(files):
            z.write(file, file.relative_to(base).as_posix())


def verify():
    dist = ROOT / "dist"
    required = ["index.html", "404.html", "works/index.html", "works/polytour/index.html",
                "activity/moments/index.html", "activity/blog/index.html", "blog/home-design/index.html",
                "about/index.html", "links/index.html"]
    paths = [p.relative_to(dist).as_posix() for p in dist.rglob("*") if p.is_file()]
    assert all(key in paths for key in required)
    assert not any(p.startswith(("src/", ".git/", "node_modules/", "tests/")) for p in paths)
    assert all("application-version" in (dist / p).read_text(encoding="utf-8") for p in required)
    with tempfile.TemporaryDirectory(prefix="duanfq-package-") as scratch:
        archive = Path(scratch) / "deploy.zip"
        make_zip(archive, dist, [dist / p for p in paths])
        with zipfile.ZipFile(archive) as z:
            assert z.testzip() is None
            out = Path(scratch) / "dist"
            z.extractall(out)
            for path in paths:
                assert (out / path).read_bytes() == (dist / path).read_bytes()
    print(f"静态部署包独立解压核对通过：{len(paths)} 个文件")


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--verify", action="store_true")
    args = parser.parse_args()
    verify()
    if args.verify:
        return
    DELIVER.mkdir(exist_ok=True)
    approved = ["public", "src", "scripts", "tests", "docs", ".github",
                "astro.config.mjs", "eslint.config.mjs", "README.md", "CHANGELOG.md", "VERSION",
                "tsconfig.json", "package.json", "pnpm-lock.yaml", ".gitignore", ".gitattributes"]
    staged = subprocess.check_output(["git","ls-files","-z"], cwd=ROOT).decode().split("\0")
    selected = [ROOT / p for p in staged if p and Path(p).parts[0] in approved and (ROOT / p).is_file()]
    make_zip(DELIVER / f"{NAME}-source.zip", ROOT, selected)
    dist = ROOT / "dist"
    make_zip(DELIVER / f"{NAME}-deploy.zip", dist, [p for p in dist.rglob("*") if p.is_file()])
    visual = ROOT / "test-results" / "visual"
    make_zip(DELIVER / f"{NAME}-visual-report.zip", visual, [p for p in visual.rglob("*") if p.is_file()])
    items = [file for file in DELIVER.iterdir() if file.is_file() and not file.name.endswith("-SHA256.txt")]
    (DELIVER / f"{NAME}-SHA256.txt").write_text("\n".join(
        f"{hashlib.sha256(file.read_bytes()).hexdigest()}  {file.name}" for file in sorted(items)
    ) + "\n", encoding="utf-8")
    print(f"{len(items)} 个交付件已计算 SHA-256")


if __name__ == "__main__":
    main()
