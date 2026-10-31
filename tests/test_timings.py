"""The selected original audio track survives export and the sealed archive copy.

Run without the ML pipeline dependencies:
    uv run --no-project --with pysubs2 --with cryptography python -m unittest discover -s tests -p test_timings.py
"""
import json
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace

from learnsubs import timings as contract
from learnsubs.sealed import seal, unseal
from learnsubs.text import clean_tr
from learnsubs.timings import export


class AudioTrackTimingsTest(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.directory = Path(self.tmp.name)
        for side, text in (("src", "Bonjour"), ("tr", "Hello")):
            (self.directory / f"{side}.srt").write_text(
                f"1\n00:00:01,000 --> 00:00:02,000\n{text}\n", encoding="utf-8"
            )
        self.lang = SimpleNamespace(code="fr", clean=clean_tr)
        self.units = [{
            "id": 0, "start": 1, "end": 2,
            "src_words": [{"cue": 0, "surface": "Bonjour", "start": 1, "end": 2}],
            "tr_words": [{"cue": 0, "surface": "Hello"}],
        }]

    def test_a_word_holding_a_space_of_any_kind_is_found(self) -> None:
        for space in (" ", "\u00a0", "\u3000"):
            with self.subTest(space=space):
                (self.directory / "src.srt").write_text(
                    f"1\n00:00:01,000 --> 00:00:02,000\nTu vas{space}? Oui\n", encoding="utf-8"
                )
                units = [{**self.units[0], "src_words": [
                    {"cue": 0, "surface": "Tu", "start": 1, "end": 1.2},
                    {"cue": 0, "surface": f"vas{space}?", "start": 1.2, "end": 1.5},
                    {"cue": 0, "surface": "Oui", "start": 1.5, "end": 2},
                ]}]
                timings, misses = export(self.directory, self.lang, units, {"0": [[1, 1, 1]]}, with_text=True)
                self.assertEqual(misses, [])
                self.assertEqual([word[1] for word in timings["translations"][0]["units"][0]["src"]],
                                 [[0, 2], [3, 8], [9, 12]])

    def test_a_word_not_in_its_cue_is_still_a_miss(self) -> None:
        units = [{**self.units[0], "src_words": [{"cue": 0, "surface": "Bonsoir", "start": 1, "end": 2}]}]
        _, misses = export(self.directory, self.lang, units, {"0": [[1]]}, with_text=True)
        self.assertEqual(misses, [("src", 0, "Bonsoir")])

    def test_original_track_is_not_replaced_by_extracted_audio_track(self) -> None:
        for audio_track in (0, 7):
            for with_text in (False, True):
                with self.subTest(audio_track=audio_track, with_text=with_text):
                    timings, misses = export(
                        self.directory, self.lang, self.units, {"0": [[1]]},
                        with_text=with_text, audio_track=audio_track,
                    )
                    self.assertEqual(misses, [])
                    self.assertEqual(timings["audioTrack"], audio_track)
                    self.assertEqual("texts" in timings["source"], with_text)
                    self.assertEqual("texts" in timings["translations"][0], with_text)
                    key = "12" * 32
                    opened = unseal(seal(timings, key), key)
                    self.assertEqual(opened, timings)
                    self.assertEqual(opened["audioTrack"], audio_track)

    def test_current_export_preserves_text_readings_and_influence(self) -> None:
        self.units[0]["src_words"][0].update(kana="bonjour", romaji="bonjour")
        timings, misses = export(self.directory, self.lang, self.units, {"0": [[0.75]]}, with_text=True)
        self.assertEqual(misses, [])
        self.assertEqual(timings["version"], 3)
        self.assertEqual(timings["source"]["texts"], ["Bonjour"])
        self.assertNotIn("tracks", timings)
        [english] = timings["translations"]
        self.assertEqual((english["kind"], english["language"]), ("subtitles", "en"))
        self.assertEqual(english["texts"], ["Hello"])
        self.assertEqual(english["provenance"], "provided")
        self.assertEqual(english["units"], [{
            "start": 1, "end": 2, "src": [[0, [0, 7], 1, 2]],
            "tr": [[0, [0, 5]]], "influence": [[0.75]], "read": [["bonjour", "bonjour"]],
        }])

    def test_generated_gloss_is_a_separate_translation(self) -> None:
        timings, misses = export(self.directory, self.lang, self.units, {"0": [[1]]},
                                  with_text=True, kind="gloss", language="de")
        self.assertEqual(misses, [])
        [gloss] = timings["translations"]
        self.assertEqual((gloss["kind"], gloss["language"]), ("gloss", "de"))
        self.assertEqual(gloss["provenance"], "generated")
        self.assertEqual(gloss["texts"], ["Hello"])
        with self.assertRaises(ValueError):
            export(self.directory, self.lang, self.units, {}, kind="english")

    def test_export_counts_astral_characters_as_single_codepoints(self) -> None:
        (self.directory / "src.srt").write_text("1\n00:00:01,000 --> 00:00:02,000\n😀日本語\n")
        self.units[0]["src_words"][0]["surface"] = "日本語"
        timings, misses = export(self.directory, self.lang, self.units, {}, with_text=True)
        self.assertEqual(misses, [])
        self.assertEqual(timings["translations"][0]["units"][0]["src"][0][1], [1, 4])

    def test_older_callers_do_not_get_invented_audio_metadata(self) -> None:
        for with_text in (False, True):
            with self.subTest(with_text=with_text):
                timings, misses = export(
                    self.directory, self.lang, self.units, {}, with_text=with_text
                )
                self.assertEqual(misses, [])
                self.assertNotIn("audioTrack", timings)


def fixture(version):
    return json.loads((Path(__file__).parent / "fixtures" / f"learnsub-v{version}.json").read_text())


def mutate(data, path, value):
    cursor = data
    parts = path.split(".")
    for part in parts[:-1]:
        cursor = cursor[int(part)] if isinstance(cursor, list) else cursor[part]
    key = int(parts[-1]) if isinstance(cursor, list) else parts[-1]
    if value is DELETE:
        del cursor[key]
    else:
        cursor[key] = value


DELETE = object()


class V3ValidationTest(unittest.TestCase):
    def test_accepts_shared_fixture_and_missing_legacy_text(self):
        data = fixture(3)
        contract.validate_v3(data)
        del data["source"]["texts"]
        data["translations"][1]["units"][0]["src"][0][1] = []
        contract.validate_v3(data)

    def test_accepts_other_languages_and_unknown_subtitle_language(self):
        data = fixture(3)
        data["translations"][0]["language"] = "und"
        data["translations"][1]["language"] = "yue"
        contract.validate_v3(data)
        data["translations"][0]["language"] = "yue"  # same language, different kinds
        contract.validate_v3(data)
        data["translations"] = data["translations"][1:]  # a gloss alone
        contract.validate_v3(data)

    def test_rejects_malformed_contract(self):
        cases = [
            ("translations", []), ("translations", {}), ("version", 2), ("audioTrack", -1),
            ("subtitleOffsetSeconds", float("inf")),
            ("source.texts", []), ("source.cues", [[1000, float("nan"), "crc"]]),
            ("translations.0.kind", "english"), ("translations.0.kind", DELETE),
            ("translations.0.language", "EN"), ("translations.0.language", "en-US"),
            ("translations.0.language", "e"), ("translations.0.language", "engl"),
            ("translations.0.language", None), ("translations.0.language", DELETE),
            ("translations.0.kind", "gloss"),  # duplicate (gloss, en)
            ("translations.0.provenance", "user"),
            ("translations.1.units.0.tr", DELETE),
            ("translations.1.units.0.en", [[0, [0, 4]], [0, [5, 8]]]),  # v2 key only: still no "tr"
            ("translations.1.units.0.influence", [[0.5, 0.5], [0.5, 0.5]]),
            ("translations.1.units.0.influence", [[float("nan")], [0.5]]),
            ("translations.1.units.0.influence", [[1.1], [0.5]]),
            ("translations.1.units.0.src.0.0", 1),
            ("translations.1.units.0.src.0.1", [0, 8]),
            ("translations.1.units.0.src.0.2", float("inf")),
            ("translations.1.units.0.tr.1.1", [5, 9]),
            ("translations.1.units.0.read", [["bonjour", "bonjour"], ["extra", "extra"]]),
        ]
        for path, invalid in cases:
            with self.subTest(path=path, invalid=invalid):
                data = fixture(3)
                if path == "translations.1.units.0.en":
                    del data["translations"][1]["units"][0]["tr"]
                mutate(data, path, invalid)
                with self.assertRaises(ValueError):
                    contract.validate_v3(data)

    def test_rejects_gloss_before_subtitles(self):
        data = fixture(3)
        data["translations"].reverse()
        with self.assertRaisesRegex(ValueError, "order"):
            contract.validate_v3(data)

    def test_down_converts_to_the_shared_v2_fixture(self):
        data = fixture(3)
        data["translations"].insert(1, {**data["translations"][0], "language": "de"})
        data["translations"].append({**data["translations"][-1], "language": "ja"})
        contract.validate_v3(data)
        self.assertEqual(contract.to_v2(data), fixture(2))
        self.assertEqual(len(data["translations"]), 4)  # not modified
        self.assertIn("tr", data["translations"][0]["units"][0])

    def test_down_conversion_keeps_metadata_and_readings(self):
        data = fixture(3)
        data["subtitleOffsetSeconds"] = -1.2
        data["translations"][0]["units"][0]["read"] = [["bonjour", "bonjour"]]
        old = contract.to_v2(data)
        self.assertEqual(old["subtitleOffsetSeconds"], -1.2)
        self.assertEqual(old["translations"]["english"]["units"][0]["read"], [["bonjour", "bonjour"]])
        self.assertEqual(list(old["translations"]["english"]["units"][0]), ["start", "end", "src", "en", "influence", "read"])

    def test_down_conversion_needs_an_english_translation(self):
        data = fixture(3)
        for t in data["translations"]:
            t["language"] = "de"
        with self.assertRaisesRegex(ValueError, "English"):
            contract.to_v2(data)

    def test_legacy_writer_takes_v3(self):
        data = fixture(3)
        self.assertEqual(contract.legacy_v1(data), contract.legacy_v1(fixture(2)))
        data["translations"] = data["translations"][1:]
        self.assertEqual(contract.legacy_v1(data)["texts"]["en"], ["Good day"])


class ValidationTest(unittest.TestCase):
    def fixture(self):
        return fixture(2)

    def test_accepts_shared_fixture_and_missing_legacy_text(self):
        data = self.fixture()
        contract.validate_v2(data)
        del data["source"]["texts"]
        data["translations"]["gloss"]["units"][0]["src"][0][1] = []
        contract.validate_v2(data)

    def test_rejects_malformed_contract(self):
        cases = [
            ("translations", {}), ("version", 3), ("audioTrack", -1),
            ("subtitleOffsetSeconds", float("inf")),
            ("source.texts", []), ("source.cues", [[1000, float("nan"), "crc"]]),
            ("translations.gloss.units.0.influence", [[0.5, 0.5], [0.5, 0.5]]),
            ("translations.gloss.units.0.influence", [[float("nan")], [0.5]]),
            ("translations.gloss.units.0.influence", [[1.1], [0.5]]),
            ("translations.gloss.units.0.src.0.0", 1),
            ("translations.gloss.units.0.src.0.1", [0, 8]),
            ("translations.gloss.units.0.src.0.2", float("inf")),
            ("translations.gloss.units.0.read", [["bonjour", "bonjour"], ["extra", "extra"]]),
        ]
        for path, invalid in cases:
            with self.subTest(path=path, invalid=invalid):
                data = self.fixture()
                cursor = data
                parts = path.split(".")
                for part in parts[:-1]:
                    cursor = cursor[int(part)] if isinstance(cursor, list) else cursor[part]
                key = int(parts[-1]) if isinstance(cursor, list) else parts[-1]
                cursor[key] = invalid
                with self.assertRaises(ValueError):
                    contract.validate_v2(data)

    def test_legacy_writer_preserves_metadata_and_readings(self):
        data = self.fixture()
        data["subtitleOffsetSeconds"] = -1.2
        data["translations"]["english"]["units"][0]["read"] = [["bonjour", "bonjour"]]
        old = contract.legacy_v1(data)
        self.assertEqual(old["version"], 1)
        self.assertEqual(old["audioTrack"], 7)
        self.assertEqual(old["subtitleOffsetSeconds"], -1.2)
        self.assertEqual(old["units"][0]["read"], [["bonjour", "bonjour"]])
        self.assertEqual(old["texts"], {"src": ["Bonjour"], "en": ["Hello there"]})
        self.assertEqual(set(data["translations"]), {"english", "gloss"})

    def test_astral_unicode_uses_codepoint_spans(self):
        data = self.fixture()
        data["source"]["texts"] = ["😀日本語"]
        for track in data["translations"].values():
            track["units"][0]["src"][0][1] = [1, 4]
        contract.validate_v2(data)
        self.assertEqual(contract.rebuild("😀日本語", [1, 4]), "日本語")
        data["translations"]["gloss"]["units"][0]["src"][0][1] = [1, 5]
        with self.assertRaises(ValueError):
            contract.validate_v2(data)


if __name__ == "__main__":
    unittest.main()
