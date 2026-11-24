"""The layers the pipeline writes (format 5): a source from its aligned subtitles, and a translation on a stored source.
SharedFixtureTest holds them to the files web/src/lib/learnsub/layers.spec.ts holds the site's to."""
import json
import re
import tempfile
import unittest
from dataclasses import asdict
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

from learnsubs import langs, trace
from learnsubs.langs import han, scripts
from learnsubs.addition import rebuild_source
from learnsubs.layers import VERSION, check_scripts, source_layer, translation_layer, with_signs
from learnsubs.pair import pair_section
from learnsubs.text import Word, _core, clean_tr
from learnsubs.timings import crc, export, rebuild

FIXTURES = Path(__file__).parent.parent / "web" / "src" / "lib" / "render" / "fixtures"
LANG = SimpleNamespace(code="ja", clean=clean_tr, cue_sep="　", script=None)
UNLABELLED = SimpleNamespace(code="ja", clean=lambda text: re.sub(r"（[^）]*）", "", clean_tr(text)),  # as langs/ja.py
                             script=None)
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


def stored(*words):
    """A stored source of timings()'s two lines, with these words."""
    return {"format": "learnsub-source", "version": 5, "lang": "ja", "cues": [[1000, 2000, "a"], [2000, 3000, "b"]],
            "shifts": [0, 0], "texts": ["猫です", "犬"], "words": list(words)}


def placed(ref, read=None):
    cue, runs, start, end = ref
    return {"cue": cue, "runs": runs, "start": start, "end": end, **({"read": read} if read else {})}


def word(surface, start, end, core=None, above="", below=""):
    """A word as alignment writes it."""
    return asdict(Word(surface, _core(surface) if core is None else core, "", "", "", start=start, end=end,
                       above=above, below=below))


class SourceLayerTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.d = Path(tmp.name)

    def aligned(self, lines, offsets=None, lang=LANG):
        """d/src.srt of lines (text, its words), two seconds each from 0:01 with a second between them, and what
        alignment writes for it: each line moved by its offset (s)."""
        stamp = lambda s: f"00:00:{s:02},000"
        (self.d / "src.srt").write_text("".join(
            f"{i + 1}\n{stamp(1 + 3 * i)} --> {stamp(3 + 3 * i)}\n{text}\n\n" for i, (text, _) in enumerate(lines)))
        return {"lang": "ja", "cues": [
            {"start": round(1 + 3 * i + off, 3), "end": round(3 + 3 * i + off, 3), "offset": off,
             "text": lang.clean(text), "words": words}
            for i, ((text, words), off) in enumerate(zip(lines, offsets or [0] * len(lines)))]}

    def test_a_word_written_before_the_aids_were_called_above_and_below_has_none(self):
        old = {k: v for k, v in word("猫", 1.2, 1.7).items() if k not in ("above", "below")} | {"kana": "ねこ", "romaji": "neko"}
        layer = source_layer(self.d, LANG, self.aligned([("猫", [old])]))
        self.assertEqual(layer["words"], [{"cue": 0, "runs": [0, 1], "start": 1.2, "end": 1.7}])

    def test_a_source_layer_keeps_each_lines_shift_and_every_word_in_line_order(self):
        aligned = self.aligned([("猫です", [word("猫", 1.2, 1.7, above="ねこ", below="neko"), word("です", 1.7, 2.2)]),
                                ("犬", [word("犬", 2.6, 3.4)])], offsets=[0.2, -1.5])
        layer = source_layer(self.d, LANG, aligned)
        self.assertEqual((layer["version"], layer["shifts"]), (5, [0.2, -1.5]))
        self.assertEqual([w["cue"] for w in layer["words"]], [0, 0, 1])
        self.assertEqual(layer, {
            "format": "learnsub-source", "version": 5, "lang": "ja",
            "cues": [[1000, 3000, crc("猫です")], [4000, 6000, crc("犬")]],  # their own times
            "shifts": [0.2, -1.5], "texts": ["猫です", "犬"],
            "words": [{"cue": 0, "runs": [0, 1], "start": 1.2, "end": 1.7, "read": ["ねこ", "neko"]},
                      {"cue": 0, "runs": [1, 3], "start": 1.7, "end": 2.2},
                      {"cue": 1, "runs": [0, 1], "start": 2.6, "end": 3.4}]})

    def test_a_core_is_stored_only_where_the_rebuild_would_get_it_wrong(self):
        # "５０％、" has the core "５０％": stripping punctuation would give "５０"
        layer = source_layer(self.d, LANG, self.aligned([("確率は５０％、", [word("確率は", 1, 2), word("５０％、", 2, 3, core="５０％")])]))
        self.assertEqual([w.get("core") for w in layer["words"]], [None, "５０％"])
        # As MeCab splits it, ％ is a word of its own: with the comma after it, the rebuild would take "％、" for its core.
        layer = source_layer(self.d, LANG, self.aligned([("５０％、", [word("５０", 1, 2), word("％、", 2, 3, core="％")])]))
        self.assertEqual([w.get("core") for w in layer["words"]], [None, "％"])
        # Bare, it is its own core, as the rebuild takes it.
        layer = source_layer(self.d, LANG, self.aligned([("５０％", [word("５０", 1, 2), word("％", 2, 3, core="％")])]))
        self.assertEqual([w.get("core") for w in layer["words"]], [None, None])

    def test_half_readings_are_readings_and_a_blank_one_is_not_written(self):
        layer = source_layer(self.d, LANG, self.aligned([("猫です犬", [
            word("猫", 1, 2, below="neko"), word("です", 2, 2.5, above="です"), word("犬", 2.5, 3)])]))
        self.assertEqual([w.get("read") for w in layer["words"]], [["", "neko"], ["です", ""], None])

    def test_times_are_rounded_as_the_export_rounds_them_and_a_word_without_times_has_none(self):
        layer = source_layer(self.d, LANG, self.aligned([("猫です", [word("猫", 1.23456, 1.99999), word("です", None, None)])],
                                                        offsets=[0.30004]))
        self.assertEqual([(w["start"], w["end"]) for w in layer["words"]], [(1.235, 2.0), (None, None)])
        self.assertEqual(layer["shifts"], [0.3])

    def test_a_word_is_found_after_the_one_before_it_and_one_not_in_its_line_has_no_runs(self):
        layer = source_layer(self.d, LANG, self.aligned([("non, non", [
            word("non, ", 1, 2), word("ah", 2, 2.5), word("non", 2.5, 3)])]))
        self.assertEqual([w["runs"] for w in layer["words"]], [[0, 4], [], [5, 8]])

    def test_the_text_is_the_files_and_runs_count_in_it(self):
        # A speaker label is in the file and not in what was aligned.
        aligned = self.aligned([("（男）猫です", [word("猫", 1, 2), word("です", 2, 3)])], lang=UNLABELLED)
        self.assertEqual(aligned["cues"][0]["text"], "猫です")
        layer = source_layer(self.d, UNLABELLED, aligned)
        self.assertEqual((layer["texts"], layer["cues"], [w["runs"] for w in layer["words"]]),
                         (["（男）猫です"], [[1000, 3000, crc("（男）猫です")]], [[3, 4], [4, 6]]))

    def test_an_aligned_source_of_other_lines_is_refused(self):
        aligned = self.aligned([("猫です", [word("猫です", 1, 2)]), ("犬", [word("犬", 4, 5)])])
        for other in ({**aligned, "cues": aligned["cues"][:1]},
                      {**aligned, "cues": [aligned["cues"][0], {**aligned["cues"][1], "text": "鳥"}]}):
            with self.subTest(lines=[c["text"] for c in other["cues"]]), self.assertRaisesRegex(ValueError, "lines"):
                source_layer(self.d, LANG, other)

    def test_a_translation_exported_from_the_same_aligned_source_finds_every_word_it_refers_to(self):
        # The export finds each word in its line as the layer did: a repeated word, a word not in its line, and the gap
        # pairing puts after a line's last word when the next line joins its unit.
        aligned = self.aligned([("non, non", [word("non, ", 1, 2), word("ah", 2, 2.5), word("non ", 2.5, 3)]),
                                ("猫です", [word("猫", 3.5, 4, above="ねこ", below="neko"), word("です", 4, 5)])],
                               offsets=[0, -0.5])
        (self.d / "src_aligned.json").write_text(json.dumps(aligned))
        (self.d / "tr.srt").write_text("1\n00:00:01,000 --> 00:00:06,000\nNo, no. It's a cat\n")
        units = pair_section(self.d, LANG)
        self.assertEqual(len(units), 1)
        exported, misses = export(self.d, LANG, units, {}, with_text=True, kind="gloss", language="en")
        self.assertEqual(misses, [("src", 0, "ah")])
        source = source_layer(self.d, LANG, aligned)
        self.assertEqual(translation_layer(source, exported, asked=None)["units"][0]["src"], [0, 1, 2, 3, 4])


class TranslationLayerTest(unittest.TestCase):
    def layer(self, units, source=None, **more):
        source = source or stored(placed(CAT, ["ねこ", "neko"]), placed(DESU))
        return translation_layer(source, timings(translation(units, kind="gloss", language="de", provenance="generated"),
                                                 **more), asked=None)

    def test_refers_to_the_stored_words_by_index_leaving_readings_with_them(self):
        layer = self.layer([unit([DESU, CAT], read=[["", ""], ["ねこ", "neko"]], influence=[[1, 0]])])
        self.assertEqual(layer, {
            "format": "learnsub-translation", "version": 5, "kind": "gloss", "language": "de",
            "cues": [[1000, 2000, "b"]], "texts": ["Cat"],
            "units": [{"start": 1, "end": 2, "src": [1, 0], "tr": [[0, [0, 3]]], "influence": [[1, 0]]}]})

    def test_a_unit_s_groups_are_in_the_layer_and_a_unit_without_any_is_as_before(self):
        plain = unit([CAT, DESU], read=TWO["read"], influence=[[1, 0]])
        grouped = self.layer([{**plain, "groups": [[[0, 1], [0]]]}])
        self.assertEqual(grouped["units"][0]["groups"], [[[0, 1], [0]]])
        layer = self.layer([plain])
        self.assertEqual(json.dumps(layer), json.dumps({
            "format": "learnsub-translation", "version": 5, "kind": "gloss", "language": "de",
            "cues": [[1000, 2000, "b"]], "texts": ["Cat"],
            "units": [{"start": 1, "end": 2, "tr": [[0, [0, 3]]], "influence": [[1, 0]], "src": [0, 1]}]}))
        del grouped["units"][0]["groups"]
        self.assertEqual(json.dumps(grouped), json.dumps(layer))

    def test_a_unit_s_glosses_are_in_the_layer_beside_its_groups_and_a_unit_without_any_is_as_before(self):
        plain = unit([CAT, DESU], read=TWO["read"], influence=[[1, 0]])
        both = self.layer([{**plain, "groups": [[[0, 1], [0]]], "glosses": ["cat", "[polite]"]}])
        self.assertEqual((both["units"][0]["groups"], both["units"][0]["glosses"]), ([[[0, 1], [0]]], ["cat", "[polite]"]))
        unscored = self.layer([unit([CAT, DESU], read=TWO["read"], glosses=["cat", ""])])
        self.assertEqual(unscored["units"][0]["glosses"], ["cat", ""])
        layer = self.layer([plain])
        self.assertNotIn("glosses", layer["units"][0])
        for k in ("groups", "glosses"):
            del both["units"][0][k]
        self.assertEqual(json.dumps(both), json.dumps(layer))

    def test_a_translation_layer_has_no_provenance(self):
        for provenance in ("generated", "provided"):
            exported = timings(translation([unit([CAT], read=[["ねこ", "neko"]])], provenance=provenance))
            self.assertNotIn("provenance", translation_layer(stored(placed(CAT, ["ねこ", "neko"])), exported, asked=None))

    def test_the_stored_source_is_left_as_it_is(self):
        source = stored(placed(CAT, ["ねこ", "neko"]), placed(DESU))
        before = repr(source)
        self.layer([unit([DESU])], source)
        self.assertEqual(repr(source), before)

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
        source = stored(placed(lost, ["か", "ka"]), placed(lost, ["き", "ki"]))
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
        with self.assertRaises(ValueError):
            translation_layer(stored(placed(CAT)),
                              timings(translation([unit([CAT])]), translation([unit([CAT])], kind="gloss")), asked=None)


def shared(name):
    return json.loads((FIXTURES / name).read_text())


SERBIAN = ["Љубав је овде.", "Batou и Џон\nиду кући."]


def refs(texts, line, *words):
    """References to `words` of line `line`, each found after the one before."""
    out, pos = [], 0
    for w in words:
        a = texts[line].index(w, pos)
        out.append([line, [a, pos := a + len(w)]])
    return out


def serbian(texts=SERBIAN, language="sr", **more):
    """A gloss of timings()'s two lines: every word of each line, the first unit scored."""
    units = [{"start": 1, "end": 2, "src": [CAT], "tr": refs(texts, 0, *texts[0].split()), "influence": None},
             {"start": 2, "end": 3, "src": [DESU], "tr": refs(texts, 1, *texts[1].split()) if len(texts) > 1 else [],
              "influence": None}]
    units[0]["influence"] = [[k / 4] for k in range(len(units[0]["tr"]))]
    return timings({"kind": "gloss", "language": language, "provenance": "generated",
                    "cues": [[1000 * (i + 1), 1000 * (i + 2), crc(t)] for i, t in enumerate(texts)], "texts": list(texts),
                    "units": units, **more})


class SecondScriptTest(unittest.TestCase):
    """A translation in a language with a second script (languages.json `second`) is stored in both."""
    SOURCE = stored(placed(CAT), placed(DESU))

    def test_a_serbian_translation_has_its_lines_and_every_word_s_place_in_latin(self):
        layer = translation_layer(self.SOURCE, serbian(), asked=None)
        latin = layer["scripts"]["Latn"]
        self.assertEqual(list(layer["scripts"]), ["Latn"])
        self.assertEqual(latin["texts"], ["Ljubav je ovde.", "Batou i Džon\nidu kući."])
        self.assertEqual(len(latin["tr"]), len(layer["units"]))
        # Љ and Џ become two letters: the word's span takes in both, and what follows is one place on.
        self.assertEqual(latin["tr"][0], [[0, [0, 6]], [0, [7, 9]], [0, [10, 15]]])
        self.assertEqual(latin["tr"][1], [[1, [0, 5]], [1, [6, 7]], [1, [8, 12]], [1, [13, 16]], [1, [17, 22]]])
        for unit_, places in zip(layer["units"], latin["tr"]):
            self.assertEqual(len(places), len(unit_["tr"]))
            for (line, runs), (latin_line, latin_runs) in zip(unit_["tr"], places):
                self.assertEqual(latin_line, line)
                self.assertEqual(rebuild(latin["texts"][line], latin_runs),
                                 scripts.convert("sr-Cyrl-Latn", rebuild(layer["texts"][line], runs))[0])

    def test_a_word_in_two_runs_has_each_run_placed(self):
        learnsub = serbian()
        learnsub["translations"][0]["units"][0]["tr"] = [[0, [0, 1, 4, 5]]]  # Љ and в
        learnsub["translations"][0]["units"][0]["influence"] = [[1]]
        self.assertEqual(translation_layer(self.SOURCE, learnsub, asked=None)["scripts"]["Latn"]["tr"][0],
                         [[0, [0, 2, 5, 6]]])

    def test_everything_else_is_stored_once_as_it_is_without_a_second_script(self):
        layer = translation_layer(self.SOURCE, serbian(), asked=None)
        plain = translation_layer(self.SOURCE, serbian(language="ru"), asked=None)
        self.assertNotIn("scripts", plain)
        self.assertEqual({k: v for k, v in layer.items() if k != "scripts"}, {**plain, "language": "sr"})
        self.assertEqual(layer["texts"], SERBIAN)

    def test_a_unit_s_glosses_are_converted_as_its_lines_are_and_a_unit_without_any_has_none(self):
        learnsub = serbian()
        learnsub["translations"][0]["units"][0]["glosses"] = ["Љубав је"]
        latin = translation_layer(self.SOURCE, learnsub, asked=None)["scripts"]["Latn"]
        self.assertEqual(list(latin), ["texts", "tr", "glosses"])
        self.assertEqual(latin["glosses"], [["Ljubav je"], None])
        learnsub["translations"][0]["units"][1]["glosses"] = ["Џон"]
        self.assertEqual(translation_layer(self.SOURCE, learnsub, asked=None)["scripts"]["Latn"]["glosses"],
                         [["Ljubav je"], ["Džon"]])

    def test_a_second_script_without_glosses_has_its_lines_and_places_alone(self):
        self.assertEqual(list(translation_layer(self.SOURCE, serbian(), asked=None)["scripts"]["Latn"]),
                         ["texts", "tr"])

    def test_serbian_already_in_latin_letters_has_one_rendering(self):
        self.assertNotIn("scripts", translation_layer(self.SOURCE, serbian(["Ljubav je ovde.", "Batou i Džon"]),
                                                      asked=None))
        glossed = serbian(["Ljubav je ovde.", "Batou i Džon"])
        glossed["translations"][0]["units"][0]["glosses"] = ["Љубав"]
        self.assertNotIn("scripts", translation_layer(self.SOURCE, glossed, asked=None))

    def test_one_cyrillic_line_among_latin_ones_is_enough(self):
        layer = translation_layer(self.SOURCE, serbian(["Ljubav je ovde.", "Batou и Џон"]), asked=None)
        self.assertEqual(layer["scripts"]["Latn"]["texts"], ["Ljubav je ovde.", "Batou i Džon"])


ZH = langs.get("zh")


def exported(language, texts):
    """serbian()'s gloss, of a Japanese source, in `language`."""
    return serbian(texts, language=language)


def exported_zh(texts):
    return exported("zh", texts)


class HanScripts(unittest.TestCase):
    """A Chinese layer records the script its text is in (`script`) and carries the other as a rendering (`scripts`):
    the same number of lines, each as long in code points as its stored line, so that words' runs and readings apply
    to both."""
    source = SecondScriptTest.SOURCE

    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.d = Path(tmp.name)

    def aligned_of(self, texts):
        """SourceLayerTest's aligned source of `texts`, each line one word."""
        return SourceLayerTest.aligned(self, [(t, [word(t, 1, 2)]) for t in texts], lang=ZH)

    def test_a_traditional_source_records_it_and_carries_simplified(self):
        d = self.d
        layer = source_layer(d, langs.in_script(ZH, "Hant"), self.aligned_of(["這個世界最令人難受的", "跟著我"]))
        self.assertEqual(layer["script"], "Hant")
        self.assertEqual(layer["scripts"], {"Hans": {"texts": ["这个世界最令人难受的", "跟着我"]}})
        self.assertEqual(layer["texts"], ["這個世界最令人難受的", "跟著我"])
        check_scripts(layer)

    def test_a_simplified_source_carries_traditional_by_s2tw(self):
        # "I eat noodles": s2tw writes 麵 "noodles" here (its phrase tables), not 面 "face"
        layer = source_layer(self.d, langs.in_script(ZH, "Hans"), self.aligned_of(["我吃面"]))
        self.assertEqual((layer["script"], layer["scripts"]), ("Hans", {"Hant": {"texts": [han.to_hant("我吃面")]}}))

    def test_a_source_with_no_script_is_as_before(self):
        layer = source_layer(self.d, ZH, self.aligned_of(["這個世界"]))
        self.assertNotIn("script", layer); self.assertNotIn("scripts", layer)

    def test_a_source_the_conversion_leaves_alone_has_no_rendering(self):
        layer = source_layer(self.d, langs.in_script(ZH, "Hans"), self.aligned_of(["OK", "你好"]))
        self.assertEqual(layer["script"], "Hans"); self.assertNotIn("scripts", layer)

    def test_a_conversion_that_changes_a_length_leaves_no_rendering(self):
        # Neither conversion has changed a line's length on the lines measured, so one that does is stood in
        with patch.object(han, "to_hant", lambda line, cantonese=False: "麵"):  # 面条 "noodles" as one character
            layer = source_layer(self.d, langs.in_script(ZH, "Hans"), self.aligned_of(["面条"]))
        self.assertEqual(layer["script"], "Hans"); self.assertNotIn("scripts", layer)

    def test_a_rendering_is_never_a_reason_for_a_layer_to_fail(self):
        # A conversion that raises, or gives something other than lines (characters lists as long as the lines): the
        # layer keeps its script and has no rendering, and the trace says why.
        def fails(lines, script, cantonese=False):
            raise RuntimeError("no converter")

        def characters(lines, script, cantonese=False):
            return "Hant", [list(line) for line in lines]

        for rendering, why in ((fails, "RuntimeError: no converter"), (characters, "texts")):
            with self.subTest(why=why), tempfile.TemporaryDirectory() as kept:
                with trace.recording(Path(kept)), patch.object(han, "rendering", rendering):
                    layer = source_layer(self.d, langs.in_script(ZH, "Hans"), self.aligned_of(["我吃面"]))
                notes = [json.loads(line) for line in (Path(kept) / "trace.jsonl").read_text().splitlines()]
                self.assertEqual(layer["script"], "Hans"); self.assertNotIn("scripts", layer)
                [note] = [n for n in notes if n["kind"] == "script.rendering"]
                self.assertEqual((note["layer"], note["kept"]), ("source", False))
                self.assertIn(why, note["why"])
        # A translation's note names it by its language and, a Taiwan gloss's, its region.
        for more, named in (({"region": "TW"}, "zh-TW"), ({}, "zh")):
            with self.subTest(named=named), tempfile.TemporaryDirectory() as kept:
                with trace.recording(Path(kept)), patch.object(han, "rendering", fails):
                    translation_layer(self.source, serbian(["這個世界最令人難受的是窮"], language="zh", **more), asked=None)
                notes = [json.loads(line) for line in (Path(kept) / "trace.jsonl").read_text().splitlines()]
                [note] = [n for n in notes if n["kind"] == "script.rendering"]
                self.assertEqual((note["layer"], note["kept"]), (named, False))

    def test_a_length_the_conversion_changes_is_noted(self):
        with tempfile.TemporaryDirectory() as kept:
            with trace.recording(Path(kept)):
                with patch.object(han, "to_hant", lambda line, cantonese=False: "麵"):
                    source_layer(self.d, langs.in_script(ZH, "Hans"), self.aligned_of(["面条"]))
                source_layer(self.d, langs.in_script(ZH, "Hans"), self.aligned_of(["OK", "你好"]))  # nothing to note
            notes = [json.loads(line) for line in (Path(kept) / "trace.jsonl").read_text().splitlines()]
        [note] = [n for n in notes if n["kind"] == "script.rendering"]
        self.assertEqual((note["kept"], note["why"]), (False, "converting changes the length of 1 of 1 lines"))

    def test_a_chinese_translation(self):
        # a ja source, zh gloss
        layer = translation_layer(self.source, exported_zh(["这个世界最令人难受的是穷", "我们走吧"]), asked=None)
        self.assertEqual(layer["script"], "Hans")
        self.assertEqual(layer["scripts"]["Hant"]["texts"], ["這個世界最令人難受的是窮", "我們走吧"])
        self.assertEqual(layer["scripts"]["Hant"]["tr"], [u["tr"] for u in layer["units"]])
        check_scripts(layer)

    def test_a_chinese_translation_converts_its_glosses_one_at_a_time(self):
        # "I eat noodles", "let's go": the line's 面 is 麵 by s2tw's phrase tables, the gloss's alone stays 面 "face"
        learnsub = exported_zh(["我吃面", "我们走吧"])
        learnsub["translations"][0]["units"][0]["glosses"] = ["面"]
        layer = translation_layer(self.source, learnsub, asked=None)
        self.assertEqual(layer["scripts"], {"Hant": {"texts": ["我吃麵", "我們走吧"], "tr": [u["tr"] for u in layer["units"]],
                                                     "glosses": [["面"], None]}})

    def test_a_traditional_translation_records_it_and_carries_simplified(self):
        # Subtitles supplied in traditional characters ("Following us", then Link Click's lines as in test_job_seams):
        # 23 characters only traditional writes, so the layer's script is traditional, not Chinese's default.
        texts = ["跟著我們走吧", "提早拿到他們的核心財務數據", "接下來是社會時事", "就你廢話多", "連續3季全球遊戲線上人數第一",
                 "這裡沒有監視器嗎"]
        learnsub = exported_zh(texts)
        learnsub["translations"][0]["units"][0]["glosses"] = ["跟著我們走吧"]
        layer = translation_layer(self.source, learnsub, asked=None)
        self.assertEqual(layer["script"], "Hant")
        self.assertEqual(layer["scripts"]["Hans"]["texts"][:2], ["跟着我们走吧", "提早拿到他们的核心财务数据"])
        self.assertEqual(layer["scripts"]["Hans"]["glosses"], [["跟着我们走吧"], None])
        check_scripts(layer)

    TRADITIONAL = ["跟著我們走吧", "提早拿到他們的核心財務數據", "接下來是社會時事", "就你廢話多", "連續3季全球遊戲線上人數第一",
                   "這裡沒有監視器嗎"]  # as above: a layer of these is traditional by its text

    def test_supplied_subtitles_word_glosses_asked_for_in_their_lines_script_are_stored_as_they_came(self):
        # Their word glosses are asked for in the script the job found their lines in, which it tells the layer
        # (asked): 后 "queen" stays, which s2tw would make 後 "after".
        learnsub = exported_zh(self.TRADITIONAL)
        learnsub["translations"][0]["kind"] = "subtitles"
        learnsub["translations"][0]["units"][0]["glosses"] = ["后"]
        layer = translation_layer(self.source, learnsub, asked="Hant")
        self.assertEqual((layer["kind"], layer["script"], layer["units"][0]["glosses"]), ("subtitles", "Hant", ["后"]))
        self.assertEqual(layer["scripts"]["Hans"]["glosses"], [["后"], None])

    def test_no_change_simplified_subtitles_glosses_asked_for_in_simplified_are_stored_as_they_came(self):
        # Passes before and after supplied tracks' scripts were found from their lines: 发 stays, and is 發 in the
        # traditional rendering.
        learnsub = exported_zh([han.to_hans(t) for t in self.TRADITIONAL])
        learnsub["translations"][0]["kind"] = "subtitles"
        learnsub["translations"][0]["units"][0]["glosses"] = ["发"]
        for asked in ("Hans", None):
            with self.subTest(asked=asked):
                layer = translation_layer(self.source, learnsub, asked=asked)
                self.assertEqual((layer["script"], layer["units"][0]["glosses"]), ("Hans", ["发"]))
                self.assertEqual(layer["scripts"]["Hant"]["glosses"], [["發"], None])

    def test_a_caller_says_which_script_the_glosses_were_asked_for_in(self):
        # 不准 "not allowed", asked for in traditional: converted again, as if asked for in simplified, it is 不準
        learnsub = exported_zh(self.TRADITIONAL)
        learnsub["translations"][0]["kind"] = "subtitles"
        learnsub["translations"][0]["units"][0]["glosses"] = ["不准"]
        with self.assertRaises(TypeError):
            translation_layer(self.source, learnsub)
        self.assertEqual(translation_layer(self.source, learnsub, asked="Hant")["units"][0]["glosses"], ["不准"])
        self.assertEqual(translation_layer(self.source, learnsub, asked=None)["units"][0]["glosses"], ["不準"])

    def test_a_layer_is_in_the_script_its_glosses_were_asked_for_in_where_its_lines_don_t_tell(self):
        # A line with 4 characters only traditional writes, "there is no door here": too few to judge (JUDGED_ONLY)
        learnsub = exported_zh(["這裡沒有門", "我們走吧"])
        learnsub["translations"][0]["kind"] = "subtitles"
        learnsub["translations"][0]["units"][0]["glosses"] = ["后"]
        self.assertEqual(translation_layer(self.source, learnsub, asked="Hant")["script"], "Hant")
        self.assertEqual(translation_layer(self.source, learnsub, asked=None)["script"], "Hans")

    def test_a_traditional_gloss_stores_its_word_glosses_traditional(self):
        # Our gloss without a region whose lines came traditional: its word glosses are asked for in Chinese's own
        # script, simplified (wordgloss.py), and came so, "son". The layer is traditional, so it stores them
        # traditional, and its simplified rendering has them simplified.
        learnsub = exported_zh(self.TRADITIONAL)
        learnsub["translations"][0]["units"][0]["glosses"] = ["儿子"]
        layer = translation_layer(self.source, learnsub, asked=None)
        self.assertEqual(layer["script"], "Hant")
        self.assertEqual(layer["units"][0]["glosses"], ["兒子"])
        self.assertNotIn("glosses", layer["units"][1])
        self.assertEqual(layer["scripts"]["Hans"]["glosses"], [["儿子"], None])
        self.assertEqual(learnsub["translations"][0]["units"][0]["glosses"], ["儿子"])  # what it was given is as it was

    def test_a_traditional_translation_without_a_rendering_still_stores_its_word_glosses_traditional(self):
        def fails(lines, script, cantonese=False):
            raise RuntimeError("no converter")

        learnsub = exported_zh(self.TRADITIONAL)
        learnsub["translations"][0]["units"][0]["glosses"] = ["儿子"]
        with patch.object(han, "rendering", fails):
            layer = translation_layer(self.source, learnsub, asked=None)
        self.assertEqual((layer["script"], "scripts" in layer), ("Hant", False))
        self.assertEqual(layer["units"][0]["glosses"], ["兒子"])

    def test_word_glosses_asked_for_in_the_layer_s_script_are_stored_as_they_came(self):
        # 后 "queen" is a traditional character too, which s2tw would make 後 "after": a Taiwan gloss's word glosses
        # are asked for in traditional, so they aren't converted; nor are a simplified gloss's, 面 "face".
        taiwan = serbian(self.TRADITIONAL, language="zh", region="TW")
        taiwan["translations"][0]["units"][0]["glosses"] = ["后"]
        self.assertEqual(translation_layer(self.source, taiwan, asked=None)["units"][0]["glosses"], ["后"])
        simplified = exported_zh(["这个世界最令人难受的是穷", "我们走吧"])
        simplified["translations"][0]["units"][0]["glosses"] = ["发"]
        self.assertEqual(translation_layer(self.source, simplified, asked=None)["units"][0]["glosses"], ["发"])

    def test_a_simplified_cantonese_translation_stores_its_word_glosses_simplified(self):
        # The other way round: Cantonese's glosses are asked for in traditional, 學生 "student"; supplied simplified
        # Cantonese subtitles store them simplified, and the traditional rendering has them as they came.
        learnsub = exported("yue", ["佢系学生，佢哋喺边度？"] * 12)
        learnsub["translations"][0]["units"][0]["glosses"] = ["學生"]
        layer = translation_layer(self.source, learnsub, asked=None)
        self.assertEqual((layer["script"], layer["units"][0]["glosses"]), ("Hans", ["学生"]))
        self.assertEqual(layer["scripts"]["Hant"]["glosses"], [["學生"], None])

    def test_a_taiwan_gloss_records_its_region_and_traditional_and_carries_simplified(self):
        layer = translation_layer(self.source,
                                  serbian(["這個世界最令人難受的是窮", "我們走吧"], language="zh", region="TW"), asked=None)
        self.assertEqual(list(layer)[:5], ["format", "version", "kind", "language", "region"])
        self.assertEqual((layer["language"], layer["region"], layer["script"]), ("zh", "TW", "Hant"))
        self.assertEqual(layer["scripts"]["Hans"]["texts"], ["这个世界最令人难受的是穷", "我们走吧"])
        check_scripts(layer)  # each line as long as its stored one

    def test_a_taiwan_gloss_whose_lines_don_t_tell_is_traditional_where_one_without_a_region_is_simplified(self):
        # "Hello", "good": no character of them only one script writes
        for more, script in (({"region": "TW"}, "Hant"), ({}, "Hans")):
            with self.subTest(more=more):
                layer = translation_layer(self.source, serbian(["你好", "好"], language="zh", **more), asked=None)
                self.assertEqual(layer["script"], script)
                self.assertNotIn("scripts", layer)
                self.assertEqual("region" in layer, bool(more))

    def test_a_cantonese_translation_defaults_to_traditional(self):
        layer = translation_layer(self.source, exported("yue", ["好"]), asked=None)
        self.assertEqual(layer["script"], "Hant"); self.assertNotIn("scripts", layer)

    def test_a_simplified_cantonese_translation_is_rendered_with_the_cantonese_rules(self):
        # "He's a student; where are they?": 学 and 边 only simplified writes, 24 in 12 lines (over JUDGED_ONLY), so
        # the layer is simplified, not Cantonese's default. Rendered with the Cantonese rules, 系 is 係 "to be", in
        # the lines and in a gloss; a Mandarin translation of the same lines keeps s2tw's 系.
        line = "佢系学生，佢哋喺边度？"
        learnsub = exported("yue", [line] * 12)
        learnsub["translations"][0]["units"][0]["glosses"] = ["佢系学生"]
        layer = translation_layer(self.source, learnsub, asked=None)
        self.assertEqual(layer["script"], "Hans")
        self.assertEqual(layer["scripts"]["Hant"]["texts"], ["佢係學生，佢哋喺邊度？"] * 12)
        self.assertEqual(layer["scripts"]["Hant"]["glosses"], [["佢係學生"], None])
        self.assertEqual([len(t) for t in layer["scripts"]["Hant"]["texts"]], [len(t) for t in layer["texts"]])
        check_scripts(layer)
        mandarin = translation_layer(self.source, exported_zh([line] * 12), asked=None)
        self.assertEqual((mandarin["script"], mandarin["scripts"]["Hant"]["texts"]),
                         ("Hans", ["佢系學生，佢哋喺邊度？"] * 12))
        check_scripts(mandarin)

    def test_a_simplified_cantonese_source_is_rendered_with_the_cantonese_rules(self):
        # Only the debugger supplies one (a simplified Cantonese track is never taken as the spoken line)
        yue = langs.get("yue")
        aligned = SourceLayerTest.aligned(self, [("佢系学生", [word("佢系学生", 1, 2)])], lang=yue)  # "he is a student"
        layer = source_layer(self.d, langs.in_script(yue, "Hans"), aligned)
        self.assertEqual((layer["script"], layer["scripts"]), ("Hans", {"Hant": {"texts": ["佢係學生"]}}))
        check_scripts(layer)

    def test_a_simplified_chinese_source_is_rendered_without_the_cantonese_rules(self):
        # The same line, "he is a student", as a `zh` source: s2tw keeps 系 (in Mandarin 系 "system; to be"), where a
        # `yue` layer's rules give 係 "to be" (above).
        layer = source_layer(self.d, langs.in_script(ZH, "Hans"), self.aligned_of(["佢系学生"]))
        self.assertEqual((layer["script"], layer["scripts"]), ("Hans", {"Hant": {"texts": ["佢系學生"]}}))
        check_scripts(layer)

    def test_a_simplified_chinese_translations_glosses_are_rendered_without_the_cantonese_rules(self):
        # As the Cantonese translation above, in `zh`: its lines and its gloss keep s2tw's 系.
        learnsub = exported_zh(["佢系学生，佢哋喺边度？"] * 12)  # "He's a student; where are they?"
        learnsub["translations"][0]["units"][0]["glosses"] = ["佢系学生"]  # "he is a student"
        layer = translation_layer(self.source, learnsub, asked=None)
        self.assertEqual(layer["script"], "Hans")
        self.assertEqual(layer["scripts"]["Hant"]["texts"], ["佢系學生，佢哋喺邊度？"] * 12)
        self.assertEqual(layer["scripts"]["Hant"]["glosses"], [["佢系學生"], None])
        check_scripts(layer)

    def test_serbian_is_untouched(self):
        layer = translation_layer(self.source, exported("sr", ["Љубав"]), asked=None)
        self.assertNotIn("script", layer); self.assertIn("Latn", layer["scripts"])

    def test_check_scripts_refuses_a_line_of_another_length(self):
        with self.assertRaises(ValueError):
            check_scripts({"texts": ["面条"], "scripts": {"Hant": {"texts": ["麵"]}}})
        for scripts_ in ({"Hant": {"texts": ["麵條", "x"]}}, {"Hant": {"texts": [["麵", "條"]]}}, {"Hant": {}}):
            with self.subTest(scripts=scripts_), self.assertRaises(ValueError):
                check_scripts({"texts": ["面条"], "scripts": scripts_})
        check_scripts({"texts": ["面条"]})


class SharedFixtureTest(unittest.TestCase):
    """The site's fixtures: B_kaworu.layers.json and layers-mixed.json are what layers.ts splitTimings makes of their
    learnsubs, which assembleTimings gives back, and layers-added-subtitles.json is what an addition uploads."""

    def test_each_translation_is_the_layer_the_pipeline_writes_on_its_source(self):
        mixed = shared("layers-mixed.json")
        self.assertEqual(len(mixed["timings"]["translations"]), 2)
        for data, layers in ((shared("B_kaworu.texts.timings.json"), shared("B_kaworu.layers.json")),
                             (mixed["timings"], mixed["layers"])):
            self.assertEqual((layers["source"]["version"], len(layers["translations"])),
                             (VERSION, len(data["translations"])))
            for tr, want in zip(data["translations"], layers["translations"]):
                # The pipeline's export says each translation's provenance, which the site's learnsub doesn't keep.
                provenance = "generated" if tr["kind"] == "gloss" else "provided"
                exported = {**data, "translations": [{**tr, "provenance": provenance}]}
                with self.subTest(kind=tr["kind"], language=tr["language"]):
                    self.assertEqual(translation_layer(layers["source"], exported, asked=None), want)

    def test_a_serbian_translation_is_the_layer_the_site_reads_in_both_scripts(self):
        # layers-second-script.json: what the pipeline writes for SecondScriptTest's gloss, which the site assembles
        # and draws in either script (web/src/lib/render/script.spec.ts).
        fixture = shared("layers-second-script.json")
        self.assertEqual(fixture["exported"], serbian())
        self.assertEqual(translation_layer(fixture["layers"]["source"], fixture["exported"], asked=None),
                         fixture["layers"]["translations"][0])
        self.assertEqual(fixture["layers"]["source"], SecondScriptTest.SOURCE)
        self.assertIn("Latn", fixture["layers"]["translations"][0]["scripts"])

    def test_the_pipeline_rebuilds_each_source_with_its_words(self):
        # layers-mixed.json's lines have made-up checksums, so only the two from real lines are rebuilt.
        for name, lang in (("B_kaworu.layers.json", "ja"), ("layers-added-subtitles.json", "fr")):
            source = shared(name)["source"]
            with self.subTest(name):
                with tempfile.TemporaryDirectory() as tmp:
                    rebuild_source(source, langs.get(lang), Path(tmp))
                    cues = json.loads((Path(tmp) / "src_aligned.json").read_text())["cues"]
                self.assertEqual([[c["start"], c["end"], c["offset"]] for c in cues],
                                 [[start / 1000, end / 1000, 0] for start, end, _ in source["cues"]])
                self.assertEqual([[w["runs"], w["start"], w["end"]] for c in cues for w in c["words"]],
                                 [[w["runs"], w["start"], w["end"]]
                                  for w in sorted(source["words"], key=lambda w: w["cue"]) if w["runs"]])


class WithSignsTest(unittest.TestCase):
    """A layer's signs: by language, each [start ms, end ms, text] on the layer's timeline, in order of start."""
    LAYER = {"format": "learnsub-translation", "version": VERSION, "kind": "subtitles", "language": "en"}

    def test_the_signs_of_each_language_with_any(self):
        signs = {"en": [[1000, 2000, "Mom"], [1000, 2500.5, "Breaking News"]], "ja": [], "yue": [[0, 0, "字"]]}
        self.assertEqual(with_signs(self.LAYER, signs),
                         {**self.LAYER, "signs": {"en": signs["en"], "yue": signs["yue"]}})
        self.assertNotIn("signs", self.LAYER)

    def test_a_layer_without_signs_is_left_as_it_is(self):
        self.assertIs(with_signs(self.LAYER, {}), self.LAYER)
        self.assertIs(with_signs(self.LAYER, {"en": [], "ja": []}), self.LAYER)

    def test_signs_that_don_t_fit_are_refused(self):
        for signs in ({"EN": [[1000, 2000, "Mom"]]}, {"en-US": [[1000, 2000, "Mom"]]}, {"en": [[1000, 2000, ""]]},
                      {"en": [[2000, 3000, "A"], [1000, 4000, "B"]]}, {"en": [[2000, 1000, "Mom"]]},
                      {"en": [[1000, float("inf"), "Mom"]]}, {"en": [[1000, 2000]]}, {"en": {}}, []):
            with self.subTest(signs=signs), self.assertRaisesRegex(ValueError, "signs"):
                with_signs(self.LAYER, signs)


class DoesNotFitTest(unittest.TestCase):
    def fails(self, pattern, data):
        with self.assertRaisesRegex(ValueError, pattern):
            translation_layer(stored(placed(CAT, ["ねこ", "neko"]), placed(DESU)), data, asked=None)

    def test_validation_comes_first(self):
        self.fails("Invalid learnsub", timings(translation([unit([CAT], read=None)])))
        self.fails("Invalid learnsub", timings(translation([unit([CAT, DESU], read=[["a", "b"], None])])))
        self.fails("Invalid learnsub", timings(translation([unit([[0, [0, 1], 1, 1.5, 9]])])))
        self.fails("Invalid learnsub", timings(translation([unit([[0, [0, 1], 1]])])))
        self.fails("version", timings(translation([unit([DESU])]), version=2))

    def test_all_empty_read(self):
        self.fails("empty", timings(translation([unit([DESU], read=[["", ""]])])))
        self.fails("empty", timings(translation([unit([], read=[])])))

    def test_read_out_of_line(self):
        self.fails("read", timings(translation([unit([CAT, DESU], read=[["ねこ", "neko"]])])))

    def test_texts(self):
        self.fails("texts", timings(translation([unit([DESU])], texts=[None])))
        no_texts = translation([unit([DESU])])
        del no_texts["texts"]
        self.fails("texts", timings(no_texts))

    def test_field_with_no_place(self):
        self.fails("extra", timings(translation([unit([DESU])], extra=1)))


if __name__ == "__main__":
    unittest.main()
