"""独立控件真正接入后台后，检查内容写入、发布和无效原文防误发。"""
from pathlib import Path
import runpy
from playwright.sync_api import expect

ROOT=Path(__file__).resolve().parents[1]
ADMIN=runpy.run_path(str(ROOT/"tests/admin-e2e.py"))

def verify(browser):
    context=browser.new_context(locale="zh-CN",viewport={"width":390,"height":844})
    page=context.new_page()
    page.set_default_timeout(8000)
    try:
        page.goto(ADMIN["FRONT"]+"/admin/")
        page.get_by_label("用户名").fill("local-owner")
        page.get_by_label("口令").fill(ADMIN["FIXTURE_PASSWORD"])
        page.get_by_role("button",name="登录",exact=True).click()
        page.get_by_role("button",name="朋友圈",exact=True).click()
        page.get_by_label("标题",exact=True).fill("朋友圈后台合成验收")
        page.get_by_label("链接标识").fill("moment-admin-integration")
        editor=page.get_by_role("group",name="朋友圈编辑器")
        editor.get_by_label("动态日期").fill("2026-12-21")
        editor.get_by_label("1 号标签").fill("隔离验收")
        editor.get_by_label("新增照片").select_option("scene0")
        editor.get_by_label("动态正文").fill("结构化字段实际入库。")
        page.get_by_role("button",name="保存草稿").click()
        expect(page.get_by_role("status")).to_contain_text("草稿已保存")
        url=ADMIN["API"]+"/api/v1/content/moment/moment-admin-integration"
        assert context.request.get(url).status==404
        page.get_by_role("button",name="发布快照").click()
        expect(page.get_by_role("status")).to_contain_text("已更新 API 发布快照")
        public=context.request.get(url)
        assert public.status==200,public.text()
        assert "scene0" in public.json()["data"]["markdown"]
        assert "结构化字段实际入库" in public.json()["data"]["markdown"]
        raw=editor.get_by_role("button",name="原 Markdown",exact=True)
        raw.click()
        expect(raw).to_have_attribute("aria-pressed","true")
        editor.get_by_label("原 Markdown 内容",exact=True).fill('---\n{"date":"2026-12-21","date":"非法重复键"}\n---\n\n明确无法结构化的原稿')
        page.get_by_role("button",name="保存草稿").click()
        expect(page.get_by_role("status")).to_contain_text("草稿已保存")
        expect(page.get_by_role("button",name="发布快照")).to_be_disabled()
        expect(page.get_by_role("button",name="保存计划")).to_be_disabled()
        assert context.request.get(url).json()["data"]["markdown"]==public.json()["data"]["markdown"]
        assert page.evaluate("document.documentElement.scrollWidth===innerWidth")
        print("朋友圈组合后台：真实结构化保存与发布，异常原稿仅可存草稿，未覆盖公开版本。")
    finally:
        context.close()

if __name__=="__main__":
    run=ADMIN["run"]
    run.__globals__["check_browser"]=verify
    run()
