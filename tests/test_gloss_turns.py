"""What the gloss is given of a supplied line of two speakers or more (gloss.turns), from the lines of round 2026-11-18,
and the lines around a batch it is shown."""
import asyncio
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

from learnsubs import gloss, langs
from learnsubs.text import Cue


class TurnsTest(unittest.TestCase):
    def clean(self, code, text):
        return gloss.turns(langs.get(code).clean)(text)

    def test_rows_that_start_with_a_dash_are_turns(self):
        # "But Hayoung" - "Yeah?" (replay-e01-ko): cleaned as one, glossed "But Hayoung, huh?"
        self.assertEqual(self.clean("ko", "- 근데 하영아\n- 응?"), "- 근데 하영아 - 응?")
        # "I'd like, please..." - "I don't know. We have very many actors." (nofilms-1967-ru): the first row has none
        self.assertEqual(self.clean("ru", "Мне, пожалуйста,...\n- Не знаю. У нас очень много артистов."),
                         "- Мне, пожалуйста,... - Не знаю. У нас очень много артистов.")

    def test_a_dash_after_a_sentences_end_inside_a_row_is_a_turn(self):
        # "Dear friends, want to be happy?" -"Yes." (undergroundms-e01-he)
        self.assertEqual(self.clean("he", "חברים יקרים, רוצים להיות בשמחה? -כן."),
                         "- חברים יקרים, רוצים להיות בשמחה? - כן.")
        # "Enough, not suitable." -"What happened?" -"No filming here!" (undergroundms-e01-he)
        self.assertEqual(self.clean("he", "די, לא מתאים. -מה קרה? -לא לצלם פה!"),
                         "- די, לא מתאים. - מה קרה? - לא לצלם פה!")
        # "Hi!" - "Hello!" (nofilms-1967-ru)
        self.assertEqual(self.clean("ru", "Здорово! - Привет!"), "- Здорово! - Привет!")

    def test_one_speaker_is_cleaned_as_before(self):
        clean = langs.get("ru").clean
        for text in ("-Куда, куда?",  # "Where, where?": one turn
                     "Снимать нельзя - туча большая.",  # "We can't film - a big cloud.": a dash inside a sentence
                     "Это сокращённо \"научно-исследовательская работа\".",  # a hyphen inside a word
                     "Алексан Алексаныч негодует.\nЭто наш оператор."):  # two rows, one speaker
            self.assertEqual(self.clean("ru", text), clean(text), text)
        self.assertEqual(self.clean("ko", "- [박수]\n- 감사합니다"), "감사합니다")  # a turn of sounds alone

    def test_the_lines_after_a_batch_are_shown_too(self):
        sent = []

        class Client:
            async def post(self, url, json):
                sent.append(json)
                answer = {"choices": [{"message": {"content": '{"lines": ["x"]}'}}]}
                return SimpleNamespace(status_code=200, json=lambda: answer)

        with tempfile.TemporaryDirectory() as temp, patch.object(gloss, "CACHE", Path(temp)):
            asyncio.run(gloss.gloss_batch(Client(), asyncio.Semaphore(1), langs.get("ru"), langs.translation("en"),
                                          [Cue(0, 1, "Здорово!")], [Cue(1, 2, "Это наш оператор.")], gloss.Tally(),
                                          [Cue(2, 3, "Я не хочу сниматься!")]))
        prompt = sent[0]["messages"][0]["content"]
        self.assertIn("Context, the lines just before:\nЗдорово!\n\nLines to translate (index: text):\n"
                      "0: Это наш оператор.\n\nContext, the lines just after:\nЯ не хочу сниматься!\n", prompt)


if __name__ == "__main__":
    unittest.main()
