"""原动态迁移、已公开内容以及下架边界，仅操作临时数据库。"""
from contextlib import closing
import json
from pathlib import Path
import sqlite3
import sys
from tempfile import TemporaryDirectory
import unittest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "scripts"))
import moments_publish as pub


class MomentsTests(unittest.TestCase):
    def setUp(self):
        temp = TemporaryDirectory(prefix="portal-moments-unit-")
        self.addCleanup(temp.cleanup)
        self.dir = Path(temp.name).resolve()
        self.source = self.dir / "source.sqlite"
        with closing(sqlite3.connect(self.source)) as conn, conn:
            conn.executescript("""
                PRAGMA user_version=4;
                CREATE TABLE documents(id INTEGER PRIMARY KEY,kind TEXT,slug TEXT,title TEXT,markdown TEXT,revision INTEGER,updated_at INTEGER,deleted_at INTEGER,UNIQUE(kind,slug));
                CREATE TABLE revisions(document_id INTEGER,revision INTEGER,slug TEXT,title TEXT,markdown TEXT,created_at INTEGER,PRIMARY KEY(document_id,revision));
                CREATE TABLE published(document_id INTEGER PRIMARY KEY,kind TEXT,slug TEXT,title TEXT,markdown TEXT,revision INTEGER,published_at INTEGER,UNIQUE(kind,slug));
                CREATE TABLE publication_events(id INTEGER PRIMARY KEY,document_id INTEGER,revision INTEGER,action TEXT,occurred_at INTEGER);
                CREATE TABLE reactions(document_id INTEGER, visitor_digest TEXT, created_at INTEGER);
                INSERT INTO documents VALUES(1,'moment','draft-secret','仅草稿','草稿不公开',1,1797800000000,NULL);
            """)

    def test_migrate_preserves_order_images_dates_without_reactions(self):
        destination = self.dir / "migrated.sqlite"
        self.assertEqual(pub.migrate_authors(self.source, destination)["migrated"], [f"m{i}" for i in range(1,8)])
        self.assertEqual(pub.read_snapshot(self.source)["moments"], [])
        entries = pub.read_snapshot(destination)["moments"]
        self.assertEqual([entry["id"] for entry in entries], [f"m{i}" for i in range(1,8)])
        self.assertEqual(entries[0]["photos"], ["scene0", "pet-narrow"])
        self.assertEqual(entries[0]["cover"], "scene0")
        self.assertEqual(entries[0]["date"], "2026-12-18")
        self.assertEqual(entries[0]["tags"], ["生活", "摄影"])
        self.assertTrue(all("likes" not in item for item in entries))
        self.assertNotIn("draft-secret", json.dumps(entries, ensure_ascii=False))
        with closing(sqlite3.connect(destination)) as conn:
            self.assertEqual(conn.execute("SELECT count(*) FROM reactions").fetchone(), (0,))
        copied = self.dir / "reimport.sqlite"
        self.assertEqual(pub.migrate_authors(destination, copied)["alreadyPresent"], [f"m{i}" for i in range(1,8)])

    def test_managed_withdrawal_does_not_disclose_unpublished_slug(self):
        target = self.dir / "candidate.sqlite"
        pub.migrate_authors(self.source, target)
        with closing(sqlite3.connect(target)) as conn, conn:
            conn.execute("DELETE FROM published WHERE kind='moment' AND slug='m1'")
            conn.execute("UPDATE documents SET slug='current-private-slug' WHERE kind='moment' AND slug='m1'")
        snapshot = pub.read_snapshot(target)
        self.assertIn("m1", snapshot["managed"])
        self.assertNotIn("m1", [item["id"] for item in snapshot["moments"]])
        self.assertNotIn("current-private-slug", json.dumps(snapshot))
        reimport = self.dir / "no-resurrection.sqlite"
        with self.assertRaisesRegex(pub.PublishError, "m1"):
            pub.migrate_authors(target, reimport)
        self.assertFalse(reimport.exists())

    def test_invalid_cover_new_destination_and_id_renaming(self):
        target = self.dir / "candidate.sqlite"
        pub.migrate_authors(self.source, target)
        with self.assertRaises(pub.PublishError):
            pub.migrate_authors(self.source, target)
        with closing(sqlite3.connect(target)) as conn, conn:
            conn.execute("UPDATE published SET slug='new-public-slug' WHERE kind='moment' AND slug='m1'")
        with self.assertRaisesRegex(pub.PublishError, "既有公开链接"):
            pub.read_snapshot(target)
        with closing(sqlite3.connect(target)) as conn, conn:
            conn.execute("UPDATE published SET slug='m1',markdown=? WHERE kind='moment' AND slug='new-public-slug'", (
                '---\n{"photos":["../private"]}\n---\n文字',))
        with self.assertRaisesRegex(pub.PublishError, "照片"):
            pub.read_snapshot(target)


if __name__ == "__main__":
    unittest.main(verbosity=2)
