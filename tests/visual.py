"""Render the pinned Git snapshot and the working tree in the same Chromium."""
import os
import subprocess
from io import BytesIO
from pathlib import Path
from urllib.parse import urlsplit
from zipfile import ZipFile

from PIL import Image, ImageChops
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[1]
BASE = (ROOT / "tests/baseline.txt").read_text().strip()
ROUTES = {
    "": ".hero", "works": ".work", "works/polytour": ".releases",
    "activity/moments": ".status", "activity/blog": ".postCard",
    "blog/home-design": ".paper", "links": ".resource", "about": ".aboutHero",
}
MIME = {"js": "text/javascript", "css": "text/css", "html": "text/html",
        "webp": "image/webp", "png": "image/png", "svg": "image/svg+xml",
        "avif": "image/avif", "mp3": "audio/mpeg"}


def capture(context, files, path, theme):
    page = context.new_page()
    errors = []

    def serve(route):
        url = urlsplit(route.request.url)
        key = url.path.lstrip("/") or "index.html"
        if url.hostname != "portal.test" or key not in files:
            errors.append(route.request.url)
            route.abort()
            return
        route.fulfill(body=files[key], content_type=MIME[key.rsplit(".", 1)[1]])

    page.route("**/*", serve)
    page.on("pageerror", lambda error: errors.append(str(error)))
    page.clock.set_fixed_time("2026-12-20T04:00:00Z")
    page.goto("http://portal.test/#/" + path)
    page.locator(ROUTES[path]).first.wait_for(state="visible", timeout=8000)
    page.wait_for_function("t => document.documentElement.classList.contains('dark') === (t === 'dark')",
                           arg=theme, timeout=3000)
    page.evaluate("""async () => {
      await document.fonts.ready
      await Promise.all([...document.images].filter(i => i.offsetWidth).map(i => i.decode()))
    }""")
    # The V1.4 optics resize timer runs 115 ms after layout settles.
    page.wait_for_timeout(500)
    if not page.evaluate("document.documentElement.scrollWidth <= innerWidth"):
        errors.append("horizontal overflow")
    image = Image.open(BytesIO(page.screenshot(full_page=True, animations="disabled"))).convert("RGB")
    page.close()
    if errors:
        raise RuntimeError((path, errors))
    return image


def compare(browser, baseline, current):
    failures = []
    for width, height in [(1440, 900), (390, 844)]:
        for theme in ("light", "dark"):
            context = browser.new_context(viewport=dict(width=width, height=height),
                                          color_scheme=theme, locale="zh-CN",
                                          timezone_id="Asia/Shanghai", has_touch=width < 600)
            for route in ROUTES:
                key = f"{width}-{theme}-{route.replace('/', '-') or 'home'}"
                before, after = [capture(context, files, route, theme) for files in (baseline, current)]
                diff = ImageChops.difference(before, after) if before.size == after.size else None
                if diff is None or diff.getbbox():
                    failures.append(key)
                    out = ROOT / "test-results" / key
                    out.mkdir(parents=True, exist_ok=True)
                    before.save(out / "baseline.png")
                    after.save(out / "actual.png")
                    if diff is not None:
                        diff.save(out / "diff.png")
                print(key, after.size, "FAIL" if key in failures else "OK", flush=True)
            context.close()
    if failures:
        raise SystemExit(f"Visual differences: {failures}")


def main():
    data = subprocess.check_output(["git", "archive", "--format=zip", BASE], cwd=ROOT)
    with ZipFile(BytesIO(data)) as archive:
        baseline = {name: archive.read(name) for name in archive.namelist()}
    current = {p.relative_to(ROOT).as_posix(): p.read_bytes()
               for folder in ("assets", "src") for p in (ROOT / folder).rglob("*") if p.is_file()}
    current["index.html"] = (ROOT / "index.html").read_bytes()
    with sync_playwright() as pw:
        browser = pw.chromium.launch(executable_path=os.getenv("CHROME_BIN"))
        try:
            compare(browser, baseline, current)
        finally:
            browser.close()


if __name__ == "__main__":
    main()
