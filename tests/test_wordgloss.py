"""Word glosses (wordgloss.gloss_units): the request for a batch of lines, the answers taken, taken in part, asked
again or halved, and the requests that fail, each leaving its lines without glosses and nothing raised."""
import asyncio
import contextlib
import hashlib
import json
import random
import re
import shutil
import tempfile
import unittest
from pathlib import Path
from unittest.mock import AsyncMock, patch

import httpx

from learnsubs import credentials, gloss, langs, wordgloss
from learnsubs.langs import noted

JA = langs.get("ja")


def unit(uid, src_text, tr_text, cores):
    return {"id": uid, "src_text": src_text, "tr_text": tr_text, "src_words": [{"core": c} for c in cores],
            "tr_words": [{"core": w} for w in tr_text.split()]}


# Lines of the debugger's film (tests/debug_stubs.py): one translated, one without translated words, and a unit that
# has no spoken words, which is not asked about.
UNITS = [unit(3, "今日はいい天気ですね。", "Nice weather today.", ["今日", "は", "いい", "天気", "です", "ね"]),
         unit(7, "どこへ行きますか？", "", ["どこ", "へ", "行き", "ます", "か"]),
         unit(9, "", "(music)", [])]
GOOD = {3: ["today", "[topic]", "nice", "weather", "is", "[isn't it]"], 7: ["where", "[to]", "go", "[polite]", "[question]"],
        11: ["thank you"]}
THREE = UNITS[:2] + [unit(11, "ありがとう。", "Thank you.", ["ありがとう"])]

PROMPT = """These are lines of a Japanese film with their English translation, each split into its Japanese words. For people learning Japanese, write a gloss of every word: what that word means in this line, in English, as short as it can be (one to three words). Write the English in Latin script.
- A word of grammar with no meaning of its own (a particle, a marker, an auxiliary) gets the role it plays in this line, in square brackets, written in English like every other gloss and as short as it can be (in English such labels would be [topic], [object], [question], [completed], [possessive]). The same word can play different roles in different lines: say this line's, not its most common one.
- Gloss the word itself, as it is used here, not the whole phrase it stands in; where the translation words it loosely, give what the word means, not the translation's wording.
- A name is written as the translation writes it.
- Some words of these lines play more than one role, and each of those is listed here with the roles to choose between. Read the word's line, decide which of its roles it plays there, and gloss it with that role, written in English. Each role is given as the gloss to write, then a dash, then when the word plays that role, with examples in round brackets. A gloss in square brackets is a label, and keeps its brackets. Where such a word is an ordinary word with a meaning of its own in its line, gloss that meaning instead.
  か: [question] — closing a question (行くか); or — between alternatives (犬か猫, とか); some- — after a question word (誰か, 何か); whether — closing a question inside a sentence (行くか分からない); maybe — before も (かも)
Answer in JSON: {"lines": [[gloss, gloss, ...], ...]}: 2 lists in order, each with exactly one gloss for each word of its line.

0: 今日はいい天気ですね。
   translation: Nice weather today.
   words: ["今日", "は", "いい", "天気", "です", "ね"]
1: どこへ行きますか？
   translation:
   words: ["どこ", "へ", "行き", "ます", "か"]"""


ZH = langs.get("zh")
ZH_UNITS = [unit(1, "我拍的照片", "Das Foto, das ich gemacht habe", ["我", "拍", "的", "照片"]),
            unit(2, "知道了就好", "Gut, dass du es weißt", ["知道", "了", "就", "好"])]
ZH_GOOD = {1: ["ich", "aufnehmen", "[Attribut]", "Foto"], 2: ["wissen", "[neue Lage]", "dann", "gut"]}

YUE = langs.in_script(langs.get("yue"), "Hant")
YUE_UNITS = [unit(1, "我食咗飯", "我吃了飯", ["我", "食", "咗", "飯"]), unit(2, "佢喺屋企", "他在家", ["佢", "喺", "屋企"]),
             unit(3, "但係我唔去", "但是我不去", ["但係", "我", "唔", "去"])]
# and "they have nothing to eat": 佢哋, 冇 and 嘢 too, 8 such words in all, enough to judge (JUDGED_COPIES)
YUE_FOUR = YUE_UNITS + [unit(4, "佢哋冇嘢食", "他們沒有東西吃", ["佢哋", "冇", "嘢", "食"])]
YUE_GOOD = {1: ["我", "吃", "[完成]", "飯"], 2: ["他", "在", "家"], 3: ["但是", "我", "不", "去"], 4: ["他們", "沒有", "東西", "吃"]}
YUE_COPIED = {1: ["我", "食", "咗", "飯"], 2: ["佢", "喺", "屋企"], 3: ["但係", "我", "唔", "去"], 4: ["佢哋", "冇", "嘢", "食"]}


def yue_ids(body) -> list[int]:
    """The Cantonese units a request asks about."""
    prompt = body["messages"][0]["content"]
    return [u["id"] for u in YUE_FOUR if f": {u['src_text']}\n" in prompt]


LABELS_PROMPT = """These are labels for the roles that Chinese words of grammar play, written for people learning Chinese, each with when the word plays that role. Write each label in German, in Latin script, as short as it can be (one or two words), in square brackets. None stays in English, unless German writes the word the same way. Answer in JSON: {"labels": [label, label, ...]}: 6 strings in order.

0: 的: [modifier] — after an adjective, an amount, a phrase or a clause that describes the noun after it (最大的梦想, 更多的钱, 我拍的照片, 吃饭的时候)
1: 的: [possessive] — only after a noun or pronoun that owns the noun after it (他的杯子, 面的味道)
2: 的: [nominalizer] — with no noun after it, standing for the thing or person meant (我的, 她缝的最暖和, 加的是盐)
3: 的: [assertion] — closing a statement, often after 是 or 会 (是昨天拍的, 会好的, 挺好的)
4: 了: [completed] — between a verb and what follows it in its clause, for an action carried out (哭了一晚, 做了什么)
5: 了: [new situation] — as the last word of a sentence or clause, for how things now stand: a change, something just understood or decided, time that has passed, with 别 or 不 no longer, with 太 too much (知道了, 懂了, 好多年了, 别吃了, 太贵了), unless the line only reports that an action was done, which is [completed] (终于找到了)"""


def zh_ids(body) -> list[int]:
    """The Chinese units a request asks about."""
    prompt = body["messages"][0]["content"]
    return [u["id"] for u in ZH_UNITS if f": {u['src_text']}\n" in prompt]


# Serbian glosses in Latin letters, each line shorter than wrong_script judges alone.
SHORT_LATIN = {3: ["dan", "[t]", "lep", "vreme", "je", "ne"], 7: ["gde", "[u]", "ići", "[uč]", "[pit]"]}


def answer(lines, cost=0.001):
    return httpx.Response(200, json={"choices": [{"message": {"content": json.dumps({"lines": lines}, ensure_ascii=False)}}],
                                     "usage": {"cost": cost}})


def asked_ids(body) -> list[int]:
    """The units a request asks about, by their spoken text."""
    prompt = body["messages"][0]["content"]
    return [u["id"] for u in UNITS + THREE[2:] if u["src_words"] and f": {u['src_text']}\n" in prompt]


def good(body):
    return answer([GOOD[i] for i in asked_ids(body)])


class GlossUnitsTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.cache = Path(temp.name) / "wordgloss"
        self.enterContext(patch.object(wordgloss, "CACHE", self.cache))
        self.enterContext(patch("asyncio.sleep", AsyncMock()))  # gloss.post's waits between retries
        self.enterContext(patch("builtins.print", lambda *a, **k: self.printed.append(" ".join(map(str, a)))))
        self.printed = []
        # the notes a translation language has written (langs/noted.py): none, but in the tests that give some
        self.written = {}
        self.enterContext(patch.object(noted, "told_in", lambda spoken, code: self.written.get((spoken, code), {})))

    def run_units(self, respond, units=UNITS, tr="en", lang=JA, offline=False, region=None, lines=None):
        """gloss_units with each request answered by respond(body), for a translation in `tr` (of these `lines`, a
        supplied one's): what it returned, the requests sent and the costs spent."""
        sent, spent = [], []

        def handle(request):
            body = json.loads(request.content)
            sent.append(body)
            return respond(body, request)

        client, self.client_kw = httpx.AsyncClient, None

        def made(**kw):
            self.client_kw = kw
            return client(transport=httpx.MockTransport(handle), **kw)
        with patch.object(wordgloss.httpx, "AsyncClient", made), \
                patch.object(wordgloss, "provider", return_value=("https://provider.invalid", "t")) if not offline \
                else credentials.offline() as self.unsent:
            out = asyncio.run(wordgloss.gloss_units(units, lang, langs.translation(tr, region=region, allow_und=True,
                                                                                  lines=lines), spend=spent.append))
        return out, sent, spent

    def test_the_request_for_a_two_line_batch(self):
        _, sent, _ = self.run_units(lambda body, _: good(body))
        self.assertEqual(len(sent), 1)
        self.assertEqual(sent[0]["messages"], [{"role": "user", "content": PROMPT}])
        self.assertEqual({k: v for k, v in sent[0].items() if k != "messages"},
                         {"model": gloss.MODEL, "response_format": {"type": "json_object"}, "temperature": 0,
                          "max_tokens": 16000, **gloss.EXTRA})
        self.assertEqual(self.client_kw["timeout"], 180)  # as long as the line gloss waits for the same model

    def test_glosses_come_back_under_their_unit_s_id_and_are_kept(self):
        padded = lambda body, _: answer([[f" {g} " for g in GOOD[i]] for i in asked_ids(body)], 0.002)
        out, sent, spent = self.run_units(padded)
        self.assertEqual(out, ({"3": GOOD[3], "7": GOOD[7]}, 0.002, 0))
        self.assertEqual(spent, [0.002])
        self.assertEqual(len(list(self.cache.iterdir())), 1)
        again, sent, spent = self.run_units(lambda body, _: self.fail("asked again"))
        self.assertEqual((again[0], sent, spent), (out[0], [], []))

    def test_lines_go_in_batches_of_twenty(self):
        many = [unit(k, f"行{k}", "", ["行", "く"]) for k in range(45)]
        out, sent, _ = self.run_units(lambda body, _: answer([["row", "go"]] * body["messages"][0]["content"].count(
            "   words: ")), units=many)
        self.assertEqual([b["messages"][0]["content"].count("   words: ") for b in sent], [20, 20, 5])
        self.assertEqual((len(out[0]), out[2]), (45, 0))

    def test_an_answer_with_every_line_miscounted_is_asked_again_with_seeds_1_and_2_then_halved(self):
        def respond(body, _):
            ids = asked_ids(body)
            return answer([GOOD[i][:-1] for i in ids]) if len(ids) > 1 else good(body)
        out, sent, spent = self.run_units(respond)
        self.assertEqual((out[0], round(out[1], 6), out[2]), ({"3": GOOD[3], "7": GOOD[7]}, 0.005, 0))
        self.assertEqual([(asked_ids(b), b.get("seed")) for b in sent],
                         [([3, 7], None), ([3, 7], 1), ([3, 7], 2), ([3], None), ([7], None)])
        self.assertEqual(len(spent), 5)  # every answer was paid for
        self.assertEqual(len(list(self.cache.iterdir())), 2)  # only those taken are kept

    def test_an_answer_that_is_not_one_string_a_word_is_not_taken(self):
        # Without one list a line, nothing in it is taken: asked again whole, then halved. With one, a line that isn't
        # one string a word is asked again on its own and the other is kept.
        whole = [([3, 7], None), ([3, 7], 1), ([3, 7], 2), ([3], None), ([7], None)]
        for wrong, asked in (({"lines": "today"}, whole), ({"lines": [GOOD[3]]}, whole),
                             ({"glosses": [GOOD[3], GOOD[7]]}, whole), ("not json", whole),
                             ({"lines": [GOOD[3][:-1] + [7], GOOD[7]]}, [([3, 7], None), ([3], None)]),
                             ({"lines": ["today", GOOD[7]]}, [([3, 7], None), ([3], None)])):
            with self.subTest(wrong=wrong):
                shutil.rmtree(self.cache, ignore_errors=True)
                bad = httpx.Response(200, json={"choices": [{"message": {"content": json.dumps(wrong)}}], "usage": {"cost": 0}})
                out, sent, _ = self.run_units(lambda body, _: bad if len(asked_ids(body)) > 1 else good(body))
                self.assertEqual(out[0], {"3": GOOD[3], "7": GOOD[7]})
                self.assertEqual([(asked_ids(b), b.get("seed")) for b in sent], asked)

    def test_the_lines_an_answer_miscounts_are_asked_again_alone_and_the_others_kept(self):
        def respond(body, _):
            ids = asked_ids(body)
            return answer([GOOD[i][:-1] if i == 7 and len(ids) > 1 else GOOD[i] for i in ids])
        out, sent, spent = self.run_units(respond, units=THREE)
        self.assertEqual((out[0], out[2]), ({"3": GOOD[3], "7": GOOD[7], "11": GOOD[11]}, 0))
        self.assertEqual([(asked_ids(b), b.get("seed")) for b in sent], [([3, 7, 11], None), ([7], None)])
        self.assertEqual(len(spent), 2)
        self.assertEqual(len(list(self.cache.iterdir())), 2)  # the batch's answer, taken in part, and the line's

    def test_a_unit_that_never_answers_well_gets_none_and_is_counted(self):
        out, sent, _ = self.run_units(lambda body, _: answer([GOOD[i][:2] if i == 7 else GOOD[i] for i in asked_ids(body)]),
                                      units=THREE)
        self.assertEqual((out[0], round(out[1], 6), out[2]), ({"3": GOOD[3], "11": GOOD[11]}, 0.004, 1))
        self.assertEqual([(asked_ids(b), b.get("seed")) for b in sent],
                         [([3, 7, 11], None), ([7], None), ([7], 1), ([7], 2)])

    def test_the_halves_of_a_batch_are_asked_together(self):
        in_flight, most, both = 0, 0, None

        async def respond(body, _):
            nonlocal in_flight, most, both
            ids = asked_ids(body)
            if len(ids) > 1:
                return answer([GOOD[i][:-1] for i in ids])  # every line miscounted: halved
            both = both or asyncio.Event()
            in_flight += 1
            most = max(most, in_flight)
            if in_flight == 2:
                both.set()
            with contextlib.suppress(TimeoutError):  # asked one after the other, the first half waits for nothing
                await asyncio.wait_for(both.wait(), 1)
            in_flight -= 1
            return good(body)
        out, sent, _ = self.run_units(respond)
        self.assertEqual(out[0], {"3": GOOD[3], "7": GOOD[7]})
        self.assertEqual(most, 2)  # the second half was asked before the first was answered

    def test_every_unit_s_glosses_are_one_string_a_spoken_word_whatever_comes_back(self):
        rng = random.Random(0)
        many = [unit(k, f"行{k}", "", ["行"] * (1 + k % 4)) for k in range(30)]
        counts = {f": 行{u['id']}\n": len(u["src_words"]) for u in many}

        def line(n):
            return rng.choice([["go"] * n, ["go"] * n, ["go"] * (n + 1), ["go"] * (n - 1), ["go"] * (n - 1) + [7],
                               "go", None, [["go"]] * n])

        def respond(body, _):
            prompt = body["messages"][0]["content"]
            lines = [line(n) for text, n in counts.items() if text in prompt]
            if rng.random() < 0.1:
                lines = lines[1:]  # one list short
            return answer(lines) if rng.random() < 0.9 else httpx.Response(200, json={"choices": []})
        for _ in range(5):
            shutil.rmtree(self.cache, ignore_errors=True)
            out, _, _ = self.run_units(respond, units=many)
            self.assertTrue(set(out[0]) <= {str(u["id"]) for u in many})
            for u in many:
                if (glosses := out[0].get(str(u["id"]))) is not None:
                    self.assertEqual(len(glosses), len(u["src_words"]))
                    self.assertTrue(all(isinstance(g, str) for g in glosses))
            self.assertEqual(out[2], len(many) - len(out[0]))

    def test_a_request_that_fails_leaves_its_lines_without_glosses_and_raises_nothing(self):
        def unreachable(body, request):
            raise httpx.ConnectError("unreachable", request=request)
        out, sent, _ = self.run_units(unreachable)
        self.assertEqual((out, len(sent)), (({}, 0.0, 2), gloss.ATTEMPTS))  # retried, not halved
        out, sent, _ = self.run_units(lambda body, _: httpx.Response(400, text="refused"))
        self.assertEqual((out, len(sent)), (({}, 0.0, 2), 1))
        self.assertTrue(any("wordgloss: 400 refused" in line for line in self.printed), self.printed)

    def test_a_failed_request_leaves_the_other_batches_glossed(self):
        def respond(body, request):
            if asked_ids(body) == [7]:
                return httpx.Response(400, text="refused")
            return answer([GOOD[i] for i in asked_ids(body)][:1])  # miscounts the pair, answers 3 alone
        out, _, _ = self.run_units(respond)
        self.assertEqual(out[0], {"3": GOOD[3]})
        self.assertEqual(out[2], 1)

    def test_offline_an_answer_not_in_the_cache_is_not_sent_and_its_lines_get_none(self):
        out, sent, _ = self.run_units(lambda body, _: self.fail("sent"), offline=True)
        self.assertEqual((out, sent), (({}, 0.0, 2), []))
        # With nothing in the cache, every seed's request is missing, so the batch is halved down to each line, and the
        # request for each line that it can't make is counted.
        self.assertEqual(self.unsent, {"wordgloss": 2})

    def test_offline_the_answers_a_paid_run_kept_are_found_as_it_went(self):
        kana = ["どこ", "[to]", "いく", "ます", "か"]
        for why, respond in (
                ("miscounts every line of the batch: halved",
                 lambda body, _: answer([GOOD[i][:-1] for i in asked_ids(body)]) if len(asked_ids(body)) > 1 else good(body)),
                ("miscounts one line: that one asked again alone",
                 lambda body, _: answer([GOOD[i][:-1] if i == 7 and len(asked_ids(body)) > 1 else GOOD[i]
                                         for i in asked_ids(body)])),
                ("one line in another script, three times: taken without it",
                 lambda body, _: answer([kana if i == 7 else GOOD[i] for i in asked_ids(body)]))):
            with self.subTest(why):
                shutil.rmtree(self.cache, ignore_errors=True)
                paid, _, _ = self.run_units(respond, units=THREE)
                again, sent, _ = self.run_units(lambda body, _: self.fail("sent"), units=THREE, offline=True)
                self.assertEqual((again[0], again[2], sent), (paid[0], paid[2], []))
                self.assertEqual(self.unsent, {})

    def prompt(self, lang, tr, units, region=None, lines=None):
        """The request for a batch of `units`, with the notes told as they are when no labels are asked for."""
        tr = langs.translation(tr, region=region, lines=lines)
        told = asyncio.run(wordgloss._told(None, None, lang, tr, units, None, []))
        return wordgloss._prompt(lang, tr, units, told)

    def test_a_note_is_told_once_for_each_noted_word_among_the_lines_in_the_lines_order(self):
        units = [unit(1, "猫も犬が好き。", "x", ["猫", "も", "犬", "が", "好き"]), unit(2, "私も行くが。", "x", ["私", "も", "行く", "が"]),
                 unit(3, "本と紙。", "x", ["本", "と", "紙"])]
        prompt = self.prompt(JA, "en", units)
        told = [line.split(":")[0].strip() for line in prompt.split("Some words of these lines")[1].split("Answer in JSON")[0]
                .splitlines()[1:]]
        self.assertEqual(told, ["も", "が", "と"])  # each once, as the lines first have them, and no other word's
        self.assertNotIn("  に:", prompt)
        self.assertIn("\n  が: " + JA.noted(["が"])["が"] + "\n", prompt)

    def test_lines_without_a_noted_word_are_asked_about_as_before(self):
        prompt = self.prompt(JA, "en", [unit(1, "ありがとう。", "Thank you.", ["ありがとう"])])
        self.assertIn("- A name is written as the translation writes it.\nAnswer in JSON", prompt)

    def test_a_spoken_language_without_notes_is_asked_about_as_before(self):
        prompt = self.prompt(langs.get("fr"), "en", [unit(1, "Il est là.", "He is there.", ["Il", "est", "là"])])
        self.assertIn("- A name is written as the translation writes it.\nAnswer in JSON", prompt)

    def test_a_chinese_note_is_told_under_the_word_as_its_line_writes_it(self):
        prompt = self.prompt(ZH, "en", [unit(1, "還沒吃飯的人", "x", ["還", "沒", "吃飯", "的", "人"])])
        self.assertIn("\n  還: still — ", prompt)
        self.assertIn("\n  的: [modifier] — ", prompt)

    def test_a_note_two_spellings_share_is_told_once_under_each_spelling_the_lines_have(self):
        # a Cantonese transcript writes 啦 for laa1 and laa3 alike, and subtitles write 喇 too: one note for both
        units = [unit(1, "好啦", "x", ["好", "啦"]), unit(2, "夠鐘喇", "x", ["夠鐘", "喇"]), unit(3, "得啦", "x", ["得", "啦"])]
        prompt = self.prompt(langs.get("yue"), "en", units)
        self.assertIn("\n  啦, 喇: [new situation] — ", prompt)
        self.assertEqual(prompt.count("[new situation] — "), 1)
        self.assertIn("\n  啦: [new situation] — ", self.prompt(langs.get("yue"), "en", units[:1]))

    # A translation that is not in English: the labels of the notes its lines need are asked for first, in its language

    def labels(self, body):
        """The roles a request for labels lists, each (word, label), or None for a request about lines."""
        prompt = body["messages"][0]["content"]
        if not prompt.startswith("These are labels for the roles"):
            return None
        return [tuple(row.split(" — ")[0].split(": ")[1:]) for row in prompt.split("\n\n", 1)[1].splitlines()]

    def test_a_translation_is_told_the_notes_its_language_has_written_and_no_labels_are_asked_for(self):
        notes = noted.english()["zh"]
        self.written["zh", "de"] = {notes["的"]: "[Attribut] — nach einer Beschreibung (我拍的照片)", notes["了"]: "[neue Lage] — am Satzende (知道了)",
                                    notes["就"]: "dann — für eine Folge (那就走吧)"}
        out, sent, _ = self.run_units(lambda body, _: answer([ZH_GOOD[i] for i in zh_ids(body)]), units=ZH_UNITS, tr="de", lang=ZH)
        self.assertEqual(out[0], {"1": ZH_GOOD[1], "2": ZH_GOOD[2]})
        [lines] = [b["messages"][0]["content"] for b in sent]
        self.assertIn("\n  的: [Attribut] — nach einer Beschreibung (我拍的照片)\n  了: [neue Lage] — am Satzende (知道了)\n"
                      "  就: dann — für eine Folge (那就走吧)\nAnswer in JSON", lines)

    def test_a_note_the_language_has_not_written_falls_back_to_its_labels_or_is_not_told(self):
        notes = noted.english()["zh"]
        self.written["zh", "de"] = {notes["的"]: "[Attribut] — nach einer Beschreibung (我拍的照片)"}

        def respond(body, _):
            if (rows := self.labels(body)) is not None:
                self.assertEqual(rows, [("了", "[completed]"), ("了", "[new situation]")])  # not 的, which is written
                return httpx.Response(200, json={"choices": [{"message": {"content": json.dumps(
                    {"labels": ["[abgeschlossen]", "[neue Lage]"]})}}], "usage": {"cost": 0}})
            return answer([ZH_GOOD[i] for i in zh_ids(body)])
        _, sent, _ = self.run_units(respond, units=ZH_UNITS, tr="de", lang=ZH)
        lines = sent[1]["messages"][0]["content"]
        self.assertIn("\n  的: [Attribut] — nach einer Beschreibung (我拍的照片)\n  了: [abgeschlossen] — between a verb", lines)
        self.assertNotIn("  就:", lines)  # a word among its glosses and not written: not told

    def test_the_labels_of_the_notes_a_german_translation_needs_are_asked_for_first_and_told_in_german(self):
        german = {"[modifier]": "[Attribut]", "[possessive]": "[Possessiv]", "[nominalizer]": "[Nominalisierer]",
                  "[assertion]": "[Behauptung]", "[completed]": "[abgeschlossen]", "[new situation]": "[neue Lage]"}

        def respond(body, _):
            if (rows := self.labels(body)) is not None:
                return httpx.Response(200, json={"choices": [{"message": {"content": json.dumps(
                    {"labels": [german[label] for _, label in rows]})}}], "usage": {"cost": 0.0005}})
            return answer([ZH_GOOD[i] for i in zh_ids(body)])
        out, sent, spent = self.run_units(respond, units=ZH_UNITS, tr="de", lang=ZH)
        self.assertEqual(out, ({"1": ZH_GOOD[1], "2": ZH_GOOD[2]}, 0.0015, 0))
        self.assertEqual(spent, [0.0005, 0.001])
        first, lines = (b["messages"][0]["content"] for b in sent)
        self.assertEqual(first, LABELS_PROMPT)
        self.assertEqual({k: v for k, v in sent[0].items() if k != "messages"},
                         {"model": gloss.MODEL, "response_format": {"type": "json_object"}, "temperature": 0,
                          "max_tokens": 8000, **gloss.EXTRA})
        # the notes of 的 and 了 are told with their labels in German, also where a note names one of its own labels
        self.assertIn("\n  的: [Attribut] — after an adjective", lines)
        self.assertIn("; [Possessiv] — only after a noun or pronoun", lines)
        self.assertIn("\n  了: [abgeschlossen] — between a verb", lines)
        self.assertIn("which is [abgeschlossen] (终于找到了)\n", lines)
        # and a note with a word among its roles' glosses (就: then, just) is not told, nor any English label
        self.assertNotIn("  就:", lines)
        for label in german:
            self.assertNotIn(label + " — ", lines)
        self.assertEqual(len(list(self.cache.iterdir())), 2)  # both answers are kept

    def test_labels_given_without_their_brackets_are_taken(self):
        def respond(body, _):
            if (rows := self.labels(body)) is not None:
                return httpx.Response(200, json={"choices": [{"message": {"content": json.dumps(
                    {"labels": [f"marca {k}" for k in range(len(rows))]})}}], "usage": {"cost": 0}})
            return answer([ZH_GOOD[i] for i in zh_ids(body)])
        _, sent, _ = self.run_units(respond, units=ZH_UNITS, tr="pt", lang=ZH)
        self.assertIn("\n  的: [marca 0] — after an adjective", sent[1]["messages"][0]["content"])

    def test_labels_that_are_not_one_a_role_are_asked_for_with_seeds_1_and_2_then_the_lines_without_notes(self):
        for why, labels in (("one too few", lambda rows: ["[a]"] * (len(rows) - 1)), ("not strings", lambda rows: [1] * len(rows)),
                            ("one empty", lambda rows: [""] + ["[a]"] * (len(rows) - 1)),
                            ("one with a note's marks", lambda rows: ["[a; b]"] + ["[a]"] * (len(rows) - 1)),
                            ("no list", lambda rows: "x")):
            with self.subTest(why):
                shutil.rmtree(self.cache, ignore_errors=True)
                self.printed.clear()

                def respond(body, _):
                    if (rows := self.labels(body)) is not None:
                        return httpx.Response(200, json={"choices": [{"message": {"content": json.dumps(
                            {"labels": labels(rows)})}}], "usage": {"cost": 0}})
                    return answer([ZH_GOOD[i] for i in zh_ids(body)])
                out, sent, _ = self.run_units(respond, units=ZH_UNITS, tr="de", lang=ZH)
                self.assertEqual([(self.labels(b) is not None, b.get("seed")) for b in sent],
                                 [(True, None), (True, 1), (True, 2), (False, None)])
                self.assertNotIn("more than one role", sent[3]["messages"][0]["content"])
                self.assertEqual(out[0], {"1": ZH_GOOD[1], "2": ZH_GOOD[2]})
                self.assertEqual(self.printed, ["  word glosses: asked without notes, their labels not given in German 3 times"])
                self.assertEqual(len(list(self.cache.iterdir())), 1)  # an answer that isn't taken isn't kept

    def test_labels_in_another_script_are_asked_for_again(self):
        replies = [["[atribut]", "[posesiv]", "[imenica]", "[tvrdnja]", "[svršeno]", "[novo stanje]"],
                   ["[атрибут]", "[посесив]", "[именица]", "[тврдња]", "[свршено]", "[ново стање]"]]

        def respond(body, _):
            if self.labels(body) is not None:
                return httpx.Response(200, json={"choices": [{"message": {"content": json.dumps(
                    {"labels": replies.pop(0)}, ensure_ascii=False)}}], "usage": {"cost": 0}})
            return answer([["данас"] * len(ZH_GOOD[i]) for i in zh_ids(body)])
        _, sent, _ = self.run_units(respond, units=ZH_UNITS, tr="sr", lang=ZH)
        self.assertEqual([(self.labels(b) is not None, b.get("seed")) for b in sent], [(True, None), (True, 1), (False, None)])
        self.assertIn("\n  的: [атрибут] — ", sent[2]["messages"][0]["content"])

    def test_a_failed_request_for_labels_leaves_the_lines_asked_about_without_notes(self):
        def respond(body, request):
            if self.labels(body) is not None:
                return httpx.Response(400, json={"error": {"message": "refused"}})
            return answer([ZH_GOOD[i] for i in zh_ids(body)])
        out, sent, _ = self.run_units(respond, units=ZH_UNITS, tr="de", lang=ZH)
        self.assertEqual(out[0], {"1": ZH_GOOD[1], "2": ZH_GOOD[2]})
        self.assertNotIn("more than one role", sent[-1]["messages"][0]["content"])
        self.assertTrue(any("1 request failed" in line for line in self.printed))

    def test_no_labels_are_asked_for_where_no_note_is_all_labels(self):
        # every Japanese note has a word among its glosses; a Chinese line of 就 alone needs none either
        for lang, units in ((JA, UNITS), (ZH, [unit(1, "就这些", "Nur das.", ["就", "这些"])])):
            with self.subTest(lang=lang.code):
                _, sent, _ = self.run_units(lambda body, _: answer([["x"] * len(u["src_words"]) for u in units if u["src_words"]]),
                                            units=units, tr="de", lang=lang)
                self.assertEqual([self.labels(b) for b in sent], [None])
                self.assertIn("- A name is written as the translation writes it.\nAnswer in JSON", sent[0]["messages"][0]["content"])

    def test_offline_the_labels_a_paid_run_kept_are_found_and_those_it_never_got_are_counted_once(self):
        german = ["[Attribut]", "[Possessiv]", "[Nominalisierer]", "[Behauptung]", "[abgeschlossen]", "[neue Lage]"]

        def respond(body, _):
            if self.labels(body) is not None:
                return httpx.Response(200, json={"choices": [{"message": {"content": json.dumps({"labels": german})}}],
                                                 "usage": {"cost": 0}})
            return answer([ZH_GOOD[i] for i in zh_ids(body)])
        paid, _, _ = self.run_units(respond, units=ZH_UNITS, tr="de", lang=ZH)
        again, sent, _ = self.run_units(lambda body, _: self.fail("sent"), units=ZH_UNITS, tr="de", lang=ZH, offline=True)
        self.assertEqual((again[0], sent, self.unsent), (paid[0], [], {}))
        shutil.rmtree(self.cache)
        _, sent, _ = self.run_units(lambda body, _: self.fail("sent"), units=ZH_UNITS, tr="de", lang=ZH, offline=True)
        # nothing kept: the request for labels is counted, then each line's request, asked without notes
        self.assertEqual((sent, self.unsent), ([], {"wordgloss": 3}))

    # A noted word's label in English, for a translation told the note in its own language: the model's lapse

    def german(self):
        """ZH_UNITS' notes as German has them written, and a reply for each request from glosses for units 1 and 2."""
        notes = noted.english()["zh"]
        self.written["zh", "de"] = {notes["的"]: "[Attribut] — nach einer Beschreibung (我拍的照片)", notes["了"]: "[neue Lage] — am Satzende (知道了)",
                                    notes["就"]: "dann — für eine Folge (那就走吧)"}
        return lambda *answers: [answer([one, two]) for one, two in answers]

    def test_an_answer_with_a_noted_word_s_label_in_english_is_asked_again(self):
        replies = self.german()((["ich", "aufnehmen", "[modifier]", "Foto"], ZH_GOOD[2]), (ZH_GOOD[1], ZH_GOOD[2]))
        out, sent, _ = self.run_units(lambda body, _: replies.pop(0), units=ZH_UNITS, tr="de", lang=ZH)
        self.assertEqual(out, ({"1": ZH_GOOD[1], "2": ZH_GOOD[2]}, 0.002, 0))
        self.assertEqual([b.get("seed") for b in sent], [None, 1])
        [kept] = list(self.cache.iterdir())  # the answer taken, and not the one in English
        self.assertNotIn("[modifier]", json.loads(kept.read_text())["choices"][0]["message"]["content"])
        self.assertEqual(self.printed, ["  word glosses: asked again, 1 label in English"])

    def test_three_answers_with_labels_in_english_are_three_requests_and_the_one_with_fewest_is_taken(self):
        fewest = (["ich", "aufnehmen", "[possessive]", "Foto"], ZH_GOOD[2])
        replies = self.german()((["ich", "aufnehmen", "[modifier]", "Foto"], ["wissen", "[completed]", "dann", "gut"]), fewest,
                                (["ich", "aufnehmen", "[modifier]", "Foto"], ["wissen", "[new situation]", "dann", "gut"]))
        out, sent, _ = self.run_units(lambda body, _: replies.pop(0), units=ZH_UNITS, tr="de", lang=ZH)
        self.assertEqual([(zh_ids(b), b.get("seed")) for b in sent], [([1, 2], None), ([1, 2], 1), ([1, 2], 2)])  # never halved
        self.assertEqual((out[0], out[2]), ({"1": fewest[0], "2": fewest[1]}, 0))
        [kept] = list(self.cache.iterdir())
        self.assertIn("[possessive]", json.loads(kept.read_text())["choices"][0]["message"]["content"])
        self.assertEqual(self.printed[-1], "  word glosses: taken with 1 label in English")
        # an offline run finds the answer the paid run took, under the second request, and sends nothing
        again, sent, _ = self.run_units(lambda body, _: self.fail("sent"), units=ZH_UNITS, tr="de", lang=ZH, offline=True)
        self.assertEqual((again[0], again[2], sent, self.unsent), (out[0], 0, [], {}))

    def zh_replies(self, *answers):
        """The Chinese units asked about in turn, answered with each of `answers` ({unit id: glosses}) in turn."""
        replies = list(answers)
        return self.run_units(lambda body, _: (lambda r: answer([r[i] for i in zh_ids(body)]))(replies.pop(0)),
                              units=ZH_UNITS, tr="en", lang=ZH)

    def test_a_gloss_in_latin_script_of_han_characters_alone_is_asked_again(self):
        # the word copied as its own gloss, as Another World's 𡁜 and 𠸏 were (aw30): 好 "good" here
        copied = {1: ["I", "take", "[modifier]", "photo"], 2: ["know", "[new situation]", "then", "好"]}
        fixed = {1: copied[1], 2: ["know", "[new situation]", "then", "good"]}
        out, sent, _ = self.zh_replies(copied, fixed)
        self.assertEqual((out[0], [b.get("seed") for b in sent]), ({"1": fixed[1], "2": fixed[2]}, [None, 1]))
        self.assertEqual(self.printed, ["  word glosses: asked again, 1 gloss in Han characters alone"])

    def test_three_answers_with_han_characters_alone_are_three_requests_and_the_one_with_fewest_is_taken(self):
        two = {1: ["I", "拍", "[modifier]", "photo"], 2: ["know", "[new situation]", "then", "好"]}
        one = {1: ["I", "take", "[modifier]", "photo"], 2: ["know", "[new situation]", "then", "好"]}
        out, sent, _ = self.zh_replies(two, one, two)
        self.assertEqual(([b.get("seed") for b in sent], out[0], out[2]), ([None, 1, 2], {"1": one[1], "2": one[2]}, 0))
        self.assertEqual(self.printed[-1], "  word glosses: taken with 1 gloss in Han characters alone")
        again, sent, _ = self.run_units(lambda body, _: self.fail("sent"), units=ZH_UNITS, tr="en", lang=ZH, offline=True)
        self.assertEqual((again[0], sent, self.unsent), (out[0], [], {}))

    def test_a_word_written_beside_its_label_is_not_asked_again(self):
        # a noted word's is mended to the label (的 [modifier]); another's has the label to read (着 [continuous] and
        # 把 [object] in lc01-hans): 好 here
        lines = {1: ["I", "take", "的 [modifier]", "photo"], 2: ["know", "[new situation]", "then", "好 [fine]"]}
        out, sent, _ = self.zh_replies(lines)
        self.assertEqual((out[0]["1"][2], out[0]["2"][3], len(sent)), ("[modifier]", "好 [fine]", 1))

    def test_a_chinese_japanese_or_korean_translation_s_glosses_are_taken_as_they_were(self):
        for tr, lines in (("zh", {3: ["今天", "[话题]", "好", "天气", "是", "[吧]"], 7: ["哪里", "[方向]", "去", "[礼貌]", "[疑问]"]}),
                          ("ko", {3: ["오늘", "[주제]", "좋은", "天氣", "이다", "[확인]"], 7: ["어디", "[방향]", "가다", "[공손]", "[질문]"]})):
            with self.subTest(tr):
                shutil.rmtree(self.cache, ignore_errors=True)
                out, sent, _ = self.run_units(lambda body, _: answer([lines[i] for i in asked_ids(body)]), tr=tr)
                self.assertEqual((out[0], len(sent)), ({str(i): g for i, g in lines.items()}, 1))

    def test_only_a_noted_word_s_label_that_its_language_writes_otherwise_is_english(self):
        make = self.german()
        notes = noted.english()["zh"]
        self.written["zh", "de"][notes["的"]] = "[modifier] — nach einer Beschreibung (我拍的照片)"  # as German might write it
        for why, one, two in (("the label as the language has it", ["ich", "aufnehmen", "[modifier]", "Foto"], ZH_GOOD[2]),
                              ("a label on a word without a note", ["[possessive]", "aufnehmen", "[modifier]", "Foto"], ZH_GOOD[2]),
                              ("another word's label", ZH_GOOD[1], ["wissen", "[assertion]", "dann", "gut"]),
                              ("a word and not a label", ZH_GOOD[1], ["wissen", "[neue Lage]", "then", "gut"])):
            with self.subTest(why):
                shutil.rmtree(self.cache, ignore_errors=True)
                replies = make((one, two))
                out, sent, _ = self.run_units(lambda body, _: replies.pop(0), units=ZH_UNITS, tr="de", lang=ZH)
                self.assertEqual((out[0], len(sent)), ({"1": one, "2": two}, 1))

    def test_a_translation_in_the_notes_language_is_never_asked_again_for_its_labels(self):
        lines = {1: ["I", "take", "[modifier]", "photo"], 2: ["know", "[new situation]", "then", "good"]}
        out, sent, _ = self.run_units(lambda body, _: answer([lines[i] for i in zh_ids(body)]), units=ZH_UNITS, tr="en", lang=ZH)
        self.assertEqual((out[0], len(sent)), ({"1": lines[1], "2": lines[2]}, 1))

    def test_none_are_made_for_an_undetermined_language_or_the_spoken_one(self):
        for tr in (langs.UNDETERMINED, "ja"):
            with self.subTest(tr=tr):
                out, sent, spent = self.run_units(lambda body, _: self.fail("asked"), tr=tr)
                self.assertEqual((out, sent, spent), (({}, 0.0, 0), [], []))

    def test_the_prompt_names_the_script_and_an_answer_in_another_is_asked_again_whole(self):
        cyrillic = {3: ["данас", "[тема]", "леп", "време", "је", "[зар не]"], 7: ["где", "[у]", "ићи", "[учтиво]", "[питање]"]}
        latin = {3: ["danas", "[tema]", "lep", "vreme", "je", "[zar ne]"], 7: ["gde", "[u]", "ići", "[učtivo]", "[pitanje]"]}
        replies = [answer([latin[3], latin[7]]), answer([cyrillic[3], cyrillic[7]])]
        out, sent, _ = self.run_units(lambda body, _: replies.pop(0), tr="sr")
        self.assertIn(" as short as it can be (one to three words). Write the Serbian in Cyrillic script.\n- A word",
                      sent[0]["messages"][0]["content"])
        self.assertEqual(out, ({"3": cyrillic[3], "7": cyrillic[7]}, 0.002, 0))
        self.assertEqual([b.get("seed") for b in sent], [None, 1])
        [kept] = list(self.cache.iterdir())
        self.assertIn("данас", json.loads(kept.read_text())["choices"][0]["message"]["content"])
        self.assertNotIn("danas", "".join(self.printed))  # what the log says holds no text of the film's

    # A Chinese translation in Taiwan's words (region TW), asked for and judged in traditional characters

    def test_a_taiwan_translation_s_prompts_name_its_script_and_its_words(self):
        phrase = ("traditional Chinese characters, with the words used in Taiwan, and every person's name written in "
                  "Chinese characters as Taiwan transliterates it, never in Latin letters")
        self.assertIn(f" as short as it can be (one to three words). Write the Chinese in {phrase}.\n- A word",
                      self.prompt(JA, "zh", UNITS, region="TW"))
        notes, sent = noted.english()["zh"], []

        def handle(request):
            sent.append(json.loads(request.content))
            return httpx.Response(200, json={"choices": [{"message": {"content": json.dumps(
                {"labels": ["[修飾]", "[所有]", "[名詞化]", "[斷言]", "[完成]", "[新情況]"]}, ensure_ascii=False)}}],
                "usage": {"cost": 0}})

        async def labels():  # as gloss_units asks for them, which makes the cache's folder first
            self.cache.mkdir(parents=True)
            async with httpx.AsyncClient(transport=httpx.MockTransport(handle), base_url="https://provider.invalid") as client:
                return await wordgloss._labels(client, asyncio.Semaphore(1), ZH, langs.translation("zh", region="TW"),
                                               {notes["的"]: "的", notes["了"]: "了"}, gloss.Tally(), [])
        told = asyncio.run(labels())
        self.assertIn(f"Write each label in Chinese, in {phrase}, as short as it can be", sent[0]["messages"][0]["content"])
        self.assertTrue(told[notes["的"]].startswith("[修飾] — after an adjective"))

    def test_a_taiwan_translation_is_told_the_notes_written_for_the_mainland_in_traditional_characters(self):
        # noted/zh.json is written in simplified characters; a note's examples are Japanese, kept as written
        note = JA.noted(["か"])["か"]
        self.written["ja", "zh"] = {note: "[疑问] — 结束一个疑问句 (行くか, 会うか)"}
        self.assertIn("\n  か: [疑问] — 结束一个疑问句 (行くか, 会うか)\n", self.prompt(JA, "zh", UNITS))
        taiwan = self.prompt(JA, "zh", UNITS, region="TW")
        self.assertIn("\n  か: [疑問] — 結束一個疑問句 (行くか, 会うか)\n", taiwan)
        self.assertNotIn("疑问", taiwan)

    def test_word_glosses_in_the_other_chinese_script_get_none_and_those_in_their_own_are_kept(self):
        traditional = {3: ["今天", "[主題]", "好", "天氣", "是", "[對吧]"], 7: ["哪裡", "[方向]", "去", "[禮貌]", "[疑問]"], 11: ["謝謝"]}
        simplified = {3: ["今天", "[主题]", "好", "天气", "是", "[对吧]"], 7: ["哪里", "[方向]", "去", "[礼貌]", "[疑问]"], 11: ["谢谢"]}
        for region, wrong, right in ((None, traditional, simplified), ("TW", simplified, traditional)):
            with self.subTest(region=region):
                shutil.rmtree(self.cache, ignore_errors=True)
                out, sent, _ = self.run_units(lambda body, _: answer([wrong[i] for i in asked_ids(body)]), units=THREE,
                                              tr="zh", region=region)
                self.assertEqual(([(asked_ids(b), b.get("seed")) for b in sent], out[0], out[2]),
                                 ([([3, 7, 11], None), ([3, 7, 11], 1), ([3, 7, 11], 2)], {}, 3))
                shutil.rmtree(self.cache)
                out, sent, _ = self.run_units(lambda body, _: answer([right[i] for i in asked_ids(body)]), units=THREE,
                                              tr="zh", region=region)
                self.assertEqual((out[0], len(sent)), ({str(i): g for i, g in right.items()}, 1))

    def test_a_taiwan_word_gloss_s_stray_simplified_character_is_made_traditional_and_cached_as_answered(self):
        # 难 "hard" and 见 "see" are simplified; 台 "stage" and 傢伙 "guy" are traditional as written (to_hant would
        # make them 臺 and 傢夥). A mainland gloss's simplified ones stay.
        stray = {3: ["今天", "[主題]", "好", "天氣", "难", "[對吧]"], 7: ["哪裡", "[方向]", "去", "台", "见"], 11: ["傢伙"]}
        mended = {3: ["今天", "[主題]", "好", "天氣", "難", "[對吧]"], 7: ["哪裡", "[方向]", "去", "台", "見"], 11: ["傢伙"]}
        mainland = {3: ["今天", "[主题]", "好", "天气", "难", "[对吧]"], 7: ["哪里", "[方向]", "去", "台", "见"], 11: ["谢谢"]}
        for region, answered, out_ in (("TW", stray, mended), (None, mainland, mainland)):
            with self.subTest(region=region):
                shutil.rmtree(self.cache, ignore_errors=True)
                out, sent, _ = self.run_units(lambda body, _: answer([answered[i] for i in asked_ids(body)]), units=THREE,
                                              tr="zh", region=region)
                self.assertEqual((out[0], len(sent)), ({str(i): g for i, g in out_.items()}, 1))
                [kept] = list(self.cache.iterdir())  # the model's own text: a replay mends it again
                self.assertEqual(json.loads(json.loads(kept.read_text())["choices"][0]["message"]["content"])["lines"],
                                 [answered[i] for i in (3, 7, 11)])

    # Supplied Chinese subtitles in traditional characters, without a region: their word glosses are asked for, judged
    # and mended in traditional (langs.translation with their lines), and the notes told in traditional, as Taiwan's

    # Made-up lines, "this country's economy grew fast", "learning languages makes us clever", "cars and phones are
    # everywhere", "they say there is no door here".
    HANT_LINES = ["這個國家的經濟發展得很快。", "學習語言讓我們變得聰明。", "車輛與電話隨處可見。", "他們說這裡沒有門。"]

    def test_traditional_subtitles_word_glosses_are_asked_for_judged_and_mended_in_traditional(self):
        self.assertIn(" as short as it can be (one to three words). Write the Chinese in traditional Chinese characters.\n",
                      self.prompt(JA, "zh", UNITS, lines=self.HANT_LINES))
        note = JA.noted(["か"])["か"]
        self.written["ja", "zh"] = {note: "[疑问] — 结束一个疑问句 (行くか, 会うか)"}
        self.assertIn("\n  か: [疑問] — 結束一個疑問句 (行くか, 会うか)\n", self.prompt(JA, "zh", UNITS, lines=self.HANT_LINES))
        traditional = {3: ["今天", "[主題]", "好", "天氣", "是", "[對吧]"], 7: ["哪裡", "[方向]", "去", "[禮貌]", "[疑問]"], 11: ["謝謝"]}
        simplified = {3: ["今天", "[主题]", "好", "天气", "是", "[对吧]"], 7: ["哪里", "[方向]", "去", "[礼貌]", "[疑问]"], 11: ["谢谢"]}
        out, sent, _ = self.run_units(lambda body, _: answer([simplified[i] for i in asked_ids(body)]), units=THREE,
                                      tr="zh", lines=self.HANT_LINES)
        self.assertEqual((len(sent), out[0], out[2]), (3, {}, 3))
        shutil.rmtree(self.cache)
        out, sent, _ = self.run_units(lambda body, _: answer([traditional[i] for i in asked_ids(body)]), units=THREE,
                                      tr="zh", lines=self.HANT_LINES)
        self.assertEqual((len(sent), out[0]), (1, {str(i): g for i, g in traditional.items()}))
        # a stray simplified character, 难 "hard", made traditional as a Taiwan gloss's is; 台 "stage" stays
        shutil.rmtree(self.cache)
        stray = {**traditional, 7: ["哪裡", "[方向]", "去", "台", "难"]}
        out, sent, _ = self.run_units(lambda body, _: answer([stray[i] for i in asked_ids(body)]), units=THREE,
                                      tr="zh", lines=self.HANT_LINES)
        self.assertEqual((len(sent), out[0]["7"]), (1, ["哪裡", "[方向]", "去", "台", "難"]))

    def test_a_cantonese_word_gloss_is_spelt_as_cantocaptions_writes_it_and_cached_as_answered(self):
        # 搵 "look for", 傾計 "chat", 唔駛 "no need" as the conventions spell them (han.cantonese_spellings)
        answered = {3: ["今日", "[話題]", "好", "天氣", "係", "[係咪]"], 7: ["邊度", "[方向]", "搵", "[禮貌]", "傾計"],
                    11: ["唔駛"]}
        spelt = {3: answered[3], 7: ["邊度", "[方向]", "揾", "[禮貌]", "傾偈"], 11: ["唔使"]}
        out, sent, _ = self.run_units(lambda body, _: answer([answered[i] for i in asked_ids(body)]), units=THREE,
                                      tr="yue")
        self.assertEqual((out[0], len(sent)), ({str(i): g for i, g in spelt.items()}, 1))
        [kept] = list(self.cache.iterdir())
        self.assertEqual(json.loads(json.loads(kept.read_text())["choices"][0]["message"]["content"])["lines"],
                         [answered[i] for i in (3, 7, 11)])

    def test_the_spellings_leave_every_label_the_notes_tell_as_told(self):
        # they run after the labels are mended (_mended), so a label must come out of them as it went in
        labels = {m for path in (Path(langs.__file__).parent / "noted").glob("*.json")
                  for m in re.findall(r"\[[^\[\]]+\]", path.read_text(encoding="utf-8"))}
        self.assertGreater(len(labels), 100)
        self.assertEqual([l for l in labels if langs.han.cantonese_spellings(l) != l], [])

    # A Cantonese film's lines glossed in written Chinese: a gloss that is the Cantonese word itself is no gloss.
    # Made-up lines, "I've eaten", "he's at home", "but I'm not going": 咗, 佢, 喺, 但係 and 唔 are written only in
    # Cantonese (yue.marked); 我 "I", 飯 "rice" and 去 "go" are written alike in both, and gloss as themselves.

    def test_no_change_the_prompts_of_other_language_pairs_are_as_they_were(self):
        # sha256 of each prompt before a Cantonese film's Chinese glosses were asked for in standard written Chinese
        # (2026-11-24): only that pair's wording changed
        was = {("ja", "en", None): "4ebd2dc4a7947c6969892e76e409e0180a74c7e176f1b328dd7dfcc660ce6eb2",
               ("zh", "en", None): "7914623a9d80a5663bd4c9bef1129b3dec2a231a9c3cd24233d60a8a6fc8d4b1",
               ("ja", "zh", None): "3c73d755eadb2eda30f679d0262fb87d941dff8c19462c81cb61986434c33d03",
               ("ja", "zh", "TW"): "d38bbc78d54a53354de445a6cedd3a4b915f784ff58479807bb475303318982d",
               ("zh", "de", None): "5813a3f7106dc083aa160d9bd1093cdd3685ea7a17857cc35ea494698bf2e332",
               ("yue", "en", None): "ad0f8db1f89ce547ce2711dab9fbbeeba6b214000e1bc2bfcdd42b13530cb0aa"}
        spoken = {"ja": (JA, UNITS), "zh": (ZH, ZH_UNITS), "yue": (YUE, YUE_UNITS)}
        for (code, tr, region), digest in was.items():
            with self.subTest(spoken=code, tr=tr, region=region):
                lang, units = spoken[code]
                prompt = self.prompt(lang, tr, units, region=region)
                self.assertEqual(hashlib.sha256(prompt.encode()).hexdigest(), digest)

    def test_a_cantonese_film_s_chinese_glosses_are_asked_for_in_standard_written_chinese(self):
        # The wording that left 1 of 12 batches copying where the committed prompt left 9 (work/another-world-cc/fix2/t1)
        opening = ("These are lines of a Cantonese film with their standard written Chinese translation, each split into "
                   "its Cantonese words. For people learning Cantonese, write a gloss of every word: what that word "
                   "means in this line, in standard written Chinese, as short as it can be (one to three words). Write "
                   "the standard written Chinese in {S}: 書面語, Chinese as it is written for Mandarin, not written "
                   "Cantonese.\n")
        rule = ("- A name is written as the translation writes it.\n- The lines are spoken Cantonese and the glosses "
                "standard written Chinese: a word only Cantonese writes is glossed with the written-Chinese word for "
                "it, never with itself ({E}); a word of grammar gets its role, as above.\nAnswer in JSON")
        hant, hans = "喺 → 在, 唔 → 不, 佢哋 → 他們, 冇 → 沒有", "喺 → 在, 唔 → 不, 佢哋 → 他们, 冇 → 没有"
        taiwan = langs.script_name(langs.translation("zh", region="TW"))
        for lines, region, script, examples in ((self.HANT_LINES, None, "traditional Chinese characters", hant),
                                                (None, None, "simplified Chinese characters", hans),
                                                (None, "TW", taiwan, hant)):
            with self.subTest(region=region, script=script[:11]):
                prompt = self.prompt(YUE, "zh", YUE_UNITS, region=region, lines=lines)
                self.assertTrue(prompt.startswith(opening.format(S=script)), prompt[:400])
                self.assertIn(rule.format(E=examples), prompt)
                self.assertNotIn(" Chinese translation", prompt.replace("written Chinese translation", ""))

    def yue_replies(self, *replies, region=None, lines=HANT_LINES):
        """run_units on YUE_FOUR glossed in Chinese, of a traditional track (`lines`) unless told otherwise, each
        request answered with the next of `replies` (glosses by unit id)."""
        replies = list(replies)

        def respond(body, _):
            glosses = replies.pop(0)
            return answer([glosses[i] for i in yue_ids(body)])
        return self.run_units(respond, units=YUE_FOUR, tr="zh", lang=YUE, region=region, lines=lines)

    def notes(self):
        """The trace notes wordgloss writes, as (kind, data), while the test runs."""
        notes = []
        self.enterContext(patch.object(wordgloss.trace, "note", lambda kind, **data: notes.append((kind, data))))
        return notes

    def test_an_answer_glossing_half_or_more_of_its_cantonese_words_as_themselves_is_asked_again(self):
        notes = self.notes()
        out, sent, _ = self.yue_replies(YUE_COPIED, YUE_GOOD)
        self.assertEqual(([b.get("seed") for b in sent], out[0]), ([None, 1], {str(i): g for i, g in YUE_GOOD.items()}))
        self.assertEqual(self.printed, ["  word glosses: asked again, 8 of 8 Cantonese words glossed as themselves"])
        self.assertEqual(notes, [("wordgloss.again", {
            "dir": None, "t0": None, "t1": None, "units": 4, "why": "copies",
            "text": "8 of 8 Cantonese words glossed as themselves", "seed": None})])
        [kept] = list(self.cache.iterdir())  # the answer taken; the copying one was never kept
        self.assertEqual(json.loads(json.loads(kept.read_text())["choices"][0]["message"]["content"])["lines"],
                         [YUE_GOOD[i] for i in (1, 2, 3, 4)])

    def test_the_notes_name_the_translation_s_directory_as_the_job_s_other_notes_do(self):
        notes, sent = self.notes(), []

        def respond(request):
            sent.append(1)
            return answer([YUE_COPIED[i] for i in yue_ids(json.loads(request.content))])
        client = httpx.AsyncClient
        with patch.object(wordgloss, "provider", return_value=("https://provider.invalid", "t")), \
                patch.object(wordgloss.httpx, "AsyncClient",
                             lambda **kw: client(transport=httpx.MockTransport(respond), **kw)):
            asyncio.run(wordgloss.gloss_units(YUE_FOUR, YUE, langs.translation("zh", lines=self.HANT_LINES),
                                              directory="subtitles-zh"))
        self.assertEqual([(kind, data["dir"]) for kind, data in notes],
                         [("wordgloss.again", "subtitles-zh")] * 2 + [("wordgloss.dropped", "subtitles-zh")])

    def test_an_answer_glossing_fewer_than_half_as_themselves_is_taken_as_it_came(self):
        # 咗 "(done)" and 唔 "not" copied: 2 of 8, as the answers the film's run took had them (42 of 3,038 words)
        two = {**YUE_GOOD, 1: ["我", "吃", "咗", "飯"], 3: ["但是", "我", "唔", "去"]}
        out, sent, _ = self.yue_replies(two)
        self.assertEqual((len(sent), out[0]["1"], self.printed), (1, ["我", "吃", "咗", "飯"], []))

    def test_an_answer_with_one_or_two_cantonese_words_is_not_judged_for_copies(self):
        # The reviewer's: "I ate" with 咗 copied, 1 of 1, and "he's at home" copied, 2 of 2: too few to judge
        # (JUDGED_COPIES), so taken at the first ask
        for units, glosses in (([YUE_FOUR[0]], {1: ["我", "吃", "咗", "饭"]}), ([YUE_FOUR[1]], {2: YUE_COPIED[2]})):
            with self.subTest(units=[u["id"] for u in units]):
                shutil.rmtree(self.cache, ignore_errors=True)
                self.assertLess(wordgloss._copies(YUE, langs.translation("zh"), units,
                                                  [glosses[u["id"]] for u in units])[1], wordgloss.JUDGED_COPIES)
                out, sent, _ = self.run_units(lambda body, _: answer([glosses[u["id"]] for u in units]), units=units,
                                              tr="zh", lang=YUE)
                self.assertEqual((len(sent), out[0]), (1, {str(u["id"]): glosses[u["id"]] for u in units}))

    def test_a_small_answer_copying_three_or_more_of_its_cantonese_words_is_asked_again(self):
        # "they have nothing to eat" with 佢哋, 冇 and 嘢 copied, 3 of 3, and "they ate something here" with all 5
        # copied: as small answers copying every such word did in the film's second run (3, 6, 7, 8 and 9 words)
        five = unit(5, "佢哋喺度食咗嘢", "他們在這裡吃了東西", ["佢哋", "喺度", "食", "咗", "嘢"])
        for units, copied, good in (([YUE_FOUR[3]], {4: ["佢哋", "冇", "嘢", "吃"]}, {4: YUE_GOOD[4]}),
                                    ([five], {5: ["佢哋", "喺度", "吃", "咗", "嘢"]},
                                     {5: ["他們", "在這裡", "吃", "[完成]", "東西"]})):
            with self.subTest(units=[u["id"] for u in units]):
                shutil.rmtree(self.cache, ignore_errors=True)
                replies = [copied, good]
                out, sent, _ = self.run_units(lambda body, _: answer([replies.pop(0)[u["id"]] for u in units]),
                                              units=units, tr="zh", lang=YUE, lines=self.HANT_LINES)
                self.assertEqual((len(sent), out[0]), (2, {str(u["id"]): good[u["id"]] for u in units}))

    def test_words_standard_chinese_writes_too_are_not_counted_as_copies(self):
        # 關係 "relation" and 係數 "coefficient" hold 係, and 嘛 and 咪 are Mandarin's too: glossed as themselves, they
        # are right; the Mandarin guard's predicate, yue.marked, still counts them (its decisions don't change)
        tr = langs.translation("zh")
        units = [unit(1, "", "", ["關係", "重大"]), unit(2, "", "", ["係", "嘛"]), unit(3, "", "", ["咪", "係數"])]
        self.assertEqual(wordgloss._copies(YUE, tr, units, [["关系", "重大"], ["是", "嘛"], ["咪", "系数"]]), (0, 1))
        self.assertTrue(all(langs.yue.marked(w) for w in ("關係", "嘛", "咪", "係數")))

    def test_three_copying_answers_keep_the_last_one_s_lines_that_do_not_copy_two_words_and_trace_the_rest(self):
        # The last answer copies 7 of 8: "I ate" copies 咗 alone, 1 of 1, too little to lose its line for; the other
        # three copy 2 or more, half or more of theirs, and get none. Asked again twice, so noted twice.
        last = {**YUE_COPIED, 1: ["我", "吃", "咗", "飯"]}
        notes = self.notes()
        out, sent, _ = self.yue_replies(YUE_COPIED, YUE_COPIED, last)
        self.assertEqual(([(yue_ids(b), b.get("seed")) for b in sent], out[0], out[2]),
                         ([([1, 2, 3, 4], None), ([1, 2, 3, 4], 1), ([1, 2, 3, 4], 2)], {"1": last[1]}, 3))
        self.assertEqual(self.printed, ["  word glosses: asked again, 8 of 8 Cantonese words glossed as themselves"] * 2
                         + ["  word glosses: none for 3 of 4 lines, glossing their Cantonese words as themselves 3 "
                            "times"])
        self.assertEqual([(kind, data["why"], data.get("seed"), data.get("dropped")) for kind, data in notes],
                         [("wordgloss.again", "copies", None, None), ("wordgloss.again", "copies", 1, None),
                          ("wordgloss.dropped", "copies", None, 3)])
        [kept] = list(self.cache.iterdir())  # the last answer, under its own request, as one in another script is
        self.assertEqual(json.loads(json.loads(kept.read_text())["choices"][0]["message"]["content"])["lines"],
                         [last[i] for i in (1, 2, 3, 4)])

    def test_a_last_answer_whose_lines_copy_one_word_each_but_seven_together_gets_none(self):
        # Seven lines of 咗 "(done)" alone (made up), each glossed 咗: no line copies two, the seven together do
        seven = [unit(20 + k, "咗" + "。" * k, "", ["咗"]) for k in range(7)]
        out, sent, _ = self.run_units(lambda body, _: answer([["咗"]] * 7), units=seven, tr="zh", lang=YUE)
        self.assertEqual((len(sent), out[0], out[2]), (3, {}, 7))
        self.assertEqual(self.printed[-1],
                         "  word glosses: none for 7 lines, glossing their Cantonese words as themselves 3 times")

    def test_a_last_answer_in_another_script_loses_its_copying_lines_too(self):
        # The reviewer's: asked in traditional, three lines answered in simplified ("this country's economy grows", 6
        # characters only simplified writes, as every gloss), and "he's at home" copied, 佢 and 喺 (2 of 2): the
        # answer is rejected for its script, and the copying line, in no other script, is dropped too
        simplified = {i: ["这个国家经济发展"] * len(gs) for i, gs in YUE_GOOD.items()}
        last = {**simplified, 2: YUE_COPIED[2]}
        notes = self.notes()
        out, sent, _ = self.yue_replies(simplified, simplified, last)
        self.assertEqual((len(sent), out[0], out[2]), (3, {}, 4))
        kind, data = notes[-1]
        self.assertEqual((kind, data["why"], data["dropped"], data["lines"]),
                         ("wordgloss.dropped", "script", 4, ["script", "copies"]))
        self.assertEqual(self.printed[-1], "  word glosses: none for 4 of 4 lines, in another script and glossing "
                                           "their Cantonese words as themselves 3 times")

    def test_a_last_copying_answer_loses_its_lines_in_another_script_too(self):
        # Asked in traditional, the copying answer's one glossed line came simplified ("this country's economy
        # grows", 6 characters only simplified writes, as every gloss): it is dropped as well, as the last answer
        # rejected for copies is taken (_kept)
        tr = langs.translation("zh", region="TW")
        lines = [["这个国家经济发展"] * 4, YUE_COPIED[2], YUE_COPIED[3], YUE_COPIED[4]]
        self.assertEqual(wordgloss._copying(YUE, tr, YUE_FOUR, lines), "7 of 8 Cantonese words glossed as themselves")
        self.assertEqual(wordgloss._kept(YUE, tr, YUE_FOUR, lines), ([None] * 4, ["script", "copies"]))
        good = [YUE_GOOD[1], YUE_COPIED[2], YUE_COPIED[3], YUE_COPIED[4]]
        self.assertEqual(wordgloss._kept(YUE, tr, YUE_FOUR, good), ([YUE_GOOD[1], None, None, None], ["copies"]))

    def test_copies_are_judged_in_a_taiwan_gloss_and_in_either_script(self):
        simplified = lambda glosses: {i: [langs.han.to_hans(g) for g in gs] for i, gs in glosses.items()}  # 但係 as 但系
        for region, copied, good, lines in (("TW", YUE_COPIED, YUE_GOOD, None),
                                            (None, simplified(YUE_COPIED), simplified(YUE_GOOD), None)):
            with self.subTest(region=region):
                shutil.rmtree(self.cache, ignore_errors=True)
                out, sent, _ = self.yue_replies(copied, good, region=region, lines=lines)
                self.assertEqual((len(sent), out[0]["4"]), (2, good[4]))

    def test_no_change_japanese_kanji_glossed_as_themselves_into_chinese_are_not_judged(self):
        # A word both write (天気 "weather"); passes before and after the copy check was made
        kanji = {3: ["今日", "[主题]", "好", "天気", "是", "[吧]"], 7: ["哪里", "[方向]", "去", "[礼貌]", "[疑问]"]}
        _, sent, _ = self.run_units(lambda body, _: answer([kanji[i] for i in asked_ids(body)]), tr="zh")
        self.assertEqual(len(sent), 1)

    def test_an_answer_in_another_script_and_one_copying_are_told_apart(self):
        # "this country's economy grows", 6 characters only simplified writes, as every gloss
        simplified = {i: ["这个国家经济发展"] * len(gs) for i, gs in YUE_GOOD.items()}
        notes = self.notes()
        out, sent, _ = self.yue_replies(simplified, YUE_COPIED, YUE_GOOD)
        self.assertEqual((len(sent), out[0]), (3, {str(i): g for i, g in YUE_GOOD.items()}))
        self.assertEqual([data["why"] for _, data in notes], ["script", "copies"])
        self.assertTrue(self.printed[0].startswith("  word glosses: asked again, the lines are mostly in simplified"))
        self.assertEqual(self.printed[1], "  word glosses: asked again, 8 of 8 Cantonese words glossed as themselves")

    def test_three_answers_in_another_script_are_three_requests_and_never_halved(self):
        out, sent, _ = self.run_units(lambda body, _: answer([SHORT_LATIN[i] for i in asked_ids(body)]), tr="sr")
        self.assertEqual([(asked_ids(b), b.get("seed")) for b in sent], [([3, 7], None), ([3, 7], 1), ([3, 7], 2)])
        self.assertEqual((out[0], out[2]), ({}, 2))

    def test_a_line_in_another_script_costs_only_its_own_glosses(self):
        kana = ["どこ", "[to]", "いく", "ます", "か"]  # copied the spoken words' kana
        out, sent, _ = self.run_units(lambda body, _: answer([kana if i == 7 else GOOD[i] for i in asked_ids(body)]),
                                      units=THREE)
        self.assertEqual([(asked_ids(b), b.get("seed")) for b in sent],
                         [([3, 7, 11], None), ([3, 7, 11], 1), ([3, 7, 11], 2)])
        self.assertEqual((out[0], out[2]), ({"3": GOOD[3], "11": GOOD[11]}, 1))
        [kept] = list(self.cache.iterdir())  # the answer taken in part, under the last seed's request
        self.assertEqual(json.loads(kept.read_text())["choices"][0]["message"]["content"],
                         json.dumps({"lines": [GOOD[3], kana, GOOD[11]]}, ensure_ascii=False))

    def test_a_batch_in_latin_letters_for_a_language_with_its_own_script_gets_none(self):
        # Each line alone is too short for wrong_script to judge its letters (JUDGED); together they are mostly Latin.
        for i in (3, 7):
            self.assertIsNone(langs.wrong_script("sr", [" ".join(SHORT_LATIN[i])]))
        self.assertIsNotNone(langs.wrong_script("sr", [" ".join(SHORT_LATIN[i]) for i in (3, 7)]))
        out, sent, _ = self.run_units(lambda body, _: answer([SHORT_LATIN[i] for i in asked_ids(body)]), tr="sr")
        self.assertEqual((out, len(sent)), (({}, 0.003, 2), 3))


if __name__ == "__main__":
    unittest.main()
