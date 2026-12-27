"""真实后台设置、公开投影和 Astro 静态前台的隔离浏览器验收。"""
from functools import partial
from http.server import SimpleHTTPRequestHandler,ThreadingHTTPServer
import os
from pathlib import Path
import runpy
import subprocess
from tempfile import TemporaryDirectory
from threading import Thread

from playwright.sync_api import expect

ROOT=Path(__file__).resolve().parents[1]
NODE=os.environ.get("PORTAL_TEST_NODE","node")
ADMIN=runpy.run_path(str(ROOT/"tests/admin-e2e.py"))
FIXTURE_PASSWORD=ADMIN["FIXTURE_PASSWORD"]
FRONT=ADMIN["FRONT"]
API=ADMIN["API"]


class SilentFiles(SimpleHTTPRequestHandler):
    def log_message(self,*_):
        return


def verify_published_browser(browser, output):
    with ThreadingHTTPServer(("127.0.0.1",0),partial(SilentFiles,directory=output)) as server:
        thread=Thread(target=server.serve_forever,daemon=True)
        thread.start()
        base="http://127.0.0.1:"+str(server.server_port)
        viewer=browser.new_context(viewport={"width":1440,"height":900},color_scheme="light",locale="zh-CN")
        try:
            page=viewer.new_page()
            page_errors=[]
            page.on("pageerror",lambda error:page_errors.append(str(error)))
            page.goto(base+"/")
            expect(page.locator("html")).to_have_class("dark")
            expect(page.locator(".brand b")).to_have_text("隔离设置测试")
            expect(page.get_by_role("heading",name="Hi, I’m 测试作者")).to_be_visible()
            expect(page.get_by_text("此配置由后台保存并发布",exact=True)).to_be_visible()
            expect(page.locator("head link[rel=canonical]")).to_have_attribute("href","https://portal.example.test/")
            expect(page.locator("head link[rel=alternate]")).to_have_attribute("href","/rss.xml")
            expect(page.locator(".anniversary")).to_have_count(0)
            expect(page.get_by_role("button",name="搜索")).to_have_count(0)
            page.keyboard.press("Control+k")
            expect(page.get_by_role("dialog")).not_to_be_visible()
            expect(page.locator("#track b")).to_have_text("隔离播放标题")
            expect(page.locator("#track small")).to_have_text("合成测试作者")
            page.get_by_role("button",name="下一首").click()
            expect(page.locator("#track b")).to_have_text("窗边小憩")
            page.goto(base+"/about/")
            expect(page.get_by_role("heading",name="你好，我是 测试作者")).to_be_visible()
            expect(page.get_by_text("只在隔离环境编辑这段简介。",exact=True)).to_be_visible()
            response=viewer.request.get(base+"/rss.xml")
            assert response.status==200 and "<title>预演数字门户</title>" in response.text()
            assert not page_errors,page_errors
        finally:
            viewer.close()
            server.shutdown()
            thread.join(timeout=3)


def verify_settings(browser):
    context=browser.new_context(viewport={"width":390,"height":844},locale="zh-CN")
    try:
        page=context.new_page()
        page.goto(FRONT+"/admin/")
        page.get_by_label("用户名").fill("local-owner")
        page.get_by_label("口令").fill(FIXTURE_PASSWORD)
        page.get_by_role("button",name="登录",exact=True).click()
        page.get_by_role("button",name="站点设置",exact=True).click()
        panel=page.get_by_role("region",name="站点设置")
        panel.get_by_label("网站名称").fill("预演数字门户")
        panel.get_by_label("网站简称").fill("隔离设置测试")
        panel.get_by_label("网站源地址").fill("https://portal.example.test")
        panel.get_by_label("默认主题").select_option("dark")
        panel.get_by_label("启用搜索").uncheck()
        panel.get_by_label("启用 RSS").check()
        panel.get_by_label("维护提示",exact=False).fill("仅用于隔离发布演练")
        panel.get_by_role("button",name="个人资料").click()
        panel.get_by_label("显示名称").fill("测试作者")
        panel.get_by_label("首页个人简介").fill("此配置由后台保存并发布")
        panel.get_by_label("关于页面正文").fill("只在隔离环境编辑这段简介。")
        panel.get_by_label("已确认的 HTTPS 联系地址").fill("https://unlisted.example.test/contact")
        panel.get_by_role("button",name="播放器").click()
        panel.get_by_label("曲名").first.fill("隔离播放标题")
        panel.get_by_label("作者",exact=True).first.fill("合成测试作者")
        panel.get_by_role("button",name="保存站点草稿").click()
        expect(panel.get_by_role("status")).to_contain_text("站点草稿已保存")
        assert context.request.get(API+"/api/v1/site-settings").json()["data"] is None
        panel.get_by_role("button",name="发布站点设置").click()
        expect(panel.get_by_role("status")).to_contain_text("已发布站点设置快照")
        live=context.request.get(API+"/api/v1/site-settings").json()["data"]
        assert live["settings"]["profile"]["contactUrl"]==""
        assert live["settings"]["anniversary"]["since"]==""
        assert page.evaluate("document.documentElement.scrollWidth === innerWidth")
        import json
        (ROOT / "test-results").mkdir(exist_ok=True)
        with TemporaryDirectory(prefix="portal-site-preview-", dir=ROOT / "test-results") as temp:
            local=Path(temp);snapshot=local/"site.json";output=local/"rendered"
            snapshot.write_text(json.dumps({"format":1,"revision":live["revision"],"settings":live["settings"]},ensure_ascii=False),encoding="utf-8")
            env={**os.environ,"ASTRO_TELEMETRY_DISABLED":"1","PORTAL_SITE_SNAPSHOT":str(snapshot)}
            cmd=[NODE,"--input-type=module","-e","import {build} from 'astro';await build({outDir:process.argv[1]});",str(output)]
            subprocess.run(cmd,cwd=ROOT,env=env,check=True)
            verify_published_browser(browser,output)
        panel.get_by_text("修订历史",exact=True).click()
        panel.get_by_role("button",name="恢复为草稿").last.click()
        expect(panel.get_by_role("status")).to_contain_text("公开设置未改变")
        assert context.request.get(API+"/api/v1/site-settings").json()["data"]["settings"]["shortName"]=="隔离设置测试"
        print("站点设置联调：390px 编辑、草稿隔离、发布、默认主题、SEO、RSS、音乐及隐私过滤通过。")
    finally:
        context.close()


if __name__=="__main__":
    exercise=ADMIN["run"]
    exercise.__globals__["check_browser"]=verify_settings
    exercise()
