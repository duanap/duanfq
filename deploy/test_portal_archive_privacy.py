"""仅验证合成归档、撤稿拒绝表和隔离恢复。"""

import json
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

import portal_ops as ops
import portal_release_archive as archive


class WithdrawalPreflightTests(unittest.TestCase):
    def setUp(self):
        folder = TemporaryDirectory(prefix="portal-recovery-privacy-")
        self.addCleanup(folder.cleanup)
        self.temp = Path(folder.name)
        self.root = self.temp / "archive"
        self.src = self.temp / "source"
        self.policy = self.temp / "withdrawals.json"
        self.src.mkdir()
        archive._init(self.root)
        for relative in ops.REQUIRED:
            path = self.src / relative
            path.parent.mkdir(exist_ok=True, parents=True)
            path.write_text(relative, encoding="utf-8")
        (self.src / "index.html").write_text("isolated old content", encoding="utf-8")
        self.old_sha = "a" * 64
        archive.save(self.root, self.src, "old", "c" * 40, self.old_sha)
        archive.save(self.root, self.src, "alias-of-old", "d" * 40, self.old_sha)
        (self.src / "index.html").write_text("isolated allowed content", encoding="utf-8")
        self.new_sha = "b" * 64
        archive.save(self.root, self.src, "new", "e" * 40, self.new_sha)

    def make_policy(self, *hashes):
        self.policy.write_text(
            json.dumps({"format": 1, "blocked_content_sha256": list(hashes)}),
            encoding="utf-8",
        )

    def test_denied_snapshot_and_alias_remain_available_only_to_local_archival_restore(self):
        self.make_policy(self.old_sha)
        for artifact_id in ("old", "alias-of-old"):
            result = self.temp / f"candidate-{artifact_id}"
            with self.assertRaisesRegex(ops.OpsError, "隐私撤回"):
                archive.rollback_preflight(self.root, artifact_id, self.policy)
            with self.assertRaisesRegex(ops.OpsError, "隐私撤回"):
                archive.restore_candidate(self.root, artifact_id, result, self.policy)
            self.assertFalse(result.exists())
            self.assertEqual(list(self.temp.glob(f".{result.name}.partial-*")), [])

        target = self.temp / "private-archival-inspection"
        archive.restore_local(self.root, "old", target)
        self.assertEqual((target / "site/index.html").read_text(encoding="utf-8"), "isolated old content")
        self.assertEqual(len(archive.inventory(self.root)["verified"]), 3)

    def test_approved_snapshot_gets_offline_preflight_and_never_overwrites(self):
        self.make_policy(self.old_sha)
        allowed = archive.rollback_preflight(self.root, "new", self.policy)
        self.assertTrue(allowed["isolatedCandidateEligible"])
        self.assertFalse(allowed["onlineSwitchAuthorized"])
        target = self.temp / "candidate-new"
        result = archive.restore_candidate(self.root, "new", target, self.policy)
        self.assertFalse(result["onlineSwitchAuthorized"])
        self.assertEqual((target / "site/index.html").read_text(encoding="utf-8"), "isolated allowed content")
        first = (target / archive.MANIFEST).read_bytes()
        with self.assertRaises(ops.OpsError):
            archive.restore_candidate(self.root, "new", target, self.policy)
        self.assertEqual((target / archive.MANIFEST).read_bytes(), first)
        self.assertEqual(first, (self.root / "versions/new" / archive.MANIFEST).read_bytes())

    def test_missing_and_invalid_policies_fail_closed(self):
        target = self.temp / "unwritten"
        for missing in (None, self.policy):
            with self.assertRaises(ops.OpsError):
                archive.restore_candidate(self.root, "new", target, missing)
        for malformed in (
            '{"format":1}',
            '{"format":true,"blocked_content_sha256":[]}',
            '{"format":2,"blocked_content_sha256":[]}',
            '{"format":1,"blocked_content_sha256":[],"text":"NO"}',
            '{"format":1,"blocked_content_sha256":[],"blocked_content_sha256":[]}',
            '{"format":1,"blocked_content_sha256":"scalar"}',
            '{"format":1,"blocked_content_sha256":["invalid"]}',
            json.dumps({"format": 1, "blocked_content_sha256": [self.old_sha, self.old_sha]}),
            json.dumps({"format": 1, "blocked_content_sha256": [self.old_sha.upper()]}),
            "[]" + (" " * (1024 * 1024)),
        ):
            self.policy.write_text(malformed, encoding="utf-8")
            with self.assertRaises(ops.OpsError):
                archive.rollback_preflight(self.root, "new", self.policy)
            with self.assertRaises(ops.OpsError):
                archive.restore_candidate(self.root, "new", target, self.policy)
            self.assertFalse(target.exists())

    def test_policy_changed_during_copy_blocks_atomic_candidate_output(self):
        self.make_policy()
        original = ops.copy_tree
        def copy_then_withdraw(*args, **kwargs):
            original(*args, **kwargs)
            self.make_policy(self.new_sha)
        target = self.temp / "blocked-in-flight"
        with patch.object(ops, "copy_tree", side_effect=copy_then_withdraw):
            with self.assertRaisesRegex(ops.OpsError, "隐私撤回"):
                archive.restore_candidate(self.root, "new", target, self.policy)
        self.assertFalse(target.exists())
        self.assertFalse((self.temp / ".blocked-in-flight.portal-ops-lock").exists())

    def test_faulted_artifact_with_clean_policy_does_not_pass(self):
        self.make_policy()
        (self.root / "versions/new/site/index.html").write_text("faulted", encoding="utf-8")
        with self.assertRaisesRegex(ops.OpsError, "SHA-256"):
            archive.rollback_preflight(self.root, "new", self.policy)

    def test_cli_is_offline_only_and_returns_no_hash_or_content(self):
        cli = [
            sys.executable,
            str(Path(archive.__file__).resolve()),
            "rollback-preflight",
            "--root", str(self.root),
            "--id",
        ]
        blank = subprocess.run(cli + ["new"], capture_output=True, check=False)
        self.assertNotEqual(blank.returncode, 0)
        self.make_policy(self.old_sha)
        ok = subprocess.run(cli + ["new", "--withdrawals", str(self.policy)], capture_output=True, check=True)
        self.assertFalse(json.loads(ok.stdout)["onlineSwitchAuthorized"])
        denied = subprocess.run(cli + ["old", "--withdrawals", str(self.policy)], capture_output=True, check=False)
        self.assertNotEqual(denied.returncode, 0)
        for evidence in (ok.stdout, ok.stderr, denied.stdout, denied.stderr):
            self.assertNotIn(self.old_sha.encode(), evidence)
            self.assertNotIn(b"isolated old content", evidence)


if __name__ == "__main__":
    unittest.main()
