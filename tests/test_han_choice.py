"""The gloss model choosing among a simplified character's traditional forms (han_choice), with a stand-in for
vocab.ask: no test sends a request."""
import contextlib
import io
import json
import re
import unittest
from pathlib import Path

from learnsubs import han_choice
from learnsubs.credentials import Offline
from learnsubs.gloss import Tally
from learnsubs.langs import han

# The 16 positions where s2tw wrote another character than the official traditional track of Link Click or The Last
# Dance, a wrong one for the meaning (e4-conversion's q9 items, judged class a): [simplified line, position, s2tw's
# character, the track's]. 怎么又是面 "noodles again?" is 麵, not 面 "face"; 突然犯恶心 "suddenly nauseous" is 噁心.
CASES = json.loads((Path(__file__).parent / "fixtures" / "han.json").read_text())["chosen"]


def items(prompt: str) -> dict[str, tuple[str, list[str]]]:
    """The items a prompt asks about: {item number: (its line with the marked character, its candidates)}."""
    return {m[1]: (m[2], m[3].split()) for m in re.finditer(r"^(\d+)\. (.*)  candidates: (.*)$", prompt, re.M)}


def answering(pick):
    """A stand-in for vocab.ask: each prompt's answer is pick(prompt), {item number: character}, as the model's reply
    reads it."""
    def ask(prompts, tally):
        tally.add({"usage": {"cost": 0.001}})
        return [read(json.dumps({"answers": pick(prompt)}, ensure_ascii=False)) for prompt, _, read in prompts], None
    return ask


def _all(prompt: str, want: str) -> dict[str, str]:
    """Every item number of `prompt` answered with `want`."""
    return {n: want for n in items(prompt)}


def quietly(*args, **kwargs):
    """han_choice.chosen, without the line it logs where the model did not choose (as at a position a stand-in
    answers with another position's form)."""
    with contextlib.redirect_stdout(io.StringIO()):
        return han_choice.chosen(*args, **kwargs)


class Chosen(unittest.TestCase):
    def test_the_models_choice_is_written_where_s2tw_erred(self):
        self.assertEqual(len(CASES), 16)
        for line, pos, got, want in CASES:
            with self.subTest(line=line, pos=pos):
                self.assertEqual(han.to_hant(line)[pos], got)
                asked = []
                out = quietly([line], Tally(), ask=answering(
                    lambda prompt: (asked.append(items(prompt)), _all(prompt, want))[1]))
                # the wanted character was offered at this position: the stand-in's answer stands only where it is
                marked = f"{line[:pos]}【{line[pos]}】{line[pos + 1:]}"
                [forms] = [forms for prompt in asked for shown, forms in prompt.values() if shown == marked]
                self.assertIn(want, forms)
                self.assertEqual(out[0][pos], want)
                self.assertEqual(len(out[0]), len(line))

    def test_each_position_is_an_item_with_its_forms(self):
        asked = []
        quietly(["我吃面", "头发"], Tally(), ask=answering(lambda p: (asked.append(p), _all(p, "麵"))[1]))
        [prompt] = asked
        self.assertTrue(prompt.startswith("Each item below is a line of Mandarin film subtitles in simplified Chinese"))
        self.assertEqual(items(prompt), {"1": ("我吃【面】", ["面", "麵"]), "2": ("头【发】", ["發", "髮"])})

    def test_an_answer_that_was_not_offered_keeps_s2tws_character(self):
        self.assertEqual(quietly(["我吃面"], Tally(), ask=answering(lambda p: {"1": "饭"})), [han.to_hant("我吃面")])
        # nor two characters that are both forms ("面麵" is in the forms' string, but is no one form)
        self.assertEqual(quietly(["我吃面"], Tally(), ask=answering(lambda p: {"1": "面麵"})), [han.to_hant("我吃面")])

    def test_a_missing_answer_keeps_s2tws_character(self):
        self.assertEqual(quietly(["我吃面"], Tally(), ask=answering(lambda p: {})), [han.to_hant("我吃面")])

    def test_a_failed_call_keeps_s2tws_text_and_does_not_raise(self):
        failed = lambda prompts, tally: ([None] * len(prompts), "RuntimeError: 503")
        self.assertEqual(quietly(["我吃面", "头发"], Tally(), ask=failed), [han.to_hant("我吃面"), han.to_hant("头发")])

        def raising(prompts, tally):
            raise RuntimeError("no key")
        self.assertEqual(quietly(["我吃面"], Tally(), ask=raising), [han.to_hant("我吃面")])

    def test_an_offline_runs_unsent_request_is_raised(self):
        def offline(prompts, tally):
            raise Offline("vocab", {"vocab": 1})
        with self.assertRaises(Offline):
            han_choice.chosen(["我吃面"], Tally(), ask=offline)

    def test_an_answer_with_no_json_object_is_none(self):
        # vocab._ask asks again, with the next seed, when read gives None
        self.assertIsNone(han_choice._answers("I think 麵."))
        self.assertIsNone(han_choice._answers('{"words": []}'))
        self.assertEqual(han_choice._answers('```json\n{"answers": {"1": "麵"}}\n```'), {"1": "麵"})

    def test_lines_with_nothing_to_choose_ask_nothing(self):
        asked = []
        out = han_choice.chosen(["你好", "OK"], Tally(), ask=lambda prompts, tally: (asked.append(prompts), ([], None))[1])
        self.assertEqual(asked, [])
        self.assertEqual(out, ["你好", "OK"])

    def test_what_was_spent_is_tallied(self):
        tally = Tally()
        self.assertEqual(han_choice.chosen(["我吃面"], tally, ask=answering(lambda p: {"1": "麵"})), ["我吃麵"])
        self.assertGreater(tally.cost, 0)

    def test_positions_are_asked_fifty_a_request(self):
        sizes = []
        def ask(prompts, tally):
            # items, not "【": the prompt's own instruction shows one (marked like 【这】)
            sizes.extend(len(items(p)) for p, _, _ in prompts)
            return [None] * len(prompts), "x"
        quietly(["发" * 120], Tally(), ask=ask)
        self.assertEqual(sizes, [50, 50, 20])


if __name__ == "__main__":
    unittest.main()
