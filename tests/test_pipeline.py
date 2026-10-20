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

from learnsubs import gloss, influence, langs, serve, transcribe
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
            (d / "en.srt").write_text(SRT.format("Hello"))

            async def batch(*args):
                return ["Good day"]

            with patch.object(gloss, "CACHE", d / "cache"), patch.object(gloss, "api_key", return_value="offline"), \
                    patch.object(gloss, "gloss_batch", batch):
                asyncio.run(gloss.gloss_srt(d, LANG))
            self.assertEqual((d / "en.srt").read_text(), SRT.format("Hello"))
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
                                                [Cue(0, 1, "Bonjour")], {"cost": 0}))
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
                native=True, **languages):
        """languages: the job's target and trLanguage, when given."""
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        d = Path(self.tmp.name)
        self.aligned = 0
        self.asr_timed = 0
        self.glossed, self.scored = [], []
        events, uploaded, spent = [], [], []

        def fetch(url, path):
            path.write_text({"source": SRT.format("Bonjour"), "english": SRT.format("Hello there"), "audio": "audio"}[url])

        def command(args, **kwargs):
            if args[0] == "ffmpeg":
                Path(args[-1]).write_bytes(b"audio")
            return SimpleNamespace(stdout="120")

        def align(_, directory, lang):
            self.aligned += 1
            (directory / "src_aligned.json").write_text(json.dumps({"cues": [{
                "start": 1, "end": 2, "offset": 0, "text": "Bonjour",
                "words": [{"surface": "Bonjour", "start": 1, "end": 2}],
            }]}))

        def fake_transcribe(directory, lang):
            (directory / "src.srt").write_text(SRT.format("Bonjour"))
            (directory / "transcript.json").write_text('{"cost":0.03}')

        def asr(directory, lang):
            self.asr_timed += 1
            align(None, directory, lang)
            self.aligned -= 1

        async def generate(directory, lang, progress, target="en"):
            self.glossed.append(target)
            (directory / "gloss.srt").write_text(SRT.format("Good day"))
            return 0.01

        async def influences(directory, lang, tr=None):
            self.scored.append((directory.name, tr.code, tr.name))
            units = json.loads((directory / "units.json").read_text())
            # Distinct matrices prove independent results don't overwrite one another.
            value = float("nan") if invalid_matrix else (0.2 if units[0]["en_text"] == "Hello there" else 0.8)
            (directory / "units_merged.json").write_text(json.dumps(units))
            prefix = directory / f"influence_jev_{influence.DEFAULT_MODE}"
            prefix.with_suffix(".json").write_text(json.dumps({str(u["id"]): [[value] * len(u["src_words"]) for _ in u["en_words"]] for u in units}))
            Path(str(prefix) + ".cost.json").write_text('{"cost":0.02}')

        def upload(url, *, content, **kwargs):
            uploaded.append(unseal(content, "12" * 32))
            return SimpleNamespace(raise_for_status=lambda: None)

        rep = SimpleNamespace(
            send=lambda *batch, **kwargs: events.extend(batch), stage=lambda *args, **kwargs: None,
            spend=lambda *args, **kwargs: spent.append(args), log=lambda *args: None,
            upload_urls=lambda roles: {"learnsub": {"url": "offline", "key": "test-output"}},
        )
        inputs = {"audio": "audio", "src_subs": "source"}
        if not native:
            del inputs["src_subs"]
        if english:
            inputs[role] = "english"
        with patch.dict("sys.modules", {"learnsubs.align": SimpleNamespace(Aligner=lambda **kwargs: None, align_section=align) if native else None,
                                      "learnsubs.source_timing": SimpleNamespace(asr_section=asr)}), \
                patch.object(langs, "get", return_value=LANG), patch.object(serve, "fetch", fetch), \
                patch.object(transcribe, "transcript_srt", fake_transcribe), \
                patch.object(serve.subprocess, "run", command), patch.object(serve.tempfile, "mkdtemp", return_value=str(d)), \
                patch.object(gloss, "gloss_srt", generate), patch.object(influence, "run_section", influences), \
                patch("httpx.put", upload):
            job = {"lang": "fr", "key": "12" * 32, "audioTrack": 7, "inputs": inputs}
            if generate_gloss is not None:
                job["generateGloss"] = generate_gloss
            if format_version is not None:
                job["formatVersion"] = format_version
            job.update(languages)
            serve.run(job, rep)
        self.assertEqual(self.aligned, int(native))
        self.assertEqual(self.asr_timed, int(not native))
        if not native:
            self.assertEqual(next(s[1] for s in spent if s[0] == "align"), 0)
        self.assertEqual(len(uploaded), 1)
        self.assertEqual(uploaded[0]["audioTrack"], 7)
        done = next(event for event in events if event["type"] == "done")
        self.assertEqual(done.get("formatVersion"), 1 if format_version is None else format_version)
        self.assertEqual(set(done["entry"]) - {"translations"}, {"edition", "srcCues", "enCues", "words", "units"})
        self.assertEqual("translations" in done["entry"], format_version == 3)
        self.done = done
        return uploaded[0], events

    def test_transcription_only_job_never_imports_mms_for_any_transcriber(self):
        data, events = self.produce(english=True, generate_gloss=True, native=False, format_version=3)
        self.assertEqual(data["source"]["texts"], ["Bonjour"])
        self.assertIn({"type": "generated", "sides": ["src", "gloss"]}, events)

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
