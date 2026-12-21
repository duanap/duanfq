"""一个真实 SQLite、四类公开快照、一个 Astro 输出和实际浏览器的组合回归。"""
from functools import partial
from hashlib import sha256
from http.server import ThreadingHTTPServer
import os
from pathlib import Path
import re
import runpy
import subprocess
import sys
from tempfile import TemporaryDirectory
from threading import Thread

from playwright.sync_api import expect, sync_playwright

ROOT=Path(__file__).resolve().parents[1]
NODE=os.environ.get("PORTAL_TEST_NODE","node")
sys.path.insert(0,str(ROOT/"scripts"))
from lifecycle_publish import stage_migration,build_candidate
from blog_publish import PublishError

BRIDGE=runpy.run_path(str(ROOT/"tests/live-interactions-e2e.py"))
SCRIPT="""
import {DatabaseSync} from 'node:sqlite';
import {openStore} from './apps/api/src/db.ts';
import {hashPassword} from './apps/api/src/auth.ts';
const path=process.env.LIFECYCLE_DB,phase=process.argv[1];
const store=openStore(path),instant=Date.now();
try{
 if(phase==='init'){
   store.createFirstAdmin('local-owner',await hashPassword('isolated-combined-test-password'));
 }else if(phase==='publish'){
   const create=(kind,slug,title,markdown)=>{
     const v=store.createDraft({kind,slug,title,markdown},1,instant);
     store.publish(v.id,v.revision,1,instant);return v;
   };
   create('post','combo-blog','组合验收博客','## 联合发布\\n\\n同一数据库构建前台。');
   const text='---\\n'+JSON.stringify({date:'2026-12-22',tags:['组合验收'],photos:['scene0'],cover:'scene0'})+'\\n---\\n组合候选朋友圈正文';
   create('moment','combo-moment','组合验收动态',text);
   const read=new DatabaseSync(path,{readOnly:true});
   try{
     for(const [kind,where,title] of [['project','polytour','组合验收作品'],['project-changelog','polytour-%','组合验收更新']]){
       const row=read.prepare('SELECT id,slug,markdown,revision FROM documents WHERE kind=? AND slug LIKE ? ORDER BY id LIMIT 1').get(kind,where);
       if(!row)throw new Error('迁移缺少作品或独立日志');
       const metadata=JSON.parse(row.markdown); if(kind==="project")metadata.name="Combined Work Test";
       const next=store.updateDraft(row.id,row.revision,{slug:row.slug,title,markdown:JSON.stringify(metadata)},1,instant);
       store.publish(next.id,next.revision,1,instant);
     }
   }finally{read.close();}
   store.createDraft({kind:'post',slug:'never-ship-private-draft',title:'不进入静态包的草稿',markdown:'## 仅后台\\n\\nprivate-draft-sentinel-930'},1,instant);
   const initial=store.siteSettings.draft();
   const settings=structuredClone(initial.settings);
   settings.shortName='跨模块真实预演';settings.home.featuredWorks=['hearts','polytour'];settings.home.updates=2;
   settings.rss=true;settings.profile.contactUrl='https://unpublished.example.test/private';
   const edited=store.siteSettings.change(initial.revision,settings,1,instant);
   store.siteSettings.publish(edited.revision,1,instant);
 }else{
   const fixture=new DatabaseSync(path,{readOnly:true});
   try{
     const row=fixture.prepare("SELECT id,slug,revision FROM documents WHERE slug='combo-blog'").get();
     const changed=store.updateDraft(row.id,row.revision,{slug:row.slug,title:'无正文坏记录',markdown:'## 只有标题'},1,instant);
     store.publish(changed.id,changed.revision,1,instant);
   }finally{fixture.close();}
 }
}finally{store.close();}
"""


def tree_digest(root):
    return {p.relative_to(root).as_posix():sha256(p.read_bytes()).hexdigest() for p in root.rglob("*") if p.is_file()}


def browse(database,out,temp):
    api_port=BRIDGE["open_port"]()
    bridge=BRIDGE["Bridge"]
    api_log=temp/"api.log"
    with ThreadingHTTPServer(("127.0.0.1",0),partial(bridge,port=api_port,directory=out)) as server,api_log.open("w",encoding="utf-8") as log:
        base=f"http://127.0.0.1:{server.server_port}"
        params={**os.environ,"PORTAL_DATABASE":str(database),"PORTAL_PORT":str(api_port),"PORTAL_ORIGIN":base}
        proc=subprocess.Popen([NODE,"src/server.ts"],cwd=ROOT/"apps/api",env=params,stdout=log,stderr=log)
        thread=Thread(target=server.serve_forever,daemon=True)
        thread.start()
        try:
            BRIDGE["ready"](api_port,proc,api_log)
            with sync_playwright() as pw:
                browser=pw.chromium.launch(args=["--mute-audio"])
                context=browser.new_context(viewport={"width":1440,"height":900},locale="zh-CN")
                try:
                    page=context.new_page()
                    errors=[];page.on("pageerror",lambda error:errors.append(str(error)))
                    page.goto(base+"/")
                    expect(page.locator(".brand b")).to_have_text("跨模块真实预演")
                    expect(page.locator("#projects .row").first).to_contain_text("Hearts")
                    expect(page.locator("#projects .row").last).to_contain_text("Combined Work Test")
                    expect(page.locator("#updates .row")).to_have_count(2)
                    expect(page.locator(".moment .post")).to_contain_text("组合候选朋友圈正文")
                    like=page.locator('#like[data-action="love:combo-moment"]')
                    expect(like).to_have_text("0")
                    like.click();expect(like).to_have_text("1")
                    page.locator("#projects .row").last.click()
                    expect(page).to_have_url(re.compile(r"/works/polytour/$"))
                    expect(page.get_by_role("heading",name="Combined Work Test 组合验收作品",exact=True)).to_be_visible()
                    page.set_viewport_size({"width":390,"height":844})
                    page.goto(base+"/blog/combo-blog/")
                    expect(page.get_by_role("heading",name="组合验收博客",exact=True)).to_be_visible()
                    assert page.evaluate("document.documentElement.scrollWidth===innerWidth")
                    assert context.request.get(base+"/blog/never-ship-private-draft/").status==404
                    assert context.request.get(base+"/rss.xml").status==200
                    assert not errors,errors
                finally:
                    context.close();browser.close()
        finally:
            server.shutdown();thread.join(timeout=5)
            if proc.poll() is None:
                proc.terminate();proc.wait(timeout=8)


def main():
    scratch=ROOT/"test-results"
    scratch.mkdir(exist_ok=True)
    with TemporaryDirectory(prefix="portal-lifecycle-e2e-",dir=scratch) as directory:
        temp=Path(directory);source=temp/"seed.sqlite";database=temp/"migrated.sqlite"
        def write(phase,path):
            subprocess.run([NODE,"--input-type=module","-e",SCRIPT,phase],cwd=ROOT,env={**os.environ,"LIFECYCLE_DB":str(path)},check=True)
        write("init",source)
        before=sha256(source.read_bytes()).hexdigest()
        migrated=stage_migration(source,database)
        assert sha256(source.read_bytes()).hexdigest()==before
        assert set(migrated)=={"blog","moments","works"}
        try:
            build_candidate(database,temp/"must-not-write",node=NODE)
        except PublishError:
            pass
        else:
            raise AssertionError("未发布设置不应被悄悄带入联合候选")
        write("publish",database)
        out=temp/"public"
        actual=build_candidate(database,out,node=NODE,live=True)
        assert len(actual["sha256"])==4
        for file in out.rglob("*"):
            if file.suffix in {".js",".mjs",".html",".xml",".json"}:
                body=file.read_bytes()
                assert b"private-draft-sentinel-930" not in body,file
                assert b"unpublished.example.test" not in body,file
        browse(database,out,temp)
        previous=tree_digest(out)
        write("bad",database)
        try:
            build_candidate(database,temp/"blocked",node=NODE)
        except PublishError:
            pass
        else:
            raise AssertionError("不合法博客应拦截联合构建")
        assert not (temp/"blocked").exists()
        assert previous==tree_digest(out)
        print("同一 SQLite 的博客/朋友圈/作品日志/站点设置联合构建、真实浏览器联动及失败保留旧候选，通过。")


if __name__=="__main__":
    main()
