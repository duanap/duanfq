"""隔离运行生产页面和同源 API；不访问正式站或第三方。"""
from functools import partial
from http.client import HTTPConnection
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from subprocess import DEVNULL, Popen, run
from urllib.request import urlopen
import os
import socket
import tempfile
import threading
import time

from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[1]
NODE = os.environ.get("PORTAL_TEST_NODE", "node")
PASSWORD = "local-public-interaction-fixture"
SEED = """
import { openStore } from './apps/api/src/db.ts';
import { hashPassword } from './apps/api/src/auth.ts';
const store = openStore(process.env.PORTAL_DATABASE);
try {
  const now = Date.now();
  const owner = store.createFirstAdmin('local-owner',await hashPassword('local-public-interaction-fixture'));
  for (const [kind,slug] of [['moment','m1'],['post','home-design']]) {
    const doc=store.createDraft({kind,slug,title:'临时页面数据',markdown:'临时文本'},owner,now);
    store.publish(doc.id,doc.revision,owner,now);
  }
  store.interactions.configure('friends',true,owner,now);
} finally {store.close();}
"""


def open_port():
    with socket.socket() as value:
        value.bind(("127.0.0.1",0))
        return value.getsockname()[1]


class Bridge(SimpleHTTPRequestHandler):
    def __init__(self,*args,port,**kwargs):
        self.port=port
        super().__init__(*args,**kwargs)
    def log_message(self,*_):
        return
    def do_GET(self):
        if self.path.startswith("/api/v1/"):
            self.proxy()
        else:
            super().do_GET()
    def do_POST(self):
        self.proxy()
    def do_PUT(self):
        self.proxy()
    def proxy(self):
        if not self.path.startswith("/api/v1/"):
            self.send_error(404)
            return
        size=int(self.headers.get("Content-Length","0"))
        if size>100000:
            self.send_error(413)
            return
        content=self.rfile.read(size) if size else None
        headers={key:self.headers[key] for key in (
            "Content-Type","Origin","Cookie","Accept","X-CSRF-Token"
        ) if key in self.headers}
        forward=HTTPConnection("127.0.0.1",self.port,timeout=4)
        try:
            forward.request(self.command,self.path,body=content,headers=headers)
            result=forward.getresponse()
            body=result.read()
            self.send_response(result.status)
            for key,value in result.getheaders():
                if key.lower() not in {"connection","date","server","transfer-encoding","content-length","keep-alive"}:
                    self.send_header(key,value)
            self.send_header("Content-Length",str(len(body)))
            self.end_headers()
            self.wfile.write(body)
        finally:
            forward.close()


def ready(port,process,error_log):
    deadline=time.monotonic()+12
    while time.monotonic()<deadline:
        if process.poll() is not None:
            raise RuntimeError(error_log.read_text(errors="replace"))
        try:
            with urlopen(f"http://127.0.0.1:{port}/health",timeout=1) as response:
                if response.status==200:return
        except OSError:
            time.sleep(0.15)
    raise RuntimeError("隔离 API 未就绪")


def browser_flow(port):
    origin=f"http://127.0.0.1:{port}"
    moment=origin+"/activity/moments/"
    reactions=origin+"/api/v1/reactions/moment/m1"
    comments=origin+"/api/v1/comments/moment/m1"
    errors=[]
    with sync_playwright() as pw:
        browser=pw.chromium.launch(args=["--mute-audio"])
        visitor=browser.new_context(viewport={"width":1440,"height":900},locale="zh-CN")
        staff=browser.new_context()
        try:
            page=visitor.new_page()
            page.set_default_timeout(8000)
            page.on("pageerror",lambda value:errors.append(str(value)))
            page.goto(moment)
            button=page.locator('[data-action="love:m1"]')
            expect(button).to_have_text("0")
            button.click()
            expect(button).to_have_text("1")
            assert visitor.request.get(reactions).json()["data"]=={"count":1,"active":True}
            assert staff.request.get(reactions).json()["data"]=={"count":1,"active":False}
            page.reload()
            expect(button).to_have_text("1")
            button.click()
            expect(button).to_have_text("0")
            page.locator('[data-action="reply:m1"]').click()
            panel=page.locator("#reply-m1")
            panel.get_by_label("昵称").fill("本地访客")
            panel.get_by_label("评论",exact=True).fill("真的待审评论")
            panel.get_by_label("联系方式",exact=False).fill("test@example.test")
            panel.get_by_role("button",name="发送",exact=True).click()
            expect(panel.get_by_role("status")).to_contain_text("审核通过后公开")
            assert visitor.request.get(comments).json()["data"]==[]
            login=staff.request.post(origin+"/api/v1/admin/login",headers={"Origin":origin},data={"username":"local-owner","password":PASSWORD})
            assert login.status==200,login.text()
            auth={"Origin":origin,"X-CSRF-Token":login.json()["data"]["csrf"]}
            item=staff.request.get(origin+"/api/v1/admin/interactions/comments").json()["data"][0]
            approve=staff.request.put(origin+f"/api/v1/admin/interactions/comments/{item['id']}",headers=auth,data={"state":"approved"})
            assert approve.status==204,approve.text()
            page.reload(); page.locator('[data-action="reply:m1"]').click()
            expect(panel.get_by_text("真的待审评论",exact=True)).to_be_visible()
            assert "test@example.test" not in panel.inner_text()

            page.goto(origin+"/blog/home-design/")
            article=page.locator(".live-blog-comments")
            expect(article.get_by_role("heading",name="评论",exact=True)).to_be_visible()
            article.get_by_label("昵称").fill("文章读者")
            article.get_by_label("评论",exact=True).fill("博客也可评论")
            article.get_by_role("button",name="发送",exact=True).click()
            expect(article.get_by_role("status")).to_contain_text("审核通过后公开")

            page.set_viewport_size({"width":390,"height":844})
            page.goto(origin+"/links/")
            page.locator('[data-action="friend"]').last.click()
            box=page.get_by_role("dialog")
            box.get_by_label("网站名称").fill("本地验收站")
            box.get_by_label("网站地址").fill("https://example.test/")
            box.get_by_label("网站简介").fill("合成测试")
            box.get_by_role("button",name="提交申请").click()
            expect(box.get_by_role("status")).to_contain_text("等待审核")
            assert visitor.request.get(origin+"/api/v1/friends").json()["data"]==[]
            friend=staff.request.get(origin+"/api/v1/admin/interactions/friends").json()["data"]
            assert len(friend)==1
            reviewed=staff.request.put(origin+f"/api/v1/admin/interactions/friends/{friend[0]['id']}",headers=auth,data={"state":"approved"})
            assert reviewed.status==204,reviewed.text()
            page.reload()
            listing=page.get_by_role("link",name="本地验收站 合成测试")
            expect(listing).to_have_attribute("href","https://example.test/")
            assert not errors, errors
            print("静态前台 + 真 SQLite/API：点赞、刷新状态、撤销、动态评论审核、博客评论、390px 友链申请，通过。")
        finally:
            staff.close();visitor.close();browser.close()


def main():
    output=Path(os.environ.get("PORTAL_LIVE_E2E_DIST",ROOT/"test-results/live-dist")).resolve()
    assert (output/"index.html").is_file(), "请先构建开启 PUBLIC_PORTAL_INTERACTIONS=1 的静态候选"
    ports=(open_port(),open_port())
    assert ports[0]!=ports[1],"隔离端口冲突"
    with tempfile.TemporaryDirectory(prefix="portal-live-test-") as folder:
        home=Path(folder)
        env={**os.environ,"PORTAL_DATABASE":str(home/"tmp.sqlite"),"PORTAL_PORT":str(ports[0]),"PORTAL_ORIGIN":f"http://127.0.0.1:{ports[1]}"}
        run([NODE,"--input-type=module","-e",SEED],cwd=ROOT,env=env,check=True,stderr=DEVNULL)
        api_log=home/"api.log"
        with api_log.open("w",encoding="utf-8") as log, ThreadingHTTPServer(("127.0.0.1",ports[1]),partial(Bridge,port=ports[0],directory=output)) as server:
            app=Popen([NODE,"src/server.ts"],cwd=ROOT/"apps/api",env=env,stdout=log,stderr=log)
            worker=threading.Thread(target=server.serve_forever,daemon=True)
            worker.start()
            try:
                ready(ports[0],app,api_log)
                browser_flow(ports[1])
            finally:
                server.shutdown()
                worker.join(timeout=5)
                if app.poll() is None:
                    app.terminate()
                    app.wait(timeout=8)


if __name__=="__main__":
    main()
