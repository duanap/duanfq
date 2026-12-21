"""复验冻结、真实 Astro 构建、跳过重复和保留最后成功候选。"""
import json
import os
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory

ROOT=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT/"scripts"))
from blog_release_worker import build_candidate, freeze_database, process_once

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
 } else if (process.argv[1]==='new-valid') {
   const changed=store.updateDraft(1,1,{slug:'worker-published',title:'更新后的有效发布',markdown:'## 新标题\\n\\n新的已公开正文。'},1,now);
   store.publish(changed.id,changed.revision,1,now);
 } else if (process.argv[1]==='race-ready' || process.argv[1]==='race-advance') {
   const oldRevision=process.argv[1]==='race-ready' ? 3 : 4;
   const changed=store.updateDraft(1,oldRevision,{slug:'worker-published',title:'发布编号 '+oldRevision,markdown:'## 验收\\n\\n新的正文 '+oldRevision},1,now);
   store.publish(changed.id,changed.revision,1,now);
 } else {
   const changed=store.updateDraft(1,2,{slug:'worker-published',title:'仅标题无法渲染',markdown:'## 缺少段落'},1,now);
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
        old_source=folder/"older-source.sqlite"
        freeze_database(db,old_source)
        authored("new-valid")
        recent=process_once(db,folder,node=NODE,commit_fn=revision)
        assert recent["status"]=="ready",recent
        newer_file=folder/recent["directory"]/"site/blog/worker-published/index.html"
        assert "新的已公开正文" in newer_file.read_text(encoding="utf-8")
        replay=process_once(old_source,folder,node=NODE,commit_fn=revision)
        assert replay["status"]=="superseded",replay
        assert json.loads((folder/"latest-ready.json").read_text(encoding="utf-8"))["identity"]==recent["identity"]
        authored("invalid")
        failure=process_once(db,folder,node=NODE,commit_fn=revision)
        assert failure["status"]=="failed",failure
        no_repeat=process_once(db,folder,node=NODE,commit_fn=revision)
        assert no_repeat["status"]=="failed-without-rerun"
        assert page.read_bytes()==original
        latest=json.loads((folder/"latest-ready.json").read_text(encoding="utf-8"))
        assert latest["identity"]==recent["identity"]
        assert not list((folder/success["directory"]/"site").rglob("*.sqlite"))
        authored("race-ready")
        def update_during_build(input_db, output, *, node):
            built=build_candidate(input_db,output,node=node)
            authored("race-advance")
            return built
        obsolete=process_once(db,folder,node=NODE,commit_fn=revision,build=update_during_build)
        assert obsolete["status"]=="superseded",obsolete
        assert json.loads((folder/"latest-ready.json").read_text(encoding="utf-8"))["identity"]==recent["identity"]
        final=process_once(db,folder,node=NODE,commit_fn=revision)
        assert final["status"]=="ready",final
        assert final["publicationGeneration"]>recent["publicationGeneration"]
        latest_file=folder/"latest-ready.json"
        legacy=json.loads(latest_file.read_text(encoding="utf-8"))
        legacy.pop("publicationGeneration")
        latest_file.write_text(json.dumps(legacy),encoding="utf-8")
        untouched=latest_file.read_bytes()
        check=process_once(db,folder,node=NODE,commit_fn=revision)
        assert check["status"]=="unverified-previous-generation",check
        assert latest_file.read_bytes()==untouched
        print("发布队列：真实 Astro、重复与失败、旧快照重放、构建过程中出现更新、无水位旧清单，均通过。")


if __name__=="__main__":
    main()
