"""The tracer (trace.py): nothing without a recording, JSON lines and kept files inside one; and what the stages record
in one, on offline fixtures."""
import contextlib
import io
import json
import os
import tempfile
import unittest
from pathlib import Path

from learnsubs import job, trace, transcribe
from learnsubs.pair import pair_section
from tests.test_placement import EARLY, EN, FR, aligned, translation


def records(d: Path, kind: str | None = None) -> list[dict]:
    path = d / "trace.jsonl"
    rows = [json.loads(line) for line in path.read_text().splitlines()] if path.exists() else []
    return [r for r in rows if kind is None or r["kind"] == kind]


class TracerTest(unittest.TestCase):
    def setUp(self):
        self.d = Path(self.enterContext(tempfile.TemporaryDirectory()))

    def test_outside_a_recording_nothing_is_written(self):
        cwd = os.getcwd()
        os.chdir(self.d)
        self.addCleanup(os.chdir, cwd)
        (self.d / "tr.srt").write_text("text")
        self.assertFalse(trace.active())
        self.assertIsNone(trace.note("anything", x=1))
        self.assertIsNone(trace.keep(self.d / "tr.srt", "tr.before-sync"))
        self.assertEqual([p.name for p in self.d.rglob("*")], ["tr.srt"])

    def test_each_note_is_a_json_line_with_its_kind_and_time(self):
        with trace.recording(self.d):
            self.assertTrue(trace.active())
            trace.note("first", x=1, spans=[[0, 1200]])
            trace.note("second", why="gap")
        self.assertFalse(trace.active())
        first, second = records(self.d)
        self.assertEqual(first, {"kind": "first", "at": first["at"], "x": 1, "spans": [[0, 1200]]})
        self.assertEqual((second["kind"], second["why"]), ("second", "gap"))
        self.assertIsInstance(first["at"], int)
        self.assertLessEqual(0, first["at"])
        self.assertLessEqual(first["at"], second["at"])

    def test_keep_copies_the_file_as_it_is_then(self):
        srt = self.d / "tr.srt"
        srt.write_text("before")
        with trace.recording(self.d):
            trace.keep(srt, "tr.before-sync")
        srt.write_text("after")
        self.assertEqual((self.d / "kept" / "tr.before-sync.srt").read_text(), "before")

    def test_a_nested_recording_replaces_the_outer_one_until_it_ends(self):
        outer, inner = self.d / "outer", self.d / "inner"
        outer.mkdir()
        inner.mkdir()
        with trace.recording(outer):
            trace.note("a")
            with self.assertRaises(RuntimeError), trace.recording(inner):
                trace.note("b")
                raise RuntimeError("the inner one ends anyway")
            trace.note("c")
        self.assertFalse(trace.active())
        self.assertEqual([r["kind"] for r in records(outer)], ["a", "c"])
        self.assertEqual([r["kind"] for r in records(inner)], ["b"])


class BoundaryTest(unittest.TestCase):
    """transcribe.sentence_cues: why each transcript line starts where it does."""

    def setUp(self):
        self.d = Path(self.enterContext(tempfile.TemporaryDirectory()))

    def boundaries(self, seg, cuts=()):
        words = [{"word": w, "start": i * 0.5, "end": i * 0.5 + 0.4} for i, w in enumerate(seg["text"].split())]
        with trace.recording(self.d):
            cues = transcribe.sentence_cues(seg, words, cuts=cuts)
        return cues, [(r["t"], r["why"]) for r in records(self.d, "transcribe.boundary")]

    def test_a_translation_cut_is_a_boundary_of_its_own(self):
        cues, boundaries = self.boundaries({"start": 0.0, "end": 4.0, "text": "Hello there friend. How are you today"},
                                           cuts=[1.45])
        self.assertEqual([c[2] for c in cues], ["Hello there friend.", "How are you today"])
        self.assertEqual(boundaries, [(0, "segment"), (1500, "translation")])

    def test_a_long_segment_is_cut_at_punctuation(self):
        cues, boundaries = self.boundaries({"start": 0.0, "end": 10.0, "text": " ".join(
            ["One two three four five six seven eight nine.", "Ten eleven twelve thirteen fourteen fifteen sixteen"])})
        self.assertEqual(len(cues), 2)
        self.assertEqual(boundaries, [(0, "segment"), (4500, "punctuation")])

    def test_a_long_segment_without_punctuation_is_not_cut(self):
        """sentence_cues makes no hard cut past MAX_CUE_S: with nowhere to cut, the segment stays one line longer than
        MAX_CUE_S, and its only boundary is its own start."""
        seg = {"start": 0.0, "end": 12.0, "text": " ".join(f"word{i}" for i in range(24))}
        self.assertGreater(seg["end"] - seg["start"], transcribe.MAX_CUE_S)
        cues, boundaries = self.boundaries(seg)
        self.assertEqual([c[2] for c in cues], [seg["text"]])
        self.assertEqual(boundaries, [(0, "segment")])


class PairTest(unittest.TestCase):
    def paired(self, choose):
        d = Path(self.enterContext(tempfile.TemporaryDirectory()))
        stamp = lambda s: f"{int(s // 3600):02d}:{int(s // 60 % 60):02d}:{int(s % 60):02d},{round(s * 1000) % 1000:03d}"
        (d / "tr.srt").write_text("".join(f"{i}\n{stamp(c['start'])} --> {stamp(c['end'])}\n{c['text']}\n\n"
                                          for i, c in enumerate(translation(lambda i: -1.5), 1)))
        (d / "src_aligned.json").write_text(json.dumps({"cues": aligned(EARLY)}))
        with contextlib.redirect_stdout(io.StringIO()), trace.recording(d):
            units = pair_section(d, FR, tr=EN, choose=choose)
        return d, units

    def test_pairing_records_its_units_and_with_a_choice_the_placement(self):
        d, units = self.paired(choose=True)
        [recorded] = records(d, "pair.units")
        self.assertEqual(recorded["units"],
                         [{"id": u["id"], "src_cues": [u["id"]], "tr_cues": [u["id"]]} for u in units])
        [placement] = records(d, "pair.placement")
        self.assertIs(placement["moved"], True)
        self.assertGreater(placement["z_moved"], placement["z_kept"])

    def test_pairing_without_a_choice_records_no_placement(self):
        d, _ = self.paired(choose=False)
        self.assertTrue(records(d, "pair.units"))
        self.assertFalse(records(d, "pair.placement"))


class CheckTest(unittest.TestCase):
    def test_coverage_is_recorded_beside_its_threshold(self):
        d = Path(self.enterContext(tempfile.TemporaryDirectory()))
        srt = d / "tr.srt"
        srt.write_text("1\n00:00:01,000 --> 00:00:02,000\nLine\n\n")
        with trace.recording(d), self.assertRaises(job.Refused):
            job.check_coverage(srt, {"cues": [(1000, 2000, "a"), (5000, 9000, "b")]})
        [check] = records(d, "check")
        self.assertEqual(check, {"kind": "check", "at": check["at"], "name": "coverage", "value": 0.2, "op": ">=",
                                 "threshold": 0.5, "pass": False})


if __name__ == "__main__":
    unittest.main()
