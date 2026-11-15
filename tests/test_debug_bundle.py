"""The debugger's bundle (learnsubs/debug/bundle.py): a run's job directory as a manifest and one file per stage, in
the two shapes the page draws (tracks on the audio's timeline, word matchings), checked against schema.json."""
import importlib.util
import json
import math
import re
import shutil
import tempfile
import unittest
import wave
from pathlib import Path
from types import SimpleNamespace

from learnsubs.debug import bundle, inputs, run, tracks

from debug_stubs import EN, HAS_FFMPEG, FakeAligner, make_film, make_run, quiet, srt, stubbed_providers

HAS_TORCH = importlib.util.find_spec("torch") is not None
OPTIONS = {"lang": "ja", "target": "en", "trLanguage": "en"}
# The supplied translation's first line cut in two inside the transcript's first segment (stubs.transcript puts it at
# 3.68 to 6.76 s, its word 天気 at 5.0 to 5.44 s), so the transcript's lines are cut there for the translation.
CUT_EN = [(1000, 5100, "Nice weather"), (5300, 7500, "today."), *EN[2:]]


class Shifting(FakeAligner):
    """FakeAligner finding every line's speech 0.4 s after its subtitle: the supplied translation's placement is
    scored, moved against kept."""

    def estimate_offsets(self, em, frame_s, cues_words):
        return [0.4] * len(cues_words), {"cues_used": len(cues_words), "within_0.3s": 1.0, "median_s": 0.4}


def make_inputs(root: Path, tr=CUT_EN) -> Path:
    """root/run with make_film's film extracted into its inputs, its translation's lines replaced by `tr` (none: no
    translation subtitles)."""
    run_dir = root / "run"
    inputs.extract(make_film(root / "film.mkv"), run_dir / "inputs", audio_track=0, src_subs=0, tr_subs=1, clip=None)
    if tr:
        (run_dir / "inputs" / "tr.subs").write_text(srt(tr), encoding="utf-8")
    else:
        (run_dir / "inputs" / "tr.subs").unlink()
    return run_dir


def stubbed_run(run_dir: Path, source: str, failing=()) -> None:
    with stubbed_providers(failing=failing), quiet():
        run.run(run_dir, {**OPTIONS, "source": source}, aligner=FakeAligner())


def load(path: Path):
    return json.loads(path.read_text(encoding="utf-8"))


def stage_files(b: Path) -> dict:
    """Each stage's file, by its manifest entry's (id, variant, translation)."""
    return {(s["id"], s["variant"], s["translation"]): load(b / s["file"]) for s in load(b / "manifest.json")["stages"]
            if s["file"]}


def stage(b: Path, id, variant=None, translation=None) -> dict:
    return next(s for s in load(b / "manifest.json")["stages"]
                if (s["id"], s["variant"], s["translation"]) == (id, variant, translation))


def all_tracks(b: Path) -> dict:
    return {t["id"]: t for f in stage_files(b).values() for t in f["tracks"]}


def expected_stages(variants) -> list:
    """The Bundle contract's stage ids, in order."""
    out = [("select", None, None), ("inputs", None, None)]
    for v in variants:
        out += [(s, v, None) for s in ("read", "sync", "transcribe", "align", "source")]
        out += [(s, v, t) for t in ("subtitles", "gloss") for s in ("text", "pair", "influence", "layer", "pages")]
    return out + [("compare", None, None), ("hybrid", None, None)]


class Temp(unittest.TestCase):
    @classmethod
    def temp(cls) -> Path:
        temp = tempfile.TemporaryDirectory()
        cls.addClassCleanup(temp.cleanup)
        return Path(temp.name)


@unittest.skipUnless(HAS_FFMPEG, "needs ffmpeg and ffprobe")
@unittest.skipUnless(HAS_TORCH, "needs torch (align.py)")
class BothSourcesTest(Temp):
    """A run of both sources with supplied subtitles in both languages, its lines aligned 0.4 s late."""

    @classmethod
    def setUpClass(cls):
        root = cls.temp()
        make_inputs(root)
        cls.run_dir = make_run(root, "both", aligner=Shifting())
        cls.bundle = bundle.build(cls.run_dir, 1, state="done")
        cls.manifest = load(cls.bundle / "manifest.json")

    def test_the_bundle_is_valid_and_newest(self):
        self.assertEqual(bundle.validate(self.bundle), [])
        problems = {k: f["data"]["problems"] for k, f in stage_files(self.bundle).items() if "problems" in f["data"]}
        self.assertEqual(problems, {})
        self.assertEqual(self.bundle, self.run_dir / "bundle.1")
        self.assertEqual((self.run_dir / "bundle").resolve(), self.bundle.resolve())
        self.assertEqual(self.manifest["schema"], bundle.SCHEMA)
        self.assertEqual((self.manifest["run"], self.manifest["n"], self.manifest["state"]), ("run", 1, "done"))

    def test_every_stage_of_both_variants_in_order(self):
        self.assertEqual(self.manifest["variants"], ["subtitles", "transcript"])
        self.assertEqual([(s["id"], s["variant"], s["translation"]) for s in self.manifest["stages"]],
                         expected_stages(["subtitles", "transcript"]))
        for s in self.manifest["stages"]:
            if s["file"]:
                parts = (s["id"], s["variant"], s["translation"])
                self.assertEqual(s["file"], "stages/" + ".".join(p for p in parts if p) + ".json")

    def test_states_say_what_ran_and_what_does_not_apply(self):
        self.assertEqual(stage(self.bundle, "align", "subtitles")["state"], "done")
        self.assertEqual(stage(self.bundle, "layer", "transcript", "gloss")["state"], "done")
        aligned = stage(self.bundle, "align", "subtitles")
        self.assertIn("alignment.fit", [c["name"] for c in aligned["checks"]])
        self.assertTrue(aligned["log"] and all(type(line["at"]) is int for line in aligned["log"]))
        not_here = stage(self.bundle, "transcribe", "subtitles")
        self.assertEqual((not_here["state"], not_here["error"], not_here["log"], not_here["file"]),
                         ("skipped", None, [], None))
        self.assertEqual(stage(self.bundle, "pages", "subtitles", "gloss")["state"], "skipped")  # not made yet
        self.assertGreater(stage(self.bundle, "transcribe", "transcript")["usd"], 0)
        coverage = next(c for c in stage(self.bundle, "text", "subtitles", "subtitles")["checks"]
                        if c["name"] == "coverage")
        self.assertEqual((coverage["op"], coverage["threshold"], coverage["pass"]), (">=", 0.5, True))

    def test_every_link_and_matching_ref_names_an_item(self):
        files = stage_files(self.bundle)
        items = {f"{t['id']}/{i['id']}" for f in files.values() for t in f["tracks"] for i in t.get("items", [])}
        links = [ref for f in files.values() for t in f["tracks"] for i in t.get("items", []) for ref in i["from"]]
        refs = [cell["ref"] for f in files.values() for m in f["matchings"] for cell in m["rows"] + m["cols"]]
        self.assertTrue(links and refs)
        self.assertEqual([r for r in links + refs if r not in items], [])
        relation_items = [r for rs in self.manifest["relations"].values() for rel in rs for r in rel["items"]]
        self.assertEqual([r for r in relation_items if r not in items], [])

    def test_the_transcript_is_cut_at_the_translations_line(self):
        reasons = [i["attrs"]["reason"] for i in all_tracks(self.bundle)["transcript.boundaries.lines"]["items"]]
        self.assertIn("translation", reasons)

    def test_the_supplied_translations_roles(self):
        roles = {r["role"] for r in self.manifest["relations"]["transcript"]}
        self.assertTrue({"cuts", "gloss-lines"} <= roles, roles)
        trace = [json.loads(line) for line in (self.run_dir / "job.1/subtitles/trace.jsonl").read_text().splitlines()]
        placement = next(r for r in trace if r["kind"] == "pair.placement")
        [placed] = [r for r in self.manifest["relations"]["subtitles"] if r["role"] in ("layer-moved", "layer-kept")]
        self.assertEqual(placed["role"], "layer-moved" if placement["moved"] else "layer-kept")
        for z in (placement["z_moved"], placement["z_kept"]):
            self.assertIn(f"{z:.2f}", placed["detail"])

    def test_raw_lines_link_the_lines_they_became_and_words_carry_their_scores(self):
        t = all_tracks(self.bundle)
        line = t["subtitles.src.lines"]["items"][0]
        self.assertEqual(line["from"], ["subtitles.src.raw/0"])
        self.assertEqual((line["t0"], t["subtitles.src.raw"]["items"][0]["t0"]), (1400, 1000))  # moved 0.4 s
        self.assertEqual(t["subtitles.src.raw"]["items"][0]["attrs"]["timeline"], "file")
        self.assertEqual(t["subtitles.src.words"]["items"][0]["attrs"]["score"], 0.9)
        self.assertEqual(t["audio.level"]["kind"], "level")
        self.assertEqual(t["audio.level"]["step_ms"], 20)
        with wave.open(str(self.run_dir / "inputs" / "audio.wav")) as w:
            self.assertEqual(len(t["audio.level"]["values"]), math.ceil(w.getnframes() / 320))  # 20 ms at 16 kHz
        self.assertGreater(max(t["audio.level"]["values"]), 0.1)

    def test_a_matching_per_merged_unit_with_its_raw_scores(self):
        files = stage_files(self.bundle)
        influence = files[("influence", "transcript", "gloss")]
        merged = load(self.run_dir / "job.1/transcript/translations/gloss-en/units_merged.json")
        self.assertEqual([m["id"] for m in influence["matchings"]],
                         [f"transcript.gloss.unit.{u['id']}" for u in merged])
        trace = [json.loads(line) for line in (self.run_dir / "job.1/transcript/trace.jsonl").read_text().splitlines()]
        raw = next(r for r in trace if r["kind"] == "influence.raw" and r["dir"] == "gloss-en")
        m = influence["matchings"][raw["unit"]]
        self.assertEqual(m["matrices"]["raw"], raw["scores"])
        self.assertEqual(len(m["matrices"]["allowed"]), len(m["cols"]))
        self.assertTrue(all(len(col) == len(m["rows"]) for col in m["matrices"]["allowed"]))

    def test_validate_names_a_broken_reference(self):
        broken = self.temp() / "bundle"
        shutil.copytree(self.bundle, broken)
        f = broken / stage(broken, "influence", "transcript", "gloss")["file"]
        data = load(f)
        data["matchings"][0]["rows"][0]["ref"] = "transcript.src.words/9999"
        f.write_text(json.dumps(data))
        problems = bundle.validate(broken)
        self.assertTrue(any("transcript.src.words/9999" in p for p in problems), problems)


@unittest.skipUnless(HAS_FFMPEG, "needs ffmpeg and ffprobe")
class FailingGlossTest(Temp):
    """Transcribed runs whose gloss provider refuses: beside supplied subtitles (the gloss is skipped), and alone (the
    job fails)."""

    @classmethod
    def setUpClass(cls):
        cls.run_dir = make_inputs(cls.temp())
        stubbed_run(cls.run_dir, "transcript", failing=("gloss",))
        cls.bundle = bundle.build(cls.run_dir, 1, state="done")
        cls.alone = make_inputs(cls.temp(), tr=None)
        stubbed_run(cls.alone, "transcript", failing=("gloss",))
        cls.alone_bundle = bundle.build(cls.alone, 1, state="failed")

    def test_the_gloss_fails_at_its_text_and_goes_no_further(self):
        for b in (self.bundle, self.alone_bundle):
            text = stage(b, "text", "transcript", "gloss")
            self.assertEqual((text["state"], text["error"]), ("failed", "RuntimeError: gloss: the stub refuses"))
            for later in ("pair", "influence", "layer", "pages"):
                self.assertEqual(stage(b, later, "transcript", "gloss")["state"], "skipped")
            self.assertEqual(bundle.validate(b), [])
            self.assertEqual([k for k, f in stage_files(b).items() if "problems" in f["data"]], [])

    def test_the_supplied_subtitles_go_on_and_a_job_with_nothing_else_fails(self):
        self.assertEqual(stage(self.bundle, "layer", "transcript", "subtitles")["state"], "done")
        self.assertEqual(load(self.alone_bundle / "manifest.json")["state"], "failed")
        self.assertEqual(stage(self.alone_bundle, "text", "transcript", "subtitles")["state"], "skipped")
        self.assertEqual(stage(self.alone_bundle, "source", "transcript")["state"], "done")

    def test_a_bundle_made_while_the_job_runs(self):
        cut = self.temp() / "run"
        shutil.copytree(self.run_dir, cut, ignore=shutil.ignore_patterns("bundle*"))
        d = cut / "job.1" / "transcript"
        lines = (d / "events.jsonl").read_text().splitlines(keepends=True)
        upto = next(k for k, line in enumerate(lines) if '"id": "pair"' in line)
        (d / "events.jsonl").write_text("".join(lines[:upto + 1]) + lines[upto + 1][:20])  # a line half written
        at = json.loads(lines[upto])["at"]
        notes = (d / "trace.jsonl").read_text().splitlines(keepends=True)
        kept = [line for line in notes if json.loads(line)["at"] <= at]
        (d / "trace.jsonl").write_text("".join(kept) + notes[len(kept)][:30])
        b = bundle.build(cut, 1, state="running")
        manifest = load(b / "manifest.json")
        self.assertEqual(manifest["state"], "running")
        self.assertEqual(stage(b, "pair", "transcript", "subtitles")["state"], "active")
        self.assertEqual(stage(b, "influence", "transcript", "subtitles")["state"], "pending")
        self.assertEqual(stage(b, "layer", "transcript", "subtitles")["state"], "pending")
        self.assertEqual(stage(b, "align", "transcript")["state"], "done")
        self.assertEqual(bundle.validate(b), [])

    def test_what_the_command_line_knew(self):
        given = self.temp() / "run"
        shutil.copytree(self.run_dir, given, ignore=shutil.ignore_patterns("bundle*"))
        about = {"film": {"path": "/films/a.mkv", "duration_ms": 1_200_000, "clip": [60_000, 80_000]},
                 "options": {**OPTIONS, "source": "transcript", "hybrid": None, "relay": False},
                 "select": {"tracks": {"audio": []}, "decisions": {}, "overrides": {}, "chosen": {}}}
        (given / "run.json").write_text(json.dumps(about))
        b = bundle.build(given, 1, state="done")
        manifest = load(b / "manifest.json")
        self.assertEqual((manifest["film"], manifest["options"]), (about["film"], about["options"]))
        self.assertEqual(load(b / stage(b, "select")["file"])["data"], about["select"])
        self.assertRegex(manifest["git"]["commit"], r"^[0-9a-f]{40}$")
        self.assertEqual(bundle.validate(b), [])
        with self.assertRaises(ValueError):
            bundle.build(given, 1, state="finished")

    def test_a_job_directory_with_nothing_in_it_yet(self):
        empty = self.temp() / "run"
        shutil.copytree(self.run_dir / "inputs", empty / "inputs")
        (empty / "job.1" / "transcript").mkdir(parents=True)
        b = bundle.build(empty, 1, state="running")
        self.assertEqual(bundle.validate(b), [])
        self.assertEqual({s["state"] for s in load(b / "manifest.json")["stages"] if s["variant"]}, {"pending"})


class MergedUnitTest(unittest.TestCase):
    """Units whose translations crossed, merged: made from a job directory written by hand (the stubbed Jev never
    says two lines cross)."""

    def test_a_merged_unit_comes_from_its_units_and_matches_all_their_words(self):
        word = lambda cue, text, t: {"surface": text, "core": text, "cue": cue, "start": t, "end": t + 0.5}
        unit = lambda id, *cues: {"id": id, "start": cues[0], "end": cues[-1] + 1,
                                  "src_text": "", "tr_text": "", "allowed": [[1] * len(cues)] * len(cues),
                                  "src_words": [word(k, f"s{k}", c) for k, c in enumerate(cues)],
                                  "tr_words": [word(k, f"t{k}", c) for k, c in enumerate(cues)]}
        units = [unit(0, 1.0), unit(1, 2.0), unit(2, 9.0)]
        both = unit(0, 1.0, 2.0)
        merged = [{**both, "merged": [0, 1]}, {**unit(2, 9.0), "id": 1}]
        merged[1]["src_words"][0]["cue"] = merged[1]["tr_words"][0]["cue"] = 2
        units[1]["src_words"][0]["cue"] = units[1]["tr_words"][0]["cue"] = 1
        units[2]["src_words"][0]["cue"] = units[2]["tr_words"][0]["cue"] = 2
        with tempfile.TemporaryDirectory() as temp:
            d = Path(temp)
            (td := d / "translations" / "gloss-en").mkdir(parents=True)
            (td / "units.json").write_text(json.dumps(units))
            (td / "units_merged.json").write_text(json.dumps(merged))
            cues = [{"start": c, "end": c + 1, "words": [word(0, "x", c)]} for c in (1.0, 2.0, 9.0)]
            (d / "src_aligned.json").write_text(json.dumps({"cues": cues}))
            notes = [{"kind": "influence.merge", "dir": "gloss-en", "a": 1, "b": 2, "why": "length"},
                     {"kind": "influence.merge", "dir": "gloss-en", "into": 0, "from": [0, 1], "why": "crossed"},
                     {"kind": "influence.raw", "dir": "gloss-en", "unit": 0, "scores": [[0.9, 0.1], [0.2, 0.8]]}]
            job = SimpleNamespace(d=d, variant="transcript", transcribed=True, events=[],
                                  records=[("influence", n) for n in notes],
                                  dir=lambda t: td if t == "gloss" else None)
            contents = tracks.Variant(job).stages()[("influence", "gloss")]
        merged_track, boundaries = contents["tracks"]
        self.assertEqual(merged_track["items"][0]["from"], ["transcript.gloss.units/0", "transcript.gloss.units/1"])
        self.assertEqual(merged_track["items"][0]["attrs"]["why"], "crossed")
        self.assertEqual(merged_track["items"][1]["from"], ["transcript.gloss.units/2"])
        self.assertEqual([i["attrs"]["reason"] for i in boundaries["items"]], ["uncrossed", "length"])
        m = contents["matchings"][0]
        self.assertEqual([r["ref"] for r in m["rows"]], ["transcript.src.words/0", "transcript.src.words/1"])
        self.assertEqual([c["ref"] for c in m["cols"]], ["transcript.gloss.words/0", "transcript.gloss.words/1"])
        self.assertEqual(m["matrices"]["raw"], [[0.9, 0.1], [0.2, 0.8]])


class SchemaTest(unittest.TestCase):
    def test_schema_is_a_json_schema_of_the_manifest_and_stage_files(self):
        schema = json.loads(bundle.SCHEMA_PATH.read_text())
        self.assertTrue(schema["$schema"].startswith("https://json-schema.org/"))
        self.assertTrue({"manifest", "stageFile", "track", "item", "matching"} <= set(schema["$defs"]))

    def test_a_shape_the_schema_refuses(self):
        with tempfile.TemporaryDirectory() as temp:
            b = Path(temp)
            (b / "manifest.json").write_text(json.dumps({"schema": 1, "run": "x", "n": "one", "state": "sleeping"}))
            problems = bundle.validate(b)
        self.assertTrue(any(re.search(r"\bn\b", p) for p in problems), problems)
        self.assertTrue(any("state" in p for p in problems), problems)


if __name__ == "__main__":
    unittest.main()
