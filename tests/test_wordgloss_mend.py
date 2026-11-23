"""Word glosses (wordgloss._mended): a noted word's told label written in another form is mended to the label as it
was told, and nothing else is touched; the cache keeps the answer as it came."""
import asyncio
import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import httpx

from learnsubs import langs, wordgloss
from learnsubs.langs import noted

YUE, JA = langs.get("yue"), langs.get("ja")


def unit(uid, cores):
    return {"id": uid, "src_text": "".join(cores), "tr_text": "x", "src_words": [{"core": c} for c in cores]}


def told_en(lang, units):
    """The notes a request in English is told (wordgloss._told for the notes' own language)."""
    return {own: noted.note(noted.roles(own)) for own in wordgloss._needed(lang, units)}


class MendTest(unittest.TestCase):
    def mend(self, lang, cores, glosses, told=None):
        units = [unit(1, cores)]
        return wordgloss._mended(lang, units, [glosses], told_en(lang, units) if told is None else told)[0]

    def test_a_told_label_in_other_brackets_becomes_the_label(self):
        for written in ("［assertion］", "【assertion】", "(assertion)", "（assertion）"):
            with self.subTest(written=written):
                self.assertEqual(self.mend(YUE, ["佢", "唔會", "走", "嘅"], ["he", "won't", "leave", written]),
                                 ["he", "won't", "leave", "[assertion]"])

    def test_a_told_label_without_its_brackets_becomes_the_label(self):
        self.assertEqual(self.mend(YUE, ["好", "啦"], ["fine", "agreement"]), ["fine", "[agreement]"])

    def test_a_told_label_with_text_glued_or_spaced_round_it_becomes_the_label_alone(self):
        for written in ("的[modifier]", "of [modifier]", "[modifier] of", "的［modifier］"):
            with self.subTest(written=written):
                self.assertEqual(self.mend(YUE, ["我", "買", "嘅", "嘢"], ["I", "buy", written, "thing"]),
                                 ["I", "buy", "[modifier]", "thing"])

    def test_the_labels_are_those_the_request_was_told_in_its_language(self):
        cores = ["你", "去", "邊", "啊"]
        own = YUE.noted(cores)["啊"]
        told = {own: "[疑问] — 用在疑问句末尾 (你去邊啊); [感叹] — 用在感叹末尾 (好痛啊)"}
        self.assertEqual(self.mend(YUE, cores, ["你", "去", "哪", "啊[疑问]"], told), ["你", "去", "哪", "[疑问]"])
        self.assertEqual(self.mend(YUE, cores, ["你", "去", "哪", "疑问"], told), ["你", "去", "哪", "[疑问]"])
        # an English label is not this request's: left as it is (wordgloss._english handles those)
        self.assertEqual(self.mend(YUE, cores, ["你", "去", "哪", "question"], told), ["你", "去", "哪", "question"])

    def test_nothing_else_changes(self):
        cores = ["執得", "幾", "次", "仗", "喎"]
        # a label the note doesn't list, a plain word, and a gloss already right stay as written
        self.assertEqual(self.mend(YUE, cores, ["did", "how many", "times", "job", "[question]"]),
                         ["did", "how many", "times", "job", "[question]"])
        self.assertEqual(self.mend(YUE, ["我", "呢", "度"], ["I", "this", "place"]), ["I", "this", "place"])
        self.assertEqual(self.mend(YUE, ["好", "啦"], ["fine", "[agreement]"]), ["fine", "[agreement]"])
        # a word glued to a particle is no noted word, and a word without a note is not looked at
        self.assertEqual(self.mend(YUE, ["得啦"], ["okay [agreement]"]), ["okay [agreement]"])
        self.assertEqual(self.mend(YUE, ["食", "飯"], ["eat [assertion]", "agreement"]), ["eat [assertion]", "agreement"])
        # 呢 "this" has no note (yue._plain), so a label beside its word is not mended either
        self.assertEqual(self.mend(YUE, ["呢", "個"], ["this [pause]", "one"]), ["this [pause]", "one"])

    def test_a_gloss_that_holds_two_told_labels_is_left_alone(self):
        self.assertEqual(self.mend(YUE, ["好", "啦"], ["fine", "[agreement][suggestion]"]),
                         ["fine", "[agreement][suggestion]"])

    def test_a_unit_without_glosses_and_a_note_not_told_are_left_alone(self):
        units = [unit(1, ["好", "啦"]), unit(2, ["我", "嘅", "書"])]
        self.assertEqual(wordgloss._mended(YUE, units, [None, ["I", "of [possessive]", "book"]], {}),
                         [None, ["I", "of [possessive]", "book"]])

    def test_japanese_notes_are_mended_too(self):
        self.assertEqual(self.mend(JA, ["私", "の", "本"], ["I", "of [possessive]", "book"]), ["I", "[possessive]", "book"])
        # と's word role "and" is no label: a plain "and" stays
        self.assertEqual(self.mend(JA, ["犬", "と", "猫"], ["dog", "and", "cat"]), ["dog", "and", "cat"])


class MendOnReadingTest(unittest.TestCase):
    def test_an_answer_is_mended_when_read_and_cached_as_it_came_with_no_request_more(self):
        units = [unit(1, ["好", "啦"]), unit(2, ["我", "嘅", "書"])]
        answered = [["fine", "啦[agreement]"], ["I", "［possessive］", "book"]]
        sent = []

        def handle(request):
            sent.append(json.loads(request.content))
            return httpx.Response(200, json={"choices": [{"message": {"content": json.dumps({"lines": answered})}}],
                                             "usage": {"cost": 0}})
        client = httpx.AsyncClient
        with tempfile.TemporaryDirectory() as temp, patch.object(wordgloss, "CACHE", Path(temp)), \
                patch.object(wordgloss.httpx, "AsyncClient", lambda **kw: client(transport=httpx.MockTransport(handle), **kw)), \
                patch.object(wordgloss, "provider", return_value=("https://provider.invalid", "t")):
            out = asyncio.run(wordgloss.gloss_units(units, YUE, langs.translation("en")))
            again = asyncio.run(wordgloss.gloss_units(units, YUE, langs.translation("en")))  # from the cache
            [kept] = list(Path(temp).iterdir())
            cached = json.loads(json.loads(kept.read_text())["choices"][0]["message"]["content"])["lines"]
        mended = {"1": ["fine", "[agreement]"], "2": ["I", "[possessive]", "book"]}
        self.assertEqual((out[0], again[0], len(sent)), (mended, mended, 1))
        self.assertEqual(cached, answered)


if __name__ == "__main__":
    unittest.main()
