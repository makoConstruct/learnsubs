"""The film list and the commands over all its films (learnsubs/debug/corpus.py): the list read from the films'
directory and never written, the coverage map, every film's score in one table, and a round's runs one after another
within a budget (the runs themselves replaced: the single-run command's own tests make them)."""
import contextlib
import io
import json
import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from learnsubs.debug import __main__ as cli
from learnsubs.debug import corpus
from learnsubs.debug.tracks import item

from debug_fake import SUBTITLES, film

FILMS = [
    {"name": "amazon-e01", "film": "Amazon E01.mkv", "lang": "ja", "originals": ["ja"], "state": "tuned",
     "vendor": "Amazon", "format": "SRT (SDH)", "notes": "labels in full-width brackets"},
    {"name": "amazon-e02", "film": "Amazon E02.mkv", "lang": "ja", "state": "held-out", "vendor": "Amazon",
     "format": "SRT (SDH)", "srcSubs": "subs/e02.ja.srt", "audioTrack": 1, "target": "de"},
    {"name": "plain", "film": "missing.mkv", "lang": "ko", "state": "held-out"},
]


class Temp(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.media, self.runs = Path(temp.name) / "media", Path(temp.name) / "runs"
        self.media.mkdir()
        for name in ("Amazon E01.mkv", "Amazon E02.mkv"):
            (self.media / name).write_bytes(b"")
        self.write(FILMS)
        env = patch.dict(os.environ, {"LEARNSUBS_MEDIA": str(self.media)})
        env.start()
        self.addCleanup(env.stop)

    def write(self, films) -> None:
        (self.media / "corpus.json").write_text(json.dumps({"films": films}, ensure_ascii=False), encoding="utf-8")

    def main(self, *args) -> tuple[int, str, str]:
        out, err = io.StringIO(), io.StringIO()
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
            code = cli.main(["corpus", *args, f"--runs={self.runs}"])
        return code, out.getvalue(), err.getvalue()


class ListTest(Temp):
    def test_the_films_are_listed_with_the_coverage_map_and_a_missing_file_is_flagged(self):
        film(self.runs / "amazon-e01").write()
        film(self.runs / "amazon-e01", 2).write()
        code, out, err = self.main("list")
        self.assertEqual((code, err), (0, ""))
        lines = out.splitlines()
        self.assertEqual(lines[0], f"3 films in {self.media} (runs in {self.runs.resolve()})")
        self.assertIn("amazon-e01                   tuned     ja    Amazon         SRT (SDH)    2     Amazon E01.mkv", lines)
        self.assertIn("                             labels in full-width brackets", lines)
        self.assertIn("amazon-e02                   held-out  ja    Amazon         SRT (SDH)    -     Amazon E02.mkv", lines)
        self.assertIn("plain                        held-out  ko    ?              ?            -     MISSING: missing.mkv",
                      lines)
        at = lines.index("lang  vendor         format       tuned / held-out")
        self.assertEqual(lines[at + 1:at + 3], [
            "ja    Amazon         SRT (SDH)    1 tuned: amazon-e01; 1 held-out: amazon-e02",
            "ko    ?              ?            0 tuned; 1 held-out: plain"])
        self.assertEqual(lines[-1], "MISSING film files: plain")
        self.assertEqual([line for line in lines[1:] if len(line) > 120], [])

    def test_json_has_the_films_and_the_coverage(self):
        code, out, _ = self.main("list", "--json")
        got = json.loads(out)
        self.assertEqual([(f["name"], f["missing"], f["job"]) for f in got["films"]],
                         [("amazon-e01", False, None), ("amazon-e02", False, None), ("plain", True, None)])
        self.assertEqual(got["coverage"], [
            {"lang": "ja", "vendor": "Amazon", "format": "SRT (SDH)", "tuned": ["amazon-e01"], "held-out": ["amazon-e02"]},
            {"lang": "ko", "vendor": "?", "format": "?", "tuned": [], "held-out": ["plain"]}])

    def test_the_films_directory_is_the_environment_s_or_test_media_on_the_aux_drive(self):
        self.assertEqual(corpus.media_dir(), self.media)
        with patch.dict(os.environ, {"LEARNSUBS_MEDIA": ""}):
            self.assertEqual(corpus.media_dir(), Path("/Volumes/aux/test_media"))

    def test_a_list_that_is_not_one_says_what_is_wrong_with_it(self):
        ok = FILMS[0]
        for films, said in (([{**ok, "state": "new"}], "its state is 'new', not held-out or tuned"),
                            ([{k: v for k, v in ok.items() if k != "lang"}], "film 1 (amazon-e01) has no lang"),
                            ([ok, ok], "film 2 (amazon-e01) is in the list twice"),
                            ([{**ok, "srcsubs": 3}], "has srcsubs, which no run takes"),
                            ([{**ok, "relay": True}], "has relay, which no run takes"),
                            (["a.mkv"], "film 1 isn't an object")):
            with self.subTest(said):
                self.write(films)
                code, out, err = self.main("list")
                self.assertEqual((code, out), (1, ""))
                self.assertIn(said, err)
        (self.media / "corpus.json").write_text("{", encoding="utf-8")
        self.assertIn("isn't JSON", self.main("list")[2])
        (self.media / "corpus.json").unlink()
        code, _, err = self.main("score")
        self.assertEqual(code, 1)
        self.assertIn(f"no film list at {self.media / 'corpus.json'}", err)

    def test_a_bare_list_of_films_is_read_too(self):
        (self.media / "corpus.json").write_text(json.dumps(FILMS[:1]), encoding="utf-8")
        self.assertEqual([f["name"] for f in corpus.load(self.media)], ["amazon-e01"])


class ScoreTest(Temp):
    def test_every_film_is_a_row_and_the_exit_status_is_the_worst_of_them(self):
        self.write(FILMS[:2])
        for name in ("amazon-e01", "amazon-e02"):
            film(self.runs / name).write()
            film(self.runs / name, 2).write()
        code, out, err = self.main("score")
        self.assertEqual((code, err), (0, ""))
        lines = out.splitlines()
        self.assertEqual(lines[:3], [
            "film                   state       job inv.     lines <0.5 s no en differ  heard  p90  starts  spent  "
            "vs the job before",
            "                                (prev)            S/T    S/T   S/T                 ms     S/T",
            "amazon-e01             tuned     2 (1) pass       5/3    1/0   1/0      2  80.0%  400  60/100  $0.03  same"])
        self.assertEqual(lines[-1], "worst: ok")
        self.assertEqual([line for line in lines if len(line) > 120], [])
        # one film moved the wrong way: 2
        short = [(30000 + 1000 * k, 30300 + 1000 * k, "はい") for k in range(9)]
        film(self.runs / "amazon-e02", 3, subtitles=[*SUBTITLES, *short]).write()
        code, out, _ = self.main("score")
        self.assertEqual(code, 2)
        self.assertRegex(out, r"amazon-e02 +held-out +3 \(2\) pass .* 3 worse, 0 better\n"
                              r"    worse source\.subtitles\.under_short 1 -> 10 \(lower is better, tolerance 3\)\n")
        self.assertEqual(out.splitlines()[-1], "worst: a number moved the wrong way past its tolerance")
        # another fails an invariant: 1, whatever the other did
        film(self.runs / "amazon-e01", 3, subtitles=[(1000, 3000, "（男）今日は"), *SUBTITLES[1:]]).write()
        code, out, _ = self.main("score")
        self.assertEqual(code, 1)
        self.assertRegex(out, r"amazon-e01 +tuned +3 \(2\) FAIL 1 ")
        self.assertIn("    FAIL  nothing unsaid in shown text or words (2): subtitles 0:01.0 brackets: '（男）今日は'\n", out)
        code, out, _ = self.main("score", "amazon-e02")  # only the film named
        self.assertEqual(code, 2)
        self.assertNotIn("amazon-e01", out)

    def test_a_film_with_no_run_is_nothing_to_score_and_fails(self):
        film(self.runs / "amazon-e01").write()
        code, out, _ = self.main("score", "amazon-e01", "amazon-e02")
        self.assertEqual(code, 1)
        self.assertIn("amazon-e02             held-out      - no run: nothing to score", out.splitlines())
        self.assertIn("amazon-e01             tuned         1 pass ", out)
        self.assertIn("no job before", out)

    def test_json_has_each_film_s_scorecard(self):
        film(self.runs / "amazon-e01").write()
        code, out, _ = self.main("score", "--json")
        got = json.loads(out)
        self.assertEqual((code, got["status"]), (1, 1))
        self.assertEqual([(f["name"], f["status"], f["card"] is None) for f in got["films"]],
                         [("amazon-e01", 0, False), ("amazon-e02", 1, True), ("plain", 1, True)])
        self.assertEqual(got["films"][0]["card"]["sources"]["subtitles"]["lines"], 5)
        self.assertIn("no run 'amazon-e02'", got["films"][1]["error"])

    def test_a_film_that_is_not_in_the_list_is_refused(self):
        code, out, err = self.main("score", "nothing")
        self.assertEqual((code, out), (1, ""))
        self.assertIn("not in the film list: nothing (it has: amazon-e01, amazon-e02, plain)", err)


class RunTest(Temp):
    """corpus run, with the making of one film (corpus.make) replaced: `made` lists what each was asked."""

    def setUp(self):
        super().setUp()
        self.made, self.cost = [], {}

        def make(entry, media, runs, offline, out):
            self.made.append((entry["name"], offline))
            n = (corpus.newest_job(runs, entry["name"]) or 0) + 1
            film(runs / entry["name"], n).write()
            print(f"made {entry['name']} job {n}", file=out)
            return 0, self.cost.get(entry["name"], 0.0)

        patcher = patch.object(corpus, "make", make)
        patcher.start()
        self.addCleanup(patcher.stop)

    def test_each_film_is_made_in_the_list_s_order_and_the_table_ends_it(self):
        self.write(FILMS[:2])
        before = (self.media / "corpus.json").read_bytes()
        code, out, err = self.main("run")
        self.assertEqual((code, err), (0, ""))
        self.assertEqual(self.made, [("amazon-e01", False), ("amazon-e02", False)])
        self.assertIn("\n=== amazon-e01 (1 of 2)\nmade amazon-e01 job 1\n\n=== amazon-e02 (2 of 2)\nmade amazon-e02 job 1\n",
                      out)
        self.assertIn("\n=== 2 of 2 films run, $0.0000 spent\nfilm                   state ", out)
        self.assertRegex(out, r"amazon-e02 +held-out +1 pass ")
        self.assertEqual(out.splitlines()[-1], "worst: ok")
        self.assertEqual((self.media / "corpus.json").read_bytes(), before)  # a run never marks a film

    def test_the_films_named_are_made_offline_when_asked(self):
        code, out, _ = self.main("run", "amazon-e02", "--offline")
        self.assertEqual((code, self.made), (0, [("amazon-e02", True)]))
        self.assertIn("=== amazon-e02 (1 of 1), offline\n", out)
        self.assertNotIn("amazon-e01", out)

    def test_no_film_is_started_once_the_budget_is_spent_and_those_not_run_are_said(self):
        self.cost = {"amazon-e01": 1.25, "amazon-e02": 2.0}
        code, out, _ = self.main("run", "--budget=3")
        self.assertEqual(code, 1)  # a round that didn't run every film isn't done
        self.assertEqual(self.made, [("amazon-e01", False), ("amazon-e02", False)])  # 1.25 was under it; 3.25 is not
        self.assertIn("\nthe budget of $3.00 is spent ($3.2500): not run: plain\n", out)
        self.assertIn("\n=== 2 of 3 films run, $3.2500 spent; not run: plain\n", out)
        self.assertIn("plain                  held-out      - no run: nothing to score", out.splitlines())
        self.made.clear()
        code, out, _ = self.main("run", "--budget=0")
        self.assertEqual((code, self.made), (1, []))
        self.assertIn("not run: amazon-e01, amazon-e02, plain", out)

    def test_a_paid_round_s_budget_is_3_dollars_unless_it_says_another_and_an_offline_one_has_none(self):
        self.cost = {"amazon-e01": 3.5}
        code, out, _ = self.main("run")
        self.assertEqual(self.made, [("amazon-e01", False)])
        self.assertIn("\nthe budget of $3.00 is spent ($3.5000): not run: amazon-e02, plain\n", out)
        self.made.clear()
        self.main("run", "--budget=10")
        self.assertEqual([name for name, _ in self.made], ["amazon-e01", "amazon-e02", "plain"])
        self.made.clear()
        self.main("run", "--offline")
        self.assertEqual(self.made, [("amazon-e01", True), ("amazon-e02", True), ("plain", True)])

    def test_a_film_that_did_not_end_done_fails_the_run_and_the_others_are_still_made(self):
        def make(entry, media, runs, offline, out):
            self.made.append(entry["name"])
            film(runs / entry["name"]).write()
            return (1 if entry["name"] == "amazon-e01" else 0), 0.0

        self.write(FILMS[:2])
        with patch.object(corpus, "make", make):
            code, out, _ = self.main("run")
        self.assertEqual((code, self.made), (1, ["amazon-e01", "amazon-e02"]))
        self.assertIn("did not end done with a sound bundle: amazon-e01\n", out)


class DecisionsTest(Temp):
    """corpus decisions: one rule's decisions on every film, or every rule's counts by film; the held-out films
    first. amazon-e02 (held-out) has two jobs, the first before any rule was traced; amazon-e01 (tuned) has one, with
    one more line of sounds taken out; plain (held-out) has no run."""

    def setUp(self):
        super().setUp()
        film(self.runs / "amazon-e02", rules=False).write()
        film(self.runs / "amazon-e02", 2).write()
        job = film(self.runs / "amazon-e01")
        job.put("read", "subtitles")["tracks"][0]["items"].append(
            item(3, 3600, 3900, "ふう", {"side": "src", "why": "sounds", "timeline": "file"}))
        job.write()

    def test_without_a_rule_every_rule_s_count_is_a_row_and_every_film_a_column(self):
        code, out, err = self.main("decisions")
        self.assertEqual((code, err), (0, ""))
        lines = out.splitlines()
        self.assertEqual(lines[:5], [
            "decisions by rule (rows) and film (columns), the held-out films first",
            "  1  amazon-e02 (held-out), job 2",
            "  2  plain (held-out): no run",
            "  3  amazon-e01 (tuned), job 1",
            ""])
        self.assertEqual(lines[5:9], [
            "rule              of                           1       2       3",
            "repeat            subtitles                    1       -       1",
            "sound-line        subtitles                    2       -       3",
            "song-window       transcript                   1       -       1"])
        self.assertIn("declined          transcript                   2       -       2", lines)
        self.assertIn("merge-gap         subtitles/subtitles          1       -       1", lines)
        self.assertEqual([line for line in lines if len(line) > 120], [])

    def test_one_rule_s_decisions_are_listed_a_section_a_film_under_a_count_line_each(self):
        code, out, _ = self.main("decisions", "--rule=sound-line")
        self.assertEqual(code, 0)
        self.assertEqual(out.splitlines()[:5], [
            "sound-line: a supplied line of sounds alone, with no translation of its own, taken out (ingest.sounds_alone)",
            "  amazon-e02 (held-out), job 2: 2 decisions",
            "  plain (held-out): no run",
            "  amazon-e01 (tuned), job 1: 3 decisions",
            ""])
        self.assertIn("\n=== amazon-e02 (held-out), job 2: 2 decisions\n\n== sound-line, subtitles: 2\n", out)
        self.assertIn("\n=== amazon-e01 (tuned), job 1: 3 decisions\n\n== sound-line, subtitles: 3\n", out)
        self.assertIn("  0:03.6-0:03.9 (file) ふう\n      en: Where are you going?\n", out)
        self.assertLess(out.index("=== amazon-e02"), out.index("=== amazon-e01"))
        self.assertNotIn("=== plain", out)
        code, out, _ = self.main("decisions", "amazon-e01", "--rule=merge-gap")  # listed, when it is the rule asked for
        self.assertIn("[gap] どこへ行きますか | はい", out)
        self.assertNotIn("amazon-e02", out)

    def test_against_the_job_before_each_film_says_what_the_rule_made_and_unmade(self):
        code, out, _ = self.main("decisions", "--rule=sound-line", "--against=prev")
        self.assertEqual(code, 0)
        self.assertEqual(out.splitlines()[:5], [
            "sound-line: a supplied line of sounds alone, with no translation of its own, taken out (ingest.sounds_alone)",
            "  amazon-e02 (held-out), job 2 against job 1: 2 made, 0 unmade, 0 the same on a text that changed, 0 the same",
            "  plain (held-out): no run",
            "  amazon-e01 (tuned), job 1: no job before it",
            ""])
        self.assertIn("\n=== amazon-e02 (held-out), job 2 against job 1: 2 made, 0 unmade, 0 the same on a text that "
                      "changed, 0 the same\n\n== sound-line, subtitles: 2 made, 0 unmade\n", out)
        self.assertIn(" made:\n  0:00.5-0:00.9 (file) （笑い声）\n  0:05.2-0:05.6 (file) うっ\n", out)
        self.assertNotIn("=== amazon-e01", out)

    def test_against_the_job_before_without_a_rule_each_cell_is_what_was_made_and_unmade(self):
        code, out, _ = self.main("decisions", "--against=prev")
        lines = out.splitlines()
        self.assertEqual(lines[:5], [
            "decisions made (+), unmade (-) and the same on a text that changed (~) against the job before, by rule (rows)",
            "and film (columns), the held-out films first; a rule that changed on no film is left out",
            "  1  amazon-e02 (held-out), job 2 against job 1",
            "  2  plain (held-out): no run",
            "  3  amazon-e01 (tuned), job 1: no job before it"])
        self.assertIn("sound-line        subtitles                   +2       -       -", lines)
        self.assertIn("declined          transcript                  +2       -       -", lines)
        self.assertEqual(code, 0)

    def test_a_rule_no_film_has_lists_the_rules_there_are(self):
        code, out, err = self.main("decisions", "--rule=songs")
        self.assertEqual((code, out), (1, ""))
        self.assertEqual(err.splitlines()[0], "no film has a decision of a rule 'songs'. The rules they have:")
        self.assertIn("  sound-line", err)

    def test_json_has_each_film_s_decisions_or_the_counts(self):
        code, out, _ = self.main("decisions", "--rule=sound-line", "--json")
        got = json.loads(out)
        self.assertEqual([(f["name"], f["state"], f["job"], f["error"], len(f["decisions"] or [])) for f in got["films"]], [
            ("amazon-e02", "held-out", 2, None, 2), ("plain", "held-out", None, "no run", 0), ("amazon-e01", "tuned", 1, None, 3)])
        code, out, _ = self.main("decisions", "--rule=sound-line", "--against=prev", "--json")
        first = json.loads(out)["films"][0]
        self.assertEqual((first["against"], len(first["made"]), first["unmade"]), (1, 2, []))
        code, out, _ = self.main("decisions", "--json")
        got = json.loads(out)
        row = next(c for c in got["counts"] if c["rule"] == "sound-line")
        self.assertEqual(row, {"rule": "sound-line", "variant": "subtitles", "translation": None,
                               "films": {"amazon-e02": 2, "plain": None, "amazon-e01": 3}})


class AskedTest(Temp):
    def test_a_film_is_run_from_both_sources_in_its_own_run_with_what_its_entry_says(self):
        self.assertEqual(corpus.asked(FILMS[0], self.media), {"run": "amazon-e01", "source": "both", "lang": "ja",
                                                             "originals": ["ja"]})
        self.assertEqual(corpus.asked(FILMS[1], self.media, offline=True), {
            "run": "amazon-e02", "source": "both", "lang": "ja", "audioTrack": 1, "target": "de",
            "srcSubs": str(self.media / "subs/e02.ja.srt"), "offline": True})

    def test_what_an_entry_may_say_is_what_the_launcher_takes(self):
        from learnsubs.debug import launch
        self.assertLessEqual(set(corpus.RUN_OPTIONS), set(launch.TYPES))
        self.assertEqual(set(corpus.RUN_OPTIONS) & {"run", "source", "relay", "cap", "minutes", "offline", "hybrid"}, set())

    def test_a_film_whose_run_is_refused_says_why_and_makes_nothing(self):
        from learnsubs.debug import launch
        out = io.StringIO()
        with patch.object(launch, "plan", side_effect=launch.Refused("no film at /x")) as plan:
            self.assertEqual(corpus.make(FILMS[2], self.media, self.runs, True, out), (1, 0.0))
        plan.assert_called_once_with(self.media / "missing.mkv", {"run": "plain", "source": "both", "lang": "ko",
                                                                  "offline": True}, self.runs)
        self.assertEqual(out.getvalue(), "refused: no film at /x\n")


if __name__ == "__main__":
    unittest.main()
