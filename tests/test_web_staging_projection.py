from base64 import b64decode
from copy import deepcopy
from hashlib import sha256
from pathlib import Path
import json
import sys
from tempfile import TemporaryDirectory
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
from rehearse_web_staging import (
    PUBLISH_WINDOW, PROJECTION_STATES, STAGE_FIXTURE, BROWSER_POST_ID,
    BROWSER_FIXTURE, IMAGE_DRAFT_PREFIX, IMAGE_MOMENT_ID, IMGBED_FIXTURE_ORIGIN,
    PublishError, imgbed_evidence, staging_inputs,
    validated_projection, validate_output,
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

    def validate(self, rows, **options):
        self.source.write_text(json.dumps(rows), encoding="utf-8")
        return validated_projection(self.source, **options)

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

    def test_only_expected_withdrawn_state_accepted_without_sample_fallback(self):
        for state, keys in PROJECTION_STATES.items():
            if state == "browser-published" or state.startswith("moment-imgbed-"):
                continue  # These states have dedicated evidence tests below.
            rows = [row for row in self.rows if int(row["id"]) in keys]
            with self.subTest(state=state):
                fixture = staging_inputs(self.validate(rows, state=state))
                self.assertEqual(set(self.validate(rows, state=state)), keys)
                self.assertEqual(fixture["blog"]["managed"],
                                 [STAGE_FIXTURE[7600011][1]] if 7600011 in keys else [])
                self.assertEqual(fixture["moments"]["managed"],
                                 [STAGE_FIXTURE[7600012][1]] if 7600012 in keys else [])
                self.assertEqual(len(fixture["blog"]["posts"]), int(7600011 in keys))
                self.assertEqual(len(fixture["moments"]["moments"]), int(7600012 in keys))
        for state, rows in [("blog-withdrawn",self.rows[:1]),("moment-withdrawn",self.rows[1:]),
                            ("both",[]),("all-withdrawn",self.rows),("bogus",[])]:
            with self.subTest(state=state), self.assertRaises(PublishError):
                self.validate(rows,state=state)

    def test_image_states_require_proven_original_and_remove_it_on_withdrawal(self):
        image = self.source.parent / "fixture.png"
        pixels = b64decode(
            "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aK9sAAAAASUVORK5CYII="
        )
        image.write_bytes(pixels)
        url = IMGBED_FIXTURE_ORIGIN + "/i/2026/12/p_" + "a" * 32 + ".png"
        receipt = self.source.parent / "fixture-receipt.json"
        row = {"format": 1, "kind": "imgbed_main", "url": url, "mime": "image/png",
               "bytes": len(pixels), "sha256": sha256(pixels).hexdigest()}
        receipt.write_text(json.dumps({**row, "sha256": "0" * 64}), encoding="utf-8")
        with self.assertRaises(PublishError):
            imgbed_evidence(receipt, image)
        receipt.write_text(json.dumps(row), encoding="utf-8")
        proven = imgbed_evidence(receipt, image)

        for state in ("moment-imgbed-published", "moment-imgbed-withdrawn"):
            with self.subTest(state=state):
                keys = PROJECTION_STATES[state]
                rows = [deepcopy(item) for item in self.rows if int(item["id"]) in keys]
                for item in rows:
                    if int(item["id"]) == IMAGE_MOMENT_ID:
                        item.update(markdown=IMAGE_DRAFT_PREFIX + url, revision="2")
                with self.assertRaises(PublishError):
                    self.validate(rows, state=state)
                projection = self.validate(rows, state=state, verified_moment_url=proven)
                self.assertEqual(set(projection), keys)
                snapshot = staging_inputs(projection, verified_moment_url=proven)
                if IMAGE_MOMENT_ID in keys:
                    self.assertEqual(snapshot["moments"]["moments"][0]["photos"],
                                     [{"kind": "imgbed_main", "url": url}])
                    self.assertEqual(snapshot["moments"]["moments"][0]["revision"], 2)
                else:
                    self.assertEqual(snapshot["moments"]["moments"], [])
                    self.assertNotIn(url, json.dumps(snapshot))

    def test_rejects_a_withdrawn_route_even_if_the_renderer_emits_it(self):
        site = self.source.parent / "site"
        static = self.source.parent / "public"
        static.mkdir()
        leaked = site / "blog/portal-stage-blog-first/index.html"
        leaked.parent.mkdir(parents=True)
        leaked.write_text("withdrawn", encoding="utf-8")
        expected = staging_inputs(self.validate(self.rows[1:], state="blog-withdrawn"))
        with self.assertRaisesRegex(PublishError, "未批准的预览输出路径"):
            validate_output(site, static, expected)

    def test_browser_publication_must_be_exact_and_explicit(self):
        known=BROWSER_FIXTURE[BROWSER_POST_ID]
        new={"id":str(BROWSER_POST_ID),"kind":known[0],"slug":known[1],"title":known[2],
             "markdown":known[3],"revision":"2","published_at":str(PUBLISH_WINDOW[0])}
        with self.assertRaises(PublishError):
            self.validate(self.rows+[new])
        view=staging_inputs(self.validate(self.rows+[new],state="browser-published"))
        self.assertEqual(view["blog"]["managed"],[STAGE_FIXTURE[7600011][1],known[1]])
        self.assertEqual(view["blog"]["posts"][1]["revision"],2)
        for bad in [{"title":"Synthetic arbitrary title"},{"markdown":"Synthetic different body."},
                    {"revision":"1"},{"id":"7600111"}]:
            with self.subTest(bad=bad),self.assertRaises(PublishError):
                self.validate(self.rows+[new|bad],state="browser-published")

    def test_rejects_duplicate_json_keys(self):
        encoded = json.dumps(self.rows).replace('"revision": "1"', '"revision": "1", "revision": "1"')
        self.source.write_text(encoded, encoding="utf-8")
        with self.assertRaises(PublishError):
            validated_projection(self.source)


if __name__ == "__main__":
    unittest.main()
