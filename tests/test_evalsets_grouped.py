"""evalsets.grouped: a method's groups judged word by word, on both sides, against the settled links and hosts.

Every unit is the score tests' hosted unit: 我 昨天 没 去 学校 (I, yesterday, not, go, school) translated "I skipped
the school yesterday", linked I 我, skipped 去 (没 only possible), "the" nothing, school 学校, yesterday 昨天; 没 (src
2) has the host 去 (3) and "the" (tr 2) the host school (3). So the annotators' loose sets are {I, 我}, {skipped, 去,
没}, {the, school, 学校} and {yesterday, 昨天}. The method's cells light the sure links (HOSTED_PERFECT) unless a test
says otherwise.
"""
import contextlib
import io
import json
import tempfile
import unittest
from pathlib import Path
from unittest import mock

from learnsubs import evalsets
from learnsubs.evalsets import __main__ as cli
from learnsubs.evalsets import connections as C
from learnsubs.evalsets import grouped as G
from learnsubs.evalsets import score as S
from tests.test_evalsets_score import HOSTED, HOSTED_PERFECT, HOSTED_TR, annotation, cells, drawn, host, unit, word

SIDES = ("with", "found", "only", "without", "shown", "right")


def settled(unsure=None):
    return annotation(HOSTED, unsure) | {"src_host": {"2": host([3])}, "tr_host": {"2": host([3])}}


# Unit 0: 没 joined to 去's group with skipped, and "the" to 学校's with school: the particles' groups.
#   tr: I {我} found, only; skipped {没, 去} found, 没 possible: only; the {学校} without, shown, right (its host's
#   sure link, and one loose set); school {学校} found, only; yesterday by its cells {昨天} found, only.
#   src: 我, 昨天 by their cells, found, only; 没 {skipped} without, shown, right (possible); 去 {skipped} found, only;
#   学校 {the, school} found, "the" in its loose set: only.
PARTICLES = [[[2, 3], [1]], [[4], [2, 3]]]
# Unit 1: a group taking in 昨天, which the annotators link to yesterday: 昨天 学校 with the, school.
#   tr: I, skipped, yesterday by their cells, found, only; the {昨天, 学校} without, shown, 昨天 not acceptable: not
#   right; school {昨天, 学校} found, 昨天 not acceptable: not only.
#   src: 我, 去 by their cells, found, only; 昨天 {the, school} with, its yesterday not shown: not found; 没 in no
#   group, its column all 0: without, not shown; 学校 {the, school} found, only.
TAKEN = [[[1, 4], [2, 3]]]
# Unit 2 (unseen), in no group, judged by its cells: the sure links, skipped 没 (possible) and "the" 我 (no link).
#   tr: I, school, yesterday found, only; skipped {没, 去} found, only; the {我} without, shown, not right.
#   src: 我 {I, the} found, "the" not acceptable: not only; 昨天, 去, 学校 found, only; 没 {skipped} without, shown,
#   right.
LOOSE_CELLS = cells(HOSTED_PERFECT | {(1, 2): 0.5, (2, 0): 0.3}, (5, 5))


def counts(tr, src):
    """A count of six numbers a side, in SIDES' order."""
    return ({f"tr_{k}": v for k, v in zip(SIDES, tr)} | {f"src_{k}": v for k, v in zip(SIDES, src)})


TUNE = counts(tr=(8, 8, 7, 2, 2, 1), src=(8, 7, 7, 2, 1, 1))
UNSEEN = counts(tr=(4, 4, 4, 1, 1, 0), src=(4, 4, 3, 1, 1, 1))
ALL = counts(tr=(12, 12, 11, 3, 3, 1), src=(12, 11, 10, 3, 2, 2))


def toy():
    """The toy set: units 0, 1 (tune) and 2 (unseen) settled, unit 3 (tune) flagged unsure, unit 4 (tune) not in the
    links; and a score file giving 0 and 3 the particles' groups and 1 the group taking in 昨天, 2 none."""
    units = drawn(*[unit(tr=HOSTED_TR) for _ in range(5)], parts=["tune", "tune", "unseen", "tune", "tune"])
    links = {"annotator": "settled",
             "units": {"0": settled(), "1": settled(), "2": settled(), "3": settled(unsure="a pun")}}
    perfect = cells(HOSTED_PERFECT, (5, 5))
    file = {"method": "m", "cost": 0.01,
            "scores": {"0": perfect, "1": perfect, "2": LOOSE_CELLS, "3": perfect, "4": perfect},
            "groups": {"0": PARTICLES, "1": TAKEN, "3": PARTICLES, "4": PARTICLES}}
    return units, links, file


class ShownTest(unittest.TestCase):
    def test_a_words_shown_counterparts_are_its_groups_other_side_or_else_its_lit_cells(self):
        m = cells(HOSTED_PERFECT, (5, 5))
        self.assertEqual(G.shown(unit(tr=HOSTED_TR), m, PARTICLES),
                         {"tr": {0: {0}, 1: {2, 3}, 2: {4}, 3: {4}, 4: {1}},
                          "src": {0: {0}, 1: {4}, 2: {1}, 3: {1}, 4: {2, 3}}})

    def test_an_unspoken_translated_word_is_not_judged_nor_shown_by_its_cells(self):
        # "the" unspoken (no core), its cell with 学校 lit: neither a judged word nor shown to 学校
        u = unit(tr=HOSTED_TR)
        u["tr_words"][2] = word("", "the")
        m = cells(HOSTED_PERFECT | {(2, 4): 0.8}, (5, 5))
        shown = G.shown(u, m, [])
        self.assertEqual(sorted(shown["tr"]), [0, 1, 3, 4])
        self.assertEqual(shown["src"][4], {3})
        self.assertEqual(shown["src"][2], set())


class LooseTest(unittest.TestCase):
    def test_words_are_joined_by_sure_links_and_by_hosts_and_alternative_hosts(self):
        same = G.loose(unit(tr=HOSTED_TR), settled())
        self.assertTrue(same("tr", 2, 4))      # the - school (host) - 学校 (sure)
        self.assertTrue(same("src", 4, 2))
        self.assertTrue(same("src", 2, 1))     # 没 - 去 (host) - skipped (sure)
        self.assertFalse(same("tr", 2, 1))     # the, 昨天
        self.assertFalse(same("src", 0, 4))    # 我, yesterday
        alt = settled() | {"tr_host": {"2": host([], alt=[4])}}  # "the" hosted by yesterday only as an alternative
        self.assertTrue(G.loose(unit(tr=HOSTED_TR), alt)("tr", 2, 1))
        self.assertFalse(G.loose(unit(tr=HOSTED_TR), alt)("tr", 2, 4))


class CountTest(unittest.TestCase):
    def test_each_unit_and_part_counts_as_worked_out_above_and_the_unsure_and_unheld_are_skipped(self):
        units, links, file = toy()
        for part, expected, n in (("tune", TUNE, 2), ("unseen", UNSEEN, 1), (None, ALL, 3)):
            with self.subTest(part=part):
                c = G.count(units, links, file, part)
                self.assertEqual({k: c[k] for k in expected}, expected)
                self.assertEqual(c["units"], n)

    def test_a_unit_the_file_neither_scores_nor_groups_shows_nothing(self):
        units, links, file = toy()
        file = file | {"scores": {}, "groups": {}}
        c = G.count(units, links, file)
        self.assertEqual({k: c[k] for k in ALL}, counts(tr=(12, 0, 0, 3, 0, 0), src=(12, 0, 0, 3, 0, 0)))

    def test_malformed_groups_or_groups_of_no_unit_of_the_set_are_refused_naming_the_unit(self):
        units, links, file = toy()
        for groups, unit_key in (({"1": [[[1, 9], [2]]]}, "1"), ({"1": [[1, 2]]}, "1"), ({"7": PARTICLES}, "7")):
            with self.subTest(groups=groups), self.assertRaisesRegex(ValueError, f"unit {unit_key}: "):
                G.count(units, links, file | {"groups": groups})


class CommandTest(unittest.TestCase):
    """The toy set as the set "toy", in a temporary eval/, its score file at eval/toy/ctx_claims.json."""

    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        patches = [mock.patch.object(evalsets, "EVAL", self.root / "eval"),
                   mock.patch.object(cli, "EVAL", self.root / "eval"),
                   mock.patch.dict(evalsets.SETS, {"toy": {"lang": "zh", "tr": "en", "kind": "gloss", "parts": {}}})]
        for p in patches:
            p.start()
            self.addCleanup(p.stop)
        units, links, self.file = toy()
        evalsets.save("toy", "units.json", units)
        evalsets.save("toy", "links.json", links)
        evalsets.save("toy", "ctx_claims.json", self.file)

    def run_command(self, *argv) -> str:
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            cli.main(["groups", "toy", *argv])
        return out.getvalue()

    def test_rows_hold_the_counts_and_rates_for_each_part_then_all(self):
        rows = G.rows("toy", [evalsets.EVAL / "toy" / "ctx_claims.json"])
        self.assertEqual([(r["part"], r["method"], r["units"], r["of"]) for r in rows],
                         [("tune", "m", 2, 4), ("unseen", "m", 1, 1), ("all", "m", 3, 5)])
        tune = rows[0]
        self.assertEqual({k: tune[k] for k in TUNE}, TUNE)
        self.assertEqual((tune["tr_found%"], tune["tr_only%"], tune["tr_shown%"], tune["tr_right%"]),
                         (1.0, 7 / 8, 1.0, 0.5))
        self.assertEqual((tune["src_found%"], tune["src_only%"], tune["src_shown%"], tune["src_right%"]),
                         (7 / 8, 7 / 8, 0.5, 1.0))
        self.assertEqual(rows[1]["tr_right%"], 0.0)

    def test_the_command_prints_the_rows_of_the_sets_ctx_claims_file_by_default(self):
        head, *lines = self.run_command().splitlines()
        self.assertEqual(head.split()[:4], ["set", "part", "method", "units"])
        self.assertEqual(head.split()[4:], [f"{side}_{k}" for side in ("tr", "src")
                                            for k in SIDES + ("found%", "only%", "shown%", "right%")])
        self.assertEqual([line.split()[:6] for line in lines],
                         [["toy", "tune", "m", "2", "of", "4"], ["toy", "unseen", "m", "1", "of", "1"],
                          ["toy", "all", "m", "3", "of", "5"]])
        tune = lines[0].split()[6:]
        self.assertEqual(tune, ["8", "8", "7", "2", "2", "1", "100.0%", "87.5%", "100.0%", "50.0%",
                                "8", "7", "7", "2", "1", "1", "87.5%", "87.5%", "50.0%", "100.0%"])

    def test_the_command_judges_the_files_given(self):
        other = self.root / "other.json"
        other.write_text(json.dumps(self.file | {"method": "n", "groups": {}}))
        lines = self.run_command(f"--scores={evalsets.EVAL / 'toy' / 'ctx_claims.json'},{other}").splitlines()
        self.assertEqual([line.split()[1:3] for line in lines[1:]],
                         [["tune", "m"], ["tune", "n"], ["unseen", "m"], ["unseen", "n"], ["all", "m"], ["all", "n"]])

    def test_the_command_refuses_a_file_without_groups_naming_it(self):
        plain = self.root / "plain.json"
        plain.write_text(json.dumps({k: v for k, v in self.file.items() if k != "groups"}))
        with self.assertRaisesRegex(SystemExit, f"{plain}: no groups"):
            self.run_command(f"--scores={plain}")

    def test_a_set_without_links_or_without_the_default_file_is_skipped_with_a_line(self):
        (evalsets.EVAL / "toy" / "ctx_claims.json").unlink()
        self.assertEqual(self.run_command(), "toy: skipped, no ctx_claims.json\n")
        (evalsets.EVAL / "toy" / "links.json").unlink()
        self.assertEqual(self.run_command(), "toy: skipped, no links.json yet\n")

    def test_a_file_with_groups_is_still_scored_by_the_score_and_connections_tables(self):
        path = evalsets.EVAL / "toy" / "ctx_claims.json"
        self.assertTrue(S.table("toy", [path]))
        self.assertTrue(C.connection_table("toy", [path]))


if __name__ == "__main__":
    unittest.main()
