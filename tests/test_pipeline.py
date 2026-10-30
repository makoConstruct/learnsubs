"""Offline pipeline contract: independent translations, one shared source alignment.

uv run --no-project --with pysubs2 --with cryptography --with httpx --with numpy --with modal python -m unittest discover -s tests
"""
import asyncio
import json
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

from learnsubs import gloss, influence, langs, readings, serve, transcribe
from learnsubs.sealed import unseal
from learnsubs.text import Cue, clean_tr


SRT = "1\n00:00:01,000 --> 00:00:02,000\n{}\n"
LANG = SimpleNamespace(code="fr", name="French", clean=clean_tr, cue_sep=" ")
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
    def produce(self, english, generate_gloss, invalid_matrix=False, format_version=2, role="en_subs",
                native=True, lang=LANG, said="Bonjour", duration="120", padding=0, gpu_seconds=0.0, **job_fields):
        """job_fields: the job's target, trLanguage or minutes, when given. native=False: no source subtitles, so
        transcription, run for real but for the transcriber's answers (`said`), with alignment and MMS unimportable."""
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        d = Path(self.tmp.name) / "job"
        d.mkdir()
        self.aligned = 0
        self.glossed, self.scored, self.transcribers = [], [], []
        self.spent = spent = []  # (kind, usd, generated)
        events, uploaded = [], []

        def fetch(url, path):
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

        async def influences(directory, lang, tr=None, spend=None):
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
            uploaded.append(unseal(content, "12" * 32))
            return SimpleNamespace(raise_for_status=lambda: None)

        rep = SimpleNamespace(
            send=lambda *batch, **kwargs: events.extend(batch) or True, stage=lambda *args, **kwargs: None,
            spend=lambda kind, usd, generated=False: spent.append((kind, usd, generated)), log=lambda *args: None,
            upload_urls=lambda roles: {"learnsub": {"url": "offline", "key": "test-output"}},
        )
        inputs = {"audio": "audio", "src_subs": "source"}
        if not native:
            del inputs["src_subs"]
        if english:
            inputs[role] = "english"
        aligner = SimpleNamespace(Aligner=lambda **kwargs: SimpleNamespace(gpu_seconds=gpu_seconds), align_section=align)
        with patch.dict("sys.modules", {"learnsubs.align": aligner} if native else {"learnsubs.align": None, "learnsubs.mms": None}), \
                patch.object(langs, "get", return_value=lang), patch.object(serve, "fetch", fetch), \
                patch.object(transcribe, "transcribe_clip", clip), \
                patch.object(transcribe, "sound_chunks", return_value=([(0.0, 3.0)], [{"start": 0.0, "end": 3.0}])), \
                patch.object(readings, "_annotate", reading_aids), \
                patch.object(serve.subprocess, "run", command), patch.object(serve.tempfile, "mkdtemp", return_value=str(d)), \
                patch.object(gloss, "gloss_srt", generate), patch.object(influence, "run_section", influences), \
                patch("httpx.put", upload):
            job = {"lang": "fr", "key": "12" * 32, "audioTrack": 7, "inputs": inputs}
            if generate_gloss is not None:
                job["generateGloss"] = generate_gloss
            if format_version is not None:
                job["formatVersion"] = format_version
            job.update(job_fields)
            serve.run(job, rep)
        self.assertEqual(self.aligned, int(native))
        self.assertEqual(len(self.transcribers), int(not native))
        self.assertFalse(d.exists())  # the work dir, caches and all
        self.assertEqual(len(uploaded), 1)
        self.assertEqual(uploaded[0]["audioTrack"], 7)
        done = next(event for event in events if event["type"] == "done")
        self.assertEqual(done.get("formatVersion"), 1 if format_version is None else format_version)
        self.assertEqual(set(done["entry"]) - {"translations"}, {"edition", "srcCues", "enCues", "words", "units"})
        self.assertEqual("translations" in done["entry"], format_version == 3)
        self.done = done
        return uploaded[0], events

    def test_transcription_only_job_never_imports_mms_for_any_transcriber(self):
        cases = [(langs.get("fr"), "Bonjour"), (langs.get("fa"), "سلام")]
        self.assertEqual({lang.transcriber for lang, _ in cases}, {langs.MAI, "elevenlabs/scribe-v2"})
        for lang, said in cases:
            with self.subTest(transcriber=lang.transcriber):
                data, events = self.produce(english=True, generate_gloss=True, native=False, format_version=3,
                                            lang=lang, said=said)
                self.assertEqual(self.transcribers, [lang.transcriber])
                self.assertEqual(data["source"]["texts"], [said])
                self.assertIn({"type": "generated", "sides": ["src", "gloss"]}, events)

    def test_spend_is_reported_by_kind_as_it_is_paid(self):
        self.produce(english=True, generate_gloss=True, native=False, format_version=3, lang=langs.get("fa"), said="سلام")
        self.assertEqual(self.spent, [("transcribe", 0.03, True), ("gloss", 0.01, True), ("readings", 0.004, False),
                                      ("influence", 0.02, False), ("influence", 0.02, False)])
        self.produce(english=True, generate_gloss=True)  # supplied subtitles: MMS alignment, on Modal's GPU
        self.assertEqual([kind for kind, *_ in self.spent], ["gloss", "readings", "align", "influence", "influence"])

    def test_reading_aids_and_gpu_time_are_separate_kinds(self):
        self.produce(english=True, generate_gloss=True, gpu_seconds=3600)
        self.assertIn(("readings", 0.004, False), self.spent)
        self.assertIn(("align", 0.59, False), self.spent)

    def test_subtitles_much_longer_than_claimed_fail_before_any_paid_work(self):
        with self.assertRaisesRegex(ValueError, "characters of dialogue"):
            self.produce(english=True, generate_gloss=True, srcChars=10, padding=300)
        self.assertEqual((self.transcribers, self.glossed, self.aligned, self.spent), ([], [], 0, []))
        with self.assertRaisesRegex(ValueError, "the translation subtitles have 311 characters of dialogue"):
            self.produce(english=True, generate_gloss=True, trChars=10, padding=300)
        self.assertEqual(self.spent, [])
        for claimed in ("10", True, -1, {}):
            with self.subTest(srcChars=claimed), self.assertRaisesRegex(ValueError, "srcChars"):
                self.produce(english=True, generate_gloss=True, srcChars=claimed)

    def test_honest_character_claims_pass(self):
        n, m = len("Bonjour"), len("Hello there")
        self.produce(english=True, generate_gloss=True, srcChars=n, trChars=m)
        self.produce(english=True, generate_gloss=True, srcChars=int(n * 0.95), trChars=int(m * 0.95))
        self.produce(english=True, generate_gloss=True, srcChars=n, trChars=m, padding=150)  # within the slack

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
            self.produce(english=True, generate_gloss=True, native=False, duration="600", minutes=5)
        self.assertEqual((self.transcribers, self.glossed, self.aligned, self.spent), ([], [], 0, []))
        for claimed in (8, 8.2, 30):  # 10 min fits 8 min * 1.1 + 2
            with self.subTest(minutes=claimed):
                self.produce(english=True, generate_gloss=True, duration="600", minutes=claimed)
        for claimed in ("10", True, -1, {}):
            with self.subTest(minutes=claimed), self.assertRaisesRegex(ValueError, "minutes"):
                self.produce(english=True, generate_gloss=True, minutes=claimed)

    def test_supplied_english_and_requested_gloss_survive_together(self):
        data, events = self.produce(english=True, generate_gloss=True)
        self.assertEqual(data, json.loads((Path(__file__).parent / "fixtures" / "learnsub-v2.json").read_text()))
        self.assertEqual(set(data["translations"]), {"english", "gloss"})
        self.assertEqual(data["source"]["texts"], ["Bonjour"])
        for kind, text, weight in (("english", "Hello there", 0.2), ("gloss", "Good day", 0.8)):
            translation = data["translations"][kind]
            self.assertEqual(translation["texts"], [text])
            self.assertEqual(translation["units"][0]["influence"], [[weight], [weight]])
        self.assertIn({"type": "generated", "sides": ["gloss"]}, events)

    def test_v2_always_generates_gloss_alongside_supplied_english(self):
        for requested in (False, None):
            with self.subTest(generate_gloss=requested):
                data, events = self.produce(english=True, generate_gloss=requested)
                self.assertEqual(data, json.loads((Path(__file__).parent / "fixtures" / "learnsub-v2.json").read_text()))
                self.assertIn({"type": "generated", "sides": ["gloss"]}, events)

    def test_old_dispatch_without_version_still_produces_v1(self):
        data, _ = self.produce(english=True, generate_gloss=False, format_version=None)
        self.assertEqual(data["version"], 1)
        self.assertEqual(data["texts"], {"src": ["Bonjour"], "en": ["Hello there"]})
        self.assertEqual(data["tracks"]["src"]["cues"], [[1000, 2000, "6a0bc954"]])
        self.assertEqual(data["units"][0]["influence"], [[0.2], [0.2]])
        self.assertNotIn("translations", data)

    def test_legacy_output_prefers_english_when_both_exist(self):
        data, events = self.produce(english=True, generate_gloss=True, format_version=1)
        self.assertEqual(data["texts"]["en"], ["Hello there"])
        self.assertFalse(any(e["type"] == "generated" for e in events))

    def test_legacy_gloss_preserves_generated_english_provenance(self):
        data, events = self.produce(english=False, generate_gloss=False, format_version=1)
        self.assertEqual(data["texts"]["en"], ["Good day"])
        self.assertEqual(data["units"][0]["influence"], [[0.8], [0.8]])
        self.assertIn({"type": "generated", "sides": ["en"]}, events)

    def test_unsupported_output_version_is_rejected_before_work(self):
        for version in (0, 4, True, "2", "3"):
            with self.subTest(version=version), self.assertRaisesRegex(ValueError, "version"):
                self.produce(english=True, generate_gloss=False, format_version=version)
            self.assertEqual(self.aligned, 0)

    def test_invalid_model_output_is_rejected_before_publishing(self):
        with self.assertRaises(ValueError):
            self.produce(english=True, generate_gloss=False, invalid_matrix=True)

    def test_job_without_target_glosses_and_scores_in_english(self):
        for version in (None, 2, 3):
            with self.subTest(format_version=version):
                self.produce(english=True, generate_gloss=True, format_version=version)
                self.assertEqual(self.glossed, ["en"])
                self.assertEqual(self.scored, [("subtitles-en", "en", "English"), ("gloss-en", "en", "English")])

    def test_v3_keeps_supplied_subtitles_and_gloss(self):
        for role in ("tr_subs", "en_subs"):
            with self.subTest(role=role):
                data, events = self.produce(english=True, generate_gloss=None, format_version=3, role=role,
                                            target="en", trLanguage="en")
                self.assertEqual(data, json.loads((FIXTURES / "learnsub-v3.json").read_text()))
                self.assertIn({"type": "generated", "sides": ["gloss"]}, events)
                self.assertEqual(self.done["entry"]["enCues"], 1)
                self.assertEqual(self.done["entry"]["translations"], [
                    {"kind": "subtitles", "language": "en", "cues": 1}, {"kind": "gloss", "language": "en", "cues": 1}])

    def test_v3_translations_take_their_own_languages(self):
        data, _ = self.produce(english=True, generate_gloss=False, format_version=3, role="tr_subs",
                               target="de", trLanguage="es")
        self.assertEqual(self.glossed, ["de"])
        self.assertEqual(self.scored, [("subtitles-es", "es", "Spanish"), ("gloss-de", "de", "German")])
        self.assertEqual([(t["kind"], t["language"], t["texts"]) for t in data["translations"]],
                         [("subtitles", "es", ["Hello there"]), ("gloss", "de", ["Good day"])])
        self.assertEqual(self.done["entry"]["translations"], [
            {"kind": "subtitles", "language": "es", "cues": 1}, {"kind": "gloss", "language": "de", "cues": 1}])

    def test_v3_gloss_into_the_spoken_language_and_unknown_subtitle_language(self):
        data, _ = self.produce(english=True, generate_gloss=False, format_version=3, role="tr_subs",
                               target="fr", trLanguage="und")
        self.assertEqual(self.glossed, ["fr"])
        self.assertEqual([(t["kind"], t["language"]) for t in data["translations"]], [("subtitles", "und"), ("gloss", "fr")])

    def test_v3_without_subtitles_is_gloss_only(self):
        data, events = self.produce(english=False, generate_gloss=None, format_version=3, target="ja")
        self.assertEqual([(t["kind"], t["language"]) for t in data["translations"]], [("gloss", "ja")])
        self.assertIn({"type": "generated", "sides": ["gloss"]}, events)
        self.assertEqual(self.done["entry"]["translations"], [{"kind": "gloss", "language": "ja", "cues": 1}])

    def test_bad_languages_are_rejected_before_work(self):
        cases = [(3, {"target": "xx"}), (3, {"target": "und"}), (3, {"target": "EN"}), (3, {"trLanguage": "xx"}),
                 (2, {"target": "de"}), (2, {"trLanguage": "und"}), (None, {"target": "fr"})]
        for version, languages in cases:
            with self.subTest(version=version, **languages), self.assertRaises(ValueError):
                self.produce(english=True, generate_gloss=False, format_version=version, **languages)
            self.assertEqual(self.aligned, 0)

    def test_missing_english_generates_gloss_only(self):
        data, _ = self.produce(english=False, generate_gloss=False)
        self.assertEqual(set(data["translations"]), {"gloss"})
        self.assertEqual(data["translations"]["gloss"]["texts"], ["Good day"])


if __name__ == "__main__":
    unittest.main()
