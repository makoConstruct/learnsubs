"""The debugger's source bench: the two sources of one film compared word by word (learnsubs/debug/compare.py), a
hybrid of them made by a function the user names (learnsubs/debug/hybrids.py, run.py), and both in the bundle."""
import importlib.util
import json
import tempfile
import unittest
from pathlib import Path

from learnsubs import langs
from learnsubs.debug import bundle, hybrids, launch, pages, run
from learnsubs.debug.compare import compare
from learnsubs.layers import source_layer

from debug_stubs import HAS_FFMPEG, make_film, make_run

HAS_TORCH = importlib.util.find_spec("torch") is not None
JA = langs.get("ja")


def source(lines) -> dict:
    """A src_aligned.json value: lines of (start, end, offset, text, [(surface, start, end, score)])."""
    return {"lang": "ja", "cues": [
        {"start": a, "end": b, "offset": off, "text": text,
         "words": [{"surface": s, "core": s.rstrip("。？"), "reading": "", "roman": "", "pos": "", "start": t0, "end": t1,
                    "score": score, "above": "", "below": ""} for s, t0, t1, score in words]}
        for a, b, off, text, words in lines]}


# The supplied subtitles, aligned 0.2 s after their own times; the transcript hears 今日 in kana, 0.1 s later than the
# subtitles' words, まで as に, and leaves out the last line's よ.
SUBTITLES = source([
    (1.2, 3.2, 0.2, "今日はいい天気ですね。", [("今日", 1.2, 1.6, 0.9), ("は", 1.6, 1.8, 0.8), ("いい", 1.8, 2.2, 0.9),
                                            ("天気です", 2.2, 2.8, 0.7), ("ね。", 2.8, 3.0, 0.9)]),
    (5.2, 7.2, 0.2, "駅まで歩きますよ。", [("駅", 5.2, 5.5, 0.9), ("まで", 5.5, 5.9, 0.4), ("歩き", 5.9, 6.4, 0.9),
                                          ("ます", 6.4, 6.8, 0.9), ("よ。", 6.8, 7.0, 0.3)]),
])
TRANSCRIPT = source([
    (1.3, 3.1, 0, "きょうはいい天気ですね", [("きょう", 1.3, 1.7, None), ("は", 1.7, 1.9, None),
                                           ("いい", 1.9, 2.3, None), ("天気です", 2.3, 2.9, None),
                                           ("ね", 2.9, 3.1, None)]),
    (5.4, 6.9, 0, "駅に歩きます", [("駅", 5.4, 5.6, None), ("に", 5.6, 5.9, None), ("歩き", 5.9, 6.5, None),
                                   ("ます", 6.5, 6.9, None)]),
])


def write_film(d: Path, value: dict) -> None:
    """d/src.srt and d/src_aligned.json from a source as the runner writes a hybrid's."""
    d.mkdir(parents=True, exist_ok=True)
    run.write_source(value, d)


class CompareTest(unittest.TestCase):
    def setUp(self):
        self.c = compare(SUBTITLES, TRANSCRIPT, JA)

    def test_words_are_paired_by_content_with_one_different_and_one_only_written(self):
        kinds = [p["kind"] for p in self.c["pairs"]]
        self.assertEqual(kinds.count("different"), 1)
        self.assertEqual(kinds.count("only-written"), 1)
        self.assertEqual(kinds.count("only-heard"), 0)
        self.assertEqual(kinds.count("equal"), 8)
        different = next(p for p in self.c["pairs"] if p["kind"] == "different")
        self.assertEqual((different["sub"], different["heard"]), (6, 6))  # まで and に
        written = next(p for p in self.c["pairs"] if p["kind"] == "only-written")
        self.assertEqual((written["sub"], written["heard"]), (9, None))  # よ。
        self.assertEqual(self.c["pairs"][0], {"sub": 0, "heard": 0, "kind": "equal", "line": 0, "dt_ms": 100})

    def test_a_kanji_word_and_its_kana_are_equal_and_timing_shows_where_text_agrees(self):
        self.assertEqual(self.c["pairs"][0]["kind"], "equal")  # 今日 and きょう
        self.assertEqual([p["dt_ms"] for p in self.c["pairs"] if p["line"] == 0], [100] * 5)
        self.assertEqual(self.c["lines"][0]["dt_ms"], 100)
        self.assertIsNone(next(p for p in self.c["pairs"] if p["kind"] == "only-written")["dt_ms"])

    def test_heard_frac_is_below_one_only_on_the_line_that_differs(self):
        first, second = self.c["lines"]
        self.assertEqual((first["line"], first["heard_frac"]), (0, 1.0))
        self.assertEqual(second["line"], 1)
        self.assertLess(second["heard_frac"], 1.0)
        self.assertEqual({k: second[k] for k in ("equal", "different", "only-written", "only-heard")},
                         {"equal": 3, "different": 1, "only-written": 1, "only-heard": 0})
        s = self.c["summary"]
        self.assertEqual((s["equal"], s["different"], s["only-written"], s["only-heard"]), (8, 1, 1, 0))
        self.assertLess(s["heard_frac"], 1.0)
        self.assertEqual((s["dt_abs_median_ms"], s["dt_abs_p90_ms"]), (100, 200))  # 歩き 0, 駅 200, the rest 100
        self.assertEqual(second["dt_ms"], 100)

    def test_a_word_only_heard_is_counted_with_the_line_before_it(self):
        heard = source([(1.3, 3.1, 0, "今日はとてもいい天気ですね",
                         [("今日", 1.3, 1.5, None), ("は", 1.5, 1.7, None), ("とても", 1.7, 1.9, None),
                          ("いい", 1.9, 2.3, None), ("天気です", 2.3, 2.9, None), ("ね", 2.9, 3.1, None)])])
        c = compare(SUBTITLES, heard, JA)
        only = [p for p in c["pairs"] if p["kind"] == "only-heard"]
        self.assertEqual([(p["sub"], p["heard"], p["line"]) for p in only], [(None, 2, 0)])
        self.assertEqual(c["lines"][0]["only-heard"], 1)
        self.assertEqual(c["lines"][0]["heard_frac"], 1.0)  # every written character was heard
        self.assertEqual(c["lines"][1]["heard_frac"], 0.0)


class TrivialTest(unittest.TestCase):
    def test_the_subtitles_text_with_transcript_times_where_words_are_equal(self):
        c = compare(SUBTITLES, TRANSCRIPT, JA)
        made = hybrids.trivial(SUBTITLES, TRANSCRIPT, c, JA)
        self.assertEqual([line["text"] for line in made["cues"]], [line["text"] for line in SUBTITLES["cues"]])
        words = [w for line in made["cues"] for w in line["words"]]
        self.assertEqual([w["surface"] for w in words],
                         [w["surface"] for line in SUBTITLES["cues"] for w in line["words"]])
        self.assertEqual((words[0]["start"], words[0]["end"]), (1.3, 1.7))  # 今日, equal: the transcript's
        self.assertEqual((words[6]["start"], words[6]["end"]), (5.5, 5.9))  # まで, different: its own
        self.assertEqual((words[9]["start"], words[9]["end"]), (6.8, 7.0))  # よ。, only written: its own
        self.assertEqual(hybrids.checked(made), made)
        with tempfile.TemporaryDirectory() as t:
            write_film(Path(t), made)
            layer = source_layer(Path(t), JA, json.loads((Path(t) / "src_aligned.json").read_text()))
        self.assertEqual(layer["texts"], [line["text"] for line in SUBTITLES["cues"]])
        self.assertEqual(layer["shifts"], [0.2, 0.2])
        self.assertEqual([c[:2] for c in layer["cues"]], [[1000, 3000], [5000, 7000]])  # their own times
        self.assertTrue(all(w["runs"] for w in layer["words"]))


class CheckedTest(unittest.TestCase):
    def test_a_value_that_is_not_a_source_is_refused_saying_what_is_wrong(self):
        good = SUBTITLES["cues"][0]
        for value, said in ((None, "a dict"), ({"cues": "x"}, "cues"), ({"cues": [{**good, "text": 3}]}, "line 0's text"),
                            ({"cues": [{**good, "words": [{"surface": "今日"}]}]}, "line 0's word 0"),
                            ({"cues": [{**good, "start": "1"}]}, "line 0's start"),
                            ({"cues": [{**good, "offset": 2}]}, "before 0")):
            with self.subTest(said), self.assertRaisesRegex(ValueError, said):
                hybrids.checked(value)


class LoadTest(unittest.TestCase):
    def test_a_name_is_module_colon_function_and_one_that_cant_be_imported_is_refused(self):
        self.assertIs(hybrids.load("learnsubs.debug.hybrids:trivial"), hybrids.trivial)
        for name, said in (("trivial", "module:function"), ("no_such_module_here:f", "can't be imported"),
                           ("learnsubs.debug.hybrids:nothing", "has no function nothing")):
            with self.subTest(name), self.assertRaisesRegex(hybrids.Unavailable, said):
                hybrids.load(name)


# Hybrids the runs below are given: the module is this one, as tests/ is on the path.
def raises(subtitles, transcript, comparison, lang):
    raise RuntimeError("this hybrid refuses")


def letterless(subtitles, transcript, comparison, lang):
    """The subtitles, their first line made "……": the file read back has no such line (text.load_cues leaves out a
    line without a letter)."""
    made = hybrids.trivial(subtitles, transcript, comparison, lang)
    made["cues"][0] = {**made["cues"][0], "text": "……", "words": []}
    return made


def bundle_of(run_dir: Path) -> tuple[Path, dict]:
    b = bundle.build(run_dir, 1, state=launch.run_state(run_dir / "job.1"))
    return b, json.loads((b / "manifest.json").read_text())


def stage(manifest, id, variant=None, translation=None) -> dict:
    return next(s for s in manifest["stages"] if (s["id"], s["variant"], s["translation"]) == (id, variant, translation))


def events(d: Path) -> list[dict]:
    return [json.loads(line) for line in (d / "events.jsonl").read_text().splitlines()]


@unittest.skipUnless(HAS_FFMPEG, "needs ffmpeg and ffprobe")
@unittest.skipUnless(HAS_TORCH, "needs torch (align.py)")
class HybridRunTest(unittest.TestCase):
    """Runs of both sources, stubbed, with a hybrid."""

    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)

    def test_the_trivial_hybrid_is_a_third_variant_with_its_own_translations_and_the_bundle_is_sound(self):
        run_dir = make_run(self.root, "both", hybrid="learnsubs.debug.hybrids:trivial")
        d = run_dir / "job.1" / "hybrid"
        for name in ("job.json", "started.json", "events.jsonl", "trace.jsonl", "src.srt", "src_aligned.json",
                     "layers/source.json", "layers/gloss.json", "layers/subtitles.json"):
            self.assertTrue((d / name).is_file(), name)
        said = [e["type"] for e in events(d)]
        self.assertEqual((said.count("source"), said.count("translation"), said[-1]), (1, 2, "done"))
        hybrid_layer = json.loads((d / "layers" / "source.json").read_text())
        subtitles_layer = json.loads((run_dir / "job.1" / "subtitles" / "layers" / "source.json").read_text())
        self.assertEqual(hybrid_layer["texts"], subtitles_layer["texts"])
        self.assertNotEqual(hybrid_layer["words"], subtitles_layer["words"])  # the words the transcript heard moved

        b, manifest = bundle_of(run_dir)
        self.assertEqual(bundle.validate(b), [])
        self.assertEqual(manifest["variants"], ["subtitles", "transcript", "hybrid"])
        self.assertEqual(stage(manifest, "hybrid")["state"], "done")
        self.assertEqual(stage(manifest, "layer", "hybrid", "gloss")["state"], "done")
        for id in ("read", "sync", "transcribe"):
            self.assertEqual(stage(manifest, id, "hybrid")["state"], "skipped", id)
        compared = stage(manifest, "compare")
        self.assertEqual(compared["state"], "done")
        self.assertEqual([c["name"] for c in compared["checks"]], ["compare.heard_frac", "compare.dt_p90_ms"])
        self.assertTrue(all(c["pass"] for c in compared["checks"]))
        content = json.loads((b / compared["file"]).read_text())
        self.assertTrue(content["matchings"])
        for m in content["matchings"]:
            self.assertEqual(m["kind"], "compare")
            self.assertTrue(all(r["ref"].startswith("subtitles.src.words/") for r in m["rows"]))
            self.assertTrue(all(c["ref"].startswith("transcript.src.words/") for c in m["cols"]))
        first = content["matchings"][0]
        self.assertEqual(sum(map(sum, first["matrices"]["equal"])), first["attrs"]["equal"])
        self.assertGreater(first["attrs"]["equal"], 0)
        [disagreements] = content["tracks"]
        self.assertEqual(disagreements["id"], "compare.disagreements")
        # The stub's transcript hears only the first two lines: the rest were only written.
        self.assertIn("only-written", {i["attrs"]["kind"] for i in disagreements["items"]})
        self.assertEqual(content["data"]["summary"]["equal"], first["attrs"]["equal"] + content["matchings"][1]["attrs"]["equal"])

    def test_a_hybrid_that_fails_fails_only_its_own_variant(self):
        for name, said in (("test_debug_compare:raises", "RuntimeError: this hybrid refuses"),
                           ("test_debug_compare:letterless", "aren't the source subtitles' lines")):
            with self.subTest(name):
                root = self.root / name.split(":")[1]
                root.mkdir()
                run_dir = make_run(root, "both", hybrid=name)
                self.assertEqual(events(run_dir / "job.1" / "hybrid")[-1]["type"], "failed")
                b, manifest = bundle_of(run_dir)
                self.assertEqual(bundle.validate(b), [])
                hybrid = stage(manifest, "hybrid")
                self.assertEqual(hybrid["state"], "failed")
                self.assertIn(said, hybrid["error"])
                self.assertEqual(stage(manifest, "layer", "hybrid", "gloss")["state"], "skipped")
                for v in ("subtitles", "transcript"):
                    self.assertEqual(stage(manifest, "layer", v, "gloss")["state"], "done", v)
                    self.assertEqual(events(run_dir / "job.1" / v)[-1]["type"], "done")
                self.assertEqual(stage(manifest, "compare")["state"], "done")

    def test_a_run_of_both_without_a_hybrid_compares_them(self):
        run_dir = make_run(self.root, "both")
        b, manifest = bundle_of(run_dir)
        self.assertEqual(bundle.validate(b), [])
        self.assertEqual(manifest["variants"], ["subtitles", "transcript"])
        self.assertEqual(stage(manifest, "compare")["state"], "done")
        self.assertEqual(stage(manifest, "hybrid")["state"], "skipped")


class RefusedTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)

    def test_a_hybrid_needs_both_sources(self):
        with self.assertRaisesRegex(ValueError, "--source=both"):
            run.run(self.root, {"lang": "ja", "source": "transcript"}, hybrid="learnsubs.debug.hybrids:trivial")
        self.assertEqual(list(self.root.iterdir()), [])

    @unittest.skipUnless(HAS_FFMPEG and pages.available(), "needs ffmpeg, ffprobe, node and web/node_modules")
    def test_plan_refuses_a_hybrid_it_can_t_import_or_without_both_before_anything_is_made(self):
        film = make_film(self.root / "film.mkv")
        for asked, said in (({"hybrid": "no_such_module_here:f", "source": "both"}, "can't be imported"),
                            ({"hybrid": "learnsubs.debug.hybrids:trivial", "source": "subtitles"}, "--source=both")):
            with self.subTest(said), self.assertRaisesRegex(launch.Refused, said):
                launch.plan(str(film), asked, self.root / "runs")
        planned = launch.plan(str(film), {"hybrid": "learnsubs.debug.hybrids:trivial", "source": "both"},
                              self.root / "runs")
        self.assertEqual(planned["options"]["hybrid"], "learnsubs.debug.hybrids:trivial")
        self.assertFalse((self.root / "runs").exists())


if __name__ == "__main__":
    unittest.main()
