"""Splitting a v3 learnsub into its source and translation layers, as web/src/lib/learnsub/layers.ts does."""
import copy
import json
import unittest
from pathlib import Path

from learnsubs.layers import split, translation_layer

FIXTURES = Path(__file__).parent.parent / "web" / "src" / "lib" / "render" / "fixtures"
CAT, DESU = [0, [0, 1], 1, 1.5], [0, [1, 3], 1.5, 2]
TWO = {"read": [["ねこ", "neko"], ["", ""]]}


def unit(src, **more):
    return {"start": 1, "end": 2, "src": src, "tr": [[0, [0, 3]]], "influence": None, **more}


def translation(units, **more):
    return {"kind": "subtitles", "language": "en", "provenance": "provided", "cues": [[1000, 2000, "b"]],
            "texts": ["Cat"], "units": units, **more}


def timings(*translations, **more):
    return {"format": "learnsub-timings", "version": 3, "lang": "ja",
            "source": {"cues": [[1000, 2000, "a"], [2000, 3000, "b"]], "texts": ["猫です", "犬"]},
            "translations": list(translations), **more}


class SplitTest(unittest.TestCase):
    def matches(self, data, shared):
        before = copy.deepcopy(data)
        source, translations = split(data)
        self.assertEqual({"source": source, "translations": translations}, shared)
        self.assertEqual(json.loads(json.dumps({"source": source, "translations": translations})), shared)
        self.assertEqual(data, before)

    def test_matches_typescript(self):
        self.matches(json.loads((FIXTURES / "B_kaworu.texts.timings.json").read_text()),
                     json.loads((FIXTURES / "B_kaworu.layers.json").read_text()))

    def test_matches_typescript_on_dedupe_readings_and_words_without_runs(self):
        mixed = json.loads((FIXTURES / "layers-mixed.json").read_text())
        self.matches(mixed["timings"], mixed["layers"])
        self.assertEqual(len(mixed["timings"]["translations"]), 2)

    def test_half_readings_are_readings(self):
        source, _ = split(timings(translation([unit([CAT, DESU], read=[["", "neko"], ["です", ""]])])))
        self.assertEqual([w["read"] for w in source["words"]], [["", "neko"], ["です", ""]])

    def test_a_blank_reading_is_not_written(self):
        source, _ = split(timings(translation([unit([CAT, DESU], **TWO)])))
        self.assertEqual(["read" in w for w in source["words"]], [True, False])

    def test_shapes(self):
        source, [tr] = split(timings(translation([unit([CAT, DESU], influence=[[1, 0]], **TWO)])))
        self.assertEqual(source, {
            "format": "learnsub-source", "version": 4, "lang": "ja",
            "cues": [[1000, 2000, "a"], [2000, 3000, "b"]], "texts": ["猫です", "犬"],
            "words": [{"cue": 0, "runs": [0, 1], "start": 1, "end": 1.5, "read": ["ねこ", "neko"]},
                      {"cue": 0, "runs": [1, 3], "start": 1.5, "end": 2}]})
        self.assertEqual(tr, {
            "format": "learnsub-translation", "version": 4, "kind": "subtitles", "language": "en",
            "provenance": "provided", "cues": [[1000, 2000, "b"]], "texts": ["Cat"],
            "units": [{"start": 1, "end": 2, "src": [0, 1], "tr": [[0, [0, 3]]], "influence": [[1, 0]]}]})

    def test_keeps_each_word_once_in_order_of_first_appearance(self):
        other = [1, [0, 1], 2, 3]
        source, translations = split(timings(translation([unit([DESU, CAT])]),
                                             translation([unit([other, CAT, DESU])], kind="gloss")))
        self.assertEqual([[w["cue"], w["runs"], w["start"], w["end"]] for w in source["words"]], [DESU, CAT, other])
        self.assertEqual([t["units"][0]["src"] for t in translations], [[0, 1], [2, 1, 0]])

    def test_no_runs_and_no_times(self):
        source, _ = split(timings(translation([unit([[0, [], None, None]])])))
        self.assertEqual(source["words"], [{"cue": 0, "runs": [], "start": None, "end": None}])

    def test_words_with_no_runs_stay_apart(self):
        source, _ = split(timings(translation([unit([[0, [], 1, 2]])]),
                                  translation([unit([[0, [], 3, 4], [0, [], 1, 2]])], kind="gloss")))
        self.assertEqual([w["start"] for w in source["words"]], [1, 3])

    def test_unplaced_words_with_different_readings_stay_apart(self):
        lost = [0, [], None, None]
        source, translations = split(timings(translation([unit([lost, lost], read=[["か", "ka"], ["き", "ki"]])])))
        self.assertEqual(source["words"], [{"cue": 0, "runs": [], "start": None, "end": None, "read": ["か", "ka"]},
                                           {"cue": 0, "runs": [], "start": None, "end": None, "read": ["き", "ki"]}])
        self.assertEqual(translations[0]["units"][0]["src"], [0, 1])
        source, _ = split(timings(translation([unit([lost], read=[["か", "ka"]]), unit([lost])])))
        self.assertEqual([w.get("read") for w in source["words"]], [["か", "ka"], None])

    def test_an_unplaced_word_with_one_reading_is_stored_once(self):
        lost = [0, [], None, None]
        source, translations = split(timings(translation([unit([lost], read=[["か", "ka"]])]),
                                             translation([unit([lost], read=[["か", "ka"]])], kind="gloss")))
        self.assertEqual(len(source["words"]), 1)
        self.assertEqual([t["units"][0]["src"] for t in translations], [[0], [0]])
        # a blank reading and no reading are the same
        source, _ = split(timings(translation([unit([CAT, lost], read=[["ねこ", "neko"], ["", ""]])]),
                                  translation([unit([lost])], kind="gloss")))
        self.assertEqual(len(source["words"]), 2)

    def test_two_timings_of_a_place_within_one_translation_stay_apart(self):
        source, _ = split(timings(translation([unit([[0, [0, 1], 1, 2]]), unit([[0, [0, 1], 3, 4]])])))
        self.assertEqual([w["start"] for w in source["words"]], [1, 3])


class TranslationLayerTest(unittest.TestCase):
    def layer(self, units, stored=None, **more):
        stored = stored or split(timings(translation([unit([CAT, DESU], **TWO)])))[0]
        return translation_layer(stored, timings(translation(units, kind="gloss", language="de", provenance="generated"),
                                                 **more))

    def test_refers_to_the_stored_words_by_index_leaving_readings_with_them(self):
        layer = self.layer([unit([DESU, CAT], read=[["", ""], ["ねこ", "neko"]], influence=[[1, 0]])])
        self.assertEqual(layer, {
            "format": "learnsub-translation", "version": 4, "kind": "gloss", "language": "de",
            "provenance": "generated", "cues": [[1000, 2000, "b"]], "texts": ["Cat"],
            "units": [{"start": 1, "end": 2, "src": [1, 0], "tr": [[0, [0, 3]]], "influence": [[1, 0]]}]})

    def test_gives_what_splitting_would(self):
        for data in (json.loads((FIXTURES / "B_kaworu.texts.timings.json").read_text()),
                     json.loads((FIXTURES / "layers-mixed.json").read_text())["timings"]):
            source, translations = split(data)
            for tr, want in zip(data["translations"], translations):
                self.assertEqual(translation_layer(source, {**data, "translations": [tr]}), want)

    def test_a_word_with_other_times_or_runs_is_not_in_the_source(self):
        for ref in ([0, [0, 1], 1, 1.6], [0, [0, 2], 1, 1.5], [1, [0, 1], 1, 1.5]):
            with self.subTest(ref=ref), self.assertRaisesRegex(ValueError, "isn't in its source"):
                self.layer([unit([ref], read=[["ねこ", "neko"]])])

    def test_a_word_with_another_reading_is_refused(self):
        with self.assertRaisesRegex(ValueError, "reading"):
            self.layer([unit([CAT], read=[["ネコ", "neko"]])])
        with self.assertRaisesRegex(ValueError, "reading"):
            self.layer([unit([CAT])])

    def test_a_word_without_runs_is_told_by_its_reading(self):
        lost = [0, [], None, None]
        source, _ = split(timings(translation([unit([lost, lost], read=[["か", "ka"], ["き", "ki"]])])))
        self.assertEqual(self.layer([unit([lost], read=[["き", "ki"]])], source)["units"][0]["src"], [1])
        with self.assertRaisesRegex(ValueError, "isn't in its source"):
            self.layer([unit([lost], read=[["く", "ku"]])], source)
        with self.assertRaisesRegex(ValueError, "isn't in its source"):
            self.layer([unit([lost])], source)

    def test_another_source_is_refused(self):
        for other in ({"cues": [[0, 1, "x"], [2000, 3000, "b"]], "texts": ["猫です", "犬"]},
                      {"cues": [[1000, 2000, "a"], [2000, 3000, "b"]], "texts": ["猫だ", "犬"]}):
            with self.subTest(other=other), self.assertRaisesRegex(ValueError, "another source"):
                self.layer([unit([CAT], read=[["ねこ", "neko"]])], source=other)

    def test_one_translation_at_a_time(self):
        source, _ = split(timings(translation([unit([CAT])])))
        with self.assertRaises(ValueError):
            translation_layer(source, timings(translation([unit([CAT])]), translation([unit([CAT])], kind="gloss")))


class DoesNotFitTest(unittest.TestCase):
    def fails(self, pattern, data):
        with self.assertRaisesRegex(ValueError, pattern):
            split(data)

    def test_validation_comes_first(self):
        self.fails("Invalid learnsub", timings(translation([unit([CAT], read=None)])))
        self.fails("Invalid learnsub", timings(translation([unit([CAT, DESU], read=[["a", "b"], None])])))
        self.fails("Invalid learnsub", timings(translation([unit([[0, [0, 1], 1, 1.5, 9]])])))
        self.fails("Invalid learnsub", timings(translation([unit([[0, [0, 1], 1]])])))

    def test_different_times(self):
        self.fails("times", timings(translation([unit([CAT])]), translation([unit([[0, [0, 1], 1, 1.6]])], kind="gloss")))
        self.fails("times", timings(translation([unit([CAT])]), translation([unit([[0, [0, 1], None, None]])], kind="gloss")))

    def test_different_readings(self):
        self.fails("reading", timings(translation([unit([CAT], read=[["ねこ", "neko"]])]),
                                      translation([unit([CAT], read=[["ネコ", "neko"]])], kind="gloss")))
        self.fails("reading", timings(translation([unit([CAT], read=[["ねこ", "neko"]]), unit([CAT], read=[["ネコ", "neko"]])])))

    def test_reading_against_none(self):
        read = {"read": [["ねこ", "neko"]]}
        self.fails("reading", timings(translation([unit([CAT], **read)]), translation([unit([CAT])], kind="gloss")))
        self.fails("reading", timings(translation([unit([CAT])]), translation([unit([CAT], **read)], kind="gloss")))
        self.fails("reading", timings(translation([unit([CAT, DESU], **TWO)]),
                                      translation([unit([DESU], read=[["です", "desu"]])], kind="gloss")))

    def test_all_empty_read(self):
        self.fails("empty", timings(translation([unit([CAT, DESU], read=[["", ""], ["", ""]])])))
        self.fails("empty", timings(translation([unit([], read=[])])))

    def test_read_out_of_line(self):
        self.fails("read", timings(translation([unit([CAT, DESU], read=[["ねこ", "neko"]])])))

    def test_texts(self):
        one = translation([unit([CAT])])
        self.fails("texts", timings(one, source={"cues": [[1000, 2000, "a"]]}))
        self.fails("texts", timings(one, source={"cues": [[1000, 2000, "a"]], "texts": [None]}))
        self.fails("texts", timings(one, source={"cues": [[1000, 2000, "a"], [3000, 4000, "b"]], "texts": ["猫"]}))
        self.fails("texts", timings(translation([unit([CAT])], texts=[None])))
        no_texts = translation([unit([CAT])])
        del no_texts["texts"]
        self.fails("texts", timings(no_texts))

    def test_field_with_no_place(self):
        one = translation([unit([CAT])])
        self.fails("extra", timings(one, extra=1))
        self.fails("extra", timings(translation([unit([CAT])], extra=1)))
        self.fails("extra", timings(one, source={"cues": [[1000, 2000, "a"]], "texts": ["猫"], "extra": 1}))
        self.fails("version", timings(one, version=2))


if __name__ == "__main__":
    unittest.main()
