"""检索真实 Astro 候选任何可交付文本，验证下架文章不留正文。"""
from contextlib import closing
import json
import os
from pathlib import Path
import re
import sqlite3
import subprocess
import sys
from tempfile import TemporaryDirectory

ROOT=Path(__file__).resolve().parents[1]
NODE=os.environ.get("PORTAL_TEST_NODE","node")
sys.path.insert(0,str(ROOT/"scripts"))
import blog_publish as blog


def html_without_fingerprints(root):
    return {
        p.relative_to(root).as_posix(): re.sub(
            r'(/_astro/[^"/]+)\.[-\w]+\.(js|css)',r'\1.HASH.\2',p.read_text(encoding="utf-8")
        )
        for p in root.rglob("*") if p.is_file() and p.suffix in (".html",".xml")
    }


def run():
    seed="""
      import {openStore} from './apps/api/src/db.ts';
      const db=openStore(process.env.PORTAL_BLOG_PRIVACY_FIXTURE);
      db.close();
    """
    (ROOT / "test-results").mkdir(exist_ok=True)
    with TemporaryDirectory(prefix="blog-withdrawn-static-", dir=ROOT / "test-results") as directory:
        root=Path(directory).resolve()
        empty=root/"empty.sqlite"
        subprocess.run(
            [NODE,"--disable-warning=ExperimentalWarning","--input-type=module","-e",seed],cwd=ROOT,
            env={**os.environ,"PORTAL_BLOG_PRIVACY_FIXTURE":str(empty)},check=True
        )
        database=root/"copy.sqlite"
        assert len(blog.migrate_authors(empty,database)["migrated"])==11
        with closing(sqlite3.connect(database)) as conn,conn:
            src=conn.execute("SELECT markdown FROM published WHERE kind='post' AND slug='home-design'").fetchone()[0]
            first_sentence=src.split("## 从留白开始\n\n",1)[1].split("。",1)[0]
            assert conn.execute("DELETE FROM published WHERE kind='post' AND slug='home-design'").rowcount == 1
        output=root/"candidate"
        assert blog.build_candidate(database,output,node=NODE)["posts"]==10
        assert not (output/"blog/home-design/index.html").exists()
        assert "/blog/home-design/" not in (output/"sitemap.xml").read_text(encoding="utf-8")
        assert (output/"blog/hearts-table/index.html").is_file()
        files=[
            p for p in output.rglob("*")
            if p.is_file() and p.suffix in (".html",".js",".mjs",".json",".xml",".map")
        ]
        forms=(first_sentence.encode(),json.dumps(first_sentence,ensure_ascii=True)[1:-1].encode())
        retained=[p.relative_to(output).as_posix() for p in files if any(form in p.read_bytes() for form in forms)]
        assert not retained, "下架正文残留在交付候选：" + ", ".join(retained)
        assert len(files)>=30

        basis=os.environ.get("PORTAL_BLOG_PRIVACY_BASELINE_DIST")
        if basis:
            normal=root/"no-snapshot"
            env={**os.environ,"ASTRO_TELEMETRY_DISABLED":"1"}
            env.pop("PORTAL_BLOG_SNAPSHOT",None)
            env.pop("PUBLIC_PORTAL_INTERACTIONS",None)
            subprocess.run([NODE,str(ROOT/"node_modules/astro/bin/astro.mjs"),"build","--outDir",str(normal)],
                           cwd=ROOT, env=env,check=True)
            earlier, after = html_without_fingerprints(Path(basis)), html_without_fingerprints(normal)
            assert earlier == after, [key for key in earlier.keys() | after.keys() if earlier.get(key) != after.get(key)]
        print(f"扫描 {len(files)} 个候选 HTML/JS/JSON/XML：已下架正文不存在，邻近文章保留。")


if __name__=="__main__":
    run()
