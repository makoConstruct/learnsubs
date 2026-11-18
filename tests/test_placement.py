"""Supplied subtitles on their source's timeline: synced to its line starts wherever they are added
(ingest.sync_translation), then placed with the source's per-line shifts or as they are, by which lines up better with
the spoken source lines (pair.choose_placement)."""
import contextlib
import io
import json
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

import numpy as np

from learnsubs import ingest, langs
from learnsubs.pair import build_units, choose_placement, pair_section, place

FR = SimpleNamespace(code="fr", cue_sep=" ")  # all build_units reads of the spoken language
EN = langs.translation("en")


def speech(n=60):
    """Where n lines are said (s): 4 s apart on average, but not evenly (3 to 5 s), and 1 to 2.8 s long. Evenly spaced
    starts would match each other at every 4 s of lag as well as at zero, which leaves zero lag no clearer than the
    rest of the curve."""
    rng = np.random.default_rng(3)
    starts = 2.0 + np.concatenate([[0.0], np.cumsum(rng.uniform(3.0, 5.0, n - 1))])
    return [(round(float(s), 3), round(float(s + d), 3)) for s, d in zip(starts, rng.uniform(1.0, 2.8, n))]


def aligned(shifts):
    """The aligned source: a line where each is said, `offset` its shift (its own time is that much earlier)."""
    return [{"start": start, "end": end, "offset": shift, "text": f"Ligne {i}",
             "words": [{"surface": f"Ligne {i}"}]}
            for i, ((start, end), shift) in enumerate(zip(speech(), shifts))]


def translation(late):
    """A translation line for each source line, `late(i)` s after it is said."""
    return [{"start": round(start + late(i), 3), "end": round(end + late(i), 3), "text": f"Line {i}"}
            for i, (start, end) in enumerate(speech())]


EARLY = [1.5] * 60  # the source's own times 1.5 s before its speech
DRIFT = [round(float(x), 3) for x in np.linspace(0.25, -1.5, 60)]  # from 0.25 s early to 1.5 s late


class ChoosePlacementTest(unittest.TestCase):
    def test_subtitles_sharing_the_sources_timing_are_moved_with_it(self):
        moved, z_moved, z_as_is = choose_placement(aligned(EARLY), translation(lambda i: -1.5))
        self.assertTrue(moved)
        self.assertGreater(z_moved, z_as_is)

    def test_subtitles_already_on_the_audio_are_left(self):
        moved, z_moved, z_as_is = choose_placement(aligned(EARLY), translation(lambda i: 0.0))
        self.assertFalse(moved)
        self.assertGreater(z_as_is, z_moved)

    def test_a_drifting_source_with_subtitles_on_the_audio_leaves_them(self):
        moved, z_moved, z_as_is = choose_placement(aligned(DRIFT), translation(lambda i: 0.0))
        self.assertFalse(moved)
        self.assertGreater(z_as_is, z_moved)

    def test_no_shift_means_no_choice(self):
        self.assertEqual(choose_placement(aligned([0] * 60), translation(lambda i: 1.5)), (True, 0.0, 0.0))

    def test_placed_lines_pair_with_their_own_source_lines(self):
        for shifts, late in ((EARLY, lambda i: -1.5), (EARLY, lambda i: 0.0), (DRIFT, lambda i: 0.0),
                             (DRIFT, lambda i: -DRIFT[i])):
            with self.subTest(shifts=shifts[:2], late=late(0)):
                cues, tr = aligned(shifts), translation(late)
                units = build_units(cues, place(cues, tr, choose_placement(cues, tr)[0]), FR, EN)
                self.assertEqual([({w["cue"] for w in u["src_words"]}, {w["cue"] for w in u["tr_words"]}) for u in units],
                                 [({i}, {i}) for i in range(60)])

    def test_moving_takes_each_line_by_its_nearest_source_lines_shift(self):
        cues = aligned(DRIFT)
        tr = translation(lambda i: -DRIFT[i] + 0.2)  # each a little after its source line's own start
        self.assertEqual([(c["start"], c["end"]) for c in place(cues, tr, True)],
                         [(round(start + 0.2, 3), round(end + 0.2, 3)) for start, end in speech()])
        self.assertEqual(place(cues, tr, False), tr)


class PairSectionTest(unittest.TestCase):
    def section(self, shifts, late, choose):
        """pair_section on the lines above: what it printed, and the translation's lines as it paired them."""
        d = Path(self.enterContext(tempfile.TemporaryDirectory()))
        stamp = lambda s: f"{int(s // 3600):02d}:{int(s // 60 % 60):02d}:{int(s % 60):02d},{round(s * 1000) % 1000:03d}"
        (d / "tr.srt").write_text("".join(f"{i}\n{stamp(c['start'])} --> {stamp(c['end'])}\n{c['text']}\n\n"
                                          for i, c in enumerate(translation(late), 1)))
        (d / "src_aligned.json").write_text(json.dumps({"cues": aligned(shifts)}))
        out = io.StringIO()
        with contextlib.redirect_stdout(out), patch("learnsubs.pair.build_units", wraps=build_units) as paired:
            pair_section(d, FR, tr=EN, choose=choose)
        return out.getvalue(), [(c["start"], c["end"]) for c in paired.call_args.args[1]]

    def test_the_choice_and_both_scores_are_logged(self):
        said, placed = self.section(EARLY, lambda i: -1.5, choose=True)
        self.assertRegex(said, r"(?m)^placement: moved with the source \(z \d+\.\d, as is -?\d+\.\d\)$")
        self.assertEqual(placed, speech())
        said, placed = self.section(EARLY, lambda i: 0.0, choose=True)
        self.assertRegex(said, r"(?m)^placement: left as it is \(z \d+\.\d, moved -?\d+\.\d\)$")
        self.assertEqual(placed, speech())

    def test_without_a_choice_or_a_shift_nothing_is_said_of_placement(self):
        said, placed = self.section(EARLY, lambda i: 0.0, choose=False)  # a gloss: always with its source's lines
        self.assertNotIn("placement", said)
        self.assertEqual(placed, [(round(start + 1.5, 3), round(end + 1.5, 3)) for start, end in speech()])
        said, _ = self.section([0] * 60, lambda i: 0.0, choose=True)
        self.assertNotIn("placement", said)


class GlossLinesTest(unittest.TestCase):
    """A gloss is written a line for each source line, and is paired so: two lines glossed alike stay two, and a line
    glossed without a letter is shown and never asked about. Supplied subtitles are read as before."""

    def paired(self, gloss):
        d = Path(self.enterContext(tempfile.TemporaryDirectory()))
        src = [(1.0, 3.0, "うん"), (2.0, 4.0, "はい"), (6.0, 7.0, "……っ！")]
        (d / "src_aligned.json").write_text(json.dumps({"cues": [
            {"start": a, "end": b, "offset": 0.0, "text": t, "words": [{"surface": t, "core": t, "start": a, "end": b}]}
            for a, b, t in src]}))
        (d / "tr.srt").write_text("1\n00:00:01,000 --> 00:00:03,000\nYes.\n\n2\n00:00:02,000 --> 00:00:04,000\nYes.\n\n"
                                  "3\n00:00:06,000 --> 00:00:07,000\n—!\n\n")
        with contextlib.redirect_stdout(io.StringIO()):
            units = pair_section(d, langs.get("ja"), tr=EN, gloss=gloss)
        self.units = units
        return [[(w["surface"], w["core"], w["cue"]) for w in u["tr_words"]] for u in units]

    def test_a_gloss_keeps_a_line_for_each_source_line(self):
        self.assertEqual(self.paired(gloss=True), [[("Yes.", "Yes", 0), ("Yes.", "Yes", 1)], [("—!", "", 2)]])
        # and says so in each unit: influence.merge_crossed never merges a gloss's lines
        self.assertEqual([u.get("gloss") for u in self.units], [True, True])

    def test_supplied_subtitles_merge_lines_alike_and_leave_out_letterless_ones(self):
        self.assertEqual(self.paired(gloss=False), [[("Yes.", "Yes", 0)], []])
        self.assertEqual([u.get("gloss") for u in self.units], [None, None])


class SyncTranslationTest(unittest.TestCase):
    """A translation's line starts against its source's: too few lines on either side have no meaningful peak."""

    def srt(self, name, spans):
        stamp = lambda ms: f"{ms // 3600000:02d}:{ms // 60000 % 60:02d}:{ms // 1000 % 60:02d},{ms % 1000:03d}"
        path = self.d / name
        path.write_text("".join(f"{i}\n{stamp(s)} --> {stamp(e)}\nLine\n\n" for i, (s, e) in enumerate(spans, 1)))
        return path

    def setUp(self):
        self.d = Path(self.enterContext(tempfile.TemporaryDirectory()))
        rng, t, self.spans = np.random.default_rng(0), 800, []
        while t < 300_000:  # 1-4 s lines over 5 minutes
            d = int(rng.uniform(1000, 4000))
            self.spans.append((t, t + d))
            t += d + int(rng.uniform(500, 4000))

    def sync(self, src_spans, tr_spans):
        """What sync_translation said, and whether it rewrote the translation."""
        src, tr = self.srt("src.srt", src_spans), self.srt("tr.srt", tr_spans)
        before, out = tr.read_bytes(), io.StringIO()
        with contextlib.redirect_stdout(out):
            ingest.sync_translation(tr, src)
        return out.getvalue(), tr.read_bytes() != before

    def test_a_late_translation_is_moved_onto_its_source(self):
        said, moved = self.sync(self.spans, [(s + 35_200, e + 35_200) for s, e in self.spans])
        self.assertTrue(moved)
        self.assertRegex(said, r"^tr: subtitles off the source \(\+35\.2 s\), moved \(confidence \d+\.\d\)\n$")

    def test_a_source_of_one_line_moves_nothing(self):
        """Task 5 measured a one-line source (a transcript of one line at 0:01) moving a translation +87.7 s at
        confidence 6.3: by chance, over the onset sync's own thresholds."""
        one, tr = [(1000, 2000)], [(s - 20_000, e - 20_000) for s, e in self.spans if s >= 20_000]
        with patch.object(ingest, "ENOUGH_LINES", 1):  # without the guard, the chance match
            self.assertRegex(self.sync(one, tr)[0], r"^tr: subtitles off the source")
        self.assertEqual(self.sync(one, tr), ("", False))

    def test_fewer_lines_than_enough_on_either_side_move_nothing(self):
        few = self.spans[:ingest.ENOUGH_LINES - 1]
        late = lambda spans: [(s + 35_200, e + 35_200) for s, e in spans]
        self.assertEqual(self.sync(few, late(self.spans)), ("", False))
        self.assertEqual(self.sync(self.spans, late(few)), ("", False))
        self.assertTrue(self.sync(self.spans[:ingest.ENOUGH_LINES], late(self.spans[:ingest.ENOUGH_LINES]))[1])


if __name__ == "__main__":
    unittest.main()
