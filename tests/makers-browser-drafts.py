"""Open only the local Node20/PGlite rehearsal and use the actual React UI."""
import json
import sys
from urllib.parse import urlsplit

from playwright.sync_api import expect, sync_playwright


def main():
    login = json.load(sys.stdin)
    origin = login["origin"]
    target = urlsplit(origin)
    assert target.scheme == "http" and target.hostname == "127.0.0.1" and target.port
    title = "Synthetic React browser draft"
    slug = "portal-stage-post-browser-go"
    with sync_playwright() as p:
        browser = p.chromium.launch(args=["--mute-audio"])
        context = browser.new_context(viewport={"width": 1250, "height": 850})
        page = context.new_page()
        page.set_default_timeout(8000)
        page.route("**/*", lambda route: route.continue_() if route.request.url.startswith(origin + "/") else route.abort())
        page.goto(origin + "/admin/")
        page.get_by_label("用户名").fill("portal-stage-synthetic")
        page.get_by_label("口令").fill(login["password"])
        page.get_by_role("button", name="登录", exact=True).click()
        expect(page.get_by_role("button", name="退出登录")).to_be_visible()
        expect(page.get_by_role("button", name="下一页")).to_be_enabled()
        page.get_by_role("button", name="下一页").click()
        expect(page.get_by_text("第 2 页")).to_be_visible()
        expect(page.get_by_role("button", name="下一页")).to_be_disabled()
        page.get_by_role("button", name="上一页").click()
        expect(page.get_by_text("第 1 页")).to_be_visible()
        page.get_by_role("button", name="新建草稿", exact=True).click()
        page.get_by_label("标题", exact=True).fill(title)
        page.get_by_label("链接标识").fill(slug)
        page.get_by_label("Markdown 内容").fill("Synthetic authored from React.")
        with page.expect_response(lambda response: response.url.endswith("/api/v1/admin/content") and response.request.method == "POST") as created:
            page.get_by_role("button", name="保存草稿", exact=True).click()
        assert created.value.status == 201
        expect(page.get_by_text("草稿已保存")).to_be_visible()
        page.reload()
        page.get_by_role("button", name=title, exact=False).click()
        expect(page.get_by_label("Markdown 内容")).to_have_value("Synthetic authored from React.")
        page.get_by_label("Markdown 内容").fill("Synthetic edited from React.")
        with page.expect_response(lambda response: response.request.method=="PATCH" and "/api/v1/admin/content/" in response.url) as edited:
            page.get_by_role("button", name="保存草稿", exact=True).click()
        assert edited.value.status == 200
        expect(page.get_by_text("草稿已保存")).to_be_visible()
        page.get_by_role("button", name="退出登录").click()
        expect(page.get_by_role("button", name="登录", exact=True)).to_be_visible()
        context.close()
        browser.close()
    print("原 React 管理端：登录、翻页、新建、刷新读回、编辑及退出通过")


if __name__ == "__main__":
    main()
