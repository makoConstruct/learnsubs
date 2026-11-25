"""CTC model registry: every spoken language routes to a pinned spec; force, then the environment, then the default."""
import dataclasses
import json
import os
import re
import subprocess
import sys
import unittest
from pathlib import Path
from unittest.mock import patch

from learnsubs import langs
from learnsubs.ctc import engine, models


class RoutingTest(unittest.TestCase):
    def setUp(self):
        env = patch.dict(os.environ)
        env.start()
        self.addCleanup(env.stop)
        os.environ.pop(models.ENV, None)  # a developer's override must not leak into the defaults

    def test_every_spoken_language_routes_to_a_registered_spec(self):
        for code in langs.SPOKEN:
            with self.subTest(code):
                spec = models.for_language(code)
                self.assertIs(models.REGISTRY[spec.key], spec)

    def test_japanese_defaults_to_reazon_and_the_rest_to_mms(self):
        self.assertEqual({code: models.default_key(code) for code in langs.SPOKEN if models.default_key(code) != "mms"},
                         {"ja": "reazon-ja"})
        self.assertEqual(models.for_language("ja").key, "reazon-ja")
        self.assertEqual({models.for_language(code).key for code in langs.SPOKEN if code != "ja"}, {"mms"})

    def test_force_beats_environment_beats_default(self):
        self.assertEqual(models.for_language("ja").key, "reazon-ja")
        with patch.dict(os.environ, {models.ENV: "mms"}):
            self.assertEqual(models.for_language("ja").key, "mms")
            self.assertEqual(models.for_language("ja", force="reazon-ja").key, "reazon-ja")
            self.assertEqual(models.for_language("en", force="reazon-ja").key, "reazon-ja")

    def test_japanese_forced_to_the_written_stream_takes_its_own(self):
        omni = models.REGISTRY["omniasr-300m-v2"]
        ja = models.for_language("ja", force="omniasr-300m-v2")
        self.assertEqual(ja, dataclasses.replace(omni, stream="written_ja"))
        self.assertEqual({models.for_language(code, force="omniasr-300m-v2").stream for code in langs.SPOKEN
                          if code != "ja"}, {"written"})
        self.assertEqual(omni.stream, "written")
        self.assertIs(models.for_language("ja", force="mms"), models.REGISTRY["mms"])
        self.assertIs(models.for_language("ja", force="reazon-ja"), models.REGISTRY["reazon-ja"])

    def test_unknown_key_names_the_known_keys(self):
        with self.assertRaisesRegex(ValueError, "mms"):
            models.for_language("en", force="nope")
        with patch.dict(os.environ, {models.ENV: "nope"}), self.assertRaisesRegex(ValueError, "reazon-ja"):
            models.for_language("en")

    def test_non_commercial_languages_lists_languages_whose_spec_is_not_commercial(self):
        others = [code for code in langs.SPOKEN if code != "ja"]
        self.assertEqual(len(others), 19)
        self.assertEqual(models.non_commercial_languages(langs.SPOKEN), others)
        with patch.object(models, "default_key", return_value="mms"):
            self.assertEqual(models.non_commercial_languages(["en", "ja", "ko"]), ["en", "ja", "ko"])

    def test_every_align_in_the_language_records_is_a_known_spec(self):
        for code, entry in langs.REGISTRY.items():
            if "spoken" in entry:
                with self.subTest(code):
                    self.assertIn(entry["spoken"].get("align", "mms"), models.REGISTRY)
        self.assertEqual(models.default_key("xx"), "mms")  # a code with no record: the aligner every language can use

    def test_the_specs_load_without_the_language_registry(self):
        # the aligner's container has learnsubs' .py files and not languages.json (ctc/remote.py)
        code = ("import sys; sys.modules['learnsubs.langs'] = None; "
                "from learnsubs.ctc.models import REGISTRY; print(len(REGISTRY))")
        out = subprocess.run([sys.executable, "-c", code], capture_output=True, text=True,
                             cwd=Path(__file__).parents[1])
        self.assertEqual((out.returncode, out.stdout.strip()), (0, str(len(models.REGISTRY))), out.stderr)

    def test_non_commercial_languages_ignore_the_environment(self):
        with patch.dict(os.environ, {models.ENV: "mms"}):
            self.assertEqual(models.non_commercial_languages(["en", "ja", "ko"]), ["en", "ko"])
        with patch.dict(os.environ, {models.ENV: "reazon-ja"}), patch.object(models, "default_key", return_value="mms"):
            self.assertEqual(models.non_commercial_languages(["en", "ja", "ko"]), ["en", "ja", "ko"])

    def test_an_empty_environment_variable_counts_as_unset(self):
        with patch.dict(os.environ, {models.ENV: ""}):
            self.assertEqual(models.for_language("en").key, "mms")
            self.assertEqual(models.for_language("ja").key, "reazon-ja")


class RegistryTest(unittest.TestCase):
    def test_specs_are_pinned_to_full_commit_shas(self):
        for key, spec in models.REGISTRY.items():
            with self.subTest(key):
                self.assertEqual(spec.key, key)
                self.assertTrue(re.fullmatch(r"[0-9a-f]{40}", spec.revision), spec.revision)
        self.assertTrue(models.REGISTRY["reazon-ja"].revision.startswith("2162c9e"))

    def test_registry_values_match_the_spec(self):
        mms, ja = models.REGISTRY["mms"], models.REGISTRY["reazon-ja"]
        self.assertEqual(set(models.REGISTRY), {"mms", "reazon-ja", "omniasr-300m-v2"})
        self.assertEqual((mms.hf_id, mms.license, mms.commercial, mms.stream),
                         ("MahmoudAshraf/mms-300m-1130-forced-aligner", "cc-by-nc-4.0", False, "mms_roman"))
        self.assertEqual((ja.hf_id, ja.license, ja.commercial, ja.stream),
                         ("reazon-research/japanese-wav2vec2-large-rs35kh", "apache-2.0", True, "ja_reazon"))
        self.assertEqual((mms.min_tokens, mms.low_conf), (8, 0.15))
        self.assertEqual((ja.min_tokens, ja.low_conf), (8, 0.01))
        # reazon-ja hears short pieces, with the silence either side its card recommends
        self.assertEqual((mms.chunk_s, mms.context_s, mms.pad_s), (30.0, 2.0, 0.0))
        self.assertEqual((ja.chunk_s, ja.context_s, ja.pad_s), (5.0, 2.0, 0.5))
        for spec in (mms, ja):
            with self.subTest(spec.key):
                self.assertEqual((spec.blank, spec.star_lp, spec.gpu), (0, -2.0, "T4"))
                self.assertAlmostEqual(spec.usd_per_s * 3600, 0.59)
                self.assertEqual((spec.max_containers, spec.scaledown_s), (4, 10))

    def test_the_new_spec_is_registered_and_pinned(self):
        omni = models.REGISTRY["omniasr-300m-v2"]
        self.assertEqual((omni.key, omni.hf_id, omni.revision, omni.license, omni.commercial),
                         ("omniasr-300m-v2", "hf-audio/omniasr-ctc-300m-v2", "fb9c4942543c9f3dbfa09df7d448618dd47cd1b5",
                          "apache-2.0", True))
        self.assertEqual((omni.blank, omni.outputs, omni.stream, omni.layout), (0, 10288, "written", "omniasr"))
        self.assertEqual((omni.chunk_s, omni.context_s, omni.pad_s, omni.gpu), (30.0, 2.0, 0.0, "T4"))
        self.assertEqual((omni.renorm, omni.tail_s, omni.wide, omni.min_tokens, omni.low_conf),
                         (True, 0.08, 3.0, 8, 0.15))
        # the old specs keep what they had before the new fields
        for spec in (models.REGISTRY["mms"], models.REGISTRY["reazon-ja"]):
            with self.subTest(spec.key):
                self.assertEqual((spec.layout, spec.renorm, spec.tail_s, spec.wide), ("wav2vec2", False, 0.0, 1.0))
        # reachable by force only: no language's default is it
        self.assertNotIn("omniasr-300m-v2", {models.default_key(code) for code in langs.SPOKEN})
        self.assertIs(models.for_language("en", force="omniasr-300m-v2"), omni)

    def test_outputs_are_the_models_vocab_size(self):
        self.assertEqual({k: s.outputs for k, s in models.REGISTRY.items()},
                         {"mms": 31, "reazon-ja": 3003, "omniasr-300m-v2": 10288})
        home = Path(os.environ.get("HF_HOME") or Path.home() / ".cache" / "huggingface")
        hub = Path(os.environ.get("HF_HUB_CACHE") or home / "hub")
        for spec in models.REGISTRY.values():
            config = hub / f"models--{spec.hf_id.replace('/', '--')}" / "snapshots" / spec.revision / "config.json"
            with self.subTest(spec.key):
                if not config.exists():
                    self.skipTest(f"no cached config.json for {spec.hf_id} at its revision")
                self.assertEqual(json.loads(config.read_text())["vocab_size"], spec.outputs)

    def test_the_estimator_counts_containers_as_the_engine_starts_them(self):
        ts = (Path(__file__).parents[1] / "web" / "convex" / "estimator.ts").read_text()
        m = re.search(r"ALIGN_BATCH_MINUTES = (\d+), ALIGN_CONTAINERS = (\d+)", ts)
        batch_minutes, containers = float(m[1]), int(m[2])
        for spec in models.REGISTRY.values():
            with self.subTest(spec.key):
                self.assertEqual(batch_minutes, engine.per_call(spec) * spec.chunk_s / 60)
                self.assertEqual(containers, spec.max_containers)


if __name__ == "__main__":
    unittest.main()
