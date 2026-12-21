from copy import deepcopy
from pathlib import Path
import json
import sys
from tempfile import TemporaryDirectory
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
from rehearse_web_staging import (
    PUBLISH_WINDOW, STAGE_FIXTURE, PublishError, staging_inputs, validated_projection,
)


class ProjectionTests(unittest.TestCase):
    def setUp(self):
        tmp = TemporaryDirectory(prefix="synthetic-projection-")
        self.addCleanup(tmp.cleanup)
        self.source = Path(tmp.name) / "projection.json"
        self.rows = [
            {"id": str(id_), "kind": row[0], "slug": row[1], "title": row[2],
             "markdown": row[3], "revision": "1", "published_at": str(PUBLISH_WINDOW[0] + idx)}
            for idx, (id_, row) in enumerate(STAGE_FIXTURE.items())
        ]

    def validate(self, rows):
        self.source.write_text(json.dumps(rows), encoding="utf-8")
        return validated_projection(self.source)

    def test_approves_only_fixed_content_and_keeps_modes_separate(self):
        verified = staging_inputs(self.validate(list(reversed(self.rows))))
        self.assertEqual(verified["blog"]["posts"][0]["id"], "portal-stage-blog-first")
        self.assertEqual(verified["moments"]["moments"][0]["text"], "Synthetic moment body v1.")
        self.assertEqual(verified["moments"]["moments"][0]["date"], "2026-12-21")
        self.assertEqual(staging_inputs(None)["blog"]["posts"][0]["id"], "staging-synthetic-post")

    def test_refuses_other_records_metadata_and_draft_or_unsafe_timestamps(self):
        for field, value in [
            ("id", "7600012"), ("kind", "moment"), ("slug", "user-post"), ("title", "Unapproved"),
            ("markdown", "Synthetic blog body v1. Extra"), ("revision", "2"), ("draft", True),
            ("published_at", str(PUBLISH_WINDOW[0] - 1)), ("published_at", str(PUBLISH_WINDOW[1])),
            ("published_at", "9e16"), ("published_at", True), ("contact", "not permitted"),
        ]:
            with self.subTest(field=field, value=value), self.assertRaises(PublishError):
                supplied = deepcopy(self.rows)
                supplied[0][field] = value
                self.validate(supplied)
        for rows in [self.rows[:1], self.rows + self.rows[:1], {"data": self.rows}]:
            with self.assertRaises(PublishError):
                self.validate(rows)

    def test_rejects_duplicate_json_keys(self):
        encoded = json.dumps(self.rows).replace('"revision": "1"', '"revision": "1", "revision": "1"')
        self.source.write_text(encoded, encoding="utf-8")
        with self.assertRaises(PublishError):
            validated_projection(self.source)


if __name__ == "__main__":
    unittest.main()
