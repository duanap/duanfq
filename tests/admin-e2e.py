"""用隔离真实 SQLite、Fastify、React 和 Chromium 验收管理流程。"""
from io import BytesIO
import os
import socket
import subprocess
import tempfile
import time
from pathlib import Path
from urllib.request import urlopen

from PIL import Image
from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[1]
NODE = os.environ.get("PORTAL_TEST_NODE", "node")
API = "http://127.0.0.1:18460"
FRONT = "http://127.0.0.1:18461"
FIXTURE_PASSWORD = "portal-browser-local-fixture"
SEED = """
  import { openStore } from './apps/api/src/db.ts';
  import { hashPassword } from './apps/api/src/auth.ts';
  const store = openStore(process.env.PORTAL_DATABASE);
  try {
    store.createFirstAdmin('local-owner', await hashPassword('portal-browser-local-fixture'));
  } finally { store.close(); }
"""


def require_unused(port):
    probe = socket.socket()
    try:
        if probe.connect_ex(("127.0.0.1", port)) == 0:
            raise RuntimeError(f"测试端口 {port} 已占用；不会覆盖已有进程")
    finally:
        probe.close()


def wait(url, process, log):
    deadline = time.monotonic() + 16
    while time.monotonic() < deadline:
        if process.poll() is not None:
            raise RuntimeError(log.read_text(errors="replace"))
        try:
            with urlopen(url, timeout=1) as response:
                if response.status == 200:
                    return
        except OSError:
            time.sleep(0.15)
    raise RuntimeError(f"本机测试服务未就绪：{url}")


def run():
    require_unused(18460)
    require_unused(18461)
    temp_parent = ROOT / "test-results"
    temp_parent.mkdir(exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="admin-e2e-", dir=temp_parent) as temp:
        home = Path(temp)
        config = {**os.environ, "PORTAL_DATABASE": str(home / "isolated.sqlite"), "PORTAL_ORIGIN": FRONT, "PORTAL_PORT": "18460"}
        subprocess.run([NODE, "--input-type=module", "-e", SEED], cwd=ROOT, env=config, check=True)
        paths = [home / "api.log", home / "front.log"]
        with paths[0].open("w", encoding="utf-8") as api_log, paths[1].open("w", encoding="utf-8") as front_log:
            api = subprocess.Popen([NODE, "src/server.ts"], cwd=ROOT / "apps/api", env=config, stdout=api_log, stderr=subprocess.STDOUT)
            frontend = None
            try:
                frontend = subprocess.Popen([NODE, "node_modules/vite/bin/vite.js", "preview", "--host", "127.0.0.1", "--port", "18461", "--strictPort"], cwd=ROOT / "apps/admin", stdout=front_log, stderr=subprocess.STDOUT)
                wait(API + "/health", api, paths[0])
                wait(FRONT + "/admin/", frontend, paths[1])
                with sync_playwright() as playwright:
                    browser = playwright.chromium.launch(args=["--mute-audio"])
                    try:
                        check_browser(browser)
                    finally:
                        browser.close()
            finally:
                for proc in (frontend, api):
                    if proc is not None and proc.poll() is None:
                        proc.terminate()
                        proc.wait(timeout=8)


def check_browser(browser):
    context = browser.new_context(viewport={"width": 1440, "height": 900}, locale="zh-CN")
    page = context.new_page()
    page.set_default_timeout(8000)
    errors = []
    page.on("pageerror", lambda error: errors.append(str(error)))
    page.goto(FRONT + "/admin/")
    page.get_by_label("用户名").fill("local-owner")
    page.get_by_label("口令").fill(FIXTURE_PASSWORD)
    page.get_by_role("button", name="登录", exact=True).click()
    expect(page.get_by_role("button", name="退出登录")).to_be_visible()
    page.get_by_label("标题", exact=True).fill("测试日记")
    page.get_by_label("链接标识").fill("browser-journal")
    page.get_by_label("Markdown 内容").fill("# 浏览器预览\n\n**第一版**")
    page.once("dialog", lambda dialog: dialog.dismiss())
    page.get_by_role("button", name="工作台", exact=True).click()
    expect(page.get_by_label("标题", exact=True)).to_have_value("测试日记")
    page.get_by_role("button", name="预览", exact=True).click()
    expect(page.get_by_role("heading", name="浏览器预览")).to_be_visible()
    page.get_by_role("button", name="保存草稿").click()
    expect(page.get_by_role("status")).to_contain_text("草稿已保存")
    detail = API + "/api/v1/content/post/browser-journal"
    assert page.request.get(detail).status == 404
    page.reload()
    page.get_by_role("button", name="测试日记 browser-journal").click()
    expect(page.get_by_role("heading", name="编辑草稿")).to_be_visible()
    page.get_by_label("Markdown 内容").fill("第二版")
    page.get_by_role("button", name="保存草稿").click()
    expect(page.get_by_role("status")).to_contain_text("草稿已保存")
    page.get_by_role("button", name="发布快照").click()
    page.get_by_label("确认操作").get_by_role("button", name="确认", exact=True).click()
    expect(page.get_by_role("status")).to_contain_text("已更新 API 发布快照")
    assert page.request.get(detail).json()["data"]["markdown"] == "第二版"
    comments=API + "/api/v1/comments/post/browser-journal"
    direct_visitor=page.request.post(comments,headers={"Origin":FRONT},data={"nickname":"临时访客","text":"等待审核","contact":"test@example.test"})
    assert direct_visitor.status==201, direct_visitor.text()
    assert page.request.get(comments).json()["data"]==[]
    page.get_by_role("button", name="工作台", exact=True).click()
    overview = page.get_by_role("region", name="工作台")
    expect(overview.get_by_text("待审核评论：1", exact=True)).to_be_visible()
    blogs = overview.get_by_role("row", name="博客 1 0")
    expect(blogs).to_be_visible()
    expect(overview.get_by_role("list", name="最近编辑")).to_contain_text("测试日记")
    expect(overview.get_by_text("test@example.test", exact=False)).to_have_count(0)
    page.get_by_role("button",name="访客互动",exact=True).click()
    audit_panel=page.get_by_role("region",name="访客互动审核")
    expect(audit_panel.get_by_text("等待审核",exact=True)).to_be_visible()
    audit_panel.get_by_role("button",name="通过",exact=True).click()
    expect(audit_panel.get_by_role("status")).to_contain_text("已通过")
    approved=page.request.get(comments).json()["data"]
    assert len(approved)==1 and approved[0]["nickname"]=="临时访客" and "contact" not in approved[0]
    page.get_by_role("button",name="媒体库",exact=True).click()
    library=page.get_by_role("region",name="媒体库")
    source=BytesIO()
    Image.new("RGB",(4,3),(38,91,73)).save(source,format="PNG")
    library.get_by_label("上传图片").set_input_files({"name":"实测.png","mimeType":"image/png","buffer":source.getvalue()})
    expect(library.get_by_role("status")).to_contain_text("已上传 1 张")
    expect(library.get_by_role("img",name="实测.png")).to_be_visible()
    assert library.get_by_role("img",name="实测.png").evaluate("(img) => img.complete && img.naturalWidth===4")
    library.get_by_label("替代文本").fill("试验图片")
    library.get_by_role("button",name="保存资料",exact=True).click()
    expect(library.get_by_role("status")).to_contain_text("媒体资料已保存")
    library.get_by_role("button",name="公开图片",exact=True).click()
    expect(library.get_by_role("status")).to_contain_text("已生成公开图片地址")
    source_url=library.get_by_role("img",name="试验图片").get_attribute("src")
    assert source_url and page.request.get(API+source_url.replace("/admin/","/").removesuffix("/preview")).status==200
    page.get_by_role("button",name="博客",exact=True).click()
    page.get_by_role("button",name="测试日记 browser-journal").click()
    expect(page.get_by_role("heading",name="编辑草稿")).to_be_visible()
    page.get_by_role("button", name="修订历史").click()
    page.get_by_role("button", name="恢复为草稿").last.click()
    expect(page.get_by_role("status")).to_contain_text("已恢复")
    expect(page.get_by_label("Markdown 内容")).to_have_value("# 浏览器预览\n\n**第一版**")
    assert page.request.get(detail).json()["data"]["markdown"] == "第二版"
    planner=page.get_by_role("region",name="定时发布")
    date=page.evaluate("""() => {const d=new Date(Date.now()+1200000);const h=(n)=>String(n).padStart(2,'0');return d.getFullYear()+'-'+h(d.getMonth()+1)+'-'+h(d.getDate())+'T'+h(d.getHours())+':'+h(d.getMinutes());}""")
    planner.get_by_label("日期与时间").fill(date)
    planner.get_by_role("button",name="保存计划").click()
    expect(planner.get_by_role("status")).to_contain_text("定时发布已保存")
    page.set_viewport_size({"width": 390, "height": 844})
    page.get_by_role("button", name="工作台", exact=True).click()
    expect(overview.get_by_text("待审核评论：0", exact=True)).to_be_visible()
    expect(overview.get_by_text("待执行定时发布：1", exact=True)).to_be_visible()
    expect(overview.get_by_role("list", name="最近定时发布")).to_contain_text("测试日记")
    expect(overview.get_by_role("row", name="博客 1 1")).to_be_visible()
    assert page.evaluate("document.documentElement.scrollWidth === innerWidth")
    page.route("**/api/v1/admin/overview", lambda route: route.fulfill(status=503, body="{}"))
    overview.get_by_role("button", name="刷新工作台").click()
    expect(overview.get_by_role("alert")).to_contain_text("没有显示旧数据")
    expect(overview.get_by_text("待审核评论：0", exact=True)).to_have_count(0)
    page.unroute("**/api/v1/admin/overview")
    overview.get_by_role("button", name="刷新工作台").click()
    expect(overview.get_by_text("待审核评论：0", exact=True)).to_be_visible()
    page.get_by_role("button", name="博客", exact=True).click()
    page.get_by_role("button", name="测试日记 browser-journal").click()
    expect(planner.get_by_role("button", name="取消计划")).to_be_visible()
    planner.get_by_role("button",name="取消计划").click()
    expect(planner.get_by_role("status")).to_contain_text("已取消定时发布")
    page.set_viewport_size({"width": 390, "height": 844})
    assert page.evaluate("document.documentElement.scrollWidth === innerWidth")
    page.get_by_role("button", name="下架", exact=True).click()
    page.get_by_role("button", name="确认", exact=True).click()
    expect(page.locator(".admin > [role=status]")).to_contain_text("已撤下")
    assert page.request.get(detail).status == 404
    page.get_by_role("button", name="删除", exact=True).click()
    page.get_by_role("button", name="确认", exact=True).click()
    expect(page.locator(".admin > [role=status]")).to_contain_text("已删除")
    page.get_by_role("button", name="退出登录").click()
    expect(page.get_by_role("button", name="登录", exact=True)).to_be_visible()
    assert not errors, errors
    print("管理端生产静态包：登录→预览→存草稿→刷新→发布→工作台真数据→访客审核→媒体上传与预览→恢复历史→计划与取消→手机下架→删除→退出，通过。")
    context.close()


if __name__ == "__main__":
    run()
