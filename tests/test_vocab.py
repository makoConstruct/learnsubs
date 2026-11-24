"""A film's own words (learnsubs/vocab.py), from the lines of Link Click S01E01 and S01E02 as the runs of 2026-11-16
had them (Bilibili's simplified track and the transcript of the same audio, on the audio's timeline; the English of
the film's own "Dialogue" track), with their times in ms."""
import contextlib
import hashlib
import importlib
import io
import json
import re
import tempfile
import unittest
from dataclasses import replace
from pathlib import Path
from unittest.mock import patch

from learnsubs import credentials, langs, source_timing, trace, vocab
from learnsubs.langs import han
from learnsubs.text import Cue, load_cues
from tests.debug_stubs import srt
from tests.test_source_timing import heard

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

    def test_a_hyphenated_name_is_one_word_where_the_language_says_so(self):
        """Hong Kong writes a given name's syllables joined by a hyphen (Chi-bun), and some surnames (Au-Yeung)."""
        line = [Cue(0, 1000, "Just call me Chi-bun, Mr Kwok.")]
        self.assertEqual(vocab.spellings(line, hyphens=True),
                         [{"just": "Just", "chibun": "Chi-bun", "mr": "Mr", "kwok": "Kwok", "mrkwok": "Mr Kwok"}])
        self.assertEqual(vocab.spellings([Cue(0, 1000, "go ask Au-Yeung.")], hyphens=True), [{"auyeung": "Au-Yeung"}])
        self.assertEqual(vocab.spellings([Cue(0, 1000, "This is Kwok Chi-bun.")], hyphens=True),
                         [{"this": "This", "kwok": "Kwok", "chibun": "Chi-bun", "kwokchibun": "Kwok Chi-bun"}])
        # what it gives without (every language but one whose module says HYPHENS)
        self.assertEqual(vocab.spellings(line), [{"just": "Just", "chi": "Chi", "mr": "Mr", "kwok": "Kwok", "mrkwok": "Mr Kwok"}])
        self.assertEqual(vocab.spellings(line, hyphens=False), vocab.spellings(line))
        # the lower-case test reads the joined word: "well-known" makes "Well-known" no name, as "hey" does "Hey"
        self.assertEqual(vocab.spellings([Cue(0, 1, "Well-known, Chi-bun."), Cue(2, 3, "it's well-known")], hyphens=True),
                         [{"chibun": "Chi-bun"}, {}])

    def test_only_a_language_that_says_so_reads_hyphens(self):
        self.assertFalse(ZH.hyphens)
        self.assertFalse(langs.get("fr").hyphens)
        with patch.object(importlib.import_module("learnsubs.langs.zh"), "HYPHENS", True, create=True):
            self.assertTrue(langs.get.__wrapped__("zh").hyphens)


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

    def test_a_language_that_reads_hyphens_finds_a_hyphenated_name(self):
        """(Link Click's English writes no hyphen: made up from its names)"""
        en = [(a, b, text.replace("Cheng Xiaoshi", "Cheng Xiao-shi")) for a, b, text in E01_EN]
        found = vocab.translation_names(replace(ZH, hyphens=True), cues(E01), cues(en))
        self.assertEqual(found["names"]["程小时"], {"key": "chengxiaoshi", "spelt": "Cheng Xiao-shi", "places": 3})

    def test_a_translation_not_in_latin_letters_spells_nothing(self):
        self.assertTrue(vocab.latin("en"))
        self.assertTrue(vocab.latin("de"))
        self.assertFalse(vocab.latin("ja"))
        self.assertFalse(vocab.latin("ru"))
        self.assertFalse(vocab.latin("und"))


# The transcript of S01E02 where it names someone the English spells: the transcriber wrote Lin Zhen four ways and
# Xiang Zhuang two
E02T = [(44560, 49300, "哦，雨夏，林真。"), (224170, 225850, "雨夏，别纠结了。"), (312830, 315339, "林真，你这拿的是什么呀？"),
        (435359, 438400, "陆光，你尝不到实在可惜哦。"), (702345, 706450, "哎，原来这张照片是林真拍的。"),
        (712760, 713040, "林震，"), (938150, 939490, "香庄？"), (939910, 942840, "哎呦，香庄可是个好地方哈。"),
        (958895, 962655, "也就是说，林真经常去香庄，是因为"), (974745, 979650, "林珍在汤面里加的应该是香花草粉。"),
        (979650, 982050, "这种植物只生长在香庄。"), (984569, 986930, "香庄，香花草？"),
        (1043214, 1047155, "嘿，这张不就是林臻的手机屏保吗？"), (1082395, 1087033, "林震，可真有你的。"),
        (1122370, 1125409, "哎，要不就叫夏林面馆，怎么样？"),
        (1155260, 1161080, "在我们乡庄，长辈们就爱拿香花草磨成的粉撒在饭菜里。")]
E02_EN = [(45400, 46400, "It's Yu Xia..."), (46400, 47360, "and Lin Zhen."), (223870, 226120, "Yu Xia, I think that's enough."),
          (312710, 315090, "Lin Zhen, what's that?"), (435250, 438630, "Too bad you can't have some, Lu Guang!"),
          (703520, 705940, "Lin Zhen took this?"), (712610, 713780, "Lin Zhen."), (938210, 939420, '"Xiang Zhuang"?'),
          (959190, 962860, "So that means, Lin Zhen goes to Xiang Zhuang..."),
          (975330, 979370, "Miss Lin Zhen must've used\nthe powder of fragrant flowers for her soup."),
          (979960, 982250, "It only grows in Xiang Zhuang."), (984340, 987220, "Did you say Xiang Zhuang fragrant flowers?"),
          (1044360, 1046650, "It's the wallpaper from Lin Zhen's phone!"), (1085440, 1087610, "You're a genius, Lin Zhen!"),
          (1122180, 1125480, 'How about we call it the "Xialin Noodle Shop"?'),
          (1155050, 1160680, "Back in Xiang Zhuang, the older folks liked to sprinkle\nthe powder of fragrant flowers on their food.")]
# S01E01's: Cheng Xiaoshi twice as 程小时 and once as 程笑时; Quede as 缺德 "wicked" twice and 确德 once
E01T = [(126839, 127600, "哎，程笑时，"), (175550, 181310, "希望我们能在缺德游戏后天公布第三季度财报之前，提早拿到他们的核心财务数据。"),
        (258270, 259270, "你只有十二个小时。"), (1031150, 1035150, "程小时，程小时，别干傻事了。"),
        (1086485, 1090524, "昨日，缺德游戏因财报数据作假而遭停牌，"),
        (1275710, 1279909, "据警方调查，死者生前在确德游戏担任财务相关工作，")]
E01T_EN = [(126810, 128110, "Hey, Cheng Xiaoshi!"),
           (175700, 181660, "wants us to obtain Quede Games' financial data\nbefore their third quarterly report two days from now."),
           (258200, 259900, "You only get twelve hours, Xiaoshi."),  # (the name added here, for the test)
           (1032470, 1035260, "Cheng Xiaoshi, calm down!"),
           (1087070, 1090910, "Yesterday, Quede Games was suspended\ndue to fraudulent financial reports."),
           (1275630, 1280350, "According to the police, the deceased worked\nin the financial department at Quede Games.")]


class RespellingsTest(unittest.TestCase):
    def changes(self, src, tr):
        src = cues(src)
        found = vocab.translation_names(ZH, src, cues(tr))
        return [(src[c["line"]].text, c["from"], c["to"]) for c in vocab.respellings(ZH, src, found["places"])]

    def test_a_name_written_several_ways_is_written_as_it_is_most_often(self):
        self.assertEqual(self.changes(E02T, E02_EN), [
            ("林震，", "林震", "林真"), ("林珍在汤面里加的应该是香花草粉。", "林珍", "林真"),
            ("嘿，这张不就是林臻的手机屏保吗？", "林臻", "林真"), ("林震，可真有你的。", "林震", "林真"),
            ("在我们乡庄，长辈们就爱拿香花草磨成的粉撒在饭菜里。", "乡庄", "香庄")])

    def test_a_dictionary_word_is_never_rewritten_nor_written_in_a_names_place(self):
        """缺德 "wicked" may be what was said, and it isn't counted as a way Quede is written: 确德 is the only one.
        The 小时 "hours" a line of the English with "Xiaoshi" in it stands over stays."""
        self.assertEqual(self.changes(E01T, E01T_EN), [("哎，程笑时，", "程笑时", "程小时")])

    def test_a_tie_is_left(self):
        self.assertEqual(self.changes([l for l in E02T if "林真" not in l[2] and "林珍" not in l[2]], E02_EN),
                         [("嘿，这张不就是林臻的手机屏保吗？", "林臻", "林震"), ("在我们乡庄，长辈们就爱拿香花草磨成的粉撒在饭菜里。", "乡庄", "香庄")])
        self.assertEqual(self.changes([l for l in E02T if "林" in l[2] and "林真，你" not in l[2] and "林震，可" not in l[2]
                                       and "原来" not in l[2] and "也就是说" not in l[2]], E02_EN), [])  # one each of four

    def test_only_where_the_translation_spells_it(self):
        far = [*E02T, (500_000, 501_000, "林震来了")]  # no "Lin Zhen" in the English near it
        self.assertNotIn("林震来了", [text for text, _, _ in self.changes(far, E02_EN)])


YUE = langs.get("yue")
# A made-up Cantonese film: its transcript, as a recogniser might hear it, and its translation into written Chinese, as
# a Hong Kong release has one. The names are made up: 雲芽村 (a village, wan4 ngaa4 cyun1) heard as 雲牙村, 健祥 (gin6
# coeng4) as 劍祥 (gim3: the coda), 寧山 (ning4 saan1) as 零山 (ling4: n and l).
HEARD = [(1000, 3000, "我哋要去雲牙村。"),  # we have to go to Wan-nga village
         (5000, 7000, "劍祥，你等陣。"),  # Kin-cheung, wait a moment
         (9000, 11000, "零山係邊個？"),  # who is Ning-saan?
         (13000, 15000, "雲牙村好遠㗎。"),  # Wan-nga village is far away: no line of the translation near it
         (17000, 19000, "鳳凰去咗邊？"),  # where did the phoenix go? (fung6 wong4, not 父王 fu6 wong4 "father king")
         (21000, 23000, "師間到啦。")]  # Si-gaan is here (a made-up name), over 時間 "time", a dictionary word
WRITTEN = [(1100, 2900, "我們要去雲芽村。"), (5100, 6900, "健祥，你等一下。"), (9100, 10900, "寧山是誰？"),
           (40000, 42000, "雲芽村很遠。"), (17100, 18900, "父王去哪裡了？"), (21100, 22900, "時間到了。")]
LISTED_YUE = ["雲牙村", "劍祥", "零山", "鳳凰", "師間"]


class AsTranslatedTest(unittest.TestCase):
    """A transcript's names written as its Chinese translation writes them (vocab.as_translated)."""

    def changes(self, src, tr, names=LISTED_YUE, lang=YUE):
        src = cues(src)
        return [(src[c["line"]].text, c["from"], c["to"], c["as"])
                for c in vocab.as_translated(lang, src, cues(tr), dict.fromkeys(names, ""))]

    def test_a_name_is_written_as_a_line_of_the_translation_near_it_writes_what_sounds_the_same(self):
        self.assertEqual(self.changes(HEARD, WRITTEN), [
            ("我哋要去雲牙村。", "雲牙村", "雲芽村", "我們要去雲芽村。"), ("劍祥，你等陣。", "劍祥", "健祥", "健祥，你等一下。"),
            ("零山係邊個？", "零山", "寧山", "寧山是誰？")])

    def test_nothing_else_is_rewritten(self):
        """Not a name the translation writes far off, one that sounds otherwise, one the translation writes as a
        dictionary word, nor anything that is no name: 你 "you" over 您 "you (polite)"."""
        self.assertEqual(self.changes(HEARD[3:], WRITTEN), [])
        self.assertEqual(self.changes([(1000, 3000, "你去雲牙村？")], [(1000, 3000, "您去雲牙村？")], names=["雲牙村"]), [])

    def test_two_ways_near_it_are_left(self):
        both = [*WRITTEN, (2000, 3000, "雲衙村")]  # another village, wan4 ngaa4 cyun1 too
        self.assertNotIn("雲牙村", [was for _, was, _, _ in self.changes(HEARD, both)])

    def test_a_name_of_another_length_is_never_swapped_in(self):
        self.assertEqual(self.changes([(1000, 3000, "雲牙去咗邊？")], [(1000, 3000, "雲芽村在哪？")], names=["雲牙"]),
                         [("雲牙去咗邊？", "雲牙", "雲芽", "雲芽村在哪？")])  # as many characters as were heard
        self.assertEqual(self.changes([(1000, 3000, "雲牙村呀")], [(1000, 3000, "雲芽呀")], names=["雲牙村"]), [])

    def test_only_a_language_whose_sounds_are_known(self):
        self.assertIsNone(ZH.sounds)
        self.assertEqual(self.changes([(1000, 3000, "去林震家")], [(1000, 3000, "去林真家")], names=["林震"], lang=ZH), [])


# Another made-up Cantonese film, with three terms of Another World's: 鬼之芽 "ghost's sprout" (gwai2 zi1 ngaa4) heard as
# 鬼之牙 "ghost's fang", which nobody listed from the transcript; 人鬼 "human-ghost", which the translation writes in
# corner quotes; and 健次 (Kenji, gin6 ci3) heard as 堅持 "persist" (gin1 ci4), a dictionary word.
GHOST = [(1000, 3000, "鬼之牙已經生咗出嚟。"),  # the ghost's sprout has grown out
         (5000, 7000, "佢係人鬼嚟㗎。"),  # he is a human-ghost
         (9000, 11000, "堅持，你喺邊度？"),  # Kenji, where are you?
         (13000, 15000, "人鬼都會喊。"),  # human-ghosts cry too
         (17000, 19000, "我好肚餓。")]  # I'm very hungry
GHOST_WRITTEN = [(1100, 2900, "鬼之芽已經長出來了。"), (5100, 6900, "他是「人鬼」。"), (9100, 10900, "健次，你在哪裡？"),
                 (13100, 14900, "「人鬼」也會哭。"), (17100, 18900, "我說「好餓」。")]  # I said "so hungry": quoted once
GHOST_LISTED = ["鬼之芽", "健次", "人鬼"]  # what the model lists from the translation's lines
GHOST_VERDICTS = {"鬼之牙": True, "人鬼嚟㗎": ["人鬼", "嚟", "㗎"], "人鬼": True}  # on the words PyCantonese guesses


class QuotedTest(unittest.TestCase):
    """The terms a translation into written Chinese marks as the film's own (vocab.quoted)."""

    def test_what_it_quotes_twice_or_more_is_a_term_and_what_it_quotes_once_is_not(self):
        terms, declined = vocab.quoted(cues(GHOST_WRITTEN + [(30000, 31000, "『鬼之芽』出現了"), (32000, 33000, "又是『鬼之芽』")]))
        self.assertEqual(terms, ["人鬼", "鬼之芽"])
        self.assertEqual(declined, [{"name": "好餓", "why": "quoted once"}])

    def test_the_innermost_quotes_of_either_width_and_without_their_punctuation(self):
        """『』 inside 「」, half-width ｢｣, and a term with its punctuation (「人鬼！」 "human-ghost!") are found; an empty
        quote is nothing."""
        lines = [(1000, 2000, "他說「『人鬼』來了」"), (3000, 4000, "｢人鬼！｣"), (5000, 6000, "「」"),
                 (7000, 8000, "｢鬼之芽｣"), (9000, 10000, "「鬼之芽……」")]
        self.assertEqual(vocab.quoted(cues(lines)), (["人鬼", "鬼之芽"], []))

    def test_a_term_is_quoted_in_two_lines(self):
        """Not twice in one: 「人鬼」「人鬼」 is one line's."""
        self.assertEqual(vocab.quoted(cues([(1000, 2000, "「人鬼」「人鬼」")])), ([], [{"name": "人鬼", "why": "quoted once"}]))

    def test_a_quote_left_open_is_none(self):
        self.assertEqual(vocab.quoted(cues([(1000, 2000, "他說「人鬼"), (3000, 4000, "人鬼」也會哭")])), ([], []))


class HeardAsTest(unittest.TestCase):
    """The places a transcript writes what a name of its Chinese translation sounds like (vocab.heard_as)."""

    def changes(self, src, tr, names=("鬼之芽", "健次", "人鬼"), lang=YUE):
        src = cues(src)
        made, declined = vocab.heard_as(lang, src, cues(tr), list(names))
        return ([(src[c["line"]].text, c["from"], c["to"], c["as"]) for c in made],
                [(src[c["line"]].text, c["from"], c["to"], c["why"]) for c in declined])

    def test_a_stretch_that_sounds_like_a_name_near_a_line_that_writes_it_is_written_so(self):
        """Whether or not anyone listed it: nobody listed 鬼之牙 here. 人鬼 is written as the translation writes it."""
        self.assertEqual(self.changes(GHOST, GHOST_WRITTEN)[0],
                         [("鬼之牙已經生咗出嚟。", "鬼之牙", "鬼之芽", "鬼之芽已經長出來了。")])

    def test_a_dictionary_word_stays_and_is_said_to(self):
        self.assertEqual(self.changes(GHOST, GHOST_WRITTEN)[1],
                         [("堅持，你喺邊度？", "堅持", "健次", "a dictionary word")])

    def test_two_ways_near_it_are_left(self):
        """Another stretch near it that could be a name, or the name itself written right beside the one misheard."""
        for other in ("劍次", "健次"):  # gim3 ci3: the coda by manner
            src = [(9000, 11000, "見次，你喺邊度？"), (11000, 12000, f"{other}！")]  # 見次: no dictionary word
            made, declined = self.changes(src, GHOST_WRITTEN)
            self.assertEqual(made, [])
            self.assertIn(("見次，你喺邊度？", "見次", "健次", f"written 2 ways near it: {', '.join(sorted({'見次', other}))}"),
                          declined)

    def test_a_word_the_splitter_knows_or_a_stretch_across_one_stays(self):
        """Cantonese's nameable reads only HKCanCor's words: 零售 "retail" (ling4 sau6) is in the splitter's lexicon all
        the same, and 零收 of 零|收入 "zero | income" would cut the word 收入. 靈守 (a made-up guardian here, ling4
        sau2) sounds like both."""
        tr = [(1100, 2900, "他以前是靈守。"), (5100, 6900, "你現在是靈守。")]
        src = [(1000, 3000, "佢以前做零售㗎。"),  # he used to work in retail
               (5000, 7000, "你而家零收入。")]  # you have zero income now
        self.assertEqual(self.changes(src, tr, names=["靈守"]), ([], [
            ("佢以前做零售㗎。", "零售", "靈守", "a word the splitter knows"),
            ("你而家零收入。", "零收", "靈守", "cuts the word 收入")]))
        # where it is no word, and cuts none, it is written as the translation writes it
        self.assertEqual(self.changes([(1000, 3000, "佢以前係靈手。")], tr[:1], names=["靈守"])[0],
                         [("佢以前係靈手。", "靈手", "靈守", "他以前是靈守。")])

    def test_a_word_the_splitter_knows_still_makes_a_place_ambiguous(self):
        """A word heard where a name sounds the same may be the name itself, so it is a way the name may be written:
        beside 零售 "retail" (heard for 靈守), 零收 of 今個|月零|收 "zero takings this month" is not taken for 靈守."""
        tr = [(1000, 4000, "靈守說他不來，這個月也沒有收入。")]  # the spirit guardian says he isn't coming; no income
        src = [(1000, 2000, "零售話佢唔嚟。"), (2000, 3000, "今個月零收。")]
        made, left = self.changes(src, tr, names=["靈守"])
        self.assertEqual(made, [])
        self.assertEqual(left, [("零售話佢唔嚟。", "零售", "靈守", "a word the splitter knows"),
                                ("今個月零收。", "零收", "靈守", "written 2 ways near it: 零售, 零收")])

    def test_only_near_a_line_that_writes_it(self):
        self.assertEqual(self.changes([(9000, 11000, "鬼之牙已經生咗出嚟。")], GHOST_WRITTEN[:1]), ([], []))

    def test_only_a_language_whose_sounds_are_known(self):
        self.assertEqual(self.changes([(1000, 3000, "鬼之牙")], GHOST_WRITTEN, lang=ZH), ([], []))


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


class AcceptedFromATranslationTest(unittest.TestCase):
    """The names a translation into written Chinese writes (made-up lines with Another World's terms): a name that
    holds another of its list is a name of its own where 2 characters or more remain, a title glued on where 1 does."""

    def test_a_title_of_two_characters_or_more_makes_a_name_of_its_own(self):
        text = "求「人鬼」大神\n人鬼大神\n小鬼大神\n人鬼姐"
        listed = ["人鬼", "人鬼大神", "小鬼大神", "人鬼姐"]
        names, declined = vocab.accepted(ZH, listed, text, {}, titles_only=True)
        self.assertEqual(names, ["人鬼", "人鬼大神", "小鬼大神"])  # "human-ghost", and two gods' titles
        self.assertEqual(declined, [{"name": "人鬼姐", "why": "holds the name 人鬼"}])  # "sister human-ghost"
        # as the film's own names are taken, a name that holds another is never one
        self.assertEqual(vocab.accepted(ZH, listed, text, {})[0], ["人鬼", "小鬼大神"])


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
    answer), `second` those of its second asking where they aren't the same; None for either of the first two: its
    request fails. `written`: the names it lists from the lines of a translation into written Chinese, where they
    aren't `listed` (False: that request fails). `asked`: the requests it was sent."""

    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.d = Path(tmp.name) / "job"
        self.d.mkdir()
        self.listed, self.verdicts, self.second, self.asked, self.unusable = None, None, None, [], 0
        self.written = None
        test = self

        async def post(client, sem, body, what):
            test.asked.append(dict(body))
            prompt = body["messages"][0]["content"]
            if test.unusable:
                test.unusable -= 1
                content = "Sorry, what?"
            elif '{"names"' in prompt:
                chinese = test.written is not None and "lines of a Chinese film" in prompt
                listed = test.written if chinese else test.listed
                if listed is None or listed is False:
                    raise RuntimeError("vocab: 503 busy, 5 times")
                content = json.dumps({"names": listed}, ensure_ascii=False)
            else:
                if test.verdicts is None:
                    raise RuntimeError("vocab: 503 busy, 5 times")
                words, verdicts = [], test.verdicts
                if body.get("seed", 0) >= vocab.SECOND and test.second is not None:
                    verdicts = test.second
                for i, word in re.findall(r"^(\d+): (\S+)   in: ", prompt, re.M):
                    verdict = verdicts.get(word)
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
             "by": "frequency", "edge": 261791, "said": [None, None]},
            {"word": "坑爹", "places": 1, "line": "坑爹啊", "t0": 800_000, "t1": 801_000, "parts": ["坑爹"],
             "by": "frequency", "edge": 3182, "said": [None, None]}])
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

    def transcript(self, lines, without=()):
        """transcript.json for a transcript's lines: the transcriber's words, a character each (as it gives Chinese),
        but for the lines in `without`."""
        words = [w for a, b, text in lines if text not in without for w in heard(text, a / 1000, (b - a) / 1000 / len(text))]
        (self.d / "transcript.json").write_text(json.dumps({"model": "m", "words": words, "segments": []},
                                                           ensure_ascii=False), encoding="utf-8")

    def test_a_transcripts_names_are_written_one_way_before_its_words_are_timed(self):
        self.transcript(E02T)
        before = json.loads((self.d / "transcript.json").read_text(encoding="utf-8"))["words"]
        lang = self.film(E02T, E02_EN, transcribed=True)
        lines = [c.text for c in load_cues(self.d / "src.srt", ZH.clean)]
        self.assertEqual([now for (_, _, was), now in zip(E02T, lines) if was != now],
                         ["林真，",  # Lin Zhen. (was 林震)
                          "林真在汤面里加的应该是香花草粉。",  # Miss Lin Zhen must've used the powder ... (was 林珍)
                          "嘿，这张不就是林真的手机屏保吗？",  # It's the wallpaper from Lin Zhen's phone! (was 林臻)
                          "林真，可真有你的。",  # You're a genius, Lin Zhen! (was 林震)
                          "在我们香庄，长辈们就爱拿香花草磨成的粉撒在饭菜里。"])  # Back in Xiang Zhuang, ... (was 乡庄)
        # letter for letter in the transcriber's words, each at the time it had
        after = json.loads((self.d / "transcript.json").read_text(encoding="utf-8"))["words"]
        self.assertEqual([(w["start"], w["end"]) for w in after], [(w["start"], w["end"]) for w in before])
        self.assertEqual("".join(w["word"] for w in after), "".join(c for line in lines for c in line if c.isalnum()))
        record = self.record()
        self.assertEqual(record["respelt"][0], {"line": 5, "t0": 712760, "t1": 713040, "text": "林震，", "now": "林真，",
                                                "names": [["林震", "林真"]]})
        self.assertEqual((len(record["respelt"]), record["left"]), (5, []))
        self.assertEqual([n["kind"] for n in self.notes], ["vocab.offset", "vocab.names", "vocab.respelt", "vocab.words"])
        self.assertEqual(self.notes[2]["lines"], record["respelt"])
        self.assertIn("9 names the translation spells, written one way in 5 lines, 0 more", self.printed.getvalue())
        self.assertEqual(load_cues(self.d / "kept" / "src.before-names.srt", ZH.clean)[5].text, "林震，")
        # the words are then timed from the rewritten transcript, none left untimed
        with contextlib.redirect_stdout(io.StringIO()):
            source_timing.asr_section(self.d, lang)
        aligned = json.loads((self.d / "src_aligned.json").read_text(encoding="utf-8"))
        self.assertEqual(aligned["timing"]["untimed_words"], 0)
        self.assertEqual([(w["surface"], w["start"]) for w in aligned["cues"][5]["words"]], [("林真，", 712.76)])

    def test_the_model_reads_the_lines_as_they_are_rewritten(self):
        self.transcript(E02T)
        self.listed, self.verdicts = [], {}
        self.film(E02T, E02_EN, transcribed=True)
        self.assertIn("\n林真，可真有你的。\n", self.prompts()[0])
        self.assertNotIn("林震", self.prompts()[0])

    def test_supplied_subtitles_are_never_rewritten(self):
        self.film(E02T, E02_EN)
        self.assertEqual([c.text for c in load_cues(self.d / "src.srt", ZH.clean)], [text for _, _, text in E02T])
        self.assertEqual((self.record()["respelt"], [n["kind"] for n in self.notes]),
                         ([], ["vocab.offset", "vocab.names", "vocab.words"]))

    def test_a_line_the_transcribers_words_dont_write_is_left_as_it_is(self):
        self.transcript(E02T, without=("林震，",))
        self.film(E02T, E02_EN, transcribed=True)
        lines = [c.text for c in load_cues(self.d / "src.srt", ZH.clean)]
        self.assertEqual((lines[5], lines[13]), ("林震，", "林真，可真有你的。"))
        record = self.record()
        self.assertEqual(len(record["respelt"]), 4)
        self.assertEqual(record["left"], [{"line": 5, "t0": 712760, "t1": 713040, "text": "林震，", "now": "林真，",
                                           "names": [["林震", "林真"]],
                                           "why": "the transcriber's words don't write the line once"}])

    def test_a_cantonese_transcripts_names_are_written_as_its_chinese_translation_writes_them(self):
        self.transcript(HEARD)
        before = json.loads((self.d / "transcript.json").read_text(encoding="utf-8"))["words"]
        self.listed, self.verdicts = LISTED_YUE, {}
        lang = self.film(HEARD, WRITTEN, lang=YUE, transcribed=True, tr_language="zh")
        lines = [c.text for c in load_cues(self.d / "src.srt", YUE.clean)]
        self.assertEqual(lines, ["我哋要去雲芽村。", "健祥，你等陣。", "寧山係邊個？", *[text for _, _, text in HEARD[3:]]])
        # letter for letter in the transcriber's words, each at the time it had
        after = json.loads((self.d / "transcript.json").read_text(encoding="utf-8"))["words"]
        self.assertEqual([(w["start"], w["end"]) for w in after], [(w["start"], w["end"]) for w in before])
        self.assertEqual("".join(w["word"] for w in after), "".join(c for line in lines for c in line if c.isalnum()))
        record = self.record()
        self.assertEqual(record["respelt"][0], {"line": 0, "t0": 1000, "t1": 3000, "text": "我哋要去雲牙村。",
                                                "now": "我哋要去雲芽村。", "names": [["雲牙村", "雲芽村"]],
                                                "by": "translation", "as": ["我們要去雲芽村。"]})
        self.assertEqual((len(record["respelt"]), record["left"]), (3, []))
        self.assertEqual({n["name"]: n.get("written") for n in record["names"]},
                         {"雲牙村": "雲芽村", "劍祥": "健祥", "零山": "寧山", "鳳凰": None, "師間": None})
        self.assertEqual(self.notes[[n["kind"] for n in self.notes].index("vocab.respelt")]["lines"], record["respelt"])
        self.assertIn("written as the translation writes them in 3 lines", self.printed.getvalue())
        # each is a name as it is now written, and the one still heard otherwise too
        self.assertEqual(cut(lang.tokenize, "我哋要去雲芽村。"), "我哋|要|去|雲芽村。")
        self.assertEqual(cut(lang.tokenize, "雲牙村好遠㗎。"), "雲牙村|好|遠|㗎。")
        self.assertEqual(cut(lang.tokenize, "健祥，你等陣。"), "健祥，|你|等陣。")
        # the model was asked about the lines as they were heard: its answers are the same whatever the translation
        self.assertIn("\n我哋要去雲牙村。\n", self.prompts()[0])

    def test_a_cantonese_transcript_follows_no_other_translation(self):
        """Not one in another language, nor one in simplified characters (a line made up for the test makes the
        file's script plain: 们 这 说 话 ... are written only so)."""
        simplified = [(a, b, han.to_hans(t)) for a, b, t in WRITTEN] + [(50_000, 52_000, "们这样说话会让别人觉得难过，还请帮忙关门开灯买书卖车")]
        self.assertEqual(han.script_of([t for _, _, t in simplified], "Hant"), "Hans")
        for tr, kwargs in ((WRITTEN, {"tr_language": "en"}), (simplified, {"tr_language": "zh"})):
            self.transcript(HEARD)
            self.listed, self.verdicts = LISTED_YUE, {}
            self.film(HEARD, tr, lang=YUE, transcribed=True, **kwargs)
            self.assertEqual([c.text for c in load_cues(self.d / "src.srt", YUE.clean)], [t for _, _, t in HEARD])
            self.assertEqual(self.record()["respelt"], [])

    def test_an_english_translation_labelled_chinese_is_not_followed(self):
        """A film's English subtitles labelled zh: their lines are mostly Latin letters, so no Chinese translation's
        names are asked about and nothing is rewritten."""
        english = [(1100, 2900, "We have to go to Wan-nga village."), (5100, 6900, "Kin-cheung, wait a moment."),
                   (9100, 10900, "Who is Ning-saan?"), (17100, 18900, "Where did Father go?"),
                   (21100, 22900, "Time's up.")]
        self.transcript(HEARD)
        self.listed, self.verdicts = LISTED_YUE, {}
        self.film(HEARD, english, lang=YUE, transcribed=True, tr_language="zh")
        self.assertEqual([c.text for c in load_cues(self.d / "src.srt", YUE.clean)], [t for _, _, t in HEARD])
        self.assertEqual(self.record()["respelt"], [])
        self.assertFalse([p for p in self.prompts() if "Wan-nga village" in p])

    def test_supplied_cantonese_subtitles_are_never_written_as_the_translation_writes_them(self):
        self.listed, self.verdicts = LISTED_YUE, {}
        self.film(HEARD, WRITTEN, lang=YUE, tr_language="zh")
        self.assertEqual([c.text for c in load_cues(self.d / "src.srt", YUE.clean)], [t for _, _, t in HEARD])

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
        self.assertEqual(record["words"][0]["said"], ["one", "one"])  # asked twice
        self.assertIn("4 names the translation spells, 1 more the model lists; 6 words guessed, 4 split; $0.00060",
                      self.printed.getvalue())
        self.assertEqual(self.spent, [0.0002, 0.0002, 0.0002])

    def test_what_the_model_is_asked(self):
        self.listed, self.verdicts = LISTED, VERDICTS
        self.film(E01 + GUESSED, E01_EN)
        names, words, again = self.prompts()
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
        self.assertEqual([(b["model"], b["max_tokens"], b["temperature"], b.get("seed")) for b in self.asked],
                         [(vocab.MODEL, 3000, 0, None), (vocab.MODEL, 8000, 0, None), (vocab.MODEL, 8000, 0, 10)])
        self.assertEqual(words, again)  # the same question, asked twice: its answers differ

    def test_mandarin_s_prompts_are_unchanged(self):
        """Mandarin's guesses are asked about as before, so that the answers kept still answer."""
        self.listed, self.verdicts = LISTED, VERDICTS
        self.film(E01 + GUESSED, E01_EN)
        # The SHA-256 of each request's body, as _ask keys the cache: printed by this test's requests before the
        # neighbours were added (base 48509b48), and pasted here
        self.assertEqual([hashlib.sha256(json.dumps(b, sort_keys=True).encode()).hexdigest() for b in self.asked], [
            "0336bd58cf472ff0f7c9aed8ca371356e74249c7512ebd8ae1af3821c09c1a7c",
            "0b671bb35fd95ffbdc75ebae3f7fa15ea8e5a7d769e4e1d1072f5f36926b24f2",
            "b0fc8287dd27c138716741df3581f89af8dc212361d84e62be913e1498344d6c"])

    def test_a_cantonese_film_takes_the_names_and_terms_its_chinese_translation_writes(self):
        """The names the model lists from the translation's lines and the terms it quotes twice or more, each a word
        where the lines write it, here in supplied subtitles, which are never rewritten."""
        self.listed, self.verdicts, self.written = [], GHOST_VERDICTS, GHOST_LISTED
        lang = self.film(GHOST, GHOST_WRITTEN, lang=YUE, tr_language="zh")
        self.assertEqual([c.text for c in load_cues(self.d / "src.srt", YUE.clean)], [t for _, _, t in GHOST])
        record = self.record()
        self.assertEqual(record["names"],
                         [{"name": "人鬼", "by": "translation", "how": ["model", "quotes"], "places": 2}])
        self.assertEqual(record["declined"], [
            {"name": "好餓", "by": "translation", "how": ["quotes"], "why": "quoted once"},
            {"name": "健次", "by": "translation", "how": ["model"], "why": "not in the film's lines"},
            {"name": "鬼之芽", "by": "translation", "how": ["model"], "why": "not in the film's lines"}])
        self.assertEqual(cut(YUE.tokenize, "佢係人鬼嚟㗎。"), "佢|係|人鬼嚟㗎。")  # a guess, glued to 嚟㗎
        self.assertEqual(cut(lang.tokenize, "佢係人鬼嚟㗎。"), "佢|係|人鬼|嚟㗎。")
        self.assertEqual(self.notes[[n["kind"] for n in self.notes].index("vocab.names")]["names"], record["names"])
        self.assertIn("0 more the model lists, 1 more its Chinese translation writes;", self.printed.getvalue())

    def test_a_title_the_translation_writes_with_a_term_of_its_own_is_a_name_too(self):
        """人鬼大神 "Human-Ghost Great God" holds the term 人鬼, and is a name of its own all the same."""
        self.listed, self.verdicts, self.written = [], GHOST_VERDICTS, [*GHOST_LISTED, "人鬼大神"]
        lines = [*GHOST, (21000, 23000, "求人鬼大神幫我。")]  # beg the Human-Ghost Great God to help me
        lang = self.film(lines, [*GHOST_WRITTEN, (21100, 22900, "求人鬼大神幫我。")], lang=YUE, tr_language="zh")
        self.assertEqual([n["name"] for n in self.record()["names"]], ["人鬼", "人鬼大神"])
        self.assertEqual(cut(lang.tokenize, "求人鬼大神幫我。")[:7], "求|人鬼大神|")

    def test_a_term_quoted_once_that_the_model_lists_is_declined_only_as_the_list_has_it(self):
        self.listed, self.verdicts, self.written = [], GHOST_VERDICTS, GHOST_LISTED
        self.film(GHOST, [*GHOST_WRITTEN, (30000, 31000, "「健次」來了。")], lang=YUE, tr_language="zh")  # Kenji's here
        self.assertEqual([d for d in self.record()["declined"] if d["name"] == "健次"],
                         [{"name": "健次", "by": "translation", "how": ["model", "quotes"], "why": "not in the film's lines"}])

    def test_a_term_quoted_twice_must_still_be_able_to_be_a_name(self):
        """As Chinese reads a name (accepted): 肚子餓 "hungry" is a dictionary word; 累 "tired" is 1 character, and a
        line of a made-up song 5."""
        self.listed, self.verdicts, self.written = [], GHOST_VERDICTS, []
        quotes = [(30000 + k * 2000, 31000 + k * 2000, f"他說「{term}」。") for term in ("肚子餓", "累", "織布又織布")
                  for k in (0, 1)]
        self.film(GHOST, [*GHOST_WRITTEN, *quotes], lang=YUE, tr_language="zh")
        self.assertEqual({d["name"]: d["why"] for d in self.record()["declined"]}, {
            "好餓": "quoted once", "累": "a dictionary word, or not 2 to 4 characters",
            "肚子餓": "a dictionary word, or not 2 to 4 characters",
            "織布又織布": "a dictionary word, or not 2 to 4 characters"})
        self.assertEqual([n["name"] for n in self.record()["names"]], ["人鬼"])

    def test_what_the_model_is_asked_of_a_chinese_translation(self):
        """The names in its lines, as the film's lines are asked about, with Chinese's name; and the words still
        guessed once its names are words."""
        self.listed, self.verdicts, self.written = [], GHOST_VERDICTS, GHOST_LISTED
        self.film(GHOST, GHOST_WRITTEN, lang=YUE, tr_language="zh")
        prompts = self.prompts()
        self.assertEqual(len(prompts), 4)  # the film's names, the translation's, and the words asked twice
        self.assertIn("\nLines:\n鬼之牙已經生咗出嚟。\n", prompts[0])
        self.assertTrue(prompts[1].startswith("These are lines of a Chinese film, in order."))
        self.assertIn("\nLines:\n鬼之芽已經長出來了。\n他是「人鬼」。\n", prompts[1])
        self.assertNotIn("translation writes these names", prompts[1])
        self.assertIn("The program already knows these names of the film: 人鬼.\n", prompts[2])
        self.assertEqual([b["max_tokens"] for b in self.asked], [3000, 3000, 8000, 8000])

    def test_a_cantonese_transcript_is_written_as_its_chinese_translation_writes_what_sounds_the_same(self):
        """Where a line of the translation near it writes a name, the one stretch of the transcript that sounds the
        same and could be a name is written so, though nobody listed it; a dictionary word stays as heard."""
        self.transcript(GHOST)
        self.listed, self.verdicts, self.written = [], GHOST_VERDICTS, GHOST_LISTED
        lang = self.film(GHOST, GHOST_WRITTEN, lang=YUE, transcribed=True, tr_language="zh")
        lines = [c.text for c in load_cues(self.d / "src.srt", YUE.clean)]
        self.assertEqual(lines, ["鬼之芽已經生咗出嚟。", *[t for _, _, t in GHOST[1:]]])
        record = self.record()
        self.assertEqual(record["respelt"], [{"line": 0, "t0": 1000, "t1": 3000, "text": "鬼之牙已經生咗出嚟。",
                                              "now": "鬼之芽已經生咗出嚟。", "names": [["鬼之牙", "鬼之芽"]],
                                              "by": "translation", "as": ["鬼之芽已經長出來了。"]}])
        self.assertEqual(record["left"], [{"line": 2, "t0": 9000, "t1": 11000, "text": "堅持，你喺邊度？",
                                           "now": "健次，你喺邊度？", "names": [["堅持", "健次"]], "by": "translation",
                                           "as": ["健次，你在哪裡？"], "why": "a dictionary word"}])
        # a name or term is a word where the lines write it once they are rewritten
        self.assertEqual(record["names"], [{"name": "人鬼", "by": "translation", "how": ["model", "quotes"], "places": 2},
                                           {"name": "鬼之芽", "by": "translation", "how": ["model"], "places": 1}])
        self.assertEqual([d["name"] for d in record["declined"]], ["好餓", "健次"])
        self.assertEqual(cut(lang.tokenize, "人鬼都會喊。"), "人鬼|都|會|喊。")
        self.assertIn("0 more the model lists, 2 more its Chinese translation writes; written as the translation "
                      "writes them in 1 line", self.printed.getvalue())

    def test_both_ways_of_following_the_translation_in_one_transcript(self):
        """The translation's names lead (鬼之牙 to 鬼之芽, listed by no one), and the film's names lead too, where the
        translation's leave a place: 零山 (listed from the transcript) to the 寧山 of the line near it, in the same
        line; and 雲牙村, which the translation's 雲芽村 finds written two ways near it (雲衙村 too, a line later), to
        雲芽村, since the line near it writes only that for the name listed. 雲衙村 stays. A place both lead to is
        written once (鬼之牙, listed from the transcript too)."""
        heard = [(1000, 3000, "零山同鬼之牙。"),  # Ning-saan and the ghost's sprout
                 (5000, 7000, "雲牙村好遠㗎。"), (7000, 8000, "雲衙村呢？")]  # Wan-nga village is far; and Wan-nga?
        self.transcript(heard)
        self.listed, self.verdicts, self.written = ["零山", "雲牙村", "鬼之牙"], {}, ["鬼之芽", "雲芽村"]
        self.film(heard, [(1100, 2900, "寧山和鬼之芽。"), (5100, 6900, "雲芽村很遠。")], lang=YUE, transcribed=True,
                  tr_language="zh")
        self.assertEqual([c.text for c in load_cues(self.d / "src.srt", YUE.clean)],
                         ["寧山同鬼之芽。", "雲芽村好遠㗎。", "雲衙村呢？"])
        record = self.record()
        self.assertEqual([line["names"] for line in record["respelt"]], [[["鬼之牙", "鬼之芽"], ["零山", "寧山"]],
                                                                         [["雲牙村", "雲芽村"]]])
        self.assertEqual([(line["text"], line["why"]) for line in record["left"]],
                         [("雲衙村呢？", "written 2 ways near it: 雲牙村, 雲衙村")])

    def test_a_chinese_translation_the_model_cant_be_asked_about_still_gives_its_quoted_terms(self):
        heard = [*GHOST, (21000, 23000, "人貴都會喊。")]  # 人貴 "people dear" (jan4 gwai3): made up as heard for 人鬼
        self.transcript(heard)
        self.listed, self.verdicts, self.written = [], GHOST_VERDICTS, False
        lang = self.film(heard, [*GHOST_WRITTEN, (21100, 22900, "「人鬼」也會哭。")], lang=YUE, transcribed=True,
                         tr_language="zh")
        self.assertEqual(load_cues(self.d / "src.srt", YUE.clean)[-1].text, "人鬼都會喊。")
        self.assertEqual(self.record()["names"], [{"name": "人鬼", "by": "translation", "how": ["quotes"], "places": 3}])
        self.assertEqual(cut(lang.tokenize, "人鬼都會喊。"), "人鬼|都|會|喊。")
        self.assertIn("the model wasn't asked about the names in its translation (RuntimeError: vocab: 503 busy, "
                      "5 times)", self.printed.getvalue())

    def test_a_cantonese_film_with_an_english_translation_is_asked_and_split_as_before(self):
        """Only a translation into written Chinese gives a Cantonese film names and terms of its own: with an English
        one, the requests are the same, and so is all that is made of the answers."""
        heard = [*HEARD, (25000, 27000, "佢係咪的士司機嚟㗎")]  # is he a taxi driver? (機嚟 a guess)
        self.transcript(heard)
        self.listed, self.verdicts = LISTED_YUE, {"機嚟": ["機", "嚟"]}
        english = [(a, b, f"line {k}") for k, (a, b, _) in enumerate(WRITTEN)]
        lang = self.film(heard, english, lang=YUE, transcribed=True, tr_language="en")
        # The SHA-256 of each request's body, as _ask keys the cache: printed by this test's requests before names
        # and terms were taken from a translation into written Chinese (base 7307ea08), and pasted here
        self.assertEqual([hashlib.sha256(json.dumps(b, sort_keys=True).encode()).hexdigest() for b in self.asked], [
            "52b0cf38af78f7be3a8a7e5481a6186fd3821d9be2d191cef56cd03a432000c0",
            "4407b780fa87d5d3bb83f0d949460091e83882d87563dfc6736e22972b7b0e8f",
            "b0b8a916c8a940f08aab679ea5160c61263f9d930324155f33a903652bac5c0c"])
        record = self.record()
        self.assertEqual([(n["name"], n["by"]) for n in record["names"]],
                         [(n, "model") for n in sorted(LISTED_YUE, key=len)])
        self.assertEqual((record["declined"], record["respelt"], record["left"]), ([], [], []))
        self.assertEqual([cut(lang.tokenize, text) for _, _, text in heard], [
            "我哋|要|去|雲牙村。", "劍祥，|你|等陣。", "零山|係|邊個？", "雲牙村|好|遠|㗎。", "鳳凰|去|咗|邊？", "師間|到|啦。",
            "佢|係|咪|的士|司|機|嚟|㗎"])

    def test_a_cantonese_film_s_words(self):
        """Cantonese's own rules (learnsubs/langs/yue.py): PyCantonese cuts 李嘉誠同梁振英都係香港人 "Li Ka-shing and Leung
        Chun-ying are both Hong Kongers" as 李|嘉誠|同梁振英都|係|香港人, and 佢係咪的士司機嚟㗎 "is he a taxi driver?"
        as 佢|係|咪|的士|司|機嚟|㗎. The model lists the two names, and cuts the guess 機嚟 in both askings, which see it
        alone, as Mandarin's guesses are seen."""
        yue = langs.get("yue")
        self.listed, self.verdicts = ["李嘉誠", "梁振英"], {"機嚟": ["機", "嚟"]}
        lang = self.film([(1000, 3000, "佢係咪的士司機嚟㗎"), (5000, 7000, "李嘉誠同梁振英都係香港人")], lang=yue)
        record = self.record()
        self.assertEqual([(n["name"], n["by"]) for n in record["names"]], [("李嘉誠", "model"), ("梁振英", "model")])
        self.assertEqual(record["words"], [{"word": "機嚟", "places": 1, "line": "佢係咪的士司機嚟㗎", "t0": 1000, "t1": 3000,
                                            "parts": ["機", "嚟"], "by": "model", "said": ["split", "split"]}])
        self.assertIn("\n0: 機嚟   in: 佢係咪的士司機嚟㗎\n", self.prompts()[1])
        self.assertTrue(self.prompts()[1].startswith(vocab.WORDS.split("\n")[0].format(L="Cantonese") + "\n"))
        # 司機 "driver" stays broken as PyCantonese broke it: the known loss of asking about each guess alone (a verdict
        # on 機嚟 says nothing of 司 beside it)
        self.assertEqual(cut(lang.tokenize, "佢係咪的士司機嚟㗎"), "佢|係|咪|的士|司|機|嚟|㗎")
        self.assertEqual(cut(lang.tokenize, "李嘉誠同梁振英都係香港人"), "李嘉誠|同|梁振英|都|係|香港人")
        self.assertEqual(cut(yue.tokenize, "李嘉誠同梁振英都係香港人"), "李|嘉誠|同梁振英都|係|香港人")
        self.assertEqual((lang.code, lang.clean), (yue.code, yue.clean))
        self.assertEqual(len(self.spent), 3)  # the names, and the words asked twice
        self.assertIn("2 more the model lists; 1 word guessed, 1 split; $0.00060", self.printed.getvalue())

    def test_a_cantonese_guess_written_twice_is_asked_about_once(self):
        """嚟拍檔 "come + partner", which PyCantonese guesses in The Last Dance's 千祈唔好嚟拍檔呢個字啊 "whatever you do,
        don't come out with the word 'partner'" (its cut: 千祈|唔好|嚟拍檔|呢|個|字|啊), and in 唔好嚟拍檔 (made up from
        it): one item, its places counted, and its verdict cuts it wherever it stands."""
        self.listed, self.verdicts = [], {"嚟拍檔": ["嚟", "拍檔"]}
        lines = [(1000, 3000, "千祈唔好嚟拍檔呢個字啊"), (5000, 7000, "唔好嚟拍檔")]
        lang = self.film(lines, lang=langs.get("yue"))
        self.assertEqual([(w["word"], w["places"], w["parts"]) for w in self.record()["words"]],
                         [("嚟拍檔", 2, ["嚟", "拍檔"])])
        self.assertEqual(re.findall(r"^\d+: .*$", self.prompts()[1], re.M), ["0: 嚟拍檔   in: 千祈唔好嚟拍檔呢個字啊"])
        self.assertEqual([cut(lang.tokenize, text) for _, _, text in lines], ["千祈|唔好|嚟|拍檔|呢|個|字|啊", "唔好|嚟|拍檔"])

    def test_without_a_translation_the_model_is_asked_without_a_hint(self):
        self.listed, self.verdicts = ["乔苓", "朱总"], {}
        lang = self.film(GUESSED)
        self.assertNotIn("translation", self.prompts()[0])
        self.assertEqual(cut(lang.tokenize, "一定得问乔苓要加班费"), "一定|得|问|乔苓|要|加班费")

    def test_an_answer_is_kept_and_not_paid_for_twice(self):
        self.listed, self.verdicts = LISTED, VERDICTS
        self.film(E01 + GUESSED, E01_EN)
        first = self.record()
        self.assertEqual(len(self.asked), 3)
        self.film(E01 + GUESSED, E01_EN)
        self.assertEqual((len(self.asked), self.spent, self.record()), (3, [], first))
        self.assertEqual(len(list(vocab.CACHE.glob("*.json"))), 3)

    def test_many_guessed_words_are_asked_about_in_batches(self):
        self.listed, self.verdicts = LISTED, VERDICTS
        with patch.object(vocab, "BATCH", 4):
            self.film(E01 + GUESSED, E01_EN)
        self.assertEqual(len(self.asked), 5)  # its names, and two batches twice
        self.assertIn("\n0: 想傍个   in: 想傍个男人坐享其成\n1: 奶狗   in: 奶狗不都叫汪汪么\n", self.prompts()[3])
        self.assertEqual({w["word"]: w["parts"] for w in self.record()["words"]}["奶狗"], ["奶", "狗"])

    def test_an_answer_that_cant_be_used_is_asked_for_again_with_a_seed(self):
        self.listed, self.verdicts, self.unusable = LISTED, VERDICTS, 1
        self.film(E01 + GUESSED, E01_EN)
        self.assertEqual([b.get("seed") for b in self.asked], [None, 1, None, 10])
        self.assertEqual(len(list(vocab.CACHE.glob("*.json"))), 3)  # the unusable one isn't kept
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
        self.assertEqual((unsent, len(self.asked)), ({}, 3))
        self.assertEqual(cut(lang.tokenize, "不不不不用了朱总"), "不|不|不|不用|了|朱总")

    def test_where_the_two_askings_differ_the_free_rule_decides(self):
        self.listed, self.verdicts = [], VERDICTS
        self.second = {**VERDICTS, "财报": ["财", "报"], "这张": True, "床戏": ["床", "戏"]}
        lang = self.film(E01 + GUESSED, E01_EN)
        words = {w["word"]: w for w in self.record()["words"]}
        self.assertEqual((words["财报"]["parts"], words["财报"]["by"], words["财报"]["said"]), (["财报"], "frequency", ["one", "split"]))
        self.assertEqual((words["这张"]["parts"], words["这张"]["by"]), (["这", "张"], "frequency"))
        self.assertEqual((words["床戏"]["parts"], words["床戏"]["by"]), (["床戏"], "frequency"))
        self.assertEqual((words["奶狗"]["parts"], words["奶狗"]["by"]), (["奶", "狗"], "model"))  # both split it
        self.assertEqual(cut(lang.tokenize, "希望我们能在雀德游戏后天公布第三季度财报之前"),
                         "希望|我们|能|在|雀德|游戏|后天|公布|第三季度|财报|之前")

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

    def test_parts_of_something_else_than_the_word_are_no_verdict_on_it(self):
        self.listed, self.verdicts = [], {**VERDICTS, "财报": ["财报", "数据"], "想傍个": ["想", "傍", "个", "男人"]}
        lang = self.film(E01 + GUESSED, E01_EN)
        words = {w["word"]: w for w in self.record()["words"]}
        self.assertEqual((words["财报"]["parts"], words["财报"]["by"], words["财报"]["edge"]), (["财报"], "frequency", 14647))
        self.assertEqual((words["想傍个"]["parts"], words["想傍个"]["by"]), (["想", "傍", "个"], "frequency"))
        self.assertEqual(cut(lang.tokenize, "希望我们能在雀德游戏后天公布第三季度财报之前"),
                         "希望|我们|能|在|雀德|游戏|后天|公布|第三季度|财报|之前")


class JudgedTest(unittest.TestCase):
    """What becomes of a guessed word by the model's verdicts on it, one from each of its two askings, and the free
    rule: split when two of the three say so. With verdicts it gave for S01E01's and S01E02's lines."""

    def judged(self, word, *verdicts):
        return vocab.judged(ZH, word, list(verdicts), {})

    def test_where_both_askings_agree_that_is_the_verdict(self):
        one, split = (True, None), (False, ["这", "张"])
        self.assertEqual(self.judged("床戏", one, one), {"parts": ["床戏"], "by": "model", "said": ["one", "one"]})  # bed scene
        self.assertEqual(self.judged("这张", split, split), {"parts": ["这", "张"], "by": "model", "said": ["split", "split"]})
        self.assertEqual(self.judged("这新", one, one)["parts"], ["这新"])  # whatever the free rule would say
        self.assertEqual(self.judged("粉洒", (False, ["粉", "洒"]), (False, ["粉", "洒"]))["parts"], ["粉", "洒"])
        # a part that is no dictionary word is kept as given: 傍个 "latch onto a"; the first asking's parts
        self.assertEqual(self.judged("想傍个", (False, ["想", "傍个"]), (False, ["想", "傍", "个"]))["parts"], ["想", "傍个"])

    def test_where_they_differ_the_free_rule_decides(self):
        """财报 "financial report" was one word in one answer and 财|报 in the next, to the same request; so were
        割袍 "cut the robe" (of 割袍断义, to break off a friendship) and the glue 这新 "this, new"."""
        one = (True, None)
        self.assertEqual(self.judged("财报", one, (False, ["财", "报"])),
                         {"parts": ["财报"], "by": "frequency", "said": ["one", "split"], "edge": 14647})
        self.assertEqual(self.judged("割袍", (False, ["割", "袍"]), one)["parts"], ["割袍"])
        self.assertEqual(self.judged("这新", (False, ["这", "新"]), one),
                         {"parts": ["这", "新"], "by": "frequency", "said": ["split", "one"], "edge": 261791})
        # split as the asking that split it did: 有|娘生, where the dictionary alone gives 有|娘|生
        self.assertEqual(ZH.unglued("有娘生")[0], ["有", "娘", "生"])
        self.assertEqual(self.judged("有娘生", one, (False, ["有", "娘生"]))["parts"], ["有", "娘生"])

    def test_a_word_only_one_asking_judged_is_split_when_the_free_rule_says_so_too(self):
        """Of 财报 in the transcript one answer was 财|报 and the other of something else (财报|数据)."""
        self.assertEqual(self.judged("财报", (False, ["财", "报"]), (False, ["财报", "数据"])),
                         {"parts": ["财报"], "by": "frequency", "said": ["split", None], "edge": 14647})
        self.assertEqual(self.judged("这新", None, (False, ["这", "新"]))["parts"], ["这", "新"])
        self.assertEqual(self.judged("这新", (True, None), None),
                         {"parts": ["这新"], "by": "frequency", "said": ["one", None], "edge": 261791})

    def test_a_word_neither_judged_goes_by_the_free_rule_alone(self):
        self.assertEqual(self.judged("财报", None, None),
                         {"parts": ["财报"], "by": "frequency", "said": [None, None], "edge": 14647})
        self.assertEqual(self.judged("这新", None, None)["parts"], ["这", "新"])
        self.assertEqual(vocab.judged(ZH, "这新", [], {})["parts"], ["这", "新"])  # the model wasn't asked

    def test_parts_as_long_as_the_word_cut_it_at_their_lengths(self):
        """后面该千嘛啊 "what do we do next": the file writes 千 "thousand" for 干 "do", and the model mends it."""
        split = (False, ["该", "干嘛"])
        self.assertEqual(self.judged("该千嘛", split, split)["parts"], ["该", "千嘛"])

    def test_parts_of_something_else_are_no_verdict(self):
        """财报, in 第三季度财报之前 "before the third quarter's report": it answered 财报|数据 "report, data"."""
        other = (False, ["财报", "数据"])
        self.assertEqual(self.judged("财报", other, other)["said"], [None, None])
        self.assertEqual(self.judged("财报", (False, ["财报"]), (False, ["财", ""]))["said"], [None, None])

    def test_not_one_word_and_no_parts_at_all_is_cut_by_the_dictionary(self):
        none = (False, None)
        self.assertEqual(self.judged("财报", none, none), {"parts": ["财", "报"], "by": "model", "said": ["split", "split"]})
        self.assertEqual(self.judged("想傍个", none, (False, ["想", "傍个"]))["parts"], ["想", "傍个"])


if __name__ == "__main__":
    unittest.main()
