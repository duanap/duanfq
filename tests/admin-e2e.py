"""用隔离真实 SQLite、Fastify、React 和 Chromium 验收管理流程。"""
import os
import socket
import subprocess
import tempfile
import time
from pathlib import Path
from urllib.request import urlopen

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
    expect(page.get_by_role("status")).to_contain_text("已更新 API 发布快照")
    assert page.request.get(detail).json()["data"]["markdown"] == "第二版"
    page.get_by_role("button", name="修订历史").click()
    page.get_by_role("button", name="恢复为草稿").last.click()
    expect(page.get_by_role("status")).to_contain_text("已恢复")
    expect(page.get_by_label("Markdown 内容")).to_have_value("# 浏览器预览\n\n**第一版**")
    assert page.request.get(detail).json()["data"]["markdown"] == "第二版"
    page.set_viewport_size({"width": 390, "height": 844})
    assert page.evaluate("document.documentElement.scrollWidth === innerWidth")
    page.get_by_role("button", name="下架", exact=True).click()
    page.get_by_role("button", name="确认", exact=True).click()
    expect(page.get_by_role("status")).to_contain_text("已撤下")
    assert page.request.get(detail).status == 404
    page.get_by_role("button", name="删除", exact=True).click()
    page.get_by_role("button", name="确认", exact=True).click()
    expect(page.get_by_role("status")).to_contain_text("已删除")
    page.get_by_role("button", name="退出登录").click()
    expect(page.get_by_role("button", name="登录", exact=True)).to_be_visible()
    assert not errors, errors
    print("管理端生产静态包：登录→预览→存草稿→刷新→发布→恢复历史→手机下架→删除→退出，通过。")
    context.close()


if __name__ == "__main__":
    run()
