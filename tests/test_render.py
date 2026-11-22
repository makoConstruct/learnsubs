"""render.py: translation lines join and wrap by language, each side's style has a font for its script, a section's
export gets the groups of the theme's method and the section's glosses, and its .ass is the same with or without the
groups."""
import json
import re
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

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

    # The same table is in web/src/lib/render/width.spec.ts (ZERO_WIDTH_CASES): keep the two equal.
    ZERO_WIDTH_CASES = [
        ("\ufeff你好", 4),  # a BOM before CJK
        ("می\u200cخواهم", 7),  # Persian میخواهم with its ZWNJ
        ("\u0600١٢٣", 4),  # Arabic number sign + digits: drawn, as before
        ("\u0601\u0602\u0603\u0604\u0605\u06dd", 6),  # the other drawn Arabic format characters
        ("\u200b\u200c\u200d\u200e\u200f", 0),  # ZWSP ZWNJ ZWJ LRM RLM
        ("\u2060\u2061\u2062\u2063\u2064", 0),  # WJ and the invisible math operators
        ("\ufeff", 0),
        ("你\u200b好\u2060吗", 6),
        ("a\u200bb", 2),
        ("\u200a\u00ad\u2065\u2010\u180e\u061c\u206a", 7),  # neighbours outside the set keep one column
    ]

    def test_invisible_format_characters_take_no_column(self):
        for text, n in self.ZERO_WIDTH_CASES:
            with self.subTest(text=text.encode("unicode_escape").decode()):
                self.assertEqual(cols(text), n)

    def test_a_zero_width_space_does_not_change_line_breaks(self):
        def words(*surfaces):
            return [{"surface": s, "core": s} for s in surfaces]
        plain_lines = render.break_tr(words("你好", "世界"), 8, "")
        self.assertEqual(plain_lines, [[0, 1]])
        self.assertEqual(render.break_tr(words("你\u200b好", "世\u200b界"), 8, ""), plain_lines)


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


class RenderSectionTest(unittest.TestCase):
    def render(self, groups, units, infl, glosses=None):
        """The keyword arguments render_section passes export and the .ass text it writes, for a section of these units
        and influences whose influence stage wrote these groups and glosses (None: no such file)."""
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        d, calls = Path(tmp.name), []
        (d / "units_merged.json").write_text(json.dumps(units))
        (d / f"influence_{THEME['method']}.json").write_text(json.dumps(infl))
        if groups is not None:
            (d / f"groups_{THEME['method']}.json").write_text(json.dumps(groups))
        if glosses is not None:
            (d / "glosses.json").write_text(json.dumps(glosses))
        (d / "groups_jev_ctx.json").write_text(json.dumps({"1": [[[0], [0, 1]]]}))  # another method's

        def export(*args, **kwargs):
            calls.append(kwargs)
            return {}, []

        with patch.object(render, "OUT", d / "out"), patch.object(render, "export", export), \
                patch.object(render.subprocess, "run", lambda *args, **kwargs: None), \
                patch("builtins.print"):
            render.render_section(d, "s", SimpleNamespace(code="fr", iso3="fra", word_gap=" "), THEME)
        [kwargs] = calls
        return kwargs, (d / "out" / "s.ass").read_text()

    def exported_with(self, groups):
        """What render_section passes export as `groups` for a section whose influence stage wrote these groups."""
        return self.render(groups, [unit(["Hello"])], {"0": [[1.0]]})[0].get("groups")

    def test_the_groups_of_the_theme_s_method_are_passed_to_the_export(self):
        groups = {"0": [[[0], [0, 1]]]}
        self.assertEqual(self.exported_with(groups), groups)

    def test_without_a_groups_file_none_are_passed(self):
        self.assertIsNone(self.exported_with(None))

    def test_the_glosses_of_the_section_are_passed_to_the_export_and_none_without_the_file(self):
        glosses = {"0": ["hello"]}
        self.assertEqual(self.render(None, [unit(["Hello"])], {"0": [[1.0]]}, glosses)[0].get("glosses"), glosses)
        self.assertIsNone(self.render(None, [unit(["Hello"])], {"0": [[1.0]]})[0].get("glosses"))

    def test_a_unit_s_events_are_the_same_with_and_without_its_groups(self):
        """Three spoken words each linked to its translation, with a group of the first and third spoken words and the
        third translated word: no group is drawn while the film plays."""
        units = [unit(["one", "two", "three"], (("un", 1.0, 1.4), ("deux", 1.6, 2.0), ("trois", 2.2, 2.6)))]
        infl = {"0": [[1, 0, 0], [0, 1, 0], [0, 0, 1]]}
        _, grouped = self.render({"0": [[[0, 2], [2]]]}, units, infl)
        _, ungrouped = self.render(None, units, infl)
        self.assertIn("Dialogue:", grouped)
        self.assertEqual(grouped, ungrouped)


if __name__ == "__main__":
    unittest.main()
