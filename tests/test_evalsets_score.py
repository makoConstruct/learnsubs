"""evalsets.score: counting a method's scores against links, its rates, the ceiling and the table.

Unless a test says otherwise, the unit is 我 昨天 没 去 学校 (I, yesterday, not, go, school) translated "I skipped school
yesterday", linked I:[0] skipped:[2,3] school:[4] yesterday:[1], all sure. With no repeated translated word, repeats
aren't paired; the theme's floor is 0.2 and its competition 1, so a cell is rendered as x * sqrt(x/row max * x/column
max), kept at or over 0.2 (as the renderer's sharpen does), then 1-(1-x)^2.
"""
import contextlib
import io
import json
import tempfile
import unittest
from pathlib import Path
from unittest import mock

import numpy as np

from learnsubs import evalsets
from learnsubs.evalsets import __main__ as cli
from learnsubs.evalsets import links as L
from learnsubs.evalsets import score as S

SRC = ("我", "昨天", "没", "去", "学校")
TR = ("I", "skipped", "school", "yesterday")
SURE = [[0], [2, 3], [4], [1]]


def word(core, surface=None):
    return {"surface": core if surface is None else surface, "core": core}


def unit(tr=TR, src=SRC, allowed=None):
    u = {"src_words": [word(w) for w in src], "tr_words": [word(w) for w in tr]}
    if allowed is not None:
        u["allowed"] = allowed
    return u


def drawn(*units, parts=None):
    """A units.json holding the given inner units, numbered from 0, all in the tune part unless `parts` says."""
    parts = parts or ["tune"] * len(units)
    return {"set": "x", "seed": 1, "units": [{"id": i, "part": p, "run": "a", "job": 2, "source": "subtitles",
                                              "unit_id": i, "unit": u} for i, (u, p) in enumerate(zip(units, parts))]}


def entry(sure=(), possible=()):
    return {"sure": list(sure), "possible": list(possible)}


def annotation(links, unsure=None):
    """One unit's annotation; `links` holds an entry, or a list of sure indices, a translated word."""
    links = [e if isinstance(e, dict) else entry(e) for e in links]
    return {"unsure": unsure, "src_gloss": ["I", "yesterday", "not", "go", "school"], "tr_gloss": None, "links": links}


def linked(*annotations, annotator="settled"):
    """Links holding the annotations as units 0, 1, ...; None leaves that unit out."""
    return {"annotator": annotator, "units": {str(i): a for i, a in enumerate(annotations) if a is not None}}


def cells(values: dict, shape=(4, 5)):
    """A matrix[tr][src] of zeros but the given {(tr, src): score}."""
    m = [[0.0] * shape[1] for _ in range(shape[0])]
    for (t, s), v in values.items():
        m[t][s] = v
    return m


PERFECT = {(0, 0): 1.0, (1, 2): 1.0, (1, 3): 1.0, (2, 4): 1.0, (3, 1): 1.0}


def counted(**changes):
    """The count of a perfect method on the one unit, with the given keys changed."""
    return {"units": 1, "unsure": 0, "missing": 0, "words": 4, "top1_sure": 4, "top1_possible": 0, "top1_tied": 0,
            "sure_links": 5, "sure_found": 5, "sure_masked": 0, "nosource_words": 0, "nosource_lit": 0, "lit_cells": 5,
            "lit_false": 0, "pairs": 20} | changes


def plain(c):
    """The counts of KEYS alone, without the group and tuple counts (GROUP_KEYS)."""
    return {k: c[k] for k in S.KEYS}


class CountTest(unittest.TestCase):
    def test_a_perfect_method(self):
        # sure cells are 1.0, alone in their rows and columns: rendered 1.0, lit. Four words, each a hit; five sure
        # links, all found; no other cell lit.
        c = S.count(drawn(unit()), linked(annotation(SURE)), {"0": cells(PERFECT)})
        self.assertEqual(plain(c), counted())
        self.assertEqual(S.rates(c), {"top1": 1.0, "top1_possible": 0.0, "found": 1.0, "nosource_lit": None,
                                      "lit_false": 0.0})

    def test_a_method_that_lights_everything(self):
        # every cell 0.9, the max of its row and column: rendered 0.9 then 0.99, lit. Each word's brightest are all
        # five cells, which include its sure links: 4 hits, every one through a tie with cells on no sure link; 5 sure
        # links found; 20 lit, 15 of them on no link.
        c = S.count(drawn(unit()), linked(annotation(SURE)), {"0": [[0.9] * 5] * 4})
        self.assertEqual(plain(c), counted(lit_cells=20, lit_false=15, top1_tied=4))
        self.assertEqual(S.rates(c), {"top1": 1.0, "top1_possible": 0.0, "found": 1.0, "nosource_lit": None,
                                      "lit_false": 0.75})
        # school's brightest tie on 学校 (sure) and 去 (possible): a sure hit, not only possible
        links = linked(annotation([[0], [2, 3], entry([4], [3]), [1]]))
        self.assertEqual(plain(S.count(drawn(unit()), links, {"0": [[0.9] * 5] * 4})),
                         counted(lit_cells=20, lit_false=14, top1_tied=4))

    def test_a_method_that_lights_nothing(self):
        # all zero: no brightest cell, so every word is wrong; nothing found, nothing lit (lit_false has no share)
        c = S.count(drawn(unit()), linked(annotation(SURE)), {"0": cells({})})
        self.assertEqual(plain(c), counted(top1_sure=0, sure_found=0, lit_cells=0))
        self.assertEqual(S.rates(c), {"top1": 0.0, "top1_possible": 0.0, "found": 0.0, "nosource_lit": None,
                                      "lit_false": None})

    def test_a_word_with_two_sure_sources_is_a_hit_on_either_and_found_counts_both(self):
        # skipped: 0.9 on 没 (its column's max) and 0 on 去: brightest is 没, a sure link, so a hit; of its two sure
        # links one is found, so 4 of 5 in all and 4 lit cells.
        scores = cells(PERFECT | {(1, 2): 0.9, (1, 3): 0.0})
        c = S.count(drawn(unit()), linked(annotation(SURE)), {"0": scores})
        self.assertEqual(plain(c), counted(sure_found=4, lit_cells=4))
        self.assertEqual(S.rates(c)["found"], 0.8)

    def test_the_brightest_being_only_possible_counts_apart(self):
        # school is sure to 学校, possible to 去; the method puts 1.0 on 去 and nothing on 学校: brightest only possible.
        # yesterday puts 1.0 on 我, neither: wrong. Hits: I and skipped. Found: I, both of skipped (3 of 5). Lit:
        # I-我, skipped-没, skipped-去, school-去 (possible: not false), yesterday-我 (false): 5 lit, 1 false.
        links = [[0], [2, 3], entry([4], [3]), [1]]
        scores = cells({(0, 0): 1.0, (1, 2): 1.0, (1, 3): 1.0, (2, 3): 1.0, (3, 0): 1.0})
        c = S.count(drawn(unit()), linked(annotation(links)), {"0": scores})
        self.assertEqual(plain(c), counted(top1_sure=2, top1_possible=1, sure_found=3, lit_false=1))
        self.assertEqual(S.rates(c)["top1"], 0.5)
        self.assertEqual(S.rates(c)["top1_possible"], 0.25)

    def test_a_word_with_no_source_that_is_lit_is_false_light(self):
        # "really" added with no links, 0.9 on 没 where skipped has 1.0: 0.9 * sqrt(0.9/0.9 * 0.9/1) = 0.85, lit.
        u = unit(tr=TR + ("really",))
        scores = cells(PERFECT | {(4, 2): 0.9}, shape=(5, 5))
        c = S.count(drawn(u), linked(annotation(SURE + [[]])), {"0": scores})
        self.assertEqual(plain(c), counted(nosource_words=1, nosource_lit=1, lit_cells=6, lit_false=1, pairs=25))
        self.assertEqual(S.rates(c)["nosource_lit"], 1.0)
        self.assertAlmostEqual(S.rates(c)["lit_false"], 1 / 6)

    def test_possible_links_lit_are_neither_found_nor_false(self):
        # school sure to 学校 and possible to 去, lit 0.9 on 去: 0.9 * sqrt(0.9/1 * 0.9/1) = 0.81, lit, not false.
        # yesterday has only a possible link (昨天, lit 0.9, alone in its row and column): not a word with a sure link
        # and not a word with no source. Words 3, sure links 4, all found, 6 lit, none false.
        links = [[0], [2, 3], entry([4], [3]), entry([], [1])]
        scores = cells(PERFECT | {(2, 3): 0.9, (3, 1): 0.9})
        c = S.count(drawn(unit()), linked(annotation(links)), {"0": scores})
        self.assertEqual(plain(c), counted(words=3, top1_sure=3, sure_links=4, sure_found=4, lit_cells=6))

    def test_an_unsure_unit_is_left_out_and_counted_as_unsure(self):
        # unit 1 is unsure: its everything-lit scores count for nothing, and lacking them is not missing
        units, links = drawn(unit(), unit()), linked(annotation(SURE), annotation(SURE, unsure="a pun"))
        c = S.count(units, links, {"0": cells(PERFECT), "1": [[0.9] * 5] * 4})
        self.assertEqual(plain(c), counted(unsure=1))
        self.assertEqual(plain(S.count(units, links, {"0": cells(PERFECT)})), counted(unsure=1))

    def test_a_unit_the_method_lacks_is_missing_and_its_words_wrong(self):
        # unit 1 absent: counted as all zero, so its 4 words are wrong and its 5 sure links unfound
        c = S.count(drawn(unit(), unit()), linked(annotation(SURE), annotation(SURE)), {"0": cells(PERFECT)})
        self.assertEqual(plain(c), counted(units=2, missing=1, words=8, sure_links=10, pairs=40))
        self.assertEqual(S.rates(c)["top1"], 0.5)

    def test_a_unit_not_yet_in_the_reference_is_not_counted(self):
        # three units drawn, two annotated: the third counts nowhere, though the method lacks it
        c = S.count(drawn(unit(), unit(), unit()), linked(annotation(SURE), annotation(SURE)),
                    {"0": cells(PERFECT), "1": cells(PERFECT)})
        self.assertEqual(plain(c), counted(units=2, words=8, top1_sure=8, sure_links=10, sure_found=10, lit_cells=10,
                                    pairs=40))

    def test_unspoken_words_are_not_counted_however_the_method_scores_them(self):
        # a leading "-" with no core, scored 0.9 everywhere (every column has a 1.0, so the spoken cells render as
        # before): it is neither a word nor a word with no source, and its cells are not lit cells. Pairs count it.
        u = unit(tr=("-",) + TR)
        u["tr_words"][0]["core"] = ""
        scores = cells({(t + 1, s): v for (t, s), v in PERFECT.items()} | {(0, s): 0.9 for s in range(5)}, (5, 5))
        for render in (True, False):
            with self.subTest(render=render):
                c = S.count(drawn(u), linked(annotation([[]] + SURE)), {"0": scores}, render=render)
                self.assertEqual(plain(c), counted(pairs=25))

    def test_sure_links_on_pairs_the_mask_forbids_are_counted(self):
        # skipped-去 and yesterday-昨天 are masked; the mask does not change what is found
        allowed = [[1] * 5 for _ in range(4)]
        allowed[1][3] = allowed[3][1] = 0
        c = S.count(drawn(unit(allowed=allowed)), linked(annotation(SURE)), {"0": cells(PERFECT)})
        self.assertEqual(plain(c), counted(sure_masked=2))

    def test_a_score_under_the_floor_is_not_lit_and_competition_dims_a_runner_up(self):
        # school: 0.9 on 学校 and 0.4 on 去, whose column's best is skipped's 1.0: rendered 0.4 * sqrt(0.4/0.9 * 0.4/1)
        # = 0.169, under the floor, so not lit; raw 0.4 is lit, and false. I: 0.15 on 昨天, under the floor either way.
        # (0.5, the brief's runner-up, renders at 0.264 even beside a column best of 1.0, so 0.4 is used.)
        scores = cells(PERFECT | {(2, 4): 0.9, (2, 3): 0.4, (0, 1): 0.15})
        units, links = drawn(unit()), linked(annotation(SURE))
        self.assertLess(S.rendered(scores, unit())[2][3], S.FLOOR)
        self.assertEqual(plain(S.count(units, links, {"0": scores})), counted())
        self.assertEqual(plain(S.count(units, links, {"0": scores}, render=False)), counted(lit_cells=6, lit_false=1))
        at_floor = cells(PERFECT | {(3, 0): S.FLOOR})
        self.assertEqual(plain(S.count(units, links, {"0": at_floor}, render=False)), counted(lit_cells=6, lit_false=1))

    def test_a_repeated_translated_word_is_paired_in_order_before_competition_but_not_raw(self):
        # カッパ と カッパ, "kappa and kappa", each kappa 0.9 on both カッパ. Paired with a damp of 0.25, kappa 1 keeps
        # カッパ 1 and kappa 2 カッパ 2; the crossed cells become 0.225 and render 0.225 * sqrt(0.25 * 0.25) = 0.056,
        # unlit. With a damp of 1 (nothing damped) all four render 0.9, lit, two of them on no link, and each kappa's
        # hit is a tie with the other カッパ. Raw, all four are lit whatever the damp, and tie.
        u = unit(tr=("kappa", "and", "kappa"), src=("カッパ", "と", "カッパ"))
        units, links = drawn(u), linked(annotation([[0], [1], [2]]))
        scores = {"0": [[0.9, 0.0, 0.9], [0.0, 1.0, 0.0], [0.9, 0.0, 0.9]]}
        lit = dict(words=3, top1_sure=3, sure_links=3, sure_found=3, lit_cells=3, pairs=9)
        tied = {"lit_cells": 5, "lit_false": 2, "top1_tied": 2}
        for damp, render, changes in ((0.25, True, {}), (1.0, True, tied), (0.25, False, tied)):
            with self.subTest(damp=damp, render=render), mock.patch.object(S, "REPEAT_DAMP", damp):
                self.assertEqual(plain(S.count(units, links, scores, render=render)), counted(**lit | changes))

    def test_top1_ties_are_within_1e_9_of_the_row_maximum(self):
        # school: 学校 0.9, 去 a hair brighter; raw, both are brightest and 学校 is sure: a hit, through a tie. A clear
        # gap is a miss, and no tie.
        units, links = drawn(unit()), linked(annotation(SURE))
        for runner, hits, tied in ((0.9 + 1e-12, 4, 1), (0.9 + 1e-6, 3, 0)):
            with self.subTest(runner=runner):
                scores = cells(PERFECT | {(2, 4): 0.9, (2, 3): runner})
                c = S.count(units, links, {"0": scores}, render=False)
                self.assertEqual((c["top1_sure"], c["top1_tied"]), (hits, tied))

    def test_a_hit_through_a_tie_is_counted_apart(self):
        # perfect: no word's brightest holds anything but sure links. A pass scored against itself, skipped sure to
        # 没 and 去 (both 1.0, both brightest, both sure): a hit, not a tie. A possible cell among the brightest
        # (school: 学校 sure and 去 possible, both 0.9, each alone in its column) still makes a tie.
        units, links = drawn(unit()), linked(annotation(SURE))
        self.assertEqual(S.count(units, links, {"0": cells(PERFECT)})["top1_tied"], 0)
        self.assertEqual(S.count(units, links, S.as_scores(units, links), render=False)["top1_tied"], 0)
        school = linked(annotation([[0], [2, 3], entry([4], [3]), [1]]))
        scores = cells({(0, 0): 1.0, (1, 2): 1.0, (2, 3): 0.9, (2, 4): 0.9, (3, 1): 1.0})
        c = S.count(units, school, {"0": scores})
        self.assertEqual((c["top1_sure"], c["top1_tied"]), (4, 1))

    def test_part_keeps_only_that_part(self):
        # tune: perfect; unseen: everything lit
        units = drawn(unit(), unit(), parts=["tune", "unseen"])
        links, scores = linked(annotation(SURE), annotation(SURE)), {"0": cells(PERFECT), "1": [[0.9] * 5] * 4}
        self.assertEqual(plain(S.count(units, links, scores, part="tune")), counted())
        self.assertEqual(plain(S.count(units, links, scores, part="unseen")),
                         counted(lit_cells=20, lit_false=15, top1_tied=4))
        self.assertEqual(plain(S.count(units, links, scores)), counted(units=2, words=8, top1_sure=8, top1_tied=4,
                                                                sure_links=10, sure_found=10, lit_cells=25,
                                                                lit_false=15, pairs=40))

    def test_a_matrix_of_the_wrong_shape_is_refused_by_unit(self):
        with self.assertRaisesRegex(ValueError, "unit 0"):
            S.count(drawn(unit()), linked(annotation(SURE)), {"0": cells(PERFECT, shape=(4, 6))})

    def test_a_matrix_not_of_finite_numbers_in_0_to_1_is_refused_by_unit(self):
        # unit 0 is sound; unit 1 holds the bad matrix, judged rendered and raw
        ragged = cells(PERFECT)
        ragged[2] = ragged[2][:4]
        bad = {"NaN": cells(PERFECT | {(0, 1): float("nan")}), "infinity": cells(PERFECT | {(0, 1): float("inf")}),
               "below 0": cells(PERFECT | {(0, 1): -0.1}), "above 1": cells(PERFECT | {(0, 1): 1.5}),
               "in 0..100": cells({k: 100 * v for k, v in PERFECT.items()}), "ragged": ragged,
               "a string": cells(PERFECT | {(0, 1): "0.5"}), "null": cells(PERFECT | {(0, 1): None}),
               "a flat list": [1.0] * 20, "not a list": 1.0}
        units, links = drawn(unit(), unit()), linked(annotation(SURE), annotation(SURE))
        for what, m in bad.items():
            for render in (True, False):
                with self.subTest(what, render=render), self.assertRaisesRegex(ValueError, "^unit 1: "):
                    S.count(units, links, {"0": cells(PERFECT), "1": m}, render=render)
        # 0 and 1 as integers are numbers in 0..1: unit 0's extra 1 on I-去 is lit raw
        edges = cells(PERFECT | {(0, 1): 0, (0, 2): 0.0, (0, 3): 1})
        self.assertEqual(S.count(units, links, {"0": edges, "1": cells(PERFECT)}, render=False)["lit_cells"], 11)

    def test_rendered_lighting_is_the_renderers_at_the_floor(self):
        # yesterday: 昨天 alone in its row and column at exactly the floor: competition leaves it 0.2, which the renderer
        # keeps (at or over the floor), eased to 0.36: lit, a hit and found. A hair under the floor, it is dropped:
        # yesterday has nothing lit, so 3 hits and 4 of 5 sure links found.
        units, links = drawn(unit()), linked(annotation(SURE))
        at = cells(PERFECT | {(3, 1): S.FLOOR})
        self.assertAlmostEqual(S.rendered(at, unit())[3][1], 1 - (1 - 0.2) ** 2)
        self.assertEqual(plain(S.count(units, links, {"0": at})), counted())
        under = cells(PERFECT | {(3, 1): S.FLOOR - 1e-12})
        self.assertEqual(S.rendered(under, unit())[3][1], 0.0)
        self.assertEqual(plain(S.count(units, links, {"0": under})), counted(top1_sure=3, sure_found=4, lit_cells=4))


class CeilingTest(unittest.TestCase):
    def test_a_pass_as_a_method_is_one_on_sure_a_tenth_on_possible_and_zero_elsewhere(self):
        links = linked(annotation([[0], [2, 3], entry([4], [3]), [1]]), annotation(SURE), annotator="a")
        scores = S.as_scores(drawn(unit(), unit(), unit()), links)
        self.assertEqual(set(scores), {"0", "1"})
        self.assertEqual(scores["0"], cells(PERFECT | {(2, 3): 0.1}))

    def test_a_pass_against_itself_is_perfect(self):
        # with a possible link and a word with no source: 0.1 is under the floor, so nothing but sure links is lit
        u = unit(tr=TR + ("really",))
        a = linked(annotation([[0], [2, 3], entry([4], [3]), [1], []]), annotator="a")
        c = S.count(drawn(u), a, S.as_scores(drawn(u), a), render=False)
        self.assertEqual(plain(c), counted(nosource_words=1, pairs=25))
        self.assertEqual(S.rates(c), {"top1": 1.0, "top1_possible": 0.0, "found": 1.0, "nosource_lit": 0.0,
                                      "lit_false": 0.0})

    def test_a_pass_with_two_sure_links_ties_and_hits(self):
        # a links skipped to 没 and 去, b to 去 alone: a's two 1.0s tie and one is sure in b, a hit through a tie. b has
        # 4 sure links, all lit by a; a lights 5 cells, skipped-没 on none of b's links.
        units = drawn(unit())
        a, b = linked(annotation(SURE), annotator="a"), linked(annotation([[0], [3], [4], [1]]), annotator="b")
        c = S.count(units, b, S.as_scores(units, a), render=False)
        self.assertEqual(plain(c), counted(sure_links=4, sure_found=4, lit_false=1, top1_tied=1))

    def test_a_pass_whose_only_link_is_possible_has_it_brightest_but_not_lit(self):
        # a: yesterday only possible to 昨天; b: sure. a's 0.1 is yesterday's brightest, sure in b: a hit, but unlit,
        # so b's 5 sure links have 4 found. Reversed, yesterday has no sure link in a: 3 words; b's 1.0 on it is lit
        # but possible in a, so not false.
        units = drawn(unit())
        a = linked(annotation([[0], [2, 3], [4], entry([], [1])]), annotator="a")
        b = linked(annotation(SURE), annotator="b")
        self.assertEqual(plain(S.count(units, b, S.as_scores(units, a), render=False)),
                         counted(sure_found=4, lit_cells=4))
        self.assertEqual(plain(S.count(units, a, S.as_scores(units, b), render=False)),
                         counted(words=3, top1_sure=3, sure_links=4, sure_found=4))


HOSTED_TR = ("I", "skipped", "the", "school", "yesterday")
# I: 我; skipped: 去, 没 only possible; the: nothing; school: 学校; yesterday: 昨天. 没 (2) and "the" (2) need a host.
HOSTED = [[0], entry([3], [2]), [], [4], [1]]
HOSTED_PERFECT = {(0, 0): 1.0, (1, 3): 1.0, (3, 4): 1.0, (4, 1): 1.0}


def host(on=(), alt=(), alone=False):
    return {"host": list(on), "host_alt": list(alt), "alone_ok": alone}


def hosted(src_host, tr_host, unsure=None):
    """The hosted unit's settled annotation with host fields."""
    return annotation(HOSTED, unsure) | {"src_host": src_host, "tr_host": tr_host}


def column(printed: str, key: str) -> list[str]:
    """The cells under a heading of the score command's table, whose cells after the fourth are right-justified."""
    head, *lines = printed.splitlines()
    end = head.index(key) + len(key)
    return [line[:end].split()[-1] for line in lines]


class HostCountTest(unittest.TestCase):
    def test_a_host_is_right_in_host_or_host_alt_or_null_where_alone_is_ok_and_wrong_when_left_out(self):
        # 没's host is 去, 昨天 an alternative, never alone; "the"'s host is school, and it may be alone. Unit 0: 没 去
        # (host: right), the null (alone ok: right). Unit 1: 没 昨天 (alternative: right), the left out (wrong). Unit
        # 2: 没 null (not alone ok: wrong), the "skipped" (wrong). Unit 3 is unsure and unit 4 has no host fields:
        # neither counts. Spoken side 2 of 3 right, translated 1 of 3, over 3 units.
        fields = ({"2": host([3], [1])}, {"2": host([3], alone=True)})
        units = drawn(*[unit(tr=HOSTED_TR)] * 5)
        links = linked(hosted(*fields), hosted(*fields), hosted(*fields), hosted(*fields, unsure="a pun"),
                       annotation(HOSTED))
        method = {"0": {"src": {"2": 3}, "tr": {"2": None}}, "1": {"src": {"2": 1}, "tr": {}},
                  "2": {"src": {"2": None}, "tr": {"2": 1}}, "3": {"src": {"2": 3}, "tr": {"2": 3}},
                  "4": {"src": {"2": 3}, "tr": {"2": 3}}}
        self.assertEqual(S.host_count(units, links, method),
                         {"src_need": 3, "src_right": 2, "tr_need": 3, "tr_right": 1, "units": 3})
        # a unit the method gives no hosts at all: both its words wrong
        self.assertEqual(S.host_count(units, links, {}),
                         {"src_need": 3, "src_right": 0, "tr_need": 3, "tr_right": 0, "units": 3})

    def test_part_keeps_only_that_part_and_a_host_that_is_no_index_of_its_side_is_refused(self):
        fields = ({"2": host([3])}, {"2": host([3])})
        units = drawn(unit(tr=HOSTED_TR), unit(tr=HOSTED_TR), parts=["tune", "unseen"])
        links = linked(hosted(*fields), hosted(*fields))
        method = {"0": {"src": {"2": 3}, "tr": {"2": 3}}, "1": {"src": {"2": 0}, "tr": {"2": 0}}}
        self.assertEqual(S.host_count(units, links, method, part="unseen"),
                         {"src_need": 1, "src_right": 0, "tr_need": 1, "tr_right": 0, "units": 1})
        for bad in (5, "3", True, 1.0):
            with self.subTest(host=bad), self.assertRaisesRegex(ValueError, "^unit 1: "):
                S.host_count(units, links, method | {"1": {"src": {"2": bad}, "tr": {}}})

    def test_a_pass_of_hosts_as_a_method_is_its_first_named_word_or_null(self):
        passed = {"annotator": "a", "units": {"0": {"src_host": {"2": [3, 1]}, "tr_host": {"2": []}}}}
        self.assertEqual(S.pass_hosts(passed), {"0": {"src": {"2": 3}, "tr": {"2": None}}})


class GroupTest(unittest.TestCase):
    def test_a_sure_link_is_lit_through_the_spoken_words_host_or_the_translated_words_host(self):
        # the method lights I-我 and yesterday-昨天, its sure links, directly. It lights skipped-没 for skipped-去, and
        # gives 去 the host 没: skipped-去 is lit through 去's host. It lights the-学校 for school-学校, and gives school
        # the host "the": lit through school's host. Each lit cell is alone in its row and column, so rendered 1.0.
        # Direct: 2 of 4 sure links; directly or through a group: 4.
        units, links = drawn(unit(tr=HOSTED_TR)), linked(annotation(HOSTED))
        scores = {"0": cells({(0, 0): 1.0, (1, 2): 1.0, (2, 4): 1.0, (4, 1): 1.0}, shape=(5, 5))}
        hosts = {"0": {"src": {"3": 2}, "tr": {"3": 2}}}
        c = S.count(units, links, scores, hosts=hosts)
        self.assertEqual((c["sure_links"], c["sure_found"], c["sure_found_group"]), (4, 2, 4))
        # hosts on one side only: one of the two comes through
        self.assertEqual(S.count(units, links, scores, hosts={"0": {"src": {"3": 2}, "tr": {}}})["sure_found_group"], 3)
        self.assertEqual(S.count(units, links, scores, hosts={"0": {"src": {"3": None}}})["sure_found_group"], 2)

    def test_without_hosts_lit_through_a_group_is_lit_directly(self):
        units, links = drawn(unit(tr=HOSTED_TR)), linked(annotation(HOSTED))
        for scores in (cells(HOSTED_PERFECT, (5, 5)), cells({(0, 0): 1.0, (1, 2): 1.0}, (5, 5)), [[0.9] * 5] * 5):
            c = S.count(units, links, {"0": scores})
            self.assertEqual(c["sure_found_group"], c["sure_found"])
        self.assertEqual(S.count(units, links, {"0": cells(HOSTED_PERFECT, (5, 5))})["sure_found_group"], 4)

    def test_sure_links_are_split_by_one_or_several_sources_and_by_a_spoken_word_shared_by_several(self):
        # I 我, skipped 没 and 去, school 学校, yesterday 昨天, really 没. One source: I, school, yesterday and really, 4
        # links; several: skipped, 2 links. 没 is a sure source of skipped and really: 2 shared links. The method lights
        # I-我, skipped-没, school-学校 and yesterday-昨天: one-source 3 of 4 (not really), several 1 of 2, shared 1
        # of 2 (skipped-没, not really-没).
        units = drawn(unit(tr=TR + ("really",)))
        links = linked(annotation(SURE + [[2]]))
        scores = cells({(0, 0): 1.0, (1, 2): 1.0, (2, 4): 1.0, (3, 1): 1.0}, shape=(5, 5))
        c = S.count(units, links, {"0": scores})
        self.assertEqual({k: c[k] for k in S.GROUP_KEYS},
                         {"sure_found_group": 4, "sure_links_one": 4, "sure_found_one": 3, "sure_links_many": 2,
                          "sure_found_many": 1, "sure_links_shared": 2, "sure_found_shared": 1})
        self.assertEqual(S.group_rates(c), {"found_group": 4 / 6, "found_one": 3 / 4, "found_many": 0.5,
                                            "found_shared": 0.5})


class TableTest(unittest.TestCase):
    """A set "toy": units 0-2 in tune, 3 in unseen, each the one unit. The settled links are SURE on every unit, and
    so is pass a but that unit 3's I is only possibly 我; pass b links unit 0's skipped to 去 alone and unit 3's
    yesterday only possibly to 昨天. The method "m" is perfect against the settled links."""

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        root = Path(self.tmp.name)
        patches = [mock.patch.object(evalsets, "EVAL", root / "eval"), mock.patch.object(cli, "EVAL", root / "eval"),
                   mock.patch.dict(evalsets.SETS, {"toy": {"lang": "zh", "tr": "en", "kind": "gloss", "parts": {}}})]
        for p in patches:
            p.start()
            self.addCleanup(p.stop)
        evalsets.save("toy", "units.json", drawn(unit(), unit(), unit(), unit(),
                                                 parts=["tune", "tune", "tune", "unseen"]))
        evalsets.save("toy", "links.json", linked(*[annotation(SURE)] * 4))
        evalsets.save("toy", "passes/a.json", linked(*[annotation(SURE)] * 3,
                                                     annotation([entry([], [0]), [2, 3], [4], [1]]), annotator="a"))
        evalsets.save("toy", "passes/b.json", linked(annotation([[0], [3], [4], [1]]), *[annotation(SURE)] * 2,
                                                     annotation([[0], [2, 3], [4], entry([], [1])]),
                                                     annotator="b"))
        self.method = self.scores_file("m.json", "m", 1.0)

    def scores_file(self, name, method, cost, ids=range(4)):
        path = Path(self.tmp.name) / name
        path.write_text(json.dumps({"method": method, "cost": cost, "scores": {str(i): cells(PERFECT) for i in ids}}))
        return path

    def test_rows_are_settled_raw_one_annotator_and_the_annotators_for_each_part_and_all(self):
        rows = S.table("toy", [self.method])
        self.assertEqual([(r["set"], r["part"], r["method"], r["against"]) for r in rows],
                         [("toy", part, method, against) for part in ("tune", "unseen", "all")
                          for method, against in (("m", "settled"), ("m", "settled, raw"), ("m", "one annotator"),
                                                  ("annotators", "one annotator"))])
        tune = {r["against"] if r["method"] == "m" else "ceiling": r for r in rows if r["part"] == "tune"}
        self.assertEqual([r["units"] for r in rows if r["part"] != "tune"], [1] * 4 + [4] * 4)
        self.assertEqual({k: r["units"] for k, r in tune.items()},
                         {"settled": 3, "settled, raw": 3, "one annotator": 3, "ceiling": 3})
        for against in ("settled", "settled, raw"):
            self.assertEqual({k: tune[against][k] for k in ("top1", "top1_possible", "found", "lit_false", "missing")},
                             {"top1": 1.0, "top1_possible": 0.0, "found": 1.0, "lit_false": 0.0, "missing": 0})
        # one annotator: perfect against a; against b, 15 lit cells with skipped-没 false, b's 14 sure links found
        one = tune["one annotator"]
        self.assertEqual((one["top1"], one["found"]), (1.0, 1.0))
        self.assertAlmostEqual(one["lit_false"], (0 + 1 / 15) / 2)
        # the ceiling: a against b as above; b against a lights 14 cells, none false, finds 14 of a's 15
        ceiling = tune["ceiling"]
        self.assertEqual((ceiling["top1"], ceiling["cost"], ceiling["cost_per_1000_pairs"]), (1.0, None, None))
        self.assertAlmostEqual(ceiling["found"], (1 + 14 / 15) / 2)
        self.assertAlmostEqual(ceiling["lit_false"], (1 / 15 + 0) / 2)
        # unseen, raw: each pass's 0.1 (a's on I-我, b's on yesterday-昨天) is that word's brightest and sure in the
        # other, so a hit, but unlit: each finds 3 of the other's 4 sure links. Rendered, the 0.1s would vanish.
        ceiling = next(r for r in rows if r["part"] == "unseen" and r["method"] == "annotators")
        self.assertEqual((ceiling["top1"], ceiling["found"], ceiling["lit_false"]), (1.0, 0.75, 0.0))

    def test_rows_carry_the_sure_links_masked_and_the_hits_through_a_tie_as_counts(self):
        # unit 0's mask leaves skipped-没 unasked: sure in the settled links and pass a, not in b. So tune's settled rows
        # count 1 masked, the one-annotator and annotators rows (1 + 0) / 2. Ties: m is perfect against the settled
        # links and a; against b, skipped's brightest (没 and 去, both 1.0) hold 没, not sure in b: (0 + 1) / 2. The
        # annotators likewise: a as a method against b ties there, b against a does not.
        allowed = [[1] * 5 for _ in range(4)]
        allowed[1][2] = 0
        evalsets.save("toy", "units.json", drawn(unit(allowed=allowed), unit(), unit(), unit(),
                                                 parts=["tune", "tune", "tune", "unseen"]))
        rows = S.table("toy", [self.method])
        tune = [(r["method"], r["against"], r["sure_masked"], r["top1_tied"]) for r in rows if r["part"] == "tune"]
        self.assertEqual(tune, [("m", "settled", 1, 0), ("m", "settled, raw", 1, 0), ("m", "one annotator", 0.5, 0.5),
                                ("annotators", "one annotator", 0.5, 0.5)])
        self.assertEqual({(r["sure_masked"], r["top1_tied"]) for r in rows if r["part"] == "unseen"}, {(0, 0)})
        self.assertEqual([S.cell(k, rows[2]) for k in ("unsure", "missing", "sure_masked", "top1_tied")],
                         ["0", "0", "0.5", "0.5"])
        self.assertEqual(S.cell("sure_masked", rows[0]), "1")
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            cli.main(["score", "toy", f"--scores={self.method}"])
        head = out.getvalue().splitlines()[0].split()
        self.assertLess(head.index("missing"), head.index("sure_masked"))
        self.assertLess(head.index("top1_possible"), head.index("top1_tied"))

    def test_a_set_without_host_fields_prints_a_dash_for_hosts_and_group_rates_beside_found(self):
        # m is perfect: lit directly or through a group as directly; every toy unit's words have one sure source but
        # skipped (two), and no spoken word is shared
        rows = S.table("toy", [self.method])
        settled = rows[0]
        self.assertEqual({k: settled[k] for k in ("found", "found_group", "found_one", "found_many", "host_src",
                                                   "host_tr")},
                         {"found": 1.0, "found_group": 1.0, "found_one": 1.0, "found_many": 1.0, "host_src": None,
                          "host_tr": None})
        self.assertIsNone(settled["found_shared"])
        self.assertTrue(all(r["host_src"] is None and r["host_tr"] is None for r in rows))
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            cli.main(["score", "toy", f"--scores={self.method}"])
        self.assertEqual(column(out.getvalue(), "host_src")[0], "-")
        self.assertEqual(column(out.getvalue(), "found_group")[0], "100.0%")

    def test_a_set_with_one_part_has_no_all_rows(self):
        evalsets.save("toy", "units.json", drawn(unit(), unit(), unit(), unit()))
        self.assertEqual({r["part"] for r in S.table("toy", [self.method])}, {"tune"})

    def test_cost_is_shared_by_pairs(self):
        # unit 1 is unsure (settled and in pass a) and still has its share. m: cost 1.0 over the file's 80 pairs: tune
        # holds 60 of them (3/4), unseen 20; 1000 pairs cost 12.5 throughout. "some" scores units 0, 1 and 3 only:
        # 60 pairs, tune 40 of them (2/3); 1000 pairs cost 16.67.
        for name in ("links.json", "passes/a.json"):
            links = evalsets.load("toy", name)
            links["units"]["1"]["unsure"] = "a pun"
            evalsets.save("toy", name, links)
        some = self.scores_file("some.json", "some", 1.0, ids=(0, 1, 3))
        rows = S.table("toy", [self.method, some, self.scores_file("free.json", "free", None)])
        self.assertEqual({r["unsure"] for r in rows if r["part"] == "tune"}, {1})
        cost = {(r["part"], r["method"], r["against"]): (r["cost"], r["cost_per_1000_pairs"]) for r in rows}
        for against in ("settled", "settled, raw", "one annotator"):
            self.assertEqual(cost["tune", "m", against], (0.75, 12.5))
            self.assertEqual(cost["unseen", "m", against], (0.25, 12.5))
            self.assertEqual(cost["all", "m", against], (1.0, 12.5))
            for part, share in (("tune", 2 / 3), ("unseen", 1 / 3), ("all", 1.0)):
                self.assertAlmostEqual(cost[part, "some", against][0], share)
                self.assertAlmostEqual(cost[part, "some", against][1], 1000 / 60)
            self.assertEqual(cost["tune", "free", against], (None, None))

    def test_rows_count_only_units_both_passes_and_the_settled_links_hold(self):
        # pass b is behind: it holds tune only, so the settled links (all four units) count over tune too. Unseen
        # has 0 of its 1 unit counted and no rates; all has 3 of 4.
        b = evalsets.load("toy", "passes/b.json")
        del b["units"]["3"]
        evalsets.save("toy", "passes/b.json", b)
        rows = S.table("toy", [self.method])
        self.assertEqual({(r["part"], r["units"], r["of"]) for r in rows}, {("tune", 3, 3), ("unseen", 0, 1),
                                                                            ("all", 3, 4)})
        unseen = [r for r in rows if r["part"] == "unseen"]
        self.assertEqual({(r["top1"], r["found"], r["lit_false"]) for r in unseen}, {(None, None, None)})
        ceiling = next(r for r in rows if r["part"] == "all" and r["method"] == "annotators")
        self.assertAlmostEqual(ceiling["found"], (1 + 14 / 15) / 2)

    def test_without_both_passes_only_the_settled_rows_are_made(self):
        (evalsets.EVAL / "toy" / "passes" / "b.json").unlink()
        rows = S.table("toy", [self.method])
        self.assertEqual({r["against"] for r in rows}, {"settled", "settled, raw"})
        self.assertEqual({(r["part"], r["units"]) for r in rows}, {("tune", 3), ("unseen", 1), ("all", 4)})

    def test_a_unit_either_pass_flags_unsure_is_left_out_of_the_annotator_rows(self):
        # pass a flags unit 2 unsure. One-annotator and ceiling rows count units 0 and 1, unit 2 as unsure; the settled
        # rows count all three. Ceiling over 0 and 1: a against b finds b's 9 sure links, 1 of 10 lit cells false;
        # b against a finds 9 of a's 10, none false.
        a = evalsets.load("toy", "passes/a.json")
        a["units"]["2"]["unsure"] = "slang"
        evalsets.save("toy", "passes/a.json", a)
        rows = [r for r in S.table("toy", [self.method]) if r["part"] == "tune"]
        self.assertEqual([(r["against"], r["units"], r["unsure"]) for r in rows],
                         [("settled", 3, 0), ("settled, raw", 3, 0), ("one annotator", 2, 1), ("one annotator", 2, 1)])
        ceiling = rows[-1]
        self.assertAlmostEqual(ceiling["found"], (1 + 9 / 10) / 2)
        self.assertAlmostEqual(ceiling["lit_false"], (1 / 10 + 0) / 2)

    def test_the_floor_competition_and_repeat_damp_are_the_themes(self):
        theme = json.loads((Path(__file__).resolve().parent.parent / "themes" / "default.json").read_text())
        self.assertEqual((S.FLOOR, S.COMPETITION, S.REPEAT_DAMP),
                         (theme["min_influence"], theme["competition"], theme["repeat_damp"]))

    def test_the_command_prints_a_row_per_method_and_part_and_skips_a_set_without_links(self):
        evalsets.SETS["bare"] = evalsets.SETS["toy"]
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            cli.main(["score", "toy", "bare", f"--scores={self.method}"])
        lines = out.getvalue().splitlines()
        self.assertEqual(sum(" m " in f" {line} " and "settled" in line for line in lines), 6, out.getvalue())
        self.assertTrue(any("bare" in line and "skipped" in line and "links.json" in line for line in lines))
        self.assertIn("unsure", lines[1])
        self.assertEqual(sum(" 3 of 3 " in line for line in lines), 4, out.getvalue())

    def test_the_command_reads_jev_where_it_exists_and_refuses_a_malformed_file_cleanly(self):
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            cli.main(["score", "toy"])
        self.assertNotIn(" m ", out.getvalue())
        evalsets.save("toy", "jev.json", {"method": "jev", "cost": 0.5, "scores": {"0": cells(PERFECT)}})
        with contextlib.redirect_stdout(out):
            cli.main(["score", "toy"])
        self.assertIn("jev", out.getvalue())
        bad = Path(self.tmp.name) / "bad.json"
        bad.write_text(json.dumps({"0": cells(PERFECT)}))
        with self.assertRaises(SystemExit) as refused:
            cli.main(["score", "toy", f"--scores={bad}"])
        self.assertIn("bad.json", str(refused.exception))
        nan = Path(self.tmp.name) / "nan.json"
        nan.write_text(json.dumps({"method": "nan", "cost": None, "scores": {"2": cells({(0, 0): float("nan")})}}))
        with self.assertRaises(SystemExit) as refused:
            cli.main(["score", "toy", f"--scores={nan}"])
        self.assertRegex(str(refused.exception), r"nan\.json: unit 2: .*NaN")

class TableHostsTest(unittest.TestCase):
    """A set "hosty" of two tune units, each the hosted unit, settled as the two passes have it. The passes of hosts:
    both give 没 the host 去; a gives "the" the host school, b says alone. So 没's host is 去, and "the"'s host is
    school only as an alternative, alone ok. The method "m" lights the sure links and gives hosts: unit 0 没 去 and
    the school, unit 1 没 昨天 and nothing for "the"."""

    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        root = Path(tmp.name)
        patches = [mock.patch.object(evalsets, "EVAL", root / "eval"), mock.patch.object(cli, "EVAL", root / "eval"),
                   mock.patch.dict(evalsets.SETS, {"hosty": {"lang": "zh", "tr": "en", "kind": "gloss", "parts": {}}})]
        for p in patches:
            p.start()
            self.addCleanup(p.stop)
        units = drawn(unit(tr=HOSTED_TR), unit(tr=HOSTED_TR))
        evalsets.save("hosty", "units.json", units)
        for who in ("a", "b"):
            evalsets.save("hosty", f"passes/{who}.json", linked(annotation(HOSTED), annotation(HOSTED), annotator=who))
        a = {"annotator": "a", "units": {k: {"src_host": {"2": [3]}, "tr_host": {"2": [3]}} for k in "01"}}
        b = {"annotator": "b", "units": {k: {"src_host": {"2": [3]}, "tr_host": {"2": []}} for k in "01"}}
        evalsets.save("hosty", "passes/a.hosts.json", a)
        evalsets.save("hosty", "passes/b.hosts.json", b)
        settled = L.settle_hosts(a, b, units, linked(annotation(HOSTED), annotation(HOSTED)))
        evalsets.save("hosty", "links.json", settled)
        self.method = root / "m.json"
        self.method.write_text(json.dumps({"method": "m", "cost": None,
                                           "scores": {k: cells(HOSTED_PERFECT, (5, 5)) for k in "01"},
                                           "hosts": {"0": {"src": {"2": 3}, "tr": {"2": 3}},
                                                     "1": {"src": {"2": 1}, "tr": {}}}}))

    def test_a_method_with_hosts_gets_host_rates_and_the_annotators_theirs_against_each_other(self):
        # against the settled fields: 没 right in unit 0 (去) and wrong in 1 (昨天), "the" right in unit 0 (school, an
        # alternative) and wrong in 1 (left out): 50% each, raw too. One annotator: against a's hosts, 没 1 of 2 and
        # "the" 1 of 2; against b's, 没 1 of 2 and "the" 0 of 2 (b says alone): 50% and 25%. The annotators: a as a
        # method against b gets 没 2 of 2 and "the" 0 of 2, b against a likewise: 100% and 0%.
        rows = {(r["method"], r["against"]): (r["host_src"], r["host_tr"]) for r in S.table("hosty", [self.method])}
        self.assertEqual(rows, {("m", "settled"): (0.5, 0.5), ("m", "settled, raw"): (0.5, 0.5),
                                ("m", "one annotator"): (0.5, 0.25), ("annotators", "one annotator"): (1.0, 0.0)})

    def test_a_method_without_hosts_gets_none(self):
        data = json.loads(self.method.read_text())
        del data["hosts"]
        self.method.write_text(json.dumps(data))
        rows = S.table("hosty", [self.method])
        self.assertEqual({(r["host_src"], r["host_tr"]) for r in rows if r["method"] == "m"}, {(None, None)})
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            cli.main(["score", "hosty", f"--scores={self.method}"])
        self.assertEqual(column(out.getvalue(), "host_tr"), ["-", "-", "-", "0.0%"])


if __name__ == "__main__":
    unittest.main()
