import json
import re
import unittest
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
        self.assertEqual(spans("3:15見"), [(0, 4, "三點三")])       # "see you at 3:15", in five-minute units
        self.assertEqual(spans("$20"), [(0, 3, "二十蚊")])          # "twenty dollars"
        self.assertEqual(spans("2-3個"), [(0, 3, "兩三")])          # "two or three"
        self.assertEqual(spans("佢哋喺邊度"), [])                   # "where are they": no digits
