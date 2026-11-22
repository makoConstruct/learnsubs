"""evalsets.connections: each word judged by whether it is shown connected to a right counterpart.

Unless a test says otherwise, the unit is the score tests' hosted unit: 我 昨天 没 去 学校 (I, yesterday, not, go,
school) translated "I skipped the school yesterday", linked I 我, skipped 去 (没 only possible), "the" nothing, school
学校, yesterday 昨天. 没 (2) and "the" (2) are the words in no sure link, so the ones with host fields.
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
from learnsubs.evalsets import links as L
from tests.test_evalsets_score import (HOSTED, HOSTED_PERFECT, HOSTED_TR, annotation, cells, column, drawn, entry,
                                       host, linked, unit, word)


def chained(tr_host, src_host=None, links=None):
    """The hosted unit's settled annotation (or one with the given links) with the given host fields; src_host
    defaults to 没's host 去."""
    return annotation(links or HOSTED) | {"src_host": src_host or {"2": host([3])}, "tr_host": tr_host}


def joined(kind, *to):
    return {"kind": kind, "to": list(to)}


class AcceptedTest(unittest.TestCase):
    """The hosted unit: I 我, skipped 去 (没 only possible), "the" nothing, school 学校, yesterday 昨天."""

    def test_a_word_with_sure_links_accepts_only_them_and_is_never_right_alone(self):
        # skipped: sure 去 (3); its possible 没 is not acceptable. 去's column: skipped (1).
        settled = chained({"2": host([3], alone=True)})
        self.assertEqual(C.accepted(unit(tr=HOSTED_TR), settled, "tr", 1), ({3}, {3}, False))
        self.assertEqual(C.accepted(unit(tr=HOSTED_TR), settled, "src", 3), ({1}, {1}, False))

    def test_a_translated_word_with_only_possible_links_accepts_them_and_its_hosts_sure_links(self):
        # "the" possibly 没 (2), its host school, sure to 学校 (4): acceptable {2, 4}; never alone.
        links = [[0], entry([3], [2]), entry([], [2]), [4], [1]]
        settled = chained({"2": host([3])}, links=links)
        self.assertEqual(C.accepted(unit(tr=HOSTED_TR), settled, "tr", 2), (set(), {2, 4}, False))
        # host_alt counts as host does: school as an alternative, I (我, 0) as the host
        settled = chained({"2": host([0], [3])}, links=links)
        self.assertEqual(C.accepted(unit(tr=HOSTED_TR), settled, "tr", 2), (set(), {0, 2, 4}, False))

    def test_a_reached_host_gives_only_its_sure_counterparts_not_its_possible_ones(self):
        # "the" hosted to skipped, sure 去 (3) and possibly 没 (2): "the" accepts 去 alone.
        settled = chained({"2": host([1])})
        self.assertEqual(C.accepted(unit(tr=HOSTED_TR), settled, "tr", 2), (set(), {3}, False))
        # spoken: I also possibly 学校. 没 hosted to 学校, sure of school (3), possibly of I (0): 没 accepts its own
        # possible skipped (1) and school, not I.
        settled = chained({"2": host([3])}, {"2": host([4])}, links=[entry([0], [4]), entry([3], [2]), [], [4], [1]])
        self.assertEqual(C.accepted(unit(tr=HOSTED_TR), settled, "src", 2), (set(), {1, 3}, False))

    def test_a_host_that_is_itself_hosted_is_followed_to_a_word_with_sure_links(self):
        # school unlinked too: "the" -> school -> skipped, sure to 去 (3). Neither the nor school has a counterpart.
        links = [[0], [3], [], [], [1]]
        settled = chained({"2": host([3]), "3": host([1])}, {"2": host([3]), "4": host([3])}, links)
        self.assertEqual(C.accepted(unit(tr=HOSTED_TR), settled, "tr", 2), (set(), {3}, False))
        self.assertEqual(C.accepted(unit(tr=HOSTED_TR), settled, "tr", 3), (set(), {3}, False))

    def test_alone_is_right_where_any_host_entry_on_the_way_allows_it(self):
        links = [[0], [3], [], [], [1]]
        # the word's own entry alone_ok: alone right, and its host's counterparts still acceptable
        settled = chained({"2": host([1], alone=True), "3": host([1])}, links=links)
        self.assertEqual(C.accepted(unit(tr=HOSTED_TR), settled, "tr", 2), (set(), {3}, True))
        # an entry with neither host nor host_alt (alone, by both passes): alone right, nothing acceptable
        settled = chained({"2": host(), "3": host([1])}, links=links)
        self.assertEqual(C.accepted(unit(tr=HOSTED_TR), settled, "tr", 2), (set(), set(), True))
        # alone_ok on the host's entry, further along the chain: right for "the" too, not for skipped's own
        settled = chained({"2": host([3]), "3": host([1], alone=True)}, links=links)
        self.assertEqual(C.accepted(unit(tr=HOSTED_TR), settled, "tr", 2), (set(), {3}, True))
        settled = chained({"2": host([3]), "3": host([1])}, links=links)
        self.assertEqual(C.accepted(unit(tr=HOSTED_TR), settled, "tr", 2), (set(), {3}, False))

    def test_a_spoken_word_reads_its_column_of_sure_and_possible_links(self):
        # 没 (2): no sure link; possible of skipped (1). Its host 学校 (4), sure of school (3): acceptable {1, 3}.
        # 学校: sure of school. With a second translated word sure to 学校, both are its sure counterparts.
        settled = chained({"2": host([3])}, {"2": host([4])})
        self.assertEqual(C.accepted(unit(tr=HOSTED_TR), settled, "src", 2), (set(), {1, 3}, False))
        self.assertEqual(C.accepted(unit(tr=HOSTED_TR), settled, "src", 4), ({3}, {3}, False))
        settled = chained({}, links=[[0], entry([3], [2]), [4], [4], [1]])
        self.assertEqual(C.accepted(unit(tr=HOSTED_TR), settled, "src", 4), ({2, 3}, {2, 3}, False))

    def test_a_spoken_words_counterparts_are_only_spoken_translated_words(self):
        # "the" unspoken, yet (not as annotators may write it) its sure list names 没: 没 still has no sure
        # counterpart, and accepts only skipped (its possible) and, through its host 去, skipped again.
        u = unit(tr=HOSTED_TR)
        u["tr_words"][2] = word("", "the")
        settled = chained({}, links=[[0], entry([3], [2]), entry([2], [2]), [4], [1]])
        self.assertEqual(C.accepted(u, settled, "src", 2), (set(), {1}, False))

    def test_a_host_cycle_is_followed_once(self):
        # the -> school -> the (seen) and skipped (sure 去): acceptable {3}. And a cycle reaching no sure link:
        # nothing acceptable, alone not right.
        links = [[0], [3], [], [], [1]]
        settled = chained({"2": host([3]), "3": host([2], [1])}, links=links)
        self.assertEqual(C.accepted(unit(tr=HOSTED_TR), settled, "tr", 2), (set(), {3}, False))
        settled = chained({"2": host([3]), "3": host([2])}, links=links)
        self.assertEqual(C.accepted(unit(tr=HOSTED_TR), settled, "tr", 2), (set(), set(), False))


def tallied(**counts):
    """A connection count of zeros but the given keys."""
    keys = [f"{s}_{c}{k}" for s in ("tr", "src") for c in ("with", "without")
            for k in ["", "_right"] + [f"_{kind}{r}" for kind in C.KINDS for r in ("", "_right")]]
    keys += [f"{s}_with_{k}" for s in ("tr", "src") for k in ("only", "shown")]
    return dict.fromkeys(keys + ["units"], 0) | counts


class ConnectionCountTest(unittest.TestCase):
    """The hosted unit settled with hosts: 没's host 去 (acceptable: skipped, its possible and 去's sure), "the"'s
    host school (acceptable: 学校); neither alone. With a counterpart: translated I, skipped, school, yesterday;
    spoken 我, 昨天, 去, 学校."""

    def setUp(self):
        self.units = drawn(unit(tr=HOSTED_TR))
        self.links = linked(chained({"2": host([3])}))

    def test_a_word_with_a_counterpart_is_right_when_connected_to_any_of_them_by_any_kind(self):
        # translated: I lexical 我 (right), skipped attached 去 (right), school lexical 没 (misses 学校: wrong),
        # yesterday left out (alone: wrong); "the" hosted 学校 (right). Spoken: 我 lexical I (right), 昨天 attached
        # yesterday (right), 去 lexical skipped and the (shares skipped: right), 学校 attached I (wrong); 没 hosted
        # skipped (right).
        connections = {"0": {"tr": {"0": joined("lexical", 0), "1": joined("attached", 3), "2": joined("hosted", 4),
                                    "3": joined("lexical", 2)},
                             "src": {"0": joined("lexical", 0), "1": joined("attached", 4),
                                     "2": joined("hosted", 1), "3": joined("lexical", 1, 2),
                                     "4": joined("attached", 0)}}}
        c = C.connection_count(self.units, self.links, connections)
        self.assertEqual(c, tallied(units=1, tr_with=4, tr_with_right=2, tr_with_lexical=2, tr_with_lexical_right=1,
                                    tr_with_attached=1, tr_with_attached_right=1, tr_with_alone=1,
                                    tr_without=1, tr_without_right=1, tr_without_hosted=1,
                                    tr_without_hosted_right=1, tr_with_only=2, tr_with_shown=3, src_with_only=2,
                                    src_with_shown=5,
                                    src_with=4, src_with_right=3, src_with_lexical=2, src_with_lexical_right=2,
                                    src_with_attached=2, src_with_attached_right=1,
                                    src_without=1, src_without_right=1, src_without_hosted=1,
                                    src_without_hosted_right=1))
        # stricter: I and skipped connected to their sure counterpart alone (2 of 4, 3 words shown); 我 and 昨天 (2 of
        # 4: 去 is shown "the" too, no link of its; 5 words shown)
        self.assertEqual(C.connection_rates(c), {"tr_with": 0.5, "tr_without": 1.0, "src_with": 0.75,
                                                 "src_without": 1.0, "tr_with_only": 0.5, "src_with_only": 0.5,
                                                 "tr_with_shown": 0.75, "src_with_shown": 1.25})

    def test_a_word_without_a_counterpart_is_right_hosted_to_its_anchor_or_alone_where_alone_is_right(self):
        # "the" in five units. 0: hosted 学校, its host's counterpart: right. 1: alone where alone_ok: right. 2:
        # lexical 学校 and 没, 没 not acceptable: wrong. 3: alone, its host school's 学校 acceptable and alone not
        # right: wrong. Unit 4 links only I, skipped and yesterday; "the" and school host each other, a chain that
        # reaches no sure link, so nothing is acceptable for either: "the" alone is right, and school, left out
        # (alone), right too. Translated without: 6 words, 4 right (hosted 1 of 1, alone 3 of 4, lexical 0 of 1).
        # Spoken without: 没 in every unit, hosted skipped, acceptable through its host 去 (right, 5 of 5); unit 4's
        # 学校, hosted 去, left out (alone) while skipped is acceptable: wrong. 5 of 6.
        cycle = [[0], [3], [], [], [1]]
        self.units = drawn(*[unit(tr=HOSTED_TR)] * 5)
        self.links = linked(chained({"2": host([3])}), chained({"2": host([3], alone=True)}),
                            chained({"2": host([3])}), chained({"2": host([3])}),
                            chained({"2": host([3]), "3": host([2])}, {"2": host([3]), "4": host([3])}, cycle))
        the = [joined("hosted", 4), joined("alone"), joined("lexical", 4, 2), joined("alone"), joined("alone")]
        connections = {str(k): {"tr": {"2": t}, "src": {"2": joined("hosted", 1)}} for k, t in enumerate(the)}
        c = C.connection_count(self.units, self.links, connections)
        without = {k: v for k, v in c.items() if "_without" in k}
        self.assertEqual(without, {k: v for k, v in tallied(
            tr_without=6, tr_without_right=4, tr_without_hosted=1, tr_without_hosted_right=1, tr_without_alone=4,
            tr_without_alone_right=3, tr_without_lexical=1, src_without=6, src_without_right=5,
            src_without_hosted=5, src_without_hosted_right=5, src_without_alone=1).items() if "_without" in k})
        self.assertEqual(c["units"], 5)

    def test_a_unit_absent_from_the_connections_counts_every_word_alone(self):
        # neither 没 nor "the" may be alone: every word wrong. An unsure unit, one without host fields and one of
        # another part are not counted.
        self.units = drawn(*[unit(tr=HOSTED_TR)] * 4, parts=["tune", "tune", "tune", "unseen"])
        self.links = linked(chained({"2": host([3])}), chained({"2": host([3])}) | {"unsure": "a pun"},
                            annotation(HOSTED), chained({"2": host([3])}))
        self.assertEqual(C.connection_count(self.units, self.links, {})["units"], 2)
        c = C.connection_count(self.units, self.links, {}, part="tune")
        self.assertEqual(c, tallied(units=1, tr_with=4, tr_with_alone=4, tr_without=1, tr_without_alone=1,
                                    src_with=4, src_with_alone=4, src_without=1, src_without_alone=1))
        self.assertEqual(C.connection_rates(c), {"tr_with": 0.0, "tr_without": 0.0, "src_with": 0.0,
                                                 "src_without": 0.0, "tr_with_only": 0.0, "src_with_only": 0.0,
                                                 "tr_with_shown": 0.0, "src_with_shown": 0.0})
        self.assertEqual(C.connection_rates(tallied()), dict.fromkeys(("tr_with", "tr_without", "src_with",
                                                                       "src_without", "tr_with_only", "src_with_only",
                                                                       "tr_with_shown", "src_with_shown")))

    def test_by_the_stricter_reading_a_word_with_a_counterpart_shows_nothing_that_is_no_link_of_its(self):
        # school also possibly 去, so 去's column: skipped sure, school possible. Three units, the other words left
        # out (alone: wrong both ways, nothing shown). Unit 0: skipped 去, 去 skipped: one sure counterpart, right
        # both ways. Unit 1: skipped 去 and 我, 去 skipped and I: 我 and I are no link of theirs, right only by the
        # old rule. Unit 2: skipped 去 and 没 (possible), 去 skipped and school (possible): right both ways. Each
        # side: 12 words with a counterpart, 3 right, 2 only, 1 + 2 + 2 = 5 shown.
        self.units = drawn(*[unit(tr=HOSTED_TR)] * 3)
        self.links = linked(*[chained({"2": host([3])}, links=[[0], entry([3], [2]), [], entry([4], [3]), [1]])] * 3)
        pairs = [((3,), (1,)), ((3, 0), (1, 0)), ((3, 2), (1, 3))]
        connections = {str(k): {"tr": {"1": joined("lexical", *tr)}, "src": {"3": joined("lexical", *src)}}
                       for k, (tr, src) in enumerate(pairs)}
        c = C.connection_count(self.units, self.links, connections)
        for side in ("tr", "src"):
            self.assertEqual([c[f"{side}_with{k}"] for k in ("", "_right", "_only", "_shown")], [12, 3, 2, 5])

    def test_words_shown_are_averaged_over_the_words_with_a_counterpart(self):
        # only I (我) and skipped (去, 没 possible) linked. I shows 我, skipped 没, 去 and 学校: 1 and 3 words, 2.0
        # each; skipped is right, but 学校 is no link of its: only I by the stricter reading. Spoken: 我 shows I and
        # 去 shows skipped, I and "the": 1 and 3, 2.0; 去 right, but not by the stricter reading.
        self.links = linked(chained({"2": host([3])}, links=[[0], entry([3], [2]), [], [], []]))
        connections = {"0": {"tr": {"0": joined("lexical", 0), "1": joined("lexical", 2, 3, 4)},
                             "src": {"0": joined("lexical", 0), "3": joined("lexical", 1, 0, 2)}}}
        rates = C.connection_rates(C.connection_count(self.units, self.links, connections))
        self.assertEqual({k: rates[k] for k in ("tr_with", "src_with", "tr_with_only", "src_with_only",
                                                "tr_with_shown", "src_with_shown")},
                         {"tr_with": 1.0, "src_with": 1.0, "tr_with_only": 0.5, "src_with_only": 0.5,
                          "tr_with_shown": 2.0, "src_with_shown": 2.0})

    def test_only_spoken_translated_words_are_counted(self):
        # "the" unspoken (no links, no host field): 4 translated words with a counterpart and none without, however
        # "the" is connected; spoken words as ever.
        u = unit(tr=HOSTED_TR)
        u["tr_words"][2] = word("", "the")
        links = linked(annotation(HOSTED) | {"src_host": {"2": host([3])}, "tr_host": {}})
        connections = {"0": {"tr": {"2": joined("lexical", 2)}, "src": {"2": joined("lexical", 2)}}}
        c = C.connection_count(drawn(u), links, connections)
        self.assertEqual((c["tr_with"], c["tr_without"], c["src_with"], c["src_without"]), (4, 0, 4, 1))

    def test_connections_of_a_unit_the_set_does_not_have_are_refused_naming_it(self):
        # units of another part, unsure ones and those without host fields may be there, and are skipped
        self.units = drawn(*[unit(tr=HOSTED_TR)] * 4, parts=["tune", "tune", "tune", "unseen"])
        self.links = linked(chained({"2": host([3])}), chained({"2": host([3])}) | {"unsure": "a pun"},
                            annotation(HOSTED), chained({"2": host([3])}))
        given = {k: {"tr": {"0": joined("lexical", 0)}} for k in "0123"}
        self.assertEqual(C.connection_count(self.units, self.links, given, part="tune")["tr_with_right"], 1)
        for bad in ("4", "x", "01"):
            with self.subTest(key=bad), self.assertRaisesRegex(ValueError, f"^unit {bad}: "):
                C.connection_count(self.units, self.links, given | {bad: {}}, part="tune")

    def test_malformed_connections_are_refused_naming_the_unit(self):
        for bad in ({"tr": {"0": joined("lexical", 5)}}, {"src": {"0": joined("lexical", 5)}},
                    {"tr": {"5": joined("lexical", 0)}}, {"src": {"-1": joined("lexical", 0)}},
                    {"tr": {"0": joined("sure", 0)}}, {"tr": {"0": {"kind": "lexical", "to": 0}}},
                    {"tr": {"0": {"kind": "lexical", "to": [True]}}}, {"tr": {"0": {"kind": "lexical", "to": ["0"]}}},
                    {"tr": {"0": {"kind": "lexical"}}}, {"tr": {"0": joined("alone", 0)}}, {"tr": []}, [],
                    {"tr": {"03": joined("lexical", 0)}}, {"src": {"\u0663": joined("lexical", 0)}},
                    {"tr": {"+1": joined("lexical", 0)}}):
            with self.subTest(connections=bad), self.assertRaisesRegex(ValueError, "^unit 0: "):
                C.connection_count(self.units, self.links, {"0": bad})


def marked(kind, *to, tier=None, also=None):
    """A connection with the given tier and second route, where given."""
    return joined(kind, *to) | ({} if tier is None else {"tier": tier}) | ({} if also is None else {"also": also})


def plain(connections):
    """The connections without their tiers and second routes."""
    return {key: {side: {w: {k: v for k, v in c.items() if k in ("kind", "to")} for w, c in words.items()}
                  for side, words in given.items()} for key, given in connections.items()}


TIERS = ["firm", "loose", "alone"]


class TierCountTest(unittest.TestCase):
    """The hosted unit settled with hosts, as ConnectionCountTest has it: acceptable for "the" 学校, for 没 skipped;
    neither alone."""

    def setUp(self):
        self.units = drawn(unit(tr=HOSTED_TR), unit(tr=HOSTED_TR))
        self.links = linked(chained({"2": host([3])}), chained({"2": host([3])}))
        # unit 0. Translated: I 我 firm (with, right), skipped 去 loose (with, right), the 学校 firm (without, right),
        # school 没 loose (with, wrong), yesterday 昨天 untiered (with, right). Spoken: 我 I firm (right), 昨天 left
        # out (untiered, alone: wrong), 没 skipped loose (without, right), 去 skipped firm and 学校 school firm (right).
        # Unit 1 is left out: its 10 words untiered and alone, all wrong ("the" and 没 may not be alone).
        self.connections = {"0": {
            "tr": {"0": marked("lexical", 0, tier="firm"), "1": marked("lexical", 3, tier="loose"),
                   "2": marked("hosted", 4, tier="firm"), "3": marked("lexical", 2, tier="loose"),
                   "4": marked("lexical", 1)},
            "src": {"0": marked("lexical", 0, tier="firm"), "2": marked("hosted", 1, tier="loose"),
                    "3": marked("lexical", 1, tier="firm"), "4": marked("lexical", 3, tier="firm", also=[0])}}}

    def counts(self, **given):
        return dict.fromkeys(C.TIER_COUNTS, 0) | given

    def test_a_words_tier_counts_it_there_and_a_word_or_unit_left_out_is_untiered(self):
        c = C.tier_count(self.units, self.links, self.connections, TIERS)
        tiers = c["tiers"]
        self.assertEqual(list(tiers), ["firm", "loose", "alone", "untiered"])
        self.assertEqual((c["units"], c["words"]), (2, 20))
        self.assertEqual(tiers["firm"], self.counts(words=5, right=5, either=5, **{"with": 4}, with_right=4,
                                                    without=1, without_right=1, tr=2, tr_right=2, src=3, src_right=3))
        self.assertEqual(tiers["loose"], self.counts(words=3, right=2, either=2, **{"with": 2}, with_right=1,
                                                     without=1, without_right=1, tr=2, tr_right=1, src=1,
                                                     src_right=1))
        self.assertEqual(tiers["alone"], self.counts())
        self.assertEqual(tiers["untiered"], self.counts(words=12, right=1, either=1, **{"with": 10}, with_right=1,
                                                        without=2, tr=6, tr_right=1, src=6))
        # every counted word with a tier: no untiered (unit 1 not counted, of another part)
        units = drawn(unit(tr=HOSTED_TR), unit(tr=HOSTED_TR), parts=["tune", "unseen"])
        every = {"0": {side: {str(w): marked("alone", tier="alone") for w in range(5)} for side in ("tr", "src")}}
        c = C.tier_count(units, self.links, every, TIERS, part="tune")
        self.assertEqual(list(c["tiers"]), TIERS)
        self.assertEqual((c["units"], c["words"], c["tiers"]["alone"]["words"]), (1, 10, 10))

    def test_the_with_and_without_and_the_sides_add_up_to_the_words(self):
        c = C.tier_count(self.units, self.links, self.connections, TIERS)
        for name, n in c["tiers"].items():
            with self.subTest(tier=name):
                self.assertEqual(n["with"] + n["without"], n["words"])
                self.assertEqual(n["tr"] + n["src"], n["words"])
                self.assertEqual(n["with_right"] + n["without_right"], n["right"])
                self.assertEqual(n["tr_right"] + n["src_right"], n["right"])
        self.assertEqual(sum(n["words"] for n in c["tiers"].values()), c["words"])

    def test_either_counts_a_word_whose_second_route_is_right(self):
        # every word loose. Translated: I 我 (right; also 昨天, wrong: still either), skipped 没 (possible only:
        # wrong) also 去 (either), the alone (wrong) also 学校 and 没 (没 not acceptable: not either), school 没 also
        # 昨天 (both wrong), yesterday 昨天 (right). Spoken: 我 I and 昨天 yesterday (right), 没 alone (wrong) also
        # skipped (acceptable: either), 去 I (wrong) with an empty also (not either), 学校 school also school (right).
        connections = {"0": {
            "tr": {"0": marked("lexical", 0, tier="loose", also=[1]), "1": marked("lexical", 2, tier="loose", also=[3]),
                   "2": marked("alone", tier="loose", also=[4, 2]), "3": marked("lexical", 2, tier="loose", also=[1]),
                   "4": marked("lexical", 1, tier="loose")},
            "src": {"0": marked("lexical", 0, tier="loose"), "1": marked("lexical", 4, tier="loose"),
                    "2": marked("alone", tier="loose", also=[1]), "3": marked("lexical", 0, tier="loose", also=[]),
                    "4": marked("lexical", 3, tier="loose", also=[3])}}}
        loose = C.tier_count(drawn(unit(tr=HOSTED_TR)), self.links, connections, TIERS)["tiers"]["loose"]
        self.assertEqual((loose["words"], loose["right"], loose["either"]), (10, 5, 7))
        self.assertEqual((loose["tr_right"], loose["src_right"], loose["with_right"], loose["without_right"]),
                         (2, 3, 5, 0))
        # a word without a counterpart whose second route is all acceptable: either; with one word not: not
        for also, either in (([4], 1), ([4, 2], 0)):
            given = {"0": {"tr": {"2": marked("alone", tier="loose", also=also)}}}
            with self.subTest(also=also):
                c = C.tier_count(drawn(unit(tr=HOSTED_TR)), self.links, given, TIERS)["tiers"]["loose"]
                self.assertEqual((c["words"], c["right"], c["either"]), (1, 0, either))

    def test_the_rates_come_a_tier_in_the_files_order_then_all_their_sum(self):
        rows = C.tier_rates(C.tier_count(self.units, self.links, self.connections, TIERS))
        self.assertEqual([r["tier"] for r in rows], ["firm", "loose", "alone", "untiered", "all"])
        self.assertAlmostEqual(sum(r["of_words"] for r in rows[:-1]), 1.0)
        firm, loose, alone, untiered, total = rows
        self.assertEqual(firm, {"tier": "firm", "of_words": 0.25, "right": 1.0, "either": 1.0, "with": 4,
                                "with_right": 1.0, "without": 1, "without_right": 1.0, "tr_right": 1.0,
                                "src_right": 1.0})
        self.assertEqual(alone, {"tier": "alone", "of_words": 0.0, "right": None, "either": None, "with": 0,
                                 "with_right": None, "without": 0, "without_right": None, "tr_right": None,
                                 "src_right": None})
        self.assertEqual((loose["right"], loose["with_right"], untiered["with_right"], untiered["tr_right"]),
                         (2 / 3, 0.5, 0.1, 1 / 6))
        # all: 20 words, 8 right (5 + 2 + 1), 16 with of which 6 right, 4 without of which 2, 4 of 10 on each side
        self.assertEqual(total, {"tier": "all", "of_words": 1.0, "right": 0.4, "either": 0.4, "with": 16,
                                 "with_right": 0.375, "without": 4, "without_right": 0.5, "tr_right": 0.4,
                                 "src_right": 0.4})

    def test_tiers_and_second_routes_change_no_connection_count(self):
        self.assertEqual(C.connection_count(self.units, self.links, self.connections),
                         C.connection_count(self.units, self.links, plain(self.connections)))
        self.assertNotEqual(self.connections, plain(self.connections))

    def test_a_tier_not_of_the_files_tiers_and_a_malformed_second_route_are_refused_naming_the_unit(self):
        for tiers, bad in ((TIERS, {"tr": {"0": marked("lexical", 0, tier="grouped")}}),
                           (TIERS, {"tr": {"0": marked("lexical", 0, tier=1)}}),
                           (TIERS, {"src": {"0": joined("lexical", 0) | {"tier": None}}}),
                           ([], {"tr": {"0": marked("lexical", 0, tier="firm")}}),
                           (TIERS, {"tr": {"0": marked("lexical", 0, also=4)}}),
                           (TIERS, {"tr": {"0": marked("lexical", 0, also=[True])}}),
                           (TIERS, {"tr": {"0": marked("lexical", 0, also=["0"])}}),
                           (TIERS, {"tr": {"0": marked("lexical", 0, also=[5])}}),
                           (TIERS, {"src": {"0": marked("lexical", 0, also=[-1])}})):
            with self.subTest(tiers=tiers, connections=bad), self.assertRaisesRegex(ValueError, "^unit 0: "):
                C.tier_count(drawn(unit(tr=HOSTED_TR)), self.links, {"0": bad}, tiers)
        with self.assertRaisesRegex(ValueError, "no tiers"):
            C.tier_count(drawn(unit(tr=HOSTED_TR)), self.links,
                         {"0": {"tr": {"0": marked("lexical", 0, tier="firm")}}}, [])


class DerivedTest(unittest.TestCase):
    def test_a_matrix_connects_each_word_to_the_words_lit_in_its_row_or_column_and_nothing_lit_is_alone(self):
        # "the" unspoken. I-我 1.0, skipped-去 1.0 and skipped-没 0.9 (0.9 * sqrt(0.9/1 * 0.9/0.9) = 0.85, lit),
        # the-我 1.0 (lit, but not spoken), school-学校 1.0, yesterday-昨天 0.1 (0.1 * sqrt(1 * 1) = 0.1, under the
        # floor). So yesterday and 昨天 are alone, 我 is connected to I alone.
        u = unit(tr=("I", "skipped", "", "school", "yesterday"))
        u["tr_words"][2] = word("", "the")
        m = cells({(0, 0): 1.0, (1, 3): 1.0, (1, 2): 0.9, (2, 0): 1.0, (3, 4): 1.0, (4, 1): 0.1}, (5, 5))
        self.assertEqual(C.derived(u, m), {
            "tr": {"0": joined("lexical", 0), "1": joined("lexical", 2, 3), "3": joined("lexical", 4),
                   "4": joined("alone")},
            "src": {"0": joined("lexical", 0), "1": joined("alone"), "2": joined("lexical", 1),
                    "3": joined("lexical", 1), "4": joined("lexical", 3)}})


class ConnectionTableTest(unittest.TestCase):
    """A set "hosty" of two tune units, each the hosted unit, settled as the two passes have it: both give 没 the host
    去; a gives "the" the host school, b says alone. So 没's host is 去, and "the"'s host is school only as an
    alternative, alone ok. The method "m" lights the sure links."""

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
        a = {"annotator": "a", "units": {k: {"src_host": {"2": [3]}, "tr_host": {"2": [3]}} for k in "01"}}
        b = {"annotator": "b", "units": {k: {"src_host": {"2": [3]}, "tr_host": {"2": []}} for k in "01"}}
        settled = L.settle_hosts(a, b, units, linked(annotation(HOSTED), annotation(HOSTED)))
        evalsets.save("hosty", "links.json", settled)
        self.method = root / "m.json"
        self.method.write_text(json.dumps({"method": "m", "cost": None,
                                           "scores": {k: cells(HOSTED_PERFECT, (5, 5)) for k in "01"}}))
    def test_the_connection_table_scores_jevs_derived_connections(self):
        # Jev lights the sure links alone, so every word with a counterpart is right. "the" (row all 0) is alone,
        # which its settled host field allows (b said alone): right. 没 (column all 0) is alone, but both passes host
        # it to 去 and skipped is acceptable: wrong.
        jev = evalsets.EVAL / "hosty" / "jev.json"
        jev.write_text(json.dumps({"method": "jev", "cost": 0.1, "scores": {k: cells(HOSTED_PERFECT, (5, 5))
                                                                             for k in "01"}}))
        self.assertEqual(C.connection_table("hosty", [jev]),
                         [{"set": "hosty", "part": "tune", "method": "jev", "units": 2, "of": 2, "tr_with": 1.0,
                           "tr_without": 1.0, "src_with": 1.0, "src_without": 0.0, "tr_with_only": 1.0,
                           "src_with_only": 1.0, "tr_with_shown": 1.0, "src_with_shown": 1.0}])

    def test_the_connection_table_takes_a_files_connections_over_its_scores_by_part_and_all(self):
        # unit 0 (tune) connected right on every word: "the" hosted 学校 (school's, its alternative host), 没 hosted
        # skipped (去's). Unit 1 (unseen) has none: all alone, right only for "the". Scores of all zero beside them
        # are not used (derived, unit 0 would be all alone).
        units = evalsets.load("hosty", "units.json")
        units["units"][1]["part"] = "unseen"
        evalsets.save("hosty", "units.json", units)
        given = {"tr": {"0": joined("lexical", 0), "1": joined("lexical", 3), "2": joined("hosted", 4),
                        "3": joined("attached", 4), "4": joined("lexical", 1)},
                 "src": {"0": joined("lexical", 0), "1": joined("lexical", 4), "2": joined("hosted", 1),
                         "3": joined("lexical", 1), "4": joined("lexical", 3)}}
        self.method.write_text(json.dumps({"method": "c", "cost": None, "connections": {"0": given},
                                           "scores": {k: cells({}, (5, 5)) for k in "01"}}))
        rows = C.connection_table("hosty", [self.method])
        self.assertEqual([(r["part"], r["units"], r["of"], r["tr_with"], r["tr_without"], r["src_with"],
                           r["src_without"]) for r in rows],
                         [("tune", 1, 1, 1.0, 1.0, 1.0, 1.0), ("unseen", 1, 1, 0.0, 1.0, 0.0, 0.0),
                          ("all", 2, 2, 0.5, 1.0, 0.5, 0.5)])
        # a file of connections alone is read too; one whose connections are malformed is refused naming it
        self.method.write_text(json.dumps({"method": "c", "cost": None, "connections": {"0": given}}))
        self.assertEqual(len(C.connection_table("hosty", [self.method])), 3)
        self.method.write_text(json.dumps({"method": "c", "cost": None, "connections": {"0": {"tr": {"0": 1}}}}))
        with self.assertRaisesRegex(ValueError, r"m\.json: unit 0: "):
            C.connection_table("hosty", [self.method])

    def test_of_is_the_parts_units_and_units_those_counted(self):
        # unit 1 unsure: 1 unit counted of the part's 2
        links = evalsets.load("hosty", "links.json")
        links["units"]["1"]["unsure"] = "a pun"
        evalsets.save("hosty", "links.json", links)
        rows = C.connection_table("hosty", [self.method])
        self.assertEqual([(r["part"], r["units"], r["of"]) for r in rows], [("tune", 1, 2)])
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            cli.main(["connections", "hosty", f"--scores={self.method}"])
        self.assertEqual(column(out.getvalue(), "units"), ["2"])
        self.assertIn(" 1 of 2 ", out.getvalue())

    def test_the_connection_table_skips_a_set_without_host_fields_and_so_does_the_command(self):
        evalsets.SETS["plain"] = evalsets.SETS["none"] = evalsets.SETS["hosty"]
        evalsets.save("plain", "units.json", drawn(unit(tr=HOSTED_TR)))
        evalsets.save("plain", "links.json", linked(annotation(HOSTED)))
        self.assertEqual(C.connection_table("plain", [self.method]), [])
        (evalsets.EVAL / "hosty" / "jev.json").write_text(json.dumps(
            {"method": "jev", "cost": None, "scores": {k: cells(HOSTED_PERFECT, (5, 5)) for k in "01"}}))
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            cli.main(["connections", "hosty", "plain", "none"])
        lines = out.getvalue().splitlines()
        self.assertTrue(any(line.startswith("plain: skipped") and "host" in line for line in lines), lines)
        self.assertTrue(any(line.startswith("none: skipped") for line in lines), lines)
        self.assertEqual(column(out.getvalue().split("\n", 2)[2], "src_without"), ["0.0%"], lines)
        self.assertIn("2 of 2", out.getvalue())
        with contextlib.redirect_stdout(io.StringIO()) as given:
            cli.main(["connections", "hosty", f"--scores={self.method}"])
        self.assertEqual(column(given.getvalue(), "tr_with"), ["100.0%"])
        head = given.getvalue().splitlines()[0].split()
        self.assertEqual(head[-8:], ["tr_with", "tr_without", "src_with", "src_without", "tr_with_only",
                                     "src_with_only", "tr_with_shown", "src_with_shown"])
        self.assertEqual(column(given.getvalue(), "src_with_shown"), ["1.00"])

    def tiered(self, tiers=("firm", "loose")):
        """A file whose connections show unit 0 right on every word, each firm, and leave unit 1 out: untiered and
        alone, right only for "the" (alone ok)."""
        given = {"tr": {"0": joined("lexical", 0), "1": joined("lexical", 3), "2": joined("hosted", 4),
                        "3": joined("attached", 4), "4": joined("lexical", 1)},
                 "src": {"0": joined("lexical", 0), "1": joined("lexical", 4), "2": joined("hosted", 1),
                         "3": joined("lexical", 1), "4": joined("lexical", 3)}}
        given = {side: {w: c | {"tier": "firm"} for w, c in words.items()} for side, words in given.items()}
        path = self.method.with_name("t.json")
        path.write_text(json.dumps({"method": "t", "cost": None, "tiers": list(tiers), "connections": {"0": given}}))
        return path

    def test_the_tier_table_gives_rows_a_tier_then_all_for_a_file_with_tiers_alone(self):
        # m (scores, no tiers) gives no rows; t: firm half the words, all right; loose none; untiered the other
        # half, 1 of 10 right; all 11 of 20
        rows = C.tier_table("hosty", [self.method, self.tiered()])
        self.assertEqual([(r["set"], r["part"], r["method"], r["units"], r["of"], r["tier"], r["of_words"], r["right"])
                          for r in rows],
                         [("hosty", "tune", "t", 2, 2, "firm", 0.5, 1.0),
                          ("hosty", "tune", "t", 2, 2, "loose", 0.0, None),
                          ("hosty", "tune", "t", 2, 2, "untiered", 0.5, 0.1),
                          ("hosty", "tune", "t", 2, 2, "all", 1.0, 0.55)])
        self.assertEqual(C.tier_table("hosty", [self.method]), [])
        evalsets.SETS["plain"] = evalsets.SETS["hosty"]
        evalsets.save("plain", "units.json", drawn(unit(tr=HOSTED_TR)))
        evalsets.save("plain", "links.json", linked(annotation(HOSTED)))
        self.assertEqual(C.tier_table("plain", [self.tiered()]), [])

    def test_a_files_tiers_must_be_distinct_names_and_a_tier_needs_them(self):
        for tiers in ("firm", ["firm", "firm"], ["firm", ""], ["firm", 1], ["firm", "all"], ["untiered"]):
            path = self.tiered()
            path.write_text(json.dumps(json.loads(path.read_text()) | {"tiers": tiers}))
            with self.subTest(tiers=tiers):
                for table in (C.tier_table, C.connection_table):
                    with self.assertRaisesRegex(ValueError, r"^\S*t\.json: "):
                        table("hosty", [path])
        path = self.tiered()
        data = json.loads(path.read_text())
        del data["tiers"]
        path.write_text(json.dumps(data))
        with self.assertRaisesRegex(ValueError, r"t\.json: unit 0: .*no tiers"):
            C.tier_table("hosty", [path])
        self.assertEqual(len(C.connection_table("hosty", [path])), 1)

    def test_the_tiers_command_prints_the_table_and_says_which_files_have_no_tiers(self):
        evalsets.SETS["plain"] = evalsets.SETS["hosty"]
        evalsets.save("plain", "units.json", drawn(unit(tr=HOSTED_TR)))
        evalsets.save("plain", "links.json", linked(annotation(HOSTED)))
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            cli.main(["tiers", "hosty", "plain", f"--scores={self.method},{self.tiered()}"])
        lines = out.getvalue().splitlines()
        self.assertIn(f"{self.method}: no tiers", lines)
        self.assertTrue(any(line.startswith("plain: skipped") and "host" in line for line in lines), lines)
        table = "\n".join(line for line in lines if line.startswith(("set ", "hosty ")))
        self.assertEqual(column(table, "tier"), ["firm", "loose", "untiered", "all"])
        self.assertEqual(column(table, "right"), ["100.0%", "-", "10.0%", "55.0%"])
        self.assertEqual(column(table, "with"), ["8", "0", "8", "16"])
        self.assertIn("2 of 2", table)
        # scores are required: Jev's own file has no tiers
        with contextlib.redirect_stderr(io.StringIO()), self.assertRaises(SystemExit):
            cli.main(["tiers", "hosty"])


if __name__ == "__main__":
    unittest.main()
