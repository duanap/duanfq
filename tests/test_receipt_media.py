"""只读四份合成快照；不建站、不启动网络或载入任何真实内容。"""
import copy
import json
from pathlib import Path
from tempfile import TemporaryDirectory
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
from receipt_media import PublishError, collect_media_references, ROOT


ORIGIN = "https://imgbed.example.invalid"
PUBLIC_URL = ORIGIN + "/i/2026/12/p_" + "a" * 32 + ".png"
BYTES = "private-synthetic-marker"
PRIVATE = ORIGIN + "/o/2026/12/p_" + "a" * 32 + ".png?" + BYTES
REMOTE = {"kind": "imgbed_main", "url": PUBLIC_URL}


class MediaReceiptTests(unittest.TestCase):
    def setUp(self):
        self.temp = TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.folder = Path(self.temp.name) / "inputs"
        self.folder.mkdir()
        self.snapshots = {
            "site": {"format": 1, "revision": 2, "settings": {
                "logo": "leaf", "favicon": "favicon-32", "shareImage": "pet-wide",
                "profile": {"illustration": "desk", "showContact": False, "contactUrl": "", "about": PRIVATE},
                "home": {"desktop": "pet-wide", "mobile": "pet-narrow", "alternate": "desk"},
                "anniversary": {"public": False, "demonstration": True, "showOnHome": False, "figure": PRIVATE},
                "music": {"tracks": [{"enabled": True, "src": "/assets/audio/song0.mp3", "cover": "ocean"}]},
            }},
            "blog": {"format": 1, "posts": [{"id": "first", "cover": "scene0", "markdown": PRIVATE}],
                     "managed": ["first", "withdrawn-but-must-not-read"]},
            "moments": {"format": 1, "moments": [{"id": "public", "cover": "scene0", "photos": ["scene0", "board", REMOTE]}],
                        "managed": ["public", "draft-marker"]},
            "works": {"format": 1, "projects": [{"slug": "work", "icon": "board", "homepageArt": "board",
                                                 "gallery": ["scene0", REMOTE, REMOTE], "visible": True}],
                      "changelogs": [{"id": "log", "project": "work", "description": PRIVATE}],
                      "managedProjects": ["work"], "managedChangelogs": ["log"]},
        }

    def write(self, source=None):
        source = self.snapshots if source is None else source
        for key, payload in source.items():
            (self.folder / (key + ".json")).write_text(json.dumps(payload), encoding="utf-8")

    def collect(self, *, origin=ORIGIN, root=ROOT / "public"):
        return collect_media_references(self.folder, public_root=root, imgbed_origin=origin)

    def test_real_asset_map_sorted_unique_no_unpublished_fallback(self):
        self.write()
        # These inputs intentionally contain untrusted paths; an implementation must NOT read them.
        (self.folder / "draft.json").write_text('{"cover":"' + PRIVATE + '"}')
        actual = self.collect()
        self.assertEqual(actual["format"], 1)
        self.assertEqual(actual["permanent"], [PUBLIC_URL])
        self.assertEqual(actual["local"], sorted(set(actual["local"])))
        for expected in ("/assets/art/scene0.webp", "/assets/art/light/favicon-32.png",
                         "/assets/art/light/leaf.svg", "/assets/art/dark/leaf.svg",
                         "/assets/art/light/pet-wide.webp", "/assets/art/dark/pet-wide.webp",
                         "/assets/art/board.webp", "/assets/art/ocean.webp", "/assets/audio/song0.mp3"):
            self.assertIn(expected, actual["local"])
        self.assertNotIn("/assets/art/light/pair.webp", actual["local"])
        self.assertNotIn("withdrawn", json.dumps(actual))
        self.assertNotIn(BYTES, json.dumps(actual))
        self.assertEqual(self.collect(), actual)

    def test_reject_legacy_original_query_credentials_or_unapproved_origin(self):
        for bad in (
            ORIGIN + "/api/img?url=" + BYTES,
            PRIVATE,
            PUBLIC_URL + "?" + BYTES,
            PUBLIC_URL + "#opaque",
            PUBLIC_URL.replace("/i/", "/t/"),
            PUBLIC_URL.replace("/12/", "/13/"),
            PUBLIC_URL.replace("imgbed.example.invalid", "mismatched.example.invalid"),
            PUBLIC_URL.replace("imgbed.example.invalid", BYTES + "@imgbed.example.invalid"),
            PUBLIC_URL + "\n",
        ):
            with self.subTest(bad=bad):
                sample = copy.deepcopy(self.snapshots)
                sample["blog"]["posts"][0]["cover"] = {"kind": "imgbed_main", "url": bad}
                self.write(sample)
                with self.assertRaises(PublishError) as error:
                    self.collect()
                self.assertNotIn(BYTES, str(error.exception))
        self.write()
        with self.assertRaisesRegex(PublishError, "永久主图"):
            self.collect(origin=None)

    def test_private_unknown_or_missing_managed_structure_fails_closed(self):
        for key, change in (
            ("blog", lambda snap: snap["posts"][0].update(draft=True)),
            ("blog", lambda snap: snap["posts"][0].update(cover="../draft")),
            ("blog", lambda snap: snap["posts"][0].update(cover="retired-never-existed")),
            ("site", lambda snap: snap["settings"]["profile"].update(contactUrl=PRIVATE)),
            ("site", lambda snap: snap["settings"]["anniversary"].update(showOnHome=True)),
            ("site", lambda snap: snap["settings"]["music"]["tracks"][0].update(enabled=False)),
            ("works", lambda snap: snap["projects"][0].update(visible=False)),
            ("works", lambda snap: snap["projects"][0].update(slug="unmanaged")),
            ("works", lambda snap: snap["projects"][0].update(gallery={})),
            ("moments", lambda snap: snap.update(format=2)),
        ):
            with self.subTest(key=key, change=change):
                sample = copy.deepcopy(self.snapshots)
                change(sample[key])
                self.write(sample)
                with self.assertRaises(PublishError) as error:
                    self.collect()
                self.assertNotIn(BYTES, str(error.exception))
        self.write()
        (self.folder / "works.json").unlink()
        with self.assertRaisesRegex(PublishError, "works快照"):
            self.collect()
        self.write()
        (self.folder / "works.json").write_text('{"format":1,"format":2}', encoding="utf-8")
        with self.assertRaisesRegex(PublishError, "works快照"):
            self.collect()


if __name__ == "__main__":
    unittest.main()
