"""Chinese's two scripts: the converter between them, OpenCC 1.4.2 (PyPI `OpenCC`, the official package)."""
import json
import unittest
from importlib.metadata import version
from pathlib import Path
from unittest.mock import patch

from opencc import OpenCC

from learnsubs import langs
from learnsubs.langs import han

# Lines of Link Click (episodes 1 to 3) and The Last Dance with their official track in the other script: `to_hant`
# holds lines s2tw writes as the traditional track does (of e4-conversion's q9 items, where s2tw's pick at a
# one-to-many position was the track's), `to_hans` lines to_hans writes as the simplified track does, nine of them
# with 著 as the particle. Neither film's tracks have 著名 or 顯著: Converting.test_to_hans holds those.
# `to_hant_wrong` holds where s2tw's pick is not the track's (KnownLimits).
FIXTURE = json.loads((Path(__file__).parent / "fixtures" / "han.json").read_text())


class Package(unittest.TestCase):
    def test_the_converter_is_opencc_1_4_2(self):
        self.assertEqual(version("OpenCC"), "1.4.2")

    def test_t2s_and_s2tw_keep_length(self):
        for config, text in (("t2s", "這個世界最令人難受的是「窮」"), ("s2tw", "这个世界最令人难受的是“穷”"),
                             ("t2s", "嗰個人喺邊度"), ("s2tw", "头发 发现 面条 里面")):
            self.assertEqual(len(OpenCC(config).convert(text)), len(text), (config, text))

    def test_mandarin_t2s_is_what_the_old_package_gave(self):
        # 3,583 film lines gave identical output under both packages (e4-conversion); these are the pipeline's own cases
        self.assertEqual(OpenCC("t2s").convert("陸光這什麼情況啊"), "陆光这什么情况啊")
        self.assertEqual(OpenCC("t2s").convert("跟著我"), "跟著我")  # t2s leaves 著: han.to_hans handles it


class Tables(unittest.TestCase):
    def test_six_hong_kong_characters_count_for_neither_script(self):
        for c in "晒吓响糍恒咤":
            self.assertNotIn(c, langs.HAN_ONLY["Hans"]); self.assertNotIn(c, langs.HAN_ONLY["Hant"])


class ScriptOf(unittest.TestCase):
    def test_the_majority_decides(self):
        # 22 characters only one script writes in each set (the bar is 20)
        hant = ["這個世界最令人難受的是窮", "我們當喃嘸師傅的說句好聽的就是吃十方飯", "說句難聽的就是發死人財",
                "想要得到別人尊重還是請你們幫個忙"]
        hans = ["这个世界最令人难受的是穷", "我们当喃呒师傅的说句好听的就是吃十方饭", "说句难听的就是发死人财",
                "想要得到别人尊重还是请你们帮个忙"]
        self.assertEqual(han.script_of(hant, "Hans"), "Hant")
        self.assertEqual(han.script_of(hans, "Hant"), "Hans")

    def test_a_film_title_in_the_other_script_does_not(self):
        lines = ["我们昨晚看了樂來越愛你", "这部电影让人难过得说不出话来", "你们觉得这个导演怎么样",
                 "还是那个导演的电影讓人难过", "他们说这样的电视剧没什么意思"]   # 29 simplified-only, 4 traditional-only
        self.assertEqual(han.script_of(lines, "Hant"), "Hans")

    def test_thin_evidence_is_the_default(self):
        self.assertEqual(han.script_of(["你好", "OK", "Hello there"], "Hant"), "Hant")
        self.assertEqual(han.script_of(["你好", "這"], "Hans"), "Hans")
        self.assertEqual(han.script_of([], "Hans"), "Hans")


class Converting(unittest.TestCase):
    def test_the_fixture(self):
        for s, t in FIXTURE["to_hant"]:
            with self.subTest(simplified=s):
                self.assertEqual(han.to_hant(s), t)
        for t, s in FIXTURE["to_hans"]:
            with self.subTest(traditional=t):
                self.assertEqual(han.to_hans(t), s)

    def test_to_hans(self):
        self.assertEqual(han.to_hans("跟著我"), "跟着我")
        self.assertEqual(han.to_hans("他很著名"), "他很著名")
        self.assertEqual(han.to_hans("效果很顯著"), "效果很显著")  # "the effect is marked"
        self.assertEqual(han.to_hans("他說「你好」"), "他说“你好”")
        self.assertEqual(han.to_hans("嗰個人"), "嗰个人")          # t2s alone gives 𠮶 (U+20BB6)
        self.assertEqual(han.to_hans("这个人"), "这个人")
        self.assertEqual(han.to_hans("他說『好』"), "他说‘好’")

    def test_to_hant(self):
        self.assertEqual(han.to_hant("他说“你好”"), "他說「你好」")
        self.assertEqual(han.to_hant("头发"), "頭髮")
        self.assertEqual(han.to_hant("樂來越愛你"), "樂來越愛你")

    def test_to_hant_changes_double_quotation_marks_only_and_only_beside_han_characters(self):
        # ’ is the apostrophe of English words in these subtitles
        self.assertEqual(han.to_hant("don’t stop"), "don’t stop")
        self.assertEqual(han.to_hant("他说“don’t”"), "他說「don’t」")
        self.assertEqual(han.to_hant("“Hello”"), "“Hello”")

    def test_length_is_kept_in_code_points(self):
        for text in ("嗰個𡃁仔", "他說「你好」", "这个世界"):
            self.assertEqual(len(han.to_hans(text)), len(text)); self.assertEqual(len(han.to_hant(text)), len(text))


class CantoneseRulesTest(unittest.TestCase):
    def test_each_rule(self):
        cases = [("我系学生", "我係學生"),      # "I am a student": 系 "to be"
                 ("系统", "系統"), ("体系", "體系"), ("派系", "派系"),  # "system", "system", "faction": 系 kept
                 ("联系", "聯繫"), ("关系", "關係"),  # "contact" keeps 繫; "relation" is 係 already
                 ("系咪", "係咪"),              # "isn't it"
                 ("𠮶个", "嗰個"), ("揾工", "搵工"),  # "that one", "look for work"
                 ("做晒", "做晒"), ("晒太阳", "曬太陽"),  # "all done"; "sunbathe" keeps 曬
                 ("等吓", "等吓"), ("吓一跳", "吓一跳"),  # "wait a bit", "a start"
                 ("郁手", "郁手"), ("忧郁", "憂鬱"),  # "make a move"; "melancholy" keeps 鬱
                 ("哗", "嘩"),                  # "wow"
                 ("噶喇", "㗎喇"), ("你咧？", "你呢？"),  # particles: 噶 to 㗎, 咧 to 呢 ("and you?")
                 ("箇", "個"), ("呢只狗", "呢隻狗"), ("一只狗", "一隻狗"),  # "this dog", "a dog": 隻 the measure word
                 ("只系", "只係")]              # "it's only": 只 "only" kept
        for simplified, traditional in cases:
            with self.subTest(simplified):
                self.assertEqual(han.to_hant(simplified, cantonese=True), traditional)
                self.assertEqual(len(han.to_hant(simplified, cantonese=True)), len(simplified))

    def test_mandarin_is_converted_as_before(self):
        for line in ("我系学生", "你咧？", "一只狗"):
            self.assertEqual(han.to_hant(line), OpenCC("s2tw").convert(line))

    def test_s2tw_s_tie_as_to_be(self):
        # Where s2tw gives 繫 "tie" for 系, rule 2 makes it 係 (25 times in the experiment's transcripts)
        self.assertEqual(han.to_hant("即系好犀利", cantonese=True), "即係好犀利")  # "that is, really amazing"

    def test_every_rule_replaces_one_code_point_by_one(self):
        # Each rule on its own, on traditional text. OpenCC 1.4.2's s2tw already writes 嗰 and 搵, so through to_hant
        # rules 3 and 4 find nothing; here 𠮶 (U+20BB6, outside the Basic Multilingual Plane) is still one code point.
        cases = [("真系", "真係"),      # "really"
                 ("即繫", "即係"),      # "that is"
                 ("𠮶個", "嗰個"),      # "that one"
                 ("揾工", "搵工"),      # "look for work"
                 ("做曬", "做晒"),      # "all done"
                 ("等嚇", "等吓"),      # "wait a bit"
                 ("鬱手", "郁手"),      # "make a move"
                 ("譁", "嘩"),          # "wow"
                 ("噶喇", "㗎喇"),      # a particle
                 ("你咧", "你呢"),      # "and you?"
                 ("箇", "個"),          # the measure word
                 ("嗰只狗", "嗰隻狗")]  # "that dog"
        self.assertEqual(len(han.CANTONESE), len(cases))
        for (pattern, replacement), (before, after) in zip(han.CANTONESE, cases):
            with self.subTest(pattern.pattern):
                self.assertEqual(pattern.sub(replacement, before), after)
                self.assertEqual(len(after), len(before))
        self.assertEqual(len("𠮶"), 1)


class KnownLimits(unittest.TestCase):
    def test_the_sixteen_places_s2tw_picks_the_wrong_form(self):
        # s2tw alone is wrong at 0.88 characters per 1,000 against the official traditional tracks; these are the 16
        # found (e4-conversion). A model's choice among the forms fixed most of them and broke more elsewhere on a
        # whole film (Link Click S01E01: 2 fixed, 7 broken), so the rendering is s2tw's. If OpenCC comes to get one
        # right this fails, and the row can go.
        self.assertEqual(len(FIXTURE["to_hant_wrong"]), 16)
        for line, pos, got, want in FIXTURE["to_hant_wrong"]:
            with self.subTest(line=line):
                self.assertEqual(han.to_hant(line)[pos], got)
                self.assertNotEqual(got, want)


class Rendering(unittest.TestCase):
    def test_each_way(self):
        self.assertEqual(han.rendering(["跟著我", "OK"], "Hant"), ("Hans", ["跟着我", "OK"]))
        self.assertEqual(han.rendering(["头发", "OK"], "Hans"), ("Hant", ["頭髮", "OK"]))

    def test_nothing_changes(self):
        self.assertIsNone(han.rendering(["OK", "你好"], "Hans"))

    def test_a_changed_length_is_no_rendering(self):
        # Neither conversion has changed a line's length on the lines measured, so a converter that does is stood in
        with patch.object(han, "to_hant", lambda line: "麵"):
            self.assertIsNone(han.rendering(["面条"], "Hans"))  # "noodles"


if __name__ == "__main__":
    unittest.main()
