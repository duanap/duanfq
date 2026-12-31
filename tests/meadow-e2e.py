"""Design landmarks from desktop ref 4 and mobile ref 3, in CSS pixels."""
from visual import ROOT, file_set, serve_files
from playwright.sync_api import sync_playwright, expect

files = file_set(ROOT / "dist")
with sync_playwright() as pw:
    browser = pw.chromium.launch(args=["--mute-audio"])
    for width, height in ((1585,992),(390,761),(320,700),(768,1024),(1024,768),(1440,900),(390,844)):
        for theme in ("light","dark"):
            ctx = browser.new_context(viewport={"width":width,"height":height},color_scheme=theme,
                                      timezone_id="Asia/Shanghai",locale="zh-CN",has_touch=width<600)
            page=ctx.new_page()
            errors=[]
            serve_files(page,files,errors)
            page.clock.set_fixed_time("2027-01-01T11:23:00Z")
            page.goto("http://portal.test/")
            expect(page.locator("#nowClock")).to_have_text("19:23")
            expect(page.locator("#dates [aria-current]")).to_have_text("1")
            assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
            if width in (1585,390):
                expected=([744,79,786,252],[233,404,375,218],[232,703,438,182],[689,703,413,182]) if width==1585 else ([12,90,367,134],[14,264,364,129],[14,434,364,114],[14,562,364,80])
                for selector,ref in zip((".hero .banner","#projects","#blog",".player"),expected):
                    r=page.locator(selector).bounding_box()
                    assert r and max(abs(r[k]-x) for k,x in zip(("x","y","width","height"),ref))<=16,(selector,r,ref)
            if width>=1024:
                page.locator("#earlier").click()
                expect(page.locator("#today")).to_have_text("2026 / 12")
                page.locator("#today").click()
                expect(page.locator("#today")).to_have_text("2027 / 01")
                page.locator("#collectTrack").click()
                expect(page.locator("#collectTrack")).to_have_attribute("aria-pressed","true")
                expect(page.locator(".quick .card > button")).to_have_count(3)
            page.locator(".prefs").click()
            expect(page.locator(".preferences")).to_be_visible()
            page.locator("#donePrefs").click()
            expect(page.locator(".preferences")).not_to_be_visible()
            assert not errors,errors
            ctx.close()
            print("V1.6",width,height,theme,"OK",flush=True)
    browser.close()
