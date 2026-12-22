"""快速隔离凭证合同：不需要 Chromium，也不触发 Astro 大量重复构建。"""
from contextlib import redirect_stderr
from hashlib import sha256
from io import StringIO
from pathlib import Path
import sys
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "scripts"))
import record_local_release as release
import portal_release_archive as release_archive

SOURCE = "a" * 40


def synthetic_builder(_db, site, *, node, live, mode, release_id, source_commit, include_media, imgbed_origin):
    for name in release.NEEDED:
        file = site / name
        file.parent.mkdir(parents=True, exist_ok=True)
        file.write_text(name + " " + release_id, encoding="utf-8")
    hashes = {key: sha256(key.encode()).hexdigest() for key in release.SNAPSHOTS}
    identity = "".join(f"{key}:{value}\n" for key, value in hashes.items())
    assert include_media is True
    return {"status": "isolated-candidate", "mediaReferences": {"format": 1, "local": [], "permanent": []}, "manifest": {
        "format": 1, "mode": mode, "sourceCommit": source_commit,
        "schemaVersion": 5, "contentRevision": sha256(identity.encode("ascii")).hexdigest(),
        "releaseId": release_id, "snapshots": hashes, "builtAt": "2026-12-21T09:00:00.000Z",
    }}


class CandidateRecordTests(unittest.TestCase):
    def setUp(self):
        scratch = ROOT / "test-results"
        scratch.mkdir(exist_ok=True)
        isolated = TemporaryDirectory(prefix="recorded-release-unit-", dir=scratch)
        self.addCleanup(isolated.cleanup)
        self.root = Path(isolated.name)
        head = patch.object(release, "clean_head", return_value=SOURCE)
        self.addCleanup(head.stop)
        head.start()

    def save(self, id, previous=None, mode="preview", builder=synthetic_builder):
        return release.record("unused-synthetic.sqlite", self.root/id, mode=mode, release_id=id,
                              previous=previous, builder=builder)

    def test_receipt_survives_and_previous_identity_is_verified(self):
        a = self.save("old")
        b = self.save("new", self.root/"old")
        self.assertEqual(b["previousLocal"], release.prior_identity(a["candidate"]))
        self.assertIsNone(b["deploymentId"])
        self.assertEqual(b["validation"], "static-build-only")
        self.assertEqual(b["mediaReferences"], {"format": 1, "local": [], "permanent": []})
        self.assertEqual(release.verify(self.root/"new"), b)
        self.assertFalse((self.root/"new"/"site"/release.RECEIPT).exists())
        with self.assertRaises((release.PublishError, release.ops.OpsError)):
            self.save("new")
        self.assertEqual(release.verify(self.root/"new"), b)

    def test_old_artifact_tampering_prevents_using_as_predecessor(self):
        self.save("old")
        (self.root/"old"/"site"/"index.html").write_text("modified", encoding="utf-8")
        with self.assertRaisesRegex(release.PublishError, "SHA-256"):
            self.save("new", self.root/"old")
        self.assertFalse((self.root/"new").exists())

    def test_build_failure_and_private_files_never_make_verified_candidate(self):
        self.save("old")
        previous = release.verify(self.root/"old")
        def broken(*_args, **_kwargs):
            raise release.PublishError("合成构建失败")
        with self.assertRaisesRegex(release.PublishError, "合成构建失败"):
            self.save("broken", self.root/"old", builder=broken)
        self.assertFalse((self.root/"broken").exists())
        def polluted(*args, **kwargs):
            metadata = synthetic_builder(*args, **kwargs)
            (args[1]/"Site.JSON").write_text("unfit", encoding="utf-8")
            return metadata
        with self.assertRaisesRegex(release.PublishError, "私有"):
            self.save("polluted", self.root/"old", builder=polluted)
        self.assertFalse((self.root/"polluted").exists())
        self.assertEqual(release.verify(self.root/"old"), previous)

    def test_receipt_media_has_to_belong_to_the_same_output(self):
        def missing_media(*args, **kwargs):
            built = synthetic_builder(*args, **kwargs)
            built["mediaReferences"]["local"] = ["/not-produced.webp"]
            return built
        with self.assertRaisesRegex(release.PublishError, "本地素材没有进入"):
            self.save("lost-media", builder=missing_media)
        self.assertFalse((self.root/"lost-media").exists())

    def test_another_mode_cannot_be_set_as_previous(self):
        self.save("old", mode="production")
        with self.assertRaisesRegex(release.PublishError, "不同构建模式"):
            self.save("preview-new", self.root/"old")
        self.assertFalse((self.root/"preview-new").exists())


    def test_receipt_with_duplicate_object_fields_fails_closed(self):
        self.save("old")
        receipt = self.root / "old" / release.RECEIPT
        original = receipt.read_text(encoding="utf-8")
        for key, marker in (("format", '"format": 2'),
                            ("index.html", '"index.html": {'),
                            ("releaseId", '"releaseId": "old"')):
            with self.subTest(key=key):
                self.assertIn(marker, original)
                receipt.write_text(original.replace(marker, f'"{key}": null, {marker}', 1),
                                   encoding="utf-8")
                with self.assertRaisesRegex(release.PublishError, "候选收据 JSON"):
                    release.verify(self.root / "old")
        store = self.root / "archive"
        release_archive._init(store)
        err = StringIO()
        with redirect_stderr(err):
            self.assertEqual(release.main(["archive", "--candidate", str(self.root / "old"),
                                           "--root", str(store)]), 1)
        self.assertIn("候选收据 JSON", err.getvalue())
        self.assertNotIn("Traceback", err.getvalue())
        self.assertFalse((store / "versions" / "old").exists())
        with self.assertRaises(release.PublishError):
            self.save("new", self.root / "old")
        self.assertFalse((self.root / "new").exists())
        receipt.write_text(original, encoding="utf-8")
        self.assertEqual(release.verify(self.root / "old")["candidate"]["releaseId"], "old")

    def test_receipt_version_fields_must_be_exact_integers(self):
        self.save("old")
        receipt = self.root / "old" / release.RECEIPT
        original = receipt.read_text(encoding="utf-8")
        edits = (("root", '"format": 2', '"format": 2.0'),
                 ("metadata", '"format": 1', '"format": true'),
                 ("schema", '"schemaVersion": 5', '"schemaVersion": 5.0'),
                 ("media", '"mediaReferences": {\n    "format": 1',
                  '"mediaReferences": {\n    "format": true'))
        for label, before, after in edits:
            with self.subTest(label=label):
                self.assertIn(before, original)
                receipt.write_text(original.replace(before, after, 1), encoding="utf-8")
                with self.assertRaises(release.PublishError):
                    release.verify(self.root / "old")

    def test_unreadable_receipt_reports_storage_failure_without_content(self):
        self.save("old")
        directory = self.root / "old"
        receipt = directory / release.RECEIPT
        for data in (b'{"internal": "fixture-content-marker"', b'{"internal": "\xff"}',
                     b"[" * 2000 + b"]" * 2000):
            with self.subTest(size=len(data)):
                receipt.write_bytes(data)
                err = StringIO()
                with redirect_stderr(err):
                    self.assertEqual(release.main(["verify", "--candidate", str(directory)]), 1)
                self.assertRegex(err.getvalue(), "候选收据 JSON|候选收据不符合")
                self.assertNotIn("fixture-content-marker", err.getvalue())
                self.assertNotIn("Traceback", err.getvalue())


    def test_archive_uses_receipt_identity_and_existing_withdrawal_policy(self):
        import portal_release_archive as archive
        record = self.save("old")
        store = self.root/"archive"
        archive._init(store)
        self.assertEqual(release.archive_record(self.root/"old", store)["archived"], "old")
        hash_value = record["candidate"]["contentRevision"]
        info = archive._verify(store/"versions"/"old", "old")
        self.assertEqual(info["content_sha256"], hash_value)
        self.assertEqual(info["artifact_scope"], "public-frontend")
        self.assertEqual(len(archive.inventory(store)["verified"]), 0)
        self.assertFalse("candidate-receipt.json" in info["files"])
        policy = self.root/"withdrawals.json"
        (policy).write_text('{"format":1,"blocked_content_sha256":["'+hash_value+'"]}')
        with self.assertRaises(release.ops.OpsError):
            archive.rollback_preflight(store, "old", policy)
        with self.assertRaises(release.ops.OpsError):
            release.archive_record(self.root/"old", store)

    def test_archive_refuses_source_changed_after_receipt_validation(self):
        import portal_release_archive as archive
        self.save("old")
        store = self.root/"archive"
        archive._init(store)
        def changed(root, current, *args, **kwargs):
            (current/"index.html").write_text("changed before copy")
            return archive.save(root, current, *args, **kwargs)
        with patch.object(release, "save_archive", side_effect=changed):
            with self.assertRaisesRegex(release.ops.OpsError, "待归档文件"):
                release.archive_record(self.root/"old", store)
        self.assertFalse((store/"versions"/"old").exists())


if __name__ == "__main__":
    unittest.main()
