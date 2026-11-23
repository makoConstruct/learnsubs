import json
import re
import time
import unittest
import unittest.mock
from importlib.metadata import version
from pathlib import Path

from opencc import OpenCC

FIX = Path(__file__).parent / "fixtures" / "yue_numbers"
_t2s = OpenCC("t2s")
norm = lambda s: _t2s.convert(re.sub(r"[^\w]|_", "", s).lower())  # EXP/e10-numbers/scripts/score.py's comparison


class PackagesTest(unittest.TestCase):
    def test_the_cantonese_packages_are_the_ones_measured(self):
        self.assertEqual((version("pycantonese"), version("rustling"), version("ToJyutping")), ("5.0.0", "0.9.0", "3.2.0"))

    def test_they_split_and_read_cantonese(self):
        import pycantonese, ToJyutping
        self.assertEqual(pycantonese.segment("佢哋喺邊度"), ["佢哋", "喺", "邊度"])  # "where are they"
        self.assertEqual(ToJyutping.get_jyutping_list("佢哋"), [("佢", "keoi5"), ("哋", "dei6")])


class NumbersTest(unittest.TestCase):
    def test_the_221_forms_give_their_spoken_form_but_the_six_known(self):
        from learnsubs.langs.yue_numbers import spoken
        missed = {(name, x["id"]) for name in ("testset", "heldout")
                  for x in json.loads((FIX / f"{name}.json").read_text(encoding="utf-8"))
                  if norm(spoken(x["written"])) != norm(x["spoken"])}
        # 97年 (a count or a year), $1,000,000 (with 蚊 "dollars" or without), 1203號房 (room number read as a cardinal),
        # a bare 2 answering "how many?", iPhone 15 (read in English), 25% (廿五 for 二十五)
        self.assertEqual(missed, {("testset", 47), ("testset", 107), ("testset", 122), ("testset", 145),
                                  ("testset", 180), ("heldout", 27)})
        self.assertEqual(sum(len(json.loads((FIX / f"{n}.json").read_text())) for n in ("testset", "heldout")), 221)

    def test_spans_say_where_the_digits_are_and_how_they_are_said(self):
        from learnsubs.langs.yue_numbers import spans
        self.assertEqual(spans("我有2個仔"), [(2, 3, "兩")])        # "I have two sons": 兩 before a measure word
        self.assertEqual(spans("2個"), [(0, 1, "兩")])              # "two (of something)": the 2 alone, not 個
        self.assertEqual(spans("3:15見"), [(0, 4, "三點三")])       # "see you at 3:15", in five-minute units
        self.assertEqual(spans("3:15"), [(0, 4, "三點三")])         # "3:15"
        self.assertEqual(spans("$20"), [(0, 3, "二十蚊")])          # "twenty dollars"
        self.assertEqual(spans("2-3個"), [(0, 3, "兩三")])          # "two or three (of something)"
        self.assertEqual(spans("No.1"), [(0, 4, "number one")])     # "number one": one span, its N kept
        self.assertEqual(spans("2024年3月2日"), [(0, 4, "二零二四"), (5, 6, "三"), (7, 9, "二號")])  # "2 March 2024"
        self.assertEqual(spans("佢哋喺邊度"), [])                   # "where are they": no digits

    def test_spans_give_a_spoken_form_only_to_the_characters_that_say_it(self):
        from learnsubs.langs.yue_numbers import spans, spoken
        # "one, two, three": the range rule reads 1、2 as 一二 ("one or two") and drops its comma; the 3 stays alone
        self.assertEqual(spoken("1、2、3"), "一二、三")
        self.assertEqual(spans("1、2、3"), [(0, 3, "一二"), (4, 5, "三")])
        # each span with the shared 、 it was trimmed of is a piece spoken() reads the same on its own
        self.assertEqual((spoken("1、2、"), spoken("3")), ("一二、", "三"))

    def test_spans_rebuild_the_spoken_form_of_every_one_of_the_221_forms(self):
        from learnsubs.langs.yue_numbers import spans, spoken
        for name in ("testset", "heldout"):
            for x in json.loads((FIX / f"{name}.json").read_text(encoding="utf-8")):
                text, at, said = x["written"], 0, ""
                with self.subTest(name=name, id=x["id"]):
                    for start, end, part in spans(text):
                        self.assertLessEqual(at, start)
                        self.assertLess(start, end)
                        said += text[at:start] + part
                        at = end
                    self.assertEqual(said + text[at:], spoken(text))

    def test_a_line_without_numbers_is_read_once(self):
        from learnsubs.langs import yue_numbers
        with unittest.mock.patch.object(yue_numbers, "spoken", wraps=yue_numbers.spoken) as spoken:
            self.assertEqual(yue_numbers.spans("佢哋喺邊度"), [])   # "where are they"
        self.assertEqual(spoken.call_count, 1)

    def test_a_line_with_three_numbers_is_cut_quickly(self):
        from learnsubs.langs.yue_numbers import spans
        # "Tomorrow at 3:15 we'll wait at exit A of Mong Kok MTR station; bring $200, the ticket is only cheaper when two
        # people buy together; don't be late, they've said so many times"
        line = "我哋聽日3:15喺旺角地鐵站A出口等，記得帶$200，因為入場費要成2個人一齊買先有平啲，唔好遲到呀，佢哋講咗好多次啦嘛"
        self.assertEqual(len(line), 60)
        self.assertEqual(spans(line), [(4, 8, "三點三"), (22, 26, "兩百蚊"), (34, 35, "兩")])
        took = []
        for _ in range(5):
            began = time.perf_counter()
            spans(line)
            took.append(time.perf_counter() - began)
        self.assertLess(min(took), 0.05)  # about 2 ms on the M-series Macs
