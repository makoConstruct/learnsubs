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

    def test_a_word_carrying_a_bom_is_found(self) -> None:
        (self.directory / "src.srt").write_text(
            "1\n00:00:01,000 --> 00:00:02,000\n您要不还是早点回家吧\n", encoding="utf-8"
        )
        units = [{**self.units[0], "src_words": [
            {"cue": 0, "surface": "\ufeff您", "start": 1, "end": 1.2},
            {"cue": 0, "surface": "要", "start": 1.2, "end": 1.4},
        ]}]
        timings, misses = export(self.directory, self.lang, units, {"0": [[1, 1]]}, with_text=True)
        self.assertEqual(misses, [])
        self.assertEqual([word[1] for word in timings["translations"][0]["units"][0]["src"]], [[0, 1], [1, 2]])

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
        self.units[0]["src_words"][0].update(above="bonjour", below="bonjour")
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

    def test_a_gloss_in_a_region_s_words_says_so_and_one_without_has_no_region(self) -> None:
        timings, _ = export(self.directory, self.lang, self.units, {"0": [[1]]}, with_text=True, kind="gloss",
                            language="zh", region="TW")
        [gloss] = timings["translations"]
        self.assertEqual(list(gloss)[:3], ["kind", "language", "region"])
        self.assertEqual((gloss["language"], gloss["region"]), ("zh", "TW"))
        timings, _ = export(self.directory, self.lang, self.units, {"0": [[1]]}, with_text=True, kind="gloss",
                            language="zh")
        self.assertNotIn("region", timings["translations"][0])

    def test_export_counts_astral_characters_as_single_codepoints(self) -> None:
        (self.directory / "src.srt").write_text("1\n00:00:01,000 --> 00:00:02,000\n😀日本語\n")
        self.units[0]["src_words"][0]["surface"] = "日本語"
        timings, misses = export(self.directory, self.lang, self.units, {}, with_text=True)
        self.assertEqual(misses, [])
        self.assertEqual(timings["translations"][0]["units"][0]["src"][0][1], [1, 4])

    def test_a_unit_s_groups_are_on_it_and_a_learnsub_without_any_is_as_before(self) -> None:
        (self.directory / "src.srt").write_text("1\n00:00:01,000 --> 00:00:02,000\nBonjour Marie\n")
        self.units[0]["src_words"] = [{"cue": 0, "surface": "Bonjour", "start": 1, "end": 1.5},
                                      {"cue": 0, "surface": "Marie", "start": 1.5, "end": 2}]
        infl = {"0": [[1, 0.5]]}
        plain, _ = export(self.directory, self.lang, self.units, infl, with_text=True)
        self.assertNotIn("groups", plain["translations"][0]["units"][0])
        for groups in ({}, {"0": []}, {"1": [[[0, 1], [0]]]}):  # none, an empty list, another unit's
            with self.subTest(groups=groups):
                timings, _ = export(self.directory, self.lang, self.units, infl, with_text=True, groups=groups)
                self.assertEqual(json.dumps(timings), json.dumps(plain))
        timings, misses = export(self.directory, self.lang, self.units, infl, with_text=True,
                                 groups={"0": [[[0, 1], [0]]]})
        self.assertEqual(misses, [])
        [unit] = timings["translations"][0]["units"]
        self.assertEqual(unit["groups"], [[[0, 1], [0]]])
        self.assertEqual({k: v for k, v in unit.items() if k != "groups"}, plain["translations"][0]["units"][0])

    def test_groups_on_a_unit_without_influence_are_refused(self) -> None:
        (self.directory / "src.srt").write_text("1\n00:00:01,000 --> 00:00:02,000\nBonjour Marie\n")
        self.units[0]["src_words"] = [{"cue": 0, "surface": "Bonjour", "start": 1, "end": 1.5},
                                      {"cue": 0, "surface": "Marie", "start": 1.5, "end": 2}]
        with self.assertRaisesRegex(ValueError, "groups"):
            export(self.directory, self.lang, self.units, {}, groups={"0": [[[0, 1], [0]]]})

    def test_a_unit_s_glosses_are_on_it_and_a_learnsub_without_any_is_as_before(self) -> None:
        (self.directory / "src.srt").write_text("1\n00:00:01,000 --> 00:00:02,000\nBonjour Marie\n")
        self.units[0]["src_words"] = [{"cue": 0, "surface": "Bonjour", "start": 1, "end": 1.5},
                                      {"cue": 0, "surface": "Marie", "start": 1.5, "end": 2}]
        infl = {"0": [[1, 0.5]]}
        plain, _ = export(self.directory, self.lang, self.units, infl, with_text=True)
        self.assertNotIn("glosses", plain["translations"][0]["units"][0])
        for glosses in ({}, {"0": ["", ""]}, {"1": ["hello", "Marie"]}):  # none, every one empty, another unit's
            with self.subTest(glosses=glosses):
                timings, _ = export(self.directory, self.lang, self.units, infl, with_text=True, glosses=glosses)
                self.assertEqual(json.dumps(timings), json.dumps(plain))
        timings, misses = export(self.directory, self.lang, self.units, infl, with_text=True,
                                 glosses={"0": ["hello", ""]})
        self.assertEqual(misses, [])
        [unit] = timings["translations"][0]["units"]
        self.assertEqual(unit["glosses"], ["hello", ""])
        self.assertEqual({k: v for k, v in unit.items() if k != "glosses"}, plain["translations"][0]["units"][0])

    def test_a_unit_without_influence_has_its_glosses(self) -> None:
        timings, _ = export(self.directory, self.lang, self.units, {}, with_text=True, glosses={"0": ["hello"]})
        [unit] = timings["translations"][0]["units"]
        self.assertIsNone(unit["influence"])
        self.assertEqual(unit["glosses"], ["hello"])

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

    @staticmethod
    def chinese_glosses(*regions):
        """fixture(3) with its gloss in Chinese, once for each of `regions` (None: without one)."""
        data = fixture(3)
        gloss = data["translations"].pop()
        for region in regions:
            data["translations"].append({**gloss, "language": "zh", **({} if region is None else {"region": region})})
        return data

    def test_a_gloss_in_a_region_s_words_is_another_translation_than_one_without(self):
        contract.validate_v3(self.chinese_glosses(None, "TW"))
        contract.validate_v3(self.chinese_glosses("TW"))
        contract.validate_v3(fixture(3))  # no region anywhere: as before
        for regions in ((None, None), ("TW", "TW")):
            with self.subTest(regions=regions), self.assertRaisesRegex(ValueError, "duplicate translation"):
                contract.validate_v3(self.chinese_glosses(*regions))

    def test_a_region_is_one_of_its_language_s_on_a_gloss_only(self):
        subtitles = self.chinese_glosses(None)
        subtitles["translations"][0].update(language="zh", region="TW")
        cases = {"on subtitles": subtitles, "of German": fixture(3), "Hong Kong": self.chinese_glosses("HK"),
                 "null": self.chinese_glosses(None), "empty": self.chinese_glosses(""),
                 "not a string": self.chinese_glosses(["TW"])}
        cases["of German"]["translations"][1].update(language="de", region="TW")
        cases["null"]["translations"][1]["region"] = None
        for case, data in cases.items():
            with self.subTest(case), self.assertRaisesRegex(ValueError, "translation region"):
                contract.validate_v3(data)

    def test_signs_by_language_in_order_of_start(self):
        data = fixture(3)
        data["signs"] = {"en": [[1000, 2000, "Mom"], [1000, 2500.5, "Breaking News 🚪"]], "yue": [], "und": [[0, 0, "x"]]}
        contract.validate_v3(data)
        for signs in ({"EN": [[1000, 2000, "Mom"]]}, {"en": [[2000, 3000, "A"], [1000, 4000, "B"]]},
                      {"en": [[1000, 2000, "\ud800"]]}, {"en": [[1000, 2000, "a\udc00b"]]},
                      {"en": [[1000, 2000, ""]]}, {"en": [[2000, 1000, "Mom"]]}, {"en": [[float("nan"), 2000, "a"]]},
                      {"en": [[1000, 2000, "Mom", 1]]}, {"en": "Mom"}, [[1000, 2000, "Mom"]], None):
            with self.subTest(signs=signs), self.assertRaisesRegex(ValueError, "signs"):
                contract.validate_v3({**data, "signs": signs})

    @staticmethod
    def grouped(groups):
        """A learnsub of one unit of four spoken and three translated words, with these groups."""
        unit = {"start": 1, "end": 2, "src": [[0, [i, i + 1], 1, 2] for i in range(0, 8, 2)],
                "tr": [[0, [i, i + 1]] for i in range(0, 6, 2)], "influence": [[0.5] * 4] * 3, "groups": groups}
        return {"format": "learnsub-timings", "version": 3, "lang": "fr",
                "source": {"cues": [[1000, 2000, "a"]], "texts": ["a b c d"]},
                "translations": [{"kind": "subtitles", "language": "en", "cues": [[1000, 2000, "b"]],
                                  "texts": ["e f g"], "provenance": "provided", "units": [unit]}]}

    def test_groups_of_a_unit_s_spoken_and_translated_words(self):
        contract.validate_v3(self.grouped([[[0, 1], [0]], [[3], [1, 2]]]))
        contract.validate_v3(self.grouped([[[0, 1, 2, 3], [0, 1, 2]]]))

    def test_rejects_malformed_groups(self):
        cases = {
            "not a list": {"src": [0, 1], "tr": [0]},
            "an empty list": [],
            "a group not a list": [7],
            "a group of three lists": [[[0, 1], [0], [1]]],
            "a group of one list": [[[0, 1, 2]]],
            "a side not a list": [[[0, 1], 0]],
            "an index not an integer": [[[0, 1.0], [0]]],
            "an index a boolean": [[[0, True], [0]]],
            "a negative index": [[[-1, 0], [0]]],
            "a spoken index out of range": [[[0, 4], [0]]],
            "a translated index out of range": [[[0, 1], [3]]],
            "a side out of order": [[[1, 0], [0]]],
            "a word twice in a side": [[[0, 0], [1]]],
            "a spoken word in two groups": [[[0, 1], [0]], [[1, 2], [2]]],
            "a translated word in two groups": [[[0, 1], [0]], [[2, 3], [0]]],
            "an empty spoken side": [[[], [0, 1, 2]]],
            "an empty translated side": [[[0, 1, 2], []]],
            "fewer than three words": [[[0], [0]]],
        }
        for case, groups in cases.items():
            with self.subTest(case), self.assertRaisesRegex(ValueError, "groups"):
                contract.validate_v3(self.grouped(groups))

    def test_rejects_groups_on_a_unit_without_influence(self):
        data = self.grouped([[[0, 1], [0]]])
        data["translations"][0]["units"][0]["influence"] = None
        with self.assertRaisesRegex(ValueError, "groups"):
            contract.validate_v3(data)

    def glossed(self, glosses, influence=None):
        """grouped()'s learnsub of four spoken words without groups, its unit with these glosses and influence."""
        data = self.grouped(None)
        unit = data["translations"][0]["units"][0]
        del unit["groups"]
        unit |= {"influence": influence, "glosses": glosses}
        return data

    def test_glosses_of_a_unit_s_spoken_words_with_or_without_influence(self):
        for influence in (None, [[0.5] * 4] * 3):
            with self.subTest(influence=influence):
                contract.validate_v3(self.glossed(["love", "", "[topic]", "here"], influence))
                contract.validate_v3(self.glossed(["", "", "", "here"], influence))

    def test_rejects_glosses_not_a_list(self):
        with self.assertRaisesRegex(ValueError, "glosses"):
            contract.validate_v3(self.glossed("love"))  # as long as the four spoken words: only its type is wrong

    def test_rejects_glosses_with_one_not_a_string(self):
        for gloss in (None, 1, ["love"]):
            with self.subTest(gloss=gloss), self.assertRaisesRegex(ValueError, "glosses"):
                contract.validate_v3(self.glossed(["love", gloss, "[topic]", "here"]))

    def test_rejects_fewer_glosses_than_spoken_words(self):
        with self.assertRaisesRegex(ValueError, "glosses"):
            contract.validate_v3(self.glossed(["love", "", "[topic]"]))

    def test_rejects_more_glosses_than_spoken_words(self):
        with self.assertRaisesRegex(ValueError, "glosses"):
            contract.validate_v3(self.glossed(["love", "", "[topic]", "here", "now"]))

    def test_rejects_glosses_all_empty(self):
        with self.assertRaisesRegex(ValueError, "glosses"):
            contract.validate_v3(self.glossed(["", "", "", ""]))

    def test_rejects_gloss_before_subtitles(self):
        data = fixture(3)
        data["translations"].reverse()
        with self.assertRaisesRegex(ValueError, "order"):
            contract.validate_v3(data)

    def test_accepts_missing_text_and_empty_spans(self):
        data = fixture(3)
        del data["source"]["texts"]
        data["translations"][1]["units"][0]["src"][0][1] = []
        contract.validate_v3(data)

    def test_astral_unicode_uses_codepoint_spans(self):
        data = fixture(3)
        data["source"]["texts"] = ["😀日本語"]
        for translation in data["translations"]:
            translation["units"][0]["src"][0][1] = [1, 4]
        contract.validate_v3(data)
        self.assertEqual(contract.rebuild("😀日本語", [1, 4]), "日本語")
        data["translations"][1]["units"][0]["src"][0][1] = [1, 5]
        with self.assertRaises(ValueError):
            contract.validate_v3(data)


if __name__ == "__main__":
    unittest.main()
