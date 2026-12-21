"""独立测试真实动态编辑器构建、旧值回显、原文兼容及发布编码。"""
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
from subprocess import run
from tempfile import TemporaryDirectory
from threading import Thread

from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[1]
ADMIN = ROOT / "apps/admin"
NODE = os.environ.get("PORTAL_TEST_NODE", "node")

BUILD = r"""
import { build } from 'vite';
await build({
  root:process.env.MOMENTS_FIXTURE_ROOT,
  configFile:false,
  base:'./',
  build:{outDir:'dist'},
});
"""
HTML = """<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><div id="app"></div><script type="module" src="./fixture.tsx"></script></html>"""
HARNESS = r"""
import React, { useState } from "react";
import { createRoot } from "react-dom/client";
import MomentsFields, { momentPhotoKeys, parseMomentFields, encodeMomentFields, todayMomentDate } from "../src/moments-fields";
const original = '---\n{"date":"2026-12-18","tags":["生活","摄影"],"photos":["scene0","pet-narrow"]}\n---\n\n给主页换了一片草地。';
const duplicate = '---\n{"date":"2026-12-18","date":"2026-12-19"}\n---\n\n原文留存';
const unsupported = '---\n{"futureFlag":false}\n---\n\n请保留 <b>字面值</b>';
const escaped = '---\n{"tags":["甲：\\"乙\\"","摄影"],"date":"2026-12-18"}\n---\n\n<em>纯文本</em>';
const parsed = parseMomentFields(escaped, "2026-12-21");
if (!parsed || parsed.tags[0] !== '甲："乙"' || !encodeMomentFields(parsed).includes("<em>纯文本</em>"))
 throw new Error("不能破坏含引号和标记字面量的内容");
if (parseMomentFields(duplicate) !== null || parseMomentFields(unsupported) !== null)
 throw new Error("不能静默转换重名键或未知字段");
if (todayMomentDate(new Date("2026-12-20T16:30:00Z")) !== "2026-12-21")
 throw new Error("默认日期应是 Asia/Shanghai");
function Harness(){
  const [value, setValue] = useState(original);
  const [id, setId] = useState(1);
  const [ready, setReady] = useState(false);
  const [saved, setSaved] = useState(0);
  function reset(raw:string) {setId(id+1);setValue(raw);}
  return (
    <main>
      <button onClick={()=>reset(original)}>载入原数据</button>
      <button onClick={()=>reset(unsupported)}>载入未知原文</button>
      <form onSubmit={(event)=>{event.preventDefault();setSaved(saved+1);}}>
        <MomentsFields key={id} value={value} onChange={setValue} onValidityChange={setReady} dateFallback="2026-12-21" />
        <button type="submit">保存</button>
      </form>
      <output data-testid="value">{value}</output>
      <output data-testid="ready">{String(ready)}</output>
      <output data-testid="saved">{String(saved)}</output>
      <output data-testid="photo-keys">{JSON.stringify(momentPhotoKeys)}</output>
    </main>
  );
}
createRoot(document.getElementById("app")!).render(<Harness/>);
"""


class Quiet(SimpleHTTPRequestHandler):
    def log_message(self, *_args):
        pass


def flow(page, origin):
    page.goto(origin+"/")
    encoded=page.get_by_test_id("value")
    ready=page.get_by_test_id("ready")
    saved=page.get_by_test_id("saved")
    expect(page.get_by_label("动态日期")).to_have_value("2026-12-18")
    expect(page.get_by_label("1 号标签")).to_have_value("生活")
    expect(page.get_by_label("2 号标签")).to_have_value("摄影")
    expect(page.get_by_label("照片顺序").locator("li").first).to_contain_text("scene0")
    expect(page.get_by_label("动态封面")).to_have_value("")
    expect(page.get_by_label("动态正文")).to_have_value("给主页换了一片草地。")
    expect(ready).to_have_text("true")
    keys=json.loads(page.get_by_test_id("photo-keys").text_content())
    art=ROOT/"public/assets/art"
    for key in keys:
        assert (art/f"{key}.webp").is_file() or all((art/skin/f"{key}.webp").is_file() for skin in ("light","dark")),key
    before=encoded.text_content()
    page.get_by_role("button", name="原 Markdown",exact=True).click()
    expect(page.get_by_label("原 Markdown 内容")).to_have_value(before)
    page.get_by_role("button",name="结构化编辑").click()
    assert encoded.text_content()==before, "只打开和切换模式不能重写原作者文件值"
    page.get_by_label("动态日期").fill("2026-12-21")
    page.get_by_role("button",name="添加标签").click()
    expect(ready).to_have_text("false")
    page.get_by_role("button",name="保存",exact=True).click()
    expect(saved).to_have_text("0")
    page.get_by_label("3 号标签").fill('窗台："阳光"')
    expect(ready).to_have_text("true")
    page.get_by_label("新增照片").select_option("desk")
    page.get_by_role("button",name="上移照片 3").click()
    page.get_by_label("动态封面").select_option("desk")
    page.get_by_label("动态正文").fill("两个段落。\n\n<em>仍是字面值</em>")
    page.get_by_role("button",name="保存",exact=True).click()
    expect(saved).to_have_text("1")
    stored=encoded.text_content().split("\n---\n",1)
    metadata=json.loads(stored[0].split("\n",1)[1])
    assert metadata=={"date":"2026-12-21","tags":["生活","摄影",'窗台："阳光"'],"photos":["scene0","desk","pet-narrow"],"cover":"desk"},metadata
    assert stored[1].strip()=="两个段落。\n\n<em>仍是字面值</em>"
    page.get_by_role("button",name="删除照片 2").click()
    expect(page.get_by_label("动态封面")).to_have_value("")
    assert '"cover"' not in encoded.text_content()
    page.get_by_role("button",name="载入未知原文").click()
    expect(page.get_by_label("原 Markdown 内容")).to_have_value('---\n{"futureFlag":false}\n---\n\n请保留 <b>字面值</b>')
    expect(ready).to_have_text("false")
    expect(page.get_by_role("button",name="结构化编辑")).to_be_disabled()
    page.get_by_label("原 Markdown 内容").fill('---\n{"tags":["生活"],"cover":"路径不合法","photos":[]}\n---\n\n待修复')
    expect(ready).to_have_text("false")
    page.get_by_label("原 Markdown 内容").fill("无头部的兼容原文")
    expect(ready).to_have_text("true")
    page.get_by_role("button",name="结构化编辑").click()
    expect(page.get_by_label("动态日期")).to_have_value("2026-12-21")
    expect(page.get_by_label("动态正文")).to_have_value("无头部的兼容原文")
    # 无编辑切换模式，不强制插入头部或改变脏状态。
    assert encoded.text_content()=="无头部的兼容原文"


def main():
    with TemporaryDirectory(prefix=".moments-fields-fixture-",dir=ADMIN) as scratch:
        working=Path(scratch)
        (working/"fixture.tsx").write_text(HARNESS,encoding="utf-8")
        (working/"index.html").write_text(HTML,encoding="utf-8")
        env={**os.environ,"MOMENTS_FIXTURE_ROOT":str(working)}
        run([NODE,"--input-type=module","-e",BUILD],cwd=ADMIN,env=env,check=True)
        with ThreadingHTTPServer(("127.0.0.1",0),partial(Quiet,directory=working/"dist")) as server:
            thread=Thread(target=server.serve_forever,daemon=True)
            thread.start()
            try:
                with sync_playwright() as playwright:
                    browser=playwright.chromium.launch(args=["--mute-audio"])
                    try:
                        page=browser.new_page(viewport={"width":390,"height":844},locale="zh-CN")
                        errors=[]
                        page.on("pageerror",lambda exc:errors.append(str(exc)))
                        flow(page,f"http://127.0.0.1:{server.server_address[1]}")
                        assert not errors,errors
                    finally:
                        browser.close()
            finally:
                server.shutdown()
                thread.join(timeout=5)
    print("独立后台控件真实浏览器通过：既有字段、照片排序与封面、原 Markdown、校验及安全编码。")


if __name__=="__main__":
    main()
