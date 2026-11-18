"""A line of the translation that is nothing but notes in brackets is text on the screen, a sound or a voice heard over,
never a line of dialogue starting: the transcript isn't cut at it, and it translates only a source line said under it.
Lines are copied from round 2026-11-18-alice (Alice and Steve S01E01 and S01E02: English SDH captions with a supplied
Traditional Chinese track) and the corpus's other bracketed translations (Replay EP01, Sebasi Talk, TEDx Federmesser),
with English beside each; times are as pairing placed them (s)."""
import json
import tempfile
import unittest
from pathlib import Path

from learnsubs import langs, trace, transcribe
from learnsubs.pair import SAID_UNDER, build_units
from learnsubs.text import Cue, bracketed, on_screen_lines

ZH, EN = langs.translation("zh"), langs.translation("en")


def src(start, end, text):
    return {"start": start, "end": end, "text": text,
            "words": [{"surface": w, "core": w.strip(".,?!…")} for w in text.split()]}


def tr(start, end, text):
    return {"start": start, "end": end, "text": text}


def lines_of(units):
    """Each unit as (its source text, its translation)."""
    return [(u["src_text"], u["tr_text"]) for u in units]


class BracketedTest(unittest.TestCase):
    def test_a_line_of_nothing_but_notes_in_brackets(self):
        for text in ("（史帝夫來電）",  # (Steve calling)
                     "（史帝夫：拜託\n我們能談談或見面嗎？）",  # (Steve: Please / can we talk or meet?)
                     "（愛麗絲，未接來電）",  # (Alice, missed call)
                     "(Laughter)", "[applause]", "[crowd: wow]", "[Everyone has an unforgettable name]",
                     "(一年二班 导师)\n(平冢 敏深)",  # (Class 1-2, homeroom teacher) / (Hiratsuka Toshimi), a caption
                     # of Even the Student Council Has Its Holes' Simplified Chinese track
                     "（史帝夫：拜託我們能談談或見面嗎？）（我很抱歉，我想解釋，我愛妳）"):  # Steve's two messages, joined
            self.assertTrue(bracketed(text), text)
        for text in ("甚至是桃紅色，大家覺得這個顏色太棕了",  # Even a hot pink, people felt this colour was too brown
                     "[2 years ago]\nI’m on my way to school now", "[music] Somewhere over the rainbow\nway up high",
                     "Total area, 377,815 square km.\nTotal population, 76 million (as of 2029).",
                     "（荒巻）くっ… ２班 まだか！",  # (Aramaki) Tch... Team 2, not yet?!
                     "-[dog whimpers]", "", "♪"):
            self.assertFalse(bracketed(text), text)

    def test_it_is_on_screen_text_in_a_file_in_capitals_too(self):
        # E02 0:08-0:15: "and the peach sorbet base." / (Steve calling) / "Sorry."
        self.assertEqual(on_screen_lines(["和粉膚色當底色", "（史帝夫來電）", "抱歉"]), [False, True, False])
        self.assertEqual(on_screen_lines(["WHERE ARE YOU GOING?", "TO THE STATION.", "(LAUGHTER)", "WAIT FOR ME!"]),
                         [False, False, True, False])

    def test_the_transcript_is_not_cut_at_it(self):
        # transcribe takes its cuts from the dialogue lines: E02 0:65-0:70, where Steve's messages cut "Even a hot pink.
        # / because people felt this was a bit too brown brown." at 1:07.7
        cues = [Cue(65670, 67580, "甚至是桃紅色，大家覺得這個顏色太棕了"),
                Cue(67670, 68750, "（史帝夫：拜託\n我們能談談或見面嗎？）"),
                Cue(68830, 69960, "（我很抱歉，我想解釋，我愛妳）"),
                Cue(71580, 73750, "我馬上回來，抱歉，只是…")]  # I'll be right back, sorry, just…
        self.assertEqual(transcribe.dialogue(cues), [True, False, False, True])


class PairTest(unittest.TestCase):
    def test_a_message_shown_under_a_line_of_dialogue_stands_alone(self):
        # E02 1:05.7: "Even a hot pink. / People felt this was a bit too brown." was shown with Steve's messages as its
        # translation, after its own
        units = build_units([src(66.33, 70.03, "Even a hot pink.\nPeople felt this was a bit too brown.")], [
            tr(65.67, 67.58, "甚至是桃紅色，大家覺得這個顏色太棕了"),
            tr(67.69, 68.78, "（史帝夫：拜託\n我們能談談或見面嗎？）"),
            tr(68.86, 69.98, "（我很抱歉，我想解釋，我愛妳）")], langs.get("en"), ZH)
        self.assertEqual(lines_of(units), [
            ("Even a hot pink.\nPeople felt this was a bit too brown.", "甚至是桃紅色，大家覺得這個顏色太棕了"),
            ("", "（史帝夫：拜託我們能談談或見面嗎？）"), ("", "（我很抱歉，我想解釋，我愛妳）")])

    def test_a_missed_call_shown_over_a_lyric_is_not_its_translation(self):
        # E01 22:32: (Alice, missed call) was the translation of "Oh, you don't know me" (a lyric), in both sources
        units = build_units([src(1352.37, 1354.79, "Oh, you don't know me")],
                            [tr(1354.12, 1355.29, "（愛麗絲，未接來電）")], langs.get("en"), ZH)
        self.assertEqual(lines_of(units), [("Oh, you don't know me", ""), ("", "（愛麗絲，未接來電）")])

    def test_a_line_said_under_it_is_what_it_translates(self):
        # Replay EP01 13:20: the English brackets a thought, "Band... club?", which the Korean writes as said; and the
        # narration it brackets is heard, cut in two by the transcript ("There is a person / you can't forget.")
        ko = langs.get("ko")
        self.assertEqual(lines_of(build_units([src(800.23, 801.85, "밴드..부?")], [tr(799.84, 802.53, "[A band...?]")],
                                              ko, EN)), [("밴드..부?", "[A band...?]")])
        self.assertEqual(lines_of(build_units([src(342.26, 344.94, "잊지 못하는 사람이."), src(345.71, 346.23, "있다.")],
                                              [tr(342.10, 346.64, "[An unforgettable person]")], ko, EN)),
                         [("잊지 못하는 사람이. 있다.", "[An unforgettable person]")])

    def test_a_sound_beside_a_line_is_not_its_translation(self):
        # TEDx Federmesser 13:12: "Well, actually, there is nothing ..." then (Laughter), as the transcript has them
        units = build_units([src(792.13, 795.51, "Ну, на самом деле, нет ничего")], [tr(795.40, 796.35, "(Laughter)")],
                            langs.get("ru"), EN)
        self.assertEqual(lines_of(units), [("Ну, на самом деле, нет ничего", ""), ("", "(Laughter)")])

    def test_each_one_weighed_is_traced_with_why(self):
        with tempfile.TemporaryDirectory() as temp:
            with trace.recording(Path(temp)):
                build_units([src(66.33, 70.03, "Even a hot pink.\nPeople felt this was a bit too brown."),
                             src(800.23, 801.85, "Band... club?")],
                            [tr(65.67, 67.58, "甚至是桃紅色，大家覺得這個顏色太棕了"),
                             tr(67.69, 68.78, "（史帝夫：拜託\n我們能談談或見面嗎？）"),
                             tr(113.79, 114.79, "（對不起）"),  # (Sorry): no line under it, nothing weighed
                             tr(799.84, 802.53, "[A band...?]")], langs.get("en"), ZH, trace_dir="subtitles-zh")
            notes = [json.loads(r) for r in (Path(temp) / "trace.jsonl").read_text().splitlines()]
        found = [n for n in notes if n["kind"] == "pair.bracketed"]
        self.assertEqual([(n["t0"], n["t1"], n["text"], n["joined"]) for n in found],
                         [(67690, 68780, "（史帝夫：拜託\n我們能談談或見面嗎？）", False),
                          (799840, 802530, "[A band...?]", True)])
        self.assertEqual(found[0]["lines"], [{"text": "Even a hot pink.\nPeople felt this was a bit too brown.",
                                              "under": 0.295}])
        self.assertEqual(found[0]["limit"], {"under": SAID_UNDER})
        self.assertEqual(found[0]["dir"], "subtitles-zh")
        self.assertIn("stands alone", found[0]["why"])
        self.assertIn("said under it", found[1]["why"])


if __name__ == "__main__":
    unittest.main()
