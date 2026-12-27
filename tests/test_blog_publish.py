"""博客快照和作者文件迁移测试，仅访问临时隔离数据。"""
from __future__ import annotations

from contextlib import closing
import json
from pathlib import Path
import sqlite3
import sys
from tempfile import TemporaryDirectory
import unittest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "scripts"))
import blog_publish as pub


class PublishTests(unittest.TestCase):
    def setUp(self):
        temp = TemporaryDirectory(prefix="portal-blog-fixture-")
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name).resolve()
        self.source = self.root / "source.sqlite"
        with closing(sqlite3.connect(self.source)) as conn, conn:
            conn.executescript("""
                PRAGMA user_version=1;
                CREATE TABLE documents(id INTEGER PRIMARY KEY, kind TEXT NOT NULL, slug TEXT NOT NULL, title TEXT NOT NULL, markdown TEXT NOT NULL, revision INTEGER NOT NULL DEFAULT 1, updated_at INTEGER NOT NULL, deleted_at INTEGER, UNIQUE(kind,slug));
                CREATE TABLE revisions(document_id INTEGER NOT NULL REFERENCES documents(id), revision INTEGER NOT NULL, slug TEXT NOT NULL, title TEXT NOT NULL, markdown TEXT NOT NULL, created_at INTEGER NOT NULL, PRIMARY KEY(document_id,revision));
                CREATE TABLE published(document_id INTEGER PRIMARY KEY REFERENCES documents(id), kind TEXT NOT NULL, slug TEXT NOT NULL, title TEXT NOT NULL, markdown TEXT NOT NULL, revision INTEGER NOT NULL, published_at INTEGER NOT NULL, UNIQUE(kind,slug));
                CREATE TABLE publication_events(id INTEGER PRIMARY KEY, document_id INTEGER NOT NULL REFERENCES documents(id), revision INTEGER NOT NULL, action TEXT NOT NULL, occurred_at INTEGER NOT NULL);
                INSERT INTO documents VALUES(1,'post','test-article','测试旧稿','## 初稿\\n\\n草稿的旧内容',2,1797800000000,NULL);
                INSERT INTO documents VALUES(2,'post','draft-only','隔离草稿','不进入快照',1,1797800000000,NULL);
                INSERT INTO documents VALUES(3,'moment','other-moment','不是博客','不进入博客',1,1797800000000,NULL);
                INSERT INTO published VALUES(1,'post','test-article','测试发布','## 测试正文\\n\\n这里是静态发布的公开段落',1,1797800000000);
                INSERT INTO published VALUES(3,'moment','other-moment','不是博客','不进入博客',1,1797800000000);
            """.replace("\\n","\n"))

    def test_only_published_blog_uses_public_revision(self):
        snap = pub.read_snapshot(self.source)
        self.assertEqual([x["id"] for x in snap["posts"]], ["test-article"])
        entry = snap["posts"][0]
        self.assertEqual(entry["revision"], 1)
        self.assertEqual(entry["title"], "测试发布")
        self.assertIn("公开段落", entry["markdown"])
        self.assertNotIn("草稿", json.dumps(snap, ensure_ascii=False))
        self.assertNotIn("other-moment", json.dumps(snap, ensure_ascii=False))

    def test_projection_metadata_and_author_copy(self):
        destination = self.root / "candidate.sqlite"
        result = pub.migrate_authors(self.source, destination)
        order = json.loads((ROOT / "src/content/blogOrder.json").read_text(encoding="utf-8"))
        self.assertEqual(result["migrated"], order)
        self.assertEqual(result["alreadyPresent"], [])
        # 原库上线记录和编辑状态没有变化。
        self.assertEqual([s["id"] for s in pub.read_snapshot(self.source)["posts"]], ["test-article"])
        imported = {s["id"]: s for s in pub.read_snapshot(destination)["posts"]}
        self.assertEqual(imported["home-design"]["category"], "设计")
        self.assertEqual(imported["home-design"]["date"], "2026-12-18")
        self.assertTrue(imported["home-design"]["featured"])
        self.assertEqual(imported["home-design"]["cover"], "pet-narrow")
        self.assertEqual(list(imported)[: len(order)], order)
        with self.assertRaises(pub.PublishError):
            pub.migrate_authors(self.source, destination)

    def test_conflicting_author_file_fails_without_creating_target(self):
        with closing(sqlite3.connect(self.source)) as conn, conn:
            conn.execute("INSERT INTO documents VALUES(4,'post','home-design','已有冲突稿','不能覆盖',1,1797800000000,NULL)")
        output = self.root / "rejected.sqlite"
        with self.assertRaisesRegex(pub.PublishError, "home-design"):
            pub.migrate_authors(self.source, output)
        self.assertFalse(output.exists())

    def test_withdrawal_never_exposes_a_new_draft_slug(self):
        migrated = self.root / "candidate.sqlite"
        pub.migrate_authors(self.source, migrated)
        with closing(sqlite3.connect(migrated)) as conn, conn:
            conn.execute("DELETE FROM published WHERE slug='home-design'")
            conn.execute("UPDATE documents SET slug='unshared-draft-identifier' WHERE slug='home-design'")
        snapshot = pub.read_snapshot(migrated)
        self.assertIn("home-design", snapshot["managed"])
        self.assertNotIn("home-design", [entry["id"] for entry in snapshot["posts"]])
        self.assertNotIn("unshared-draft-identifier", json.dumps(snapshot, ensure_ascii=False))

    def test_existing_public_article_id_cannot_change(self):
        migrated = self.root / "candidate.sqlite"
        pub.migrate_authors(self.source, migrated)
        with closing(sqlite3.connect(migrated)) as conn, conn:
            conn.execute("UPDATE published SET slug='renamed-public' WHERE slug='home-design'")
        with self.assertRaisesRegex(pub.PublishError, "既有公开链接"):
            pub.read_snapshot(migrated)

    def test_malformed_metadata_rejected(self):
        with closing(sqlite3.connect(self.source)) as conn, conn:
            conn.execute("UPDATE published SET markdown=? WHERE document_id=1",
                         ("---\n{\"cover\":\"../private\"}\n---\n\n正文",))
        with self.assertRaises(pub.PublishError):
            pub.read_snapshot(self.source)


if __name__ == "__main__":
    unittest.main(verbosity=2)
