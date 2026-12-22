"""严格 Astro Preview 消费真实本机 PostgreSQL 投影的搜索与筛选验收。"""
from argparse import ArgumentParser
from contextlib import contextmanager
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory
from threading import Thread
from urllib.parse import parse_qs, urlencode, urlsplit
from uuid import uuid4

from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "scripts"))
from rehearse_web_staging import CLEAN_ENV, STAGE_FIXTURE, build, validated_projection

POST_ID, MOMENT_ID = 7600011, 7600012
SLUG, TITLE, BODY = STAGE_FIXTURE[POST_ID][1:]
MOMENT = STAGE_FIXTURE[MOMENT_ID][1]
CATEGORY = "随笔"
TAG = "隔离验收"
BLOG = "/activity/blog/"
DETAIL = f"/blog/{SLUG}/"
PG = """
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
const { PGlite } = await import(pathToFileURL(process.argv[2]).href);
const db = await PGlite.create();
const fixtures = JSON.parse(process.argv[3]);
try {
  await db.exec('CREATE SCHEMA portal_migration_v1; SET search_path=portal_migration_v1,pg_catalog');
  for (const file of [
    'scripts/pg-migration/postgres-v1.sql', 'scripts/edge-lab/portal-public-read-rehearsal.sql'
  ]) await db.exec(await readFile(file, 'utf8'));
  for (const row of fixtures) {
    await db.query(
      'INSERT INTO documents(id,kind,slug,title,markdown,updated_at) VALUES ($1,$2,$3,$4,$5,$6)', row);
  }
  const project = async () => (await db.query(
    "SELECT * FROM public.portal_public_content_read_v1('post',NULL,10,0) UNION ALL " +
    "SELECT * FROM public.portal_public_content_read_v1('moment',NULL,10,0)"
  )).rows;
  const draft = await project();
  await db.exec('INSERT INTO published SELECT id,kind,slug,title,markdown,revision,updated_at FROM documents');
  const published = await project();
  await db.query("DELETE FROM published WHERE kind='post' AND document_id=$1", [fixtures[0][0]]);
  const withdrawn = await project();
  console.log(JSON.stringify([draft, published, withdrawn]));
} finally {
  await db.close();
}
"""


def projections(node, module):
    stamps = 1797926400000
    fixtures = [[key, *STAGE_FIXTURE[key], stamps] for key in (POST_ID, MOMENT_ID)]
    env = {k: v for k, v in os.environ.items() if k.upper() in CLEAN_ENV}
    out = subprocess.run(
        [str(node), "--input-type=module", "-", str(module), json.dumps(fixtures)],
        cwd=ROOT, env=env, input=PG, capture_output=True, encoding="utf-8", check=True, timeout=30,
    )
    draft, published, withdrawn = json.loads(out.stdout)
    assert not draft
    assert {int(row["id"]) for row in published} == {POST_ID, MOMENT_ID}
    assert [int(row["id"]) for row in withdrawn] == [MOMENT_ID]
    return published, withdrawn


class StaticHandler(SimpleHTTPRequestHandler):
    def log_message(self, *_args):
        pass


@contextmanager
def website(root):
    server = ThreadingHTTPServer(("127.0.0.1", 0), partial(StaticHandler, directory=str(root)))
    thread = Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        yield f"http://127.0.0.1:{server.server_port}"
    finally:
        server.shutdown()
        thread.join()
        server.server_close()


def browser_review(browser, origin, published):
    context = browser.new_context(viewport={"width": 1440, "height": 900}, locale="zh-CN")
    errors = []
    try:
        context.route("**/*", lambda route: (
            route.continue_() if route.request.url.startswith(origin + "/") else route.abort()
        ))
        page = context.new_page()
        page.set_default_timeout(7000)
        page.on("pageerror", lambda err: errors.append(str(err)))
        assert page.goto(origin + BLOG).status == 200
        post = page.locator(f'.postList .postCard[href="{DETAIL}"]')
        category = page.locator(".stream .lineTabs").get_by_role("link", name=CATEGORY, exact=True)
        if published:
            expect(post).to_have_count(1)
            expect(post).to_contain_text(TITLE)
            category.click()
            assert parse_qs(urlsplit(page.url).query) == {"category": [CATEGORY]}
            expect(category).to_have_attribute("aria-current", "page")
            expect(post).to_be_visible()
            page.goto(origin + BLOG + "?" + urlencode({"category": "设计"}))
            expect(post).to_have_count(0)

            assert page.goto(origin + DETAIL).status == 200
            expect(page.get_by_role("heading", name=TITLE)).to_be_visible()
            expect(page.locator("article.paper .copy")).to_contain_text(BODY)
            expect(page.locator("article.paper .metadata")).to_contain_text(CATEGORY)
            page.locator(".articleTags").get_by_role("link", name="# " + TAG, exact=True).click()
            assert parse_qs(urlsplit(page.url).query) == {"tag": [TAG]}
            expect(post).to_be_visible()
            page.goto(origin + BLOG + "?" + urlencode({"tag": "不匹配"}))
            expect(post).to_have_count(0)
        else:
            expect(post).to_have_count(0)
            expect(category).to_have_count(0)
            for name, value in (("category", CATEGORY), ("tag", TAG)):
                assert page.goto(origin + BLOG + "?" + urlencode({name: value})).status == 200
                expect(post).to_have_count(0)
                expect(page.locator(".postList")).to_contain_text("没有符合条件的内容")
            assert page.request.get(origin + DETAIL).status == 404
        assert page.request.get(origin + f"/activity/moments/{MOMENT}/").status == 200

        page.goto(origin + "/")
        page.get_by_role("button", name="搜索", exact=True).click()
        search = page.get_by_role("searchbox")
        results = page.locator("#results")
        found = results.get_by_role("link", name=TITLE, exact=True)
        for query in (TITLE, BODY):
            search.fill(query)
            if published:
                expect(found).to_have_attribute("href", DETAIL)
            else:
                expect(found).to_have_count(0)
                expect(results).to_contain_text("没有找到相关内容")
        search.fill(TAG)
        expect(results.get_by_role("link", name="Synthetic moment body v1.", exact=True)).to_be_visible()
        expect(found).to_have_count(1 if published else 0)
        assert not errors, errors
    finally:
        context.close()


def main():
    cli = ArgumentParser(description=__doc__)
    cli.add_argument("--node", type=Path, required=True)
    cli.add_argument("--pglite", type=Path, required=True)
    args = cli.parse_args()
    node = args.node.resolve(strict=True)
    module = args.pglite.resolve(strict=True)
    source = subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=ROOT, text=True).strip()
    scratch = ROOT / "test-results"
    scratch.mkdir(exist_ok=True)
    with TemporaryDirectory(prefix="portal-search-" + uuid4().hex[:7] + "-", dir=scratch) as temp:
        root = Path(temp)
        raw = root / "projection.json"
        options = zip(("both", "blog-withdrawn"), projections(node, module), ("public", "withdrawn"))
        with sync_playwright() as runner:
            browser = runner.chromium.launch(args=["--mute-audio"])
            try:
                for state, rows, label in options:
                    print(f"Build and verify {state}", flush=True)
                    raw.write_text(json.dumps(rows), encoding="utf-8")
                    released = validated_projection(raw, state=state)
                    site = root / label
                    job = build(None, site, node=str(node), mode="preview", release_id="local-search-" + label,
                                source_commit=source, live=False, include_media=True,
                                imgbed_origin=None, released=released)
                    assert job["manifest"]["sourceCommit"] == source
                    with website(site) as origin:
                        browser_review(browser, origin, state == "both")
                print("Strict Astro Preview: live search, tag and category follow the public projection (2/2).")
            finally:
                browser.close()


if __name__ == "__main__":
    main()
