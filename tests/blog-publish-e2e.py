"""真实后台数据、Astro 构建、回环 HTTP 和 Chromium 博客发布验收。"""
from contextlib import closing, contextmanager
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
import hashlib
import os
from pathlib import Path
import re
import sqlite3
import subprocess
import sys
from tempfile import TemporaryDirectory
from threading import Thread

from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[1]
NODE = os.environ.get("PORTAL_TEST_NODE", "node")
sys.path.insert(0, str(ROOT / "scripts"))
import blog_publish as publish

SEED = r"""
import { pathToFileURL } from 'node:url';
const { openStore } = await import(pathToFileURL(process.env.BLOG_FIXTURE_STORE).href);
const db = openStore(process.env.BLOG_FIXTURE_DB);
try {
  const now = Date.UTC(2026, 10, 18, 13, 24);
  const editor = db.createFirstAdmin('blog-test-owner', 'browser-fixture-no-login');
  const fence = String.fromCharCode(96).repeat(3);
  const post = db.createDraft({
    kind: 'post', slug: 'published-fixture', title: '博客联调 <em>标签字面值</em>',
    markdown: '---\n{"featured":true,"tags":["联调 <b>文字</b>"],"category":"开发","description":"仅发布候选用的摘要"}\n---\n\n## 第一节\n\n**加粗段落**，但 <em>原文字面值</em>。\n\n- 条目一\n- 条目二\n\n## 第二节\n\n' + fence + '\n示例 <b>代码</b>\n' + fence,
  }, editor, now);
  db.publish(post.id, post.revision, editor, now);
  db.createDraft({kind:'post',slug:'private-draft',title:'草稿哨兵文本',markdown:'独立保留的草稿哨兵'}, editor, now + 1);
} finally { db.close(); }
"""


class SilentHandler(SimpleHTTPRequestHandler):
    def log_message(self, *args):
        pass


@contextmanager
def local_http(directory):
    server = ThreadingHTTPServer(("127.0.0.1", 0), partial(SilentHandler, directory=str(directory)))
    thread = Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        yield f"http://127.0.0.1:{server.server_address[1]}"
    finally:
        server.shutdown()
        thread.join()
        server.server_close()


def tree_digest(folder):
    h = hashlib.sha256()
    for path in sorted(folder.rglob("*")):
        if path.is_file():
            h.update(path.relative_to(folder).as_posix().encode())
            h.update(path.read_bytes())
    return h.hexdigest()


def html_compare(original, current):
    def read_files(root):
        files = {}
        for path in root.rglob("*"):
            if path.is_file() and path.suffix in (".html", ".xml"):
                raw = path.read_text(encoding="utf-8")
                # 功能代码的模块哈希会变；只从 HTML 比对中排除资源指纹。
                cleaned = re.sub(r'(/_astro/[^"/]+)\.[-\w]+\.(js|css)', r'\1.HASH.\2', raw)
                files[path.relative_to(root).as_posix()] = cleaned
        return files

    prior, after = read_files(original), read_files(current)
    assert prior.keys() == after.keys(), (prior.keys() - after.keys(), after.keys() - prior.keys())
    modified = [path for path, html in prior.items() if html != after[path]]
    if modified:
        raise AssertionError(f"未指定快照时改变了静态 HTML 内容：{modified}")


def browser_test(out):
    with local_http(out) as front, sync_playwright() as playwright:
        browser = playwright.chromium.launch(args=["--mute-audio"])
        try:
            page = browser.new_page(viewport={"width": 1440, "height": 900}, locale="zh-CN")
            errors = []
            page.on("pageerror", lambda error: errors.append(str(error)))
            page.goto(front + "/")
            title = "博客联调 <em>标签字面值</em>"
            page.get_by_role("button", name=title).click()
            expect(page).to_have_url(front + "/blog/published-fixture/")
            expect(page.locator("#view h1")).to_have_text(title)
            expect(page.locator("#view h1 em")).to_have_count(0)
            expect(page.locator(".copy strong")).to_have_text("加粗段落")
            expect(page.locator(".copy em")).to_have_count(0)
            expect(page.locator(".copy")).to_contain_text("<em>原文字面值</em>")
            expect(page.locator(".copy ul li")).to_have_count(2)
            expect(page.locator(".copy pre code")).to_have_text("示例 <b>代码</b>")

            expect(page.get_by_role("button", name="第二节")).to_be_visible()
            page.reload(wait_until="networkidle")
            expect(page.locator("meta[name=description]")).to_have_attribute("content", "仅发布候选用的摘要")
            expect(page.locator("#ch1")).to_contain_text("第二节")
            assert page.request.get(front + "/blog/private-draft/").status == 404
            assert page.request.get(front + "/blog/home-design/").ok
            sitemap = page.request.get(front + "/sitemap.xml").text()
            assert "/blog/published-fixture/" in sitemap
            assert "private-draft" not in sitemap
            page.keyboard.press("Control+k")
            page.get_by_role("searchbox").fill("标签字面值")
            expect(page.locator("#results").get_by_role("link", name=title)).to_be_visible()
            expect(page.locator("#results em")).to_have_count(0)
            page.keyboard.press("Escape")
            page.goto(front + "/activity/blog/archive/")
            expect(page.get_by_role("link", name=title)).to_be_visible()
            page.goto(front + "/activity/blog/?tag=" + "联调%20%3Cb%3E文字%3C%2Fb%3E")
            expect(page.locator(".postList").get_by_role("link", name=title)).to_be_visible()
            assert not errors, errors
        finally:
            browser.close()


def run():
    basis = os.environ.get("PORTAL_BLOG_BASELINE_DIST")
    if not basis:
        raise RuntimeError("请提供 V1.6 基准目录 PORTAL_BLOG_BASELINE_DIST")
    cli = ROOT / "node_modules/astro/bin/astro.mjs"
    build_env = {**os.environ, "ASTRO_TELEMETRY_DISABLED": "1"}
    build_env.pop("PORTAL_BLOG_SNAPSHOT", None)
    (ROOT / "test-results").mkdir(exist_ok=True)
    with TemporaryDirectory(prefix="duanfq-blog-e2e-", dir=ROOT / "test-results") as home:
        base = Path(home).resolve()
        raw_db = base / "source.sqlite"
        store = os.environ.get("PORTAL_BLOG_STORE_MODULE", str(ROOT / "apps/api/src/db.ts"))
        env = {**build_env, "BLOG_FIXTURE_DB": str(raw_db), "BLOG_FIXTURE_STORE": store}
        subprocess.run([NODE, "--disable-warning=ExperimentalWarning", "--input-type=module", "-e", SEED], cwd=ROOT, env=env, check=True)
        migrated = base / "authors.sqlite"
        transition = publish.migrate_authors(raw_db, migrated)
        assert len(transition["migrated"]) == 11
        no_snapshot = base / "no-snapshot"
        subprocess.run([NODE, str(cli), "build", "--outDir", str(no_snapshot)], cwd=ROOT, env=build_env, check=True)
        html_compare(Path(basis), no_snapshot)
        good = base / "candidate-built"
        result = publish.build_candidate(migrated, good, node=NODE)
        assert result["posts"] == 12
        browser_test(good)
        previous_hash = tree_digest(good)
        with closing(sqlite3.connect(migrated)) as conn, conn:
            conn.execute("DELETE FROM published WHERE slug='home-design'")
            conn.execute("UPDATE documents SET slug='private-renamed' WHERE slug='home-design'")
        withdrawn = base / "candidate-withdrawn"
        publish.build_candidate(migrated, withdrawn, node=NODE)
        assert not (withdrawn / "blog/home-design").exists()
        assert (withdrawn / "blog/published-fixture/index.html").is_file()
        assert "private-renamed" not in (withdrawn / "sitemap.xml").read_text(encoding="utf-8")
        with closing(sqlite3.connect(migrated)) as conn, conn:
            conn.execute("UPDATE published SET markdown='## 没有正文' WHERE slug='published-fixture'")
        blocked = base / "candidate-rejected"
        try:
            publish.build_candidate(migrated, blocked, node=NODE)
        except publish.PublishError as error:
            assert "Astro 构建失败" in str(error), error
        else:
            raise AssertionError("故意缺少正文的 Astro 构建不应成功")
        assert not blocked.exists()
        assert tree_digest(good) == previous_hash
        print("真实联调通过：后台存储→只读发布快照→隔离 Astro 构建→Chromium→失败保留旧候选。")


if __name__ == "__main__":
    run()
