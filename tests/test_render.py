"""render.py: translation lines join and wrap by language, and each side's style has a font for its script."""
import json
import re
import unittest
from pathlib import Path

from learnsubs import render
from learnsubs.width import cols

THEME = json.loads((Path(__file__).parents[1] / "themes" / "default.json").read_text())


def unit(tr_words, src_words=(("Bonjour", 1.0, 1.5),)):
    src = [{"surface": s, "core": s, "start": a, "end": b} for s, a, b in src_words]
    return {"id": 0, "start": 0.5, "end": 3.0, "src_words": src,
            "tr_words": [{"surface": w, "core": w, "br": k == 0} for k, w in enumerate(tr_words)]}


def plain(event: str) -> str:
    return re.sub(r"\{[^}]*\}", "", event.split(",,", 1)[1].split(",,", 1)[1])


class ColsTest(unittest.TestCase):
    def test_wide_characters_take_two_columns_and_marks_none(self):
        self.assertEqual(cols("我a"), 3)
        self.assertEqual(cols("한국"), 4)
        self.assertEqual(cols("ｱ"), 1)  # halfwidth katakana
        self.assertEqual(cols("ＡＢ"), 4)  # fullwidth Latin
        self.assertEqual(cols("é"), 1)
        self.assertEqual(cols("नमस्ते"), 4)


class TranslationLinesTest(unittest.TestCase):
    def test_unspaced_translations_are_drawn_without_spaces(self):
        u = unit(["我", "不知道"])
        b = render.layout([render.plan_unit(u, [[1.0], [1.0]], THEME, "zh")], THEME)[0]
        events = render.block_events(b, THEME, render.Look(THEME), " ")
        self.assertEqual(plain(next(e for e in events if ",TR," in e)), "我不知道")

    def test_thai_keeps_the_space_between_clauses(self):
        b = render.layout([render.plan_unit(unit(["ผม", "ไม่รู้ ", "ไป", "ไหน"]), [[1.0]] * 4, THEME, "th")], THEME)[0]
        events = render.block_events(b, THEME, render.Look(THEME), " ")
        self.assertEqual(plain(next(e for e in events if ",TR," in e)), "ผมไม่รู้ ไปไหน")

    def test_spaced_translations_keep_their_spaces(self):
        b = render.layout([render.plan_unit(unit(["Hello", "there"]), [[1.0], [0.5]], THEME, "en")], THEME)[0]
        events = render.block_events(b, THEME, render.Look(THEME), " ")
        self.assertEqual(plain(next(e for e in events if ",TR," in e)), "Hello there")

    def test_a_long_chinese_line_wraps_by_width(self):
        # 20 two-character words: 80 columns, two lines (counting characters and a space each, 60: one line)
        self.assertEqual(len(render.plan_unit(unit(["我们"] * 17), None, THEME, "zh")["tr_lines"]), 1)
        self.assertEqual(len(render.plan_unit(unit(["我们"] * 20), None, THEME, "zh")["tr_lines"]), 2)

    def test_english_wraps_at_seventy_columns_as_before(self):
        words = ["word"] * 14  # 14 x 5 = 70 columns with the joiner
        self.assertEqual(len(render.plan_unit(unit(words), None, THEME, "en")["tr_lines"]), 1)
        self.assertEqual(len(render.plan_unit(unit(words + ["more"]), None, THEME, "en")["tr_lines"]), 2)


class StylesTest(unittest.TestCase):
    def style(self, header, name):
        return next(l for l in header.split("\n") if l.startswith(f"Style: {name},")).split(",")

    def test_each_side_gets_a_font_for_its_script_and_its_direction(self):
        header = render.ass_header(THEME, "ja", "ar")
        self.assertEqual(self.style(header, "SRC")[1], "Noto Sans CJK JP")
        self.assertEqual(self.style(header, "TR")[1], "Noto Sans Arabic")
        self.assertEqual(self.style(header, "TR")[-1], "-1")
        self.assertEqual(self.style(render.ass_header(THEME, "zh", "en"), "SRC")[1], "Noto Sans CJK SC")
        self.assertEqual(self.style(render.ass_header(THEME, "ur", "th"), "SRC")[1], "Noto Nastaliq Urdu")
        self.assertEqual(self.style(render.ass_header(dict(THEME, font="Arial"), "ja", "ar"), "TR")[1], "Arial")


if __name__ == "__main__":
    unittest.main()
