"""Idiom lines (learnsubs/idiom.py): which lines get one and from where, and how they are exported, validated and
stored in a gloss's layer, in its second script too."""
import asyncio
import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from learnsubs import idiom, langs
from learnsubs.layers import translation_layer
from learnsubs.timings import crc, validate_v3

from tests.test_layers import CAT, DESU, placed, refs, serbian, stored, timings

LINES = ["Sorry, let it flow away with the water.", "Let bygones be bygones."]


def glossed(**more):
    """A gloss of timings()'s two lines, the first with an idiom line."""
    texts = ["Cat", "Dog"]
    units = [{"start": 1, "end": 2, "src": [CAT, DESU], "tr": [[0, [0, 3]]], "influence": [[1, 0]]},
             {"start": 2, "end": 3, "src": [DESU], "tr": [[1, [0, 3]]], "influence": [[1]]}]
    units[0]["idiom"] = {"tr": refs(LINES[1:], 0, "Let", "bygones"), "influence": [[0, 1], [1, 0]],
                         "groups": [[[0, 1], [0, 1]]]}
    return timings({"kind": "gloss", "language": "en", "provenance": "generated",
                    "cues": [[1000, 2000, crc(texts[0])], [2000, 3000, crc(texts[1])]], "texts": texts,
                    "units": units, "idioms": {"cues": [[1000, 2000, crc(LINES[1])]], "texts": LINES[1:]}, **more})


class ValidateTest(unittest.TestCase):
    def test_a_gloss_with_an_idiom_line_is_valid(self):
        validate_v3(glossed())

    def test_what_an_idiom_line_must_hold_to(self):
        def broken(change):
            t = glossed()
            change(t["translations"][0])
            with self.assertRaises(ValueError):
                validate_v3(t)
        unit0 = lambda tr: tr["units"][0]
        broken(lambda tr: tr.update(kind="subtitles"))  # only a gloss has them
        broken(lambda tr: tr.pop("idioms"))  # a unit's idiom is a line of the track
        broken(lambda tr: unit0(tr)["idiom"].update(influence=[[0, 1]]))  # a row a word
        broken(lambda tr: unit0(tr)["idiom"].update(tr=[[1, [0, 3]]]))  # a line the track has
        broken(lambda tr: unit0(tr)["idiom"].update(tr=[[0, [0, 99]]]))  # inside its line
        broken(lambda tr: unit0(tr)["idiom"].pop("influence"))
        broken(lambda tr: unit0(tr)["idiom"].update(text="Let bygones"))  # nothing else
        broken(lambda tr: unit0(tr)["idiom"].update(groups=[[[0], [5]]]))

        def twice(tr):  # no line two units'
            tr["units"][1]["idiom"] = {"tr": [[0, [0, 3]]], "influence": None}
        broken(twice)

    def test_a_learnsub_without_idiom_lines_is_as_before(self):
        t = glossed()
        del t["translations"][0]["idioms"], t["translations"][0]["units"][0]["idiom"]
        validate_v3(t)


class LayerTest(unittest.TestCase):
    SOURCE = stored(placed(CAT), placed(DESU))

    def test_the_idiom_lines_and_each_unit_s_idiom_are_stored_in_the_gloss_s_layer(self):
        layer = translation_layer(self.SOURCE, glossed(), asked=None)
        self.assertEqual(layer["idioms"], {"cues": [[1000, 2000, crc(LINES[1])]], "texts": LINES[1:]})
        self.assertEqual(layer["units"][0]["idiom"], glossed()["translations"][0]["units"][0]["idiom"])
        self.assertNotIn("idiom", layer["units"][1])
        self.assertNotIn("scripts", layer)

    def test_a_serbian_gloss_s_idiom_lines_are_in_latin_too_with_their_words_placed(self):
        line = "Џон је овде."
        t = serbian()
        tr = t["translations"][0]
        tr["idioms"] = {"cues": [[1000, 2000, crc(line)]], "texts": [line]}
        tr["units"][0]["idiom"] = {"tr": refs([line], 0, "Џон", "је", "овде."), "influence": None}
        latin = translation_layer(self.SOURCE, t, asked=None)["scripts"]["Latn"]
        self.assertEqual(latin["idioms"]["texts"], ["Džon je ovde."])
        # Џ becomes two letters: the first word takes both, and what follows is one place on.
        self.assertEqual(latin["idioms"]["tr"], [[[0, [0, 4]], [0, [5, 7]], [0, [8, 13]]], None])


def gloss_unit(uid, cues, text, gloss):
    """A unit of `text`'s words, each in a line of `cues` (the last line's where there are fewer lines than words)."""
    cues = [cues[min(k, len(cues) - 1)] for k in range(len(text.split()))]
    return {"id": uid, "start": uid, "end": uid + 1, "src_text": text, "tr_text": gloss, "gloss": True,
            "src_words": [{"core": w, "surface": w, "cue": c} for w, c in zip(text.split(), cues)],
            "tr_words": [{"core": w, "surface": w, "cue": uid} for w in gloss.split()],
            "allowed": [[1] * len(cues) for _ in gloss.split()]}


class FitTest(unittest.TestCase):
    def test_a_subtitle_fits_only_a_line_it_has_alone(self):
        gloss = [gloss_unit(0, [0], "a", "A"), gloss_unit(1, [1], "b", "B"), gloss_unit(2, [2], "c", "C"),
                 gloss_unit(3, [3], "d", "D")]
        subs = [{**gloss_unit(0, [0], "a", "Sub A")},
                {**gloss_unit(1, [1, 2], "b c", "Sub BC")},  # two lines: fits neither
                {**gloss_unit(3, [3], "d", "Sub D"), "merged": [3, 4]}]  # merged with a neighbour
        self.assertEqual(idiom.fitting(gloss, subs), {0: "Sub A"})


class FakeJev:
    """Scores every line of the idiom question as its `levels` say, by the line's text; says each subtitle fits
    unless it is in `unfit`; answers every other choice question with its first option."""

    def __init__(self, levels, unfit=()):
        self.levels, self.unfit, self.cost, self.asked = levels, set(unfit), 0.0, []

    async def ask(self, state, questions):
        self.asked.append((state, questions))
        if "japanese_lines" in state:
            lines = [line.split(": ", 1)[1] for line in state["japanese_lines"].split("\n")]
            return {f"l{n + 1}": {"score": self.levels.get(line, 0)} for n, line in enumerate(lines)}
        if "fit" in questions:
            return {"fit": {"probabilities": {"other" if state["english_subtitle"] in self.unfit else "all": 0.9}}}
        return {k: {"probabilities": {next(iter(q["criteria"])): 0.9}} for k, q in questions.items()}

    async def close(self):
        pass


class RunTest(unittest.TestCase):
    def run_idioms(self, jev, written, subtitles=None):
        units = [gloss_unit(0, [0], "猫 だ", "It is a cat"), gloss_unit(1, [1], "水に 流して", "Wash it in water"),
                 gloss_unit(2, [2], "ああ 言えば", "If you say ah"), gloss_unit(3, [3], "鬼 じゃない", "Not a demon")]
        asked = []

        async def write(client, sem, lang, tr, items, tally):
            asked.extend(x["line"] for x in items)
            return [written.get(x["line"]) for x in items]

        with tempfile.TemporaryDirectory() as tmp:
            d = Path(tmp) / "gloss-en"
            d.mkdir()
            (d / "units_merged.json").write_text(json.dumps(units))
            sub_dir = None
            if subtitles is not None:
                sub_dir = Path(tmp) / "subtitles-en"
                sub_dir.mkdir()
                (sub_dir / "units_merged.json").write_text(json.dumps(subtitles))
            with patch.object(idiom, "Jev", lambda spend: jev), patch.object(idiom, "write", write), \
                    patch.object(idiom, "provider", lambda: ("http://x", "t")):
                made = asyncio.run(idiom.run(d, langs.get("ja"), langs.translation("en"), subtitles=sub_dir))
            self.assertEqual(json.loads((d / "idioms.json").read_text()), made)
        return made, asked

    def test_idiomatic_lines_take_a_fitting_subtitle_else_one_written_and_none_that_is_its_gloss(self):
        jev = FakeJev({"水に 流して": 2, "ああ 言えば": 3, "鬼 じゃない": 2, "猫 だ": 1})
        subtitles = [gloss_unit(1, [1], "水に 流して", "Let bygones be bygones"),
                     gloss_unit(3, [3], "鬼 じゃない", "I'm not heartless")]
        jev.unfit = {"I'm not heartless"}  # Jev says it doesn't translate the line: it is written instead
        made, asked = self.run_idioms(jev, {"ああ 言えば": "Always has a comeback", "鬼 じゃない": "Not a demon!"},
                                      subtitles)
        self.assertEqual(asked, ["ああ 言えば", "鬼 じゃない"])  # a slightly figurative line isn't asked about
        self.assertEqual({k: (m["text"], m["from"]) for k, m in made.items()},
                         {"1": ("Let bygones be bygones", "subtitles"), "2": ("Always has a comeback", "model")})
        # each scored against its own spoken line: a row a word of the idiom line, a column a spoken word
        self.assertEqual([len(made["1"]["influence"]), len(made["1"]["influence"][0])], [4, 2])

    def test_without_subtitles_every_idiomatic_line_is_written_and_one_left_unwritten_has_none(self):
        made, asked = self.run_idioms(FakeJev({"水に 流して": 2, "ああ 言えば": 2}), {"水に 流して": "Let it go"})
        self.assertEqual(asked, ["水に 流して", "ああ 言えば"])
        self.assertEqual(list(made), ["1"])

    def test_lines_are_judged_ten_a_request_with_their_glosses(self):
        jev = FakeJev({})
        self.run_idioms(jev, {})
        [(state, questions)] = jev.asked
        self.assertEqual(state["english_glosses"].split("\n")[1], "2: Wash it in water")
        self.assertEqual(len(questions), 4)


if __name__ == "__main__":
    unittest.main()
