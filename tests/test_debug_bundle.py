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
from unittest.mock import patch

from learnsubs.debug import bundle, inputs, pages, run, tracks
from learnsubs.influence import DEFAULT_MODE

from debug_stubs import EN, HAS_FFMPEG, FakeAligner, make_film, make_run, quiet, srt, stubbed_providers

HAS_TORCH = importlib.util.find_spec("torch") is not None
OPTIONS = {"lang": "ja", "target": "en", "trLanguage": "en"}
# The supplied translation's first line cut in two inside the transcript's first segment (stubs.transcript puts it at
# 3.68 to 6.76 s, its word 天気 at 5.0 to 5.44 s), so the transcript's lines are cut there for the translation.
CUT_EN = [(1000, 5100, "Nice weather"), (5300, 7500, "today."), *EN[2:]]


class Shifting(FakeAligner):
    """FakeAligner finding every line's speech 0.4 s after its subtitle: the supplied translation's placement is
    scored, moved against kept."""

    def estimate_offsets(self, em, frame_s, cues_words, sung=()):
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
        paged = stage(self.bundle, "pages", "subtitles", "gloss")  # made by build, with node (test_debug_pages)
        self.assertEqual(paged["state"], "done" if pages.available() else "skipped")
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
        points = all_tracks(self.bundle)["transcript.boundaries.lines"]["items"]
        self.assertIn("translation", [i["attrs"]["reason"] for i in points])
        # Each such cut comes from the translation's line it was cut for: CUT_EN's "today." (5.3 s), cut for at 5.2 s,
        # between it and the line before.
        cuts = [(i["from"][1:], i["attrs"].get("cut_ms")) for i in points if i["attrs"]["reason"] == "translation"]
        self.assertEqual(cuts, [(["transcript.subtitles.lines/1"], 5200)])
        lines = all_tracks(self.bundle)["transcript.subtitles.lines"]["items"]
        self.assertEqual(lines[1]["text"], "today.")
        self.assertEqual([i["from"][1:] for i in points if i["attrs"]["reason"] != "translation"], [[]] * (len(points) - 1))

    def test_the_supplied_translations_roles(self):
        roles = {r["role"] for r in self.manifest["relations"]["transcript"]}
        self.assertTrue({"cuts", "gloss-lines"} <= roles, roles)
        trace = [json.loads(line) for line in (self.run_dir / "job.1/subtitles/trace.jsonl").read_text().splitlines()]
        placement = next(r for r in trace if r["kind"] == "pair.placement")
        [placed] = [r for r in self.manifest["relations"]["subtitles"] if r["role"] in ("layer-moved", "layer-kept")]
        self.assertEqual(placed["role"], "layer-moved" if placement["moved"] else "layer-kept")
        for z in (placement["z_moved"], placement["z_kept"]):
            self.assertIn(f"{z:.2f}", placed["detail"])

    def test_translated_lines_where_pairing_placed_them(self):
        t = all_tracks(self.bundle)
        placed, lines = t["subtitles.subtitles.placed"]["items"], t["subtitles.subtitles.lines"]["items"]
        self.assertEqual([(p["t0"] - line["t0"], p["from"]) for p, line in zip(placed, lines)],
                         [(400, [f"subtitles.subtitles.lines/{line['id']}"]) for line in lines])  # moved: shifted
        [moved] = [r for r in self.manifest["relations"]["subtitles"] if r["role"] == "layer-moved"]
        self.assertEqual(moved["items"], [f"subtitles.subtitles.placed/{p['id']}" for p in placed])
        # The gloss is written on the source's lines and moved with them: placed where the source's lines are shown.
        self.assertEqual([p["t0"] for p in t["subtitles.gloss.placed"]["items"]],
                         [line["t0"] for line in t["subtitles.src.lines"]["items"]])
        unit = t["subtitles.subtitles.units"]["items"][0]
        self.assertIn("subtitles.subtitles.placed/0", unit["from"])
        words = [w for w in t["subtitles.subtitles.words"]["items"] if w["attrs"]["line"] == 0]
        self.assertEqual((words[0]["t0"], words[-1]["t1"]), (placed[0]["t0"], placed[0]["t1"]))
        self.assertFalse([i for track in t.values() for i in track.get("items", []) if i["attrs"].get("unlinked")])

    def test_what_is_shared_by_the_translations_or_guessed_says_so(self):
        for id in ("pair", "influence"):
            shared = set(stage(self.bundle, id, "subtitles", "gloss")["shared"])
            self.assertTrue({"started", "ended", "done", "total"} <= shared, shared)
        self.assertIn("usd", stage(self.bundle, "influence", "transcript", "subtitles")["shared"])
        self.assertEqual(stage(self.bundle, "text", "subtitles", "gloss")["shared"], [])
        self.assertEqual(stage(self.bundle, "align", "subtitles")["shared"], [])
        self.assertEqual([s["id"] for s in self.manifest["stages"] if "estimated" in s], [])  # all measured
        log = stage(self.bundle, "pair", "subtitles", "subtitles")["log"]
        self.assertEqual([("inferred" in line, line["text"][:12]) for line in log],
                         [(False, "pairing subt"), (True, "placement: m"), (True, "4 units (4 b")])
        self.assertRegex(self.manifest["git"]["commit"], r"^[0-9a-f]{40}$")

    def test_raw_lines_link_the_lines_they_became_and_words_carry_their_scores(self):
        t = all_tracks(self.bundle)
        line = t["subtitles.src.lines"]["items"][0]
        self.assertEqual(line["from"], ["subtitles.src.raw/0"])
        self.assertEqual((line["t0"], t["subtitles.src.raw"]["items"][0]["t0"]), (1400, 1000))  # moved 0.4 s
        # Shown where its words are (frames.by_words); own is its cue, as its file has it on the audio's timeline.
        raw, words = t["subtitles.src.raw"]["items"][0], [w for w in t["subtitles.src.words"]["items"] if w["attrs"]["line"] == 0]
        self.assertEqual((line["attrs"]["own"], line["attrs"]["shift_ms"], line["attrs"]["framed"]),
                         ([raw["t0"], raw["t1"]], 400, "words"))
        self.assertEqual((line["t0"], line["t1"]), (words[0]["t0"], words[-1]["t1"]))
        heard = {i: [w for w in t["transcript.src.words"]["items"] if w["attrs"]["line"] == i] for i in range(2)}
        self.assertEqual([(i["t0"], i["t1"], i["attrs"]["framed"]) for i in t["transcript.src.lines"]["items"][:2]],
                         [(heard[i][0]["t0"], heard[i][-1]["t1"], "words") for i in range(2)])  # a transcript's too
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
        # the stubbed job scores in the default mode, and only a claims mode asks the two sides' questions
        if "claims" in DEFAULT_MODE.split("_"):
            said = next(r for r in trace if r["kind"] == "influence.directions" and r["dir"] == "gloss-en"
                        and r["unit"] == raw["unit"])
            self.assertEqual((m["matrices"]["tr answers"], m["matrices"]["src answers"]), (said["a"], said["b"]))
        self.assertEqual(len(m["matrices"]["allowed"]), len(m["cols"]))
        self.assertTrue(all(len(col) == len(m["rows"]) for col in m["matrices"]["allowed"]))

    def test_a_units_matching_carries_its_groups(self):
        """Each unit the claims mode scored has its groups in its matching, as its influence.hosts note gives them; the
        stubbed run's Japanese words are hosted by the word before them, so some units have a group."""
        if "claims" not in DEFAULT_MODE.split("_"):
            self.skipTest("only a claims mode makes groups")
        files, groups = stage_files(self.bundle), 0
        for v in ("subtitles", "transcript"):
            trace = [json.loads(line) for line in (self.run_dir / f"job.1/{v}/trace.jsonl").read_text().splitlines()]
            for t in ("subtitles", "gloss"):
                matchings = {m["id"]: m for m in files[("influence", v, t)]["matchings"]}
                hosted = [r for r in trace if r["kind"] == "influence.hosts" and r["dir"] == f"{t}-en"]
                self.assertTrue(hosted, (v, t))
                for r in hosted:
                    self.assertEqual(matchings[f"{v}.{t}.unit.{r['unit']}"]["attrs"]["groups"], r["groups"])
                groups += sum(len(r["groups"]) for r in hosted)
        self.assertGreater(groups, 0)

    def test_validate_names_a_broken_reference(self):
        broken = self.temp() / "bundle"
        shutil.copytree(self.bundle, broken)
        f = broken / stage(broken, "influence", "transcript", "gloss")["file"]
        data = load(f)
        data["matchings"][0]["rows"][0]["ref"] = "transcript.src.words/9999"
        f.write_text(json.dumps(data))
        problems = bundle.validate(broken)
        self.assertTrue(any("transcript.src.words/9999" in p for p in problems), problems)


def late(by_ms: int):
    """A stand-in for job.sync_translation that moves every line of the translation by_ms later: step 2's sync
    having moved the translation, so its lines are no longer at the times the transcriber cut by."""
    import pysubs2

    def sync_translation(tr_srt, src_srt):
        subs = pysubs2.load(str(tr_srt))
        subs.shift(ms=by_ms)
        subs.save(str(tr_srt), format_="srt")
    return sync_translation


@unittest.skipUnless(HAS_FFMPEG, "needs ffmpeg and ffprobe")
@unittest.skipUnless(HAS_TORCH, "needs torch (align.py)")
class MovedTranslationTest(Temp):
    """The transcript cut for a line of the supplied translation that step 2's sync then moved 0.7 s: the cut is joined
    to that line by the cut the transcriber noted and the line's text, not its times."""

    @classmethod
    def setUpClass(cls):
        root = cls.temp()
        make_inputs(root)
        with patch("learnsubs.job.sync_translation", late(700)):
            cls.run_dir = make_run(root, "both")
        cls.bundle = bundle.build(cls.run_dir, 1, state="done")

    def points(self, b):
        return [i for i in all_tracks(b)["transcript.boundaries.lines"]["items"] if i["attrs"]["reason"] == "translation"]

    def test_the_cut_joins_the_line_it_was_made_for(self):
        self.assertEqual(bundle.validate(self.bundle), [])
        lines = all_tracks(self.bundle)["transcript.subtitles.lines"]["items"]
        self.assertEqual((lines[1]["text"], lines[1]["t0"]), ("today.", 6000))  # moved
        [point] = self.points(self.bundle)
        self.assertEqual(point["from"][1:], ["transcript.subtitles.lines/1"])
        self.assertEqual((point["attrs"]["cut_ms"], "inferred" in point["attrs"]), (5200, False))  # its text, once

    def test_a_run_recorded_before_the_cuts_were_noted_gets_no_join(self):
        trace_file = self.run_dir / "job.1" / "transcript" / "trace.jsonl"
        kept = trace_file.read_text(encoding="utf-8")
        try:
            trace_file.write_text("".join(line + "\n" for line in kept.splitlines()
                                          if json.loads(line)["kind"] != "transcribe.cuts"), encoding="utf-8")
            [point] = self.points(bundle.build(self.run_dir, 1, state="done"))
        finally:
            trace_file.write_text(kept, encoding="utf-8")
            bundle.build(self.run_dir, 1, state="done")
        self.assertEqual((point["from"][1:], "cut_ms" in point["attrs"], "unlinked" in point["attrs"]), ([], False, False))


class BoundaryJoinTest(unittest.TestCase):
    """Why a transcript line starts where it does is the transcriber's note for that line: the one noted at the
    line's own cue (the time the transcript gave it, which source.frames has), not the note nearest where its words
    then framed it."""

    def points(self, lines, notes, framed=True) -> list[tuple]:
        """The boundaries of a transcript whose layer has `lines` ((own start, shown start, text)) and whose trace
        has the boundary `notes` ((t, why)): each line's (shown start, reason)."""
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        d = Path(temp.name)
        (d / "layers").mkdir()
        (d / "layers" / "source.json").write_text(json.dumps({
            "texts": [text for _, _, text in lines], "cues": [[shown, shown + 900, 0] for _, shown, _ in lines],
            "shifts": []}), encoding="utf-8")
        records = [("transcribe", {"kind": "transcribe.boundary", "t": t, "why": why}) for t, why in notes]
        if framed:
            records.append(("align", {"kind": "source.frames", "lines": [
                {"own": [own, own + 2000], "by": "words"} for own, _, _ in lines]}))
        job = SimpleNamespace(variant="transcript", d=d, records=records, transcribed=True, hybrid=False, events=[])
        c = {"tracks": [], "matchings": [], "data": {}}
        tracks.Variant(job).source(c)
        made = {t["id"]: t["items"] for t in c["tracks"]}
        return [(i["t0"], i["attrs"]["reason"]) for i in made["transcript.boundaries.lines"]]

    def test_a_line_framed_away_from_its_cue_keeps_its_boundary(self):
        # the second line's words start 0.76 s after its cue; the third's cue is 1 ms off its note (the file's
        # times are cut to the millisecond, the note's rounded)
        notes = [(26600, "segment"), (64210, "translation"), (70610, "pause"), (88030, "punctuation")]
        lines = [(26600, 26600, "a"), (64209, 64970, "b"), (70609, 70609, "c"), (88030, 88400, "d")]
        self.assertEqual(self.points(lines, notes), [(26600, "segment"), (64970, "translation"), (70609, "pause"),
                                                     (88400, "punctuation")])

    def test_a_line_takes_its_own_note_not_a_nearer_one(self):
        # two lines cut 30 ms apart, the first framed 40 ms late: nearest in time, it would take the second's note
        notes = [(5000, "segment"), (5030, "pause"), (9000, "translation")]
        lines = [(5000, 5040, "a"), (5030, 5045, "b"), (9000, 9000, "c")]
        self.assertEqual([why for _, why in self.points(lines, notes)], ["segment", "pause", "translation"])

    def test_a_note_whose_line_was_left_out_goes_to_no_line_and_a_line_without_a_note_says_unknown(self):
        notes = [(1000, "segment"), (2000, "pause"), (3000, "translation"), (4000, "segment")]  # 2 s: left out as a song's
        lines = [(1000, 1300, "a"), (3000, 3500, "b"), (3900, 3900, "c")]  # the last one's cue has no note
        self.assertEqual([why for _, why in self.points(lines, notes)], ["segment", "translation", "unknown"])

    def test_two_lines_of_one_start_take_the_notes_of_that_start_in_order(self):
        notes = [(1000, "segment"), (1000, "pause")]
        self.assertEqual([why for _, why in self.points([(1000, 1100, "a"), (1000, 1200, "b")], notes)], ["segment", "pause"])

    def test_a_job_recorded_before_lines_were_framed_is_joined_by_the_layer_s_own_times(self):
        notes = [(1000, "segment"), (2001, "translation")]
        self.assertEqual(self.points([(None, 1000, "a"), (None, 2000, "b")], notes, framed=False),
                         [(1000, "segment"), (2000, "translation")])


class TextJoinTest(unittest.TestCase):
    def test_in_order_by_text_inferred_unless_exact_and_unique(self):
        lines = ["Hello.", "What?", "Fine.", "What?", "Bye now."]
        self.assertEqual(tracks.text_join(["Hello.", "What?", "What?", "bye  now.", "Gone."], lines),
                         [(0, False), (1, True), (3, True), (4, True), (None, False)])
        self.assertEqual(tracks.text_join(["Fine."], lines), [(2, False)])


class ReadSourceTest(unittest.TestCase):
    def test_a_line_whose_text_the_reader_changed_says_what_it_was_and_links_the_line_it_became(self):
        from learnsubs import ingest, langs, trace
        from learnsubs.text import canon, load_cues
        d = Path(self.enterContext(tempfile.TemporaryDirectory()))
        (d / "src.subs").write_text(srt([(1000, 3000, "（荒巻）くっ… ２班 まだか！"), (4000, 6000, "佐川(さがわ)重工だ"),
                                         (7000, 8000, "少佐")]), encoding="utf-8")
        lang = langs.get("ja")
        with trace.recording(d), quiet():
            ingest.as_srt(d / "src.subs", d / "src.srt", lang=lang)
            trace.keep(d / "src.srt", "src.before-sync")
        cues = load_cues(d / "src.srt", lang.clean)
        (d / "layers").mkdir()
        (d / "layers" / "source.json").write_text(json.dumps(
            {"cues": [[c.start, c.end, ""] for c in cues], "texts": [canon(c.raw) for c in cues], "shifts": [0] * 3}))
        records = [("read", json.loads(line)) for line in (d / "trace.jsonl").read_text().splitlines()]
        v = tracks.Variant(SimpleNamespace(variant="subtitles", d=d, records=records, events=[], transcribed=False,
                                                hybrid=False))
        c = {"tracks": [], "matchings": [], "data": {}}
        v.read(c)
        v.made.update((t["id"], t) for t in c["tracks"])  # as Variant.stages has the stages before
        v.source(c)
        made = {t["id"]: t["items"] for t in c["tracks"]}
        self.assertEqual([(i["text"], i["attrs"].get("was"), i["attrs"].get("why")) for i in made["subtitles.src.raw"]],
                         [("くっ… ２班 まだか！", "（荒巻）くっ… ２班 まだか！", "label"),
                          ("佐川重工だ", "佐川(さがわ)重工だ", "reading"), ("少佐", None, None)])
        self.assertEqual([i["from"] for i in made["subtitles.src.lines"]],
                         [[f"subtitles.src.raw/{k}"] for k in range(3)])
        self.assertNotIn("changed", c["data"]["read"][0])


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
        # The trace cut at the same point: its note of the pair starting (not by time: both run in whole ms, on clocks
        # of their own, so a stubbed run's later notes can share the event's time)
        notes = (d / "trace.jsonl").read_text().splitlines(keepends=True)
        cut_at = next(k for k, line in enumerate(notes)
                      if (r := json.loads(line)).get("kind") == "stage" and r.get("id") == "pair")
        (d / "trace.jsonl").write_text("".join(notes[:cut_at + 1]) + notes[cut_at + 1][:30])
        b = bundle.build(cut, 1, state="running")
        manifest = load(b / "manifest.json")
        self.assertEqual(manifest["state"], "running")
        self.assertEqual(stage(b, "pair", "transcript", "subtitles")["state"], "active")
        self.assertEqual(stage(b, "influence", "transcript", "subtitles")["state"], "pending")
        self.assertEqual(stage(b, "layer", "transcript", "subtitles")["state"], "pending")
        self.assertEqual(stage(b, "align", "transcript")["state"], "done")
        self.assertEqual(bundle.validate(b), [])
        # The run ended without the job saying so (stopped): nothing is left pending, and where it was says so.
        b = bundle.build(cut, 1, state="failed")
        stopped = stage(b, "pair", "transcript", "subtitles")
        self.assertEqual((stopped["state"], stopped["error"]), ("failed", "interrupted"))
        self.assertEqual(stage(b, "influence", "transcript", "subtitles")["state"], "skipped")
        self.assertNotIn("pending", {s["state"] for s in load(b / "manifest.json")["stages"]})
        self.assertEqual(bundle.validate(b), [])

    def test_only_one_translation_scored_shares_nothing(self):
        for id in ("pair", "influence", "layer"):
            self.assertEqual(stage(self.bundle, id, "transcript", "subtitles")["shared"], [])

    def test_validate_finds_each_kind_of_break(self):
        def dangling_from(b, m):
            f = next(f for f in (b / "stages").glob("*.json") if any(i["from"] for t in load(f)["tracks"]
                                                                     for i in t.get("items", [])))
            data = load(f)
            linked = next(i for t in data["tracks"] for i in t.get("items", []) if i["from"])
            linked["from"] = ["transcript.src.lines/999"]
            f.write_text(json.dumps(data))

        def dangling_relation(b, m):
            m["relations"]["transcript"][0]["items"].append("transcript.src.lines/999")

        def matching(change):
            def broken(b, m):
                f = b / stage(b, "influence", "transcript", "subtitles")["file"]
                data = load(f)
                change(data["matchings"][0])
                f.write_text(json.dumps(data))
            return broken

        def stage_order(b, m):
            m["stages"][2], m["stages"][3] = m["stages"][3], m["stages"][2]

        def another_file(b, m):
            files = [s for s in m["stages"] if s["file"]]
            files[-1]["file"] = files[-2]["file"]

        breaks = {"a dangling from": dangling_from, "a dangling relation item": dangling_relation,
                  "a dangling matching ref": matching(lambda x: x["rows"][0].update(ref="transcript.src.words/999")),
                  "a matrix of the wrong shape": matching(lambda x: x["matrices"]["allowed"].pop()),
                  "stages out of order": stage_order, "another stage's file": another_file}
        for name, change in breaks.items():
            with self.subTest(name):
                b = self.temp() / "bundle"
                shutil.copytree(self.bundle, b)
                manifest = load(b / "manifest.json")
                change(b, manifest)
                (b / "manifest.json").write_text(json.dumps(manifest))
                self.assertNotEqual(bundle.validate(b), [])

    def test_a_stage_that_could_not_be_made_is_a_problem(self):
        broken = self.temp() / "run"
        shutil.copytree(self.run_dir, broken, ignore=shutil.ignore_patterns("bundle*"))
        with patch.object(tracks.Variant, "align", side_effect=RuntimeError("a bug")):
            b = bundle.build(broken, 1, state="done")
        self.assertEqual(load(b / stage(b, "align", "transcript")["file"])["data"]["problems"], ["RuntimeError: a bug"])
        self.assertIn("stages/align.transcript.json: could not be made whole: RuntimeError: a bug", bundle.validate(b))

    def test_what_the_command_line_knew(self):
        given = self.temp() / "run"
        shutil.copytree(self.run_dir, given, ignore=shutil.ignore_patterns("bundle*"))
        about = {"film": {"path": "/films/a.mkv", "length_ms": 1_200_000, "clip": [60_000, 80_000]},
                 "options": {**OPTIONS, "source": "transcript", "hybrid": None, "relay": False},
                 "select": {"tracks": {"audio": []}, "decisions": {}, "overrides": {}, "chosen": {}},
                 "git": {"commit": "a" * 40, "dirty": False}, "engines": {"pair": "overlap-0"}}
        (given / "run.json").write_text(json.dumps(about))
        b = bundle.build(given, 1, state="done")
        manifest = load(b / "manifest.json")
        # duration_ms: the audio's, whose timeline everything is on; length_ms: the whole film's
        self.assertEqual((manifest["film"], manifest["options"]),
                         ({**about["film"], "duration_ms": bundle.wav_ms(given / "inputs" / "audio.wav")},
                          about["options"]))
        self.assertGreater(manifest["film"]["duration_ms"], 10_000)
        self.assertIsNone(manifest["launch"])
        self.assertEqual(load(b / stage(b, "select")["file"])["data"], about["select"])
        self.assertEqual((manifest["git"], manifest["engines"]), (about["git"], about["engines"]))  # what made the run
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


class Estimating(FakeAligner):
    """An aligner whose cost is an estimate, as the relayed one's is: $0.01 a call, noted as align.estimate."""

    usd_per_s = 0.001

    def emissions(self, audio, columns):
        from learnsubs import trace
        self.gpu_seconds += 10.0
        trace.note("align.estimate", usd=0.01, audio_s=len(audio) / 16000)
        return super().emissions(audio, columns)


@unittest.skipUnless(HAS_FFMPEG, "needs ffmpeg and ffprobe")
@unittest.skipUnless(HAS_TORCH, "needs torch (align.py)")
class EstimatedSpendTest(Temp):
    def test_an_alignment_whose_spend_is_an_estimate_says_so_on_its_stage_only(self):
        root = self.temp()
        make_inputs(root)
        run_dir = make_run(root, "subtitles", aligner=Estimating())
        b = bundle.build(run_dir, 1, state="done")
        self.assertEqual(bundle.validate(b), [])
        manifest = load(b / "manifest.json")
        align = stage(b, "align", "subtitles")
        self.assertEqual(align["estimated"], ["usd"])
        self.assertGreaterEqual(align["usd"], 0.01)
        self.assertEqual([s["id"] for s in manifest["stages"] if "estimated" in s], ["align"])


class Holding(FakeAligner):
    """An aligner that looked for its first line's words again, having first found them before the line's cue."""

    def align_lines(self, em, frame_s, cues_words, offsets):
        return {**super().align_lines(em, frame_s, cues_words, offsets), "before_cue": 1,
                "moved": [{"line": 0, "why": "before-cue", "was": [0.52, 0.94]}]}


@unittest.skipUnless(HAS_FFMPEG, "needs ffmpeg and ffprobe")
@unittest.skipUnless(HAS_TORCH, "needs torch (align.py)")
class HeldLineTest(Temp):
    def test_a_line_alignment_held_to_its_cue_says_why_and_where_it_was_found(self):
        root = self.temp()
        make_inputs(root)
        b = bundle.build(make_run(root, "subtitles", aligner=Holding()), 1, state="done")
        self.assertEqual(bundle.validate(b), [])
        first, second = all_tracks(b)["subtitles.src.lines"]["items"][:2]
        self.assertEqual((first["attrs"]["held"], first["attrs"]["found"]), ("before-cue", [520, 940]))
        self.assertNotIn("held", second["attrs"])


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
                     {"kind": "influence.merge", "dir": "gloss-en", "into": 0, "from": [0, 1], "why": "crossed",
                      "answers": [[0.66, 0.47]]},
                     {"kind": "influence.raw", "dir": "gloss-en", "unit": 0, "scores": [[0.9, 0.1], [0.2, 0.8]]}]
            job = SimpleNamespace(d=d, variant="transcript", transcribed=True, events=[],
                                  records=[("influence", n) for n in notes],
                                  dir=lambda t: td if t == "gloss" else None)
            contents = tracks.Variant(job).stages()[("influence", "gloss")]
        merged_track, boundaries = contents["tracks"]
        self.assertEqual(merged_track["items"][0]["from"], ["transcript.gloss.units/0", "transcript.gloss.units/1"])
        self.assertEqual(merged_track["items"][0]["attrs"]["why"], "crossed")
        self.assertEqual(merged_track["items"][0]["attrs"]["answers"], [[0.66, 0.47]])  # how likely each way
        self.assertEqual(merged_track["items"][1]["from"], ["transcript.gloss.units/2"])
        self.assertEqual([i["attrs"]["reason"] for i in boundaries["items"]], ["uncrossed", "length"])
        m = contents["matchings"][0]
        self.assertEqual([r["ref"] for r in m["rows"]], ["transcript.src.words/0", "transcript.src.words/1"])
        self.assertEqual([c["ref"] for c in m["cols"]], ["transcript.gloss.words/0", "transcript.gloss.words/1"])
        self.assertEqual(m["matrices"]["raw"], [[0.9, 0.1], [0.2, 0.8]])


class DeclinedCutTest(unittest.TestCase):
    """What the transcript's lines did besides cutting, in the transcribe stage's data: the fragments joined and the
    translation's cuts not made, as the trace notes them."""

    def test_the_cuts_not_made_are_beside_the_joined_fragments(self):
        joined = {"kind": "transcribe.joined", "at": 5, "t": 926655, "to": 926390, "text": "泳い", "next": "よ。",
                  "why": "fragment: 0.22 s, ends mid-sentence, the next 0.00 s on"}
        declined = {"kind": "transcribe.declined", "at": 6, "t": 84050, "text": "特殊部隊設立の予算が審議会を",
                    "next": "通過したと言ったろ。", "cut": {"index": 12, "t": 83959},
                    "why": "runs on: at no mark, the next word 0.08 s later, the two pieces 3.72 s together"}
        with tempfile.TemporaryDirectory() as temp:
            job = SimpleNamespace(d=Path(temp), variant="transcript", transcribed=True, events=[],
                                  records=[("transcribe", joined), ("transcribe", declined)], dir=lambda t: None)
            data = tracks.Variant(job).stages()[("transcribe", None)]["data"]
        strip = lambda note: {k: v for k, v in note.items() if k not in ("kind", "at")}
        self.assertEqual(data, {"joined": [strip(joined)], "declined": [strip(declined)]})


class PlacementTest(unittest.TestCase):
    """The supplied subtitles' lines where pairing put them, from a job directory written by hand."""

    def contents(self, moved: bool) -> dict:
        with tempfile.TemporaryDirectory() as temp:
            d = Path(temp)
            (td := d / "translations" / "subtitles-en").mkdir(parents=True)
            (d / "kept").mkdir()
            cues = [(1000, 2000, "Hello."), (3000, 4000, "Goodbye.")]
            (d / "translations" / "tr.srt").write_text(srt(cues), encoding="utf-8")
            (td / "tr.srt").write_text(srt(cues), encoding="utf-8")
            (d / "kept" / "tr.before-sync.srt").write_text(srt([cues[0], (3000, 4000, "So long.")]), encoding="utf-8")
            (td / "src_aligned.json").write_text(json.dumps({"cues": [
                {"start": 1.4, "end": 2.4, "offset": 0.4, "text": "a", "words": []},
                {"start": 3.4, "end": 4.4, "offset": 0.4, "text": "b", "words": []}]}))
            (td / "units.json").write_text(json.dumps([
                {"id": k, "start": a / 1000, "end": b / 1000, "src_text": "", "tr_text": text, "src_words": [],
                 "tr_words": [{"surface": text, "core": text, "cue": k}]} for k, (a, b, text) in enumerate(cues)]))
            notes = [{"kind": "pair.placement", "dir": "subtitles-en", "moved": moved, "z_moved": 1.0, "z_kept": 2.0}]
            job = SimpleNamespace(d=d, variant="subtitles", transcribed=False, events=[],
                                  records=[("pair", n) for n in notes],
                                  dir=lambda t: td if t == "subtitles" else None)
            made = tracks.Variant(job)
            return {**made.stages(), "relations": made.relations()}

    def test_moved_lines_take_their_source_lines_shift_and_kept_ones_do_not(self):
        for moved, shift in ((True, 400), (False, 0)):
            with self.subTest(moved=moved):
                c = self.contents(moved)
                lines = c[("text", "subtitles")]["tracks"][-1]["items"]
                [placed] = [t for t in c[("pair", "subtitles")]["tracks"] if t["id"] == "subtitles.subtitles.placed"]
                self.assertEqual([p["t0"] - line["t0"] for p, line in zip(placed["items"], lines)], [shift, shift])
                [role] = [r for r in c["relations"] if r["role"].startswith("layer-")]
                self.assertEqual(role["role"], "layer-moved" if moved else "layer-kept")

    def test_a_line_no_line_as_read_had_is_unlinked(self):
        lines = self.contents(True)[("text", "subtitles")]["tracks"][-1]["items"]
        self.assertEqual([(line["from"], line["attrs"].get("unlinked")) for line in lines],
                         [(["subtitles.subtitles.raw/0"], None), ([], True)])


class GlossLinesTest(unittest.TestCase):
    """A gloss's lines as pairing reads and the layer stores them, a line for each source line (the audit's case: two
    overlapping source lines glossed alike, and one glossed without a letter), from a job directory written by hand."""

    def test_each_gloss_line_is_a_line_and_placed_and_every_unit_comes_from_them(self):
        from learnsubs import langs
        from learnsubs.pair import pair_section
        src = [(1000, 3000, "うん"), (2000, 4000, "はい"), (6000, 7000, "……っ！")]
        gloss = [(a, b, text) for (a, b, _), text in zip(src, ("Yes.", "Yes.", "—!"))]
        with tempfile.TemporaryDirectory() as temp:
            d = Path(temp)
            (td := d / "translations" / "gloss-en").mkdir(parents=True)
            (d / "layers").mkdir()
            (d / "layers" / "source.json").write_text(json.dumps(
                {"cues": [[a, b, 0] for a, b, _ in src], "texts": [t for *_, t in src], "shifts": [0, 0, 0]}))
            (d / "translations" / "gloss.srt").write_text(srt(gloss), encoding="utf-8")
            (td / "tr.srt").write_text(srt(gloss), encoding="utf-8")
            (td / "src_aligned.json").write_text(json.dumps({"cues": [
                {"start": a / 1000, "end": b / 1000, "offset": 0, "text": t,
                 "words": [{"surface": t, "core": t, "start": a / 1000, "end": b / 1000}]} for a, b, t in src]}))
            with quiet():
                pair_section(td, langs.get("ja"), gloss=True)
            job = SimpleNamespace(d=d, variant="transcript", transcribed=True, events=[], records=[],
                                  dir=lambda t: td if t == "gloss" else None)
            stages = tracks.Variant(job).stages()
        made = {t["id"]: t for c in stages.values() for t in c["tracks"]}
        self.assertEqual([i["text"] for i in made["transcript.gloss.lines"]["items"]], ["Yes.", "Yes.", "—!"])
        self.assertEqual([i["text"] for i in made["transcript.gloss.placed"]["items"]], ["Yes.", "Yes.", "—!"])
        ids = {f"{t['id']}/{i['id']}" for t in made.values() for i in t["items"]}
        units = made["transcript.gloss.units"]["items"]
        self.assertEqual([u["from"] for u in units],
                         [["transcript.src.lines/0", "transcript.src.lines/1", "transcript.gloss.placed/0",
                           "transcript.gloss.placed/1"], ["transcript.src.lines/2", "transcript.gloss.placed/2"]])
        self.assertEqual([ref for u in units for ref in u["from"] if ref not in ids], [])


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


class HalfWrittenTest(unittest.TestCase):
    """A subtitle file the job has opened but not yet written: read mid-run, it is no lines yet, not a problem."""

    def test_an_empty_srt_has_no_lines(self):
        with tempfile.TemporaryDirectory() as temp:
            td = Path(temp)
            (td / "tr.srt").write_text("", encoding="utf-8")
            self.assertEqual(tracks.read_srt(td / "tr.srt"), [])
            self.assertEqual(tracks.translation_lines(td / "tr.srt"), [])
            # place reads tr.srt before it looks at the variant (none here): nothing placed yet
            self.assertEqual(tracks.Variant.place(None, {}, "gloss", td), {"items": []})

    def test_a_jsonl_line_cut_mid_character_is_left_out(self):
        with tempfile.TemporaryDirectory() as temp:
            events = Path(temp) / "events.jsonl"
            events.write_bytes('{"a": 1}\n{"text": "吸い殻"}'.encode()[:-4])  # 殻 cut after its first byte
            self.assertEqual(bundle.read_jsonl(events), [{"a": 1}])


if __name__ == "__main__":
    unittest.main()
