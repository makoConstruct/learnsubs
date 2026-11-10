"""A language's second script (languages.json `second`, `conversions`): the converter against tests/scripts.json, which
the site's converter (web/src/lib/scripts.ts) is held to as well."""
import json
import unittest
from pathlib import Path

from learnsubs import langs
from learnsubs.langs import scripts

CASES = json.loads((Path(__file__).parent / "scripts.json").read_text())


class ConvertTest(unittest.TestCase):
    def test_each_case_converts_with_the_place_of_every_code_point(self):
        for by, cases in CASES.items():
            if by.startswith("_"):
                continue
            for case in cases:
                with self.subTest(by=by, text=case["from"]):
                    self.assertEqual(scripts.convert(by, case["from"]), (case["to"], case["at"]))

    def test_a_converter_the_registry_does_not_have_is_an_error(self):
        with self.assertRaises(KeyError):
            scripts.convert("xx-Cyrl-Latn", "а")


class RegistryTest(unittest.TestCase):
    def test_serbian_has_a_second_script_and_others_none(self):
        self.assertEqual(langs.second("sr"), {"script": "Latn", "by": "sr-Cyrl-Latn"})
        for code in ("en", "ru", "zh", "und", "xx", None):
            with self.subTest(code=code):
                self.assertIsNone(langs.second(code))

    def test_every_second_script_is_a_known_script_with_a_table_of_single_lower_case_letters(self):
        seconds = {code: e["second"] for code, e in langs.REGISTRY.items() if "second" in e}
        self.assertIn("sr", seconds)
        for code, second in seconds.items():
            with self.subTest(code=code):
                self.assertIn(second["script"], langs.SCRIPTS)
                self.assertNotEqual(second["script"], langs.REGISTRY[code]["script"])
                table = scripts.TABLES[second["by"]]
                for letter, becomes in table.items():
                    self.assertEqual((len(letter), letter.lower(), letter.isalpha()), (1, letter, True), letter)
                    self.assertTrue(becomes and becomes == becomes.lower(), letter)
        self.assertEqual(set(scripts.TABLES), {s["by"] for s in seconds.values()})  # no table nothing uses

    def test_every_case_file_entry_is_a_converter_the_registry_has(self):
        self.assertEqual({k for k in CASES if not k.startswith("_")}, set(scripts.TABLES))


if __name__ == "__main__":
    unittest.main()
