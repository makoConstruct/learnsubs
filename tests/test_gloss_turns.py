"""What the gloss is given of a supplied line of two speakers or more (gloss.turns), from the lines of round 2026-11-18,
and the lines around a batch it is shown."""
import asyncio
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

import pysubs2

from learnsubs import gloss, ingest, langs
from learnsubs.text import Cue, load_cues


def write(path: Path, lines):
    """An SRT of `lines`, three seconds apart."""
    subs = pysubs2.SSAFile()
    subs.events = [pysubs2.SSAEvent(start=i * 3000, end=i * 3000 + 2000, text=t.replace("\n", "\\N"))
                   for i, t in enumerate(lines)]
    subs.save(str(path), format_="srt")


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

    def test_a_chinese_lines_turns_are_its_files_dashes(self):
        """A Chinese line's speaker dashes aren't in src.srt (zh.shown takes them out of what is shown): the turns they
        marked are kept beside it (ingest.given_turns), and the gloss is given each turn after a dash."""
        lines = [  # (as the file has it, as src.srt has it, as the gloss is given it)
            # Cantonese, a dash on each row: "Where did you go?" / "I've been here all along"
            ("-你去咗邊啊？\n-我一直喺度", "你去咗邊啊？\n我一直喺度", "- 你去咗邊啊？ - 我一直喺度"),
            # Bilibili's Link Click, two speakers on one row: "Next, society news" / "You talk too much"
            ("- 接下來是社會時事 - 就你廢話多", "接下來是社會時事 就你廢話多", "- 接下來是社會時事 - 就你廢話多"),
            ("-健次", "健次", "健次"),  # one speaker: "Kenji"
            ("我哋走啦\n快啲", "我哋走啦\n快啲", "我哋走啦 快啲")]  # two rows, one speaker: "Let's go / quick"
        for code in ("yue", "zh"):
            lang = langs.get(code)
            with self.subTest(code), tempfile.TemporaryDirectory() as temp:
                d = Path(temp)
                write(d / "native.srt", [text for text, _, _ in lines])
                ingest.as_srt(d / "native.srt", d / "src.srt", lang=lang)
                self.assertEqual([e.plaintext for e in pysubs2.load(str(d / "src.srt"))], [s for _, s, _ in lines])
                cues = load_cues(d / "src.srt", gloss.turns(lang.clean, ingest.given_turns(d / "src.srt")))
                self.assertEqual([c.text for c in cues], [g for _, _, g in lines])
                self.assertEqual([c.text for c in load_cues(d / "src.srt", lang.clean)],  # what is aligned and shown
                                 [lang.clean(s) for _, s, _ in lines])
                write(d / "native.srt", ["我哋走啦"])
                ingest.as_srt(d / "native.srt", d / "src.srt", lang=lang)
                self.assertEqual(ingest.given_turns(d / "src.srt"), {})  # a file without them leaves none

    def test_the_gloss_is_asked_for_with_them(self):
        asked = []

        async def batch(client, sem, lang, tr, before, cues, tally, after=(), names=None):
            asked.extend(c.text for c in cues)
            return ["x"] * len(cues)

        with tempfile.TemporaryDirectory() as temp, patch.object(gloss, "gloss_batch", batch), \
                patch.object(gloss, "provider", lambda: ("http://localhost", "t")), \
                patch.object(gloss, "CACHE", Path(temp) / "cache"):
            d = Path(temp)
            write(d / "native.srt", ["-你去咗邊啊？\n-我一直喺度", "我哋走啦"])
            ingest.as_srt(d / "native.srt", d / "src.srt", lang=langs.get("yue"))
            asyncio.run(gloss.gloss_srt(d, langs.get("yue")))
        self.assertEqual(asked, ["- 你去咗邊啊？ - 我一直喺度", "我哋走啦"])

    def test_the_translations_source_has_them(self):
        """Step 1's file of turns goes with the source rebuilt from the layer, where the gloss reads it (job.rebuilt);
        a layer rebuilt in a job that didn't read the file has none, and its gloss is given the lines as shown."""
        from learnsubs import job

        def rebuild(source, lang, root):
            (root / "src_aligned.json").write_text("{}")

        with tempfile.TemporaryDirectory() as temp, patch("learnsubs.addition.rebuild_source", rebuild):
            d = Path(temp)
            (d / "src.turns.json").write_text('{"a\\nb": ["a", "b"]}')
            root = job.rebuilt({}, langs.get("yue"), d)
            self.assertEqual(ingest.given_turns(root / "src.srt"), {"a\nb": ["a", "b"]})
            (d / "src.turns.json").unlink()
            (d / "translations" / "src_aligned.json").unlink()
            (d / "translations" / "src.turns.json").unlink()
            self.assertEqual(ingest.given_turns(job.rebuilt({}, langs.get("yue"), d) / "src.srt"), {})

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
