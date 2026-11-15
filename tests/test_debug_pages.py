"""The debugger's pages (learnsubs/debug/pages.py): the site's own pagination of a translation layer, run through
web/scripts/debug-pages.ts, and the bundle's `pages` stage of it."""
import importlib.util
import json
import os
import shutil
import subprocess
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from learnsubs.debug import bundle, pages, server

from debug_stubs import HAS_FFMPEG, make_run

HAS_TORCH = importlib.util.find_spec("torch") is not None
HAS_NODE = pages.available()


def layers(seconds=20.0, n=8, dropped=()) -> tuple[dict, dict]:
    """A Japanese source layer of one line of n words over `seconds`, each ending in 。, and an English translation
    layer of one unit of n words, each linked to its source word; the translation words in `dropped` have no text."""
    assert n < 10
    step, cue = seconds / n, [0, round(seconds * 1000), "00000000"]
    source = {"format": "learnsub-source", "version": 5, "lang": "ja", "cues": [cue], "shifts": [0],
              "texts": ["".join(f"語{k}。" for k in range(n))],
              "words": [{"cue": 0, "runs": [3 * k, 3 * k + 3], "start": round(k * step, 3),
                         "end": round((k + 1) * step, 3)} for k in range(n)]}
    unit = {"start": 0, "end": seconds, "src": list(range(n)),
            "tr": [[0, [] if k in dropped else [3 * k, 3 * k + 2]] for k in range(n)],
            "influence": [[1.0 if i == j else 0.0 for j in range(n)] for i in range(n)]}
    translation = {"format": "learnsub-translation", "version": 5, "kind": "subtitles", "language": "en",
                   "cues": [cue], "texts": [" ".join(f"w{k}" for k in range(n))], "units": [unit]}
    return source, translation


def load(path: Path):
    return json.loads(Path(path).read_text(encoding="utf-8"))


def stage(b: Path, id, variant=None, translation=None) -> dict:
    return next(s for s in load(b / "manifest.json")["stages"]
                if (s["id"], s["variant"], s["translation"]) == (id, variant, translation))


def node_runs(calls) -> int:
    return sum(1 for c in calls if c.args and c.args[0][:1] == ["node"])


@unittest.skipUnless(HAS_NODE, "needs node and web/node_modules")
class PaginateTest(unittest.TestCase):
    def test_a_long_unit_is_paged_under_the_default_limits(self):
        r = pages.paginate(*layers(20.0))
        self.assertEqual(r["limits"], {"maxSeconds": 7, "maxHeight": 180, "maxLines": 6, "boundary": "natural"})
        self.assertGreater(len(r["pages"]), 1)
        self.assertEqual([p["part"] for p in r["pages"]], list(range(len(r["pages"]))))
        self.assertEqual({p["unit"] for p in r["pages"]}, {0})
        self.assertEqual([j for p in r["pages"] for j in p["source_words"]], list(range(8)))
        self.assertEqual([p["warnings"] for p in r["pages"]], [[]] * len(r["pages"]))
        self.assertTrue(all(p["t1"] - p["t0"] <= 7000 and type(p["t0"]) is int for p in r["pages"]))
        self.assertEqual(r["pages"][0]["ending"], "Punctuation")  # each source word ends a sentence
        self.assertEqual(r["sharp"][0], [[1.0 if i == j else 0 for j in range(8)] for i in range(8)])

    def test_limits_given_are_the_base_the_player_sizes(self):
        r = pages.paginate(*layers(20.0), {"maxSeconds": 30})
        self.assertEqual(len(r["pages"]), 1)
        self.assertEqual(r["pages"][0]["ending"], "Group end")
        self.assertEqual((r["limits"]["maxSeconds"], r["base_limits"]["maxSeconds"]), (30, 30))
        self.assertEqual(r["subtitle_size"], {"spoken": 100, "translation": 100, "above": 100, "plain": 100})
        # The reading aids are on for a viewer whose language isn't the spoken one, as the player starts.
        self.assertEqual((r["theme"]["show_src"], r["theme"]["show_above"]), (True, True))
        self.assertEqual(r["assumes"], {"native": "en", "readings": True})

    def test_a_word_the_site_drops_keeps_its_place(self):
        r = pages.paginate(*layers(4.0, dropped=(2,)))
        [unit] = r["units"]
        self.assertEqual((unit["words"], unit["kept"]["tr"]), ({"src": 8, "tr": 8}, [0, 1, 3, 4, 5, 6, 7]))
        self.assertEqual(r["sharp"][0][2], [0] * 8)
        self.assertEqual(r["sharp"][0][3], [0, 0, 0, 1.0, 0, 0, 0, 0])
        self.assertEqual([i for p in r["pages"] for i in p["translation_words"]], [0, 1, 3, 4, 5, 6, 7])
        self.assertEqual(pages.not_shown(unit), {"rows": [], "cols": [2]})

    def test_limits_the_site_refuses_fail(self):
        with self.assertRaisesRegex(RuntimeError, "maxLines must be positive"):
            pages.paginate(*layers(), {"maxLines": 0})


class PlacementTest(unittest.TestCase):
    """pages.placement: which merged unit each layer unit of a paginate result is."""

    def unit(self, src, tr, kept_tr=None):
        kept_tr = list(range(len(tr))) if kept_tr is None else kept_tr
        return {"words": {"src": len(src), "tr": len(tr)}, "kept": {"src": list(range(len(src))), "tr": kept_tr},
                "src_text": src, "tr_text": [tr[i] for i in kept_tr]}

    def matching(self, id, src, tr):
        return {"id": f"v.gloss.unit.{id}", "rows": [{"ref": "", "text": x} for x in src],
                "cols": [{"ref": "", "text": x} for x in tr]}

    def test_each_layer_unit_is_the_merged_unit_at_its_place_with_its_words(self):
        merged = [{"id": "0"}, {"id": "1"}, {"id": "2"}]
        matchings = {m["id"]: m for m in (self.matching(0, ["今日"], ["Hi", "-"]), self.matching(1, ["駅"], ["Station"]))}
        units = [self.unit(["今日"], ["Hi", "-"], kept_tr=[0]), self.unit(["猫"], ["Cat"]), self.unit(["x"], ["y"])]
        self.assertEqual(pages.placement(merged, matchings, units, "v", "gloss"), [
            {"merged": "0", "reason": None},
            {"merged": None, "reason": "layer unit 1 isn't v.gloss.merged/1 (its words differ)"},
            {"merged": None, "reason": "v.gloss.merged/2 has no matching"}])
        self.assertEqual(pages.placement(merged[:2], matchings, units, "v", "gloss"),
                         [{"merged": None, "reason": "the layer has 3 units and v.gloss.merged 2"}] * 3)


class WithoutNodeTest(unittest.TestCase):
    def test_paginate_says_node_is_unavailable(self):
        with patch.object(pages, "available", return_value=False):
            with self.assertRaisesRegex(pages.NodeUnavailable, "node unavailable"):
                pages.paginate(*layers())


@unittest.skipUnless(HAS_FFMPEG, "needs ffmpeg and ffprobe")
@unittest.skipUnless(HAS_TORCH, "needs torch (align.py)")
@unittest.skipUnless(HAS_NODE, "needs node and web/node_modules")
class BundlePagesTest(unittest.TestCase):
    """A stubbed run of both sources and its bundle."""

    @classmethod
    def setUpClass(cls):
        temp = tempfile.TemporaryDirectory()
        cls.addClassCleanup(temp.cleanup)
        cls.root = Path(temp.name)
        cls.run_dir = make_run(cls.root, "both")
        cls.bundle = bundle.build(cls.run_dir, 1, state="done")

    def copy(self) -> Path:
        """The run, without its bundles and kept pages, to change."""
        to = Path(tempfile.mkdtemp(dir=self.root)) / "run"
        shutil.copytree(self.run_dir, to, ignore=shutil.ignore_patterns("bundle*", "pages-cache"))
        return to

    def test_pages_cover_every_merged_unit(self):
        self.assertEqual(bundle.validate(self.bundle), [])
        for v in ("subtitles", "transcript"):
            for t in ("subtitles", "gloss"):
                s = stage(self.bundle, "pages", v, t)
                self.assertEqual((s["state"], s["error"]), ("done", None))
                f = load(self.bundle / s["file"])
                self.assertNotIn("problems", f["data"])
                self.assertEqual(f["data"]["assumes"], {"native": "en", "readings": True})
                self.assertEqual(f["data"]["limits"]["maxSeconds"], 7)
                tracks = {x["id"]: x for x in f["tracks"]}
                merged = load(self.bundle / stage(self.bundle, "influence", v, t)["file"])
                ids = [i["id"] for x in merged["tracks"] if x["id"] == f"{v}.{t}.merged" for i in x["items"]]
                paged = tracks[f"{v}.{t}.pages"]["items"]
                self.assertTrue(ids)
                self.assertEqual(sorted({p["attrs"]["unit"] for p in paged}, key=int), ids)
                self.assertTrue(all(p["from"] == [f"{v}.{t}.merged/{p['attrs']['unit']}"] for p in paged))
                points = tracks[f"{v}.{t}.boundaries.pages"]["items"]
                self.assertEqual([(b["t0"], b["attrs"]["reason"]) for b in points],
                                 [(p["t0"], "Group start") for p in paged])
                words = next(p["attrs"] for p in paged if p["attrs"]["source_words"])  # some units have none
                self.assertTrue(words["source_words"][0].startswith(f"{v}.src.words/"))
                self.assertTrue(words["translation_words"][0].startswith(f"{v}.{t}.words/"))

    def test_each_matching_has_the_sharpened_influence_beside_its_raw_scores(self):
        for v in ("subtitles", "transcript"):
            matchings = load(self.bundle / stage(self.bundle, "influence", v, "subtitles")["file"])["matchings"]
            scored = [m for m in matchings if "raw" in m["matrices"]]  # a unit with no source words has none
            self.assertTrue(scored)
            for m in scored:
                raw, sharp = m["matrices"]["raw"], m["matrices"]["sharp"]
                self.assertEqual([len(col) for col in sharp], [len(col) for col in raw])
            self.assertFalse([m for m in matchings if "sharp" in m["matrices"] and "raw" not in m["matrices"]])

    def test_a_unit_made_20_s_long_is_paged(self):
        d = self.run_dir / "job.1" / "subtitles" / "layers"
        source, translation = load(d / "source.json"), load(d / "subtitles.json")
        unit = translation["units"][0]
        unit["start"], unit["end"] = 0.0, 20.0
        step = 20.0 / len(unit["src"])
        for k, j in enumerate(unit["src"]):
            source["words"][j] |= {"start": round(k * step, 3), "end": round((k + 1) * step, 3)}
        first = lambda r: [p for p in r["pages"] if p["unit"] == 0]
        self.assertGreater(len(first(pages.paginate(source, translation))), 1)
        self.assertEqual(len(first(pages.paginate(source, translation, {"maxSeconds": 30}))), 1)
        # In the bundle: each page after the unit's first starts where the one before it ended.
        run_dir = self.copy()
        for name, value in (("source.json", source), ("subtitles.json", translation)):
            (run_dir / "job.1" / "subtitles" / "layers" / name).write_text(json.dumps(value), encoding="utf-8")
        b = bundle.build(run_dir, 1, state="done")
        self.assertEqual(bundle.validate(b), [])
        f = load(b / stage(b, "pages", "subtitles", "subtitles")["file"])
        tracks = {x["id"]: x["items"] for x in f["tracks"]}
        paged = [p for p in tracks["subtitles.subtitles.pages"] if p["attrs"]["unit"] == "0"]
        points = [x for x in tracks["subtitles.subtitles.boundaries.pages"] if x["attrs"]["unit"] == "0"]
        self.assertGreater(len(paged), 1)
        self.assertEqual([x["attrs"]["reason"] for x in points],
                         ["Group start"] + [p["attrs"]["ending"] for p in paged[:-1]])

    def test_pages_are_made_again_only_when_a_layer_or_the_code_changes(self):
        run_dir = self.copy()
        code = run_dir.parent / "pagination.ts"  # standing for one of the site's files
        code.write_text("")
        later = lambda f: os.utime(f, ns=(f.stat().st_atime_ns, f.stat().st_mtime_ns + 1_000_000_000))
        with patch.object(pages.subprocess, "run", wraps=subprocess.run) as ran, \
                patch.object(pages, "code_files", lambda real=pages.code_files: real() + [code]):
            bundle.build(run_dir, 1, state="done")
            self.assertEqual(node_runs(ran.call_args_list), 4)
            bundle.build(run_dir, 1, state="done")
            self.assertEqual(node_runs(ran.call_args_list), 4)
            later(run_dir / "job.1" / "transcript" / "layers" / "gloss.json")
            bundle.build(run_dir, 1, state="done")
            self.assertEqual(node_runs(ran.call_args_list), 5)
            later(code)
            b = bundle.build(run_dir, 1, state="done")
            self.assertEqual(node_runs(ran.call_args_list), 9)
        self.assertEqual(bundle.validate(b), [])
        self.assertTrue(stage(b, "pages", "subtitles", "gloss")["file"])

    def test_the_code_the_pages_are_made_by_is_in_their_key(self):
        files = pages.code_files()
        self.assertTrue(all(f.is_file() for f in files))
        web, repo = pages.WEB, pages.REPO
        for f in (web / "scripts/debug-pages.ts", web / "src/lib/render/pagination.ts", web / "src/lib/render/plan.ts",
                  web / "src/lib/render/rebuild.ts", web / "src/lib/learnsub/layers.ts", web / "src/lib/languages.ts",
                  repo / "learnsubs/langs/languages.json", repo / "themes/default.json"):
            self.assertIn(f, files)

    def test_a_cache_that_cant_be_written_is_made_again_next_time(self):
        run_dir = self.copy()
        (run_dir / "pages-cache").write_text("")  # not a directory
        b = bundle.build(run_dir, 1, state="done")
        self.assertEqual(stage(b, "pages", "transcript", "gloss")["state"], "done")
        self.assertEqual(bundle.validate(b), [])

    def test_a_script_answer_without_what_is_expected_is_a_problem(self):
        run_dir = self.copy()
        answer = lambda source, translation, limits=None: {"limits": {}, "pages": [], "sharp": {}}
        with patch.object(pages, "paginate", answer):
            b = bundle.build(run_dir, 1, state="done")
        s = stage(b, "pages", "transcript", "gloss")
        self.assertEqual(s["state"], "failed")
        self.assertIn("isn't as pages.py expects: KeyError", s["error"])
        self.assertIn(f"{s['file']}: could not be made whole: scripts/debug-pages.ts's answer",
                      "\n".join(bundle.validate(b)))

    def test_without_node_the_stage_is_skipped_and_the_bundle_made(self):
        run_dir = self.copy()
        with patch.object(pages, "available", return_value=False):
            b = bundle.build(run_dir, 1, state="done")
        s = stage(b, "pages", "transcript", "gloss")
        self.assertEqual((s["state"], s["error"], s["file"]), ("skipped", "node unavailable", None))
        self.assertEqual(bundle.validate(b), [])
        self.assertNotIn("sharp", load(b / stage(b, "influence", "transcript", "gloss")["file"])["matchings"][0]
                         ["matrices"])

    def test_a_layer_unit_that_isnt_its_merged_unit_is_a_problem(self):
        run_dir = self.copy()
        layer = run_dir / "job.1" / "transcript" / "layers" / "subtitles.json"
        value = load(layer)
        value["units"][0], value["units"][1] = value["units"][1], value["units"][0]
        layer.write_text(json.dumps(value, ensure_ascii=False), encoding="utf-8")
        b = bundle.build(run_dir, 1, state="done")
        problems = bundle.validate(b)
        self.assertEqual(len(problems), 2, problems)
        self.assertTrue(all("pages.transcript.subtitles.json: could not be made whole: layer unit" in p
                            for p in problems), problems)
        paged = load(b / stage(b, "pages", "transcript", "subtitles")["file"])["tracks"][0]["items"]
        self.assertNotIn("0", {p["attrs"]["unit"] for p in paged})
        # Made again through the server, its pages say the same: units 0 and 1 aren't comparable, the rest are placed.
        answer = server.Debugger(run_dir.parent).pages("run", {"variant": "transcript", "translation": "subtitles",
                                                                "limits": {"maxSeconds": 4}})
        placed = answer["placed"]
        self.assertEqual([p["merged"] for p in placed[:2]], [None, None])
        self.assertIn("isn't transcript.subtitles.merged/0 (its words differ)", placed[0]["reason"])
        self.assertEqual([p["merged"] for p in placed[2:]], [str(k) for k in range(2, len(placed))])

    def test_each_placed_unit_says_which_words_the_player_does_not_show(self):
        for v in ("subtitles", "transcript"):
            for m in load(self.bundle / stage(self.bundle, "influence", v, "subtitles")["file"])["matchings"]:
                shown = m["attrs"]["not_shown"]
                self.assertEqual(set(shown), {"rows", "cols"})
                self.assertTrue(all(0 <= i < len(m["cols"]) for i in shown["cols"]))


if __name__ == "__main__":
    unittest.main()
