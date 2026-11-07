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

from learnsubs import gloss, influence, langs, readings, serve, transcribe
from learnsubs.layers import split
from learnsubs.sealed import seal, unseal
from learnsubs.text import Cue, clean_tr


SRT = "1\n00:00:01,000 --> 00:00:02,000\n{}\n"
LANG = SimpleNamespace(code="fr", name="French", clean=clean_tr, cue_sep=" ", aids=None)
FIXTURES = Path(__file__).parent / "fixtures"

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
    def produce(self, english, invalid_matrix=False, format_version=4,
                native=True, lang=LANG, said="Bonjour", duration="120", padding=0, gpu_seconds=0.0, family=None, **job_fields):
        """The layers uploaded, by role, and the events. job_fields: the job's target, trLanguage or minutes, when given.
        native=False: no source subtitles, so transcription, run for real but for the transcriber's answers (`said`),
        with alignment and MMS unimportable. family: the sealed bytes `base` serves."""
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        d = Path(self.tmp.name) / "job"
        d.mkdir()
        self.aligned = 0
        self.glossed, self.scored, self.transcribers = [], [], []
        self.spent = spent = []  # (kind, usd, generated)
        events, uploaded = [], {}

        self.input_fetches = []

        def fetch(url, path, limit=None):
            if url == "family-source":
                self.base_fetched = getattr(self, "base_fetched", 0) + 1
                return path.write_bytes(family)
            self.input_fetches.append(url)
            path.write_text({"source": SRT.format("Bonjour"), "english": SRT.format("Hello there"), "audio": "audio"}[url]
                            + ("\n2\n00:00:03,000 --> 00:00:04,000\n" + "x" * padding + "\n") * bool(padding) * (url != "audio"))

        def command(args, **kwargs):
            if args[0] == "ffmpeg":
                Path(args[-1]).write_bytes(b"audio")
            return SimpleNamespace(stdout=duration)

        def align(_, directory, lang, spend):
            self.aligned += 1
            spend(0.004)  # a reading aid
            (directory / "src_aligned.json").write_text(json.dumps({"cues": [{
                "start": 1, "end": 2, "offset": 0, "text": "Bonjour",
                "words": [{"surface": "Bonjour", "start": 1, "end": 2}],
            }]}))

        def clip(client, wav, a, b, lang, prompt=None):
            self.transcribers.append(lang.transcriber)
            return {"segments": [{"text": said, "start": 1, "end": 2}], "words": [{"word": said, "start": 1, "end": 1.9}],
                    "usage": {"cost": 0.03}}

        async def reading_aids(lang, todo, spend):
            spend(0.004)
            return [None] * len(todo), 0.004

        async def generate(directory, lang, progress, target="en", spend=None):
            self.glossed.append(target)
            spend(0.01)
            (directory / "gloss.srt").write_text(SRT.format("Good day"))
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

        def upload(url, *, content, **kwargs):
            uploaded[url] = unseal(content, "12" * 32)
            return SimpleNamespace(status_code=200, raise_for_status=lambda: None)

        rep = SimpleNamespace(
            send=lambda *batch, **kwargs: events.extend(batch) or True, stage=lambda *args, **kwargs: None,
            spend=lambda kind, usd, generated=False: spent.append((kind, usd, generated)), log=lambda *args: None,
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
                patch.object(transcribe, "sound_chunks", return_value=([(0.0, 3.0)], [{"start": 0.0, "end": 3.0}])), \
                patch.object(readings, "_annotate", reading_aids), \
                patch.object(serve.subprocess, "run", command), patch.object(serve.tempfile, "mkdtemp", return_value=str(d)), \
                patch.object(gloss, "gloss_srt", generate), patch.object(influence, "run_section", influences), \
                patch("httpx.put", upload):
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
        return seal({"format": "learnsub-source", "lang": "fr", "cues": [], "texts": [], "words": [], **more}, key)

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
        with self.assertRaisesRegex(ValueError, "key"):
            self.produce(english=True, base="family-source", family=self.family_source("34" * 32))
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
        with self.assertRaisesRegex(ValueError, "the audio is 10.0 min long, more than the 5 min"):
            self.produce(english=True, native=False, duration="600", minutes=5)
        self.assertEqual((self.transcribers, self.glossed, self.aligned, self.spent), ([], [], 0, []))
        for claimed in (8, 8.2, 30):  # 10 min fits 8 min * 1.1 + 2
            with self.subTest(minutes=claimed):
                self.produce(english=True, duration="600", minutes=claimed)
        for claimed in ("10", True, -1, {}):
            with self.subTest(minutes=claimed), self.assertRaisesRegex(ValueError, "minutes"):
                self.produce(english=True, minutes=claimed)

    def test_only_format_4_is_made(self):
        for version in (None, 0, 1, 2, 3, 5, True, "4"):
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

    def test_uploads_the_learnsub_split_once_into_a_source_and_its_translations(self):
        layers, events = self.produce(english=True, target="en", trLanguage="en")
        source, translations = split(json.loads((FIXTURES / "learnsub-v3.json").read_text()))
        for layer in (source, *translations):
            layer.pop("audioTrack", None)
        self.assertEqual(layers, {"source": source, "translation-0": translations[0], "translation-1": translations[1]})
        self.assertIn({"type": "generated", "sides": ["gloss"]}, events)

    def test_done_names_each_layer_with_its_engine_and_counts(self):
        layers, _ = self.produce(english=True, target="de", trLanguage="es")
        self.assertEqual(self.done, {
            "type": "done", "formatVersion": 4,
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

    def test_bad_languages_are_rejected_before_work(self):
        for languages in ({"target": "xx"}, {"target": "und"}, {"target": "EN"}, {"trLanguage": "xx"}):
            with self.subTest(**languages), self.assertRaises(ValueError):
                self.produce(english=True, **languages)
            self.assertEqual(self.aligned, 0)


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
            with self.assertRaisesRegex(ValueError, "free job"):
                serve.check_chars("translation", srt, None, free=True)

    def test_dialogue_past_what_can_be_processed_fails_any_job(self):
        with patch.object(serve, "MAX_CHARS", 10), self.assertRaisesRegex(ValueError, "can be processed"):
            serve.check_chars("translation", self.lines("tr.srt", 3), None)

    def test_too_many_styles_fail_before_the_sign_detection(self):
        events = "".join(f"Dialogue: 0,0:00:01.00,0:00:02.00,s{i},,0,0,0,,hi\n" for i in range(4))
        path = self.d / "a.ass"
        path.write_text("[Script Info]\n[V4+ Styles]\n[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\n"
                        + events)
        with patch.object(serve, "MAX_STYLES", 3), self.assertRaisesRegex(ValueError, "styles"):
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
