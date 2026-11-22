"""evalsets: the sets, the seeded draw from stored runs, and the annotators' sheets. Offline, on a fake runs tree."""
import contextlib
import io
import json
import re
import tempfile
import unittest
from pathlib import Path
from unittest import mock

from learnsubs import evalsets, influence, langs
from learnsubs.evalsets import __main__ as cli
from learnsubs.evalsets import draw as d
from learnsubs.evalsets import glossed as g


def word(core, surface=None):
    return {"surface": core if surface is None else surface, "core": core}


def unit(i, start, end=None, src=("猫",), tr=("cat",)):
    return {"id": i, "start": start, "end": start + 1.0 if end is None else end, "src_text": "".join(src),
            "tr_text": " ".join(tr), "src_words": [word(w) for w in src], "tr_words": [word(w) for w in tr],
            "allowed": [[1] * len(src)] * len(tr)}


def spaced(count, offset=0.0):
    """`count` units ten seconds apart, each a second long, starting `offset` into its slot."""
    return [unit(i, i * 10.0 + offset) for i in range(count)]


def tree(tmp, runs, kind="gloss", tr="en"):
    """Write each run's units as job.10 (the newest) and other units as job.9, so a draw from job.9 (the greatest
    name, though not the greatest number) shows."""
    for run, sources in runs.items():
        for source, units in sources.items():
            for job, these in ((9, [dict(u, tr_text="old") for u in units]), (10, units)):
                folder = Path(tmp, run, f"job.{job}", source, "translations", f"{kind}-{tr}")
                folder.mkdir(parents=True, exist_ok=True)
                (folder / "units_merged.json").write_text(json.dumps(these))
    return Path(tmp)


def one_set(runs, n=30, part="tune"):
    return {"x": {"lang": "ja", "tr": "en", "kind": "gloss", "parts": {part: {"runs": runs, "n": n}}}}


class DrawTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)

    def drawn(self, runs, sets, seed=evalsets.SEED):
        root = tree(self.tmp.name, runs)
        with mock.patch.dict(evalsets.SETS, sets, clear=True):
            return d.draw("x", runs=root, seed=seed)

    def two_runs(self, seed=evalsets.SEED):
        runs = {"a": {"subtitles": spaced(100), "transcript": spaced(100, 0.5)},
                "b": {"subtitles": spaced(50), "transcript": spaced(50, 0.5)}}
        return self.drawn(runs, one_set(["a", "b"]), seed)

    def test_it_draws_from_the_newest_job_the_numbers_asked_split_between_sources(self):
        units = self.two_runs()["units"]
        count = lambda **k: sum(all(u[f] == v for f, v in k.items()) for u in units)
        self.assertEqual((count(run="a"), count(run="b")), (20, 10))
        self.assertEqual([count(run=r, source=s) for r in "ab" for s in ("subtitles", "transcript")], [10, 10, 5, 5])
        self.assertEqual({u["job"] for u in units}, {10})
        self.assertNotIn("old", {u["unit"]["tr_text"] for u in units})

    def test_no_two_units_of_a_run_overlap_in_time(self):
        overlapping = [unit(i, i * 3.0, i * 3.0 + 5.0) for i in range(60)]  # each overlaps its neighbours
        runs = {"a": {"subtitles": overlapping, "transcript": spaced(20, 0.5)}}
        units = self.drawn(runs, one_set(["a"], n=24))["units"]
        for i, u in enumerate(units):
            for v in units[i + 1:]:
                self.assertFalse(u["unit"]["start"] < v["unit"]["end"] and v["unit"]["start"] < u["unit"]["end"])
        self.assertTrue(units)

    def test_units_without_words_on_both_sides_or_with_only_unspoken_words_are_never_drawn(self):
        bad = []
        for i in range(30):
            u = unit(i, i * 10.0)
            if i % 3 == 0:
                u["src_words"] = []
            elif i % 3 == 1:
                u["tr_words"] = [word("", "-"), word("", "[door slams]")]
            bad.append(u)
        runs = {"a": {"subtitles": bad, "transcript": bad}}
        units = self.drawn(runs, one_set(["a"], n=30))["units"]
        self.assertTrue(units)
        self.assertEqual({u["unit_id"] % 3 for u in units}, {2})
        self.assertFalse(d.eligible(bad[0]) or d.eligible(bad[1]))

    def test_a_run_with_too_few_units_gives_what_it_has(self):
        runs = {"a": {"subtitles": spaced(19), "transcript": spaced(19, 0.5)}}
        units = self.drawn(runs, one_set(["a"], n=25))["units"]
        self.assertEqual(len(units), 19)

    def test_the_same_seed_draws_the_same_units_and_another_seed_others(self):
        picks = lambda drawn: [(u["run"], u["source"], u["unit_id"]) for u in drawn["units"]]
        self.assertEqual(picks(self.two_runs(1)), picks(self.two_runs(1)))
        self.assertNotEqual(picks(self.two_runs(1)), picks(self.two_runs(2)))
        self.assertEqual(self.two_runs(7)["seed"], 7)

    def test_ids_count_from_zero_and_each_unit_keeps_its_run_job_source_and_unit_id(self):
        runs = {"a": {"subtitles": spaced(100), "transcript": spaced(100, 0.5)},
                "b": {"subtitles": spaced(50), "transcript": spaced(50, 0.5)}}
        drawn = self.drawn(runs, one_set(["a", "b"]))
        self.assertEqual(drawn["set"], "x")
        self.assertEqual([u["id"] for u in drawn["units"]], list(range(30)))
        for u in drawn["units"]:
            self.assertEqual(u["part"], "tune")
            self.assertEqual(u["unit"], runs[u["run"]][u["source"]][u["unit_id"]])
        self.assertEqual([u["run"] for u in drawn["units"]], sorted(u["run"] for u in drawn["units"]))
        starts = [u["unit"]["start"] for u in drawn["units"] if u["run"] == "a"]
        self.assertEqual(starts, sorted(starts))

    def test_a_made_set_is_refused_until_its_units_are_made(self):
        with self.assertRaisesRegex(FileNotFoundError, "make ja-de-gloss"):
            d.draw("ja-de-gloss", runs=Path(self.tmp.name), scratch=Path(self.tmp.name))


class WhyTest(unittest.TestCase):
    def why(self, src, tr=("cat",), lang="ja"):
        return d.why(unit(0, 0.0, src=src, tr=tr), lang)

    def test_three_japanese_particles_or_two_chinese_pass_the_particle_test(self):
        # 私 は 学校 に 行く の: は, に and の are particles, three of them. Two (は, に) are too few in Japanese; in
        # Chinese 我 的 猫 了 has two (的, 了), enough; one (的) is not.
        self.assertEqual(self.why(("私", "は", "学校", "に", "行く", "の")), ["particles"])
        self.assertEqual(self.why(("私", "は", "学校", "に", "行く")), [])
        self.assertEqual(self.why(("から", "まで", "って")), ["particles"])
        self.assertEqual(self.why(("我", "的", "猫", "了"), lang="zh"), ["particles"])
        self.assertEqual(self.why(("我", "的", "猫"), lang="zh"), [])
        # a particle of the other language counts for nothing
        self.assertEqual(self.why(("は", "が", "を"), lang="zh"), [])

    def test_a_word_followed_by_a_form_of_suru_passes_the_tuple_test_in_japanese(self):
        # 勉強 then します: a word followed by a form of する. する first, with no word before it, is not; しまう starts
        # with し but is no form of する; in Chinese the test does not apply.
        self.assertEqual(self.why(("勉強", "します")), ["tuples"])
        self.assertEqual(self.why(("確認", "できない")), ["tuples"])
        self.assertEqual(self.why(("します", "猫")), [])
        self.assertEqual(self.why(("食べて", "しまう")), [])
        self.assertEqual(self.why(("勉強", "します"), lang="zh"), [])
        self.assertTrue(all(form.startswith(("し", "す", "さ", "でき")) for form in d.SURU))

    def test_a_word_of_four_han_characters_passes_the_tuple_test(self):
        # 情報処理: four Han characters. 情報: two. 取り扱い: four characters, but り and い are kana.
        self.assertEqual(self.why(("情報処理",)), ["tuples"])
        self.assertEqual(self.why(("人民共和国",), lang="zh"), ["tuples"])
        self.assertEqual(self.why(("情報",)), [])
        self.assertEqual(self.why(("取り扱い",)), [])

    def test_a_verb_followed_by_an_adverb_in_the_translation_passes_the_tuple_test(self):
        # "went out" and "Give it UP" hold a word then out, up; "outside" and "upbeat" are other words; "out" first
        # has no word before it.
        self.assertEqual(self.why(("猫",), tr=("He", "went", "out.")), ["tuples"])
        self.assertEqual(self.why(("猫",), tr=("Give", "it", "UP!")), ["tuples"])
        self.assertEqual(self.why(("猫",), tr=("It's", "outside,", "upbeat")), [])
        self.assertEqual(self.why(("猫",), tr=("Out!",)), [])

    def test_a_unit_can_pass_both_tests_or_neither(self):
        self.assertEqual(self.why(("勉強", "は", "が", "を", "します")), ["particles", "tuples"])
        self.assertEqual(self.why(("猫",), tr=("cat",)), [])


def hard_sets(n=10):
    """A base set "base" and its hard set "x" over run a, one part of n units."""
    parts = {"tune": {"runs": ["a"], "n": n}}
    base = {"lang": "ja", "tr": "en", "kind": "gloss", "parts": parts}
    return {"base": base, "x": base | {"base": "base", "hard": True, "parts": parts}}


def tested(i, start, test):
    """A unit passing one test: three particles, or a word followed by します."""
    src = ("私", "は", "が", "を") if test == "particles" else ("勉強", "します")
    return unit(i, start, src=src)


class HardDrawTest(unittest.TestCase):
    """Run a's subtitles: 60 units ten seconds apart, even ones passing particles and odd ones tuples; its transcript
    the same, half a second later (so each overlaps its subtitles twin). The base set holds subtitles units 0-19 of run
    a (the first 200 seconds) and, of another run, one unit at 300 seconds."""

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        root = Path(self.tmp.name)
        patch = mock.patch.object(evalsets, "EVAL", root / "eval")
        patch.start()
        self.addCleanup(patch.stop)
        self.subtitles = [tested(i, i * 10.0, ("particles", "tuples")[i % 2]) for i in range(60)]
        self.transcript = [tested(i, i * 10.0 + 0.5, ("particles", "tuples")[i % 2]) for i in range(60)]
        base = [{"id": i, "part": "tune", "run": "a", "job": 10, "source": "subtitles", "unit_id": i,
                 "unit": self.subtitles[i]} for i in range(20)]
        base.append({"id": 20, "part": "tune", "run": "b", "job": 3, "source": "subtitles", "unit_id": 0,
                     "unit": unit(0, 300.0)})
        evalsets.save("base", "units.json", {"set": "base", "seed": 1, "units": base})

    def drawn(self, sets=None, seed=evalsets.SEED, subtitles=None, transcript=None):
        runs = {"a": {"subtitles": self.subtitles if subtitles is None else subtitles,
                      "transcript": self.transcript if transcript is None else transcript}}
        root = tree(Path(self.tmp.name, "runs"), runs)
        with mock.patch.dict(evalsets.SETS, sets or hard_sets(), clear=True):
            return d.draw("x", runs=root, seed=seed)

    def test_half_is_drawn_by_each_test_each_unit_recording_its_test(self):
        # n 10: 5 by particles (half, rounded up), 5 by tuples; of 11, 6 and 5
        for n, split in ((10, (5, 5)), (11, (6, 5))):
            with self.subTest(n=n):
                units = self.drawn(hard_sets(n))["units"]
                self.assertEqual(tuple(sum(u["why"] == t for u in units) for t in ("particles", "tuples")), split)
                for u in units:
                    self.assertIn(u["why"], d.why(u["unit"], "ja"))

    def test_nothing_drawn_overlaps_the_base_sets_units_of_its_run_nor_another_drawn_unit(self):
        # the base holds run a's first 200 seconds: nothing drawn starts before 200 (a transcript unit at 190.5 to
        # 191.5 overlaps base unit 19's 190 to 191). Run b's unit at 300 seconds is another film: it doesn't stop
        # run a's unit 30 being drawn, which a draw of 40 of the 40 units free of the base must take.
        units = self.drawn(hard_sets(40))["units"]
        self.assertTrue(all(u["unit"]["start"] >= 200 for u in units))
        self.assertTrue({300.0, 300.5} & {u["unit"]["start"] for u in units})
        for i, u in enumerate(units):
            for v in units[i + 1:]:
                self.assertFalse(d.overlaps(u["unit"], v["unit"]))
        self.assertEqual(len(units), 40)

    def test_a_test_with_too_few_units_gives_its_shortfall_to_the_other(self):
        # only units 20 and 22 (subtitles) pass particles; of the 40 slots free of the base, those 2 are drawn by
        # particles and the other 8 of 10 by tuples. With only two tuple units, particles makes up the rest.
        plain = lambda u: dict(u, src_words=[word("猫")])
        few = [u if i in (20, 22) or i % 2 else plain(u) for i, u in enumerate(self.subtitles)]
        units = self.drawn(subtitles=few, transcript=[])["units"]
        self.assertEqual(sorted((u["why"], u["unit_id"]) for u in units if u["why"] == "particles"),
                         [("particles", 20), ("particles", 22)])
        self.assertEqual(sum(u["why"] == "tuples" for u in units), 8)
        tuples_few = [u if i % 2 == 0 or i in (21, 23) else plain(u) for i, u in enumerate(self.subtitles)]
        units = self.drawn(subtitles=tuples_few, transcript=[])["units"]
        self.assertEqual([sum(u["why"] == t for u in units) for t in ("particles", "tuples")], [8, 2])

    def test_the_same_seed_draws_the_same_units_and_another_seed_others(self):
        picks = lambda drawn: [(u["source"], u["unit_id"], u["why"]) for u in drawn["units"]]
        self.assertEqual(picks(self.drawn(seed=1)), picks(self.drawn(seed=1)))
        self.assertNotEqual(picks(self.drawn(seed=1)), picks(self.drawn(seed=2)))

    def test_both_sources_are_drawn_and_units_are_listed_by_start(self):
        units = self.drawn(hard_sets(20))["units"]
        self.assertEqual({u["source"] for u in units}, set(d.SOURCES))
        self.assertEqual([u["id"] for u in units], list(range(20)))
        starts = [u["unit"]["start"] for u in units]
        self.assertEqual(starts, sorted(starts))


class SheetTest(unittest.TestCase):
    def drawn(self, *units, part="tune"):
        return {"set": "x", "seed": 1, "units": [{"id": i, "part": part, "run": "a", "job": 2, "source": "subtitles",
                                                  "unit_id": i, "unit": u} for i, u in enumerate(units)]}

    def test_a_sheet_has_the_texts_and_numbered_words_and_nothing_else(self):
        u = unit(0, 1.0, src=("いい", "から"), tr=("It's", "fine"))
        u["tr_words"][1]["surface"] = "fine,"
        sheet = d.sheet(self.drawn(u))
        self.assertEqual(sheet, [{"id": 0, "src_text": "いいから", "tr_text": "It's fine", "src": ["0: いい", "1: から"],
                                  "tr": ["0: It's", "1: fine"]}])
        text = json.dumps(sheet)
        for absent in ("allowed", "start", "end", "unit_id", "run"):
            self.assertNotIn(absent, text)

    def test_an_unspoken_word_is_numbered_and_marked(self):
        u = unit(0, 1.0)
        u["tr_words"] = [{"surface": "-", "core": ""}, {"surface": "Go!", "core": "Go"}]
        self.assertEqual(d.sheet(self.drawn(u))[0]["tr"], ["0: - (not spoken)", "1: Go"])

    def test_a_sheet_of_one_part_holds_only_that_part(self):
        drawn = self.drawn(unit(0, 1.0), unit(1, 2.0))
        drawn["units"][1]["part"] = "unseen"
        self.assertEqual([s["id"] for s in d.sheet(drawn, "unseen")], [1])
        self.assertEqual([s["id"] for s in d.sheet(drawn)], [0, 1])


def sized(i, start, src, tr):
    """A unit of `src` source words and `tr` translated ones."""
    return unit(i, start, src=[f"s{k}" for k in range(src)], tr=[f"t{k}" for k in range(tr)])


def matrix(u, value):
    return [[value] * len(u["src_words"]) for _ in u["tr_words"]]


def stored_scores(root, runs, costs, kind="gloss", tr="en"):
    """Beside each run's units (tree's job.9 and job.10), the influence file a job writes, each matrix filled with a
    value naming its job, source and unit, and its cost file (job.10's from costs[(run, source)], job.9's 99)."""
    for run, sources in runs.items():
        for source, units in sources.items():
            for job in (9, 10):
                folder = Path(root, run, f"job.{job}", source, "translations", f"{kind}-{tr}")
                stored = {str(u["id"]): matrix(u, value(job, source, u["id"])) for u in units}
                (folder / "influence_jev_ctx_srconly_aligned.json").write_text(json.dumps(stored))
                cost = costs[(run, source)] if job == 10 else 99
                (folder / "influence_jev_ctx_srconly_aligned.cost.json").write_text(json.dumps({"cost": cost}))


def value(job, source, unit_id):
    return job + (0.5 if source == "transcript" else 0) + unit_id / 1000


def drawn_from(entries):
    """A units.json of (run, job, source, unit) entries, ids counting from zero."""
    return {"set": "x", "seed": 1, "units": [{"id": i, "part": "tune", "run": run, "job": job, "source": source,
                                              "unit_id": u["id"], "unit": u}
                                             for i, (run, job, source, u) in enumerate(entries)]}


class BaselineTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        sets = mock.patch.dict(evalsets.SETS, one_set(["a", "b"]), clear=True)
        sets.start()
        self.addCleanup(sets.stop)

    def copied(self, runs, costs, entries):
        root = tree(self.tmp.name, runs)
        stored_scores(root, runs, costs)
        return g.copied("x", drawn_from(entries), runs=root)

    def test_each_unit_gets_the_matrix_stored_under_its_unit_id_in_its_own_job_and_source(self):
        runs = {r: {"subtitles": spaced(5), "transcript": spaced(5, 0.5)} for r in "ab"}
        entries = [("a", 10, "subtitles", runs["a"]["subtitles"][3]),
                   ("a", 10, "transcript", runs["a"]["transcript"][3]),
                   ("b", 10, "transcript", runs["b"]["transcript"][1]),
                   ("a", 9, "subtitles", runs["a"]["subtitles"][2])]
        costs = {(r, s): 0.1 for r in "ab" for s in d.SOURCES}
        scores = self.copied(runs, costs, entries)
        self.assertEqual(scores["method"], "jev ctx_srconly_aligned")
        self.assertEqual(list(scores["scores"]), ["0", "1", "2", "3"])
        expected = [value(10, "subtitles", 3), value(10, "transcript", 3), value(10, "transcript", 1),
                    value(9, "subtitles", 2)]
        self.assertEqual([scores["scores"][str(i)] for i in range(4)], [[[v]] for v in expected])

    def test_cost_is_each_jobs_cost_by_the_share_of_its_pairs_drawn(self):
        subtitles = [sized(i, i * 10.0, 10, 10) for i in range(3)]          # 300 pairs, cost 0.30
        transcript = [sized(0, 0.5, 4, 5), sized(1, 10.5, 2, 10), sized(2, 20.5, 0, 3)]  # 40 pairs, cost 0.08
        runs = {"a": {"subtitles": subtitles, "transcript": transcript}}
        entries = [("a", 10, "subtitles", subtitles[1]), ("a", 10, "transcript", transcript[1])]
        scores = self.copied(runs, {("a", "subtitles"): 0.30, ("a", "transcript"): 0.08}, entries)
        self.assertAlmostEqual(scores["cost"], 0.30 * 100 / 300 + 0.08 * 20 / 40)

    def test_a_matrix_whose_shape_is_not_the_units_is_refused(self):
        units = [sized(0, 0.0, 2, 3)]
        runs = {"a": {"subtitles": units, "transcript": spaced(1, 0.5)}}
        root = tree(self.tmp.name, runs)
        stored_scores(root, runs, {("a", s): 0.1 for s in d.SOURCES})
        folder = Path(root, "a", "job.10", "subtitles", "translations", "gloss-en")
        (folder / "influence_jev_ctx_srconly_aligned.json").write_text(json.dumps({"0": [[0.5, 0.5]] * 2}))
        with self.assertRaisesRegex(ValueError, "unit 0"):
            g.copied("x", drawn_from([("a", 10, "subtitles", units[0])]), runs=root)

    def test_asking_jev_scores_each_unit_in_the_sets_translation_and_costs_what_the_client_says(self):
        units = drawn_from([("gits", 0, "subtitles", sized(4, 0.0, 2, 3)),
                            ("gits", 0, "transcript", sized(4, 0.5, 1, 1))])
        jev = mock.MagicMock(cost_all=0.012, cost=0.004, close=mock.AsyncMock())

        async def score_units(client, bare, lang, mode, tr=None):
            self.assertIs(client, jev)
            self.assertEqual((lang.code, mode, tr.code), ("ja", "ctx_srconly_aligned", "de"))
            self.assertEqual(bare, [u["unit"] for u in units["units"]])
            return [matrix(u, 0.25) for u in bare]

        with mock.patch.dict(evalsets.SETS, {"x": evalsets._made("de")}), \
                mock.patch.object(g, "Jev", return_value=jev), mock.patch.object(g, "score_units", score_units):
            scores = g.asked("x", units)
        self.assertEqual(scores, {"method": "jev ctx_srconly_aligned", "cost": 0.012,
                                  "scores": {"0": [[0.25] * 2] * 3, "1": [[0.25]]}})
        jev.close.assert_awaited_once()

    def test_asking_jev_in_a_mode_scores_in_that_mode_and_names_it_as_the_method(self):
        units = drawn_from([("gits", 0, "subtitles", sized(4, 0.0, 2, 3))])
        jev = mock.MagicMock(cost_all=0.002, close=mock.AsyncMock())
        modes = []

        async def score_units(client, bare, lang, mode, tr=None):
            modes.append(mode)
            return [matrix(u, 0.5) for u in bare]

        with mock.patch.dict(evalsets.SETS, {"x": evalsets._made("de")}), \
                mock.patch.object(g, "Jev", return_value=jev), mock.patch.object(g, "score_units", score_units):
            scores = g.asked("x", units, mode="num_short")
        self.assertEqual(modes, ["num_short"])
        self.assertEqual(scores, {"method": "jev num_short", "cost": 0.002, "scores": {"0": [[0.5] * 2] * 3}})

    def test_asking_jev_in_a_claims_mode_keeps_the_groups_under_the_sets_ids(self):
        # units 0 and 2 come from different runs yet have the same unit id, 4; unit 1 has no groups
        units = drawn_from([("gits", 0, "subtitles", sized(4, 0.0, 2, 3)),
                            ("gits", 0, "transcript", sized(5, 0.5, 1, 1)),
                            ("hanamaru", 0, "subtitles", sized(4, 0.0, 2, 2))])
        jev = mock.MagicMock(cost_all=0.007, close=mock.AsyncMock())
        made = {0: [[[0, 1], [2]]], 2: [[[1], [0, 1]]]}  # by the position of each unit, as asked

        async def score_units_grouped(client, bare, lang, mode, tr=None):
            self.assertEqual((lang.code, mode, tr.code), ("ja", "ctx_claims", "de"))
            self.assertEqual([{k: v for k, v in u.items() if k != "id"} for u in bare],
                             [{k: v for k, v in u["unit"].items() if k != "id"} for u in units["units"]])
            return ([matrix(u, 0.5) for u in bare],
                    {u["id"]: made[k] for k, u in enumerate(bare) if k in made})

        def score_units(*args, **kwargs):
            raise AssertionError("a claims mode is asked for its groups")

        with mock.patch.dict(evalsets.SETS, {"x": evalsets._made("de")}), \
                mock.patch.object(g, "Jev", return_value=jev), mock.patch.object(g, "score_units", score_units), \
                mock.patch.object(g, "score_units_grouped", score_units_grouped):
            scores = g.asked("x", units, mode="ctx_claims")
        self.assertEqual(scores, {"method": "jev ctx_claims", "cost": 0.007,
                                  "scores": {"0": [[0.5] * 2] * 3, "1": [[0.5]], "2": [[0.5] * 2] * 2},
                                  "groups": {"0": made[0], "2": made[2]}})
        jev.close.assert_awaited_once()

    def test_a_claims_mode_whose_units_have_no_groups_keeps_an_empty_groups_and_a_pair_mode_none(self):
        units = drawn_from([("gits", 0, "subtitles", sized(4, 0.0, 2, 3))])
        jev = mock.MagicMock(cost_all=0.001, close=mock.AsyncMock())

        async def score_units_grouped(client, bare, lang, mode, tr=None):
            return [matrix(u, 0.5) for u in bare], {}

        async def score_units(client, bare, lang, mode, tr=None):
            return [matrix(u, 0.5) for u in bare]

        with mock.patch.dict(evalsets.SETS, {"x": evalsets._made("de")}), \
                mock.patch.object(g, "Jev", return_value=jev), mock.patch.object(g, "score_units", score_units), \
                mock.patch.object(g, "score_units_grouped", score_units_grouped):
            self.assertEqual(g.asked("x", units, mode="num_claims")["groups"], {})
            self.assertNotIn("groups", g.asked("x", units, mode="ctx_srconly_aligned"))
            self.assertNotIn("groups", g.asked("x", units, mode="num"))


class AskTest(unittest.TestCase):
    """The ask command, with eval/ in a temporary folder holding two made sets' units (x and y) and asked replaced by
    one that reports $0.003 spent."""

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name, "eval")
        self.asks = []

        def asked(name, units, spend=lambda usd: None, mode=g.STORED):
            self.asks.append((name, units, mode))
            spend(0.001)
            spend(0.002)
            return {"method": f"jev {mode}", "cost": 0.012, "scores": {str(u["id"]): [[0.25]] for u in units["units"]}}

        patches = [mock.patch.object(evalsets, "EVAL", self.root), mock.patch.object(cli, "EVAL", self.root),
                   mock.patch.dict(evalsets.SETS, {"x": evalsets._made("de"), "y": evalsets._made("es")}),
                   mock.patch.object(cli, "asked", asked)]
        for p in patches:
            p.start()
            self.addCleanup(p.stop)
        self.units = drawn_from([("gits", 0, "subtitles", sized(0, 0.0, 1, 1)),
                                 ("gits", 0, "subtitles", sized(1, 10.0, 1, 1))])
        evalsets.save("x", "units.json", self.units)
        evalsets.save("y", "units.json", drawn_from([("gits", 0, "transcript", sized(0, 0.0, 1, 1))]))

    def ask(self, *argv, sets=("x",)):
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            cli.main(["ask", *sets, *argv])
        return out.getvalue()

    def files(self):
        return sorted(p.relative_to(self.root).as_posix() for p in self.root.rglob("*"))

    def test_asking_in_a_mode_writes_the_sets_scores_under_the_modes_name_and_says_what_was_spent(self):
        printed = self.ask("--mode=ctx_claims")
        path = self.root / "x" / "ctx_claims.json"
        self.assertEqual(self.asks, [("x", self.units, "ctx_claims")])
        self.assertEqual(json.loads(path.read_text()),
                         {"method": "jev ctx_claims", "cost": 0.012, "scores": {"0": [[0.25]], "1": [[0.25]]}})
        self.assertFalse((self.root / "x" / "jev.json").exists())
        self.assertEqual(printed, f"x: 2 units, cost $0.0120, $0.0030 newly spent -> {path}\n")

    def test_asking_without_a_mode_asks_in_the_influence_stages_default(self):
        self.ask()
        self.assertEqual([mode for _, _, mode in self.asks], [influence.DEFAULT_MODE])
        self.assertTrue((self.root / "x" / f"{influence.DEFAULT_MODE}.json").exists())

    def test_each_set_is_asked_and_its_line_printed_in_the_order_given(self):
        printed = self.ask("--mode=num", sets=("y", "x")).splitlines()
        self.assertEqual([name for name, _, _ in self.asks], ["y", "x"])
        self.assertEqual([line.split(":")[0] for line in printed], ["y", "x"])
        self.assertTrue(printed[0].startswith("y: 1 units,") and printed[1].startswith("x: 2 units,"))

    def test_a_mode_of_the_influence_stages_is_asked_in_and_written_under_its_name(self):
        for mode in ("ctx_claims", "ctx_srconly_aligned", "num"):
            with self.subTest(mode=mode):
                self.asks.clear()
                self.ask(f"--mode={mode}")
                self.assertEqual([m for _, _, m in self.asks], [mode])
                self.assertTrue((self.root / "x" / f"{mode}.json").exists())

    def test_a_mode_that_is_not_a_mode_of_the_influence_stages_is_refused_before_anything_is_asked(self):
        before = self.files()
        for mode in ("ctx_a/../jev", "ctx_claimz", "ctx_claims_claims", "jev", ""):
            with self.subTest(mode=mode):
                with self.assertRaisesRegex(SystemExit, f"^{re.escape(repr(mode))} is not a mode: a mode is one of "
                                                        "ctx, num, prefix, then any of the flags short, "):
                    self.ask(f"--mode={mode}")
                self.assertEqual(self.asks, [])
                self.assertEqual(self.files(), before)

    def test_a_set_that_cannot_be_asked_about_says_what_went_wrong_in_a_line(self):
        (self.root / "x" / "units.json").unlink()
        with self.assertRaisesRegex(SystemExit, "^x: .*units.json"):
            self.ask()


class MadeTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.runs, self.scratch = Path(self.tmp.name, "runs"), Path(self.tmp.name, "scratch")
        for job in (9, 10):
            for source in d.SOURCES:
                folder = self.runs / "gits-s01e02-ja" / f"job.{job}" / source / "translations"
                folder.mkdir(parents=True)
                (folder / "src.srt").write_text(f"src {source} {job}")
                (folder / "src_aligned.json").write_text(json.dumps({"job": job, "source": source}))

    def test_a_made_set_is_glossed_into_its_language_and_paired_as_a_gloss_for_each_source(self):
        glossed, paired = [], []

        async def gloss_srt(folder, lang, progress=None, target="en", spend=None):
            glossed.append((folder, lang.code, target, (folder / "src.srt").read_text()))
            (folder / "gloss.srt").write_text(f"gloss of {(folder / 'src.srt').read_text()}")
            return 0.01

        def pair_section(folder, lang, aligned_name="src_aligned.json", tr=None, choose=False, gloss=False):
            paired.append((folder, lang.code, tr.code, choose, gloss, (folder / "tr.srt").read_text(),
                           json.loads((folder / aligned_name).read_text())))
            units = [{"start": 0.0, "id": 7}, {"start": 1.0}]
            (folder / "units.json").write_text(json.dumps(units))
            return units

        with mock.patch.object(g, "gloss_srt", gloss_srt), mock.patch.object(g, "pair_section", pair_section):
            spent = g.make("ja-de-gloss", runs=self.runs, scratch=self.scratch)
        self.assertAlmostEqual(spent, 0.02)
        where = {s: self.scratch / "ja-de-gloss" / s for s in d.SOURCES}
        self.assertEqual(glossed, [(where[s], "ja", "de", f"src {s} 10") for s in d.SOURCES])
        self.assertEqual(paired, [(where[s], "ja", "de", False, True, f"gloss of src {s} 10", {"job": 10, "source": s})
                                  for s in d.SOURCES])
        for s in d.SOURCES:
            self.assertEqual(json.loads((where[s] / "units.json").read_text()),
                             [{"start": 0.0, "id": 7}, {"start": 1.0, "id": 1}])

    def test_a_set_drawn_from_stored_runs_is_not_made(self):
        with self.assertRaisesRegex(ValueError, "ja-en-gloss"):
            g.make("ja-en-gloss", runs=self.runs, scratch=self.scratch)

    def test_the_command_refuses_a_set_already_drawn_unless_again_and_says_what_went_wrong_in_a_line(self):
        root, made = Path(self.tmp.name, "eval"), mock.MagicMock(return_value=0.0)
        with mock.patch.object(evalsets, "EVAL", root), mock.patch.object(cli, "EVAL", root), \
                mock.patch.object(cli, "make", made), contextlib.redirect_stdout(io.StringIO()):
            evalsets.save("ja-de-gloss", "units.json", {"set": "ja-de-gloss", "seed": 1, "units": []})
            with self.assertRaisesRegex(SystemExit, "^ja-de-gloss already drawn: --again makes"):
                cli.main(["make", "ja-de-gloss", "ja-es-gloss"])
            made.assert_not_called()
            cli.main(["make", "ja-de-gloss", "--again"])
            made.assert_called_once_with("ja-de-gloss")
            made.side_effect = OSError("no src.srt")
            with self.assertRaisesRegex(SystemExit, "^ja-es-gloss: no src.srt$"):
                cli.main(["make", "ja-es-gloss"])

    def test_draw_reads_a_made_sets_units_from_the_scratch_folder(self):
        for source, offset in (("subtitles", 0.0), ("transcript", 0.5)):
            folder = self.scratch / "ja-de-gloss" / source
            folder.mkdir(parents=True)
            (folder / "units.json").write_text(json.dumps(spaced(40, offset)))
        drawn = d.draw("ja-de-gloss", runs=self.runs, scratch=self.scratch)
        units = drawn["units"]
        self.assertEqual(len(units), 30)
        self.assertEqual({(u["part"], u["run"], u["job"]) for u in units}, {("check", "gits-s01e02-ja", 0)})
        self.assertEqual([sum(u["source"] == s for u in units) for s in d.SOURCES], [15, 15])
        for u in units:
            self.assertEqual(u["unit"], spaced(40, 0.0 if u["source"] == "subtitles" else 0.5)[u["unit_id"]])


class SetsTest(unittest.TestCase):
    def test_every_set_names_languages_the_pipeline_knows(self):
        self.assertEqual(len(evalsets.SETS), 12)
        for name, s in evalsets.SETS.items():
            with self.subTest(set=name):
                langs.get(s["lang"])
                langs.translation(s["tr"])

    def test_main_sets_have_tune_60_and_unseen_40_and_small_sets_check_30(self):
        for name, s in evalsets.SETS.items():
            sizes = {part: p["n"] for part, p in s["parts"].items()}
            with self.subTest(set=name):
                if s.get("hard"):
                    self.assertEqual(sizes, {"tune": 36, "unseen": 24})
                elif name.startswith(("ja-en", "zh-en")):
                    self.assertEqual(sizes, {"tune": 60, "unseen": 40})
                else:
                    self.assertEqual(sizes, {"check": 30})

    def test_each_hard_set_is_its_main_sets_languages_and_runs_marked_hard(self):
        for main in ("ja-en-gloss", "ja-en-supplied", "zh-en-gloss", "zh-en-supplied"):
            hard, base = evalsets.SETS[f"{main}-x"], evalsets.SETS[main]
            with self.subTest(set=main):
                self.assertEqual((hard["base"], hard["hard"]), (main, True))
                self.assertEqual({k: hard[k] for k in ("lang", "tr", "kind")},
                                 {k: base[k] for k in ("lang", "tr", "kind")})
                self.assertEqual({part: p["runs"] for part, p in hard["parts"].items()},
                                 {part: p["runs"] for part, p in base["parts"].items()})

    def test_a_unit_speaks_its_translated_words_with_a_core(self):
        self.assertEqual(evalsets.spoken({"tr_words": [word("", "-"), word("Go"), word("", "[bang]")]}), [1])

    def test_the_sets_folder_is_the_repositorys_eval_wherever_the_command_is_run_from(self):
        root = Path(__file__).resolve().parent.parent
        self.assertEqual(evalsets.EVAL, root / "eval")
        with tempfile.TemporaryDirectory() as tmp, contextlib.chdir(tmp):
            self.assertTrue((evalsets.EVAL / "GUIDELINES.md").exists())

    def test_a_set_file_saves_and_loads(self):
        with tempfile.TemporaryDirectory() as tmp, mock.patch.object(evalsets, "EVAL", Path(tmp)):
            evalsets.save("x", "units.json", {"猫": 1})
            self.assertEqual(evalsets.load("x", "units.json"), {"猫": 1})
            self.assertIn("猫", Path(tmp, "x", "units.json").read_text())


if __name__ == "__main__":
    unittest.main()
