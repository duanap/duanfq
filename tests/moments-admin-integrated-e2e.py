"""独立控件真正接入后台后，检查内容写入、发布和无效原文防误发。"""
from io import BytesIO
from pathlib import Path
import runpy
from PIL import Image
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
        uploader=page.get_by_role("group",name="草稿图片暂存")
        image=BytesIO()
        Image.new("RGB",(3,2),(26,137,66)).save(image,format="PNG")
        assert context.request.get(ADMIN["API"]+"/api/v1/content/moment/moment-admin-integration").status==404
        uploader.get_by_label("选择一张图片上传").set_input_files({
            "name":"朋友圈合成测试.png","mimeType":"image/png","buffer":image.getvalue(),
        })
        expect(uploader).to_contain_text("已附到当前草稿，请保存。")
        picture=uploader.get_by_role("img",name="媒体库图片预览")
        expect(picture).to_be_visible()
        assert picture.evaluate("(img) => img.complete && img.naturalWidth === 3")
        storage=picture.get_attribute("src")
        assert storage and storage.startswith("/api/v1/admin/media/") and storage.endswith("/preview")
        with_public_path=storage.replace("/admin/", "/").removesuffix("/preview")
        assert context.request.get(ADMIN["API"]+with_public_path).status==404
        other=browser.new_context()
        try:
            assert other.request.get(ADMIN["API"]+storage).status==401
            assert other.request.get(ADMIN["API"]+with_public_path).status==404
        finally:
            other.close()
        expect(editor.get_by_label("动态正文")).to_have_value("结构化字段实际入库。")
        uploader.get_by_label("选择一张图片上传").set_input_files({
            "name":"无效.txt","mimeType":"text/plain","buffer":b"not an image",
        })
        expect(uploader).to_contain_text("请选择不超过 8 MiB")
        expect(uploader.get_by_role("img")).to_have_count(0)
        page.get_by_role("button",name="保存草稿").click()
        expect(page.get_by_role("status")).to_contain_text("草稿已保存")
        url=ADMIN["API"]+"/api/v1/content/moment/moment-admin-integration"
        assert context.request.get(url).status==404
        page.get_by_role("button",name="发布快照").click()
        page.get_by_label("确认操作").get_by_role("button", name="确认", exact=True).click()
        expect(page.get_by_role("status")).to_contain_text("已更新 API 发布快照")
        public=context.request.get(url)
        assert public.status==200,public.text()
        assert "server-image-" + storage.split("/")[-2] in public.json()["data"]["markdown"]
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
        print("朋友圈组合后台：真实私有图片暂存与匿名拦截、结构化保存与发布；异常原稿仅可存草稿，未覆盖公开版本。")
    finally:
        context.close()

if __name__=="__main__":
    run=ADMIN["run"]
    run.__globals__["check_browser"]=verify
    run()
