"""两个独立 Chromium 会话使用同源本机 API，不访问外网。"""
import sys

from playwright.sync_api import expect, sync_playwright

origin = sys.argv[1]
with sync_playwright() as pw:
    browsers = [pw.chromium.launch(args=["--mute-audio"]) for _ in range(2)]
    try:
        a, b = [browser.new_page(locale="zh-CN") for browser in browsers]
        for page in a, b:
            page.set_default_timeout(8000)
            page.route("**/*", lambda route: route.continue_() if route.request.url.startswith(origin + "/") else route.abort())
            page.goto(origin + "/")
            expect(page.get_by_role("status")).to_have_text("0:false")
        b.get_by_role("button", name="点赞", exact=True).click()
        expect(b.get_by_role("status")).to_have_text("1:true")
        a.reload()
        expect(a.get_by_role("status")).to_have_text("1:false")
        assert a.evaluate("Promise.all([change(true),change(true),change(true)])") == [
            {"count": 2, "active": True}
        ] * 3
        b.reload()
        expect(b.get_by_role("status")).to_have_text("2:true")
        a.get_by_role("button", name="取消点赞").click()
        expect(a.get_by_role("status")).to_have_text("1:false")
        b.reload()
        expect(b.get_by_role("status")).to_have_text("1:true")
    finally:
        for browser in browsers:
            browser.close()
print("两个独立 Chromium：个人状态隔离、共享总数、同访客重复点赞与撤销均通过")
