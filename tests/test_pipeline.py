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

from learnsubs import gloss, influence, langs, serve
from learnsubs.sealed import unseal
from learnsubs.text import clean_en


SRT = "1\n00:00:01,000 --> 00:00:02,000\n{}\n"
LANG = SimpleNamespace(code="fr", name="French", clean=clean_en, cue_sep=" ")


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


class PipelineTranslationsTest(unittest.TestCase):
    def produce(self, english, generate_gloss, invalid_matrix=False, format_version=2):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        d = Path(self.tmp.name)
        self.aligned = 0
        events, uploaded = [], []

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

        async def generate(directory, lang, progress):
            (directory / "gloss.srt").write_text(SRT.format("Good day"))
            return 0.01

        async def influences(directory, lang):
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
            spend=lambda *args, **kwargs: None, log=lambda *args: None,
            upload_urls=lambda roles: {"learnsub": {"url": "offline", "key": "test-output"}},
        )
        inputs = {"audio": "audio", "src_subs": "source"}
        if english:
            inputs["en_subs"] = "english"
        with patch.dict("sys.modules", {"learnsubs.align": SimpleNamespace(Aligner=lambda **kwargs: None, align_section=align)}), \
                patch.object(langs, "get", return_value=LANG), patch.object(serve, "fetch", fetch), \
                patch.object(serve.subprocess, "run", command), patch.object(serve.tempfile, "mkdtemp", return_value=str(d)), \
                patch.object(gloss, "gloss_srt", generate), patch.object(influence, "run_section", influences), \
                patch("httpx.put", upload):
            job = {"lang": "fr", "key": "12" * 32, "audioTrack": 7, "inputs": inputs}
            if generate_gloss is not None:
                job["generateGloss"] = generate_gloss
            if format_version is not None:
                job["formatVersion"] = format_version
            serve.run(job, rep)
        self.assertEqual(self.aligned, 1)
        self.assertEqual(len(uploaded), 1)
        self.assertEqual(uploaded[0]["audioTrack"], 7)
        done = next(event for event in events if event["type"] == "done")
        self.assertEqual(done.get("formatVersion"), 1 if format_version is None else format_version)
        return uploaded[0], events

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
        for version in (0, 3, True, "2"):
            with self.subTest(version=version), self.assertRaisesRegex(ValueError, "version"):
                self.produce(english=True, generate_gloss=False, format_version=version)
            self.assertEqual(self.aligned, 0)

    def test_invalid_model_output_is_rejected_before_publishing(self):
        with self.assertRaises(ValueError):
            self.produce(english=True, generate_gloss=False, invalid_matrix=True)

    def test_missing_english_generates_gloss_only(self):
        data, _ = self.produce(english=False, generate_gloss=False)
        self.assertEqual(set(data["translations"]), {"gloss"})
        self.assertEqual(data["translations"]["gloss"]["texts"], ["Good day"])


if __name__ == "__main__":
    unittest.main()
