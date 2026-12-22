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
        confirmation=page.get_by_role("region",name="确认操作")
        page.get_by_role("button",name="发布快照").click()
        expect(confirmation).to_contain_text("确认发布当前已保存")
        confirmation.get_by_role("button",name="取消",exact=True).click()
        expect(confirmation).to_have_count(0)
        page.get_by_role("button",name="发布快照").click()
        with page.expect_response(lambda response: response.request.method=="POST" and response.url.endswith("/7600110/publish")) as publication:
            confirmation.get_by_role("button",name="确认",exact=True).click()
        assert publication.value.status==204
        expect(page.get_by_text("已更新 API 发布快照",exact=False)).to_be_visible()
        page.get_by_role("button",name="删除",exact=True).click()
        expect(confirmation).to_contain_text("确认删除这份草稿")
        confirmation.get_by_role("button",name="取消",exact=True).click()
        expect(page.get_by_role("button",name=title,exact=False)).to_be_visible()
        page.get_by_role("button",name="删除",exact=True).click()
        with page.expect_response(lambda response: response.request.method=="POST" and response.url.endswith("/7600110/delete")) as deletion:
            confirmation.get_by_role("button",name="确认",exact=True).click()
        assert deletion.value.status==204
        expect(page.get_by_text("已删除草稿",exact=True)).to_be_visible()
        expect(page.get_by_role("button",name=title,exact=False)).to_have_count(0)
        page.get_by_role("button", name="下一页").click()
        expect(page.get_by_text("第 2 页")).to_be_visible()
        page.get_by_role("button", name="Synthetic draft edit", exact=False).click()
        expect(page.get_by_label("Markdown 内容")).to_have_value("Synthetic unsent edit.")
        page.get_by_role("button", name="下架", exact=True).click()
        expect(confirmation).to_contain_text("确认下架已发布内容")
        confirmation.get_by_role("button", name="取消", exact=True).click()
        expect(confirmation).to_have_count(0)
        page.get_by_role("button", name="下架", exact=True).click()
        with page.expect_response(lambda reply: reply.request.method=="POST" and reply.url.endswith("/7600011/withdraw")) as withdrawal:
            confirmation.get_by_role("button", name="确认", exact=True).click()
        assert withdrawal.value.status==204
        expect(page.get_by_text("已撤下发布快照", exact=True)).to_be_visible()
        expect(page.get_by_label("Markdown 内容")).to_have_value("Synthetic unsent edit.")
        page.get_by_role("button", name="修订历史", exact=True).click()
        old=page.get_by_role("listitem").filter(has_text="2 · Synthetic older blog")
        expect(old).to_have_count(1)
        with page.expect_response(lambda reply: reply.request.method=="POST" and reply.url.endswith("/7600011/restore")) as restored:
            old.get_by_role("button", name="恢复为草稿", exact=True).click()
        assert restored.value.status==200
        expect(page.get_by_text("已恢复为新的草稿版本", exact=True)).to_be_visible()
        expect(page.get_by_label("Markdown 内容")).to_have_value("Synthetic historical body.")
        page.get_by_role("button", name="访客互动", exact=True).click()
        review = page.get_by_role("region", name="访客互动审核")
        row = review.get_by_role("listitem").filter(has_text="Synthetic browser approval")
        expect(row).to_have_count(1)
        expect(review.get_by_role("button", name="友链审核")).to_be_visible()
        expect(row.get_by_role("button", name="删除", exact=True)).to_have_count(0)
        with page.expect_response(lambda response: response.request.method=="PUT" and response.url.endswith("/comments/7610101")) as approval:
            row.get_by_role("button", name="通过", exact=True).click()
        assert approval.value.status == 204
        expect(row).to_have_count(0)
        review.get_by_label("状态").select_option("approved")
        expect(row).to_have_count(1)
        expect(row.get_by_role("button", name="管理员回复")).to_have_count(0)
        review.get_by_role("button", name="友链审核").click()
        review.get_by_label("状态").select_option("pending")
        link = review.get_by_role("listitem").filter(has_text="portal-friend-browser.example.test")
        expect(link).to_have_count(1)
        expect(link.get_by_role("button", name="删除", exact=True)).to_have_count(0)
        with page.expect_response(lambda response: response.request.method=="PUT" and response.url.endswith("/friends/7620001")) as approved_friend:
            link.get_by_role("button", name="通过", exact=True).click()
        assert approved_friend.value.status == 204
        expect(link).to_have_count(0)
        review.get_by_label("状态").select_option("approved")
        expect(link).to_have_count(1)
        page.get_by_role("button", name="退出登录").click()
        expect(page.get_by_role("button", name="登录", exact=True)).to_be_visible()
        context.close()
        browser.close()
    print("原 React 管理端：翻页、新建、刷新读回、编辑、确认发布、软删除、下架、历史恢复、匿名评论和友链申请待审后批准通过")


if __name__ == "__main__":
    main()
