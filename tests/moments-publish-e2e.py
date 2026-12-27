"""真实后台、迁移 SQLite、Astro 发布、公开互动与下架，共用隔离回环服务。"""
from functools import partial
from http.server import ThreadingHTTPServer
from pathlib import Path
from subprocess import DEVNULL, Popen, run
import os
import runpy
import sys
from tempfile import TemporaryDirectory
from threading import Thread

from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[1]
NODE = os.environ.get("PORTAL_TEST_NODE","node")
PASSWORD = "moments-local-acceptance-fixture"
sys.path.insert(0,str(ROOT/"scripts"))
import moments_publish as publish

browser_helpers = runpy.run_path(str(ROOT/"tests/live-interactions-e2e.py"))
blog_helpers = runpy.run_path(str(ROOT/"tests/blog-publish-e2e.py"))
Bridge, port, ready = (browser_helpers[name] for name in ("Bridge","open_port","ready"))
html_compare, tree_digest = (blog_helpers[name] for name in ("html_compare","tree_digest"))

SEED = """
import { openStore } from './apps/api/src/db.ts';
import { hashPassword } from './apps/api/src/auth.ts';
const db=openStore(process.env.PORTAL_DATABASE);
try {
 const now=Date.UTC(2026,11,19,6,22);
 const owner=db.createFirstAdmin('local-owner',await hashPassword('moments-local-acceptance-fixture'));
 for(const [kind,slug,title,body,isPublic] of [
  ['post','combined-public','组合文章','## 浏览器实现在这里\\n\\n组合博客的公开正文',true],
  ['moment','new-moment','候选新动态','这是候选新增动态 <em>普通标签文字</em>。',true],
  ['moment','draft-private','草稿保留','不能外泄的动态草稿',false],
 ]) {
  const stamp=slug==='new-moment' ? Date.UTC(2026,9,25,6,22) : now;
  const doc=db.createDraft({kind,slug,title,markdown:body},owner,stamp);
  if(isPublic)db.publish(doc.id,doc.revision,owner,stamp);
 }
} finally{db.close();}
"""


def verify_interaction(browser, origin, migrate_db, good, output, home):
    visitor = browser.new_context(viewport={"width":1440,"height":900},locale="zh-CN")
    staff = browser.new_context()
    independent = browser.new_context()
    try:
        page = visitor.new_page()
        page.set_default_timeout(8000)
        errors = []
        page.on("pageerror",lambda error:errors.append(str(error)))
        page.goto(origin+"/")
        expect(page.locator('[data-go="moment-open:m1"]')).to_contain_text("给主页换了一片草地")
        expect(page.locator(".moment .snapshot img")).to_have_attribute("data-art","scene0")
        home_like=page.locator("#like")
        expect(home_like).to_have_text("0")
        reactions = origin+"/api/v1/reactions/moment/m1"
        home_like.click()
        expect(home_like).to_have_text("1")
        page.locator('[data-go="moment-open:m1"]').click()
        expect(page).to_have_url(origin+"/activity/moments/m1/")
        expect(page.locator(".status time")).to_have_text("2026 年 12 月 18 日")
        assert page.locator(".status .photos img").evaluate_all("nodes=>nodes.map(node=>node.dataset.art)") == ["scene0","pet-narrow"]
        expect(page.locator('#view [data-action="love:m1"]')).to_have_text("1")
        page.locator('#view [data-action="love:m1"]').click()
        expect(page.locator('#view [data-action="love:m1"]')).to_have_text("0")
        assert independent.request.get(reactions).json()["data"] == {"count":0,"active":False}
        page.locator('#view [data-action="reply:m1"]').click()
        replies=page.locator("#reply-m1")
        replies.get_by_label("昵称").fill("本机读者")
        replies.get_by_label("评论",exact=True).fill("动态迁移回归评论")
        replies.get_by_role("button",name="发送").click()
        expect(replies.get_by_role("status")).to_contain_text("审核通过后公开")
        comment_api=origin+"/api/v1/comments/moment/m1"
        assert independent.request.get(comment_api).json()["data"] == []
        login=staff.request.post(origin+"/api/v1/admin/login",headers={"Origin":origin},
                                 data={"username":"local-owner","password":PASSWORD})
        assert login.ok,login.text()
        headers={"Origin":origin,"X-CSRF-Token":login.json()["data"]["csrf"]}
        item=staff.request.get(origin+"/api/v1/admin/interactions/comments").json()["data"][0]
        reviewed=staff.request.put(origin+f"/api/v1/admin/interactions/comments/{item['id']}",headers=headers,data={"state":"approved"})
        assert reviewed.status==204,reviewed.text()
        page.reload()
        page.locator('#view [data-action="reply:m1"]').click()
        expect(replies.get_by_text("动态迁移回归评论")).to_be_visible()
        for suffix, order in [
            ("",["m1","m2","m3"]),("?page=2",["m4","m5","m6"]),("?page=3",["m7","new-moment"])
        ]:
            page.goto(origin+"/activity/moments/"+suffix)
            buttons=page.locator(".timeline [data-action^='love:']")
            expect(buttons).to_have_count(len(order))
            assert buttons.evaluate_all("items=>items.map(item=>item.dataset.action.split(':')[1])")==order
        assert page.request.get(origin+"/activity/moments/draft-private/").status==404
        assert page.request.get(origin+"/blog/combined-public/").ok
        page.goto(origin+"/activity/moments/new-moment/")
        expect(page.locator(".status p").first).to_contain_text("<em>普通标签文字</em>")
        expect(page.locator(".status p em")).to_have_count(0)
        listed=staff.request.get(origin+"/api/v1/admin/content?kind=moment").json()["data"]
        old=next(row for row in listed if row["slug"]=="m1")
        withdraw=origin+f"/api/v1/admin/content/{old['id']}/withdraw"
        prior=tree_digest(good)
        stale=staff.request.post(withdraw,headers=headers,data={"revision":old["revision"]+1})
        assert stale.status==409,stale.text()
        assert staff.request.get(reactions).ok
        assert tree_digest(good)==prior
        response=staff.request.post(withdraw,headers=headers,data={"revision":old["revision"]})
        assert response.status==204,response.text()
        assert staff.request.get(reactions).status==404
        assert staff.request.get(comment_api).status==404
        assert page.request.get(origin+"/activity/moments/m1/").ok, "静态旧包仍由测试桥提供，直至安全构建新候选"
        withdrawn=home/"withdrawn"
        result=publish.build_candidate(migrate_db,withdrawn,node=NODE,with_blog=True,live_interactions=True)
        assert result["moments"]==7
        output[0]=withdrawn
        page.goto(origin+"/")
        expect(page.locator('[data-go="moment-open:m2"]')).to_contain_text("给 Polytour")
        expect(page.locator('[data-go="moment-open:m1"]')).to_have_count(0)
        assert page.request.get(origin+"/activity/moments/m1/").status==404
        assert "/activity/moments/m1/" not in page.request.get(origin+"/sitemap.xml").text()
        old_body = "给主页换了一片草地，小狗也有了晒太阳的地方。".encode()
        for file in withdrawn.rglob("*"):
            if file.is_file() and file.suffix in (".js",".mjs",".html",".json"):
                assert old_body not in file.read_bytes(), file.name
        assert tree_digest(good)==prior
        current=tree_digest(withdrawn)
        bad=staff.request.post(origin+"/api/v1/admin/content",headers=headers,
                               data={"kind":"moment","slug":"bad-cover","title":"缺少素材的验收稿",
                                     "markdown":"---\n{\"photos\":[\"missing-test-image\"]}\n---\n测试不应发布到静态包"})
        assert bad.status==201,bad.text()
        row=bad.json()["data"]
        made_public=staff.request.post(origin+f"/api/v1/admin/content/{row['id']}/publish",
                                       headers=headers,data={"revision":row["revision"]})
        assert made_public.status==204,made_public.text()
        blocked=home/"blocked"
        try:
            publish.build_candidate(migrate_db,blocked,node=NODE,with_blog=True,live_interactions=True)
        except publish.PublishError as error:
            assert "照片" in str(error),error
        else:
            raise AssertionError("缺少照片资源的候选本应拒绝")
        assert not blocked.exists()
        assert tree_digest(withdrawn)==current
        assert page.request.get(origin+"/blog/combined-public/").ok
        assert not errors,errors
    finally:
        visitor.close()
        staff.close()
        independent.close()


def main():
    prior=os.environ.get("PORTAL_MOMENTS_BASELINE_DIST")
    if not prior:
        raise RuntimeError("请配置原组合候选已构建的基准目录 PORTAL_MOMENTS_BASELINE_DIST")
    (ROOT / "test-results").mkdir(exist_ok=True)
    with TemporaryDirectory(prefix="portal-moments-e2e-", dir=ROOT / "test-results") as root:
        home=Path(root).resolve()
        temporary=home/"author-source.sqlite"
        migrated=home/"authored.sqlite"
        unchanged=home/"no-snapshot"
        combined=home/"combined"
        ports=(port(),port())
        assert ports[0]!=ports[1]
        origin=f"http://127.0.0.1:{ports[1]}"
        env={**os.environ,"PORTAL_PORT":str(ports[0]),"PORTAL_ORIGIN":origin,"ASTRO_TELEMETRY_DISABLED":"1"}
        for parameter in ("PORTAL_MOMENTS_SNAPSHOT","PORTAL_BLOG_SNAPSHOT","PUBLIC_PORTAL_INTERACTIONS"):
            env.pop(parameter,None)
        run([NODE,"--input-type=module","-e",SEED],cwd=ROOT,env={**env,"PORTAL_DATABASE":str(temporary)},check=True,stderr=DEVNULL)
        report=publish.migrate_authors(temporary,migrated)
        assert report["migrated"]==[f"m{i}" for i in range(1,8)]
        run([NODE,str(ROOT/"node_modules/astro/bin/astro.mjs"),"build","--outDir",str(unchanged)],cwd=ROOT,env=env,check=True)
        html_compare(Path(prior),unchanged)
        result=publish.build_candidate(migrated,combined,node=NODE,with_blog=True,live_interactions=True)
        assert result["moments"]==8
        output=[combined]
        proxy=lambda *a,**k: Bridge(*a,port=ports[0],directory=output[0],**k)
        errlog=home/"api.log"
        with errlog.open("w",encoding="utf-8") as log, ThreadingHTTPServer(("127.0.0.1",ports[1]),proxy) as server:
            app=Popen([NODE,"src/server.ts"],cwd=ROOT/"apps/api",
                      env={**env,"PORTAL_DATABASE":str(migrated)},stdout=log,stderr=log)
            worker=Thread(target=server.serve_forever,daemon=True)
            worker.start()
            try:
                ready(ports[0],app,errlog)
                with sync_playwright() as pw:
                    browser=pw.chromium.launch(args=["--mute-audio"])
                    try:
                        verify_interaction(browser,origin,migrated,combined,output,home)
                    finally:
                        browser.close()
            finally:
                server.shutdown()
                worker.join(timeout=5)
                if app.poll() is None:
                    app.terminate()
                    app.wait(timeout=8)
        print("朋友圈真实验收通过：7 篇迁移、原链接与顺序、组合博客、点赞评论、旧 m1 撤回、失败保留候选。")


if __name__=="__main__":
    main()
