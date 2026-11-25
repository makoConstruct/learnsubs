"""The tracer (trace.py): nothing without a recording, JSON lines and kept files inside one; and what the stages record
in one, on offline fixtures."""
import asyncio
import contextlib
import io
import json
import os
import tempfile
import unittest
import unittest.mock
from pathlib import Path

import numpy as np

from learnsubs import influence, job, langs, source_timing, sync, trace, transcribe
from learnsubs.pair import pair_section
from tests import test_influence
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

    def test_notes_never_raise(self):
        """A recorded job takes the course an unrecorded one would: what JSON lacks is null, or a trace.error."""
        with trace.recording(self.d):
            trace.note("scores", z=float("nan"), lags=[float("inf"), np.float64(-np.inf), np.float32(0.5)],
                       spans=np.array([[0, 1200]]), pair=(1, 2))
            trace.note("odd", styles={"Sign"})
            trace.keep(self.d / "missing.srt", "tr.before-sync")
        scores, odd, kept = records(self.d)
        self.assertEqual(scores, {"kind": "scores", "at": scores["at"], "z": None, "lags": [None, None, 0.5],
                                  "spans": [[0, 1200]], "pair": [1, 2]})
        self.assertEqual((odd["kind"], odd["of"]), ("trace.error", "odd"))
        self.assertIn("set", odd["error"])
        self.assertEqual((kept["kind"], kept["of"], kept["label"]), ("trace.error", "keep", "tr.before-sync"))
        self.assertIn("FileNotFoundError", kept["error"])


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

    def test_a_translation_boundary_names_its_cut(self):
        """Its place among the cuts given (those outside the segment counted) and its time before it was snapped."""
        seg = {"start": 0.0, "end": 4.0, "text": "Hello there friend. How are you today"}
        cues, _ = self.boundaries(seg, cuts=[-3.0, 1.45, 9.0])
        noted = [(r["why"], r.get("cut")) for r in records(self.d, "transcribe.boundary")]
        self.assertEqual(noted, [("segment", None), ("translation", {"index": 1, "t": 1450})])
        words = [{"word": w, "start": i * 0.5, "end": i * 0.5 + 0.4} for i, w in enumerate(seg["text"].split())]
        self.assertEqual(transcribe.sentence_cues(seg, words, cuts=[-3.0, 1.45, 9.0]), cues)  # the same unrecorded

    def test_of_two_cuts_at_one_time_a_boundary_names_the_one_it_was_made_at(self):
        """Consecutive translation cues starting together make two cuts at one time: the line is cut once, at the first,
        and its boundary names that cut's place, not another's of the same time."""
        seg = {"start": 0.0, "end": 4.0, "text": "Hello there friend. How are you today"}
        for cuts, index in (([-3.0, 1.45, 1.45, 9.0], 1), ([1.45, 1.45], 0)):
            with self.subTest(cuts):
                (self.d / "trace.jsonl").unlink(missing_ok=True)
                cues, boundaries = self.boundaries(seg, cuts=cuts)
                self.assertEqual([c[2] for c in cues], ["Hello there friend.", "How are you today"])
                noted = [(r["why"], r.get("cut")) for r in records(self.d, "transcribe.boundary")]
                self.assertEqual(noted, [("segment", None), ("translation", {"index": index, "t": 1450})])
                words = [{"word": w, "start": i * 0.5, "end": i * 0.5 + 0.4} for i, w in enumerate(seg["text"].split())]
                self.assertEqual(transcribe.sentence_cues(seg, words, cuts=cuts), cues)

    def test_the_transcript_notes_the_cuts_it_takes_from_the_translation(self):
        """transcript_srt: each cut between the translation's spoken cues, with the cue it starts (its place among
        tr.srt's cues, a "[music]" cue skipped but counted), and nothing noted, nor the file changed, unrecorded."""
        (self.d / "tr.srt").write_text("1\n00:00:01,000 --> 00:00:02,000\nHello.\n\n"
                                       "2\n00:00:02,500 --> 00:00:03,000\n[music]\n\n"
                                       "3\n00:00:04,000 --> 00:00:05,000\n<i>Bye</i> now.\n\n", encoding="utf-8")
        # One segment across the cut at 3 s, so the file has lines a recording could change.
        res = {"segments": [{"start": 1.0, "end": 5.0, "text": "こんにちは。またね。"}],
               "words": [{"word": "こんにちは。", "start": 1.0, "end": 2.0}, {"word": "またね。", "start": 3.5, "end": 4.5}],
               "sound": [{"start": 0.0, "end": 6.0}], "subtitle_support": [], "cost": 0.0}
        with unittest.mock.patch.object(transcribe, "transcribe_section", return_value=res), \
                contextlib.redirect_stdout(io.StringIO()):
            transcribe.transcript_srt(self.d, langs.get("ja"))
            unrecorded = (self.d / "src.srt").read_bytes()
            self.assertEqual(records(self.d), [])
            with trace.recording(self.d):
                transcribe.transcript_srt(self.d, langs.get("ja"))
        self.assertEqual(unrecorded.decode().split("\n\n")[:2], ["1\n00:00:01,000 --> 00:00:02,000\nこんにちは。",
                                                                "2\n00:00:03,500 --> 00:00:05,000\nまたね。"])
        self.assertEqual((self.d / "src.srt").read_bytes(), unrecorded)
        [noted] = records(self.d, "transcribe.cuts")
        self.assertEqual(noted["cuts"], [{"t": 3000, "cue": 2, "start": 4000, "end": 5000, "text": "Bye now."}])
        cut = [r.get("cut") for r in records(self.d, "transcribe.boundary")]
        self.assertEqual(cut, [None, {"index": 0, "t": 3000}])

    def test_a_long_segment_is_cut_at_punctuation(self):
        cues, boundaries = self.boundaries({"start": 0.0, "end": 10.0, "text": " ".join(
            ["One two three four five six seven eight nine.", "Ten eleven twelve thirteen fourteen fifteen sixteen"])})
        self.assertEqual(len(cues), 2)
        self.assertEqual(boundaries, [(0, "segment"), (4500, "punctuation")])

    def test_a_long_segment_without_punctuation_is_cut_at_its_widest_pause(self):
        """With no mark to cut at, a segment longer than MAX_CUE_S is cut between two words, where the speech stops
        longest (TIE_S: here every pause is as long, and the one nearest the middle is taken), and that boundary is a
        pause. Without the words' times there is nowhere to cut, and it stays one line longer than MAX_CUE_S."""
        seg = {"start": 0.0, "end": 12.0, "text": " ".join(f"word{i}" for i in range(24))}
        self.assertGreater(seg["end"] - seg["start"], transcribe.MAX_CUE_S)
        cues, boundaries = self.boundaries(seg)
        self.assertEqual([c[2] for c in cues], [" ".join(f"word{i}" for i in range(12)),
                                                " ".join(f"word{i}" for i in range(12, 24))])
        self.assertEqual(boundaries, [(0, "segment"), (6000, "pause")])
        self.assertEqual([c[2] for c in transcribe.sentence_cues(seg, [])], [seg["text"]])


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
        self.assertEqual((recorded["dir"], placement["dir"]), (d.name, d.name))

    def test_a_recording_changes_nothing_pairing_writes(self):
        d, _ = self.paired(choose=True)
        recorded = (d / "units.json").read_bytes()
        (d / "units.json").unlink()
        with contextlib.redirect_stdout(io.StringIO()):
            pair_section(d, FR, tr=EN, choose=True)
        self.assertEqual((d / "units.json").read_bytes(), recorded)

    def test_pairing_records_its_longest_unit_beside_15_s(self):
        d, units = self.paired(choose=True)
        [check] = records(d, "check")
        longest = max(u["end"] - u["start"] for u in units)
        self.assertEqual(check, {"kind": "check", "at": check["at"], "name": "unit.longest_s", "dir": d.name,
                                 "value": longest, "op": "<=", "threshold": 15, "pass": True})

    def test_pairing_without_a_choice_records_no_placement(self):
        d, _ = self.paired(choose=False)
        self.assertTrue(records(d, "pair.units"))
        self.assertFalse(records(d, "pair.placement"))


class SyncTest(unittest.TestCase):
    def test_a_sync_that_moves_nothing_records_the_fit_it_was_held_to(self):
        d = Path(self.enterContext(tempfile.TemporaryDirectory()))
        srt = d / "src.srt"
        srt.write_text("".join(f"{i}\n00:00:{2 * i:02d},000 --> 00:00:{2 * i + 1:02d},000\nLine\n\n"
                               for i in range(1, 20)))
        before = srt.read_bytes()
        rng = np.random.default_rng(0)
        with trace.recording(d):
            self.assertIsNone(sync.sync_srt(srt, (rng.random(3000) > 0.5).astype(float)))
        self.assertEqual(srt.read_bytes(), before)
        fit, mapped = records(d)
        self.assertEqual((fit["kind"], fit["reference"], fit["shift_s"]), ("sync.fit", "audio", 0.0))
        self.assertEqual(set(fit), {"kind", "at", "reference", "rate", "lag_s", "z", "z0", "shift_s", "best_ratio",
                                    "best_ratio_z", "identity_z", "thresholds"})
        self.assertEqual(fit["thresholds"]["min_z"], sync.MIN_Z)
        self.assertEqual((mapped["kind"], mapped["side"], mapped["moved"]), ("sync.map", "src", False))


class InfluenceTraceTest(unittest.TestCase):
    """Two translations are scored at once, so each of influence's notes names the directory it is about."""
    setUp = test_influence.InfluenceTest.setUp  # Jev answered offline; not a subclass, whose tests would run again

    def test_influence_records_name_their_translations_directory(self):
        d = self.temp / "gloss-de"
        d.mkdir()
        unit = test_influence.unit
        units = [unit(0, 0.0, 1.0, "Tu viens", "Are you coming"), unit(1, 1.5, 2.5, "demain ?", "tomorrow?"),
                 unit(2, 10.0, 11.0, "Oui", "Yes")]
        (d / "units.json").write_text(json.dumps(units))
        self.crossing = {("Are you coming", "tomorrow?")}
        with contextlib.redirect_stdout(io.StringIO()), trace.recording(d):
            asyncio.run(influence.run_section(d, test_influence.FR, modes=("ctx_claims",), max_questions=100))
        made = [r for r in records(d) if r["kind"] != "check" or r["name"] == "questions"]
        self.assertEqual([(r["kind"], r.get("why")) for r in made],
                         [("influence.merge", "gap"), ("influence.merge", "crossed"), ("check", None),
                          ("influence.directions", None), ("influence.raw", None), ("influence.directions", None),
                          ("influence.raw", None), ("influence.hosts", None), ("influence.hosts", None)])
        self.assertEqual({r["dir"] for r in made}, {"gloss-de"})
        self.assertEqual((made[1]["into"], made[1]["from"]), (0, [0, 1]))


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

    def test_a_transcripts_untimed_words_and_longest_line_are_recorded(self):
        """Informational: a line no transcript words match leaves its words untimed, and a long one is shown long."""
        d = Path(self.enterContext(tempfile.TemporaryDirectory()))
        (d / "src.srt").write_text("1\n00:00:01,000 --> 00:00:02,000\nBonjour\n\n"
                                   "2\n00:00:03,000 --> 00:00:11,500\nAu revoir\n\n")
        (d / "transcript.json").write_text(json.dumps({"words": [{"word": "Bonjour", "start": 1.1, "end": 1.8}],
                                                       "segments": [{"text": "Bonjour", "start": 1, "end": 2}]}))
        with contextlib.redirect_stdout(io.StringIO()), trace.recording(d):
            source_timing.asr_section(d, langs.get("fr"))
        untimed, longest = records(d, "check")
        self.assertEqual(untimed, {"kind": "check", "at": untimed["at"], "name": "untimed.words", "value": 2,
                                   "op": "<=", "threshold": 0, "pass": False})
        self.assertEqual(longest, {"kind": "check", "at": longest["at"], "name": "line.published_longest_s",
                                   "value": 8.5, "op": "<=", "threshold": transcribe.MAX_CUE_S, "pass": False})

    def test_a_transcript_the_aligner_timed_counts_the_words_it_could_not_time_and_its_lines_as_published(self):
        """Cantonese's words were timed by the aligner (align.chunk_words): one it couldn't time was put beside its
        neighbours with no score, so every line's words find times, and it is counted as untimed here (as the aligner's
        own note align.chunks counts it). The longest line is the published one, framed by its words, not its cut."""
        d = Path(self.enterContext(tempfile.TemporaryDirectory()))
        # 我哋走啦，OK。 "Let's go, OK.", its cut 1 s to 6 s; OK a word the aligner put beside its neighbours
        (d / "src.srt").write_text("1\n00:00:01,000 --> 00:00:06,000\n我哋走啦，OK。\n\n", encoding="utf-8")
        (d / "transcript.json").write_text(json.dumps({"words": [
            {"word": "我哋", "start": 1.5, "end": 1.9, "score": 0.6},
            {"word": "走啦", "start": 1.9, "end": 2.3, "score": 0.4},
            {"word": "OK。", "start": 2.3, "end": 2.6, "score": None}],
            "segments": [{"text": "我哋走啦，OK。", "start": 1, "end": 6}]}, ensure_ascii=False), encoding="utf-8")
        with contextlib.redirect_stdout(io.StringIO()), trace.recording(d):
            source_timing.asr_section(d, langs.in_script(langs.get("yue"), "Hant"))
        untimed, longest = records(d, "check")
        self.assertEqual((untimed["name"], untimed["value"], untimed["pass"]), ("untimed.words", 1, False))
        self.assertEqual((longest["name"], longest["value"], longest["pass"]), ("line.published_longest_s", 1.1, True))

    def test_alignment_checks_say_whether_they_applied(self):
        d = Path(self.enterContext(tempfile.TemporaryDirectory()))
        result = {"offset_stats": {"within_0.3s": 0.1, "cues_used": 3}, "cues": [{"words": [{"score": 0.2}]}]}
        with trace.recording(d):
            job.check_alignment(result)  # too few lines to judge: passes
        checks = records(d, "check")
        self.assertEqual([(c["name"], c["pass"], c["applies"]) for c in checks],
                         [("alignment.fit", False, False), ("alignment.confidence", False, False),
                          ("alignment.unwritten", True, False), ("alignment.local_fit", False, False)])

    def test_the_floors_are_what_the_checks_trace(self):
        d = Path(self.enterContext(tempfile.TemporaryDirectory()))
        result = {"offset_stats": {"within_0.3s": 0.9, "cues_used": 30}, "cues": [{"words": [{"score": 0.8}]}] * 30}
        with trace.recording(d):
            job.check_alignment(result)
        checks = {c["name"]: c for c in records(d, "check")}
        self.assertEqual(checks["alignment.fit"]["threshold"], job.MIN_FIT)
        self.assertEqual(checks["alignment.confidence"]["threshold"], job.MIN_CONFIDENCE)

    def test_the_share_of_words_the_model_did_not_write_is_a_number_that_never_fails(self):
        d = Path(self.enterContext(tempfile.TemporaryDirectory()))
        result = {"offset_stats": {"within_0.3s": 0.9, "cues_used": 30},
                  "cues": [{"words": [{"score": 0.05}] * 3 + [{"score": 0.8}]}] * 30,
                  "guard": {"lines": 30, "before_cue": 15, "moved": []}}
        with trace.recording(d):
            self.assertIsNotNone(job.check_alignment(result))  # 15 of 30 lines found before their cue: a warning
        checks = {c["name"]: c for c in records(d, "check")}
        self.assertEqual([checks["alignment.unwritten"][k] for k in ("value", "op", "threshold", "pass", "applies")],
                         [0.75, "", None, True, False])
        self.assertEqual([checks["alignment.before_cue"][k] for k in ("value", "op", "threshold", "pass", "applies")],
                         [0.5, "<=", job.MAX_BEFORE_CUE, False, True])
        # without a stretch's own share (an older result), the whole file's stands for it
        self.assertEqual([checks["alignment.local_fit"][k] for k in ("value", "op", "threshold", "pass", "applies")],
                         [0.9, ">=", job.MIN_LOCAL_FIT, True, True])


if __name__ == "__main__":
    unittest.main()
