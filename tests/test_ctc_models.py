"""CTC model registry: every spoken language routes to a pinned spec; force, then the environment, then the default."""
import os
import re
import unittest
from unittest.mock import patch

from learnsubs import langs
from learnsubs.ctc import models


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
        self.assertEqual(models.DEFAULT, {"ja": "reazon-ja"})
        self.assertEqual(models.for_language("ja").key, "reazon-ja")
        self.assertEqual({models.for_language(code).key for code in langs.SPOKEN if code != "ja"}, {"mms"})

    def test_force_beats_environment_beats_default(self):
        self.assertEqual(models.for_language("ja").key, "reazon-ja")
        with patch.dict(os.environ, {models.ENV: "mms"}):
            self.assertEqual(models.for_language("ja").key, "mms")
            self.assertEqual(models.for_language("ja", force="reazon-ja").key, "reazon-ja")
            self.assertEqual(models.for_language("en", force="reazon-ja").key, "reazon-ja")

    def test_unknown_key_names_the_known_keys(self):
        with self.assertRaisesRegex(ValueError, "mms"):
            models.for_language("en", force="nope")
        with patch.dict(os.environ, {models.ENV: "nope"}), self.assertRaisesRegex(ValueError, "reazon-ja"):
            models.for_language("en")

    def test_non_commercial_languages_lists_languages_whose_spec_is_not_commercial(self):
        others = [code for code in langs.SPOKEN if code != "ja"]
        self.assertEqual(len(others), 18)
        self.assertEqual(models.non_commercial_languages(langs.SPOKEN), others)
        with patch.dict(models.DEFAULT, clear=True):
            self.assertEqual(models.non_commercial_languages(["en", "ja", "ko"]), ["en", "ja", "ko"])

    def test_non_commercial_languages_ignore_the_environment(self):
        with patch.dict(os.environ, {models.ENV: "mms"}):
            self.assertEqual(models.non_commercial_languages(["en", "ja", "ko"]), ["en", "ko"])
        with patch.dict(os.environ, {models.ENV: "reazon-ja"}), patch.dict(models.DEFAULT, clear=True):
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
        self.assertEqual(set(models.REGISTRY), {"mms", "reazon-ja"})
        self.assertEqual((mms.hf_id, mms.license, mms.commercial, mms.stream),
                         ("MahmoudAshraf/mms-300m-1130-forced-aligner", "cc-by-nc-4.0", False, "mms_roman"))
        self.assertEqual((ja.hf_id, ja.license, ja.commercial, ja.stream),
                         ("reazon-research/japanese-wav2vec2-large-rs35kh", "apache-2.0", True, "ja_reazon"))
        self.assertEqual((mms.min_tokens, mms.low_conf), (8, 0.15))
        self.assertEqual((ja.min_tokens, ja.low_conf), (8, 0.01))
        for spec in (mms, ja):
            with self.subTest(spec.key):
                self.assertEqual((spec.blank, spec.star_lp, spec.chunk_s, spec.context_s, spec.gpu),
                                 (0, -2.0, 30.0, 2.0, "T4"))
                self.assertAlmostEqual(spec.usd_per_s * 3600, 0.59)


if __name__ == "__main__":
    unittest.main()
