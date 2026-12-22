"""Astro、Cloud 路由、匿名 PostgreSQL 三段的本机浏览器实测。"""
import sys

from playwright.sync_api import expect, sync_playwright

origin, post, moment = sys.argv[1:]
with sync_playwright() as pw:
    browser = pw.chromium.launch(args=["--mute-audio"])
    context = browser.new_context(viewport={"width": 390, "height": 844}, locale="zh-CN")
    try:
        context.add_cookies([{"name": "synthetic-private", "value": "stay-in-browser", "url": origin}])
        page = context.new_page()
        errors = []
        page.on("pageerror", lambda err: errors.append(str(err)))
        page.goto(origin + "/blog/" + post + "/")
        comments = page.locator(".live-blog-comments")
        expect(comments.get_by_role("heading", name="评论")).to_be_visible()
        expect(comments.get_by_text("<strong>纯文本检查</strong>", exact=True)).to_be_visible()
        expect(comments.locator("article")).to_have_count(20)
        assert "绝不展示待审正文" not in comments.inner_text()
        assert "non-public@example.test" not in comments.inner_text()
        expect(comments.locator("form")).to_have_count(0)
        more = comments.get_by_role("button", name="查看更多")
        more.evaluate("(button) => { button.click(); button.click(); }")
        expect(comments.locator("article")).to_have_count(22)
        expect(more).to_be_hidden()
        expect(comments.get_by_role("status")).to_contain_text("仅供阅读")

        # V1.4 首页在手机宽度隐藏朋友圈卡片，桌面打开后再验窄屏详情。
        page.set_viewport_size({"width": 1440, "height": 900})
        page.goto(origin + "/")
        expect(page.locator("#like")).to_have_count(0)
        page.locator('[data-go="moment-open:' + moment + '"]').click()
        page.set_viewport_size({"width": 390, "height": 844})
        expect(page.locator('[data-action^="love:"]')).to_have_count(0)
        button = page.locator('[data-action="reply:' + moment + '"]')
        button.click()
        panel = page.locator("#reply-" + moment)
        expect(panel.get_by_role("status")).to_contain_text("还没有已审核评论")
        expect(panel.locator("form")).to_have_count(0)
        expect(button.locator("span")).to_have_text("0")
        button.click()
        expect(panel).to_be_hidden()
        button.click()
        expect(panel.get_by_role("status")).to_contain_text("仅供阅读")
        assert "隐藏的动态评论" not in panel.inner_text()

        page.goto(origin + "/links/")
        friends = page.locator("[data-live-friends]")
        expect(friends.locator("a.resource")).to_have_count(20)
        expect(friends.get_by_role("link", name="合成友链 21 公开简介 21")).to_have_attribute("href", "https://friend-21.example.test/")
        expect(page.locator('[data-action="friend"]')).to_have_count(0)
        friends.get_by_role("button", name="查看更多友链").click()
        expect(friends.locator("a.resource")).to_have_count(21)
        assert "待审不公开" not in friends.inner_text()
        assert "non-public@example.test" not in friends.inner_text()

        endpoint = origin + "/api/v1/comments/post/" + post + "?page=1"
        page.route(endpoint, lambda route: route.fulfill(
            status=503, json={"error": {"message": "internal-fixture-never-display"}}))
        page.goto(origin + "/blog/" + post + "/")
        expect(comments.get_by_role("status")).to_have_text("暂时无法读取评论。")
        expect(comments.locator("form")).to_have_count(0)
        assert "internal-fixture-never-display" not in comments.inner_text()
        assert not errors, errors
    finally:
        context.close()
        browser.close()
