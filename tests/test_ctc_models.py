"""CTC model registry: one pinned spec aligns every spoken language, Japanese with its own stream."""
import dataclasses
import inspect
import json
import os
import re
import subprocess
import sys
import unittest
from pathlib import Path

from learnsubs import langs
from learnsubs.ctc import engine, models

KEY = "omniasr-300m-v2"


class RoutingTest(unittest.TestCase):
    def test_every_spoken_language_routes_to_the_one_spec(self):
        spec = models.REGISTRY[KEY]
        for code in langs.SPOKEN:
            if code != "ja":
                with self.subTest(code):
                    self.assertIs(models.for_language(code), spec)
        self.assertEqual(spec.stream, "written")

    def test_japanese_takes_its_own_stream(self):
        # the longest match over the vocabulary, the kana where a character is missing, inline readings
        self.assertEqual(models.for_language("ja"), dataclasses.replace(models.REGISTRY[KEY], stream="written_ja"))

    def test_the_language_alone_routes(self):
        # nothing forces another spec: no argument, no environment variable
        self.assertEqual(list(inspect.signature(models.for_language).parameters), ["code"])
        self.assertFalse(hasattr(models, "ENV"))

    def test_no_language_record_names_an_aligner(self):
        for code, entry in langs.REGISTRY.items():
            with self.subTest(code):
                self.assertNotIn("align", entry.get("spoken", {}))

    def test_the_specs_load_without_the_language_registry(self):
        # the aligner's container has learnsubs' .py files and not languages.json (ctc/remote.py)
        code = ("import sys; sys.modules['learnsubs.langs'] = None; from learnsubs.ctc.models import REGISTRY, "
                "for_language; print(len(REGISTRY), for_language('ja').stream)")
        out = subprocess.run([sys.executable, "-c", code], capture_output=True, text=True,
                             cwd=Path(__file__).parents[1])
        self.assertEqual((out.returncode, out.stdout.strip()), (0, "1 written_ja"), out.stderr)


class RegistryTest(unittest.TestCase):
    def test_the_spec_is_pinned_to_a_full_commit_sha(self):
        self.assertEqual(list(models.REGISTRY), [KEY])
        spec = models.REGISTRY[KEY]
        self.assertEqual(spec.key, KEY)
        self.assertTrue(re.fullmatch(r"[0-9a-f]{40}", spec.revision), spec.revision)

    def test_registry_values_match_the_spec(self):
        omni = models.REGISTRY[KEY]
        self.assertEqual((omni.key, omni.hf_id, omni.revision, omni.license), (
            KEY, "hf-audio/omniasr-ctc-300m-v2", "fb9c4942543c9f3dbfa09df7d448618dd47cd1b5", "apache-2.0"))
        self.assertEqual((omni.blank, omni.outputs, omni.stream, omni.star_lp), (0, 10288, "written", -2.0))
        self.assertEqual((omni.chunk_s, omni.context_s, omni.pad_s, omni.gpu), (30.0, 2.0, 0.0, "T4"))
        self.assertEqual((omni.renorm, omni.tail_s, omni.wide, omni.min_tokens, omni.low_conf),
                         (True, 0.08, 3.0, 8, 0.15))
        self.assertAlmostEqual(omni.usd_per_s * 3600, 0.59)
        self.assertEqual((omni.max_containers, omni.scaledown_s), (4, 10))

    def test_outputs_are_the_models_vocab_size(self):
        spec = models.REGISTRY[KEY]
        home = Path(os.environ.get("HF_HOME") or Path.home() / ".cache" / "huggingface")
        hub = Path(os.environ.get("HF_HUB_CACHE") or home / "hub")
        config = hub / f"models--{spec.hf_id.replace('/', '--')}" / "snapshots" / spec.revision / "config.json"
        if not config.exists():
            self.skipTest(f"no cached config.json for {spec.hf_id} at its revision")
        self.assertEqual(json.loads(config.read_text())["vocab_size"], spec.outputs)

    def test_the_estimator_counts_containers_as_the_engine_starts_them(self):
        ts = (Path(__file__).parents[1] / "web" / "convex" / "estimator.ts").read_text()
        m = re.search(r"ALIGN_BATCH_MINUTES = (\d+), ALIGN_CONTAINERS = (\d+)", ts)
        batch_minutes, containers = float(m[1]), int(m[2])
        spec = models.REGISTRY[KEY]
        self.assertEqual(batch_minutes, engine.per_call(spec) * spec.chunk_s / 60)
        self.assertEqual(containers, spec.max_containers)


if __name__ == "__main__":
    unittest.main()
