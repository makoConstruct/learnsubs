"""Where a source line is shown (frames.by_words): from its first timed word's start to its last one's end, the same
for supplied subtitles and a transcript. The lines are Ghost in the Shell: SAC S01E01's Japanese subtitles as the CTC
aligner timed them (work/debug/gits-s01e01-ja), with what they say in English."""
import json
import tempfile
import unittest
from pathlib import Path

from learnsubs import frames, langs, trace
from learnsubs.addition import rebuild_source
from learnsubs.layers import source_layer
from learnsubs.text import Cue, canon, load_cues

JA = langs.get("ja")
SCORED = lambda w: w.get("score") is not None


def line(start, end, offset, text, words):
    """A line as alignment has it before it is framed: at its file's cue moved by `offset`; words (surface, start,
    end, score)."""
    return {"start": start, "end": end, "offset": offset, "text": text,
            "words": [{"surface": s, "core": s, "start": a, "end": b, "score": p} for s, a, b, p in words]}


def cues_of(lines):
    """The file's cues the lines were made from: each at its line's time less its offset."""
    return [Cue(round((l["start"] - l["offset"]) * 1000), round((l["end"] - l["offset"]) * 1000), l["text"], l["text"])
            for l in lines]


def framed(lines, measured=SCORED):
    frames.by_words(cues_of(lines), lines, measured)
    return [(l["start"], l["end"]) for l in lines]


# 12:36 "If the worst happens, you retire and the unit carries on... is that it?": its cue, moved by the aligner's
# -0.25 s, starts 0.594 s after its first word.
RETIRE = lambda: line(756.84, 759.718, -0.25, "もしものときには　お前は引退 部隊は存続 …か？", [
    ("もし", 756.246, 756.286, 0.0), ("も", 756.286, 756.306, 0.0), ("の", 756.306, 756.326, 0.0),
    ("とき", 756.326, 756.366, 0.0), ("に", 756.366, 756.486, 0.0), ("は　", 756.486, 756.506, 0.73),
    ("お前", 756.826, 756.846, 0.921), ("は", 757.106, 757.207, 0.928), ("引退 ", 757.207, 757.467, 0.903),
    ("部隊", 757.987, 758.127, 0.413), ("は", 758.387, 758.547, 0.957), ("存続 …", 758.547, 758.848, 0.859),
    ("か？", 759.608, 759.628, 0.341)])
# 10:27 "Every day it's rice porridge" and "I'm happy": the file's cues abut, and moved by different shifts (0.05 and
# -0.25 s) they overlap by 0.299 s; their words are 0.36 s apart.
PORRIDGE = lambda: [
    line(626.927, 629.804, 0.05, "毎日おかゆだ", [("毎日", 627.2, 627.88, 0.134), ("お", 628.54, 628.56, 0.325),
                                            ("かゆだ", 628.821, 629.521, 0.136)]),
    line(629.505, 632.132, -0.25, "うれしいなあ", [("うれしい", 629.881, 630.682, 0.208), ("なあ", 631.202, 631.282, 0.0)])]
# 1:42 "Quiet... everyone, hurry, hurry" and, over it, "The union again?": two people at once, in the file and in
# the words.
UNION = lambda: [
    line(101.644, 104.772, -0.25, "静かに… 皆さん 急いで 急いで", [
        ("静かに… ", 101.968, 102.929, 0.001), ("皆さん ", 102.929, 102.949, 0.0), ("急いで ", 102.949, 103.109, 0.0),
        ("急いで", 104.13, 104.59, 0.002)]),
    line(103.354, 104.854, -0.25, "また組合か", [("また", 103.889, 104.13, 0.014), ("組合", 104.13, 104.61, 0.027),
                                             ("か", 104.61, 104.63, 0.002)])]


class ByWordsTest(unittest.TestCase):
    def test_a_line_starts_with_its_first_word_and_ends_with_its_last(self):
        self.assertEqual(framed([RETIRE()]), [(756.246, 759.628)])

    def test_every_line_holds_its_timed_words(self):
        for lines in ([RETIRE()], PORRIDGE(), UNION()):
            framed(lines)
            for l in lines:
                for w in l["words"]:
                    self.assertTrue(l["start"] <= w["start"] and w["end"] <= l["end"], (l["text"], w))

    def test_lines_whose_cues_overlapped_and_whose_words_do_not_no_longer_overlap(self):
        lines = PORRIDGE()
        self.assertGreater(lines[0]["end"], lines[1]["start"])
        self.assertEqual(framed(lines), [(627.2, 629.521), (629.881, 631.282)])

    def test_lines_spoken_over_each_other_stay_over_each_other(self):
        self.assertEqual(framed(UNION()), [(101.968, 104.59), (103.889, 104.63)])

    def test_the_shift_stays_the_aligners_and_the_line_is_at_its_own_time_plus_its_shift(self):
        lines = PORRIDGE()
        framed(lines)
        self.assertEqual([l["offset"] for l in lines], [0.05, -0.25])

    def test_a_line_with_no_timed_word_keeps_its_time(self):
        lines = [line(10, 12, 0.2, "♪", [("♪", 10.0, 12.0, None)]), line(13, 14, 0.2, "え", [])]
        self.assertEqual(framed(lines), [(10, 12), (13, 14)])

    def test_an_end_whose_word_is_not_timed_keeps_the_cues_unless_a_timed_word_is_past_it(self):
        # The first word has no time of its own: the line starts where it did. The last has one: it ends there.
        self.assertEqual(framed([line(10, 12, 0, "あ い う", [("あ ", 10.0, 10.6, None), ("い ", 10.6, 11.0, 0.9),
                                                             ("う", 11.0, 11.5, 0.9)])]), [(10, 11.5)])
        # A timed word before the cue's start is held all the same.
        self.assertEqual(framed([line(10, 12, 0, "あ い う", [("あ ", 10.0, 9.7, None), ("い ", 9.7, 11.0, 0.9),
                                                             ("う", 11.0, 12.3, None)])]), [(9.7, 12)])
        self.assertEqual(framed([line(10, 12, 0, "あ い", [("あ ", 10.2, 11.0, 0.9), ("い", 11.0, 12.4, 0.9),
                                                          ("う", 12.4, 12.0, None)])]), [(10.2, 12.4)])

    def test_a_transcripts_words_are_timed_when_they_have_times(self):
        timed = lambda w: w["start"] is not None and w["end"] is not None
        lines = [line(1.0, 9.0, 0, "Bonjour mon ami", [("Bonjour ", 3.12, 3.5, None), ("mon ", 3.5, 3.7, None),
                                                      ("ami", None, None, None)])]
        self.assertEqual(framed(lines, timed), [(3.12, 9.0)])

    def test_a_line_found_before_the_film_starts_by_its_shift_is_not_put_before_0(self):
        # Its own time is its shown time less its shift, and a subtitle file has no time before 0.
        lines = [line(0.3, 1.4, 0.25, "え？", [("え？", 0.1, 0.5, 0.8)])]
        self.assertEqual(framed(lines), [(0.1, 0.5)])
        self.assertEqual(lines[0]["offset"], 0.1)

    def test_twins_that_would_be_read_as_one_line_keep_their_cues(self):
        """The same words twice in a row, one cue after the other: load_cues reads two such lines as one when the
        second starts before the first ends, and the source couldn't be rebuilt from its layer."""
        twins = lambda: [line(10.0, 11.0, 0, "はい", [("はい", 10.2, 11.1, 0.5)]),
                         line(11.0, 12.0, 0, "はい", [("はい", 10.9, 11.6, 0.5)])]
        self.assertEqual(framed(twins()), [(10.0, 11.0), (11.0, 12.0)])
        apart = twins()
        apart[1]["words"][0]["start"] = 11.1
        self.assertEqual(framed(apart), [(10.2, 11.1), (11.1, 11.6)])
        other = twins()  # two lines that read differently are never one
        other[1]["text"] = other[1]["words"][0]["surface"] = "いいえ"
        self.assertEqual(framed(other), [(10.2, 11.1), (10.9, 11.6)])

    # The CTC aligner times a word the model writes as one token at the one 20 ms frame where the token fires, so a
    # line's last word, and a one-word line, end with the word's start (shortest: the least time the word takes).

    def sonna(self, roman="sonna"):
        # Chainsmoker Cat S01E01, 19:24: そんな～！ ("No way!"), found at 0.942 in one frame. The transcriber has it
        # from 1164.57 to 1164.97 s.
        lines = [line(1164.213, 1165.379, 0.025, "そんな～！", [("そんな～！", 1164.482, 1164.502, 0.942)]),
                 line(1165.403, 1167.488, 0.025, "次は", [("次", 1165.783, 1165.803, 0.9), ("は", 1165.803, 1166.2, 0.9)])]
        lines[0]["words"][0]["roman"] = roman
        lines[1]["words"][0]["roman"], lines[1]["words"][1]["roman"] = "tsugi", "wa"
        return lines

    def floored(self, lines):
        frames.by_words(cues_of(lines), lines, SCORED, frames.shortest)
        return [(l["start"], l["end"]) for l in lines]

    def test_a_line_lasts_as_long_as_its_last_word_takes_to_say(self):
        lines = self.sonna()
        self.assertEqual(self.floored(lines), [(1164.482, 1164.632), (1165.783, 1166.2)])  # 5 letters, 30 ms each
        self.assertEqual((lines[0]["words"][0]["start"], lines[0]["words"][0]["end"]), (1164.482, 1164.502))
        self.assertEqual(framed(self.sonna()), [(1164.482, 1164.502), (1165.783, 1166.2)])  # as a transcript's is

    def test_but_not_past_its_cue(self):
        lines = self.sonna()
        lines[0]["end"] = 1164.6
        self.assertEqual(self.floored(lines)[0], (1164.482, 1164.6))
        lines = self.sonna()  # a word found after its cue's end is where it is, and no longer for it
        lines[0]["end"] = 1164.49
        self.assertEqual(self.floored(lines)[0], (1164.482, 1164.502))

    def test_nor_into_the_next_lines_words(self):
        lines = self.sonna()
        lines[1]["words"][0]["start"] = 1164.6
        self.assertEqual(self.floored(lines)[0], (1164.482, 1164.6))
        lines = self.sonna()  # the next line is already under it: nothing is added
        lines[1]["words"][0]["start"] = 1164.49
        self.assertEqual(self.floored(lines)[0], (1164.482, 1164.502))
        lines = self.sonna()  # lines the file shows together don't limit each other
        lines[1]["start"], lines[1]["words"][0]["start"] = 1165.0, 1164.6
        self.assertEqual(self.floored(lines)[0], (1164.482, 1164.632))

    def test_a_word_already_longer_is_left(self):
        lines = self.sonna()
        lines[0]["words"][0]["end"] = 1164.9
        self.assertEqual(self.floored(lines)[0], (1164.482, 1164.9))
        self.assertEqual(self.floored(self.sonna(roman=""))[0], (1164.482, 1164.502))  # nothing to say it by

    def test_what_was_done_to_each_line_is_noted_with_its_cue(self):
        with tempfile.TemporaryDirectory() as tmp, trace.recording(Path(tmp)):
            framed(PORRIDGE() + [line(700, 701, 0.1, "♪", [])])
            notes = [json.loads(l) for l in (Path(tmp) / "trace.jsonl").read_text().splitlines()]
        [note] = [n for n in notes if n["kind"] == "source.frames"]
        self.assertEqual(note["lines"], [{"own": [626877, 629754], "by": "words"}, {"own": [629755, 632382], "by": "words"},
                                         {"own": [699900, 700900], "by": "cue"}])


class FramedLayerTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.d = Path(tmp.name)

    def layer(self, lines):
        """The source layer of the file's cues and their lines framed, as a job makes it."""
        stamp = lambda ms: f"{ms // 3600000:02}:{ms // 60000 % 60:02}:{ms // 1000 % 60:02},{ms % 1000:03}"
        cues = cues_of(lines)
        (self.d / "src.srt").write_text("".join(
            f"{i + 1}\n{stamp(c.start)} --> {stamp(c.end)}\n{c.text}\n\n" for i, c in enumerate(cues)), encoding="utf-8")
        loaded = load_cues(self.d / "src.srt", JA.clean)
        self.assertEqual([(c.start, c.end, c.text) for c in loaded], [(c.start, c.end, c.text) for c in cues])
        frames.by_words(loaded, lines, SCORED)
        return source_layer(self.d, JA, {"lang": "ja", "cues": lines})

    def test_the_layer_has_each_line_where_its_words_are_less_its_shift(self):
        layer = self.layer(PORRIDGE())
        self.assertEqual([c[:2] for c in layer["cues"]], [[627150, 629471], [630131, 631532]])
        self.assertEqual(layer["shifts"], [0.05, -0.25])
        for (a, b, _), shift, k in zip(layer["cues"], layer["shifts"], range(2)):
            words = [w for w in layer["words"] if w["cue"] == k]
            self.assertEqual((round(a / 1000 + shift, 3), round(b / 1000 + shift, 3)),
                             (min(w["start"] for w in words), max(w["end"] for w in words)))

    def test_the_source_rebuilt_from_the_layer_has_the_framed_lines(self):
        lines = PORRIDGE() + UNION()[::-1] + [RETIRE()]  # the union lines the other way round: starts out of order
        layer = self.layer(lines)
        root = self.d / "rebuilt"
        root.mkdir()
        rebuild_source(layer, JA, root)
        rebuilt = json.loads((root / "src_aligned.json").read_text())["cues"]
        self.assertEqual([(c["start"], c["end"], c["offset"], c["text"]) for c in rebuilt],
                         [(l["start"], l["end"], l["offset"], l["text"]) for l in lines])

    def test_a_layer_written_from_lines_at_their_cues_is_as_it_was(self):
        # What a stored source was made from, and what a hybrid's function gives: lines nobody framed.
        lines = PORRIDGE()
        stamp = lambda ms: f"{ms // 3600000:02}:{ms // 60000 % 60:02}:{ms // 1000 % 60:02},{ms % 1000:03}"
        cues = cues_of(lines)
        (self.d / "src.srt").write_text("".join(
            f"{i + 1}\n{stamp(c.start)} --> {stamp(c.end)}\n{c.text}\n\n" for i, c in enumerate(cues)), encoding="utf-8")
        layer = source_layer(self.d, JA, {"lang": "ja", "cues": lines})
        self.assertEqual([c[:2] for c in layer["cues"]], [[626877, 629754], [629755, 632382]])
        self.assertEqual(layer["shifts"], [0.05, -0.25])


if __name__ == "__main__":
    unittest.main()
