"""Offline pipeline contract: independent translations, one shared source alignment.

uv run --no-project --with pysubs2 --with cryptography --with httpx --with numpy --with modal python -m unittest discover -s tests
"""
import asyncio
import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

import httpx
import numpy as np

from learnsubs import gloss, influence, langs, readings, serve, sync, transcribe
from learnsubs.sealed import seal, unseal
from learnsubs.text import Cue, _core, clean_tr, load_cues
from learnsubs.timings import crc


SRT = "1\n00:00:01,000 --> 00:00:02,000\n{}\n"
LANG = SimpleNamespace(code="fr", name="French", clean=clean_tr, cue_sep=" ", aids=None)
FIXTURES = Path(__file__).parent / "fixtures"
# The units a job made at ad975da, before a job made its source first (resolved). Written once, with GOLDEN=write in
# the environment: a later change is held to it, and doesn't write it again.
UNITS_BEFORE = FIXTURES / "units-before-source-first.json"


def lines(*texts):
    """An SRT of one-second lines, each starting as the one before it ends, from 0:01."""
    return "".join(f"{i}\n00:00:{i:02},000 --> 00:00:{i + 1:02},000\n{text}\n\n" for i, text in enumerate(texts, 1))


def resolved(uploaded):
    """Each translation's units, by its kind, with the source words they refer to written out as
    [cue, runs, start, end, read]: the same whatever the layers' roles and the order the source stores its words in."""
    words = uploaded["source"]["words"]

    def unit(u):
        return {"start": u["start"], "end": u["end"],
                "src": [[w["cue"], w["runs"], w["start"], w["end"], w.get("read", ["", ""])] for w in map(words.__getitem__, u["src"])],
                "tr": u["tr"], "influence": u["influence"]}

    return {layer["kind"]: [unit(u) for u in layer["units"]]
            for layer in uploaded.values() if layer["format"] == "learnsub-translation"}


def released(spans, rate=1.0, late=0, step=(float("inf"), 0)):
    """Spans (ms) as subtitles made for another release time them: from step's t0 (ms) of the audio on, its d ms later
    (that release has d ms more there), then run `rate` times slower (another frame rate) and `late` ms late."""
    t0, d = step
    return [(round((start + d * (start >= t0)) * rate + late), round((end + d * (start >= t0)) * rate + late))
            for start, end in spans]

# The gloss prompt as it was when glosses were always English: unchanged, so cached glosses stay valid.
ENGLISH_PROMPT = """You write a gloss of French film subtitles for people learning French: a very direct English translation of each line.

Translate as literally as readable English allows. Keep each French word's own meaning rather than an idiomatic
equivalent, keep the order of ideas where English permits, and don't add, drop or smooth over anything that is
said. Keep names as they are. Each line is translated on its own; the lines before it are only context.

Lines to translate (index: text):
0: Bonjour

Reply with JSON only: {"lines": [...1 strings, one English line per index, in order...]}"""


class GlossFileTest(unittest.TestCase):
    def test_gloss_generation_keeps_supplied_english(self):
        with tempfile.TemporaryDirectory() as temp:
            d = Path(temp)
            (d / "src.srt").write_text(SRT.format("Bonjour"))
            (d / "tr.srt").write_text(SRT.format("Hello"))

            async def batch(*args):
                return ["Good day"]

            with patch.object(gloss, "CACHE", d / "cache"), patch.object(gloss, "api_key", return_value="offline"), \
                    patch.object(gloss, "gloss_batch", batch):
                asyncio.run(gloss.gloss_srt(d, LANG))
            self.assertEqual((d / "tr.srt").read_text(), SRT.format("Hello"))
            self.assertIn("Good day", (d / "gloss.srt").read_text())

    def prompt(self, target):
        """The prompt gloss_batch sends for one cue, answered offline."""
        sent = []

        class Client:
            async def post(self, url, json):
                sent.append(json)
                answer = {"choices": [{"message": {"content": '{"lines": ["x"]}'}}]}
                return SimpleNamespace(status_code=200, json=lambda: answer)

        with tempfile.TemporaryDirectory() as temp, patch.object(gloss, "CACHE", Path(temp)):
            out = asyncio.run(gloss.gloss_batch(Client(), asyncio.Semaphore(1), LANG, langs.translation(target), [],
                                                [Cue(0, 1, "Bonjour")], gloss.Tally()))
        self.assertEqual(out, ["x"])
        return sent[0]["messages"][0]["content"]

    def test_english_prompt_is_unchanged(self):
        self.assertEqual(self.prompt("en"), ENGLISH_PROMPT)

    def test_prompt_asks_for_the_target_language(self):
        prompt = self.prompt("de")
        self.assertNotIn("English", prompt)
        self.assertIn("a very direct German translation of each line", prompt)
        self.assertIn("one German line per index", prompt)
        self.assertEqual(prompt, ENGLISH_PROMPT.replace("English", "German"))

    def test_unknown_target_is_rejected(self):
        for target in ("xx", "EN", "zh-Hant", "und", None):
            with self.subTest(target=target), self.assertRaisesRegex(ValueError, "translation language"):
                asyncio.run(gloss.gloss_srt(Path("unused"), LANG, target=target))


class PipelineTranslationsTest(unittest.TestCase):
    def produce(self, english, invalid_matrix=False, format_version=5,
                native=True, lang=LANG, said="Bonjour", duration="120", padding=0, gpu_seconds=0.0, family=None,
                source=SRT.format("Bonjour"), translation=SRT.format("Hello there"), activity=None, offset_stats=None,
                score=None, truth=None, offsets=None, gloss_srt=SRT.format("Good day"), **job_fields):
        """The layers uploaded, by role, and the events. job_fields: the job's target, trLanguage or minutes, when given.
        native=False: no source subtitles, so transcription, run for real but for the transcriber's answers (`said`),
        with alignment and MMS unimportable. family: the sealed bytes `base` serves. source, translation: the subtitle
        files; activity: the audio's speech activity (sync.activity); offset_stats and score: the alignment's. truth:
        where the speech is, (start, end) ms: the alignment then finds a cue starting within 0.3 s of a start of it, and
        recognises its words well (0.6), and no other (0.1). offsets: the shift (s) the alignment finds for each line,
        which it and its word are moved by. gloss_srt: the gloss written. self.sung: the songs transcription was told
        of (s)."""
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        d = Path(self.tmp.name) / "job"
        d.mkdir()
        self.aligned = 0
        self.glossed, self.scored, self.transcribers = [], [], []
        self.spent = spent = []  # (kind, usd, generated)
        self.logs, self.src_at_align, self.sung = [], None, None
        self.written, self.at_gloss = {}, {}  # file name: (bytes, st_mtime_ns), as as_srt wrote it and as gloss read it
        events, uploaded = [], {}

        self.input_fetches = []

        def fetch(url, path, limit=None):
            if url == "family-source":
                self.base_fetched = getattr(self, "base_fetched", 0) + 1
                return path.write_bytes(family)
            self.input_fetches.append(url)
            path.write_text({"source": source, "english": translation, "audio": "audio"}[url]
                            + ("\n2\n00:00:03,000 --> 00:00:04,000\n" + "x" * padding + "\n") * bool(padding) * (url != "audio"))

        def command(args, **kwargs):
            if args[0] == "ffmpeg":
                Path(args[-1]).write_bytes(b"audio")
            return SimpleNamespace(stdout=duration)

        def align(_, directory, lang, spend):
            self.aligned += 1
            spend(0.004)  # a reading aid
            self.src_at_align = (directory / "src.srt").read_bytes()
            loaded = load_cues(directory / "src.srt", lang.clean)
            fits = [truth is not None and any(abs(c.start - start) <= 300 for start, _ in truth) for c in loaded]
            stats = offset_stats if truth is None else {"cues_used": len(loaded), "within_0.3s": sum(fits) / len(loaded)}
            spans = [(round(c.start / 1000 + shift, 3), round(c.end / 1000 + shift, 3), shift)
                     for c, shift in zip(loaded, offsets or [0] * len(loaded), strict=True)]
            cues = [{"start": start, "end": end, "offset": shift, "text": c.text,
                     "words": [{"surface": c.text, "core": _core(c.text), "start": start, "end": end,
                                **({} if truth is None and score is None else
                                   {"score": score if truth is None else 0.6 if fit else 0.1})}]}
                    for c, (start, end, shift), fit in zip(loaded, spans, fits)]
            (directory / "src_aligned.json").write_text(json.dumps(
                {"cues": cues, **({} if stats is None else {"offset_stats": stats})}))

        def clip(client, wav, a, b, lang, prompt=None):
            self.transcribers.append(lang.transcriber)
            return {"segments": [{"text": said, "start": 1, "end": 2}], "words": [{"word": said, "start": 1, "end": 1.9}],
                    "usage": {"cost": 0.03}}

        def chunks(wav, total, cues=(), songs=()):
            self.sung = list(songs)
            return [(0.0, 3.0)], [{"start": 0.0, "end": 3.0}]

        async def reading_aids(lang, todo, spend):
            spend(0.004)
            return [None] * len(todo), 0.004

        async def generate(directory, lang, progress, target="en", spend=None):
            self.glossed.append(target)
            self.at_gloss = {p.name: (p.read_bytes(), p.stat().st_mtime_ns) for p in map(directory.joinpath, ("src.srt", "tr.srt"))
                             if p.exists()}
            spend(0.01)
            (directory / "gloss.srt").write_text(gloss_srt)
            return 0.01

        async def influences(directory, lang, tr=None, spend=None, max_questions=None):
            self.scored.append((directory.name, tr.code, tr.name))
            spend(0.02)
            units = json.loads((directory / "units.json").read_text())
            # Distinct matrices prove independent results don't overwrite one another.
            value = float("nan") if invalid_matrix else (0.2 if units[0]["tr_text"] == "Hello there" else 0.8)
            (directory / "units_merged.json").write_text(json.dumps(units))
            prefix = directory / f"influence_jev_{influence.DEFAULT_MODE}"
            prefix.with_suffix(".json").write_text(json.dumps({str(u["id"]): [[value] * len(u["src_words"]) for _ in u["tr_words"]] for u in units}))
            Path(str(prefix) + ".cost.json").write_text('{"cost":0.02}')

        def as_srt(path, out, **kwargs):
            songs = real_as_srt(path, out, **kwargs)
            os.utime(out, ns=(1_000_000_000, 1_000_000_000))  # long ago: a rewrite, however quick, changes it
            self.written[out.name] = (out.read_bytes(), out.stat().st_mtime_ns)
            return songs

        real_as_srt = serve.as_srt

        def upload(url, *, content, **kwargs):
            uploaded[url] = unseal(content, "12" * 32)
            return SimpleNamespace(status_code=200, raise_for_status=lambda: None)

        rep = SimpleNamespace(
            send=lambda *batch, **kwargs: events.extend(batch) or True, stage=lambda *args, **kwargs: None,
            spend=lambda kind, usd, generated=False: spent.append((kind, usd, generated)),
            log=lambda *args: self.logs.append(args),
            upload_urls=lambda roles: {role: {"url": role, "key": f"stored/{role}"} for role in roles},
        )
        inputs = {"audio": "audio", "src_subs": "source"}
        if not native:
            del inputs["src_subs"]
        if english:
            inputs["tr_subs"] = "english"
        aligner = SimpleNamespace(
            make_aligner=lambda lang, remote=True, force=None: SimpleNamespace(gpu_seconds=gpu_seconds, usd_per_s=0.59 / 3600),
            align_section=align)
        blocked = {"learnsubs.align": None, "learnsubs.ctc.engine": None}  # a transcript never loads the aligner
        with patch.dict("sys.modules", {"learnsubs.align": aligner} if native else blocked), \
                patch.object(langs, "get", return_value=lang), patch.object(serve, "fetch", fetch), \
                patch.object(transcribe, "transcribe_clip", clip), \
                patch.object(transcribe, "sound_chunks", chunks), \
                patch.object(readings, "_annotate", reading_aids), \
                patch.object(serve.subprocess, "run", command), patch.object(serve.tempfile, "mkdtemp", return_value=str(d)), \
                patch.object(gloss, "gloss_srt", generate), patch.object(influence, "run_section", influences), \
                patch("httpx.put", upload), patch.object(serve, "as_srt", as_srt), \
                patch.object(sync, "activity", lambda wav: np.zeros(1200) if activity is None else activity):
            job = {"lang": "fr", "key": "12" * 32, "audioTrack": 7, "inputs": inputs, "formatVersion": format_version,
                   **job_fields}
            serve.run(job, rep)
        self.assertEqual(self.aligned, int(native))
        self.assertEqual(len(self.transcribers), int(not native))
        self.assertFalse(d.exists())  # the work dir, caches and all
        self.done = next(event for event in events if event["type"] == "done")
        return uploaded, events

    def family_source(self, key, **more):
        """The first source of a family, as `base` serves it, opened with `key`."""
        return seal({"format": "learnsub-source", "version": 5, "lang": "fr", "cues": [], "shifts": [], "texts": [],
                     "words": [], **more}, key)

    def test_a_new_source_in_a_family_makes_everything_and_doesnt_add_to_the_stored_source(self):
        self.base_fetched = 0
        data, events = self.produce(english=True, base="family-source", family=self.family_source("12" * 32))
        self.assertEqual(self.base_fetched, 1)
        self.assertEqual(set(data), {"source", "translation-0", "translation-1"})
        done = next(e for e in events if e["type"] == "done")
        self.assertEqual((done["source"]["key"], done["source"]["kind"]), ("stored/source", "subtitles"))

    def test_a_new_source_keeps_saying_it_transcribed(self):
        _, events = self.produce(english=False, native=False, lang=langs.get("fa"), said="سلام",
                                 base="family-source", family=self.family_source("12" * 32, lang="fa"))
        self.assertEqual(next(e for e in events if e["type"] == "done")["source"]["kind"], "transcript")

    def test_a_key_that_doesnt_open_the_family_fails_before_anything_is_fetched_or_paid_for(self):
        with self.assertRaisesRegex(serve.Refused, "key") as caught:
            self.produce(english=True, base="family-source", family=self.family_source("34" * 32))
        self.assertEqual(caught.exception.code, "keyMismatch")
        self.assertEqual(self.input_fetches, [])
        self.assertEqual((self.transcribers, self.glossed, self.aligned, self.spent), ([], [], 0, []))

    def test_a_family_in_another_language_or_a_layer_that_is_no_source_fails_before_any_spend(self):
        with self.assertRaisesRegex(ValueError, "spoken"):
            self.produce(english=True, base="family-source", family=self.family_source("12" * 32, lang="de"))
        self.assertEqual((self.input_fetches, self.spent), ([], []))
        with self.assertRaisesRegex(ValueError, "source"):
            self.produce(english=True, base="family-source", family=self.family_source("12" * 32, format="learnsub-translation"))
        self.assertEqual((self.input_fetches, self.spent), ([], []))

    def test_transcription_only_job_never_imports_the_aligner_for_any_transcriber(self):
        cases = [(langs.get("fr"), "Bonjour"), (langs.get("fa"), "سلام")]
        self.assertEqual({lang.transcriber for lang, _ in cases}, {langs.MAI, "elevenlabs/scribe-v2"})
        for lang, said in cases:
            with self.subTest(transcriber=lang.transcriber):
                data, events = self.produce(english=True, native=False, lang=lang, said=said)
                self.assertEqual(self.transcribers, [lang.transcriber])
                self.assertEqual(data["source"]["texts"], [said])
                self.assertIn({"type": "generated", "sides": ["src", "gloss"]}, events)

    def test_spend_is_reported_by_kind_as_it_is_paid(self):
        self.produce(english=True, native=False, lang=langs.get("fa"), said="سلام")
        self.assertEqual(self.spent, [("transcribe", 0.03, True), ("gloss", 0.01, True), ("readings", 0.004, False),
                                      ("influence", 0.02, False), ("influence", 0.02, False)])
        self.produce(english=True)  # supplied subtitles: CTC alignment, on Modal's GPU
        self.assertEqual([kind for kind, *_ in self.spent], ["gloss", "readings", "align", "influence", "influence"])

    def test_reading_aids_and_gpu_time_are_separate_kinds(self):
        self.produce(english=True, gpu_seconds=3600)
        self.assertIn(("readings", 0.004, False), self.spent)
        self.assertIn(("align", 0.59, False), self.spent)

    def test_subtitles_much_longer_than_claimed_fail_before_any_paid_work(self):
        with self.assertRaisesRegex(ValueError, "characters of dialogue"):
            self.produce(english=True, srcChars=10, padding=300)
        self.assertEqual((self.transcribers, self.glossed, self.aligned, self.spent), ([], [], 0, []))
        with self.assertRaisesRegex(ValueError, "the translation subtitles have 311 characters of dialogue"):
            self.produce(english=True, trChars=10, padding=300)
        self.assertEqual(self.spent, [])
        for claimed in ("10", True, -1, {}):
            with self.subTest(srcChars=claimed), self.assertRaisesRegex(ValueError, "srcChars"):
                self.produce(english=True, srcChars=claimed)

    def test_honest_character_claims_pass(self):
        n, m = len("Bonjour"), len("Hello there")
        self.produce(english=True, srcChars=n, trChars=m)
        self.produce(english=True, srcChars=int(n * 0.95), trChars=int(m * 0.95))
        self.produce(english=True, srcChars=n, trChars=m, padding=150)  # within the slack

    def test_counts_are_dialogue_code_points_as_the_browser_counts_them(self):
        path = Path(self.tmp_path()) / "x.srt"
        path.write_text(SRT.format("{\\i1}" + "\U00020000\U0001F600" * 50 + "{\\i0}"), encoding="utf-8")
        self.assertEqual(serve.dialogue_chars(path), 100)

    def tmp_path(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        return tmp.name

    def test_audio_much_longer_than_claimed_fails_before_any_paid_work(self):
        with self.assertRaisesRegex(serve.Refused, "the audio is 10.0 min long, more than the 5 min") as caught:
            self.produce(english=True, native=False, duration="600", minutes=5)
        self.assertEqual(caught.exception.code, "audioLonger")
        self.assertEqual((self.transcribers, self.glossed, self.aligned, self.spent), ([], [], 0, []))
        for claimed in (8, 8.2, 30):  # 10 min fits 8 min * 1.1 + 2
            with self.subTest(minutes=claimed):
                self.produce(english=True, duration="600", minutes=claimed)
        for claimed in ("10", True, -1, {}):
            with self.subTest(minutes=claimed), self.assertRaisesRegex(ValueError, "minutes"):
                self.produce(english=True, minutes=claimed)

    def test_only_format_5_is_made(self):
        for version in (None, 0, 1, 2, 3, 4, 6, True, "5"):
            with self.subTest(version=version), self.assertRaisesRegex(ValueError, "version"):
                self.produce(english=True, format_version=version)
            self.assertEqual((self.aligned, self.spent), (0, []))

    def test_invalid_model_output_is_rejected_before_publishing(self):
        with self.assertRaises(ValueError):
            self.produce(english=True, invalid_matrix=True)

    def test_job_without_target_glosses_and_scores_in_english(self):
        self.produce(english=True)
        self.assertEqual(self.glossed, ["en"])
        self.assertEqual(self.scored, [("subtitles-en", "en", "English"), ("gloss-en", "en", "English")])

    def test_uploads_a_source_and_a_layer_for_each_of_its_translations(self):
        layers, events = self.produce(english=True, target="en", trLanguage="en")
        translation = lambda kind, text, tr, value: {
            "format": "learnsub-translation", "version": 5, "kind": kind, "language": "en",
            "cues": [[1000, 2000, crc(text)]], "texts": [text],
            "units": [{"start": 1, "end": 2, "src": [0], "tr": tr, "influence": [[value], [value]]}]}
        self.assertEqual(layers, {
            "source": {"format": "learnsub-source", "version": 5, "lang": "fr", "cues": [[1000, 2000, crc("Bonjour")]],
                       "shifts": [0], "texts": ["Bonjour"], "words": [{"cue": 0, "runs": [0, 7], "start": 1, "end": 2}]},
            "translation-0": translation("subtitles", "Hello there", [[0, [0, 5]], [0, [6, 11]]], 0.2),
            "translation-1": translation("gloss", "Good day", [[0, [0, 4]], [0, [5, 8]]], 0.8)})
        self.assertIn({"type": "generated", "sides": ["gloss"]}, events)

    def test_a_source_keeps_the_shift_alignment_found_for_each_line(self):
        layers, _ = self.produce(english=False, offsets=[0.2, -1.5], source=lines("Bonjour", "Merci"))
        self.assertEqual((layers["source"]["cues"], layers["source"]["shifts"]),
                         ([[1000, 2000, crc("Bonjour")], [2000, 3000, crc("Merci")]], [0.2, -1.5]))
        self.assertEqual([(w["cue"], w["start"], w["end"]) for w in layers["source"]["words"]], [(0, 1.2, 2.2), (1, 0.5, 1.5)])

    def test_a_transcripts_lines_have_a_shift_of_0(self):
        layers, _ = self.produce(english=False, native=False, lang=langs.get("fr"))
        self.assertEqual((layers["source"]["version"], layers["source"]["shifts"]), (5, [0]))

    def test_a_job_makes_the_units_it_made_before_source_first(self):
        """Three lines each way, each starting as the one before it ends, and found 0.2 s late, 0.2 s late and 0.3 s
        early: the second and third are then spoken over each other for 0.5 s, so they and their translations are one
        unit, where their own times would make three. A translation line goes with its nearest source line."""
        uploaded, _ = self.produce(english=True, offsets=[0.2, 0.2, -0.3],
                                   source=lines("Bonjour", "Merci beaucoup", "Au revoir"),
                                   translation=lines("Hello there", "Thanks a lot", "Goodbye"),
                                   gloss_srt=lines("Good day", "Thanks much", "To the seeing again"))
        made = json.loads(json.dumps(resolved(uploaded)))
        if os.environ.get("GOLDEN") == "write":
            UNITS_BEFORE.write_text("{\n" + ",\n".join(  # a unit to a line
                f' "{kind}": [\n' + ",\n".join("  " + json.dumps(unit) for unit in units) + "\n ]"
                for kind, units in made.items()) + "\n}\n")
        self.assertEqual(made, json.loads(UNITS_BEFORE.read_text()))
        self.assertEqual([len(units) for units in made.values()], [2, 2])  # by their own times, three each

    def test_done_names_each_layer_with_its_engine_and_counts(self):
        layers, _ = self.produce(english=True, target="de", trLanguage="es")
        self.assertEqual(self.done, {
            "type": "done", "formatVersion": 5,
            "source": {"key": "stored/source", "kind": "subtitles", "engine": {"align": serve.align_engine(LANG)},
                       "cues": 1, "words": 1},
            "translations": [
                {"key": "stored/translation-0", "kind": "subtitles", "language": "es", "provenance": "provided",
                 "engine": {"pair": serve.ENGINES["pair"], "influence": serve.ENGINES["influence"]}, "cues": 1, "units": 1},
                {"key": "stored/translation-1", "kind": "gloss", "language": "de", "provenance": "generated",
                 "engine": {"gloss": f"{gloss.MODEL} {serve.ENGINES['gloss']}", "pair": serve.ENGINES["pair"],
                            "influence": serve.ENGINES["influence"]}, "cues": 1, "units": 1}]})

    def test_the_environment_switch_names_the_forced_model(self):
        with patch.dict("os.environ"):
            os.environ.pop("LEARNSUBS_ALIGNER", None)
            self.assertEqual(serve.source_engine(LANG, False), {"align": "mms"})
            self.assertEqual(serve.source_engine(langs.get("ja"), False), {"align": "reazon-ja"})
            os.environ["LEARNSUBS_ALIGNER"] = "reazon-ja"
            self.assertEqual(serve.source_engine(LANG, False), {"align": "reazon-ja"})
            os.environ["LEARNSUBS_ALIGNER"] = "mms"
            self.assertEqual(serve.source_engine(langs.get("ja"), False), {"align": "mms"})

    def test_a_job_that_transcribed_makes_a_transcript(self):
        self.produce(english=False, native=False, lang=langs.get("fr"))
        self.assertEqual(self.done["source"]["kind"], "transcript")
        self.assertEqual(self.done["source"]["engine"], {
            "transcribe": f"{langs.MAI} {serve.ENGINES['transcribe']}", "align": serve.ENGINES["align-transcript"]})

    def test_a_source_with_reading_aids_says_what_wrote_them(self):
        self.produce(english=False, native=False, lang=langs.get("fa"), said="سلام")
        self.assertEqual(self.done["source"]["engine"]["align"],
                         f"{serve.ENGINES['align-transcript']}; {gloss.MODEL} {serve.ENGINES['readings']}")

    def test_serve_can_be_loaded_without_the_pipelines_packages(self):
        # `modal deploy` loads serve.py with modal alone (web/scripts/deploy-release.ts).
        code = "import sys, learnsubs.serve as s; sys.exit(any(m in sys.modules for m in ('learnsubs.gloss', 'pysubs2')))"
        self.assertEqual(subprocess.run([sys.executable, "-c", code]).returncode, 0)

    def test_translations_take_their_own_languages(self):
        data, _ = self.produce(english=True, target="de", trLanguage="es")
        self.assertEqual(self.glossed, ["de"])
        self.assertEqual(self.scored, [("subtitles-es", "es", "Spanish"), ("gloss-de", "de", "German")])
        self.assertEqual([(t["kind"], t["language"], t["texts"]) for t in (data["translation-0"], data["translation-1"])],
                         [("subtitles", "es", ["Hello there"]), ("gloss", "de", ["Good day"])])

    def test_gloss_into_the_spoken_language_and_unknown_subtitle_language(self):
        data, _ = self.produce(english=True, target="fr", trLanguage="und")
        self.assertEqual(self.glossed, ["fr"])
        self.assertEqual([(t["kind"], t["language"]) for t in (data["translation-0"], data["translation-1"])],
                         [("subtitles", "und"), ("gloss", "fr")])

    def test_without_subtitles_is_gloss_only(self):
        data, events = self.produce(english=False, target="ja")
        self.assertEqual(set(data), {"source", "translation-0"})
        self.assertEqual((data["translation-0"]["kind"], data["translation-0"]["language"]), ("gloss", "ja"))
        self.assertEqual(data["translation-0"]["texts"], ["Good day"])
        self.assertIn({"type": "generated", "sides": ["gloss"]}, events)
        self.assertEqual([(t["kind"], t["language"]) for t in self.done["translations"]], [("gloss", "ja")])

    def speech(self, seconds=300):
        """Speech in 1-4 s bursts over `seconds` (5 minutes), (start, end) in ms, and the audio's activity for it."""
        rng, t, spans = np.random.default_rng(0), 800, []
        while t < seconds * 1000:
            d = int(rng.uniform(1000, 4000))
            spans.append((t, t + d))
            t += d + int(rng.uniform(500, 4000))
        return spans, sync.cue_mask(spans, round(seconds / sync.FRAME_S))

    def subtitles(self, spans, text, late=0):
        """An SRT of spans `late` ms late, without the lines that would come before the start."""
        stamp = lambda ms: f"{ms // 3600000:02d}:{ms // 60000 % 60:02d}:{ms // 1000 % 60:02d},{ms % 1000:03d}"
        return "".join(f"{i}\n{stamp(s + late)} --> {stamp(e + late)}\n{text}\n\n"
                       for i, (s, e) in enumerate(spans, 1) if s + late >= 0)

    def moved(self):
        return [line for _, line, *_ in self.logs if " off the " in line]

    def cues_at_gloss(self, name):
        import pysubs2
        return [(e.start, e.end) for e in pysubs2.SSAFile.from_string(self.at_gloss[name][0].decode())]

    def pair(self, src_late, tr_late, gapless=False):
        """A job whose source has a cue per burst of speech and whose translation merges or drops every fourth: each
        `late` ms late. gapless: each translation line runs until the next one starts. Returns the spans of both."""
        spans, activity = self.speech()
        tr_spans = [span for i, span in enumerate(spans) if i % 4]
        if gapless:
            tr_spans = [(start, next_start) for (start, _), (next_start, _) in zip(tr_spans, tr_spans[1:])]
        self.produce(english=True, source=self.subtitles(spans, "Bonjour", late=src_late),
                     translation=self.subtitles(tr_spans, "Hello there", late=tr_late), activity=activity)
        return spans, tr_spans

    def test_subtitles_of_one_release_far_off_the_audio_are_both_moved_onto_it_before_anything_reads_them(self):
        spans, tr_spans = self.pair(35_200, 35_200)
        src_line, tr_line = self.moved()
        self.assertRegex(src_line, r"^src: subtitles off the audio \(\+35\.2 s\), moved \(confidence \d+\.\d\)$")
        self.assertRegex(tr_line, r"^tr: subtitles off the source \(\+35\.2 s\), moved \(confidence \d+\.\d\)$")
        self.assertEqual((self.cues_at_gloss("src.srt"), self.cues_at_gloss("tr.srt")), (spans, tr_spans))
        self.assertEqual(self.at_gloss["src.srt"][0], self.src_at_align)

    def test_a_late_source_is_moved_and_a_translation_on_the_audio_left_alone(self):
        spans, _ = self.pair(35_200, 0)
        [line] = self.moved()
        self.assertRegex(line, r"^src: subtitles off the audio \(\+35\.2 s\), moved")
        self.assertEqual(self.cues_at_gloss("src.srt"), spans)
        self.assertEqual(self.at_gloss["tr.srt"], self.written["tr.srt"])  # bytes and mtime

    def test_a_late_translation_is_moved_onto_its_source(self):
        _, tr_spans = self.pair(0, 35_200)
        [line] = self.moved()
        self.assertRegex(line, r"^tr: subtitles off the source \(\+35\.2 s\), moved")
        self.assertEqual(self.cues_at_gloss("tr.srt"), tr_spans)
        self.assertEqual(self.at_gloss["src.srt"], self.written["src.srt"])

    def test_a_late_translation_is_found_by_its_line_starts_against_the_sources(self):
        """Lines that run into each other leave no on/off pattern to compare, on the audio or on the source's cues."""
        _, tr_spans = self.pair(0, 35_200, gapless=True)
        [line] = self.moved()
        self.assertRegex(line, r"^tr: subtitles off the source \(\+35\.2 s\), moved")
        self.assertEqual(self.cues_at_gloss("tr.srt"), tr_spans)
        self.assertEqual(self.at_gloss["src.srt"], self.written["src.srt"])

    def test_synced_subtitles_reach_the_stages_untouched(self):
        self.pair(0, 0)
        self.assertEqual(self.moved(), [])
        self.assertEqual(self.at_gloss, self.written)  # bytes and mtime, both sides
        self.assertEqual(self.src_at_align, self.written["src.srt"][0])

    def test_a_transcribed_job_still_moves_its_translation_onto_the_audio(self):
        spans, activity = self.speech()
        self.produce(english=True, native=False, lang=langs.get("fr"),
                     translation=self.subtitles(spans, "Hello there", late=-20_000), activity=activity)
        [line] = self.moved()
        self.assertRegex(line, r"^tr: subtitles off the audio \(-20\.0 s\), moved")
        self.assertEqual(self.cues_at_gloss("tr.srt"), [span for span in spans if span[0] >= 20_000])

    def assertCuesNear(self, got, want, tol_ms=100):
        """The same number of cues, each within tol_ms of where it should be."""
        self.assertEqual(len(got), len(want))
        off = [(g, w) for g, w in zip(got, want) if max(abs(a - b) for a, b in zip(g, w)) > tol_ms]
        self.assertEqual(off, [])

    FPS_CUT = {"rate": 25 / sync.FILM, "late": 12_000, "step": (600_000, 8_000)}  # 25 fps, 8 s more from 10:00

    def test_a_release_at_another_frame_rate_and_cut_is_mapped_back_on_both_sides(self):
        """Both sides made for a 25 fps release (4% slower), 12 s late, with 8 s more from 10:00 of the audio: the
        source is mapped onto the audio and its translation onto the source, each in two parts."""
        spans, activity = self.speech(1200)
        tr_spans = [span for i, span in enumerate(spans) if i % 4]  # merged or dropped lines
        self.produce(english=True, source=self.subtitles(released(spans, **self.FPS_CUT), "Bonjour"),
                     translation=self.subtitles(released(tr_spans, **self.FPS_CUT), "Hello there"), activity=activity,
                     truth=spans)
        src_line, tr_line = self.moved()
        parts = r"in 2 parts \(x25/23\.976 \+12\.0 s to 10:00, x25/23\.976 \+20\.3 s after\), moved$"
        self.assertRegex(src_line, r"^src: subtitles off the audio " + parts)
        self.assertRegex(tr_line, r"^tr: subtitles off the source " + parts)
        self.assertCuesNear(self.cues_at_gloss("src.srt"), spans)
        self.assertCuesNear(self.cues_at_gloss("tr.srt"), tr_spans)
        self.assertEqual(self.at_gloss["src.srt"][0], self.src_at_align)

    def test_a_release_at_another_frame_rate_is_one_part_with_its_rate(self):
        spans, activity = self.speech(1200)
        tr_spans = [span for i, span in enumerate(spans) if i % 4]
        release = {"rate": 25 / sync.FILM, "late": 12_000}
        self.produce(english=True, source=self.subtitles(released(spans, **release), "Bonjour"),
                     translation=self.subtitles(released(tr_spans, **release), "Hello there"), activity=activity)
        src_line, tr_line = self.moved()
        self.assertRegex(src_line, r"^src: subtitles off the audio \(x25/23\.976, \+12\.0 s\), moved \(confidence \d+\.\d\)$")
        self.assertRegex(tr_line, r"^tr: subtitles off the source \(x25/23\.976, \+12\.0 s\), moved \(confidence \d+\.\d\)$")
        self.assertCuesNear(self.cues_at_gloss("src.srt"), spans)
        self.assertCuesNear(self.cues_at_gloss("tr.srt"), tr_spans)

    def test_a_translation_on_the_audio_stays_when_its_source_is_mapped_back(self):
        spans, activity = self.speech(1200)
        tr_spans = [span for i, span in enumerate(spans) if i % 4]
        self.produce(english=True, source=self.subtitles(released(spans, **self.FPS_CUT), "Bonjour"),
                     translation=self.subtitles(tr_spans, "Hello there"), activity=activity, truth=spans)
        [line] = self.moved()
        self.assertRegex(line, r"^src: subtitles off the audio in 2 parts")
        self.assertCuesNear(self.cues_at_gloss("src.srt"), spans)
        self.assertEqual(self.at_gloss["tr.srt"], self.written["tr.srt"])  # bytes and mtime

    def test_a_translation_of_another_cut_is_mapped_onto_its_source_in_two_parts(self):
        spans, activity = self.speech(1200)
        tr_spans = [span for i, span in enumerate(spans) if i % 4]
        self.produce(english=True, source=self.subtitles(spans, "Bonjour"), activity=activity, truth=spans,
                     translation=self.subtitles(released(tr_spans, step=(600_000, 8_000)), "Hello there"))
        [line] = self.moved()
        self.assertRegex(line, r"^tr: subtitles off the source in 2 parts \(\+0\.0 s to 10:00, \+8\.0 s after\), moved$")
        self.assertEqual(self.cues_at_gloss("tr.srt"), tr_spans)
        self.assertEqual(self.at_gloss["src.srt"], self.written["src.srt"])  # bytes and mtime

    def test_lines_of_a_stretch_the_audio_lacks_are_dropped_and_counted(self):
        """The source's release has 90 s more from 10:00, with lines of its own there (a promo)."""
        spans, activity = self.speech(1200)
        rng = np.random.default_rng(5)
        promo = [(t, t + int(rng.uniform(1000, 3000))) for t in np.sort(rng.integers(601_000, 686_000, 20)).tolist()]
        source = sorted(released(spans, step=(600_000, 90_000)) + promo)
        self.produce(english=True, source=self.subtitles(source, "Bonjour"), activity=activity, truth=spans,
                     translation=self.subtitles(spans, "Hello there"))
        src_line = self.moved()[0]
        got = self.cues_at_gloss("src.srt")
        dropped = len(source) - len(got)
        self.assertGreater(dropped, 0)
        self.assertRegex(src_line, r"^src: subtitles off the audio in 2 parts \(\+0\.0 s to \d+:\d\d, \+90\.0 s after; "
                                   rf"{dropped} lines dropped\), moved$")
        self.assertLessEqual(set(spans), set(got))  # every real line, where it was said

    def test_a_translation_too_loose_for_the_audio_is_moved_by_its_corrected_source(self):
        """Both sides of one release, 35.2 s late. The translation has a line for every two of the source's, each
        running into the next and starting up to 0.3 s off the speech: on the audio no clear peak (by its cues or its
        line starts), and none on the source as it came in either (the two are in step). Only the source, once moved,
        places it."""
        spans, activity = self.speech()
        rng = np.random.default_rng(1)
        starts = [start + int(rng.integers(-300, 301)) for start, _ in spans[::2]]
        tr_spans = [(start, next_start) for start, next_start in zip(starts, starts[1:])]
        late = [(start + 35_200, end + 35_200) for start, end in tr_spans]
        for onsets in (False, True):
            self.assertLess(sync.coarse_offset(activity, (sync.onset_mask if onsets else sync.cue_mask)(late, 3000))[1],
                            sync.MIN_Z)
            self.assertIsNone(sync.time_map(activity, late, onsets=onsets))
        self.assertIsNone(sync.time_map(sync.onset_mask(released(spans, late=35_200), 3000), late, onsets=True))
        self.produce(english=True, source=self.subtitles(spans, "Bonjour", late=35_200),
                     translation=self.subtitles(tr_spans, "Hello there", late=35_200), activity=activity)
        src_line, tr_line = self.moved()
        self.assertRegex(tr_line, r"^tr: subtitles off the source \(\+35\.2 s\), moved")
        self.assertEqual(self.cues_at_gloss("tr.srt"), tr_spans)

    def test_the_song_windows_of_a_moved_side_are_mapped_with_it(self):
        """A transcribed job: the translation, 35.2 s late with 8 s more from 10:00, has an OP's lyrics in four songs.
        The first is all before the audio starts, the second straddles its start, the fourth its cut: each part of it
        goes as the lines either side of the cut do."""
        import pysubs2
        spans, activity = self.speech(1200)
        release = {"late": 35_200, "step": (600_000, 8_000)}
        lines = released(spans, **release)
        subs = pysubs2.SSAFile()
        subs.styles["OP"] = pysubs2.SSAStyle()
        for start, end in lines:
            subs.append(pysubs2.SSAEvent(start=start, end=end, text="Hello there"))
        songs = [(5_000, 25_000), (30_000, 50_000), (435_200, 465_200), (630_000, 660_000), (943_200, 993_200)]
        for first, last in songs:
            for t in range(first, last, 5_000):
                subs.append(pysubs2.SSAEvent(start=t, end=t + 5_000, style="OP", text="la la"))
        ass = subs.to_string("ass")  # in hundredths of a second
        cut = next(e.start for e in pysubs2.SSAFile.from_string(ass) if e.style != "OP" and e.start >= 643_200)
        self.produce(english=True, native=False, lang=langs.get("fr"), translation=ass, activity=activity)
        [line] = self.moved()
        self.assertRegex(line, r"^tr: subtitles off the audio in 2 parts \(\+35\.2 s to 10:00, \+43\.2 s after\), moved$")
        self.assertEqual(self.sung, [(0.0, 14.8), (400.0, 430.0), ((630_000 - 35_200) / 1000, (cut - 35_200) / 1000),
                                     ((cut - 43_200) / 1000, (660_000 - 43_200) / 1000), (900.0, 950.0)])

    def test_the_gate_passes_a_stepped_job_mapped_back_and_fails_one_that_doesnt_fit(self):
        spans, activity = self.speech(1200)
        stepped = self.subtitles(released(spans, **self.FPS_CUT), "Bonjour")
        self.produce(english=True, source=stepped, activity=activity, truth=spans)
        self.assertEqual(len(self.moved()), 1)
        self.assertEqual(len(self.scored), 2)  # paired and scored: the gate let it through
        with self.subTest("the same job left where it was"), patch.object(sync, "sync_srt", return_value=None), \
                self.assertRaisesRegex(ValueError, "these subtitles don't match the audio"):
            self.produce(english=True, source=stepped, activity=activity, truth=spans)
        rng = np.random.default_rng(9)
        unrelated = sorted({(t, t + int(rng.uniform(1000, 4000))) for t in rng.integers(0, 1_190_000, len(spans)).tolist()})
        with self.subTest("another episode's"), self.assertRaisesRegex(ValueError, "these subtitles don't match the audio"):
            self.produce(english=True, source=self.subtitles(unrelated, "Bonjour"), activity=activity, truth=spans)
        self.assertEqual(self.moved(), [])
        self.assertEqual(self.scored, [])

    def test_subtitles_that_dont_match_the_audio_fail_before_influence_is_paid_for(self):
        with self.assertRaisesRegex(serve.Refused, "these subtitles don't match the audio: only 18% of their lines fit") as caught:
            self.produce(english=True, offset_stats={"cues_used": 138, "within_0.3s": 0.18}, score=0.22)
        self.assertEqual(caught.exception.code, "subsMismatch")
        self.assertEqual(self.scored, [])
        self.assertNotIn("influence", [kind for kind, *_ in self.spent])
        self.produce(english=True, offset_stats={"cues_used": 138, "within_0.3s": 0.38}, score=0.52)  # an English dub

    def test_bad_languages_are_rejected_before_work(self):
        for languages in ({"target": "xx"}, {"target": "und"}, {"target": "EN"}, {"trLanguage": "xx"}):
            with self.subTest(**languages), self.assertRaises(ValueError):
                self.produce(english=True, **languages)
            self.assertEqual(self.aligned, 0)


class MovedSubtitlesTest(unittest.TestCase):
    """What serve.run does with a time map besides the file sync.sync_srt rewrites: its song windows, its log line."""
    INF = float("inf")

    def cut(self):
        """A translation 35.2 s late whose release has 8 s more from 10:00 of the audio (its subtitle time 10:35.2)."""
        return sync.TimeMap([sync.Segment(-self.INF, 643_200, 1.0, 35_200), sync.Segment(643_200, self.INF, 1.0, 43_200)])

    def test_a_window_across_a_cut_takes_the_union_of_its_parts(self):
        """Each part as a cue starting there goes: the part before the cut by the earlier lag, the part after by the
        later. With 8 s more in the subtitles there, the two overlap: together they are the song on the audio."""
        got = serve.moved_windows(self.cut(), [[630_000, 660_000]])
        self.assertEqual(got, [[594_800, 608_000], [600_000, 616_800]])
        self.assertEqual((min(a for a, _ in got), max(b for _, b in got)), (594_800, 616_800))

    def test_a_window_ending_at_or_before_the_audio_starts_is_removed_and_one_straddling_it_clamped(self):
        m = self.cut()
        self.assertEqual(serve.moved_windows(m, [[5_000, 25_000], [20_000, 35_200], [30_000, 50_000]]), [[0, 14_800]])
        self.assertEqual(serve.moved_windows(m, []), [])

    def test_documented_limit_a_window_inside_an_inserted_stretch_is_mapped_onto_real_audio(self):
        """KNOWN LIMIT. The subtitles' release has 90 s more from 10:00 (an insert song, its lyrics taken out as a song
        window). time_map's segments cover all subtitle time, one cut between two cues, so nothing marks the inserted
        stretch: the window goes by the segment holding it, like any other, and lands on 86 s of real audio (44 s of speech
        in it here), which a transcribed job then leaves untranscribed (as promo lines in such a stretch can survive)."""
        spans, activity = PipelineTranslationsTest.speech(self, 1200)
        m = sync.time_map(activity, released(spans, step=(600_000, 90_000)))
        self.assertEqual([s.lag_ms for s in m.segments], [0.0, 90_000.0])
        segment = m.segment(602_000)
        got = serve.moved_windows(m, [[602_000, 688_000]])
        self.assertEqual(got, [[round(segment.to_audio(602_000)), round(segment.to_audio(688_000))]])  # not removed
        self.assertTrue(any(a < end and start < b for start, end in spans for a, b in got))  # on real speech

    def test_defensive_a_window_in_no_segment_is_removed(self):
        """Defensive only: time_map never leaves subtitle time outside its segments, but a TimeMap may, and apply drops
        a cue starting there; a window's part there goes the same way."""
        m = sync.TimeMap([sync.Segment(-self.INF, 700_000, 1.0, 0), sync.Segment(800_000, self.INF, 1.0, -10_000)])
        self.assertEqual(serve.moved_windows(m, [[720_000, 780_000], [690_000, 810_000]]),
                         [[690_000, 700_000], [810_000, 820_000]])

    def moved(self, segments, dropped=0, z=7.63):
        return {"segments": segments, "dropped": dropped, "z": z, "lag": 0.0, "rate": segments[0][2] if segments else 1.0}

    def test_the_log_line(self):
        inf, film = self.INF, 25 / sync.FILM
        cases = [
            (self.moved([(-inf, inf, 1.0, 35.2)]), "audio", "subtitles off the audio (+35.2 s), moved (confidence 7.6)"),
            (self.moved([(-inf, inf, 1.0, -20.0)], dropped=1), "source",
             "subtitles off the source (-20.0 s; 1 line dropped), moved (confidence 7.6)"),
            (self.moved([(-inf, inf, film, 12.0 / film)]), "audio",
             "subtitles off the audio (x25/23.976, +12.0 s), moved (confidence 7.6)"),
            (self.moved([(-inf, inf, 1.0058, -0.01)]), "audio",  # a drift: no standard ratio
             "subtitles off the audio (x1.0058, +0.0 s), moved (confidence 7.6)"),
            (self.moved([(-inf, inf, 1 + 0.1 / 60, 3.0)]), "audio",  # 0.1 s/min: small, but a real drift
             "subtitles off the audio (x1.0017, +3.0 s), moved (confidence 7.6)"),
            (self.moved([(-inf, inf, 1.0007, 0.0)]), "audio",  # just past the 0.05% a rate is shown from
             "subtitles off the audio (x1.0007, +0.0 s), moved (confidence 7.6)"),
            (self.moved([(-inf, 693.0, 0.9998, 0.0), (693.0, inf, 1.0003, 8.0)]), "audio",  # fitted slopes of noise
             "subtitles off the audio in 2 parts (+0.0 s to 11:25, +8.0 s after), moved"),
            (self.moved([(-inf, 600.0, film * 1.00004, 11.5), (600.0, inf, film * 0.99997, 19.5)]), "audio",
             "subtitles off the audio in 2 parts (x25/23.976 +12.0 s to 9:16, x25/23.976 +20.3 s after), moved"),
            (self.moved([]), "audio", "subtitles off the audio, moved (confidence 7.6)"),
            (self.moved([(-inf, 770.1, 1.0, 0.1), (770.1, inf, 1.0, 90.1)], dropped=3), "source",
             "subtitles off the source in 2 parts (+0.1 s to 11:20, +90.1 s after; 3 lines dropped), moved"),
            (self.moved([(-inf, 3600.0, 1.0, 0.0), (3600.0, 4000.0, 1.0, -90.0), (4000.0, inf, 1.0, 8.0)]), "audio",
             "subtitles off the audio in 3 parts (+0.0 s to 1:00:00, -90.0 s to 1:06:32, +8.0 s after), moved"),
        ]
        for moved, reference, line in cases:
            with self.subTest(line):
                self.assertEqual(serve.moved_note(moved, reference), line)


class AlignmentGateTest(unittest.TestCase):
    def result(self, cues_used, within, score, cues=138):
        return {"offset_stats": {"cues_used": cues_used, "median": 0.1, "within_0.3s": within},
                "cues": [{"words": [{"score": score}, {"score": None}]} for _ in range(cues)]}

    def test_subtitles_for_another_cut_fail(self):
        with self.assertRaisesRegex(ValueError, r"^these subtitles don't match the audio: only 18% of their lines fit "
                                                r"their speech and its words were recognised with 0\.22 confidence; "
                                                r"they may be for another cut or episode$"):
            serve.check_alignment(self.result(138, 0.18, 0.22))

    def test_loosely_matching_subtitles_pass(self):
        for within, score in ((0.38, 0.52),  # an English dub against subtitles translated from the original
                              (0.32, 0.242),  # a dub slice whose subtitles mismatch: the AND keeps it
                              (0.18, 0.31), (0.25, 0.22), (0.66, 0.57), (0.72, 0.62)):
            with self.subTest(within=within, score=score):
                serve.check_alignment(self.result(138, within, score))

    def test_too_few_cues_to_tell_pass(self):
        serve.check_alignment(self.result(10, 0.18, 0.22, cues=10))
        serve.check_alignment(self.result(19, 0.0, 0.0))

    def test_without_offsets_or_scores_it_passes(self):
        serve.check_alignment({"offset_stats": {"cues_used": 0}, "cues": [{"words": [{"score": 0.1}]}] * 30})
        serve.check_alignment({"cues": [{"words": [{"score": 0.1}]}] * 30})
        serve.check_alignment({"offset_stats": {"cues_used": 138, "within_0.3s": 0.1},
                               "cues": [{"words": [{"score": None}, {"surface": "x"}]}] * 30})


class LimitsTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.d = Path(self.tmp.name)

    def test_a_download_stops_at_its_limit(self):
        import httpx
        client = httpx.Client(transport=httpx.MockTransport(lambda _: httpx.Response(200, content=b"x" * 2000)))
        with patch("httpx.stream", client.stream):
            serve.fetch("https://files.test/a", self.d / "a", 2000)
            self.assertEqual((self.d / "a").stat().st_size, 2000)
            with self.assertRaisesRegex(ValueError, "larger than"):
                serve.fetch("https://files.test/a", self.d / "b", 1999)

    def lines(self, name, n, text="hello"):
        (self.d / name).write_text("".join(f"{i + 1}\n00:00:01,000 --> 00:00:02,000\n{text}\n\n" for i in range(n)))
        return self.d / name

    def test_a_free_job_has_a_limit_on_lines_and_a_paid_one_doesnt(self):
        srt = self.lines("tr.srt", 3)
        with patch.object(serve, "FREE_MAX_CUES", 2):
            serve.check_chars("translation", srt, None)
            with self.assertRaisesRegex(serve.Refused, "free job") as caught:
                serve.check_chars("translation", srt, None, free=True)
            self.assertEqual(caught.exception.code, "freeLimit")

    def test_dialogue_past_what_can_be_processed_fails_any_job(self):
        with patch.object(serve, "MAX_CHARS", 10), self.assertRaisesRegex(serve.Refused, "can be processed") as caught:
            serve.check_chars("translation", self.lines("tr.srt", 3), None)
        self.assertEqual(caught.exception.code, "subsTooLong")

    def test_too_many_styles_fail_before_the_sign_detection(self):
        events = "".join(f"Dialogue: 0,0:00:01.00,0:00:02.00,s{i},,0,0,0,,hi\n" for i in range(4))
        path = self.d / "a.ass"
        path.write_text("[Script Info]\n[V4+ Styles]\n[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\n"
                        + events)
        with patch("learnsubs.ingest.MAX_STYLES", 3), self.assertRaisesRegex(ValueError, "styles"):
            serve.as_srt(path, self.d / "tr.srt")

    def test_word_pairs_go_by_dialogue_and_a_free_job_has_a_ceiling(self):
        self.lines("src.srt", 1), self.lines("tr.srt", 1)
        self.assertEqual(serve.question_limit(self.d), serve.MIN_QUESTIONS)
        self.lines("src.srt", 1000)
        self.assertEqual(serve.question_limit(self.d), 10 * 5005)
        with patch.object(serve, "FREE_MAX_QUESTIONS", 40_000):
            self.assertEqual(serve.question_limit(self.d), 50_050)
            self.assertEqual(serve.question_limit(self.d, True), 40_000)

    def test_influence_stops_before_scoring_too_many_word_pairs(self):
        unit = {"id": 0, "src_words": ["a"] * 30, "tr_words": ["b"] * 30}
        (self.d / "units.json").write_text(json.dumps([unit]))

        async def merged(_, units, *args, **kwargs):
            return units

        def jev(**kwargs):
            async def close():
                pass
            return SimpleNamespace(close=close)

        with patch.object(influence, "merge_crossed", merged), patch.object(influence, "Jev", jev), \
                patch.object(influence, "score_units", side_effect=AssertionError("scored")), \
                self.assertRaisesRegex(ValueError, "word pairs"):
            asyncio.run(influence.run_section(self.d, LANG, max_questions=899))


class UploadLayersTest(unittest.TestCase):
    LAYERS = {"source": {"a": 1}, "translation-0": {"b": 2}, "translation-1": {"c": 3}}

    def upload(self, answers):
        """upload_layers against `answers`, each a status or an exception, then 200s. Returns the PUT URLs, the URLs asked
        for and the waits."""
        puts, asked, waits, answers = [], [], [], iter(answers)

        def put(url, *, content, **kwargs):
            puts.append((url, unseal(content, "12" * 32)))
            answer = next(answers, 200)
            if isinstance(answer, Exception):
                raise answer
            request = httpx.Request("PUT", url)
            return httpx.Response(answer, request=request)

        def urls(roles):
            asked.extend(roles)
            return {r: {"url": f"https://objects/{r}?put", "key": f"stored/{r}"} for r in roles}

        self.keys = None
        with patch("httpx.put", put), patch.object(serve.time, "sleep", waits.append):
            try:
                self.keys = serve.upload_layers(SimpleNamespace(upload_urls=urls), "12" * 32, self.LAYERS)
            finally:
                self.puts, self.asked, self.waits = puts, asked, waits

    def test_uploads_each_layer_under_its_own_url_once(self):
        self.upload([])
        self.assertEqual(self.keys, {r: f"stored/{r}" for r in self.LAYERS})
        self.assertEqual(self.puts, [(f"https://objects/{r}?put", layer) for r, layer in self.LAYERS.items()])
        self.assertEqual(self.asked, list(self.LAYERS))
        self.assertEqual(self.waits, [])

    def test_retries_transient_failures_of_each_with_the_same_bytes_and_url(self):
        self.upload([503, httpx.ConnectError("no route"), 429, 200, 500, 200])
        self.assertEqual(self.keys, {r: f"stored/{r}" for r in self.LAYERS})
        self.assertEqual([url.split("/")[-1] for url, _ in self.puts],
                         ["source?put"] * 4 + ["translation-0?put"] * 2 + ["translation-1?put"])
        self.assertEqual(self.waits, [1, 2, 4, 1])
        self.assertEqual(self.asked, list(self.LAYERS))  # no URL asked for twice

    def test_gives_up_after_the_attempts_and_uploads_no_more(self):
        with self.assertRaises(httpx.HTTPStatusError):
            self.upload([503] * serve.ATTEMPTS)
        self.assertEqual(len(self.puts), serve.ATTEMPTS)
        self.assertEqual(self.asked, ["source"])
        with self.assertRaises(httpx.TransportError):
            self.upload([httpx.ReadTimeout("slow")] * serve.ATTEMPTS)
        self.assertEqual(len(self.puts), serve.ATTEMPTS)

    def test_a_refusal_is_not_retried(self):
        with self.assertRaises(httpx.HTTPStatusError):
            self.upload([403])
        self.assertEqual((len(self.puts), self.waits), (1, []))


if __name__ == "__main__":
    unittest.main()
