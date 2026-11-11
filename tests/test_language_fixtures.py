"""Each spoken language does what its fixture (tests/langs/<code>.json) says: cleaning, words, numbers, quotes, its
transcriber and aligner, and the prompt for the reading aids an LLM writes. A new spoken language needs one."""
import json
import os
import unittest
import unittest.mock
from dataclasses import asdict
from pathlib import Path

from learnsubs import langs, readings
from learnsubs.ctc import models

FIXTURES = Path(__file__).parent / "langs"


def letters(lang, text: str) -> str:
    """What the aligner is given for `text`."""
    return "".join(w.roman for w in lang.tokenize(text))


class LanguageFixturesTest(unittest.TestCase):
    maxDiff = None

    def test_every_spoken_language_has_a_fixture(self):
        self.assertEqual({p.stem for p in FIXTURES.glob("*.json")}, set(langs.SPOKEN))

    def test_each_language_behaves_as_its_fixture(self):
        for path in sorted(FIXTURES.glob("*.json")):
            code, want = path.stem, json.loads(path.read_text(encoding="utf-8"))
            with self.subTest(code):
                lang = langs.get(code)
                with unittest.mock.patch.dict(os.environ):
                    os.environ.pop(models.ENV, None)
                    aligner = models.for_language(code).key
                self.assertEqual(
                    {"iso3": lang.iso3, "quote": list(lang.quote), "joiner": lang.joiner, "cue_sep": lang.cue_sep,
                     "word_gap": lang.word_gap, "cased": lang.cased, "rtl": lang.rtl, "transcriber": lang.transcriber,
                     "aligner": aligner}, want["lang"])
                for text, clean in want["clean"]:
                    self.assertEqual(lang.clean(text), clean, text)
                text, words = want["tokens"]["text"], lang.tokenize(want["tokens"]["text"])
                self.assertEqual([{k: v for k, v in asdict(w).items() if k in want["tokens"]["words"][0]} for w in words],
                                 want["tokens"]["words"])
                for digits, spelled in want["numbers"]:
                    self.assertEqual(letters(lang, digits), spelled, digits)
                self.assertEqual(lang.compare_key(want["compare_key"][0]), want["compare_key"][1])
                for line in want["hallucinations"]["hit"]:
                    self.assertTrue(lang.hallucinations.search(line), line)
                for line in want["hallucinations"]["miss"]:
                    self.assertFalse(lang.hallucinations.search(line), line)
                if want["prompt"] is None:  # no LLM writes its aids: nothing is asked
                    with unittest.mock.patch.object(readings, "_annotate", side_effect=AssertionError("asked an LLM")):
                        self.assertEqual(readings.annotate(lang, [(text, words)])["cost"], 0.0)
                else:
                    self.assertEqual(readings._prompt(lang, [(text, words)]), want["prompt"])


if __name__ == "__main__":
    unittest.main()
