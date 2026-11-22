"""evalsets.page: the owner's page, a set's units in the order worth checking, glossed and with their links drawn.

Unless a test says otherwise, every unit is 我 昨天 没 去 学校 (I, yesterday, not, go, school) translated "I skipped
school yesterday", linked I:[0] skipped:[2,3] school:[4] yesterday:[1], all sure, alike in both passes, and Jev's
scores are 1.0 on those links and 0 elsewhere: perfect. The theme's floor is 0.2 and its competition 1, so a cell is
rendered as x * sqrt(x/row max * x/column max), dropped under 0.2, then 1-(1-x)^2.
"""
import contextlib
import io
import re
import tempfile
import unittest
from pathlib import Path
from unittest import mock

from learnsubs import evalsets
from learnsubs.evalsets import __main__ as cli
from learnsubs.evalsets import page as P

SRC = ("我", "昨天", "没", "去", "学校")
SRC_GLOSS = ["I", "yesterday", "not", "go", "school"]
TR = ("I", "skipped", "school", "yesterday")
SURE = [[0], [2, 3], [4], [1]]
PERFECT = {(0, 0): 1.0, (1, 2): 1.0, (1, 3): 1.0, (2, 4): 1.0, (3, 1): 1.0}


def word(core, surface=None):
    return {"surface": core if surface is None else surface, "core": core}


def unit(tr=TR, src=SRC, start=75.4):
    return {"start": start, "src_words": [word(w) for w in src], "tr_words": [word(w) for w in tr]}


def drawn(*units):
    """A units.json holding the given inner units, numbered from 0, in the tune part."""
    return {"set": "toy", "seed": 1, "units": [{"id": i, "part": "tune", "run": "film-e01", "job": 2,
                                                "source": "subtitles", "unit_id": i, "unit": u}
                                               for i, u in enumerate(units)]}


def entry(sure=(), possible=()):
    return {"sure": list(sure), "possible": list(possible)}


def annotation(links=SURE, unsure=None, tr_gloss=None):
    links = [e if isinstance(e, dict) else entry(e) for e in links]
    return {"unsure": unsure, "src_gloss": SRC_GLOSS, "tr_gloss": tr_gloss, "links": links}


def linked(*annotations, annotator="settled"):
    return {"annotator": annotator, "units": {str(i): a for i, a in enumerate(annotations)}}


def cells(values: dict, shape=(4, 5)):
    """A matrix[tr][src] of zeros but the given {(tr, src): score}."""
    m = [[0.0] * shape[1] for _ in range(shape[0])]
    for (t, s), v in values.items():
        m[t][s] = v
    return m


def jev(*matrices):
    return {"method": "jev toy", "cost": 0.01, "scores": {str(i): m for i, m in enumerate(matrices)}}


# Jev lights I-学校 too (0.9: rendered 0.81, lit and on no link): one place off the links.
ONE_FALSE = cells(PERFECT | {(0, 4): 0.9})
# Jev's brightest for skipped is 学校 (1.0; 没 and 去 at 0.3 render under the floor): its top-1 is wrong and 学校 is
# lit on no link, two places off.
WRONG_TOP = cells({(0, 0): 1.0, (1, 2): 0.3, (1, 3): 0.3, (1, 4): 1.0, (2, 4): 1.0, (3, 1): 1.0})


def section(html: str, i: int) -> str:
    """Unit i's section of the page."""
    found = re.search(rf'<section class="unit" id="u{i}">.*?</section>', html, re.S)
    assert found, f"no section for unit {i}"
    return found.group(0)


def shown(html: str) -> list[int]:
    """The ids of the units the page shows, in its order."""
    return [int(i) for i in re.findall(r'<section class="unit" id="u(\d+)">', html)]


class OrderTest(unittest.TestCase):
    def test_units_the_passes_differed_on_come_first_then_those_jev_is_furthest_from_then_the_rest(self):
        # b differs on unit 4's skipped and on unit 2's skipped and yesterday. Jev is one place off on unit 1, two on
        # unit 5 (and on unit 4, which the passes' difference puts first anyway), perfect on 0 and 3.
        units = drawn(*[unit()] * 6)
        a = linked(*[annotation()] * 6, annotator="a")
        b = linked(*[annotation()] * 6, annotator="b")
        b["units"]["4"] = annotation([[0], entry([3], [2]), [4], [1]])
        b["units"]["2"] = annotation([[0], [3], [4], []])
        scores = jev(cells(PERFECT), ONE_FALSE, cells(PERFECT), cells(PERFECT), WRONG_TOP, WRONG_TOP)
        settled = linked(*[annotation()] * 6)
        self.assertEqual(P.order(units, settled, a, b, scores), [2, 4, 5, 1, 0, 3])
        self.assertEqual(P.order(units, settled, a, b, None), [2, 4, 0, 1, 3, 5])
        self.assertEqual(P.order(units, settled, None, None, scores), [4, 5, 1, 0, 2, 3])

    def test_only_the_units_the_links_hold_are_ordered_and_an_unsure_one_is_not_far_from_jev(self):
        units = drawn(*[unit()] * 4)
        settled = linked(annotation(unsure="a pun"), annotation(), annotation())
        self.assertEqual(P.order(units, settled, None, None, jev(WRONG_TOP, cells(PERFECT), ONE_FALSE)), [2, 0, 1])


class PageTest(unittest.TestCase):
    """A set "toy" (Chinese to English) in a scratch eval folder, its units, links and passes as each test writes."""

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        root = Path(self.tmp.name)
        sets = {"toy": {"lang": "zh", "tr": "en", "kind": "gloss", "parts": {"tune": {"runs": [], "n": 4}}},
                "toy-de": {"lang": "zh", "tr": "de", "kind": "gloss", "parts": {"tune": {"runs": [], "n": 1}}}}
        patches = [mock.patch.object(evalsets, "EVAL", root / "eval"), mock.patch.object(P, "EVAL", root / "eval"),
                   mock.patch.object(cli, "EVAL", root / "eval"), mock.patch.object(cli, "SCRATCH", root / "scratch"),
                   mock.patch.dict(evalsets.SETS, sets)]
        for p in patches:
            p.start()
            self.addCleanup(p.stop)

    def write(self, units, settled, a=None, b=None, scores=None, name="toy"):
        evalsets.save(name, "units.json", units)
        evalsets.save(name, "links.json", settled)
        for file, data in (("passes/a.json", a), ("passes/b.json", b), ("jev.json", scores)):
            if data is not None:
                evalsets.save(name, file, data)

    def test_every_spoken_word_has_its_gloss_and_a_non_english_translation_has_its_own(self):
        self.write(drawn(unit()), linked(annotation()))
        html = P.page("toy")
        for w, g in zip(SRC, SRC_GLOSS):
            self.assertIn(f"<b>{w}</b><small>{g}</small>", html)
        self.assertIn("<b>skipped</b></span>", html)
        de = unit(tr=("Ich", "schwänzte", "gestern", "die", "Schule", "—"))
        de["tr_words"][5]["core"] = ""
        self.write(drawn(de), linked(annotation([[0], [2, 3], [1], [], [4], []],
                                                tr_gloss=["I", "skipped", "yesterday", "the", "school", ""])),
                   name="toy-de")
        html = P.page("toy-de")
        for w, g in (("Ich", "I"), ("schwänzte", "skipped"), ("gestern", "yesterday"), ("Schule", "school")):
            self.assertIn(f"<b>{w}</b><small>{g}</small>", html)
        self.assertIn('<span class="w tr unspoken" data-t="5"><b>—</b>', html)
        self.assertIn("1:15", html)
        self.assertIn("film-e01", html)

    def test_text_from_the_set_is_escaped(self):
        self.write(drawn(unit(tr=("I", "<i>x</i>", "school", "yesterday"))), linked(annotation()))
        html = P.page("toy")
        self.assertIn("&lt;i&gt;x&lt;/i&gt;", html)
        self.assertNotIn("<i>x</i>", html)

    def test_sure_and_possible_links_are_marked_apart_and_a_no_source_word_is_marked(self):
        self.write(drawn(unit()), linked(annotation([[0], entry([3], [2]), [4], []])))
        html = section(P.page("toy"), 0)
        self.assertIn('<path class="link-sure" data-t="1" data-s="3"', html)
        self.assertIn('<path class="link-possible" data-t="1" data-s="2"', html)
        self.assertIn('<span class="w tr no-source" data-t="3">', html)
        self.assertNotIn("no-source", html.replace('<span class="w tr no-source" data-t="3">', ""))

    def test_an_unsure_unit_shows_its_reason_and_draws_nothing(self):
        self.write(drawn(unit(), unit()), linked(annotation(unsure="a pun on <school>"), annotation()))
        html = P.page("toy")
        self.assertIn("a pun on &lt;school&gt;", section(html, 0))
        self.assertNotIn("<path", section(html, 0))
        self.assertIn("<path", section(html, 1))

    def test_a_unit_the_passes_differed_on_says_what_each_said(self):
        a = linked(annotation(), annotation(), annotator="a")
        b = linked(annotation(), annotation([[0], entry([3], [2]), [4], [1]]), annotator="b")
        self.write(drawn(unit(), unit()), linked(annotation(), annotation()), a, b)
        html = P.page("toy")
        one = section(html, 1)
        self.assertIn("a: skipped ← 没 (not), 去 (go); b: skipped ← 去 (go), possibly 没 (not)", one)
        self.assertIn('<span class="w tr differ" data-t="1">', one)
        self.assertNotIn("differ", section(html, 0))
        self.assertEqual(shown(html), [1, 0])

    def test_a_unit_both_passes_flag_unsure_is_no_difference_whatever_their_reasons(self):
        # both flag unit 1 unsure, in other words: it keeps its place and shows its reason, and nothing differed
        a = linked(annotation(), annotation(unsure="a pun"), annotator="a")
        b = linked(annotation(), annotation(unsure="wordplay on 学校"), annotator="b")
        self.write(drawn(unit(), unit()), linked(annotation(), annotation(unsure="a pun")), a, b)
        html = P.page("toy")
        self.assertEqual(shown(html), [0, 1])
        self.assertIn("Unsure: a pun", section(html, 1))
        self.assertNotIn("differ", section(html, 0) + section(html, 1))

    def test_a_unit_one_pass_flags_unsure_differed_and_says_so(self):
        # only b flags unit 1 unsure (settled unsure); it comes first and says what each pass said. Unit 2, which only
        # a flags, also differs on skipped: the summary names both.
        a = linked(annotation(), annotation(), annotation(unsure="slang"), annotator="a")
        b = linked(annotation(), annotation(unsure="a pun"), annotation([[0], [3], [4], [1]]), annotator="b")
        self.write(drawn(unit(), unit(), unit()), linked(annotation(), annotation(unsure="a pun"),
                                                         annotation(unsure="slang")), a, b)
        html = P.page("toy")
        self.assertEqual(shown(html), [2, 1, 0])
        self.assertIn("The annotators differed on whether the unit is unsure</summary>", section(html, 1))
        self.assertIn("a: not unsure; b: unsure (a pun)", section(html, 1))
        self.assertIn("The annotators differed on whether the unit is unsure and on 1 word</summary>", section(html, 2))

    def test_where_jev_falls_outside_the_links_is_said_in_words_and_a_unit_it_agrees_with_says_nothing(self):
        self.write(drawn(unit(), unit(), unit()), linked(annotation(), annotation(), annotation()),
                   scores=jev(cells(PERFECT), WRONG_TOP, ONE_FALSE))
        html = P.page("toy")
        self.assertEqual(shown(html), [1, 2, 0])
        self.assertIn("Jev: skipped ← 学校 (school), brightest, not a link", section(html, 1))
        self.assertIn("Jev lights I ← 学校 (school)", section(html, 2))
        self.assertNotIn("Jev", section(html, 0))
        self.write(drawn(unit(), unit(), unit()), linked(annotation(), annotation(), annotation()))
        (evalsets.EVAL / "toy" / "jev.json").unlink()
        html = P.page("toy")
        self.assertEqual(shown(html), [0, 1, 2])
        self.assertNotIn("Jev", "".join(section(html, i) for i in range(3)))

    def test_limit_keeps_the_first_units_of_the_order(self):
        units = drawn(*[unit()] * 4)
        a = linked(*[annotation()] * 3, annotator="a")
        b = linked(annotation(), annotation(), annotation([[0], [3], [4], [1]]), annotator="b")
        self.write(units, linked(*[annotation()] * 3), a, b, jev(cells(PERFECT), ONE_FALSE, *[cells(PERFECT)] * 2))
        html = P.page("toy", limit=2)
        self.assertEqual(shown(html), [2, 1])
        self.assertIn("3 of 4 units annotated", html)

    def test_the_page_heads_with_the_sets_score_table(self):
        self.write(drawn(unit()), linked(annotation()), scores=jev(cells(PERFECT)))
        html = P.page("toy")
        table = html[:html.index('<section class="unit"')]
        self.assertIn("<th>against</th>", table)
        self.assertIn("<th>missing</th><th>sure masked</th><th>top-1 sure</th><th>top-1 only possible</th>"
                      "<th>top-1 tied</th>", table)
        self.assertIn("<td>jev toy</td><td>settled, raw</td>", table)
        self.assertIn("<td>1 of 1</td>", table)

    def test_the_page_asks_for_nothing_from_the_network(self):
        self.write(drawn(unit()), linked(annotation()), scores=jev(cells(PERFECT)))
        html = P.page("toy")
        self.assertNotIn("http://", html)
        self.assertNotIn("https://", html)

    def test_the_command_writes_the_page_to_the_scratch_folder_and_refuses_a_set_without_links(self):
        self.write(drawn(unit()), linked(annotation()))
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            cli.main(["page", "toy", "--limit=5"])
        path = Path(self.tmp.name) / "scratch" / "toy.html"
        self.assertEqual(out.getvalue().strip(), str(path))
        self.assertEqual(path.read_text(), P.page("toy", limit=5))
        (evalsets.EVAL / "toy" / "links.json").unlink()
        with self.assertRaisesRegex(SystemExit, "toy has no links.json"):
            cli.main(["page", "toy"])


if __name__ == "__main__":
    unittest.main()
