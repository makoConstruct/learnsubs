"""A film's own words (learnsubs/vocab.py), from the lines of Link Click S01E01 and S01E02 as the runs of 2026-11-16
had them (Bilibili's simplified track and the transcript of the same audio, on the audio's timeline; the English of
the film's own "Dialogue" track), with their times in ms."""
import contextlib
import io
import json
import re
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from learnsubs import credentials, langs, trace, vocab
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


class AnswersTest(unittest.TestCase):
    """What is made of the model's answers, as it gave them for these films on 2026-11-16."""

    def test_the_names_listed_are_taken_once_each(self):
        self.assertEqual(vocab._listed('{"names": ["程小时", "陆光", "光光", "陆光", "朱总"]}'),
                         ["程小时", "陆光", "光光", "朱总"])
        self.assertEqual(vocab._listed('Here they are: {"names": []}'), [])

    def test_an_answer_cut_off_gives_what_it_had_listed(self):
        """The model once repeated one name until its token limit."""
        self.assertEqual(vocab._listed('{"names": ["陆光", "朱总", "朱总", "朱总", "朱'), ["陆光", "朱总"])

    def test_an_answer_that_lists_nothing_readable_cant_be_used(self):
        self.assertIsNone(vocab._listed("I can't help with that."))
        self.assertIsNone(vocab._listed('{"names": "陆光"}'))

    def test_verdicts_are_read_by_their_place(self):
        answer = ('{"words": [{"i": 0, "one": true}, {"i": 1, "one": false, "parts": ["这", "张"]}, '
                  '{"i": 7, "one": true}, {"i": 2, "one": "yes"}]}')
        self.assertEqual(vocab._judged(3)(answer), {0: (True, None), 1: (False, ["这", "张"])})
        self.assertIsNone(vocab._judged(5)(answer))  # under half of them judged: asked again
        self.assertEqual(vocab._judged(2)('{"words": [{"i": 0, "one": true}, {"i": 1, "one": fal'), {0: (True, None)})
        self.assertIsNone(vocab._judged(2)("no"))


class AcceptedTest(unittest.TestCase):
    """Which of the names the model listed are taken (its lists for the two films' supplied subtitles and for
    S01E01's transcript, in its order)."""

    def test_only_what_the_dictionary_lacks_and_holds_no_known_name(self):
        text = "程小时\n陆光光光\n乔苓姐\n雀德游戏\n是EMMA\n朱总"
        names, declined = vocab.accepted(ZH, ["程小时", "陆光", "光光", "乔苓", "乔苓姐", "雀德", "EMMA", "朱总"], text,
                                         {"程小时": "", "乔苓": "", "陆光": "", "雀德": ""})
        self.assertEqual(names, ["朱总"])  # Boss Zhu
        self.assertEqual(declined, [{"name": "光光", "why": "a dictionary word, or not 2 to 4 characters"},
                                    {"name": "乔苓姐", "why": "holds the name 乔苓"},  # sister Qiao Ling
                                    {"name": "EMMA", "why": "a dictionary word, or not 2 to 4 characters"}])

    def test_a_string_is_never_cut_down_to_a_name(self):
        text = "叫香花草的植物\n夏林面馆\n女寝那一碗\n男寝那一碗\n看我庐山升龙霸"
        known = dict.fromkeys(["乔苓", "予夏", "夏林", "林贞", "襄庄", "陆光"], "")
        names, declined = vocab.accepted(ZH, ["陆光", "予夏", "林贞", "乔苓", "襄庄", "香花草", "夏林面馆", "女寝那一碗",
                                              "男寝那一碗", "庐山升龙霸"], text, known)
        self.assertEqual(names, ["香花草"])  # the herb; not 女寝那 of 女寝那一碗, "the girls' dorm bowl"
        self.assertEqual({d["name"]: d["why"] for d in declined}, {
            "夏林面馆": "holds the name 夏林",  # Xia Lin Noodles
            "女寝那一碗": "a dictionary word, or not 2 to 4 characters",
            "男寝那一碗": "a dictionary word, or not 2 to 4 characters",
            "庐山升龙霸": "a dictionary word, or not 2 to 4 characters"})

    def test_the_shortest_is_the_name_whatever_the_order_and_what_no_line_writes_is_none(self):
        names, declined = vocab.accepted(ZH, ["乔玲姐", "乔玲", "缺德游戏", "缺德", "祝总", "林贞"],
                                         "乔玲姐，把照片拿来吧。\n缺德游戏\n祝总", {"缺德": ""})
        self.assertEqual(names, ["乔玲", "祝总"])
        self.assertEqual(declined, [{"name": "林贞", "why": "not in the lines"},
                                    {"name": "乔玲姐", "why": "holds the name 乔玲"},
                                    {"name": "缺德游戏", "why": "holds the name 缺德"}])


# Lines of S01E01 with a word jieba guesses, and the model's verdict on each (True: one word; else its parts)
GUESSED = [(300_000, 301_000, "你说的有戏不会指的是床戏吧"),  # You don't mean a bed scene, do you
           (310_000, 311_000, "这张是EMMA前天晚上十点"),  # This one is Emma, 10 pm two days ago
           (320_000, 321_000, "想傍个男人坐享其成"),  # wants to latch onto a man and live off him
           (330_000, 331_000, "奶狗不都叫汪汪么"),  # don't puppies all go woof
           (340_000, 341_000, "不不不不用了朱总"),  # no, no, no need, Boss Zhu
           (350_000, 351_000, "一定得问乔苓要加班费")]  # remind me to ask Qiao (Ling) to pay us overtime
VERDICTS = {"财报": True, "床戏": True, "这张": ["这", "张"], "想傍个": ["想", "傍个"], "奶狗": ["奶", "狗"],
            "因财报": ["因", "财报"]}
LISTED = ["程小时", "陆光", "光光", "乔苓", "乔苓姐", "雀德", "EMMA", "朱总"]


class FilmTest(unittest.TestCase):
    """vocab.film on a job's directory: src.srt, and tr.srt when the supplied translation was read. The model is
    answered here: `listed`, the names it lists, and `verdicts`, by word (one it has none for is left out of its
    answer); None for either: its request fails. `asked`: the requests it was sent."""

    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.d = Path(tmp.name) / "job"
        self.d.mkdir()
        self.listed, self.verdicts, self.asked, self.unusable = None, None, [], 0
        test = self

        async def post(client, sem, body, what):
            test.asked.append(dict(body))
            prompt = body["messages"][0]["content"]
            if test.unusable:
                test.unusable -= 1
                content = "Sorry, what?"
            elif '{"names"' in prompt:
                if test.listed is None:
                    raise RuntimeError("vocab: 503 busy, 5 times")
                content = json.dumps({"names": test.listed}, ensure_ascii=False)
            else:
                if test.verdicts is None:
                    raise RuntimeError("vocab: 503 busy, 5 times")
                words = []
                for i, word in re.findall(r"^(\d+): (\S+)   in: ", prompt, re.M):
                    verdict = test.verdicts.get(word)
                    if verdict is not None:
                        words.append({"i": int(i), "one": True} if verdict is True else
                                     {"i": int(i), "one": False, "parts": verdict})
                content = json.dumps({"words": words}, ensure_ascii=False)
            return {"choices": [{"message": {"content": content}}], "usage": {"cost": 0.0002}}

        for patcher in (patch.object(vocab, "post", post), patch.object(vocab, "CACHE", Path(tmp.name) / "paid"),
                        patch.object(vocab, "provider", return_value=("https://provider.invalid", "offline"))):
            self.enterContext(patcher)

    def film(self, src, tr=None, lang=ZH, **kwargs):
        (self.d / "src.srt").write_text(srt(src), encoding="utf-8")
        (self.d / "tr.srt").unlink(missing_ok=True)
        if tr is not None:
            (self.d / "tr.srt").write_text(srt(tr), encoding="utf-8")
        (self.d / "trace.jsonl").unlink(missing_ok=True)
        self.printed, self.spent = io.StringIO(), []
        with contextlib.redirect_stdout(self.printed), trace.recording(self.d):
            made = vocab.film(lang, self.d, spend=self.spent.append, **kwargs)
        self.notes = [json.loads(line) for line in (self.d / "trace.jsonl").read_text(encoding="utf-8").splitlines()] \
            if (self.d / "trace.jsonl").exists() else []
        return made

    def record(self) -> dict:
        return json.loads((self.d / "vocabulary.json").read_text(encoding="utf-8"))

    def prompts(self) -> list[str]:
        return [body["messages"][0]["content"] for body in self.asked]

    def test_the_films_lang_splits_its_lines_knowing_its_names(self):
        lang = self.film(E01 + [(200_000, 201_000, "一定得问乔苓要加班费")], E01_EN)
        self.assertEqual(cut(ZH.tokenize, "程小时"), "程|小时")
        self.assertEqual(cut(lang.tokenize, "程小时"), "程小时")
        self.assertEqual(cut(lang.tokenize, "一定得问乔苓要加班费"), "一定|得|问|乔苓|要|加班费")
        self.assertEqual(cut(lang.tokenize, "你只有12个小时"), "你|只有|12|个|小时")
        self.assertEqual((lang.code, lang.clean, lang.name), (ZH.code, ZH.clean, ZH.name))

    def test_the_vocabulary_is_written_and_noted(self):
        self.film(E01 + [(700_000, 701_000, "这新来的"), (800_000, 801_000, "坑爹啊"), (900_000, 901_000, "这新来的")], E01_EN)
        record = self.record()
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
        self.assertIn("4 names the translation spells, 0 more the model lists; 4 words guessed, 1 split",
                      self.printed.getvalue())

    def test_without_a_translation_or_with_one_in_another_script_no_name_is_spelt(self):
        lang = self.film(E01)
        self.assertEqual(cut(lang.tokenize, "程小时"), "程|小时")
        self.assertEqual(self.record()["names"], [])
        self.assertNotIn("vocab.offset", [n["kind"] for n in self.notes])
        lang = self.film(E01, E01_EN, tr_language="ru")
        self.assertEqual(cut(lang.tokenize, "程小时"), "程|小时")

    def test_a_language_without_the_rules_is_given_back_untouched_and_nothing_is_asked(self):
        for code in ("ja", "fr"):
            lang = langs.get(code)
            self.assertIs(self.film(E01, E01_EN, lang=lang), lang)
            self.assertFalse((self.d / "vocabulary.json").exists())
            self.assertEqual((self.notes, self.printed.getvalue(), self.asked), ([], "", []))

    def test_a_name_is_read_as_the_translation_spells_it(self):
        """单 is dān, and Shàn as a surname; 仇 chóu, and Qiú. (No line of the two films has such a name: made up,
        with real surnames.)"""
        lang = self.film([(1000, 2000, "单雨来了"), (5000, 6000, "仇英呢"), (9000, 10_000, "陆光")],
                         [(1000, 2000, "Shan Yu is here."), (5000, 6000, "Where's Qiu Ying?"), (9000, 10_000, "Lu Guang.")])
        self.assertEqual([(w.surface, w.above, w.roman) for w in lang.tokenize("单雨来了")][0], ("单雨", "shànyǔ", "shanyu"))
        self.assertEqual([(w.surface, w.above) for w in lang.tokenize("仇英呢")][0], ("仇英", "qiúyīng"))
        self.assertEqual([(w.surface, w.above) for w in ZH.tokenize("仇英呢")][0], ("仇英", "chóuyīng"))
        self.assertEqual(self.record()["names"], [
            {"name": "单雨", "by": "translation", "spelt": "Shan Yu", "places": 1, "read": "shànyǔ"},
            {"name": "仇英", "by": "translation", "spelt": "Qiu Ying", "places": 1, "read": "qiúyīng"},
            {"name": "陆光", "by": "translation", "spelt": "Lu Guang", "places": 1}])  # read as usual: not said

    def test_the_model_lists_names_and_judges_each_guessed_word(self):
        self.listed, self.verdicts = LISTED, VERDICTS
        lang = self.film(E01 + GUESSED, E01_EN)
        record = self.record()
        self.assertEqual([(n["name"], n["by"]) for n in record["names"]],
                         [("程小时", "translation"), ("乔苓", "translation"), ("陆光", "translation"),
                          ("雀德", "translation"), ("朱总", "model")])
        self.assertEqual(record["names"][-1], {"name": "朱总", "by": "model", "places": 1})
        self.assertEqual([d["name"] for d in record["declined"]], ["光光", "乔苓姐", "EMMA"])
        self.assertEqual({w["word"]: (w["parts"], w["by"]) for w in record["words"]}, {
            "财报": (["财报"], "model"), "因财报": (["因", "财报"], "model"), "床戏": (["床戏"], "model"),
            "这张": (["这", "张"], "model"), "想傍个": (["想", "傍个"], "model"), "奶狗": (["奶", "狗"], "model")})
        self.assertNotIn("edge", record["words"][0])
        self.assertEqual(cut(lang.tokenize, "你说的有戏不会指的是床戏吧"), "你|说|的|有戏|不会|指|的|是|床戏|吧")
        self.assertEqual(cut(lang.tokenize, "这张是EMMA前天晚上十点"), "这|张|是|EMMA|前天|晚上|十点")
        self.assertEqual(cut(lang.tokenize, "想傍个男人坐享其成"), "想|傍个|男人|坐享其成")
        self.assertEqual(cut(lang.tokenize, "不不不不用了朱总"), "不|不|不|不用|了|朱总")
        self.assertEqual(cut(lang.tokenize, "昨日新闻雀德游戏因财报数据做假而遭停牌"),
                         "昨日|新闻|雀德|游戏|因|财报|数据|做|假|而|遭|停牌")
        self.assertIn("4 names the translation spells, 1 more the model lists; 6 words guessed, 4 split; $0.00040",
                      self.printed.getvalue())
        self.assertEqual(self.spent, [0.0002, 0.0002])

    def test_what_the_model_is_asked(self):
        self.listed, self.verdicts = LISTED, VERDICTS
        self.film(E01 + GUESSED, E01_EN)
        names, words = self.prompts()
        self.assertIn("These are lines of a Chinese film, in order.", names)
        self.assertIn("The film's English translation writes these names: Cheng Xiaoshi, Qiao Ling, Lu Guang, Quede. "
                      "Each is in the lines, perhaps written in more than one way", names)
        self.assertIn("\nLines:\n你只有12个小时\n程小时\n乔苓姐\n", names)
        self.assertNotIn('"words"', names)  # only names: its "words" differed between two askings
        # every word still guessed once the names of both are words, each with a line it is in; 问乔苓 is none now
        self.assertIn("The program already knows these names of the film: 程小时, 乔苓, 陆光, 雀德, 朱总.\n", words)
        self.assertIn("\n0: 财报   in: 希望我们能在雀德游戏后天公布第三季度财报之前\n1: 因财报   in: 昨日新闻雀德游戏因财报数据做假而遭停牌\n"
                      "2: 床戏   in: 你说的有戏不会指的是床戏吧\n3: 这张   in: 这张是EMMA前天晚上十点\n", words)
        self.assertNotIn("问乔苓", words)
        self.assertEqual([(b["model"], b["max_tokens"], b["temperature"]) for b in self.asked],
                         [(vocab.MODEL, 3000, 0), (vocab.MODEL, 8000, 0)])

    def test_without_a_translation_the_model_is_asked_without_a_hint(self):
        self.listed, self.verdicts = ["乔苓", "朱总"], {}
        lang = self.film(GUESSED)
        self.assertNotIn("translation", self.prompts()[0])
        self.assertEqual(cut(lang.tokenize, "一定得问乔苓要加班费"), "一定|得|问|乔苓|要|加班费")

    def test_an_answer_is_kept_and_not_paid_for_twice(self):
        self.listed, self.verdicts = LISTED, VERDICTS
        self.film(E01 + GUESSED, E01_EN)
        first = self.record()
        self.assertEqual(len(self.asked), 2)
        self.film(E01 + GUESSED, E01_EN)
        self.assertEqual((len(self.asked), self.spent, self.record()), (2, [], first))
        self.assertEqual(len(list(vocab.CACHE.glob("*.json"))), 2)

    def test_many_guessed_words_are_asked_about_in_batches(self):
        self.listed, self.verdicts = LISTED, VERDICTS
        with patch.object(vocab, "BATCH", 4):
            self.film(E01 + GUESSED, E01_EN)
        self.assertEqual(len(self.asked), 3)
        self.assertIn("\n0: 想傍个   in: 想傍个男人坐享其成\n1: 奶狗   in: 奶狗不都叫汪汪么\n", self.prompts()[2])
        self.assertEqual({w["word"]: w["parts"] for w in self.record()["words"]}["奶狗"], ["奶", "狗"])

    def test_an_answer_that_cant_be_used_is_asked_for_again_with_a_seed(self):
        self.listed, self.verdicts, self.unusable = LISTED, VERDICTS, 1
        self.film(E01 + GUESSED, E01_EN)
        self.assertEqual([b.get("seed") for b in self.asked], [None, 1, None])
        self.assertEqual(len(list(vocab.CACHE.glob("*.json"))), 2)  # the unusable one isn't kept
        self.assertEqual(self.record()["names"][-1]["name"], "朱总")
        del self.asked[:]
        with credentials.offline() as unsent:  # an offline run finds the answer where the paid run kept it
            self.film(E01 + GUESSED, E01_EN)
        self.assertEqual((self.asked, unsent, self.record()["names"][-1]["name"]), ([], {}, "朱总"))

    def test_an_offline_run_counts_the_requests_it_lacks_and_stops(self):
        self.listed, self.verdicts = LISTED, VERDICTS
        with credentials.offline() as unsent, self.assertRaises(credentials.Offline) as raised:
            self.film(E01 + GUESSED, E01_EN)
        self.assertEqual((unsent, self.asked), ({"vocab": 1}, []))
        self.assertIn("1 vocab request is not in its cache", str(raised.exception))
        self.film(E01 + GUESSED, E01_EN)  # paid for
        with credentials.offline() as unsent:
            lang = self.film(E01 + GUESSED, E01_EN)
        self.assertEqual((unsent, len(self.asked)), ({}, 2))
        self.assertEqual(cut(lang.tokenize, "不不不不用了朱总"), "不|不|不|不用|了|朱总")

    def test_a_model_that_fails_never_fails_the_job(self):
        lang = self.film(E01 + GUESSED, E01_EN)  # both requests fail
        self.assertEqual(cut(lang.tokenize, "程小时"), "程小时")  # the translation's names
        self.assertEqual(cut(lang.tokenize, "这张是EMMA前天晚上十点"), "这|张|是|EMMA|前天|晚上|十点")  # the free rule
        self.assertEqual({w["by"] for w in self.record()["words"]}, {"frequency"})
        log = self.printed.getvalue().splitlines()
        self.assertEqual(len(log), 2)
        self.assertEqual(log[1], "  the film's own words: the model wasn't asked about its names (RuntimeError: vocab: 503 "
                                 "busy, 5 times) or the words it guessed (RuntimeError: vocab: 503 busy, 5 times): the "
                                 "free rules decided those")
        self.assertEqual(self.spent, [])

    def test_a_model_with_no_key_never_fails_the_job(self):
        with patch.object(vocab, "provider", side_effect=RuntimeError("OPENROUTER_API_KEY is not configured.")):
            lang = self.film(E01 + GUESSED, E01_EN)
        self.assertEqual(cut(lang.tokenize, "程小时"), "程小时")
        self.assertIn("the model wasn't asked about its names (RuntimeError: OPENROUTER_API_KEY is not configured.)",
                      self.printed.getvalue())

    def test_a_word_the_model_didnt_judge_goes_by_the_free_rule(self):
        self.listed, self.verdicts = [], {k: v for k, v in VERDICTS.items() if k not in ("这张", "床戏")}
        self.film(E01 + GUESSED, E01_EN)
        words = {w["word"]: w for w in self.record()["words"]}
        self.assertEqual((words["这张"]["parts"], words["这张"]["by"], words["这张"]["edge"]), (["这", "张"], "frequency", 261791))
        self.assertEqual((words["床戏"]["parts"], words["床戏"]["by"]), (["床戏"], "frequency"))
        self.assertEqual(words["奶狗"]["by"], "model")
        self.assertNotIn("wasn't asked", self.printed.getvalue())

    def test_parts_that_dont_spell_the_word_are_not_used_and_the_dictionary_cuts_it(self):
        self.listed, self.verdicts = [], {**VERDICTS, "想傍个": ["想", "傍", "个", "男人"], "床戏": ["床戏"]}
        lang = self.film(E01 + GUESSED, E01_EN)
        words = {w["word"]: w for w in self.record()["words"]}
        self.assertEqual((words["想傍个"]["parts"], words["想傍个"]["by"]), (["想", "傍", "个"], "model"))
        self.assertEqual(words["床戏"]["parts"], ["床", "戏"])  # not one word, it said, and gave no parts
        self.assertEqual(cut(lang.tokenize, "想傍个男人坐享其成"), "想|傍|个|男人|坐享其成")


if __name__ == "__main__":
    unittest.main()
