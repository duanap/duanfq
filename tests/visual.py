"""V1.4 inner pages use exact pixel matching; V1.6 home is checked against the new design geometry."""
import json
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
CASES = {
    "": ".hero", "works": ".work", "works/polytour": ".releases",
    "activity/moments": ".status", "activity/blog": ".postCard",
    "blog/home-design": ".paper", "links": ".resource", "about": ".aboutHero",
}
MIME = {"js": "text/javascript", "css": "text/css", "html": "text/html",
        "webp": "image/webp", "png": "image/png", "svg": "image/svg+xml",
        "avif": "image/avif", "mp3": "audio/mpeg", "txt": "text/plain"}


def archive(commit):
    with ZipFile(BytesIO(subprocess.check_output(["git", "archive", "--format=zip", commit], cwd=ROOT))) as data:
        return {name: data.read(name) for name in data.namelist() if not name.endswith("/")}


def serve_files(page, files, errors):
    def respond(route):
        url = urlsplit(route.request.url)
        key = url.path.lstrip("/")
        if not key or key.endswith("/"):
            key += "index.html"
        if url.hostname != "portal.test" or key not in files:
            errors.append(route.request.url)
            route.abort()
            return
        route.fulfill(body=files[key], content_type=MIME.get(key.rsplit(".", 1)[1], "application/octet-stream"))
    page.route("**/*", respond)
    page.on("pageerror", lambda error: errors.append(str(error)))


def file_set(folder):
    return {p.relative_to(folder).as_posix(): p.read_bytes() for p in folder.rglob("*") if p.is_file()}


def capture(browser, files, path, theme, viewport, old):
    context = browser.new_context(viewport=viewport, color_scheme=theme, locale="zh-CN",
                                  device_scale_factor=1, timezone_id="Asia/Shanghai", has_touch=viewport["width"] < 600)
    page = context.new_page()
    errors = []
    try:
        serve_files(page, files, errors)
        page.clock.set_fixed_time("2026-12-20T04:00:00Z")
        # 首页两行以不同尺寸复用相同 WebP。布局稳定后按相同顺序放行原始响应，
        # 避免并行解码时选取不同的缩放缓存。两端共用 serve_files，图片字节不变。
        pending = []
        def defer_icon(route):
            pending.append(route)

        icons = "**/{board,cards}.webp"
        if not path:
            page.route(icons, defer_icon)
        page.goto("http://portal.test/" + ("#/" + path if old else path + "/" if path else ""),
                  wait_until="domcontentloaded" if not path else "load")
        page.locator(CASES[path]).first.wait_for(state="visible", timeout=8000)
        page.wait_for_function("t => document.documentElement.classList.contains('dark') === (t === 'dark')",
                               arg=theme, timeout=3000)
        if not path:
            page.wait_for_function("""() => ['projects','updates'].every(id =>
                document.querySelectorAll('#'+id+' img[src$=".webp"]').length >= 2)""", timeout=8000)
            page.wait_for_timeout(450)
            if sorted(urlsplit(r.request.url).path.rsplit("/", 1)[-1] for r in pending) != ["board.webp", "cards.webp"]:
                raise RuntimeError("未能捕获完整的首页图标请求")
            for route in sorted(pending, key=lambda r: r.request.url):
                route.fallback()
                page.wait_for_timeout(100)
            page.unroute(icons, defer_icon)
            page.wait_for_load_state("load")
        page.evaluate("""async () => {
            await document.fonts.ready;
            for (const image of document.images) {
              if (image.offsetWidth && image.hasAttribute('src')) await image.decode();
            }
        }""")
        # 原版折射在布局稳定后还有 115ms 的防抖；两侧使用同一等待时间。
        page.mouse.move(0, 0)
        page.wait_for_function("""() => {
          const banner = document.querySelector('.vista');
          if (banner.offsetWidth && !banner.style.filter.includes('glassLens')) return false;
          if (!CSS.supports('backdrop-filter', 'url("#edge")')) return true;
          return [...document.querySelectorAll('.liquid-rim')].every(rim => {
            const style = getComputedStyle(rim);
            const box = rim.parentElement.getBoundingClientRect();
            return style.display === 'none' || rim.hidden || !box.width || !box.height ||
              rim.style.backdropFilter.includes('glassLens');
          });
        }""", timeout=8000)
        page.evaluate("new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))")
        page.evaluate("""async () => {
            await Promise.all(document.getAnimations().filter(a => {
                const iterations = a.effect?.getTiming().iterations;
                return iterations !== Infinity;
            }).map(animation => animation.finished.catch(() => {})));
        }""")
        # 清除初次绘制的滤镜图层缓存，最终截图只在原有屏幕媒体下进行。
        page.emulate_media(media="print")
        page.wait_for_timeout(180)
        page.emulate_media(media="screen")
        page.wait_for_timeout(350)
        page.wait_for_function("""([width, height]) => matchMedia('screen').matches &&
            devicePixelRatio === 1 && innerWidth === width && innerHeight === height &&
            [...document.images].every(img => !img.offsetWidth || !img.hasAttribute('src') ||
                (img.complete && img.naturalWidth > 0))""",
            arg=[viewport["width"], viewport["height"]], timeout=8000)
        metrics = page.evaluate("""selector => {
            const el = document.querySelector(selector);
            const r = el.getBoundingClientRect();
            const s = getComputedStyle(el);
            const over = [...document.querySelectorAll('main *')].filter(node => {
              const bounds = node.getBoundingClientRect();
              return getComputedStyle(node).position !== 'absolute' && bounds.width &&
                (bounds.right > innerWidth + 1 || bounds.left < -1) && !node.closest('svg');
            }).slice(0, 10).map(node => [node.className, node.getBoundingClientRect().right]);
            return {scrollWidth: document.documentElement.scrollWidth, innerWidth,
                    bounds:[r.x,r.y,r.width,r.height],font:s.fontFamily,over};
        }""", CASES[path])
        if not path and not old:
            metrics["dashboard"] = page.evaluate("""() => {
              const rect = selector => {
                const r = document.querySelector(selector).getBoundingClientRect()
                return [r.x,r.y,r.width,r.height]
              }
              return {hero:rect('.banner'),works:rect('#projects'),notes:rect('#blog'),
                      player:rect('.player'),nav:rect('nav'),art:document.querySelector('#land').src}
            }""")
        full = Image.open(BytesIO(page.screenshot(full_page=True, animations="disabled"))).convert("RGB")
        top = Image.open(BytesIO(page.screenshot(animations="disabled"))).convert("RGB")
        return (full, top), metrics, errors
    finally:
        context.close()


def approved_detail_control(baseline):
    """只对 V1.4 手机作品详情复刻已单独批准的无盒装饰边框修复。"""
    control = dict(baseline)
    css = next(key for key in baseline if key.rsplit("/", 1)[-1] == "optics.css")
    script = next(key for key in baseline if key.rsplit("/", 1)[-1] == "app.js")
    marker = b"filter(el=>el.clientHeight<800)"
    if control[script].count(marker) != 1:
        raise RuntimeError("冻结基准的折射目标发生变化；停止应用窄范围对照")
    control[script] = control[script].replace(
        marker, b"filter(el=>el.getClientRects().length && el.clientHeight<800)", 1
    )
    control[css] += (
        b"\n@media (max-width:1023px),(max-height:500px){"
        b"#view .detail > .info:before,#view .detail > .info:after{content:none}}\n"
    )
    return control


def compare(browser, baseline, current, stage_one=False):
    out = ROOT / "test-results" / os.getenv("PORTAL_VISUAL_REPORT", "stage-one" if stage_one else "visual")
    subset = os.getenv("PORTAL_VISUAL_DIAGNOSTIC", "").split(",")
    failures = []
    detail_control = None if stage_one else approved_detail_control(baseline)
    for width, height in [(1440, 900), (390, 844)]:
        for theme in ("light", "dark"):
            for path in CASES:
                v = {"width": width, "height": height}
                key = f"{width}-{theme}-{path.replace('/', '-') or 'home'}"
                if subset != [""] and key not in subset:
                    continue
                folder = out / key
                folder.mkdir(parents=True, exist_ok=True)
                try:
                    before, histories, old_errors = capture(browser, baseline, path, theme, v, True)
                    after, actual, errors = capture(browser, current, path, theme, v, stage_one)
                    good = not old_errors and not errors and actual["scrollWidth"] <= width
                    report = {"source": histories, "candidate": actual,
                              "sourceErrors": old_errors, "candidateErrors": errors}
                    redesigned = not path and not stage_one
                    if redesigned:
                        board = actual["dashboard"]
                        expected = ("meadow-mobile" if width==390 else "meadow") + ".webp"
                        assert board["art"].endswith("/"+theme+"/"+expected), board
                        for name in ("hero","works","notes","player","nav"):
                            x,y,w,h=board[name]
                            assert min(w,h)>0 and x>=-1 and x+w<=width+1 and y>=0 and y+h<=height+1, board
                        assert board["hero"][1]+board["hero"][3] < board["works"][1]
                        assert board["works"][1]+board["works"][3] < board["notes"][1]
                        if width==390:
                            assert board["player"][1]+board["player"][3] < board["nav"][1]
                        report["comparison"]="V1.6 layout; historical V1.4 delta retained"
                    pixel_reference = before
                    if detail_control is not None and (width, height, path) == (390, 844, "works/polytour"):
                        pixel_reference, width_evidence, control_errors = capture(browser, detail_control, path, theme, v, True)
                        width_ok = (
                            not control_errors and histories["scrollWidth"] == 391
                            and width_evidence["scrollWidth"] == actual["scrollWidth"] == 390
                            and histories["bounds"] == width_evidence["bounds"] == actual["bounds"]
                            and before[0].size[0] == 391
                            and pixel_reference[0].size[0] == after[0].size[0] == 390
                        )
                        good = good and width_ok
                        report.update({"approvedWidthControl": width_evidence, "widthCheckPassed": width_ok,
                                       "controlErrors": control_errors})
                    (folder / "metrics.json").write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
                    for scope, frozen, a, b in zip(("full", "viewport"), before, pixel_reference, after):
                        frozen.save(folder / f"{scope}-baseline.png")
                        b.save(folder / f"{scope}-actual.png")
                        if pixel_reference is not before:
                            a.save(folder / f"{scope}-width-control.png")
                        delta = ImageChops.difference(a, b) if a.size == b.size else None
                        if delta is None or delta.getbbox():
                            if not redesigned:
                                good = False
                            if delta is not None:
                                delta.save(folder / f"{scope}-diff.png")
                    if not good:
                        failures.append(key)
                    print(key, "OK" if good else "FAIL", flush=True)
                except Exception as exc:
                    failures.append(key)
                    (folder / "error.txt").write_text(str(exc), encoding="utf-8")
                    print(key, "FAIL", str(exc), flush=True)
    if failures:
        raise SystemExit("视觉回归失败：" + ", ".join(failures))
    print("所选页面通过：V1.6 首页布局检查，V1.4 内页首屏和整页零像素容差")


if __name__ == "__main__":
    stage_one = bool(os.getenv("VERIFY_STAGE_ONE"))
    with sync_playwright() as pw:
        browser = pw.chromium.launch(executable_path=os.getenv("CHROME_BIN"), args=["--mute-audio", "--num-raster-threads=1", "--disable-partial-raster"])
        try:
            candidate = archive("0df6a204d5f08448683d411be6135412e6fddb9c") if stage_one else file_set(ROOT / "dist")
            compare(browser, archive(BASE), candidate, stage_one)
        finally:
            browser.close()
