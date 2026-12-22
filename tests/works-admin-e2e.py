"""复用隔离管理端测试环境，操作真实作品/日志字段并验证 SQLite 公开修订。"""
import importlib.util
import json
from pathlib import Path
from playwright.sync_api import expect

source = Path(__file__).with_name("admin-e2e.py")
spec = importlib.util.spec_from_file_location("portal_admin_test", source)
harness = importlib.util.module_from_spec(spec)
spec.loader.exec_module(harness)


def e2e(browser):
    page=browser.new_page(viewport={"width":1440,"height":900},locale="zh-CN")
    page.set_default_timeout(8_000)
    page.goto(harness.FRONT+"/admin/")
    page.get_by_label("用户名").fill("local-owner")
    page.get_by_label("口令").fill(harness.FIXTURE_PASSWORD)
    page.get_by_role("button",name="登录",exact=True).click()
    expect(page.get_by_role("button",name="退出登录")).to_be_visible()
    status=page.get_by_role("status").first
    page.get_by_role("button",name="作品",exact=True).click()
    page.get_by_label("标题",exact=True).fill("隔离作品表单")
    page.get_by_label("链接标识",exact=True).fill("work-fixture")
    page.get_by_label("作品名称",exact=True).fill("WorkFixture")
    page.get_by_label("一句话简介").fill("不需要手写 JSON")
    page.get_by_label("画廊资源键",exact=False).fill("polytour\nscene2")
    page.get_by_label("原版详情与参数文本",exact=False).fill("本地资料\n模式\n双人")
    page.get_by_text("自定义参数、简介与技术栈",exact=True).click()
    page.get_by_role("button",name="新增自定义参数").click()
    page.get_by_label("参数名称").fill("平台")
    page.get_by_label("参数值",exact=False).fill("桌面\n手机")
    page.get_by_role("button",name="保存草稿").click()
    expect(status).to_contain_text("草稿已保存")
    expect(page.get_by_label("链接标识",exact=True)).to_have_attribute("readonly","")
    detail=harness.API+"/api/v1/content/project/work-fixture"
    assert page.request.get(detail).status==404
    page.get_by_role("button",name="发布快照").click()
    page.get_by_label("确认操作").get_by_role("button", name="确认", exact=True).click()
    expect(status).to_contain_text("已更新 API 发布快照")
    item=page.request.get(detail).json()["data"]
    content=json.loads(item["markdown"])
    assert content["gallery"]==["polytour","scene2"]
    assert content["parameters"]==[{"label":"平台","values":["桌面","手机"]}]
    assert content["translatedName"]=="隔离作品表单"

    page.get_by_role("button",name="更新日志",exact=True).click()
    def log(slug,title,version,when):
        page.get_by_label("标题",exact=True).fill(title)
        page.get_by_label("链接标识",exact=True).fill(slug)
        page.get_by_label("所属作品链接标识").fill("work-fixture")
        page.get_by_label("更新版本",exact=True).fill(version)
        page.get_by_label("更新日期",exact=True).fill(when)
        page.get_by_label("更新摘要").fill("结构化真实浏览器测试")
        page.get_by_label("更新 Markdown 详情").fill("**日志正文**")
        page.get_by_role("button",name="保存草稿").click()
        expect(status).to_contain_text("草稿已保存")
    log("query-latest","较新日志","rc-2","2026-12-20")
    page.get_by_role("button",name="发布快照").click()
    page.get_by_label("确认操作").get_by_role("button", name="确认", exact=True).click()
    expect(status).to_contain_text("已更新 API 发布快照")
    public=harness.API+"/api/v1/content/project-changelog/query-latest"
    assert json.loads(page.request.get(public).json()["data"]["markdown"])["project"]=="work-fixture"
    page.get_by_role("button",name="新建草稿").click()
    log("query-earlier","较旧日志","rc-1","2026-12-17")
    assert page.request.get(harness.API+"/api/v1/content/project-changelog/query-earlier").status==404

    filters=page.get_by_role("form",name="作品日志筛选")
    filters.get_by_label("按所属作品筛选").fill("work-fixture")
    filters.get_by_label("日志排序方式").select_option("date")
    filters.get_by_role("button",name="筛选日志").click()
    cards=page.get_by_role("region",name="草稿列表").locator("ul button")
    expect(cards.first).to_contain_text("较新日志")
    filters.get_by_label("按更新版本筛选").fill("rc-1")
    filters.get_by_role("button",name="筛选日志").click()
    expect(cards).to_have_count(1)
    expect(cards.first).to_contain_text("较旧日志")
    filters.get_by_role("button",name="清除筛选").click()
    expect(cards).to_have_count(2)
    print("实际后台表单保存和公开作品/日志，自定义参数、草稿隔离及 SQL 分页过滤、日期排序通过。")


if __name__=="__main__":
    harness.check_browser=e2e
    harness.run()
