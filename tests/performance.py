"""同环境记录静态输入响应字节数与页面定稿后的性能指标，不当作公网速度。"""
import json
from time import perf_counter
from statistics import median
from urllib.parse import urlsplit
from playwright.sync_api import sync_playwright
from visual import ROOT, BASE, MIME, archive, file_set

def profile(browser, files, width, path):
    context = browser.new_context(viewport={"width": width, "height": 900 if width > 500 else 844},
                                  locale="zh-CN", timezone_id="Asia/Shanghai", has_touch=width < 500)
    page=context.new_page()
    responses={}
    def respond(route):
        key=urlsplit(route.request.url).path.lstrip("/")
        if not key or key.endswith("/"):
            key += "index.html"
        if key not in files:
            route.abort()
            return
        payload=files[key]
        responses[key]=len(payload)
        route.fulfill(body=payload,content_type=MIME[key.rsplit(".",1)[1]])
    page.route("**/*",respond)
    page.clock.set_fixed_time("2026-12-20T04:00:00Z")
    start = perf_counter()
    page.goto("http://portal.test/"+path)
    ready = round((perf_counter() - start) * 1000)
    page.locator("#track b").get_by_text("草地微风").wait_for(state="attached")
    page.evaluate("document.fonts.ready")
    page.wait_for_timeout(550)
    totals={"requests": len(responses), "rawBytes":sum(responses.values()),
            "jsBytes":sum(n for p,n in responses.items() if p.endswith(".js")),
            "audioBytes":sum(n for p,n in responses.items() if p.endswith(".mp3")), "loadMs":ready}
    context.close()
    return totals

if __name__=="__main__":
    with sync_playwright() as pw:
        b=pw.chromium.launch(args=["--mute-audio"])
        report={}
        for w in (1440,390):
            for pair,(previous,new) in {"home":("#/",""),"article":("#/blog/home-design","blog/home-design/")}.items():
                for label,data,path in (("baseline",archive(BASE),previous),
                                        ("candidate",file_set(ROOT/"dist"),new)):
                    results=[profile(b,data,w,path) for _ in range(3)]
                    report[f"{w}-{pair}-{label}"]={key:median(n[key] for n in results) for key in results[0]}
        b.close()
    out=ROOT/"test-results"/"performance.json"
    out.parent.mkdir(exist_ok=True)
    out.write_text(json.dumps(report,ensure_ascii=False,indent=2),encoding="utf-8")
    print(json.dumps(report,ensure_ascii=False))
