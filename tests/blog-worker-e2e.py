"""复验冻结、真实 Astro 构建、跳过重复和保留最后成功候选。"""
import json
import os
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory

ROOT=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT/"scripts"))
from blog_release_worker import process_once

NODE=os.environ.get("PORTAL_TEST_NODE","node")
SEED="""
import { openStore } from './apps/api/src/db.ts';
import { hashPassword } from './apps/api/src/auth.ts';
const store=openStore(process.env.TEST_DB);
const now=Date.now();
try {
 if(process.argv[1]==='create'){
   const id=store.createFirstAdmin('local-owner',await hashPassword('worker-test-synthetic-pass'));
   const first=store.createDraft({kind:'post',slug:'worker-published',title:'运行器验收',markdown:'## 测试标题\\n\\n真实博客 Markdown 内容。'},id,now);
   store.publish(first.id,first.revision,id,now);
 } else {
   const changed=store.updateDraft(1,1,{slug:'worker-published',title:'仅标题无法渲染',markdown:'## 缺少段落'},1,now);
   store.publish(changed.id,changed.revision,1,now);
 }
} finally {store.close();}
"""


def main():
    scratch=ROOT/"test-results"
    scratch.mkdir(exist_ok=True)
    with TemporaryDirectory(prefix="worker-e2e-",dir=scratch) as home:
        folder=Path(home)
        db=folder/"fixture.sqlite"
        env={**os.environ,"TEST_DB":str(db)}
        def authored(phase):
            subprocess.run([NODE,"--input-type=module","-e",SEED,phase],env=env,cwd=ROOT,check=True)
        # 用同一固定测试标识模拟进程退出前后的同一源码版本。
        revision=lambda:"98b4934-fixture"
        authored("create")
        success=process_once(db,folder,node=NODE,commit_fn=revision)
        assert success["status"]=="ready",success
        page=folder/success["directory"]/"site/blog/worker-published/index.html"
        assert "真实博客 Markdown 内容" in page.read_text(encoding="utf-8")
        original=page.read_bytes()
        duplicate=process_once(db,folder,node=NODE,commit_fn=revision)
        assert duplicate["status"]=="unchanged"
        authored("invalid")
        failure=process_once(db,folder,node=NODE,commit_fn=revision)
        assert failure["status"]=="failed",failure
        no_repeat=process_once(db,folder,node=NODE,commit_fn=revision)
        assert no_repeat["status"]=="failed-without-rerun"
        assert page.read_bytes()==original
        latest=json.loads((folder/"latest-ready.json").read_text(encoding="utf-8"))
        assert latest["identity"]==success["identity"]
        assert not list((folder/success["directory"]/"site").rglob("*.sqlite"))
        print("发布队列：真实 Astro 候选、重复跳过、失败不重复且旧成功候选保留，通过。")


if __name__=="__main__":
    main()
