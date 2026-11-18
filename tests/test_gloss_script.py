"""A gloss is written in its language's script: the prompt names it, and an answer in another script is asked for
again, never cached, and fails the gloss if it keeps coming."""
import asyncio
import copy
import json
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

from learnsubs import gloss, langs
from learnsubs.text import Cue

LANG = langs.get("en")
# What deepseek-v4-flash answered on 2026-11-10 (work/gloss-script): Serbian in Latin letters every time, Georgian in
# Russian once of two identical requests, and a Chinese line that is only a name left in Latin.
SERBIAN_LATIN = ["Rekao sam ti da se ne vraćaš ovde.", "O čemu pričaš? Nikad nisam to rekao.", "Motoko, gde je Batou?"]
SERBIAN = ["Рекао сам ти да се не враћаш овде.", "О чему причаш? Никад нисам то рекао.", "Мотоко, где је Батоу?"]
GEORGIAN_AS_RUSSIAN = ["მე сказал тебе не приходить назад сюда.", "О чем ты говоришь? Я никогда не сказал это.", "Батоу!"]
GEORGIAN = ["მე გითხარი, რომ აქ არ დაბრუნებულიყავი.", "ბატოუ!", "ბატონი არამაკი მუშაობს NASA-ში."]
CHINESE = ["我告诉过你不要回到这里。", "Batou！", "Aramaki先生为NASA工作。", "第九课昨天在东京。"]


class WrongScriptTest(unittest.TestCase):
    def test_lines_in_their_language_s_script_pass_with_latin_names_among_them(self):
        for code, lines in (("sr", SERBIAN), ("ka", GEORGIAN), ("zh", CHINESE), ("en", ["I told you.", "Batou!"]),
                            ("ja", ["モトコ、バトーはどこですか？", "ＮＡＳＡのために働いています。", "人々"]),
                            ("uz", ["Men senga bu yerga qaytma dedim.", "Oʻzbekiston"]), ("ar", ["قلت لك لا تعود إلى هنا."])):
            with self.subTest(code=code):
                self.assertIsNone(langs.wrong_script(code, lines))

    def test_a_batch_in_latin_letters_fails_for_a_language_with_its_own_script(self):
        self.assertEqual(langs.wrong_script("sr", SERBIAN_LATIN), "the lines are mostly in Latin letters, not Cyrillic script")

    def test_a_line_mostly_in_another_script_fails(self):
        self.assertEqual(langs.wrong_script("ka", GEORGIAN_AS_RUSSIAN), "3 of 3 lines are mostly in Cyrillic letters, not Georgian script")
        self.assertEqual(langs.wrong_script("ka", GEORGIAN + ["Батоу, где ты?"]), "1 of 4 lines are mostly in Cyrillic letters, not Georgian script")
        self.assertEqual(langs.wrong_script("en", ["Я сказал тебе."]), "1 of 1 lines are mostly in Cyrillic letters, not Latin script")

    def test_a_few_latin_letters_are_too_few_to_judge(self):
        # A batch that is one name, or a line without letters, says nothing about its script.
        for lines in (["Batou！"], ["NASA"], ["…"], ["9"], []):
            with self.subTest(lines=lines):
                self.assertIsNone(langs.wrong_script("zh", lines))

    def test_every_language_s_script_has_a_name_and_its_unicode_scripts(self):
        for code, entry in langs.REGISTRY.items():
            with self.subTest(code=code):
                script = langs.SCRIPTS[entry["script"]]
                self.assertRegex(script["name"], r"script|characters|Hangul")
                self.assertTrue(script["unicode"])
                self.assertEqual(langs.script_name(code), script["name"])


def answer(lines, cost=0.001):
    body = {"choices": [{"message": {"content": json.dumps({"lines": lines}, ensure_ascii=False)}}], "usage": {"cost": cost}}
    return SimpleNamespace(status_code=200, json=lambda: body, text="")


class GlossScriptTest(unittest.TestCase):
    def batch(self, target, *answers, cues=3):
        """gloss_batch into `target` with the provider giving `answers` in turn: what it returned or raised, each
        cost reported, the requests sent, what was cached, and what it printed."""
        spent, calls, printed = [], [], []

        class Client:
            async def post(self, url, json):
                calls.append(copy.deepcopy(json))  # the request as sent: gloss_batch changes it for the next
                return answers[len(calls) - 1]

        with tempfile.TemporaryDirectory() as temp, patch.object(gloss, "CACHE", Path(temp)), \
                patch("asyncio.sleep", AsyncMock()), patch("builtins.print", lambda *a, **k: printed.append(" ".join(map(str, a)))):
            try:
                out = asyncio.run(gloss.gloss_batch(Client(), asyncio.Semaphore(1), LANG, langs.translation(target), [],
                                                    [Cue(i, i + 1, f"line {i}") for i in range(cues)], gloss.Tally(spent.append)))
            except RuntimeError as e:
                out = e
            cached = [json.loads(p.read_text())["choices"][0]["message"]["content"] for p in Path(temp).iterdir()]
        return out, spent, calls, cached, printed

    def test_the_prompt_names_the_script(self):
        for target, sentence in (("sr", "Write the Serbian in Cyrillic script."), ("en", "Write the English in Latin script."),
                                 ("zh", "Write the Chinese in simplified Chinese characters."),
                                 ("yue", "Write the Cantonese in traditional Chinese characters."),
                                 ("ja", "Write the Japanese in Japanese script (kanji and kana)."), ("ko", "Write the Korean in Hangul.")):
            with self.subTest(target=target):
                _, _, calls, _, _ = self.batch(target, answer(["x", "y", "z"]), answer(["x", "y", "z"]), answer(["x", "y", "z"]),
                                               answer(["x", "y", "z"]))
                self.assertIn(f" as {langs.translation(target).name} writes them. {sentence}\n", calls[0]["messages"][0]["content"])

    def test_an_answer_in_another_script_is_asked_for_again_and_never_cached(self):
        out, spent, calls, cached, printed = self.batch("ka", answer(GEORGIAN_AS_RUSSIAN, 0.002), answer(GEORGIAN, 0.003))
        self.assertEqual(out, GEORGIAN)
        self.assertEqual(spent, [0.002, 0.003])  # both answers were paid for
        self.assertEqual(len(calls), 2)
        self.assertNotEqual(calls[0], calls[1])  # the second request differs, so no cache or provider repeats the first
        self.assertEqual(len(cached), 1)
        self.assertIn("გითხარი", cached[0])
        self.assertEqual(printed, ["  gloss: asked again, 3 of 3 lines are mostly in Cyrillic letters, not Georgian script"])

    def test_an_answer_that_stays_in_another_script_fails_the_gloss_without_more_requests(self):
        out, spent, calls, cached, printed = self.batch("sr", *[answer(SERBIAN_LATIN)] * 4)
        self.assertIsInstance(out, RuntimeError)
        self.assertEqual(str(out), "gloss: the lines are mostly in Latin letters, not Cyrillic script, 4 times")
        self.assertEqual((len(calls), len(spent), cached), (4, 4, []))  # not split into smaller batches
        self.assertNotIn("Rekao", str(out) + "".join(printed))  # what a job reports holds no subtitle text

    def test_a_miscounted_answer_is_still_split_into_smaller_batches(self):
        out, _, calls, _, _ = self.batch("sr", *[answer(SERBIAN[:2])] * 4, answer(SERBIAN[:1]), answer(SERBIAN[1:]))
        self.assertEqual(out, SERBIAN)
        self.assertEqual(len(calls), 6)


if __name__ == "__main__":
    unittest.main()
