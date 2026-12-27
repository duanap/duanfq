"""仅合成工件，考察滚动版数、校验与恢复；不运行真实部署。"""
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

import portal_ops as ops
import portal_release_archive as archive


class ArchiveTests(unittest.TestCase):
    def setUp(self):
        t = TemporaryDirectory(prefix="portal-static-archive-")
        self.addCleanup(t.cleanup)
        self.tmp = Path(t.name)
        self.root = self.tmp / "archive"
        self.src = self.tmp / "input"
        self.src.mkdir()
        archive._init(self.root)
        for key in ops.REQUIRED:
            output = self.src / key
            output.parent.mkdir(exist_ok=True, parents=True)
            output.write_text(key, encoding="utf-8")

    def test_retains_21_fresh_ids_and_can_restore_first_and_last(self):
        for i in range(21):
            (self.src / "index.html").write_text(f"页面 {i}", encoding="utf-8")
            self.assertEqual(archive.save(self.root, self.src, f"case-{i:02d}", "ab" * 20, f"{i:064x}")["fileCount"], 4)
        records = archive.inventory(self.root)
        self.assertTrue(records["meetsMinimum"])
        self.assertEqual(len(records["verified"]), 21)
        for i in (0, 20):
            target = self.tmp / f"restored-{i}"
            self.assertEqual(archive.restore_local(self.root, f"case-{i:02d}", target)["restored"], f"case-{i:02d}")
            self.assertEqual((target / "site/index.html").read_text(encoding="utf-8"), f"页面 {i}")

    def test_bad_or_corrupt_archive_never_overwrites_a_version_or_restores(self):
        self.assertFalse(archive.inventory(self.root)["meetsMinimum"])
        archive.save(self.root, self.src, "safe", "ab" * 20, "ab" * 32)
        with self.assertRaises(ops.OpsError):
            archive.save(self.root, self.src, "safe", "cd" * 20, "cd" * 32)
        (self.root / "versions/safe/site/admin/index.html").write_text("changed", encoding="utf-8")
        target = self.tmp / "must-not-exist"
        with self.assertRaisesRegex(ops.OpsError, "SHA-256"):
            archive.restore_local(self.root, "safe", target)
        with self.assertRaisesRegex(ops.OpsError, "SHA-256"):
            archive.inventory(self.root)
        self.assertFalse(target.exists())

    def test_secret_names_and_mixed_roots_fail_before_record(self):
        forbidden = self.src / ".env"
        forbidden.write_text("synthetic only", encoding="utf-8")
        with self.assertRaises(ops.OpsError):
            archive.save(self.root, self.src, "unsafe", "ab" * 20, "ab" * 32)
        self.assertFalse((self.root / "versions/unsafe").exists())
        forbidden.unlink()
        sql = self.src / "backup.sql"
        sql.write_text("not a static asset", encoding="utf-8")
        with self.assertRaises(ops.OpsError):
            archive.save(self.root, self.src, "never-sql", "ab" * 20, "ab" * 32)
        sql.unlink()
        with self.assertRaises(ops.OpsError):
            archive.save(self.root, self.tmp, "touch-root", "ab" * 20, "ab" * 32)
        self.assertFalse((self.root / "versions/touch-root").exists())


if __name__ == "__main__":
    unittest.main()
