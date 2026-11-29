"""A translation off the audio in pieces (broadcast captions with the ad breaks in their timing) is put on it by the
words it shares with the source (anchors.py), from Te Karere 2022-03-02's stored run: TVNZ's English captions and
Scribe's te reo Māori transcript (tests/fixtures/anchors_tekarere.json: every caption sharing a word with the
transcript, and the transcript's words sharing one; nothing else changes what the anchors find)."""
import contextlib
import io
import json
import math
import re
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

from learnsubs import anchors, sync, trace, transcribe

FIXTURE = json.loads((Path(__file__).parent / "fixtures" / "anchors_tekarere.json").read_text(encoding="utf-8"))
CUES = [tuple(c) for c in FIXTURE["cues"]]
WORDS = [tuple(w) for w in FIXTURE["words"]]
AUDIO_S = FIXTURE["audio_s"]  # 24:52.7; the captions run to 32:16.9


def stamp(ms):
    ms = round(ms)
    return f"{ms // 3600000:02d}:{ms // 60000 % 60:02d}:{ms // 1000 % 60:02d},{ms % 1000:03d}"


def srt(cues):
    return "".join(f"{i}\n{stamp(a)} --> {stamp(b)}\n{text}\n\n" for i, (a, b, text) in enumerate(cues, 1))


def cue(text):
    return next(c for c in CUES if text in c[2])


def recorded(run):
    """run() inside a trace recording: its notes."""
    with tempfile.TemporaryDirectory() as temp:
        with trace.recording(Path(temp)):
            run()
        path = Path(temp) / "trace.jsonl"
        return [json.loads(l) for l in path.read_text().splitlines()] if path.exists() else []


class TeKarereTest(unittest.TestCase):
    def test_each_piece_is_found_at_its_shift(self):
        """Up to the first break the captions are on the speech; then 234 s late (the audit's anchors: Molesworth
        +235.1 s, Willie Jackson +233.7 s), and after the second 445 s (Roihana +444.3 s; the closing "Kia ora tātou."
        at 32:02.3 is said at 24:39.3, +443.0 s). The lines with a word under them there, and the most at any other
        shift, are those anchors.py's thresholds are set between."""
        rows = anchors.shifts(CUES, WORDS, AUDIO_S)
        self.assertEqual([len(r["cues"]) for r in rows], [125, 87, 22])  # of the fixture's lines: all of them by gap
        self.assertEqual([r["gap_s"] for r in rows], [0.0, 243.5, 213.2])
        self.assertEqual([(r["anchors"], r["next"]) for r in rows], [(20, 6), (12, 2), (7, 2)])
        self.assertTrue(all(r["decided"] for r in rows))
        for row, near in zip(rows, (0.0, 234.5, 444.0)):
            self.assertAlmostEqual(row["shift_s"], near, delta=1.5)

    def test_the_map_moves_the_later_pieces_by_their_shifts(self):
        """The first piece stays where it is; the others are moved by their shifts less its own (+0.7 s: the anchors'
        error, the same in every piece)."""
        m = anchors.time_map(CUES, WORDS, AUDIO_S, "transcript")
        self.assertEqual([(s.sub_from_ms, s.sub_to_ms, s.rate, s.lag_ms) for s in m.segments],
                         [(-math.inf, 1028400.0, 1.0, 0), (1028400.0, 1779600.0, 1.0, 233700),
                          (1779600.0, math.inf, 1.0, 444500)])
        # Each name now shown over where it is said: "Molesworth" at 16:00.7, "Willie" at 21:06.4, "Tūmatauenga" at
        # 22:34.6
        for text, said in (("protesters being moved on from\nMolesworth", 960.70), ("Willie Jackson", 1266.38),
                           ("god of war\nTūmatauenga", 1354.62)):
            start, end = m.apply(*cue(text)[:2])
            self.assertLessEqual(start / 1000 - 1.5, said, text)
            self.assertLessEqual(said, end / 1000 + 1.5, text)

    def test_each_piece_after_the_first_is_traced_with_why(self):
        notes = recorded(lambda: anchors.time_map(CUES, WORDS, AUDIO_S, "transcript"))
        pieces = [n for n in notes if n["kind"] == "anchors.piece"]
        self.assertEqual([(p["decided"], p["file"][0], p["gap_s"]) for p in pieces],
                         [(True, 1028400, 243.5), (True, 1779600, 213.2)])
        self.assertTrue(pieces[0]["why"].startswith("12 lines have a word they share with the source under them at "
                                                    "+234."), pieces[0]["why"])
        self.assertEqual(pieces[1]["text"], "Everyone you’ve tuned\ninto Te Karere")
        self.assertEqual(pieces[1]["t0"], round(1779600 - pieces[1]["moved_s"] * 1000))

    def test_a_step_is_no_longer_than_the_gap_before_it(self):
        """The words said in the last piece's stretch of the audio (from 22:14) put 100 s earlier: the last piece's
        anchors now say it is 311 s later than the one before, more than the 213.2 s gap between them can hold, so it
        decides nothing and keeps the shift before it."""
        words = [(a - 100, b - 100, w) if a >= 1334 else (a, b, w) for a, b, w in WORDS]
        rows = anchors.shifts(CUES, words, AUDIO_S)
        self.assertEqual(rows[2]["gap_s"], 213.2)
        self.assertFalse(rows[2]["decided"])
        self.assertEqual(rows[2]["shift_s"], rows[1]["shift_s"])
        kept = f"fewer than 5; it keeps the shift before it, {rows[1]['shift_s']:+.1f} s"
        self.assertTrue(rows[2]["why"].endswith(kept), rows[2]["why"])


class DeclinedTest(unittest.TestCase):
    def test_against_another_films_words_nothing_moves(self):
        """Te Karere's captions against the words of He Paki Taonga i a Māui E15 (Te Papa's te reo animation, by
        Scribe) that share one with them: Māori both (Māui, karakia "prayer", tēnā "that"), but no shift holds them."""
        paki = [(8.88, 9.44, "whenua,"), (10.94, 11.5, "Tatou"), (16.38, 17.1, "Maui."), (20.08, 20.38, "Maui"),
                (22.14, 22.42, "Maui"), (23.7, 24.04, "Maui"), (53.32, 53.78, "Maui."), (124.42, 124.76, "Tēnā,"),
                (272.3, 272.8, "waiata,"), (334.97, 335.19, "rongo"), (343.09, 343.61, "karakia"),
                (377.72, 378.22, "karakia"), (380.76, 381.26, "katoa"), (393.39, 393.73, "Tēnā"),
                (406.62, 406.96, "tēnā")]
        notes = recorded(lambda: self.assertIsNone(anchors.time_map(CUES, paki, 465.0, "transcript")))
        self.assertEqual([n["decided"] for n in notes if n["kind"] == "anchors.piece"], [False, False])

    def test_lines_that_share_no_word_with_the_source_decide_nothing(self):
        """Ghost in the Shell S01E01's English either side of its 94.7 s gap (the opening song) against the Japanese
        words under them (彼女も特殊部隊の設立を具申してきおった "she too proposed forming a special forces unit";
        仕事だ少佐 "a job, Major"), none in Latin letters: the piece after the gap says why it stays."""
        cues = [(320654, 325324, "She requested the formation\nof a special forces unit."),
                (325325, 327244, "Just like you did."), (421964, 423841, "APRIL 10, 2029"),
                (428720, 432891, "Major. We got a job. Meet up with \"Suisen\"\nin South Niihama Ward 4.")]
        words = [(320.97, 321.33, "彼女"), (321.33, 321.51, "も"), (321.51, 321.97, "特殊"), (321.97, 322.13, "部隊"),
                 (322.39, 322.63, "の"), (322.63, 322.99, "設立"), (323.29, 323.43, "を"), (323.43, 323.67, "具申"),
                 (323.97, 324.29, "してき"), (324.29, 324.63, "おった"), (325.59, 325.77, "君"), (325.77, 326.01, "と"),
                 (326.01, 326.57, "同じくな"), (429.033, 429.493, "仕事だ"), (429.493, 429.673, "少佐"),
                 (430.373, 431.053, "南新浜"), (431.053, 431.213, "４"), (431.213, 431.453, "区"),
                 (431.453, 431.813, "水仙"), (431.813, 431.953, "と"), (431.953, 432.253, "合流"),
                 (432.253, 432.333, "しろ")]
        notes = recorded(lambda: self.assertIsNone(anchors.time_map(cues, words, 1470.9, "source")))
        [note] = [n for n in notes if n["kind"] == "anchors.piece"]
        self.assertFalse(note["decided"])
        self.assertIn("0 lines have a word they share with the source under them", note["why"])
        self.assertEqual(note["moved_s"], 0.0)

    def test_one_piece_is_never_moved(self):
        """He Paki Taonga's English (Te Papa's, timed loosely) has no gap of GAP_S: what sync.py does with it is all,
        however clearly its words say where it is ("I am Māui the explorer", Tēnei au ko Māui Hōpara)."""
        cues = [(19000, 22000, "I am Māui the explorer,"), (22000, 24000, "Māui the extraordinary,"),
                (24000, 29000, "Māui who fished up the North Island!")]
        words = [(18.96, 19.34, "Tēnei"), (19.36, 19.54, "au"), (19.94, 20.06, "ko"), (20.08, 20.38, "Maui"),
                 (20.44, 20.92, "Hopara."), (22.14, 22.42, "Maui"), (23.7, 24.04, "Maui")]
        self.assertIsNone(anchors.time_map(cues, words, 465.0, "transcript"))


class RetimeTest(unittest.TestCase):
    def test_the_file_is_rewritten_and_the_map_traced(self):
        with tempfile.TemporaryDirectory() as temp:
            path = Path(temp) / "tr.srt"
            path.write_text(srt(CUES), encoding="utf-8")
            got = {}
            notes = recorded(lambda: got.update(
                moved=anchors.retime(path, lambda: WORDS, lambda: AUDIO_S, "transcript")))
            moved = got["moved"]
            self.assertEqual(len(moved["segments"]), 3)
            [mapped] = [n for n in notes if n["kind"] == "sync.map"]
            self.assertEqual((mapped["reference"], mapped["moved"], mapped["side"]), ("words", True, "tr"))
            lines = sync._dialogue(sync._load(path))
            self.assertEqual(lines[0], (1000, 4640))  # "Coming up on Te Karere...": the first piece stays
            self.assertAlmostEqual(lines[-1][0] / 1000, 1934.6 - 444.5, delta=1.0)  # "Copyright TVNZ 2020."

    def test_then_applies_one_map_after_the_other(self):
        first = sync.TimeMap([sync.Segment(-math.inf, math.inf, 1.0, 1000)])
        second = sync.TimeMap([sync.Segment(-math.inf, math.inf, 1.0, 500)])
        self.assertEqual(anchors.then(first, second).apply(5000, 6000), (3500, 4500))
        self.assertIs(anchors.then(None, second), second)
        self.assertIs(anchors.then(first, None), first)
        self.assertIsNone(anchors.then(None, None))


class TranscriptEvidenceTest(unittest.TestCase):
    def test_the_transcripts_hints_and_cuts_are_the_moved_translations(self):
        """transcript_srt: once the transcript is made, the translation is moved by the words they share, the
        transcript checked again against its moved lines (nothing asked again), and its lines cut at them."""
        with tempfile.TemporaryDirectory() as temp:
            d = Path(temp)
            (d / "tr.srt").write_text(srt(CUES), encoding="utf-8")
            raw = [{"start": a, "end": b, "word": w} for a, b, w in WORDS]
            res = {"segments": [], "words": [], "raw_segments": [], "raw_words": raw, "sound": [],
                   "subtitle_support": [], "cost": 0}
            lang = SimpleNamespace(hallucinations=re.compile("never-match"), tokenize=lambda text: [])
            with patch.object(transcribe, "transcribe_section", return_value=res), \
                    patch.object(anchors, "audio_seconds", return_value=AUDIO_S), \
                    patch.object(transcribe, "transcript_lines", return_value=[]) as lines, \
                    contextlib.redirect_stdout(io.StringIO()):  # not print: pysubs2 writes SRT with it
                transcribe.transcript_srt(d, lang, songs=[[1800000, 1810000]])
            hints = json.loads((d / "transcript.json").read_text())["subtitle_support"]
            self.assertAlmostEqual(hints[-1]["start"], 1934.6 - 444.5, delta=1.0)
            cut_at = lines.call_args.args[2]
            self.assertAlmostEqual(cut_at[-1].start / 1000, 1934.6 - 444.5, delta=1.0)
            [(a, b)] = lines.call_args.args[3]  # the song, moved with the piece it is in
            self.assertAlmostEqual(a, 1800.0 - 444.5, delta=1.0)


if __name__ == "__main__":
    unittest.main()
