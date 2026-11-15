"""The debugger's source bench: the two sources of one film compared word by word (learnsubs/debug/compare.py), a
hybrid of them made by a function the user names (learnsubs/debug/hybrids.py, run.py), and both in the bundle."""
import hashlib
import importlib
import importlib.util
import json
import os
import sys
import time
import tempfile
import textwrap
import unittest
import uuid
from pathlib import Path
from unittest.mock import patch

from learnsubs import job, langs
from learnsubs.debug import bundle, hybrids, launch, pages, run
from learnsubs.debug.compare import compare, nearest_line, stage as compare_stage
from learnsubs.report import Refused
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


    def test_words_heard_where_no_subtitle_line_is_are_counted_outside_every_line(self):
        song = (100.0, 190.0, 0, "ラ" * 300, [("ラ", 100 + 0.3 * k, 100.3 + 0.3 * k, None) for k in range(300)])
        heard = source([*[(c["start"], c["end"], 0, c["text"], [(w["surface"], w["start"], w["end"], None)
                                                              for w in c["words"]]) for c in TRANSCRIPT["cues"]], song])
        c = compare(SUBTITLES, heard, JA)
        self.assertEqual((c["summary"]["only-heard"], c["summary"]["only_heard_outside"]), (300, 300))
        self.assertEqual(c["lines"][1]["only-heard"], 0)
        # よ。 and the song's first word were paired by position, 93 s apart: they are no pair
        self.assertEqual(c["summary"]["different"], 1)
        content = compare_stage(c, SUBTITLES, heard)
        self.assertEqual([len(m["cols"]) for m in content["matchings"]], [5, 4])
        outside = [i for i in content["tracks"][0]["items"] if i["attrs"]["line"] is None]
        self.assertEqual(len(outside), 300)
        self.assertEqual((outside[0]["t0"], outside[0]["attrs"]["kind"], outside[0]["from"]),
                         (100000, "only-heard", ["transcript.src.words/9"]))

    def test_a_word_heard_between_two_lines_is_counted_with_the_nearer(self):
        lines = [(c["start"], c["end"], 0, c["text"], [(w["surface"], w["start"], w["end"], None) for w in c["words"]])
                 for c in TRANSCRIPT["cues"]]
        heard = source([lines[0], (3.5, 3.7, 0, "ええ", [("ええ", 3.5, 3.7, None)]),
                        (4.6, 4.8, 0, "まあ", [("まあ", 4.6, 4.8, None)]), lines[1]])
        c = compare(SUBTITLES, heard, JA)
        only = [(heard["cues"][2 if p["heard"] == 6 else 1]["text"], p["line"]) for p in c["pairs"]
                if p["kind"] == "only-heard"]
        self.assertEqual(only, [("ええ", 0), ("まあ", 1)])  # 0.3 s after line 0 ends; 0.6 s before line 1 starts

    def test_repeated_words_pair_in_order(self):
        written = source([(1, 2, 0, "はいはいはい", [("はい", 1.0, 1.2, 0.9), ("はい", 1.2, 1.4, 0.9), ("はい", 1.4, 1.6, 0.9)])])
        heard = source([(1, 2, 0, "はいはい", [("はい", 1.0, 1.2, None), ("はい", 1.2, 1.4, None)])])
        c = compare(written, heard, JA)
        self.assertEqual([(p["sub"], p["heard"], p["kind"]) for p in c["pairs"]],
                         [(0, 0, "equal"), (1, 1, "equal"), (2, None, "only-written")])
        self.assertEqual(c["lines"][0]["heard_frac"], round(4 / 6, 3))

    def test_a_word_without_times_has_no_dt_and_one_only_heard_goes_by_its_line(self):
        lines = [(c["start"], c["end"], 0, c["text"], [(w["surface"], w["start"], w["end"], None) for w in c["words"]])
                 for c in TRANSCRIPT["cues"]]
        first = (*lines[0][:4], [("きょう", None, None, None), *lines[0][4][1:], ("よ", None, None, None)])
        c = compare(SUBTITLES, source([first, lines[1]]), JA)
        self.assertIsNone(c["pairs"][0]["dt_ms"])
        self.assertEqual(c["lines"][0]["dt_ms"], 100)  # the other four
        extra = next(p for p in c["pairs"] if p["kind"] == "only-heard")
        self.assertEqual((extra["heard"], extra["line"], extra["dt_ms"]), (5, 0, None))  # at its line's start, 1.3 s


class NearestLineTest(unittest.TestCase):
    def test_one_long_line_among_many_doesn_t_slow_every_word(self):
        sign = (0.0, 600.0, 0, "看板", [])  # a sign shown for 10 minutes, under 2,000 dialogue lines
        dialogue = [(0.3 * k, 0.3 * k + 0.25, 0, f"台詞{k}", []) for k in range(2000)]
        written = source([sign, *dialogue])
        said = [(0.12 * k, 0.12 * k + 0.05) for k in range(5000)]  # 5,000 words heard, none written
        heard = source([(a, b, 0, "さ", [("さ", a, b, None)]) for a, b in said])
        started = time.perf_counter()
        c = compare(written, heard, JA)
        self.assertLess(time.perf_counter() - started, 1.0)
        self.assertEqual(c["summary"]["only-heard"], 5000)
        self.assertEqual(c["summary"]["only_heard_outside"], 0)  # the sign holds them all
        near = nearest_line(written)
        self.assertEqual([near(t) for t in (0, 360, 275, 601_000, 603_000)], [1, 2, 0, 0, None])
        # 0 ms: dialogue line 0 (line 1), shorter than the sign that holds it too; 360 ms: dialogue line 1; 275 ms:
        # between dialogue lines, held by the sign; 601 s: 1 s past the sign, 1.05 s past the last dialogue line;
        # 603 s: further than the margin from every line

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
                            ({"cues": [{**good, "offset": 2}]}, "before 0"),
                            ({"cues": [{**good, "end": 1.0}]}, "line 0 runs from 1.2 s to 1.0 s"),
                            ({"cues": [{**good, "words": [{**good["words"][0], "start": -1}]}]}, "line 0's word 0 runs")):
            with self.subTest(said), self.assertRaisesRegex(ValueError, said):
                hybrids.checked(value)


class LoadTest(unittest.TestCase):
    def test_a_name_is_module_colon_function_and_one_that_cant_be_imported_is_refused(self):
        self.assertIs(hybrids.load("learnsubs.debug.hybrids:trivial"), hybrids.trivial)
        for name, said in (("trivial", "module:function"), ("no_such_module_here:f", "can't be imported"),
                           ("learnsubs.debug.hybrids:nothing", "has no function nothing")):
            with self.subTest(name), self.assertRaisesRegex(hybrids.Unavailable, said):
                hybrids.load(name)


class Modules(unittest.TestCase):
    """Hybrid modules written for a test, in a directory on the module path (a hybrid's process takes it)."""

    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.modules = self.root / "modules"
        self.modules.mkdir()
        sys.path.insert(0, str(self.modules))
        self.addCleanup(sys.path.remove, str(self.modules))

    def module(self, body: str, name: str | None = None) -> str:
        """A module of `body` (its hybrid is f), as "module:f"."""
        name = name or f"hybrid_{uuid.uuid4().hex[:8]}"
        (self.modules / f"{name}.py").write_text(textwrap.dedent(body))
        return f"{name}:f"


class CallTest(Modules):
    def call(self, name, **kwargs):
        return hybrids.call(name, SUBTITLES, TRANSCRIPT, compare(SUBTITLES, TRANSCRIPT, JA), "ja", **kwargs)

    def test_a_hybrid_is_called_in_its_own_process_and_what_it_prints_is_its_log(self):
        name = self.module("""
            def f(subtitles, transcript, comparison, lang):
                print("thinking about", lang.code)
                return subtitles
            """)
        answer, printed = self.call(name)
        self.assertEqual(answer["source"], SUBTITLES)
        self.assertEqual(printed, ["thinking about ja"])
        path = self.modules / f"{name.split(':')[0]}.py"
        self.assertEqual((answer["file"], answer["sha256"]),
                         (str(path), hashlib.sha256(path.read_bytes()).hexdigest()))
        self.assertFalse((self.modules / "__pycache__").exists())

    def test_one_that_gives_no_source_says_why(self):
        for body, said in (("import os\ndef f(*a):\n    os.write(1, b'noise')\n    return a[0]\n",
                            "wrote something besides its answer to stdout: 'noise"),
                           ("import os\ndef f(*a):\n    os._exit(3)\n", "exited with code 3 without a source"),
                           ("import time\ndef f(*a):\n    time.sleep(30)\n", "ran past 1 s and was stopped")):
            with self.subTest(said), self.assertRaisesRegex(hybrids.HybridError, said):
                self.call(self.module(body), timeout=1)
        answer, _ = self.call(self.module("import sys\ndef f(*a):\n    sys.exit(4)\n"))
        self.assertEqual(answer["error"], "SystemExit: it exited with code 4")
        answer, printed = self.call(self.module("def f(*a):\n    raise KeyError('x')\n"))
        self.assertEqual(answer["error"], "KeyError: 'x'")
        self.assertIn("KeyError: 'x'", printed[-1])

    def test_what_it_prints_is_kept_to_its_tail_and_it_still_returns(self):
        name = self.module("""
            import sys
            def f(subtitles, transcript, comparison, lang):
                for k in range(50_000):
                    print(f"line {k:05d} " + "x" * 90, file=sys.stderr if k % 2 else sys.stdout)
                return subtitles
            """)  # about 5 MB, half of it printed to stdout (which is its log too)
        answer, printed = self.call(name)
        self.assertEqual(answer["source"], SUBTITLES)
        self.assertEqual(len(printed), hybrids.LOG_LINES)
        self.assertLessEqual(sum(len(line) + 1 for line in printed), hybrids.LOG_BYTES)
        self.assertTrue(printed[-1].startswith("line 49999 "))

    def test_an_answer_too_big_or_missing_says_so(self):
        with patch.object(hybrids, "MAX_ANSWER_BYTES", 1000), \
                self.assertRaisesRegex(hybrids.HybridError, "wrote more than 1,000 bytes to stdout"):
            self.call(self.module("def f(*a):\n    return a[0]\n"))
        with self.assertRaisesRegex(hybrids.HybridError, "exited without an answer"):
            self.call(self.module("import os\ndef f(*a):\n    os._exit(0)\n"))

    def test_a_hybrid_stopped_takes_what_it_started_with_it(self):
        pid_file = self.root / "pid"
        name = self.module(f"""
            import subprocess, time
            def f(*a):
                child = subprocess.Popen(["sleep", "60"])
                open({str(pid_file)!r}, "w").write(str(child.pid))
                time.sleep(60)
            """)
        with self.assertRaisesRegex(hybrids.HybridError, "ran past 2 s"):
            self.call(name, timeout=2)
        pid = int(pid_file.read_text())
        for _ in range(50):  # reaped by init once its parent is gone
            try:
                os.kill(pid, 0)
            except ProcessLookupError:
                break
            time.sleep(0.05)
        else:
            self.fail(f"the hybrid's child {pid} is still running")

    def test_a_hybrid_gets_none_of_the_secrets(self):
        name = self.module("""
            import os
            from learnsubs.debug.hybrids import SECRETS
            def f(subtitles, *a):
                print(sorted(k for k in os.environ if k in SECRETS), os.environ.get("LEARNSUBS_TEST_KEPT"))
                return subtitles
            """)
        with patch.dict(os.environ, {**{k: "secret" for k in hybrids.SECRETS}, "LEARNSUBS_TEST_KEPT": "kept"}):
            _, printed = self.call(name)
        self.assertEqual(printed, ["[] kept"])
        try:
            from learnsubs.debug import relay_client
        except ImportError:  # its CTC engine's packages
            return
        self.assertEqual(hybrids.SECRETS[:2], (relay_client.URL_VAR, relay_client.TOKEN_VAR))

    def test_check_loads_it_in_a_process_of_its_own(self):
        hybrids.check(self.module("def f(*a):\n    return a[0]\n"))
        with self.assertRaisesRegex(hybrids.Unavailable, "can't be imported"):
            hybrids.check(self.module("import no_such_module_here\ndef f(*a):\n    pass\n"))
        with self.assertRaisesRegex(hybrids.Unavailable, "has no function f"):
            hybrids.check(self.module("g = 1\n"))


# Hybrids the runs below are given: the module is this one, as tests/ is on the path.
def raises(subtitles, transcript, comparison, lang):
    raise RuntimeError("this hybrid refuses")


def letterless(subtitles, transcript, comparison, lang):
    """The subtitles, their first line made "……": the file read back has no such line (text.load_cues leaves out a
    line without a letter)."""
    made = hybrids.trivial(subtitles, transcript, comparison, lang)
    made["cues"][0] = {**made["cues"][0], "text": "……", "words": []}
    return made


def bundle_of(run_dir: Path, n: int = 1) -> tuple[Path, dict]:
    b = bundle.build(run_dir, n, state=launch.run_state(run_dir / f"job.{n}"))
    return b, json.loads((b / "manifest.json").read_text())


def stage(manifest, id, variant=None, translation=None) -> dict:
    return next(s for s in manifest["stages"] if (s["id"], s["variant"], s["translation"]) == (id, variant, translation))


def events(d: Path) -> list[dict]:
    return [json.loads(line) for line in (d / "events.jsonl").read_text().splitlines()]


@unittest.skipUnless(HAS_FFMPEG, "needs ffmpeg and ffprobe")
@unittest.skipUnless(HAS_TORCH, "needs torch (align.py)")
class HybridRunTest(Modules):
    """Runs of both sources, stubbed, with a hybrid."""

    def test_a_hybrid_edited_between_two_runs_of_one_process_runs_as_it_is_now(self):
        name = self.module("""
            from learnsubs.debug.hybrids import trivial as f
            """, "edited_hybrid")
        importlib.import_module("edited_hybrid")  # this process has the first version, as a server would
        path = self.modules / "edited_hybrid.py"
        run_dir = make_run(self.root, "both", hybrid=name)
        _, manifest = bundle_of(run_dir)
        first = stage(manifest, "hybrid")
        self.assertEqual(first["state"], "done")
        file = bundle_of(run_dir)[0] / first["file"]
        self.assertEqual(json.loads(file.read_text())["data"],
                         {"function": name, "file": str(path), "sha256": hashlib.sha256(path.read_bytes()).hexdigest()})
        path.write_text("def f(*a):\n    raise RuntimeError('the second version refuses')\n")
        make_run(self.root, "both", hybrid=name)
        b, manifest = bundle_of(run_dir, 2)
        second = stage(manifest, "hybrid")
        self.assertEqual(second["state"], "failed")
        self.assertIn("the second version refuses", second["error"])
        self.assertEqual(json.loads((b / second["file"]).read_text())["data"]["sha256"],
                         hashlib.sha256(path.read_bytes()).hexdigest())
        self.assertIn("RuntimeError: the second version refuses", [line["text"] for line in second["log"]])

    def test_a_source_refused_after_it_was_aligned_is_not_compared_and_no_hybrid_is_made_of_it(self):
        with patch.object(job, "check_alignment", side_effect=Refused("subsMismatch", "these don't match")):
            run_dir = make_run(self.root, "both", hybrid="learnsubs.debug.hybrids:trivial")
        self.assertTrue((run_dir / "job.1" / "subtitles" / "src_aligned.json").exists())
        self.assertFalse((run_dir / "job.1" / "hybrid").exists())
        b, manifest = bundle_of(run_dir)
        self.assertEqual(bundle.validate(b), [])
        compared = stage(manifest, "compare")
        self.assertEqual(compared["state"], "skipped")
        self.assertIn("the subtitles job failed (Refused: these don't match)", compared["error"])
        self.assertEqual(stage(manifest, "layer", "transcript", "gloss")["state"], "done")
        self.assertEqual(stage(manifest, "hybrid")["state"], "skipped")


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


class NotMadeTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.run_dir = Path(temp.name) / "run"
        self.run_dir.mkdir()

    def manifest(self, launched, record=None) -> dict:
        bundle.write_json(self.run_dir / "run.json", {
            "options": {"lang": "ja", "source": "both", "hybrid": "learnsubs.debug.hybrids:trivial", "relay": False},
            "launch": launched})
        if record is not None:
            (self.run_dir / "job.1").mkdir()
            bundle.write_json(self.run_dir / "job.1" / "compare.json", record)
        b = bundle.build(self.run_dir, 1, state="failed")
        self.assertEqual(bundle.validate(b), [])
        return json.loads((b / "manifest.json").read_text())

    def test_a_hybrid_asked_for_in_a_run_that_failed_before_it_says_why(self):
        manifest = self.manifest({"phase": "ended", "error": "ValueError: ffmpeg says no", "failed_at": "inputs"})
        self.assertEqual(manifest["variants"], ["subtitles", "transcript", "hybrid"])
        hybrid = stage(manifest, "hybrid")
        self.assertEqual((hybrid["state"], hybrid["error"]), ("failed", "ValueError: ffmpeg says no"))

    def test_a_hybrid_of_sources_whose_comparing_failed_says_so(self):
        manifest = self.manifest({"phase": "ended", "error": None, "failed_at": None},
                                 {"started": 1, "ended": 2, "error": "KeyError: 'cues'"})
        self.assertEqual(stage(manifest, "compare")["state"], "failed")
        hybrid = stage(manifest, "hybrid")
        self.assertEqual((hybrid["state"], hybrid["error"]), ("skipped", "not made: comparing failed (KeyError: 'cues')"))

    def test_a_hybrid_of_sources_that_were_not_compared_is_skipped_saying_why(self):
        manifest = self.manifest({"phase": "ended", "error": None, "failed_at": None},
                                 {"started": 1, "ended": 2, "skipped": "the subtitles job failed (Refused: no)"})
        compared, hybrid = stage(manifest, "compare"), stage(manifest, "hybrid")
        self.assertEqual((compared["state"], compared["error"]), ("skipped", "the subtitles job failed (Refused: no)"))
        self.assertEqual((hybrid["state"], hybrid["error"]),
                         ("skipped", "not made: the subtitles job failed (Refused: no)"))


if __name__ == "__main__":
    unittest.main()
