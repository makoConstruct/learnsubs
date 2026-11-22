"""evalsets.links: checking a pass, the differences between two passes, settling them into the final links."""
import contextlib
import io
import json
import tempfile
import unittest
from pathlib import Path
from unittest import mock

from learnsubs import evalsets
from learnsubs.evalsets import __main__ as cli
from learnsubs.evalsets import links as L


def word(core, surface=None):
    return {"surface": core if surface is None else surface, "core": core}


def drawn(*units):
    """A units.json holding the given inner units, numbered from 0."""
    return {"set": "x", "seed": 1, "units": [{"id": i, "part": "tune", "run": "a", "job": 2, "source": "subtitles",
                                              "unit_id": i, "unit": u} for i, u in enumerate(units)]}


def unit(src=("我", "昨天", "没", "去", "学校"), tr=("I", "skipped", "school", "yesterday")):
    return {"src_words": [word(w) for w in src], "tr_words": [word(w) for w in tr]}


def entry(sure=(), possible=()):
    return {"sure": list(sure), "possible": list(possible)}


def annotation(links, unsure=None, src_gloss=("I", "yesterday", "not", "go", "school"), tr_gloss=None):
    return {"unsure": unsure, "src_gloss": list(src_gloss), "tr_gloss": tr_gloss, "links": links}


SKIPPED = [entry([0]), entry([2, 3]), entry([4]), entry([1])]


def passed(annotator="a", **units):
    """A pass holding annotations by unit id (keyword u0, u1, ...)."""
    return {"annotator": annotator, "units": {k[1:]: v for k, v in units.items()}}


class CheckTest(unittest.TestCase):
    def test_a_sound_pass_has_no_problems(self):
        units = drawn(unit(), unit())
        self.assertEqual(L.check(units, passed(u0=annotation(SKIPPED), u1=annotation(SKIPPED)), "en"), [])
        self.assertEqual(L.check(units, passed(u1=annotation(SKIPPED)), "en", ids={1}), [])

    def test_it_names_a_missing_unit_a_wrong_number_of_words_and_an_index_out_of_range(self):
        units = drawn(unit(), unit(), unit())
        problems = L.check(units, passed(u0=annotation(SKIPPED[:3]),
                                         u1=annotation([entry([0]), entry([2, 5]), entry([4]), entry([1])])), "en")
        self.assertEqual(len(problems), 3, problems)
        self.assertTrue(any("unit 2" in p and "missing" in p for p in problems), problems)
        self.assertTrue(any("unit 0" in p and "3 links" in p and "4 translated words" in p for p in problems), problems)
        self.assertTrue(any("unit 1" in p and "word 1" in p and "5" in p for p in problems), problems)
        self.assertTrue(any("unit 7" in p for p in L.check(units, passed(u7=annotation(SKIPPED)), "en", ids=set())))

    def test_a_word_cannot_be_sure_and_possible_to_the_same_source(self):
        links = [entry([0], [0, 1]), entry([2, 3]), entry([4]), entry([1])]
        problems = L.check(drawn(unit()), passed(u0=annotation(links)), "en")
        self.assertEqual(len(problems), 1, problems)
        self.assertIn("unit 0 word 0", problems[0])
        self.assertIn("0", problems[0])

    def test_an_unspoken_word_may_not_be_linked(self):
        u = unit(tr=("-", "I", "skipped", "school", "yesterday"))
        u["tr_words"][0]["core"] = ""
        self.assertEqual(L.check(drawn(u), passed(u0=annotation([entry()] + SKIPPED)), "en"), [])
        problems = L.check(drawn(u), passed(u0=annotation([entry([], [0])] + SKIPPED)), "en")
        self.assertEqual(len(problems), 1, problems)
        self.assertIn("unit 0 word 0", problems[0])
        self.assertIn("not spoken", problems[0])

    def test_glosses_are_required_one_a_spoken_word_and_one_a_translated_word_when_the_translation_is_not_english(self):
        units = drawn(unit())
        self.assertIn("src_gloss", " ".join(L.check(units, passed(u0=annotation(SKIPPED, src_gloss=["I"])), "en")))
        self.assertIn("src_gloss", " ".join(L.check(units, passed(u0=annotation(
            SKIPPED, src_gloss=["I", "", "not", "go", "school"])), "en")))
        self.assertIn("tr_gloss", " ".join(L.check(units, passed(u0=annotation(SKIPPED)), "de")))
        self.assertIn("tr_gloss", " ".join(L.check(units, passed(u0=annotation(SKIPPED, tr_gloss=["I"] * 4)), "en")))
        u = unit(tr=("-", "Ich", "schwänzte", "Schule"))
        u["tr_words"][0]["core"] = ""
        glossed = annotation([entry(), entry([0]), entry([2, 3]), entry([4])], tr_gloss=["", "I", "skipped", "school"])
        self.assertEqual(L.check(drawn(u), passed(u0=glossed), "de"), [])
        glossed["tr_gloss"][1] = ""
        self.assertIn("tr_gloss", " ".join(L.check(drawn(u), passed(u0=glossed), "de")))

    def test_an_unsure_unit_needs_a_reason_and_may_leave_its_links_empty(self):
        units = drawn(unit())
        empty = [entry()] * 4
        self.assertEqual(L.check(units, passed(u0=annotation(empty, unsure="slang I can't read")), "en"), [])
        self.assertEqual(L.check(units, passed(u0=annotation(SKIPPED, unsure="pun")), "en"), [])
        for flag in ("", True, "  "):
            with self.subTest(unsure=flag):
                self.assertIn("unsure", " ".join(L.check(units, passed(u0=annotation(SKIPPED, unsure=flag)), "en")))
        self.assertIn("unsure", " ".join(L.check(units, passed(u0=annotation(empty)), "en")))


class DifferencesTest(unittest.TestCase):
    def test_same_links_in_another_order_are_no_difference(self):
        a = passed("a", u0=annotation([entry([0]), entry([3, 2], [1, 4]), entry([4]), entry([1])]))
        b = passed("b", u0=annotation([entry([0]), entry([2, 3], [4, 1]), entry([4]), entry([1])]))
        self.assertEqual(L.differences(a, b), [])

    def test_sure_against_possible_and_link_against_none_are_differences(self):
        a = passed("a", u0=annotation([entry([0]), entry([2, 3]), entry([4]), entry([1])]))
        b = passed("b", u0=annotation([entry([], [0]), entry([2, 3]), entry(), entry([1])]))
        self.assertEqual(L.differences(a, b), [
            {"id": 0, "word": 0, "a": entry([0]), "b": entry([], [0])},
            {"id": 0, "word": 2, "a": entry([4]), "b": entry()},
        ])

    def test_a_unit_either_pass_flags_unsure_is_listed_once(self):
        a = passed("a", u0=annotation(SKIPPED, unsure="pun"), u1=annotation(SKIPPED, unsure="slang"),
                   u2=annotation(SKIPPED))
        b = passed("b", u0=annotation(SKIPPED), u1=annotation(SKIPPED, unsure="slang"), u2=annotation(SKIPPED))
        self.assertEqual(L.differences(a, b), [{"id": 0, "unsure": {"a": "pun", "b": None}},
                                               {"id": 1, "unsure": {"a": "slang", "b": "slang"}}])


class SettleTest(unittest.TestCase):
    def passes(self):
        a = passed("a", u0=annotation([entry([0]), entry([2, 3]), entry([4]), entry([1])]),
                   u1=annotation(SKIPPED, unsure="pun"))
        b = passed("b", u0=annotation([entry([], [0]), entry([3, 2]), entry(), entry([1])],
                                      src_gloss=["me", "yesterday", "not", "go", "school"]),
                   u1=annotation(SKIPPED))
        return a, b

    def test_agreement_is_kept_and_a_decision_fills_each_difference(self):
        decisions = {"0": {"links": {"0": entry([], [0]), "2": entry([4])}}, "1": {"unsure": None}}
        settled = L.settle(*self.passes(), decisions)
        self.assertEqual(settled["units"]["0"]["links"], [entry([], [0]), entry([2, 3]), entry([4]), entry([1])])
        self.assertEqual(settled["units"]["0"]["src_gloss"], ["I", "yesterday", "not", "go", "school"])
        self.assertIsNone(settled["units"]["1"]["unsure"])
        self.assertEqual(settled["units"]["1"]["links"], SKIPPED)

    def test_a_difference_without_a_decision_is_refused_by_name(self):
        with self.assertRaises(ValueError) as refused:
            L.settle(*self.passes(), {"0": {"links": {"0": entry([0])}}})
        self.assertIn("unit 0 word 2", str(refused.exception))
        self.assertIn("unit 1 unsure", str(refused.exception))
        self.assertNotIn("word 0", str(refused.exception))
        decided = {"0": {"links": {"0": entry([0]), "1": entry([2]), "2": entry()}}, "1": {"unsure": None}}
        with self.assertRaisesRegex(ValueError, "unit 0 word 1"):
            L.settle(*self.passes(), decided)

    def test_a_decision_that_answers_no_difference_is_refused_by_name(self):
        decided = {"0": {"links": {"0": entry([0]), "2": entry(), "3": entry([1])}}, "1": {"unsure": None},
                   "5": {"unsure": "pun"}}
        with self.assertRaises(ValueError) as refused:
            L.settle(*self.passes(), decided)
        self.assertIn("unit 0 word 3", str(refused.exception))
        self.assertIn("unit 5 unsure", str(refused.exception))
        self.assertNotIn("no decision", str(refused.exception))

    def test_a_malformed_decision_is_refused_by_name(self):
        for bad in ([0], {"sure": [0]}, {"sure": 0, "possible": []}, {"sure": ["0"], "possible": []}, None):
            with self.subTest(decision=bad), self.assertRaisesRegex(ValueError, "unit 0 word 0"):
                L.settle(*self.passes(), {"0": {"links": {"0": bad, "2": entry()}}, "1": {"unsure": None}})
        for bad in ([], {"links": [entry()]}):
            with self.subTest(decision=bad), self.assertRaisesRegex(ValueError, "unit 0"):
                L.settle(*self.passes(), {"0": bad, "1": {"unsure": None}})

    def test_the_result_passes_check_and_is_marked_settled(self):
        decisions = {"0": {"links": {"0": entry([0]), "2": entry()}}, "1": {"unsure": "a pun on 学校"}}
        settled = L.settle(*self.passes(), decisions)
        self.assertEqual(settled["annotator"], "settled")
        self.assertEqual(L.check(drawn(unit(), unit()), settled, "en"), [])
        self.assertEqual(settled["units"]["1"]["unsure"], "a pun on 学校")


class CommandTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        for p in (mock.patch.object(evalsets, "EVAL", self.root), mock.patch.object(cli, "EVAL", self.root),
                  mock.patch.object(cli, "SCRATCH", self.root / "scratch"),
                  mock.patch.dict(evalsets.SETS, {"toy": {"lang": "zh", "tr": "en", "kind": "gloss", "parts": {}}})):
            p.start()
            self.addCleanup(p.stop)
        u = unit(tr=("-", "I", "skipped", "school", "yesterday"))
        u["tr_words"][0]["core"] = ""
        u |= {"src_text": "我昨天没去学校", "tr_text": "- I skipped school yesterday"}
        evalsets.save("toy", "units.json", drawn(u))

    def test_import_refuses_a_file_that_is_not_a_chunk_of_a_pass(self):
        for content in ([{"id": 0}], {"annotator": "a"}):
            with self.subTest(content=content):
                path = self.root / "chunk.json"
                path.write_text(json.dumps(content))
                with self.assertRaisesRegex(SystemExit, "chunk.json: no units"):
                    cli.main(["import", "toy", "a", str(path)])

    def test_compare_counts_spoken_translated_words_only(self):
        evalsets.save("toy", "passes/a.json", passed("a", u0=annotation([entry()] + SKIPPED)))
        evalsets.save("toy", "passes/b.json", passed("b", u0=annotation([entry(), entry([1])] + SKIPPED[1:])))
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            cli.main(["compare", "toy"])
        self.assertIn("1 of 4 translated words differ", out.getvalue())


class PartlyAnnotatedTest(unittest.TestCase):
    """A set of three units whose passes both hold units 0 and 1 only; they differ on unit 1's school."""

    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        for p in (mock.patch.object(evalsets, "EVAL", self.root), mock.patch.object(cli, "EVAL", self.root),
                  mock.patch.object(cli, "SCRATCH", self.root / "scratch"),
                  mock.patch.dict(evalsets.SETS, {"toy": {"lang": "zh", "tr": "en", "kind": "gloss", "parts": {}}})):
            p.start()
            self.addCleanup(p.stop)
        u = unit() | {"src_text": "我昨天没去学校", "tr_text": "I skipped school yesterday"}
        evalsets.save("toy", "units.json", drawn(u, u, u))
        evalsets.save("toy", "passes/a.json", passed("a", u0=annotation(SKIPPED), u1=annotation(SKIPPED)))
        evalsets.save("toy", "passes/b.json", passed("b", u0=annotation(SKIPPED), u1=annotation(
            [entry([0]), entry([2, 3]), entry([4], [3]), entry([1])])))

    def run_command(self, *argv):
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            cli.main(list(argv))
        return out.getvalue()

    def test_compare_lists_differences_among_the_units_both_passes_hold(self):
        out = self.run_command("compare", "toy")
        found = json.loads((self.root / "scratch" / "toy.differences.json").read_text())
        self.assertEqual([(d["id"], d["word"]) for d in found], [(1, 2)])
        self.assertIn("1 of 8 translated words differ", out)
        self.assertIn("2 of the set's 3 units", out)

    def test_settle_writes_exactly_the_units_both_passes_hold(self):
        decisions = self.root / "decisions.json"
        decisions.write_text(json.dumps({"1": {"links": {"2": entry([4])}}}))
        out = self.run_command("settle", "toy", str(decisions))
        settled = evalsets.load("toy", "links.json")
        self.assertEqual(set(settled["units"]), {"0", "1"})
        self.assertEqual(L.check(evalsets.load("toy", "units.json"), settled, "en", ids={0, 1}), [])
        self.assertIn("2 of the set's 3 units", out)

    def test_a_unit_in_one_pass_only_is_refused_by_id(self):
        a = evalsets.load("toy", "passes/a.json")
        a["units"]["2"] = annotation(SKIPPED)
        evalsets.save("toy", "passes/a.json", a)
        (self.root / "decisions.json").write_text(json.dumps({"1": {"links": {"2": entry([4])}}}))
        for argv in (["compare", "toy"], ["settle", "toy", str(self.root / "decisions.json")]):
            with self.subTest(command=argv[0]), self.assertRaisesRegex(SystemExit, r"unit 2 in one pass only"):
                self.run_command(*argv)
        self.assertFalse((self.root / "toy" / "links.json").exists())


def hosted():
    """我 昨天 没 去 学校 translated "- I skipped the school yesterday", "-" unspoken; skipped is sure only to 去 (没
    possible), "the" has no sure link. So 没 (2) and "the" (3) need a host; "-" (0) never does."""
    u = unit(tr=("-", "I", "skipped", "the", "school", "yesterday"))
    u["tr_words"][0]["core"] = ""
    u |= {"src_text": "我昨天没去学校", "tr_text": "- I skipped the school yesterday"}
    return u


HOSTED = [entry(), entry([0]), entry([3], [2]), entry(), entry([4]), entry([1])]


def hosts(annotator="a", **units):
    """A pass of hosts holding, by unit id (keyword u0, u1, ...), (src_host, tr_host)."""
    return {"annotator": annotator, "units": {k[1:]: {"src_host": s, "tr_host": t} for k, (s, t) in units.items()}}


class NeedsTest(unittest.TestCase):
    def test_a_spoken_word_in_no_sure_list_needs_a_host_and_one_in_a_sure_list_does_not(self):
        # 没 is only possible to skipped: it needs a host; 我 昨天 去 学校 are sure sources. "the" has no sure link: it
        # needs one; "-" is not spoken, so never.
        self.assertEqual(L.needs(hosted(), annotation(HOSTED)), ([2], [3]))
        self.assertEqual(L.needs(unit(), annotation(SKIPPED)), ([], []))

    def test_an_unsure_unit_needs_none(self):
        self.assertEqual(L.needs(hosted(), annotation(HOSTED, unsure="a pun")), ([], []))


class CheckHostsTest(unittest.TestCase):
    def setUp(self):
        self.units = drawn(hosted(), hosted(), unit())
        self.links = passed("settled", u0=annotation(HOSTED), u1=annotation(HOSTED, unsure="slang"),
                            u2=annotation(SKIPPED))

    def check(self, src, tr, ids=None):
        return L.check_hosts(self.units, self.links, hosts(u0=(src, tr), u2=({}, {})), ids)

    def test_a_sound_pass_has_no_problems_and_an_empty_list_is_alone(self):
        # unit 1 is unsure, so it need not be there; unit 2 needs nothing, so its answers are empty
        self.assertEqual(self.check({"2": [3]}, {"3": [4]}), [])
        self.assertEqual(self.check({"2": []}, {"3": [2, 4]}), [])
        self.assertEqual(L.check_hosts(self.units, self.links, hosts(u2=({}, {})), ids={2}), [])

    def test_a_missing_unit_is_a_problem(self):
        problems = L.check_hosts(self.units, self.links, hosts(u0=({"2": [3]}, {"3": [4]})))
        self.assertEqual(len(problems), 1, problems)
        self.assertIn("unit 2", problems[0])
        self.assertIn("missing", problems[0])

    def test_a_needed_word_without_an_answer_or_an_answer_for_a_word_that_needs_none_is_a_problem(self):
        problems = self.check({"0": [1]}, {"3": [4]})
        self.assertEqual(len(problems), 2, problems)
        self.assertTrue(any("unit 0" in p and "source word 2" in p and "no host" in p for p in problems), problems)
        self.assertTrue(any("unit 0" in p and "source word 0" in p and "needs none" in p for p in problems), problems)
        problems = self.check({"2": [3]}, {"3": [4], "1": []})
        self.assertEqual(len(problems), 1, problems)
        self.assertIn("translated word 1", problems[0])

    def test_an_index_out_of_range_the_word_itself_or_an_unspoken_host_is_a_problem(self):
        for src, tr, said in (({"2": [5]}, {"3": [4]}, "source word 2: host 5 out of range"),
                              ({"2": [2]}, {"3": [4]}, "source word 2: host 2 is the word itself"),
                              ({"2": [3]}, {"3": [6]}, "translated word 3: host 6 out of range"),
                              ({"2": [3]}, {"3": [3]}, "translated word 3: host 3 is the word itself"),
                              ({"2": [3]}, {"3": [0]}, "translated word 3: host 0 is not spoken"),
                              ({"2": 3}, {"3": [4]}, "source word 2"), ({"2": ["3"]}, {"3": [4]}, "source word 2")):
            with self.subTest(said):
                problems = self.check(src, tr)
                self.assertEqual(len(problems), 1, problems)
                self.assertIn(f"unit 0 {said}", problems[0])

    def test_a_unit_the_settled_links_lack_is_a_problem(self):
        problems = L.check_hosts(self.units, self.links, hosts(u0=({"2": [3]}, {"3": [4]}), u2=({}, {}),
                                                                u7=({}, {})))
        self.assertEqual(len(problems), 1, problems)
        self.assertIn("unit 7", problems[0])


class HostSheetTest(unittest.TestCase):
    def test_a_host_sheet_shows_each_word_with_its_gloss_and_the_words_needing_a_host(self):
        links = passed("settled", u0=annotation(HOSTED), u1=annotation(HOSTED, unsure="slang"))
        sheet = L.host_sheet(drawn(hosted(), hosted()), links)
        self.assertEqual(sheet, [{"id": 0, "src_text": "我昨天没去学校", "tr_text": "- I skipped the school yesterday",
                                  "src": ["0: 我 (I)", "1: 昨天 (yesterday)", "2: 没 (not)", "3: 去 (go)",
                                          "4: 学校 (school)"],
                                  "tr": ["0: - (not spoken)", "1: I", "2: skipped", "3: the", "4: school",
                                         "5: yesterday"],
                                  "need_src": [2], "need_tr": [3]}])
        text = json.dumps(sheet)
        for absent in ("sure", "possible", "links", "allowed", "start", "scores"):
            self.assertNotIn(absent, text)

    def test_a_translation_not_in_english_shows_its_glosses_and_a_part_only_its_units(self):
        u = unit(tr=("-", "Ich", "schwänzte", "Schule"))
        u["tr_words"][0]["core"] = ""
        u |= {"src_text": "我昨天没去学校", "tr_text": "- Ich schwänzte Schule"}
        units = drawn(u, u)
        units["units"][1]["part"] = "unseen"
        glossed = annotation([entry(), entry([0]), entry([2, 3]), entry([4])], tr_gloss=["", "I", "skipped", "school"])
        sheet = L.host_sheet(units, passed("settled", u0=glossed, u1=glossed), part="unseen")
        self.assertEqual([s["id"] for s in sheet], [1])
        self.assertEqual(sheet[0]["tr"],
                         ["0: - (not spoken)", "1: Ich (I)", "2: schwänzte (skipped)", "3: Schule (school)"])
        self.assertEqual((sheet[0]["need_src"], sheet[0]["need_tr"]), ([1], []))


class SettleHostsTest(unittest.TestCase):
    def test_both_naming_a_word_is_its_host_one_naming_it_an_alternative_and_one_saying_alone_lets_it_be_alone(self):
        # 没: a names 去, b names 去 and 昨天: host 去, host_alt 昨天. "the": a names school, b says alone: no host
        # both named, school an alternative, alone ok. Unit 1 only a holds, unit 2 neither: no host fields.
        units = drawn(hosted(), hosted(), hosted())
        links = passed("settled", u0=annotation(HOSTED), u1=annotation(HOSTED), u2=annotation(HOSTED))
        before = json.loads(json.dumps(links))
        a = hosts("a", u0=({"2": [3]}, {"3": [4]}), u1=({"2": [3]}, {"3": [4]}))
        b = hosts("b", u0=({"2": [3, 1]}, {"3": []}))
        settled = L.settle_hosts(a, b, units, links)
        self.assertEqual(settled["units"]["0"]["src_host"], {"2": {"host": [3], "host_alt": [1], "alone_ok": False}})
        self.assertEqual(settled["units"]["0"]["tr_host"], {"3": {"host": [], "host_alt": [4], "alone_ok": True}})
        for key in ("1", "2"):
            self.assertNotIn("src_host", settled["units"][key])
            self.assertNotIn("tr_host", settled["units"][key])
        for key, annotated in before["units"].items():
            self.assertEqual({k: v for k, v in settled["units"][key].items() if not k.endswith("_host")}, annotated)
        self.assertEqual(links, before)
        self.assertEqual(settled["annotator"], "settled")
        self.assertEqual(L.check(units, settled, "en"), [])


class HostCommandTest(unittest.TestCase):
    """A set "toy" of three units: 0 and 1 the hosted unit, 2 unsure; links settled."""

    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        for p in (mock.patch.object(evalsets, "EVAL", self.root), mock.patch.object(cli, "EVAL", self.root),
                  mock.patch.object(cli, "SCRATCH", self.root / "scratch"),
                  mock.patch.dict(evalsets.SETS, {"toy": {"lang": "zh", "tr": "en", "kind": "gloss",
                                                          "parts": {"tune": {}}}})):
            p.start()
            self.addCleanup(p.stop)
        evalsets.save("toy", "units.json", drawn(hosted(), hosted(), hosted()))
        evalsets.save("toy", "links.json", passed("settled", u0=annotation(HOSTED), u1=annotation(HOSTED),
                                                  u2=annotation(HOSTED, unsure="slang")))

    def run_command(self, *argv):
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            cli.main(list(argv))
        return out.getvalue()

    def chunk(self, name, content):
        path = self.root / name
        path.write_text(json.dumps(content))
        return str(path)

    def test_hostsheet_writes_chunks_of_the_units_needing_hosts_replacing_old_ones_and_sheet_leaves_them(self):
        sheets = self.root / "scratch" / "sheets"
        sheets.mkdir(parents=True)
        (sheets / "toy.tune.hosts.9.json").write_text("[]")
        out = self.run_command("hostsheet", "toy", "--chunk=1")
        self.assertEqual(sorted(p.name for p in sheets.iterdir()), ["toy.tune.hosts.1.json", "toy.tune.hosts.2.json"])
        self.assertEqual([s["id"] for s in json.loads((sheets / "toy.tune.hosts.2.json").read_text())], [1])
        self.assertIn("toy.tune.hosts.1.json", out)
        self.run_command("sheet", "toy")
        self.assertIn("toy.tune.hosts.1.json", [p.name for p in sheets.iterdir()])

    def test_importhosts_merges_chunks_and_refuses_problems_or_a_unit_twice_with_other_content(self):
        first = self.chunk("1.json", hosts("a", u0=({"2": [3]}, {"3": [4]})))
        second = self.chunk("2.json", hosts("a", u1=({"2": []}, {"3": [4]})))
        out = self.run_command("importhosts", "toy", "a", first, second)
        self.assertEqual(set(evalsets.load("toy", "passes/a.hosts.json")["units"]), {"0", "1"})
        self.assertIn("2 of 2 units", out)
        other = self.chunk("3.json", hosts("a", u0=({"2": [1]}, {"3": [4]})))
        with self.assertRaisesRegex(SystemExit, "unit 0 is already in"):
            self.run_command("importhosts", "toy", "a", other)
        bad = self.chunk("4.json", hosts("b", u0=({"2": [2]}, {"3": [4]})))
        with self.assertRaisesRegex(SystemExit, "not written"):
            self.run_command("importhosts", "toy", "b", bad)
        self.assertFalse((self.root / "toy" / "passes" / "b.hosts.json").exists())
        with self.assertRaisesRegex(SystemExit, "annotator"):
            self.run_command("importhosts", "toy", "b", first)

    def test_settlehosts_writes_the_host_fields_and_counts_agreement_by_side(self):
        # 没: both name 去 in unit 0, a 去 and b 昨天 in unit 1: 2 needed, 1 agreed. "the": a names school twice, b
        # school and then alone: 2 needed, 1 agreed.
        evalsets.save("toy", "passes/a.hosts.json", hosts("a", u0=({"2": [3]}, {"3": [4]}),
                                                          u1=({"2": [3]}, {"3": [4]})))
        evalsets.save("toy", "passes/b.hosts.json", hosts("b", u0=({"2": [3]}, {"3": [4]}),
                                                          u1=({"2": [1]}, {"3": []})))
        out = self.run_command("settlehosts", "toy")
        settled = evalsets.load("toy", "links.json")
        self.assertEqual(settled["units"]["1"]["src_host"], {"2": {"host": [], "host_alt": [1, 3], "alone_ok": False}})
        self.assertEqual(settled["units"]["0"]["links"], HOSTED)
        self.assertIn("source words: 2 needed a host, the passes agree exactly on 1", out)
        self.assertIn("translated words: 2 needed a host, the passes agree exactly on 1", out)


if __name__ == "__main__":
    unittest.main()
