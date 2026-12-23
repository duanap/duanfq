from pathlib import Path
import tempfile
import unittest

import portal_ops
from prepare_portal_server import prepare


class ServerSiteTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name).absolute()
        self.candidate = self.root / "rel-preview"
        self.site = self.candidate / "site"
        self.site.mkdir(parents=True)
        for path in ("index.html", "404.html", "sitemap.xml"):
            (self.site / path).write_text(path, encoding="utf-8")
        self.target = self.root / "server"
        self.commit = "a" * 40
        self.report = self.inventory()

    def inventory(self):
        entries = {name: dict(zip(("bytes", "sha256"), portal_ops.digest(path))) for name, path in portal_ops.files_in(self.site)}
        return {
            "format": 2,
            "candidate": {"mode": "preview", "sourceCommit": self.commit,
                          "releaseId": self.candidate.name, "contentRevision": "b" * 64},
            "files": entries,
        }

    def build(self, output, node):
        output.mkdir()
        (output / "assets").mkdir()
        (output / "index.html").write_text("<html>CMS</html>", encoding="utf-8")
        (output / "assets" / "app.js").write_text("void 0;", encoding="utf-8")

    def call(self, *, mode="preview", builder=None):
        return prepare(
            self.candidate, self.target, "node", mode=mode,
            builder=builder or self.build,
            verify_receipt=lambda _: self.report, get_head=lambda: self.commit,
        )

    def test_public_root_does_not_contain_api_source_or_receipt(self):
        result = self.call()
        self.assertEqual(result["status"], "prepared-not-deployed")
        self.assertTrue((self.target / "site/admin/index.html").is_file())
        self.assertTrue((self.target / "api/apps/api/src/server.ts").is_file())
        self.assertTrue((self.target / "api/apps/api/src/content-images.ts").is_file())
        for module in ("imgbed-upload.ts", "makers-publish.ts", "edge-cloud-admin-publish.ts"):
            self.assertFalse((self.target / "api/apps/api/src" / module).exists())
        self.assertFalse((self.target / "site/api").exists())
        self.assertFalse((self.target / "site/SERVER-BUNDLE.json").exists())
        self.assertTrue((self.target / "SERVER-BUNDLE.json").is_file())
        with self.assertRaises(portal_ops.OpsError):
            self.call()

    def test_external_imgbed_reference_is_not_a_pure_server_bundle(self):
        self.report["mediaReferences"] = {"permanent": ["https://imgbed.example.invalid/image.png"]}
        with self.assertRaisesRegex(portal_ops.OpsError, "第三方图床"):
            self.call()
        self.assertFalse(self.target.exists())

    def test_preview_is_not_a_production_candidate(self):
        with self.assertRaisesRegex(portal_ops.OpsError, "同模式"):
            self.call(mode="production")
        self.assertFalse(self.target.exists())

    def test_tampered_static_file_is_not_published(self):
        (self.site / "index.html").write_text("tampered", encoding="utf-8")
        with self.assertRaisesRegex(portal_ops.OpsError, "收据"):
            self.call()
        self.assertFalse(self.target.exists())

    def test_any_runtime_file_in_static_tree_is_rejected(self):
        (self.site / "runtime").mkdir()
        (self.site / "runtime/private.json").write_text("{}", encoding="utf-8")
        self.report = self.inventory()
        with self.assertRaises(portal_ops.OpsError):
            self.call()
        self.assertFalse(self.target.exists())


if __name__ == "__main__":
    unittest.main()
