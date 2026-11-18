"""The debugger's source bench: the two sources of one film compared word by word (learnsubs/debug/compare.py), a
hybrid of them made by a function the user names (learnsubs/debug/hybrids.py, run.py), and both in the bundle."""
import hashlib
import importlib
import importlib.util
import json
import os
import re
import sys
import time
import tempfile
import textwrap
import unittest
import uuid
from pathlib import Path
from unittest.mock import patch

from learnsubs import job, langs
from learnsubs.debug import bundle, hybrids, launch, pages, run
from learnsubs.debug.compare import compare, nearest_line, stage as compare_stage
from learnsubs.report import Refused
from learnsubs.layers import source_layer

from debug_stubs import HAS_FFMPEG, make_film, make_run

HAS_TORCH = importlib.util.find_spec("torch") is not None
JA = langs.get("ja")


def source(lines) -> dict:
    """A src_aligned.json value: lines of (start, end, offset, text, [(surface, start, end, score)])."""
    return {"lang": "ja", "cues": [
        {"start": a, "end": b, "offset": off, "text": text,
         "words": [{"surface": s, "core": s.rstrip("。？"), "reading": "", "roman": "", "pos": "", "start": t0, "end": t1,
                    "score": score, "above": "", "below": ""} for s, t0, t1, score in words]}
        for a, b, off, text, words in lines]}


# The supplied subtitles, aligned 0.2 s after their own times; the transcript hears 今日 in kana, 0.1 s later than the
# subtitles' words, まで as に, and leaves out the last line's よ.
SUBTITLES = source([
    (1.2, 3.2, 0.2, "今日はいい天気ですね。", [("今日", 1.2, 1.6, 0.9), ("は", 1.6, 1.8, 0.8), ("いい", 1.8, 2.2, 0.9),
                                            ("天気です", 2.2, 2.8, 0.7), ("ね。", 2.8, 3.0, 0.9)]),
    (5.2, 7.2, 0.2, "駅まで歩きますよ。", [("駅", 5.2, 5.5, 0.9), ("まで", 5.5, 5.9, 0.4), ("歩き", 5.9, 6.4, 0.9),
                                          ("ます", 6.4, 6.8, 0.9), ("よ。", 6.8, 7.0, 0.3)]),
])
TRANSCRIPT = source([
    (1.3, 3.1, 0, "きょうはいい天気ですね", [("きょう", 1.3, 1.7, None), ("は", 1.7, 1.9, None),
                                           ("いい", 1.9, 2.3, None), ("天気です", 2.3, 2.9, None),
                                           ("ね", 2.9, 3.1, None)]),
    (5.4, 6.9, 0, "駅に歩きます", [("駅", 5.4, 5.6, None), ("に", 5.6, 5.9, None), ("歩き", 5.9, 6.5, None),
                                   ("ます", 6.5, 6.9, None)]),
])


def spoken(lines) -> dict:
    """A src_aligned.json value whose words have the readings their line's tokenisation gave them, as a job writes
    one: lines of (start, end, text, [(surface, reading, start, end)]), each word's core its surface without the marks
    at its ends. The words and readings below are those of the audited runs (work/debug/gits-s01e02-ja and
    chainsmoker-s01e01-ja), or of JA.tokenize where a line is made up."""
    def core(s):
        return re.sub(r"^[\W_]+|[\W_]+$", "", s)
    return {"lang": "ja", "cues": [
        {"start": a, "end": b, "offset": 0.0, "text": text,
         "words": [{"surface": s, "core": core(s), "reading": r, "roman": "", "pos": "", "start": t0, "end": t1,
                    "score": None, "above": "", "below": ""} for s, r, t0, t1 in words]}
        for a, b, text, words in lines]}


def evenly(start, end, text, words) -> tuple:
    """A line of spoken() whose words, (surface, reading), share its span evenly."""
    step = (end - start) / len(words)
    return (start, end, text, [(s, r, round(start + k * step, 3), round(start + (k + 1) * step, 3))
                               for k, (s, r) in enumerate(words)])


def write_film(d: Path, value: dict) -> None:
    """d/src.srt and d/src_aligned.json from a source as the runner writes a hybrid's."""
    d.mkdir(parents=True, exist_ok=True)
    run.write_source(value, d)


class CompareTest(unittest.TestCase):
    def setUp(self):
        self.c = compare(SUBTITLES, TRANSCRIPT, JA)

    def test_words_are_paired_by_content_with_one_different_and_one_only_written(self):
        kinds = [p["kind"] for p in self.c["pairs"]]
        self.assertEqual(kinds.count("different"), 1)
        self.assertEqual(kinds.count("only-written"), 1)
        self.assertEqual(kinds.count("only-heard"), 0)
        self.assertEqual(kinds.count("equal"), 8)
        different = next(p for p in self.c["pairs"] if p["kind"] == "different")
        self.assertEqual((different["sub"], different["heard"]), (6, 6))  # まで and に
        written = next(p for p in self.c["pairs"] if p["kind"] == "only-written")
        self.assertEqual((written["sub"], written["heard"]), (9, None))  # よ。
        # 今日 and きょう: one word in another script
        self.assertEqual(self.c["pairs"][0], {"sub": 0, "heard": 0, "kind": "equal", "line": 0, "dt_ms": 100,
                                              "notes": ["script"]})

    def test_a_kanji_word_and_its_kana_are_equal_and_timing_shows_where_text_agrees(self):
        self.assertEqual(self.c["pairs"][0]["kind"], "equal")  # 今日 and きょう
        self.assertEqual([p["dt_ms"] for p in self.c["pairs"] if p["line"] == 0], [100] * 5)
        self.assertEqual(self.c["lines"][0]["dt_ms"], 100)
        self.assertIsNone(next(p for p in self.c["pairs"] if p["kind"] == "only-written")["dt_ms"])

    def test_heard_frac_is_below_one_only_on_the_line_that_differs(self):
        first, second = self.c["lines"]
        self.assertEqual((first["line"], first["heard_frac"]), (0, 1.0))
        self.assertEqual(second["line"], 1)
        self.assertLess(second["heard_frac"], 1.0)
        self.assertEqual({k: second[k] for k in ("equal", "different", "only-written", "only-heard")},
                         {"equal": 3, "different": 1, "only-written": 1, "only-heard": 0})
        s = self.c["summary"]
        self.assertEqual((s["equal"], s["different"], s["only-written"], s["only-heard"]), (8, 1, 1, 0))
        self.assertLess(s["heard_frac"], 1.0)
        self.assertEqual((s["dt_abs_median_ms"], s["dt_abs_p90_ms"]), (100, 200))  # 歩き 0, 駅 200, the rest 100
        self.assertEqual(second["dt_ms"], 100)

    def test_a_word_only_heard_is_counted_with_the_line_before_it(self):
        heard = source([(1.3, 3.1, 0, "今日はとてもいい天気ですね",
                         [("今日", 1.3, 1.5, None), ("は", 1.5, 1.7, None), ("とても", 1.7, 1.9, None),
                          ("いい", 1.9, 2.3, None), ("天気です", 2.3, 2.9, None), ("ね", 2.9, 3.1, None)])])
        c = compare(SUBTITLES, heard, JA)
        only = [p for p in c["pairs"] if p["kind"] == "only-heard"]
        self.assertEqual([(p["sub"], p["heard"], p["line"]) for p in only], [(None, 2, 0)])
        self.assertEqual(c["lines"][0]["only-heard"], 1)
        self.assertEqual(c["lines"][0]["heard_frac"], 1.0)  # every written character was heard
        self.assertEqual(c["lines"][1]["heard_frac"], 0.0)


    def test_words_heard_where_no_subtitle_line_is_are_counted_outside_every_line(self):
        song = (100.0, 190.0, 0, "ラ" * 300, [("ラ", 100 + 0.3 * k, 100.3 + 0.3 * k, None) for k in range(300)])
        heard = source([*[(c["start"], c["end"], 0, c["text"], [(w["surface"], w["start"], w["end"], None)
                                                              for w in c["words"]]) for c in TRANSCRIPT["cues"]], song])
        c = compare(SUBTITLES, heard, JA)
        self.assertEqual((c["summary"]["only-heard"], c["summary"]["only_heard_outside"]), (300, 300))
        self.assertEqual(c["lines"][1]["only-heard"], 0)
        # よ。 and the song's first word were paired by position, 93 s apart: they are no pair
        self.assertEqual(c["summary"]["different"], 1)
        content = compare_stage(c, SUBTITLES, heard)
        self.assertEqual([len(m["cols"]) for m in content["matchings"]], [5, 4])
        outside = [i for i in content["tracks"][0]["items"] if i["attrs"]["line"] is None]
        self.assertEqual(len(outside), 300)
        self.assertEqual((outside[0]["t0"], outside[0]["attrs"]["kind"], outside[0]["from"]),
                         (100000, "only-heard", ["transcript.src.words/9"]))

    def test_a_word_heard_between_two_lines_is_counted_with_the_nearer(self):
        lines = [(c["start"], c["end"], 0, c["text"], [(w["surface"], w["start"], w["end"], None) for w in c["words"]])
                 for c in TRANSCRIPT["cues"]]
        heard = source([lines[0], (3.5, 3.7, 0, "ええ", [("ええ", 3.5, 3.7, None)]),
                        (4.6, 4.8, 0, "まあ", [("まあ", 4.6, 4.8, None)]), lines[1]])
        c = compare(SUBTITLES, heard, JA)
        only = [(heard["cues"][2 if p["heard"] == 6 else 1]["text"], p["kind"], p["line"]) for p in c["pairs"]
                if p["sub"] is None]
        # 0.3 s after line 0 ends; 0.6 s before line 1 starts. ええ, "yeah", is a vocal sound
        self.assertEqual(only, [("ええ", "sound", 0), ("まあ", "only-heard", 1)])

    def test_repeated_words_pair_in_order(self):
        written = source([(1, 2, 0, "はいはいはい", [("はい", 1.0, 1.2, 0.9), ("はい", 1.2, 1.4, 0.9), ("はい", 1.4, 1.6, 0.9)])])
        heard = source([(1, 2, 0, "はいはい", [("はい", 1.0, 1.2, None), ("はい", 1.2, 1.4, None)])])
        c = compare(written, heard, JA)
        self.assertEqual([(p["sub"], p["heard"], p["kind"]) for p in c["pairs"]],
                         [(0, 0, "equal"), (1, 1, "equal"), (2, None, "only-written")])
        self.assertEqual(c["lines"][0]["heard_frac"], round(4 / 6, 3))

    def test_a_word_without_times_has_no_dt_and_one_only_heard_goes_by_its_line(self):
        lines = [(c["start"], c["end"], 0, c["text"], [(w["surface"], w["start"], w["end"], None) for w in c["words"]])
                 for c in TRANSCRIPT["cues"]]
        first = (*lines[0][:4], [("きょう", None, None, None), *lines[0][4][1:], ("よ", None, None, None)])
        c = compare(SUBTITLES, source([first, lines[1]]), JA)
        self.assertIsNone(c["pairs"][0]["dt_ms"])
        self.assertEqual(c["lines"][0]["dt_ms"], 100)  # the other four
        extra = next(p for p in c["pairs"] if p["kind"] == "only-heard")
        self.assertEqual((extra["heard"], extra["line"], extra["dt_ms"]), (5, 0, None))  # at its line's start, 1.3 s


def said(c: dict, written: dict, heard: dict) -> list[tuple]:
    """A comparison's pairs as (written core or None, heard core or None, kind, notes)."""
    w = [x for line in written["cues"] for x in line["words"]]
    h = [x for line in heard["cues"] for x in line["words"]]
    return [(w[p["sub"]]["core"] if p["sub"] is not None else None,
             h[p["heard"]]["core"] if p["heard"] is not None else None, p["kind"], tuple(p.get("notes", ())))
            for p in c["pairs"]]


class KindsTest(unittest.TestCase):
    """What a difference between the two sources is, from pairs the audits of two runs gave a cause
    (work/pipeline-fixes/audit-gits2/cause.json, audit-chainsmoker/final.json): a comparison's own artefacts are
    equal, how a word was delivered is spelling, a vocal sound is sound, and a real disagreement stays different,
    only-written or only-heard; the strict count keeps what words alone, keyed by their surfaces and paired in order,
    would say."""

    def kinds(self, written, heard):
        written, heard = spoken(written), spoken(heard)
        c = compare(written, heard, JA)
        return c, said(c, written, heard)

    def test_full_and_half_width_digits_and_letters_are_one_word(self):
        # GITS S01E02 1:29.2 "on a scale three times what you applied for"; 14:21.7 "before HA-3 reaches her ghost"
        c, pairs = self.kinds(
            [evenly(89.0, 92.0, "実際には お前の申請額の３倍の規模で", [
                ("実際", "じっさい"), ("に", "に"), ("は ", "わ"), ("お前", "おまえ"), ("の", "の"), ("申請", "しんせー"),
                ("額", "がく"), ("の", "の"), ("３", "さん"), ("倍", "ばい"), ("の", "の"), ("規模で", "きぼで")]),
             evenly(861.5, 863.0, "ＨＡ-３が", [("ＨＡ-", "えいちえー"), ("３", "さん"), ("が", "が")])],
            [evenly(89.0, 92.0, "実際にはお前の申請額の3倍の規模で、", [
                ("実際", "じっさい"), ("に", "に"), ("は", "わ"), ("お前", "おまえ"), ("の", "の"), ("申請", "しんせー"),
                ("額", "がく"), ("の", "の"), ("3", "さん"), ("倍", "ばい"), ("の", "の"), ("規模", "きぼ"), ("で、", "で")]),
             evenly(861.5, 863.0, "HA3が", [("HA", "えいちえー"), ("3", "さん"), ("が", "が")])])
        self.assertIn(("３", "3", "equal", ()), pairs)
        self.assertIn(("ＨＡ", "HA", "equal", ()), pairs)
        self.assertEqual({k for _, _, k, _ in pairs}, {"equal"})
        s = c["summary"]
        self.assertEqual((s["different"], s["disagreements"]), (0, 0))
        self.assertIn(("規模で", "規模", "equal", ("split",)), pairs)  # "on a scale", で heard as a word of its own
        # by surface and place: ３/3, ＨＡ/HA and 規模で/規模+で disagree, 6 pairs as difflib cuts the stretches
        self.assertEqual((s["strict"]["different"], s["strict"]["only-written"], s["strict"]["only-heard"]), (3, 1, 2))
        self.assertEqual(s["heard_frac"], 1.0)

    def test_a_digit_and_a_kanji_numeral_are_one_word_however_the_counter_is_cut(self):
        # 0:44.7 "to make one glass of this water"; 1:17.1 "two things to tell you"; "two months"
        c, pairs = self.kinds(
            [evenly(44.0, 46.0, "この水 １杯 作るのにさ…", [("この", "この"), ("水", "みず"), ("１", "いち"), ("杯 ", "さかずき"),
                                                           ("作る", "つくる")]),
             evenly(77.0, 79.0, "お前に知らせることが２つある", [("こと", "こと"), ("が", "が"), ("２", "に"), ("つ", "つ"),
                                                                ("ある", "ある")]),
             evenly(90.0, 91.0, "２か月", [("２", "に"), ("か月", "かげつ")])],
            [evenly(44.0, 46.0, "この水一杯作るのにさ。", [("この", "この"), ("水", "みず"), ("一", "いち"), ("杯", "ばい"),
                                                         ("作る", "つくる")]),
             evenly(77.0, 79.0, "お前に知らせることが二つある。", [("こと", "こと"), ("が", "が"), ("二つ", "ふたつ"),
                                                                  ("ある。", "ある")]),
             evenly(90.0, 91.0, "2ヶ月", [("2", "に"), ("ヶ月", "かげつ")])])
        self.assertIn(("１", "一", "equal", ()), pairs)
        self.assertIn(("杯", "杯", "equal", ()), pairs)  # read さかずき out of context: its written form says it all
        self.assertIn(("２", "二つ", "equal", ("split",)), pairs)
        self.assertIn(("つ", None, "equal", ("split",)), pairs)  # 2|つ is 二つ cut in two: counted once each side
        self.assertIn(("か月", "ヶ月", "equal", ()), pairs)
        self.assertEqual(c["summary"]["disagreements"], 0)
        self.assertEqual((c["summary"]["written"], c["summary"]["heard"]), (12, 11))

    def test_the_same_sounds_cut_into_words_differently_are_equal_and_each_word_is_counted_once(self):
        # Chainsmoker Cat 5:05.4 "money's tight this month": 今月|金 written, 今月金 heard
        written = spoken([(305.0, 307.0, "今月 金がヤバいんにゃ", [("今月", "こんげつ", 305.38, 305.62), ("金", "きん", 305.62, 305.8),
                                                                ("が", "が", 305.8, 305.9)])])
        heard = spoken([(305.0, 307.0, "今月金がやばいにゃ。", [("今月金", "こんげつきん", 305.45, 305.86), ("が", "が", 305.86, 305.95)])])
        c = compare(written, heard, JA)
        self.assertEqual(said(c, written, heard), [("今月", "今月金", "equal", ("split",)), ("金", None, "equal", ("split",)),
                                                   ("が", "が", "equal", ())])
        first, second = c["pairs"][:2]
        self.assertEqual(first["group"], second["group"])
        self.assertEqual((first["dt_ms"], second["dt_ms"]), (70, None))  # timed at the stretch's start, once
        self.assertEqual(c["lines"][0]["dt_ms"], 65)  # 70 and が's 60
        self.assertEqual(c["lines"][0]["heard_frac"], 1.0)
        s = c["summary"]
        self.assertEqual((s["equal"], s["written"], s["heard"], s["notes"]["split"]), (3, 3, 2, 2))
        self.assertEqual((s["strict"]["different"], s["strict"]["only-written"]), (1, 1))

    def test_a_word_is_keyed_by_the_reading_its_own_line_gave_it(self):
        # GITS S01E02 6:13.6 "I'll take it home later": あと read あと, not のち; Chainsmoker 7:22.4 "smells like the
        # station", 臭い read におい in its line (UniDic's lemma 匂い) where the transcript wrote 匂い
        c, pairs = self.kinds(
            [evenly(373.5, 375.0, "あとで もらって帰ろっと", [("あと", "あと"), ("でもらって", "でもらって"), ("帰ろっ", "かえろっ")]),
             evenly(442.0, 444.0, "それに なんか駅前みてえな　臭いがするざます", [
                 ("みてえな", "みてーな"), ("臭い", "におい"), ("が", "が"), ("するざます", "するざます")])],
            [evenly(373.5, 375.0, "後でもらって帰ろっと。", [("後", "あと"), ("でもらって", "でもらって"), ("帰ろっ", "かえろっ")]),
             evenly(442.0, 444.0, "それになんか駅前みてえな匂いがするざます。", [
                 ("みてえな", "みてーな"), ("匂い", "におい"), ("が", "が"), ("するざます", "するざます")])])
        self.assertIn(("あと", "後", "equal", ("script",)), pairs)
        self.assertIn(("臭い", "匂い", "equal", ("script",)), pairs)
        self.assertEqual(c["summary"]["notes"]["script"], 2)
        self.assertEqual(c["summary"]["strict"]["different"], 2)  # 後 keyed のち, 臭い くさい

    def test_the_same_sound_in_other_kanji_is_a_homophone_and_stays_different(self):
        # GITS S01E02 10:20.4 "priority 6, difficulty 1": 要度 heard as 洋度; 16:47.2 聖 heard as 正; GITS S01E01
        # 12:32.2 子グモ ("baby spider" robots) heard as 小蜘蛛; 3:30.1 受諾 ("accepted") heard as 受託 ("entrusted")
        c, pairs = self.kinds(
            [evenly(620.0, 622.0, "要度６ 難度１", [("要", "よー"), ("度", "ど"), ("６ ", "ろく"), ("難度", "なんど"), ("１ ", "いち")]),
             evenly(1007.0, 1009.0, "聖庶民救済センターに", [("聖", "せー"), ("庶民", "しょみん"), ("救済", "きゅーさい")]),
             evenly(1100.0, 1102.0, "脱走小僧に子グモを仕込め", [("小僧", "こぞー"), ("に", "に"), ("子", "こ"), ("グモ", "ぐも"),
                                                                ("を", "お"), ("仕込め", "しこめ")]),
             evenly(1200.0, 1202.0, "彼は亡命を希望し 受諾され", [("希望", "きぼー"), ("し ", "し"), ("受諾", "じゅだく"),
                                                                  ("され", "され")])],
            [evenly(620.0, 622.0, "洋度6、南度1、", [("洋", "よー"), ("度", "ど"), ("6、", "ろく"), ("南", "みなみ"), ("度", "たび"),
                                                     ("1、", "いち")]),
             evenly(1007.0, 1009.0, "正庶民救済センターに", [("正", "せー"), ("庶民", "しょみん"), ("救済", "きゅーさい")]),
             evenly(1100.0, 1102.0, "脱走小僧に小蜘蛛を仕込め。", [("小僧", "こぞー"), ("に", "に"), ("小", "こ"), ("蜘蛛", "くも"),
                                                                  ("を", "お"), ("仕込め。", "しこめ")]),
             evenly(1200.0, 1202.0, "彼は亡命を希望し受託され、", [("希望", "きぼー"), ("し", "し"), ("受託", "じゅたく"),
                                                                    ("され、", "され")])])
        self.assertIn(("要", "洋", "different", ("homophone",)), pairs)
        self.assertIn(("聖", "正", "different", ("homophone",)), pairs)
        self.assertIn(("子", "小", "different", ("homophone",)), pairs)
        self.assertIn(("受諾", "受託", "different", ()), pairs)
        # "difficulty" heard as 南 ("south") 度 ("time"): paired with the one it overlaps most, the other only heard
        [(_, partner, kind, _)] = [p for p in pairs if p[0] == "難度"]
        self.assertEqual((partner in ("南", "度"), kind), (True, "different"))
        self.assertEqual(c["summary"]["notes"]["homophone"], 3)

    def test_sounds_alike_but_for_a_held_vowel_inside_a_kanji_word_are_not_its_spelling(self):
        # GITS S01E02 12:56.5 なあ 少佐 ("hey, Major") heard as ナーショさ (no word); 13:56.8 ５ミリ20連 ("5 mm,
        # 20 rounds") heard as 二重連 ("double chain"): alike but for a held vowel, yet not one word
        c, pairs = self.kinds(
            [(776.5, 777.0, "なあ 少佐", [("なあ ", "なー", 776.516, 776.776), ("少佐", "しょーさ", 776.776, 776.916)]),
             (836.0, 837.8, "５ミリ20連にしなさい", [("ミリ", "みり", 836.576, 836.796), ("20", "にじゅう", 836.796, 836.816),
                                                    ("連", "れん", 837.076, 837.236), ("に", "に", 837.236, 837.356)])],
            [(776.4, 777.1, "ナーショさ、", [("ナーショさ、", "さ", 776.4945, 777.0145)]),
             (836.0, 837.8, "5ミリ二重連にしなさい。", [
                 ("ミリ", "みり", 836.5845, 836.7045), ("二", "に", 836.8245, 836.9045),
                 ("重連", "じゅーれん", 836.9045, 837.1445), ("に", "に", 837.2245, 837.3045)])])
        self.assertEqual({k for w, h, k, _ in pairs if w in ("少佐", "20", "連") or h in ("ナーショさ", "重連")},
                         {"different", "only-written", "only-heard"})
        self.assertEqual(c["summary"]["spelling"], 0)

    def test_a_held_or_cut_vowel_or_a_small_tsu_is_spelling_not_a_disagreement(self):
        # GITS S01E02 0:39.4 "can't tell them, huh"; 1:03.0 "well, of course"; 13:03.4 "huh? really?!"; Chainsmoker
        # 2:02.0 "damn it!"
        c, pairs = self.kinds(
            [evenly(39.0, 40.5, "言えないよなあ", [("言えない", "いえない"), ("よ", "よ"), ("なあ　", "なー")]),
             evenly(63.0, 64.0, "そりゃ そうだろ", [("そりゃ ", "そりゃ"), ("そうだろ", "そーだろ")]),
             evenly(783.0, 784.5, "えっ ホント!?", [("えっ ", "えっ"), ("ホント!?", "ほんと")]),
             evenly(122.0, 123.0, "チ… チクショ～ッ", [("チ… ", "ち"), ("チクショ～ッ", "")])],
            [evenly(39.0, 40.5, "言えないよな。", [("言えない", "いえない"), ("よ", "よ"), ("な。", "な")]),
             evenly(63.0, 64.0, "そりゃそうだろう。", [("そりゃ", "そりゃ"), ("そうだろう。", "そーだろー")]),
             evenly(783.0, 784.5, "え、本当？", [("え、", "え"), ("本当？", "ほんとー")]),
             evenly(122.0, 123.0, "ち、ちくしょう！", [("ち、", "ち"), ("ちくしょう！", "ちくしょー")])])
        for pair in (("なあ", "な"), ("そうだろ", "そうだろう"), ("えっ", "え"), ("ホント", "本当"), ("チクショ～ッ", "ちくしょう")):
            self.assertIn((*pair, "spelling", ()), pairs)
        s = c["summary"]
        self.assertEqual((s["spelling"], s["disagreements"], s["strict"]["different"]), (5, 0, 5))

    def test_the_same_sound_spelled_in_other_kana_is_another_word(self):
        # GITS S01E02 "…Adrenal": the final particle わ written, the topic particle は heard (the auditor: unsure which)
        c, pairs = self.kinds([evenly(500.0, 501.0, "アドレナルわ～", [("アド", "あど"), ("レナル", "れなる"), ("わ～", "わ")])],
                              [evenly(500.0, 501.0, "アドレナルは。", [("アド", "あど"), ("レナル", "れなる"), ("は。", "わ")])])
        self.assertIn(("わ", "は", "different", ("homophone",)), pairs)

    def test_a_vocal_sound_on_one_side_or_spelled_differently_is_a_sound(self):
        # GITS S01E02 0:28.6 a grunt only written; 3:28.3 a laugh written オホホホホ, heard あはははは; 3:24.9 ん？ heard
        c, pairs = self.kinds(
            [evenly(28.6, 29.0, "ぐっ…", [("ぐっ…", "ぐっ")]),
             evenly(205.0, 206.0, "払ってね～", [("払って", "はらって"), ("ね～ ", "ね")]),
             evenly(208.3, 209.5, "オホホホホ…", [("オホホホホ…", "")])],
            [evenly(204.9, 205.0, "ん？", [("ん？", "ん")]),
             evenly(205.0, 206.0, "払ってね", [("払って", "はらって"), ("ね", "ね")]),
             evenly(208.3, 209.5, "あはははは。", [("あはははは。", "あはははは")])])
        self.assertIn(("ぐっ", None, "sound", ()), pairs)
        self.assertIn((None, "ん", "sound", ()), pairs)
        self.assertIn(("オホホホホ", "あはははは", "sound", ()), pairs)
        s = c["summary"]
        self.assertEqual((s["sound"], s["disagreements"]), (3, 0))
        self.assertEqual((s["strict"]["only-written"], s["strict"]["only-heard"], s["strict"]["different"]), (1, 1, 1))

    def test_in_a_stretch_that_differs_words_pair_by_time_not_by_place(self):
        # GITS S01E02 0:32.7 "your dad is a fool" and the wife's humming お料理 お料理 ("cooking, cooking") the
        # transcriber left out: by place お was paired with もんだ, 1.5 s before it; by time バカ者だ has バカ, もんだ
        # is only heard and the humming only written
        written = spoken([(31.9, 33.3, "お前の親父はバカ者だ", [("親父", "おやじ", 32.281, 32.522), ("は", "わ", 32.522, 32.742),
                                                             ("バカ者だ", "ばかしゃだ", 32.742, 33.222)]),
                          (34.6, 35.6, "お料理 お料理", [("お", "お", 34.583, 34.603), ("料理 ", "りょーり", 35.163, 35.384),
                                                        ("お", "お", 35.384, 35.604), ("料理", "りょーり", 35.604, 35.624)]),
                          (36.0, 36.5, "ドジ踏んで", [("ドジ", "どじ", 36.0, 36.2), ("踏んで", "ふんで", 36.2, 36.5)])])
        heard = spoken([(31.8, 33.3, "お前の親父はバカもんだ。", [
                            ("親父", "おやじ", 32.19, 32.47), ("は", "わ", 32.51, 32.59), ("バカ", "ばか", 32.75, 32.95),
                            ("もんだ。", "もんだ", 33.03, 33.31)]),
                        (36.0, 36.5, "ドジ踏んで", [("ドジ", "どじ", 36.05, 36.2), ("踏んで", "ふんで", 36.2, 36.5)])])
        c = compare(written, heard, JA)
        pairs = said(c, written, heard)
        self.assertIn(("バカ者だ", "バカ", "different", ()), pairs)
        self.assertIn((None, "もんだ", "only-heard", ()), pairs)
        self.assertEqual([p for p in pairs if p[0] in ("お", "料理")],
                         [(w, None, "only-written", ()) for w in ("お", "料理", "お", "料理")])
        self.assertEqual(c["summary"]["strict"]["different"], 2)  # バカ者だ/バカ and お/もんだ, by place

    def test_one_sound_written_and_heard_apart_in_time_order_is_one_pair(self):
        # GITS S01E02 2:41.9 a snort written フッ… and heard ふん、, listed by place once only written, once only heard;
        # 3:02.8 えっ？ written over the transcript's え？, its うわっ！ a second later
        c, pairs = self.kinds(
            [(161.8, 163.0, "フッ… してやられたな", [("フッ… ", "ふっ", 161.91, 162.0), ("してやられた", "してやられた", 162.0, 162.6)]),
             (182.8, 183.0, "えっ？", [("えっ？", "えっ", 182.821, 182.841)])],
            [(161.8, 163.0, "ふん、してやられたな。", [("ふん、", "ふん", 161.83, 161.95), ("してやられた", "してやられた", 162.0, 162.6)]),
             (183.71, 184.0, "うわっ！", [("うわっ！", "うわっ", 183.71, 183.989)]),
             (182.7, 182.9, "え？", [("え？", "え", 182.7655, 182.8455)])])
        self.assertIn(("フッ", "ふん", "sound", ()), pairs)
        self.assertIn(("えっ", "え", "spelling", ()), pairs)
        self.assertIn((None, "うわっ", "sound", ()), pairs)

    def test_a_lone_word_aligned_with_its_sound_far_away_is_no_pair_but_a_run_of_them_is_equal(self):
        # Chainsmoker Cat 8:20.3: the sequences took a meow written at 8:20.3 for one heard 14 s later
        c, pairs = self.kinds([(500.3, 500.5, "にゃ", [("にゃ", "にゃ", 500.34, 500.40)]),
                               (600.0, 601.0, "そうですね", [("そう", "そー", 600.0, 600.3), ("ですね", "ですね", 600.3, 601.0)])],
                              [(514.2, 514.5, "にゃ。", [("にゃ。", "にゃ", 514.2, 514.52)]),
                               (550.0, 550.5, "なんで", [("なんで", "なんで", 550.0, 550.5)]),
                               (603.0, 604.0, "そうですね", [("そう", "そー", 603.0, 603.3), ("ですね", "ですね", 603.3, 604.0)])])
        self.assertEqual(pairs[:3], [("にゃ", None, "only-written", ()), (None, "にゃ", "only-heard", ()),
                                     (None, "なんで", "only-heard", ())])
        self.assertEqual([(k, p["dt_ms"]) for (_, _, k, _), p in zip(pairs[3:], c["pairs"][3:])],
                         [("equal", 3000), ("equal", 3000)])  # a line 3 s off: equal, its dt says how far

    def test_with_no_hooks_a_language_compares_by_its_key_alone(self):
        # A spaced language gives only compare_key: words keyed as before, and a stretch cut differently still equal
        fr = langs.get("fr")

        def line(text, words):
            return {"lang": "fr", "cues": [{"start": 1.0, "end": 2.0, "offset": 0, "text": text, "words": [
                {"surface": w, "core": w, "start": a, "end": b} for w, a, b in words]}]}

        written = line("un week-end", [("un", 1.0, 1.2), ("week-end", 1.2, 2.0)])
        heard = line("un week end", [("un", 1.0, 1.2), ("week", 1.2, 1.6), ("end", 1.6, 2.0)])
        c = compare(written, heard, fr)
        self.assertEqual([(p["sub"], p["heard"], p["kind"]) for p in c["pairs"]],
                         [(0, 0, "equal"), (1, 1, "equal"), (None, 2, "equal")])
        self.assertEqual(c["summary"]["strict"], {"equal": 1, "different": 1, "only-written": 0, "only-heard": 1})


def spaced_source(code: str, lines) -> dict:
    """A src_aligned.json value of a language written with spaces, as a job writes one: lines of (start, end, text,
    [(surface, start, end)]), each word's core its surface without the marks at its ends (text._core). The lines are
    those of the round of 2026-11-18's runs (work/debug/<run>/job.1), copied as they are."""
    from learnsubs.text import _core
    return {"lang": code, "cues": [
        {"start": a, "end": b, "offset": 0.0, "text": text,
         "words": [{"surface": s, "core": _core(s), "reading": "", "roman": "", "pos": "", "start": t0, "end": t1,
                    "score": None, "above": "", "below": ""} for s, t0, t1 in words]}
        for a, b, text, words in lines]}


class SpacedTest(unittest.TestCase):
    """A language written with spaces has no compare_words of its own: its words are compared by spaced.py's facts,
    from the comparison's own errors the audits of Korean, Hebrew and Russian found (round 2026-11-18): a mark inside
    a word, a number or an abbreviation said otherwise than written, a stutter or a false start, a particle, a vowel
    letter, the language's sounds a voice makes, and one word the two sources put in another order."""

    def kinds(self, code, written, heard):
        written, heard = spaced_source(code, written), spaced_source(code, heard)
        c = compare(written, heard, langs.get(code))
        return c, said(c, written, heard)

    def test_korean_a_quotation_closed_on_its_particle_is_the_same_words(self):
        # Sebasi 0:15.4 "I asked him, 'Father, who am I?'": 누구지?’라고 written as one word, heard as two; 0:25.5
        # "'I wish there were a map of life' was what I needed most": 좋겠다’라는 and 좋겠다라는, and 인생에 ("in life")
        # heard 인생의 ("of life"), one sound: only the particle differs
        c, pairs = self.kinds("ko", [
            (14.47, 16.621, '‘아버지 나는 누구지?’라고 물어봤더니', [
                ('‘아버지', 14.47, 14.75), ('나는', 15.09, 15.39), ('누구지?’라고', 15.39, 16.171),
                ('물어봤더니', 16.171, 16.611)]),
            (25.537, 29.36, '‘인생에 지도가 있으면 좋겠다’라는 게 제일 절실했어요', [
                ('‘인생에', 25.537, 26.037), ('지도가', 26.037, 26.478), ('있으면', 26.478, 26.858),
                ('좋겠다’라는', 26.858, 28.139), ('게', 28.139, 28.259), ('제일', 28.259, 28.699),
                ('절실했어요', 28.699, 29.36)])], [
            (14.48, 16.66, '아버지, 나는 누구지? 라고 물어봤더니.', [
                ('아버지,', 14.48, 14.839), ('나는', 15.16, 15.32), ('누구지?', 15.44, 15.82), ('라고', 16.0, 16.12),
                ('물어봤더니.', 16.16, 16.66)]),
            (25.55, 29.37, '인생의 지도가 있으면 좋겠다라는 게 제일 절실했어요.', [
                ('인생의', 25.55, 25.949), ('지도가', 26.11, 26.43), ('있으면', 26.51, 26.79),
                ('좋겠다라는', 26.91, 28.03), ('게', 28.05, 28.149), ('제일', 28.35, 28.59), ('절실했어요.', 28.75, 29.37)])])
        self.assertIn(("누구지?’라고", "누구지", "equal", ("split",)), pairs)
        self.assertIn((None, "라고", "equal", ("split",)), pairs)
        self.assertIn(("좋겠다’라는", "좋겠다라는", "equal", ()), pairs)
        self.assertIn(("인생에", "인생의", "spelling", ()), pairs)
        self.assertEqual(c["summary"]["disagreements"], 0)

    def test_korean_a_stutter_a_contraction_and_a_sound_are_no_disagreement(self):
        # Replay 8:41.6 "Th-that..." and 8:45.5 "N-no! Not that": the stutter written, not heard; 11:27.6 "Sorry, I'll
        # go in first": heard 미-미안한데, 나-나; 5:52.9 "Yeah, you?": 응 ("yeah") heard as 음 ("hm"), 넌 ("you", topic)
        # as 너 ("you")
        c, pairs = self.kinds("ko", [
            (521.583, 522.303, '그...그게', [('그...그게', 521.583, 522.303)]),
            (525.465, 526.466, '아..아니야! 그런거', [('아..아니야!', 525.465, 526.166), ('그런거', 526.166, 526.426)]),
            (352.912, 353.912, '응, 넌?', [('응,', 352.912, 353.732), ('넌?', 353.732, 353.912)]),
            (687.552, 689.073, '미안한데 나 먼저 들어가 볼게!', [
                ('미안한데', 687.552, 687.892), ('나', 688.332, 688.412), ('먼저', 688.412, 688.612),
                ('들어가', 688.612, 688.852), ('볼게!', 688.852, 689.073)])], [
            (522.084, 522.404, '그게.', [('그게.', 522.0845, 522.4035)]),
            (525.804, 526.604, '아니야, 그런 거.', [('아니야,', 525.8045, 526.1045), ('그런', 526.1645, 526.3045),
                                                   ('거.', 526.3245, 526.6045)]),
            (352.938, 354.077, '음. 너?', [('음.', 352.938, 353.237), ('너?', 353.658, 354.077)]),
            (684.541, 689.181, '아, 가-깜빡했다. 미-미안한데 나-나 먼저 들어가 볼게.', [
                ('아,', 684.541, 684.98), ('가-깜빡했다.', 685.461, 686.621), ('미-미안한데', 687.221, 687.9),
                ('나-나', 688.061, 688.381), ('먼저', 688.421, 688.58), ('들어가', 688.621, 688.841),
                ('볼게.', 688.861, 689.181)])])
        self.assertIn(("그...그게", "그게", "spelling", ()), pairs)
        self.assertIn(("아..아니야", "아니야", "spelling", ()), pairs)
        self.assertIn(("응", "음", "sound", ()), pairs)
        self.assertIn(("넌", "너", "spelling", ()), pairs)
        self.assertIn(("미안한데", "미-미안한데", "spelling", ()), pairs)
        self.assertIn(("나", "나-나", "spelling", ()), pairs)
        self.assertIn((None, "아", "sound", ()), pairs)
        self.assertIn((None, "가-깜빡했다", "only-heard", ()), pairs)  # 가 is no piece of 깜빡: a real difference

    def test_korean_a_native_number_is_its_digits_and_another_counter_stays_different(self):
        # Sebasi 6:28.6 "you may meet ten books and not..." written 열 권을 ("ten volumes"), heard 10번을 ("ten
        # times"); 6:36.8 "even if I went on ten blind dates": 열 번을 and 10번을, one number said in native Korean
        c, pairs = self.kinds("ko", [
            (388.641, 391.283, '열 권을 만나도 못 할 수 있어요', [
                ('열', 388.641, 389.001), ('권을', 389.001, 389.301), ('만나도', 389.301, 389.761)]),
            (395.265, 398.087, '남자 친구 사귀고 싶어서 열 번을 소개팅을 나가도', [
                ('사귀고', 395.746, 396.066), ('싶어서', 396.066, 396.366), ('열', 396.786, 397.146),
                ('번을', 397.146, 397.407), ('소개팅을', 397.407, 397.867)])], [
            (388.686, 391.325, '10번을 만나도 못 할 수 있어요.', [('10번을', 388.686, 389.245), ('만나도', 389.366, 389.766)]),
            (395.61, 400.329, '친구 사귀고 싶어서 10번을 소개팅을 나가도', [
                ('사귀고', 395.85, 396.07), ('싶어서', 396.09, 396.369), ('10번을', 396.89, 397.37),
                ('소개팅을', 397.45, 397.81)])])
        self.assertIn(("열", None, "equal", ("split", "script")), pairs)
        self.assertIn(("번을", "10번을", "equal", ("split", "script")), pairs)
        self.assertEqual(pairs[:2], [("열", "10번을", "different", ()), ("권을", None, "only-written", ())])
        self.assertEqual(c["summary"]["disagreements"], 2)  # 열 권을 against 10번을: 10 volumes, 10 times

    def test_korean_yes_is_a_word_not_a_sound(self):
        # Replay 12:47.3: 네 ("yes") heard and not written stays only heard, as Japanese はい does
        c, pairs = self.kinds("ko", [(766.0, 767.0, '수업 잘 듣고!', [('수업', 766.0, 766.3), ('잘', 766.3, 766.5),
                                                                   ('듣고!', 766.5, 767.0)])],
                              [(765.8, 767.0, '음. 수업 잘 듣고.', [('음.', 765.8, 765.95), ('수업', 766.0, 766.3),
                                                                ('잘', 766.3, 766.5), ('듣고.', 766.5, 767.0)]),
                               (767.3, 767.5, '네.', [('네.', 767.3, 767.5)])])
        self.assertEqual([p for p in pairs if p[0] is None], [(None, "음", "sound", ()), (None, "네", "only-heard", ())])

    def test_hebrew_vowel_letters_numbers_and_abbreviations(self):
        # Underground 2:42.6 "what are you worth if you don't work?": 'תה, spoken אתה ("you") cut; 5:12.4 "5,000 views
        # we have on it already", heard חמשת אלפים ("five thousand"); 6:20.9 "this year's discovery goes to... Bladi
        # Wadi!", ל ("to") ending one line and heard on the name; TEDx Yanai 5:13.8 "Dr. John Gray's book", heard
        # דוקטור ("doctor"); 3:13.7 הכול and הכל ("everything")
        c, pairs = self.kinds("he", [
            (160.571, 163.332, 'אמר לי "מה אתה שווה בכלל אם \'תה לא עובד?"', [
                ('בכלל', 161.891, 162.432), ('אם', 162.432, 162.612), ("'תה", 162.612, 162.752),
                ('לא', 162.752, 162.912), ('עובד?"', 162.912, 163.332)]),
            (312.435, 314.036, '5,000 צפיות יש לנו על זה כבר.', [
                ('5,000', 312.435, 312.775), ('צפיות', 312.775, 313.376), ('יש', 313.376, 313.496)]),
            (378.541, 380.932, 'ותגלית השנה 2012 הולכת ל...', [
                ('2012', 379.441, 380.422), ('הולכת', 380.422, 380.902), ('ל...', 380.902, 380.922)]),
            (381.343, 382.403, 'בלאדי ואדי!', [('בלאדי', 381.343, 382.043), ('ואדי!', 382.043, 382.403)]),
            (400.0, 401.0, 'ד“ר ג’ון גריי איך הכול מתחיל.', [
                ('ד“ר', 400.0, 400.2), ('ג’ון', 400.2, 400.4), ('גריי', 400.4, 400.6), ('הכול', 400.6, 400.8)])], [
            (158.05, 163.369, 'בכלל אם אתה לא עובד?', [
                ('בכלל', 161.93, 162.29), ('אם', 162.45, 162.55), ('אתה', 162.57, 162.73), ('לא', 162.77, 162.89),
                ('עובד?', 162.97, 163.369)]),
            (312.5, 316.559, 'חמשת אלפים צפיות יש', [
                ('חמשת', 312.5, 312.8), ('אלפים', 312.82, 313.04), ('צפיות', 313.06, 313.339), ('יש', 313.38, 313.46)]),
            (378.43, 384.61, 'ותגלית השנה 2012 הולכת לבלדי ואדי,', [
                ('2012', 379.47, 380.03), ('הולכת', 380.47, 380.829), ('לבלדי', 380.91, 381.79),
                ('ואדי,', 382.03, 382.53)]),
            (400.0, 401.0, "דוקטור ג'ון גריי איך הכל מתחיל.", [
                ('דוקטור', 400.0, 400.2), ("ג'ון", 400.2, 400.4), ('גריי', 400.4, 400.6), ('הכל', 400.6, 400.8)])])
        self.assertIn(("תה", "אתה", "spelling", ()), pairs)
        self.assertIn(("5,000", "חמשת", "equal", ("split",)), pairs)
        self.assertIn((None, "אלפים", "equal", ("split",)), pairs)
        self.assertIn(("ל", None, "spelling", ("split",)), pairs)
        self.assertIn(("בלאדי", "לבלדי", "spelling", ("split",)), pairs)
        self.assertIn(("ד“ר", "דוקטור", "equal", ("script",)), pairs)
        self.assertIn(("הכול", "הכל", "spelling", ()), pairs)
        self.assertEqual(c["summary"]["disagreements"], 0)

    def test_hebrew_another_preposition_or_letter_stays_different(self):
        # Underground 7:40.7 "you can sleep here on a sofa": על ספה ("on a sofa") heard לספה ("to a sofa"), ע a
        # letter of its own; TEDx Yanai 4:01.7 זכרים ("males") heard שכרים: a real mishearing; and אוי ("oy") is a
        # sound
        c, pairs = self.kinds("he", [
            (459.376, 461.538, 'אתה יכול לישון פה על ספה, אחי, הלילה.', [
                ('פה', 460.597, 460.657), ('על', 460.657, 460.777), ('ספה,', 460.777, 461.037),
                ('אחי,', 461.037, 461.218)]),
            (241.0, 243.0, 'באוטיזם יש פי ארבעה יותר זכרים', [('יותר', 241.0, 241.5), ('זכרים', 241.7, 242.2)])], [
            (460.03, 463.51, 'אתה יכול לישון פה לספה, אחי, הלילה.', [
                ('פה', 460.59, 460.67), ('לספה,', 460.71, 461.01), ('אחי,', 461.05, 461.21)]),
            (240.5, 243.0, 'אוי. יותר שכרים', [('אוי.', 240.5, 240.8), ('יותר', 241.0, 241.5), ('שכרים', 241.7, 242.2)])])
        self.assertIn(("ספה", "לספה", "different", ()), pairs)
        self.assertIn(("על", None, "only-written", ()), pairs)
        self.assertIn(("זכרים", "שכרים", "different", ()), pairs)
        self.assertIn((None, "אוי", "sound", ()), pairs)

    def test_russian_yo_numbers_false_starts_and_hesitations(self):
        # No Films 2:59.5 "on the 4th floor", heard четвёртом ("fourth"); 12:36.9 "Who's sp... who's speaking?", a
        # false start written го..., heard г-; 13:00 "Er... Lyudmila Nikolaevna?", heard with Лю- before the name;
        # TEDx Federmesser 16:19.5 "the fiftieth anniversary", 50-летие heard; 13:53.2 жёлтая and желтая ("yellow")
        c, pairs = self.kinds("ru", [
            (174.738, 180.462, 'за угол налево на 4-м этаже.', [
                ('налево', 178.781, 179.361), ('на', 179.361, 179.481), ('4-м', 179.481, 180.062),
                ('этаже.', 180.062, 180.462)]),
            (756.732, 757.292, 'Кто го... кто говорит?', [
                ('Кто', 756.732, 756.872), ('го...', 756.872, 756.912), ('кто', 756.912, 756.992),
                ('говорит?', 756.992, 757.292)]),
            (780.968, 781.989, 'Э... Людмила Николавна?', [('Э...', 780.968, 780.988), ('Людмила', 780.988, 781.428)]),
            (978.897, 981.139, 'Когда будет пятидесятилетие со дня свадьбы.', [
                ('будет', 979.177, 979.477), ('пятидесятилетие', 979.477, 980.338), ('со', 980.338, 980.478)]),
            (990.0, 991.0, 'что она жёлтая, бледная', [('жёлтая,', 990.0, 990.5), ('бледная', 990.5, 991.0)])], [
            (174.756, 180.415, 'за угол налево, на четвёртом этаже.', [
                ('налево,', 178.8355, 179.2545), ('на', 179.3955, 179.4755), ('четвёртом', 179.5555, 180.0155),
                ('этаже.', 180.0755, 180.4145)]),
            (755.93, 757.45, 'Кто г- кто говорит?', [
                ('Кто', 755.93, 756.149), ('г-', 756.21, 756.489), ('кто', 756.73, 756.93), ('говорит?', 757.01, 757.45)]),
            (779.844, 782.083, 'Э-э, Лю- Людмила Николаевна?', [
                ('Э-э,', 779.8435, 780.1035), ('Лю-', 780.2435, 780.5825), ('Людмила', 781.0435, 781.4235)]),
            (978.884, 981.323, 'когда будет 50-летие со дня свадьбы.', [
                ('будет', 979.164, 979.383), ('50-летие', 979.524, 980.283), ('со', 980.324, 980.424)]),
            (990.0, 991.0, 'что она желтая, бледная', [('желтая,', 990.0, 990.5), ('бледная', 990.5, 991.0)])])
        self.assertIn(("4-м", "четвёртом", "spelling", ()), pairs)
        self.assertIn(("го", "г", "spelling", ()), pairs)
        self.assertIn((None, "Лю", "sound", ()), pairs)
        self.assertIn(("пятидесятилетие", "50-летие", "spelling", ()), pairs)
        self.assertIn(("жёлтая", "желтая", "equal", ()), pairs)
        self.assertEqual(c["summary"]["disagreements"], 0)
        self.assertEqual(c["summary"]["sound"] + c["summary"]["spelling"], 5)  # Э... and Э-э one pair of the five

    def test_a_number_in_digits_is_not_any_word_its_consonants_start(self):
        # No Films 3:01.0 двор ("yard") heard второй ("second"): no digits, no numeral; and 1911 heard 11-го: both
        # in digits, other numbers
        c, pairs = self.kinds("ru", [(612.0, 613.0, 'в 1911 году', [('в', 612.0, 612.1), ('1911', 612.1, 612.6),
                                                                    ('году', 612.6, 613.0)])],
                              [(612.0, 613.0, 'в 11-го году', [('в', 612.0, 612.1), ('11-го', 612.1, 612.6),
                                                               ('году', 612.6, 613.0)])])
        self.assertIn(("1911", "11-го", "different", ()), pairs)

    def test_one_word_the_sources_put_in_another_order_is_one_equal_pair(self):
        # No Films 4:01.0 "otherwise you would have got lost here": вы бы written, бы вы heard; TEDx Federmesser
        # 8:03.8 "from the fridge's door": дверцы холодильника written, холодильника дверцы heard. Each word once.
        c, pairs = self.kinds("ru", [
            (239.442, 241.924, 'а то вы бы здесь заблудились.', [
                ('а', 240.803, 240.863), ('то', 240.863, 240.983), ('вы', 240.983, 241.023), ('бы', 241.023, 241.183),
                ('здесь', 241.183, 241.343), ('заблудились.', 241.343, 241.924)]),
            (480.222, 484.385, 'звон бутылочный от дверцы холодильника.', [
                ('бутылочный', 482.924, 483.565), ('от', 483.565, 483.605), ('дверцы', 483.605, 483.785),
                ('холодильника.', 483.785, 484.385)])], [
            (239.4, 241.96, 'а то бы вы здесь заблудились.', [
                ('а', 240.82, 240.839), ('то', 240.88, 240.939), ('бы', 240.98, 241.04), ('вы', 241.08, 241.139),
                ('здесь', 241.18, 241.359), ('заблудились.', 241.4, 241.96)]),
            (480.176, 485.096, 'звон бутылочный от холодильника дверцы...', [
                ('бутылочный', 482.976, 483.535), ('от', 483.656, 483.755), ('холодильника', 483.856, 484.375),
                ('дверцы...', 484.536, 485.096)])])
        self.assertIn(("бы", "бы", "equal", ("moved",)), pairs)
        self.assertIn(("холодильника", "холодильника", "equal", ("moved",)), pairs)
        s = c["summary"]
        self.assertEqual((s["disagreements"], s["notes"]["moved"]), (0, 2))
        self.assertEqual(sum(p[0] == "бы" for p in pairs) + sum(p[1] == "бы" for p in pairs), 2)  # one pair of two


class NearestLineTest(unittest.TestCase):
    def test_one_long_line_among_many_doesn_t_slow_every_word(self):
        sign = (0.0, 600.0, 0, "看板", [])  # a sign shown for 10 minutes, under 2,000 dialogue lines
        dialogue = [(0.3 * k, 0.3 * k + 0.25, 0, f"台詞{k}", []) for k in range(2000)]
        written = source([sign, *dialogue])
        said = [(0.12 * k, 0.12 * k + 0.05) for k in range(5000)]  # 5,000 words heard, none written
        heard = source([(a, b, 0, "さ", [("さ", a, b, None)]) for a, b in said])
        started = time.perf_counter()
        c = compare(written, heard, JA)
        self.assertLess(time.perf_counter() - started, 1.0)
        self.assertEqual(c["summary"]["only-heard"], 5000)
        self.assertEqual(c["summary"]["only_heard_outside"], 0)  # the sign holds them all
        near = nearest_line(written)
        self.assertEqual([near(t) for t in (0, 360, 275, 601_000, 603_000)], [1, 2, 0, 0, None])
        # 0 ms: dialogue line 0 (line 1), shorter than the sign that holds it too; 360 ms: dialogue line 1; 275 ms:
        # between dialogue lines, held by the sign; 601 s: 1 s past the sign, 1.05 s past the last dialogue line;
        # 603 s: further than the margin from every line

class TrivialTest(unittest.TestCase):
    def test_the_subtitles_text_with_transcript_times_where_words_are_equal(self):
        c = compare(SUBTITLES, TRANSCRIPT, JA)
        made = hybrids.trivial(SUBTITLES, TRANSCRIPT, c, JA)
        self.assertEqual([line["text"] for line in made["cues"]], [line["text"] for line in SUBTITLES["cues"]])
        words = [w for line in made["cues"] for w in line["words"]]
        self.assertEqual([w["surface"] for w in words],
                         [w["surface"] for line in SUBTITLES["cues"] for w in line["words"]])
        self.assertEqual((words[0]["start"], words[0]["end"]), (1.3, 1.7))  # 今日, equal: the transcript's
        self.assertEqual((words[6]["start"], words[6]["end"]), (5.5, 5.9))  # まで, different: its own
        self.assertEqual((words[9]["start"], words[9]["end"]), (6.8, 7.0))  # よ。, only written: its own
        self.assertEqual(hybrids.checked(made), made)
        with tempfile.TemporaryDirectory() as t:
            write_film(Path(t), made)
            layer = source_layer(Path(t), JA, json.loads((Path(t) / "src_aligned.json").read_text()))
        self.assertEqual(layer["texts"], [line["text"] for line in SUBTITLES["cues"]])
        self.assertEqual(layer["shifts"], [0.2, 0.2])
        self.assertEqual([c[:2] for c in layer["cues"]], [[1000, 3000], [5000, 7000]])  # their own times
        self.assertTrue(all(w["runs"] for w in layer["words"]))


    def test_words_of_a_run_cut_differently_keep_their_own_times(self):
        written = spoken([(305.0, 307.0, "今月 金が", [("今月", "こんげつ", 305.38, 305.62), ("金", "きん", 305.62, 305.8),
                                                     ("が", "が", 305.8, 305.9)])])
        heard = spoken([(305.0, 307.0, "今月金が", [("今月金", "こんげつきん", 305.45, 305.86), ("が", "が", 305.86, 305.95)])])
        made = hybrids.trivial(written, heard, compare(written, heard, JA), JA)
        self.assertEqual([(w["start"], w["end"]) for w in made["cues"][0]["words"]],
                         [(305.38, 305.62), (305.62, 305.8), (305.86, 305.95)])


class CheckedTest(unittest.TestCase):
    def test_a_value_that_is_not_a_source_is_refused_saying_what_is_wrong(self):
        good = SUBTITLES["cues"][0]
        for value, said in ((None, "a dict"), ({"cues": "x"}, "cues"), ({"cues": [{**good, "text": 3}]}, "line 0's text"),
                            ({"cues": [{**good, "words": [{"surface": "今日"}]}]}, "line 0's word 0"),
                            ({"cues": [{**good, "start": "1"}]}, "line 0's start"),
                            ({"cues": [{**good, "offset": 2}]}, "before 0"),
                            ({"cues": [{**good, "end": 1.0}]}, "line 0 runs from 1.2 s to 1.0 s"),
                            ({"cues": [{**good, "words": [{**good["words"][0], "start": -1}]}]}, "line 0's word 0 runs")):
            with self.subTest(said), self.assertRaisesRegex(ValueError, said):
                hybrids.checked(value)


class LoadTest(unittest.TestCase):
    def test_a_name_is_module_colon_function_and_one_that_cant_be_imported_is_refused(self):
        self.assertIs(hybrids.load("learnsubs.debug.hybrids:trivial"), hybrids.trivial)
        for name, said in (("trivial", "module:function"), ("no_such_module_here:f", "can't be imported"),
                           ("learnsubs.debug.hybrids:nothing", "has no function nothing")):
            with self.subTest(name), self.assertRaisesRegex(hybrids.Unavailable, said):
                hybrids.load(name)


class Modules(unittest.TestCase):
    """Hybrid modules written for a test, in a directory on the module path (a hybrid's process takes it)."""

    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.modules = self.root / "modules"
        self.modules.mkdir()
        sys.path.insert(0, str(self.modules))
        self.addCleanup(sys.path.remove, str(self.modules))

    def module(self, body: str, name: str | None = None) -> str:
        """A module of `body` (its hybrid is f), as "module:f"."""
        name = name or f"hybrid_{uuid.uuid4().hex[:8]}"
        (self.modules / f"{name}.py").write_text(textwrap.dedent(body))
        return f"{name}:f"


class CallTest(Modules):
    def call(self, name, **kwargs):
        return hybrids.call(name, SUBTITLES, TRANSCRIPT, compare(SUBTITLES, TRANSCRIPT, JA), "ja", **kwargs)

    def test_a_hybrid_is_called_in_its_own_process_and_what_it_prints_is_its_log(self):
        name = self.module("""
            def f(subtitles, transcript, comparison, lang):
                print("thinking about", lang.code)
                return subtitles
            """)
        answer, printed = self.call(name)
        self.assertEqual(answer["source"], SUBTITLES)
        self.assertEqual(printed, ["thinking about ja"])
        path = self.modules / f"{name.split(':')[0]}.py"
        self.assertEqual((answer["file"], answer["sha256"]),
                         (str(path), hashlib.sha256(path.read_bytes()).hexdigest()))
        self.assertFalse((self.modules / "__pycache__").exists())

    def test_one_that_gives_no_source_says_why(self):
        for body, said in (("import os\ndef f(*a):\n    os.write(1, b'noise')\n    return a[0]\n",
                            "wrote something besides its answer to stdout: 'noise"),
                           ("import os\ndef f(*a):\n    os._exit(3)\n", "exited with code 3 without a source"),
                           ("import time\ndef f(*a):\n    time.sleep(30)\n", "ran past 1 s and was stopped")):
            with self.subTest(said), self.assertRaisesRegex(hybrids.HybridError, said):
                self.call(self.module(body), timeout=1)
        answer, _ = self.call(self.module("import sys\ndef f(*a):\n    sys.exit(4)\n"))
        self.assertEqual(answer["error"], "SystemExit: it exited with code 4")
        answer, printed = self.call(self.module("def f(*a):\n    raise KeyError('x')\n"))
        self.assertEqual(answer["error"], "KeyError: 'x'")
        self.assertIn("KeyError: 'x'", printed[-1])

    def test_what_it_prints_is_kept_to_its_tail_and_it_still_returns(self):
        name = self.module("""
            import sys
            def f(subtitles, transcript, comparison, lang):
                for k in range(50_000):
                    print(f"line {k:05d} " + "x" * 90, file=sys.stderr if k % 2 else sys.stdout)
                return subtitles
            """)  # about 5 MB, half of it printed to stdout (which is its log too)
        answer, printed = self.call(name)
        self.assertEqual(answer["source"], SUBTITLES)
        self.assertEqual(len(printed), hybrids.LOG_LINES)
        self.assertLessEqual(sum(len(line) + 1 for line in printed), hybrids.LOG_BYTES)
        self.assertTrue(printed[-1].startswith("line 49999 "))

    def test_an_answer_too_big_or_missing_says_so(self):
        with patch.object(hybrids, "MAX_ANSWER_BYTES", 1000), \
                self.assertRaisesRegex(hybrids.HybridError, "wrote more than 1,000 bytes to stdout"):
            self.call(self.module("def f(*a):\n    return a[0]\n"))
        with self.assertRaisesRegex(hybrids.HybridError, "exited without an answer"):
            self.call(self.module("import os\ndef f(*a):\n    os._exit(0)\n"))

    def test_a_hybrid_stopped_takes_what_it_started_with_it(self):
        pid_file = self.root / "pid"
        name = self.module(f"""
            import subprocess, time
            def f(*a):
                child = subprocess.Popen(["sleep", "60"])
                open({str(pid_file)!r}, "w").write(str(child.pid))
                time.sleep(60)
            """)
        with self.assertRaisesRegex(hybrids.HybridError, "ran past 2 s"):
            self.call(name, timeout=2)
        pid = int(pid_file.read_text())
        for _ in range(50):  # reaped by init once its parent is gone
            try:
                os.kill(pid, 0)
            except ProcessLookupError:
                break
            time.sleep(0.05)
        else:
            self.fail(f"the hybrid's child {pid} is still running")

    def test_a_hybrid_gets_none_of_the_secrets(self):
        name = self.module("""
            import os
            from learnsubs.debug.hybrids import SECRETS
            def f(subtitles, *a):
                print(sorted(k for k in os.environ if k in SECRETS), os.environ.get("LEARNSUBS_TEST_KEPT"))
                return subtitles
            """)
        with patch.dict(os.environ, {**{k: "secret" for k in hybrids.SECRETS}, "LEARNSUBS_TEST_KEPT": "kept"}):
            _, printed = self.call(name)
        self.assertEqual(printed, ["[] kept"])
        try:
            from learnsubs.debug import relay_client
        except ImportError:  # its CTC engine's packages
            return
        self.assertEqual(hybrids.SECRETS[:2], (relay_client.URL_VAR, relay_client.TOKEN_VAR))

    def test_check_loads_it_in_a_process_of_its_own(self):
        hybrids.check(self.module("def f(*a):\n    return a[0]\n"))
        with self.assertRaisesRegex(hybrids.Unavailable, "can't be imported"):
            hybrids.check(self.module("import no_such_module_here\ndef f(*a):\n    pass\n"))
        with self.assertRaisesRegex(hybrids.Unavailable, "has no function f"):
            hybrids.check(self.module("g = 1\n"))


# Hybrids the runs below are given: the module is this one, as tests/ is on the path.
def raises(subtitles, transcript, comparison, lang):
    raise RuntimeError("this hybrid refuses")


def letterless(subtitles, transcript, comparison, lang):
    """The subtitles, their first line made "……": the file read back has no such line (text.load_cues leaves out a
    line without a letter)."""
    made = hybrids.trivial(subtitles, transcript, comparison, lang)
    made["cues"][0] = {**made["cues"][0], "text": "……", "words": []}
    return made


def bundle_of(run_dir: Path, n: int = 1) -> tuple[Path, dict]:
    b = bundle.build(run_dir, n, state=launch.run_state(run_dir / f"job.{n}"))
    return b, json.loads((b / "manifest.json").read_text())


def stage(manifest, id, variant=None, translation=None) -> dict:
    return next(s for s in manifest["stages"] if (s["id"], s["variant"], s["translation"]) == (id, variant, translation))


def events(d: Path) -> list[dict]:
    return [json.loads(line) for line in (d / "events.jsonl").read_text().splitlines()]


@unittest.skipUnless(HAS_FFMPEG, "needs ffmpeg and ffprobe")
@unittest.skipUnless(HAS_TORCH, "needs torch (align.py)")
class HybridRunTest(Modules):
    """Runs of both sources, stubbed, with a hybrid."""

    def test_a_hybrid_edited_between_two_runs_of_one_process_runs_as_it_is_now(self):
        name = self.module("""
            from learnsubs.debug.hybrids import trivial as f
            """, "edited_hybrid")
        importlib.import_module("edited_hybrid")  # this process has the first version, as a server would
        path = self.modules / "edited_hybrid.py"
        run_dir = make_run(self.root, "both", hybrid=name)
        _, manifest = bundle_of(run_dir)
        first = stage(manifest, "hybrid")
        self.assertEqual(first["state"], "done")
        file = bundle_of(run_dir)[0] / first["file"]
        self.assertEqual(json.loads(file.read_text())["data"],
                         {"function": name, "file": str(path), "sha256": hashlib.sha256(path.read_bytes()).hexdigest()})
        path.write_text("def f(*a):\n    raise RuntimeError('the second version refuses')\n")
        make_run(self.root, "both", hybrid=name)
        b, manifest = bundle_of(run_dir, 2)
        second = stage(manifest, "hybrid")
        self.assertEqual(second["state"], "failed")
        self.assertIn("the second version refuses", second["error"])
        self.assertEqual(json.loads((b / second["file"]).read_text())["data"]["sha256"],
                         hashlib.sha256(path.read_bytes()).hexdigest())
        self.assertIn("RuntimeError: the second version refuses", [line["text"] for line in second["log"]])

    def test_a_source_refused_after_it_was_aligned_is_not_compared_and_no_hybrid_is_made_of_it(self):
        with patch.object(job, "check_alignment", side_effect=Refused("subsMismatch", "these don't match")):
            run_dir = make_run(self.root, "both", hybrid="learnsubs.debug.hybrids:trivial")
        self.assertTrue((run_dir / "job.1" / "subtitles" / "src_aligned.json").exists())
        self.assertFalse((run_dir / "job.1" / "hybrid").exists())
        b, manifest = bundle_of(run_dir)
        self.assertEqual(bundle.validate(b), [])
        compared = stage(manifest, "compare")
        self.assertEqual(compared["state"], "skipped")
        self.assertIn("the subtitles job failed (Refused: these don't match)", compared["error"])
        self.assertEqual(stage(manifest, "layer", "transcript", "gloss")["state"], "done")
        self.assertEqual(stage(manifest, "hybrid")["state"], "skipped")


    def test_the_trivial_hybrid_is_a_third_variant_with_its_own_translations_and_the_bundle_is_sound(self):
        run_dir = make_run(self.root, "both", hybrid="learnsubs.debug.hybrids:trivial")
        d = run_dir / "job.1" / "hybrid"
        for name in ("job.json", "started.json", "events.jsonl", "trace.jsonl", "src.srt", "src_aligned.json",
                     "layers/source.json", "layers/gloss.json", "layers/subtitles.json"):
            self.assertTrue((d / name).is_file(), name)
        said = [e["type"] for e in events(d)]
        self.assertEqual((said.count("source"), said.count("translation"), said[-1]), (1, 2, "done"))
        hybrid_layer = json.loads((d / "layers" / "source.json").read_text())
        subtitles_layer = json.loads((run_dir / "job.1" / "subtitles" / "layers" / "source.json").read_text())
        self.assertEqual(hybrid_layer["texts"], subtitles_layer["texts"])
        self.assertNotEqual(hybrid_layer["words"], subtitles_layer["words"])  # the words the transcript heard moved

        b, manifest = bundle_of(run_dir)
        self.assertEqual(bundle.validate(b), [])
        self.assertEqual(manifest["variants"], ["subtitles", "transcript", "hybrid"])
        self.assertEqual(stage(manifest, "hybrid")["state"], "done")
        self.assertEqual(stage(manifest, "layer", "hybrid", "gloss")["state"], "done")
        for id in ("read", "sync", "transcribe"):
            self.assertEqual(stage(manifest, id, "hybrid")["state"], "skipped", id)
        compared = stage(manifest, "compare")
        self.assertEqual(compared["state"], "done")
        self.assertEqual([c["name"] for c in compared["checks"]], ["compare.heard_frac", "compare.dt_p90_ms"])
        self.assertTrue(all(c["pass"] for c in compared["checks"]))
        content = json.loads((b / compared["file"]).read_text())
        self.assertTrue(content["matchings"])
        for m in content["matchings"]:
            self.assertEqual(m["kind"], "compare")
            self.assertTrue(all(r["ref"].startswith("subtitles.src.words/") for r in m["rows"]))
            self.assertTrue(all(c["ref"].startswith("transcript.src.words/") for c in m["cols"]))
        first = content["matchings"][0]
        self.assertEqual(sum(map(sum, first["matrices"]["equal"])), first["attrs"]["equal"])
        self.assertGreater(first["attrs"]["equal"], 0)
        [disagreements] = content["tracks"]
        self.assertEqual(disagreements["id"], "compare.disagreements")
        # The stub's transcript hears only the first two lines: the rest were only written.
        self.assertIn("only-written", {i["attrs"]["kind"] for i in disagreements["items"]})
        self.assertEqual(content["data"]["summary"]["equal"], first["attrs"]["equal"] + content["matchings"][1]["attrs"]["equal"])

    def test_a_hybrid_that_fails_fails_only_its_own_variant(self):
        for name, said in (("test_debug_compare:raises", "RuntimeError: this hybrid refuses"),
                           ("test_debug_compare:letterless", "aren't the source subtitles' lines")):
            with self.subTest(name):
                root = self.root / name.split(":")[1]
                root.mkdir()
                run_dir = make_run(root, "both", hybrid=name)
                self.assertEqual(events(run_dir / "job.1" / "hybrid")[-1]["type"], "failed")
                b, manifest = bundle_of(run_dir)
                self.assertEqual(bundle.validate(b), [])
                hybrid = stage(manifest, "hybrid")
                self.assertEqual(hybrid["state"], "failed")
                self.assertIn(said, hybrid["error"])
                self.assertEqual(stage(manifest, "layer", "hybrid", "gloss")["state"], "skipped")
                for v in ("subtitles", "transcript"):
                    self.assertEqual(stage(manifest, "layer", v, "gloss")["state"], "done", v)
                    self.assertEqual(events(run_dir / "job.1" / v)[-1]["type"], "done")
                self.assertEqual(stage(manifest, "compare")["state"], "done")

    def test_a_run_of_both_without_a_hybrid_compares_them(self):
        run_dir = make_run(self.root, "both")
        b, manifest = bundle_of(run_dir)
        self.assertEqual(bundle.validate(b), [])
        self.assertEqual(manifest["variants"], ["subtitles", "transcript"])
        self.assertEqual(stage(manifest, "compare")["state"], "done")
        self.assertEqual(stage(manifest, "hybrid")["state"], "skipped")


class RefusedTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)

    def test_a_hybrid_needs_both_sources(self):
        with self.assertRaisesRegex(ValueError, "--source=both"):
            run.run(self.root, {"lang": "ja", "source": "transcript"}, hybrid="learnsubs.debug.hybrids:trivial")
        self.assertEqual(list(self.root.iterdir()), [])

    @unittest.skipUnless(HAS_FFMPEG and pages.available(), "needs ffmpeg, ffprobe, node and web/node_modules")
    def test_plan_refuses_a_hybrid_it_can_t_import_or_without_both_before_anything_is_made(self):
        film = make_film(self.root / "film.mkv")
        for asked, said in (({"hybrid": "no_such_module_here:f", "source": "both"}, "can't be imported"),
                            ({"hybrid": "learnsubs.debug.hybrids:trivial", "source": "subtitles"}, "--source=both")):
            with self.subTest(said), self.assertRaisesRegex(launch.Refused, said):
                launch.plan(str(film), asked, self.root / "runs")
        planned = launch.plan(str(film), {"hybrid": "learnsubs.debug.hybrids:trivial", "source": "both"},
                              self.root / "runs")
        self.assertEqual(planned["options"]["hybrid"], "learnsubs.debug.hybrids:trivial")
        self.assertFalse((self.root / "runs").exists())


class NotMadeTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.run_dir = Path(temp.name) / "run"
        self.run_dir.mkdir()

    def manifest(self, launched, record=None) -> dict:
        bundle.write_json(self.run_dir / "run.json", {
            "options": {"lang": "ja", "source": "both", "hybrid": "learnsubs.debug.hybrids:trivial", "relay": False},
            "launch": launched})
        if record is not None:
            (self.run_dir / "job.1").mkdir()
            bundle.write_json(self.run_dir / "job.1" / "compare.json", record)
        b = bundle.build(self.run_dir, 1, state="failed")
        self.assertEqual(bundle.validate(b), [])
        return json.loads((b / "manifest.json").read_text())

    def test_a_hybrid_asked_for_in_a_run_that_failed_before_it_says_why(self):
        manifest = self.manifest({"phase": "ended", "error": "ValueError: ffmpeg says no", "failed_at": "inputs"})
        self.assertEqual(manifest["variants"], ["subtitles", "transcript", "hybrid"])
        hybrid = stage(manifest, "hybrid")
        self.assertEqual((hybrid["state"], hybrid["error"]), ("failed", "ValueError: ffmpeg says no"))

    def test_a_hybrid_of_sources_whose_comparing_failed_says_so(self):
        manifest = self.manifest({"phase": "ended", "error": None, "failed_at": None},
                                 {"started": 1, "ended": 2, "error": "KeyError: 'cues'"})
        self.assertEqual(stage(manifest, "compare")["state"], "failed")
        hybrid = stage(manifest, "hybrid")
        self.assertEqual((hybrid["state"], hybrid["error"]), ("skipped", "not made: comparing failed (KeyError: 'cues')"))

    def test_a_hybrid_of_sources_that_were_not_compared_is_skipped_saying_why(self):
        manifest = self.manifest({"phase": "ended", "error": None, "failed_at": None},
                                 {"started": 1, "ended": 2, "skipped": "the subtitles job failed (Refused: no)"})
        compared, hybrid = stage(manifest, "compare"), stage(manifest, "hybrid")
        self.assertEqual((compared["state"], compared["error"]), ("skipped", "the subtitles job failed (Refused: no)"))
        self.assertEqual((hybrid["state"], hybrid["error"]),
                         ("skipped", "not made: the subtitles job failed (Refused: no)"))


if __name__ == "__main__":
    unittest.main()
