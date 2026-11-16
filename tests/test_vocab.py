"""A film's own words (learnsubs/vocab.py), from the lines of Link Click S01E01 and S01E02 as the runs of 2026-11-16
had them (Bilibili's simplified track and the transcript of the same audio, on the audio's timeline; the English of
the film's own "Dialogue" track), with their times in ms."""
import contextlib
import io
import json
import tempfile
import unittest
from pathlib import Path

from learnsubs import langs, trace, vocab
from learnsubs.text import Cue
from tests.debug_stubs import srt

ZH = langs.get("zh")

# Bilibili's lines that name someone, and the English over each (S01E01)
E01 = [(13610, 14570, "你只有12个小时"),  # You only have 12 hours: 小时 "hours", no name
       (126740, 127780, "程小时"), (154900, 155740, "乔苓姐"), (164110, 165610, "你学学人家陆光"),
       (168490, 169400, "乔苓姐"), (175650, 178940, "希望我们能在雀德游戏后天公布第三季度财报之前"),
       (396060, 398190, "陆光这什么情况啊"), (592560, 593560, "陆光"), (1032500, 1032990, "程小时"),
       (1033540, 1034200, "程小时"), (1087790, 1090700, "昨日新闻雀德游戏因财报数据做假而遭停牌")]
E01_EN = [(13560, 15150, "First, you only get twelve hours."),
          (126810, 128110, "Hey, Cheng Xiaoshi!"), (155010, 157100, "Qiao Ling, show me the picture."),
          (164480, 167150, "You can learn from Lu Guang!\nHe's younger but way more mature!"),
          (168030, 169110, "Uh, Qiao Ling..."),
          (175700, 181660, "wants us to obtain Quede Games' financial data\nbefore their third quarterly report two days from now."),
          (395960, 398170, "Lu Guang, what the heck is going on?"), (592320, 595370, "Lu Guang, I hate you!"),
          (1032470, 1035260, "Cheng Xiaoshi, calm down!"),
          (1087070, 1090910, "Yesterday, Quede Games was suspended\ndue to fraudulent financial reports.")]


def cues(lines, shift=0) -> list[Cue]:
    return [Cue(a + shift, b + shift, text, text) for a, b, text in lines]


def cut(tokenize, text: str) -> str:
    return "|".join(w.surface for w in tokenize(text))


class SpellingsTest(unittest.TestCase):
    def keys(self, *lines):
        return vocab.spellings(cues([(0, 1, text) for text in lines]))

    def test_a_capitalised_word_and_two_or_three_in_a_row_are_spellings(self):
        self.assertEqual(self.keys("Hey, Cheng Xiaoshi!", "oh, hey"),
                         [{"cheng": "Cheng", "xiaoshi": "Xiaoshi", "chengxiaoshi": "Cheng Xiaoshi"}, {}])
        self.assertEqual(self.keys("wants us to obtain Quede Games' financial data"),
                         [{"quede": "Quede", "games": "Games", "quedegames": "Quede Games"}])
        self.assertEqual(self.keys('How about we call it the "Xialin Noodle Shop"?')[0]["xialinnoodleshop"],
                         "Xialin Noodle Shop")

    def test_words_are_in_a_row_only_with_nothing_but_space_between_them(self):
        self.assertEqual(self.keys("Lin said Zhen was here, Lin.\nZhen left."),
                         [{"lin": "Lin", "zhen": "Zhen"}])
        self.assertEqual(self.keys("It was Lin\nZhen")[0].get("linzhen"), "Lin Zhen")  # over the cue's row break

    def test_a_word_the_translation_also_writes_in_lower_case_is_no_name(self):
        # (no line of the two films needs this: made up)
        self.assertEqual(self.keys("Mama, look!", "go ask your mama"), [{}, {}])
        self.assertEqual(self.keys("Mama, look!", "go ask Lu Guang"),
                         [{"mama": "Mama"}, {"lu": "Lu", "guang": "Guang", "luguang": "Lu Guang"}])
        self.assertEqual(self.keys("Hey Cheng Xiaoshi", "oh, hey"),  # "Hey" isn't the first of the row
                         [{"cheng": "Cheng", "xiaoshi": "Xiaoshi", "chengxiaoshi": "Cheng Xiaoshi"}, {}])


class TranslationNamesTest(unittest.TestCase):
    def test_the_names_the_english_spells_are_found_with_how_it_spells_them(self):
        found = vocab.translation_names(ZH, cues(E01), cues(E01_EN))
        self.assertEqual(found["names"], {
            "程小时": {"key": "chengxiaoshi", "spelt": "Cheng Xiaoshi", "places": 3},
            "乔苓": {"key": "qiaoling", "spelt": "Qiao Ling", "places": 2},
            "陆光": {"key": "luguang", "spelt": "Lu Guang", "places": 3},
            "雀德": {"key": "quede", "spelt": "Quede", "places": 2}})
        # 小时 "hours" is spelt by "Xiaoshi" only inside 程小时, and 游戏 "Games" is no pinyin
        self.assertEqual(sorted({(i, key) for i, _, _, key in found["places"]}),
                         [(1, "chengxiaoshi"), (2, "qiaoling"), (3, "luguang"), (4, "qiaoling"), (5, "quede"),
                          (6, "luguang"), (7, "luguang"), (8, "chengxiaoshi"), (9, "chengxiaoshi"), (10, "quede")])

    def test_a_line_far_from_the_one_that_spells_it_is_no_evidence(self):
        late = [(a + 20_000, b + 20_000, text) if text == "陆光" else (a, b, text) for a, b, text in E01]
        self.assertEqual(vocab.translation_names(ZH, cues(late), cues(E01_EN))["names"]["陆光"]["places"], 2)
        only = vocab.translation_names(ZH, cues([(60_000, 61_000, "陆光")]), cues([(10_000, 11_000, "Lu Guang!")]))
        self.assertEqual(only["names"], {})

    def test_the_files_need_not_be_lined_up(self):
        """Bilibili's file as it is, 35.33 s behind the film's audio and its English."""
        found = vocab.translation_names(ZH, cues(E01, shift=35_330), cues(E01_EN))
        self.assertEqual(set(found["names"]), {"程小时", "乔苓", "陆光", "雀德"})
        self.assertAlmostEqual(found["offset_ms"], 35_330, delta=300)
        # 13 in its 4 s (each 程小时 is spelt by "Cheng Xiaoshi" and by "Xiaoshi"), 4 in the next densest 2 s
        self.assertEqual((found["pile"], found["rest"]), (13, 4))

    def test_an_offset_is_believed_only_when_it_clearly_beats_the_next(self):
        self.assertEqual(vocab.offset([35_000, 35_200, 35_400, 35_900, 36_000] + [9_000, -80_000]), (35_400, 5, 1))
        self.assertEqual(vocab.offset([35_000, 35_200, 35_400, 35_900]), (0, 0, 0))  # under PILE
        self.assertEqual(vocab.offset([35_000, 35_200, 35_400, 35_900, 36_000, 9_100, 9_300, -80_000])[0], 0)  # 5 to 2
        self.assertEqual(vocab.offset([]), (0, 0, 0))

    def test_a_translation_not_in_latin_letters_spells_nothing(self):
        self.assertTrue(vocab.latin("en"))
        self.assertTrue(vocab.latin("de"))
        self.assertFalse(vocab.latin("ja"))
        self.assertFalse(vocab.latin("ru"))
        self.assertFalse(vocab.latin("und"))


class FilmTest(unittest.TestCase):
    """vocab.film on a job's directory: src.srt, and tr.srt when the supplied translation was read."""

    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.d = Path(tmp.name)

    def film(self, src, tr=None, lang=ZH, **kwargs):
        (self.d / "src.srt").write_text(srt(src), encoding="utf-8")
        if tr is not None:
            (self.d / "tr.srt").write_text(srt(tr), encoding="utf-8")
        self.printed = io.StringIO()
        with contextlib.redirect_stdout(self.printed), trace.recording(self.d):
            made = vocab.film(lang, self.d, **kwargs)
        self.notes = [json.loads(line) for line in (self.d / "trace.jsonl").read_text(encoding="utf-8").splitlines()] \
            if (self.d / "trace.jsonl").exists() else []
        return made

    def test_the_films_lang_splits_its_lines_knowing_its_names(self):
        lang = self.film(E01 + [(200_000, 201_000, "一定得问乔苓要加班费")], E01_EN)
        self.assertEqual(cut(ZH.tokenize, "程小时"), "程|小时")
        self.assertEqual(cut(lang.tokenize, "程小时"), "程小时")
        self.assertEqual(cut(lang.tokenize, "一定得问乔苓要加班费"), "一定|得|问|乔苓|要|加班费")
        self.assertEqual(cut(lang.tokenize, "你只有12个小时"), "你|只有|12|个|小时")
        self.assertEqual((lang.code, lang.clean, lang.name), (ZH.code, ZH.clean, ZH.name))

    def test_the_vocabulary_is_written_and_noted(self):
        self.film(E01 + [(700_000, 701_000, "这新来的"), (800_000, 801_000, "坑爹啊"), (900_000, 901_000, "这新来的")], E01_EN)
        record = json.loads((self.d / "vocabulary.json").read_text(encoding="utf-8"))
        self.assertEqual(record["offset"], {"ms": 30, "pile": 13, "rest": 4})
        self.assertEqual(record["names"][0], {"name": "程小时", "by": "translation", "spelt": "Cheng Xiaoshi", "places": 3})
        self.assertEqual([n["name"] for n in record["names"]], ["程小时", "乔苓", "陆光", "雀德"])
        # 财报 "financial report", and 因财报 "because of the financial report" in 因财报数据做假 "for faked report data"
        self.assertEqual([w["word"] for w in record["words"]], ["财报", "因财报", "这新来", "坑爹"])
        self.assertEqual(record["words"][2:], [
            {"word": "这新来", "places": 2, "line": "这新来的", "t0": 700_000, "t1": 701_000, "parts": ["这", "新", "来"],
             "by": "frequency", "edge": 261791},
            {"word": "坑爹", "places": 1, "line": "坑爹啊", "t0": 800_000, "t1": 801_000, "parts": ["坑爹"],
             "by": "frequency", "edge": 3182}])
        self.assertEqual((record["words"][0]["places"], record["words"][0]["parts"]), (1, ["财报"]))
        kinds = {n["kind"]: n for n in self.notes}
        self.assertEqual(kinds["vocab.offset"]["ms"], 30)
        self.assertEqual(kinds["vocab.names"]["names"], record["names"])
        self.assertEqual(kinds["vocab.words"]["words"], record["words"])
        self.assertIn("4 names the translation spells; 4 words guessed, 1 split", self.printed.getvalue())

    def test_without_a_translation_or_with_one_in_another_script_no_name_is_spelt(self):
        lang = self.film(E01)
        self.assertEqual(cut(lang.tokenize, "程小时"), "程|小时")
        self.assertEqual(json.loads((self.d / "vocabulary.json").read_text(encoding="utf-8"))["names"], [])
        self.assertNotIn("vocab.offset", [n["kind"] for n in self.notes])
        lang = self.film(E01, E01_EN, tr_language="ru")
        self.assertEqual(cut(lang.tokenize, "程小时"), "程|小时")

    def test_a_language_without_the_rules_is_given_back_untouched(self):
        for code in ("ja", "fr"):
            lang = langs.get(code)
            self.assertIs(self.film(E01, E01_EN, lang=lang), lang)
            self.assertFalse((self.d / "vocabulary.json").exists())
            self.assertEqual(self.notes, [])
            self.assertEqual(self.printed.getvalue(), "")


if __name__ == "__main__":
    unittest.main()
