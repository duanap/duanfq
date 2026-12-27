"""从真实后台 SQLite 读已公开修订，构建并以 Chromium 复验作品链路。"""
from contextlib import closing, contextmanager
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
import hashlib
from html import unescape
import json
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
import works_publish as works

SEED = r"""
import { pathToFileURL } from 'node:url';
const { openStore } = await import(pathToFileURL(process.env.WORKS_FIXTURE_STORE).href);
const db = openStore(process.env.WORKS_FIXTURE_DB);
try {
  const mode=process.env.WORKS_FIXTURE_MODE;
  const now = Date.UTC(2026, 11, 21);
  const id = 1;
  const project = slug => db.publicDetail('project',slug);
  const log=slug=>db.publicDetail('project-changelog',slug);
  if(mode==='initial'){
    db.createFirstAdmin('works-test-owner','works-fixture-no-login');
    db.createDraft({kind:'project',slug:'private-only',title:'不得进入公开快照的草稿',markdown:'测试草稿'},id,now);
  } else if(mode==='edit'){
    const p=project('polytour');
    const meta=JSON.parse(p.markdown);
    meta.listLabel='新的卡片说明 <em>字面标签</em>';
    meta.parameters=[{label:'可编辑参数',values:['保留轻量','双人模式']}];
    meta.seoDescription='作品隔离快照摘要';
    const changed=db.updateDraft(p.id,p.revision,{slug:p.slug,title:'Polytour 本地验收 <b>字面字</b>',markdown:JSON.stringify(meta)},id,now);
    db.publish(changed.id,changed.revision,id,now);
    const original=log('polytour-update-1');
    const edit=JSON.parse(original.markdown);
    edit.description='编辑后的原日志摘要';
    edit.formal=true;
    edit.date='2026-12-20';
    edit.version='v0.13-demo';
    edit.markdown='## 详细更新\n\n**安全加粗**，但 <em>不当标签</em>。';
    const modified=db.updateDraft(original.id,original.revision,{slug:original.slug,title:'已有日志安全编辑',markdown:JSON.stringify(edit)},id,now);
    db.publish(modified.id,modified.revision,id,now);
    const following=db.createDraft({kind:'project-changelog',slug:'polytour-browser-pilot',title:'新的顶部更新日志',markdown:JSON.stringify({
      project:'polytour',version:null,date:null,description:'稳定标识定位测试',markdown:'',type:'改进',
      homeOrder:1,formal:false,releaseUrl:null,sort:1,legacyNumber:null
    })},id,now);
    db.publish(following.id,following.revision,id,now);
    db.createDraft({kind:'project-changelog',slug:'private-changelog',title:'不得进入首页的日志草稿',markdown:JSON.stringify(edit)},id,now);
  } else if(mode==='withdraw'){
    const p=project('hearts');
    db.withdraw(p.id,p.revision,id,now);
    const l=log('polytour-update-1');
    db.withdraw(l.id,l.revision,id,now);
  } else if(mode==='invalid'){
    const p=project('polytour');
    const meta=JSON.parse(p.markdown);
    meta.online='javascript:unsupported';
    const changed=db.updateDraft(p.id,p.revision,{slug:p.slug,title:p.title,markdown:JSON.stringify(meta)},id,now);
    db.publish(changed.id,changed.revision,id,now);
  }
} finally { db.close(); }
"""


class Quiet(SimpleHTTPRequestHandler):
    def log_message(self, *_):
        pass


@contextmanager
def serve(directory):
    server = ThreadingHTTPServer(("127.0.0.1", 0), partial(Quiet, directory=str(directory)))
    worker = Thread(target=server.serve_forever, daemon=True)
    worker.start()
    try:
        yield f"http://127.0.0.1:{server.server_address[1]}"
    finally:
        server.shutdown()
        worker.join()
        server.server_close()


def tree(folder):
    return {p.relative_to(folder).as_posix(): hashlib.sha256(p.read_bytes()).hexdigest()
            for p in folder.rglob("*") if p.is_file()}


def assert_public_text(directory, *, present=(), absent=()):
    public_files={}
    for f in directory.rglob("*"):
        if f.is_file() and f.suffix in (".html",".xml",".js",".mjs",".json"):
            raw=f.read_text(encoding="utf-8")
            content=re.sub(r"\\u([0-9a-fA-F]{4})",lambda m:chr(int(m.group(1),16)),raw)
            public_files[f.relative_to(directory).as_posix()]=unescape(content)
    assert public_files
    for witness in present:
        assert any(witness in rendered for rendered in public_files.values()), f"公开候选找不到正例：{witness}"
    for witness in absent:
        leaks=[path for path, rendered in public_files.items() if witness in rendered]
        assert not leaks, f"撤下或替换的旧作者文本仍在公开产物：{witness} {leaks}"


def assert_legacy_html(before, after):
    def read(directory):
        files = {}
        for p in directory.rglob("*"):
            if p.is_file() and p.suffix in (".html", ".xml"):
                html = p.read_text(encoding="utf-8")
                files[p.relative_to(directory).as_posix()] = re.sub(
                    r'(/_astro/[^"/]+)\.[-\w]+\.(js|css)', r'\1.HASH.\2', html
                )
        return files
    old, new = read(before), read(after)
    assert old.keys() == new.keys()
    differences = [n for n in new if new[n] != old[n]]
    assert not differences, f"无快照默认输出不能变：{differences}"
    return len(old)


def seed(db, mode):
    env = {**os.environ, "WORKS_FIXTURE_DB": str(db), "WORKS_FIXTURE_MODE": mode,
           "WORKS_FIXTURE_STORE": str(ROOT / "apps/api/src/db.ts")}
    subprocess.run([NODE, "--input-type=module", "-e", SEED], env=env, cwd=ROOT, check=True)


def fail(fn, phrase):
    try:
        fn()
    except works.PublishError as exc:
        assert phrase in str(exc), str(exc)
    else:
        raise AssertionError("错误候选不能视为发布成功")


def browser_check(directory, *, changed=False, withdrawn=False):
    with serve(directory) as base, sync_playwright() as driver:
        browser = driver.chromium.launch(args=["--mute-audio"])
        try:
            page = browser.new_page(viewport={"width": 1440, "height": 900}, locale="zh-CN")
            page.set_default_timeout(6000)
            errors = []
            page.on("pageerror", lambda error: errors.append(str(error)))
            page.route("**/*", lambda route: route.continue_() if route.request.url.startswith(base) else route.abort())
            page.goto(base + "/works/")
            expect(page.locator(".work")).to_have_count(3 if withdrawn else 4)
            assert page.locator(".work h1").count()==0
            cards = page.locator(".work b").all_text_contents()
            if not changed and not withdrawn:
                author = json.loads((ROOT/"src/content/projects.json").read_text(encoding="utf-8"))
                assert cards == [p["translatedName"] for p in author[:4]], cards
            page.get_by_role("link", name="Windows 工具").click()
            expect(page.locator(".work")).to_have_count(2)
            page.get_by_role("link", name="游戏").click()
            expect(page.locator(".work")).to_have_count(1 if withdrawn else 2)
            if not changed:
                page.goto(base + "/works/polytour/?release=1")
                expect(page.locator("#rel1")).to_have_attribute("open", "")
                expect(page.locator(".thumbs button")).to_have_count(4)
                page.get_by_role("button",name="查看插画 2").click()
                expect(page.locator(".mainPic img")).to_have_attribute("data-art","scene2")
                page.get_by_role("button", name="放大插画").click()
                expect(page.locator("dialog")).to_be_visible()
                page.keyboard.press("Escape")
                expect(page.locator("dialog")).not_to_be_visible()
                assert not errors, errors
                return
            page.goto(base + "/")
            if withdrawn:
                expect(page.locator('[data-go="work:hearts"]')).to_have_count(0)
            page.locator('[data-go="worklog:polytour:polytour-browser-pilot"]').click()
            expect(page).to_have_url(base + "/works/polytour/?release=polytour-browser-pilot")
            expect(page.locator("#rel-polytour-browser-pilot")).to_have_attribute("open","")
            expect(page.locator("#view h1")).to_contain_text("Polytour 本地验收 <b>字面字</b>")
            expect(page.locator("#view h1 b")).to_have_count(0)
            expect(page.get_by_text("可编辑参数")).to_be_visible()
            page.reload()
            expect(page.locator('meta[name="description"]')).to_have_attribute("content","作品隔离快照摘要")
            expect(page.locator("#rel-polytour-browser-pilot")).to_have_attribute("open","")
            if not withdrawn:
                page.goto(base + "/works/polytour/?release=1")
                expect(page.locator("#rel1")).to_have_attribute("open","")
                expect(page.locator("#rel1 strong")).to_have_text("安全加粗")
                expect(page.locator("#rel1")).to_contain_text("<em>不当标签</em>")
                expect(page.locator("#rel1 em")).to_have_count(0)
            else:
                expect(page.locator("#rel1")).to_have_count(0)
            page.set_viewport_size({"width":390,"height":844})
            page.goto(base + "/works/")
            expect(page.locator(".work")).to_have_count(3 if withdrawn else 4)
            assert page.locator(".two").evaluate("el => getComputedStyle(el).gridTemplateColumns.split(' ').length") == 1
            page.goto(base + "/works/polytour/?release=polytour-browser-pilot")
            assert page.evaluate("document.documentElement.scrollWidth === innerWidth")
            expect(page.locator(".mainPic img")).to_be_visible()
            assert not errors, errors
        finally:
            browser.close()


def main():
    baseline = ROOT / "test-results/works-native-before"
    assert baseline.is_dir(), "需要先保留真实原样 Astro 构建 test-results/works-native-before"
    (ROOT / "test-results").mkdir(exist_ok=True)
    with TemporaryDirectory(prefix="portal-works-review-", dir=ROOT / "test-results") as scratch:
        area = Path(scratch)
        inherited = {key: val for key,val in os.environ.items() if not key.startswith("PORTAL_") or key=="PORTAL_TEST_NODE"}
        standalone = area / "native"
        astro = ROOT / "node_modules/astro/bin/astro.mjs"
        if not astro.is_file():
            package = ROOT / "node_modules/astro"
            astro = package / json.loads((package / "package.json").read_text(encoding="utf-8"))["bin"]["astro"]
        subprocess.run([NODE,str(astro),"build","--outDir",str(standalone)],env=inherited,cwd=ROOT,check=True)
        count = assert_legacy_html(baseline,standalone)
        db, isolated = area/"src.sqlite",area/"works.sqlite"
        seed(db,"initial")
        counts=works.migrate(db,isolated)
        assert counts=={"project":6,"project-changelog":17}, counts
        assert not works.read_snapshot(db)["projects"], "源数据库只能读取"
        copy_again=area/"cloned.sqlite"
        assert works.migrate(isolated,copy_again)=={"unchanged":23}, "重复导入不能写第二份"
        found=works.read_snapshot(isolated)
        real=json.loads((ROOT/"src/content/projects.json").read_text(encoding="utf-8"))
        assert [p["slug"] for p in found["projects"]]==[p["slug"] for p in real]
        assert {p["slug"]:p["gallery"] for p in found["projects"]}=={p["slug"]:p["gallery"] for p in real}
        assert len(found["changelogs"])==17 and not any(r["date"] for r in found["changelogs"])
        native=area/"seeded"
        assert works.build_candidate(isolated,native,node=NODE)["works"]==6
        browser_check(native)
        seed(isolated,"edit")
        edited=area/"edited"
        summary=works.build_candidate(isolated,edited,node=NODE)
        assert summary["changelogs"]==18
        assert not (edited/"works/private-only").exists()
        browser_check(edited,changed=True)
        artist_polytour=next(p for p in real if p["slug"]=="polytour")
        original_polytour=artist_polytour["changelog"][0]
        artist_hearts=next(p for p in real if p["slug"]=="hearts")
        old_hearts=[artist_hearts["summary"],artist_hearts["specs"][0],*(
            witness for log in artist_hearts["changelog"] for witness in (log["title"],log["description"])
        )]
        assert_public_text(native, present=(*old_hearts,original_polytour["title"],original_polytour["description"]))
        assert_public_text(
            edited, present=(*old_hearts,"编辑后的原日志摘要"),
            absent=(original_polytour["title"],original_polytour["description"]),
        )
        old_tree=tree(edited)
        malformed=area/"invalid-blog.json"
        malformed.write_text('{"format":"invalid"}',encoding="utf-8")
        old_env=os.environ.get("PORTAL_BLOG_SNAPSHOT")
        try:
            os.environ["PORTAL_BLOG_SNAPSHOT"]=str(malformed)
            fail(lambda:works.build_candidate(isolated,area/"build-error",node=NODE),"Astro")
        finally:
            if old_env is None:
                os.environ.pop("PORTAL_BLOG_SNAPSHOT",None)
            else:
                os.environ["PORTAL_BLOG_SNAPSHOT"]=old_env
        assert not (area/"build-error").exists() and tree(edited)==old_tree
        seed(isolated,"withdraw")
        after=area/"withdrawn"
        works.build_candidate(isolated,after,node=NODE)
        assert not (after/"works/hearts").exists()
        assert "/works/hearts/" not in (after/"sitemap.xml").read_text(encoding="utf-8")
        assert not any(p["slug"]=="hearts" for p in works.read_snapshot(isolated)["projects"])
        browser_check(after,changed=True,withdrawn=True)
        assert_public_text(
            after,present=("新的顶部更新日志",),
            absent=(*old_hearts,original_polytour["title"],original_polytour["description"],"已有日志安全编辑","编辑后的原日志摘要","安全加粗"),
        )
        fail(lambda:works.migrate(isolated,area/"cannot-resurrect"),"不覆盖")
        seed(isolated,"invalid")
        fail(lambda:works.build_candidate(isolated,area/"invalid-link",node=NODE),"HTTPS")
        assert tree(edited)==old_tree
        with closing(sqlite3.connect(db)) as c:
            assert c.execute("SELECT count(*) FROM published").fetchone()[0]==0
        print(f"无快照原样 {count} 个 HTML/站点地图；6 作品/17 原日志完整迁移；真实浏览器验证作品列表、跨页稳定定位、画廊原图、下架与失败保留旧候选；公开 HTML/JS/JSON/XML 不残留已撤下或替换的原作者独有文本。")


if __name__=="__main__":
    main()
