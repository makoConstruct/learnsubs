import hashlib
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import pysubs2
from learnsubs.quality.corpus import import_sample, load_sample, set_eligibility
from learnsubs.quality.schema import load_json


def make_config(folder):
    folder = Path(folder)
    (folder / "video.bin").write_bytes(b"synthetic media")
    subs = pysubs2.SSAFile()
    subs.events = [pysubs2.SSAEvent(start=0, end=1000, text="水"),
                   pysubs2.SSAEvent(start=500, end=1500, text="水"),
                   pysubs2.SSAEvent(start=1500, end=2000, text=r"{\i1}（音）\N水")]
    subs.save(str(folder / "native.ass"))
    (folder / "english.srt").write_text("1\n00:00:00,000 --> 00:00:02,000\nwater water [sound] water\n", encoding="utf-8")
    return {"sample_id": "demo", "media_path": str(folder / "video.bin"), "audio_stream": 0,
            "clip_origin_seconds": 0, "language": "ja", "split": "development",
            "scene": {"start": 0, "end": 2, "context_start": 0, "context_end": 2, "family": "scene-a"},
            "tracks": {"native": {"path": str(folder / "native.ass"), "offset_seconds": 0},
                       "english": {"path": str(folder / "english.srt"), "offset_seconds": 0}}}


class CorpusTest(unittest.TestCase):
    def test_lossless_repeat_markup_original_bytes_and_revision(self):
        with tempfile.TemporaryDirectory() as d:
            config = make_config(d)
            root = Path(d) / "corpus"
            p = import_sample(root, config)
            s = load_json(p)
            cues = s["tracks"]["native"]["cues"]
            self.assertEqual([c["text"] for c in cues], ["水", "水", "（音）\n水"])
            self.assertEqual(cues[2]["raw"], r"{\i1}（音）\N水")
            self.assertNotIn(str(Path(d)), p.read_text())
            sha = hashlib.sha256(Path(config["tracks"]["native"]["path"]).read_bytes()).hexdigest()
            self.assertEqual((root / "originals" / sha).read_bytes(), Path(config["tracks"]["native"]["path"]).read_bytes())
            self.assertEqual(import_sample(root, config), p)
            reviewed = set_eligibility(root, s["revision"], verdict="accepted", reviewer="jmz", note="checked audio")
            self.assertNotEqual(reviewed, p)
            self.assertEqual(load_json(reviewed)["parent_revision"], s["revision"])
            self.assertEqual(load_sample(root, s["revision"])["eligibility"]["status"], "unreviewed")

    def test_boundary_choices_clip_coordinates_and_split_guard(self):
        with tempfile.TemporaryDirectory() as d:
            config = make_config(d)
            root = Path(d) / "corpus"
            config["clip_origin_seconds"] = 100
            for track in config["tracks"].values():
                track["offset_seconds"] = 100
            config["scene"] = {"start": 100.8, "end": 101.2, "context_start": 100, "context_end": 102, "family": "scene-a"}
            with self.assertRaisesRegex(ValueError, "boundary"):
                import_sample(root, config)
            config["tracks"]["native"]["boundary_choices"] = {"0": "include", "1": "include"}
            config["tracks"]["english"]["boundary_choices"] = {"0": "include"}
            s = load_json(import_sample(root, config))
            self.assertEqual(s["tracks"]["native"]["selected_cue_ids"], ["0", "1"])
            self.assertEqual(s["tracks"]["native"]["context_cue_ids"], ["2"])
            self.assertEqual(s["tracks"]["native"]["cues"][0]["start_ms"], 0)
            config["split"] = "heldout"
            with self.assertRaisesRegex(ValueError, "split"):
                import_sample(root, config)

    def test_invalid_and_changed_input(self):
        with tempfile.TemporaryDirectory() as d:
            config = make_config(d)
            root = Path(d) / "corpus"
            original = Path(config["tracks"]["native"]["path"])
            p = import_sample(root, config)
            original.write_text(original.read_text().replace("水", "火"))
            self.assertNotEqual(import_sample(root, config), p)
            del config["tracks"]["native"]
            with self.assertRaises(ValueError):
                import_sample(root, config)

    def test_concurrent_source_change_is_rejected(self):
        from learnsubs.quality import corpus
        with tempfile.TemporaryDirectory() as d:
            config = make_config(d)
            original = corpus._fingerprint
            def changing(path):
                result = original(path)
                if Path(path).name == "video.bin":
                    Path(path).write_bytes(b"changed")
                return result
            with patch.object(corpus, "_fingerprint", side_effect=changing), self.assertRaisesRegex(ValueError, "changed"):
                import_sample(Path(d) / "corpus", config)

    def test_negative_srt_timestamp_retains_sign(self):
        with tempfile.TemporaryDirectory() as d:
            config = make_config(d)
            native = Path(d) / "negative.srt"
            native.write_text("1\n-00:00:00,100 --> 00:00:00,500\n水\n", encoding="utf-8")
            config["tracks"]["native"] = {"path": str(native), "offset_seconds": 0,
                                               "boundary_choices": {"0": "include"}}
            result = load_json(import_sample(Path(d) / "corpus", config))
            self.assertEqual(result["tracks"]["native"]["cues"][0]["start_ms"], -100)


if __name__ == "__main__":
    unittest.main()
