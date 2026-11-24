"""A gloss is written in its language's script: the prompt names it, and an answer in another script is asked for
again, never cached, and fails the gloss if it keeps coming. A gloss asked for in Cantonese is also checked to be
Cantonese, not written Chinese: asked again the same way, but the last answer is kept when the tries run out."""
import asyncio
import contextlib
import copy
import io
import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

import pysubs2

from learnsubs import credentials, gloss, langs, trace
from learnsubs.text import Cue

LANG = langs.get("en")
# What deepseek-v4-flash answered on 2026-11-10 (work/gloss-script): Serbian in Latin letters every time, Georgian in
# Russian once of two identical requests, and a Chinese line that is only a name left in Latin.
SERBIAN_LATIN = ["Rekao sam ti da se ne vraćaš ovde.", "O čemu pričaš? Nikad nisam to rekao.", "Motoko, gde je Batou?"]
SERBIAN = ["Рекао сам ти да се не враћаш овде.", "О чему причаш? Никад нисам то рекао.", "Мотоко, где је Батоу?"]
GEORGIAN_AS_RUSSIAN = ["მე сказал тебе не приходить назад сюда.", "О чем ты говоришь? Я никогда не сказал это.", "Батоу!"]
GEORGIAN = ["მე გითხარი, რომ აქ არ დაბრუნებულიყავი.", "ბატოუ!", "ბატონი არამაკი მუშაობს NASA-ში."]
CHINESE = ["我告诉过你不要回到这里。", "Batou！", "Aramaki先生为NASA工作。", "第九课昨天在东京。"]
# Batches deepseek-v4-flash answered in traditional characters for a simplified gloss (zh), in round 2026-11-18, with
# the other lines of each the same: alicesteve-s01e02-en's subtitles at 10:28-12:34 ("Are you nervous?", "Yeah.
# Terrified.", "He looks like my dad.", "- Hiya. - Darling!", "There's wine in the fridge.", "Do you want some?", "No,
# thank you.", "Do, do you want some wine?"), its transcript at 20:44-22:02 with Taiwan's titles for films ("La La Land
# thought it had won, but it was actually Moonlight. Oh,", "Moonlight is a classic.", "Steve walked out halfway, said
# it felt like a student film.", "I didn't walk out halfway. I love Moonlight. I was crying."), and
# alicesteve-s01e01-en's transcript ("According to her, her words, not mine.", "He said I'm too emotional.", "I was
# mostly just thinking about the dress and my hair.", "I can't believe you're still single.", "Thanks.").
TRADITIONAL_SUBTITLES = ["你緊張嗎？", "是啊。嚇壞了。", "他看起來像我爸。", "- 嗨呀。 - 親愛的！", "冰箱裡有酒。", "你想要一些嗎？",
                         "不，謝謝。", "你、你想要一些酒嗎？"]
TRADITIONAL_TRANSCRIPT = ["《樂來越愛你》以為自己得獎了，但實際上是《月光下的藍色男孩》。哦，", "《月光下的藍色男孩》是經典。",
                          "史提夫中途離場，說它感覺像學生電影。", "我沒有中途離場。我愛《月光下的藍色男孩》。我當時在哭。"]
TRADITIONAL_E01 = ["根據她說的，她的原話，不是我的。", "他說我太情緒化了。", "我主要只是在想婚紗和髮型。", "我真不敢相信你還是單身。", "謝謝。"]
# And lines of the same film's gloss in simplified characters, as asked ("Not yet, not here yet, Mum.", "Thanks, Gran.
# Lovely to see you.", "- I'll get him. - He knows how to get here.", "No, you're right. It's definitely a trap.", "Do
# you think Daniel will punch me?", "Oh, it's Steve.")
SIMPLIFIED = ["还没，还没到，妈。", "谢谢，奶奶。很高兴见到你。", "——我去接他。——他知道怎么来这儿。", "不，你说得对。这绝对是个陷阱。",
              "你觉得丹尼尔会揍我吗？", "哦，是史蒂夫。"]
# The Last Dance, 550-850 s: the film's written-Chinese subtitles, and what the speakers said, as Qwen wrote it
# ("to earn others' respect", "you must first respect yourself!", "why the outburst?", "the brat won't shape up, don't
# ask", "how was that kid yesterday?", "I don't think he'll last long", "don't ever use the word 'partner'", "you're my
# only partner in this life")
WRITTEN = ["想要得到別人尊重", "就必須先尊重自己！", "為什麼大發雷霆了？", "臭小子不長進，別提了", "昨天那小子怎樣？",
           "我覺得他幹不了多久", "千萬別用「搭檔」這個詞", "我這輩子只有你一個搭檔"]
# ("we want people's respect,", "first you have to respect yourself,", "the brat's no good,", "how's that young guy
# today?", "don't ever use the word 'partner'!", "you're my only partner in this life", "so could you help bring him
# along?", "I'd say he won't last long": two lines of Qwen's, run together)
SPOKEN = ["我哋要人尊重啊，", "首先都要尊重自己先得㗎，", "衰仔唔生事，", "今日嗰靚仔點啊？", "千祈唔好嚟拍檔呢個字啊！",
          "我今生今世淨係得你係拍檔嘅啫～", "咁你幫手逗下人得唔得啊？", "我話覺得佢唔住得耐嘅。"]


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

    def test_a_chinese_batch_in_the_other_of_its_two_scripts_fails(self):
        for lines, n in ((TRADITIONAL_SUBTITLES, 13), (TRADITIONAL_TRANSCRIPT, 23), (TRADITIONAL_E01, 11)):
            with self.subTest(lines=lines[0]):
                why = langs.wrong_script("zh", lines)
                self.assertEqual(why, "the lines are mostly in traditional Chinese characters, not simplified Chinese "
                                      f"characters ({n} characters written only in traditional, 0 only in simplified)")
                self.assertFalse(set(why) & set("".join(lines)) - set(" (),0123456789"))  # no text of theirs
        self.assertEqual(langs.wrong_script("yue", SIMPLIFIED), "the lines are mostly in simplified Chinese characters, "
                         "not traditional Chinese characters (22 characters written only in simplified, 0 only in traditional)")

    def test_a_chinese_batch_in_its_own_script_passes_with_a_name_in_the_other(self):
        # A film's title as Taiwan writes it (樂來越愛你 La La Land: 3 traditional-only characters) in a simplified
        # batch is a name, not the batch's script.
        for code, lines in (("zh", SIMPLIFIED), ("zh", SIMPLIFIED + TRADITIONAL_TRANSCRIPT[:1]), ("zh", CHINESE),
                            ("yue", TRADITIONAL_SUBTITLES), ("yue", TRADITIONAL_TRANSCRIPT + ["哦，是史蒂夫。"])):
            with self.subTest(code=code, lines=lines[-1]):
                self.assertIsNone(langs.wrong_script(code, lines))

    def test_a_few_chinese_characters_are_too_few_to_judge_their_script(self):
        # "No, thank you.", "There's wine in the fridge.", La La Land: fewer than JUDGED characters.
        for lines in (["不，謝謝。"], ["冰箱裡有酒。"], ["《樂來越愛你》"]):
            with self.subTest(lines=lines):
                self.assertIsNone(langs.wrong_script("zh", lines))

    def test_only_characters_one_script_writes_and_the_other_doesn_t_are_counted(self):
        only = langs.HAN_ONLY
        self.assertEqual(set(only), {"Hans", "Hant"})
        self.assertFalse(only["Hans"] & only["Hant"])
        # Written alike in both (着 and 真 are standard in both; 台, 只, 干, 里 and 才 also stand for another
        # traditional character), or Hong Kong's traditional form (温, 户).
        for c in "你不是着著真台只干里才温户么":
            with self.subTest(c=c):
                self.assertNotIn(c, only["Hans"] | only["Hant"])
        self.assertLessEqual(set("们这说谢还觉经"), only["Hans"])
        self.assertLessEqual(set("們這說謝還覺經裡後眞爲"), only["Hant"])

    def test_the_builder_counts_a_character_for_the_script_only_its_table_writes(self):
        # Four tables in OpenCC's text format: 们 (we) is only simplified and 們 only traditional; 着 and 著 (the
        # particle) are each given as their own form too, so they count for neither.
        from learnsubs import han_scripts
        with tempfile.TemporaryDirectory() as where:
            for name, rows in (("STCharacters", "们\t們\n着\t著 着\n"), ("TSCharacters", "# a comment\n們\t们\n著\t着 著\n"),
                               ("TWVariants", ""), ("HKVariants", "")):
                (Path(where) / f"{name}.txt").write_text(rows, encoding="utf-8")
            self.assertEqual(han_scripts.build(Path(where))["only"], {"Hans": "们", "Hant": "們"})

    def test_the_table_names_the_opencc_release_it_was_built_from(self):
        # ATTRIBUTIONS.md names the release by this field; it is the release uv.lock pins (test_han.Package).
        from learnsubs import han_scripts
        self.assertIn("1.4.2", json.loads(han_scripts.OUT.read_text())["source"])

    def test_the_builder_needs_the_tables_path(self):
        # The package installs its dictionaries compiled, so there is no installed copy of the text tables to fall
        # back on: with no path the builder stops with its usage and writes nothing.
        from learnsubs import han_scripts
        before = han_scripts.OUT.read_bytes()
        run = subprocess.run([sys.executable, "-m", "learnsubs.han_scripts"], capture_output=True, text=True,
                             cwd=Path(__file__).parents[1])
        self.assertNotEqual(run.returncode, 0)
        self.assertIn("usage: python -m learnsubs.han_scripts path/to/OpenCC/data/dictionary", run.stderr)
        self.assertEqual(han_scripts.OUT.read_bytes(), before)

    def test_every_language_s_script_has_a_name_and_its_unicode_scripts(self):
        for code, entry in langs.REGISTRY.items():
            with self.subTest(code=code):
                script = langs.SCRIPTS[entry["script"]]
                self.assertRegex(script["name"], r"script|characters|Hangul")
                self.assertTrue(script["unicode"])
                self.assertEqual(langs.script_name(langs.translation(code)), script["name"])

    def test_a_region_of_a_language_is_asked_for_in_its_script_and_its_words(self):
        tw, zh = langs.translation("zh", region="TW"), langs.translation("zh")
        self.assertEqual((tw.code, tw.name, tw.region, tw.script), ("zh", "Chinese", "TW", "Hant"))
        self.assertEqual((zh.region, zh.script), (None, "Hans"))
        self.assertEqual(langs.script_name(tw), "traditional Chinese characters, with the words used in Taiwan, and every "
                         "person's name written in Chinese characters as Taiwan transliterates it, never in Latin letters")
        self.assertEqual(langs.script_name(zh), "simplified Chinese characters")
        self.assertEqual(langs.script_name(langs.translation("sr")), "Cyrillic script")

    def test_a_supplied_translation_is_in_the_script_its_lines_are_in(self):
        # Made-up lines, "this country's economy grew fast", "learning languages makes us clever", "cars and phones are
        # everywhere", "they say there is no door here": 27 characters only traditional writes.
        traditional = ["這個國家的經濟發展得很快。", "學習語言讓我們變得聰明。", "車輛與電話隨處可見。", "他們說這裡沒有門。"]
        simplified = [langs.han.to_hans(line) for line in traditional]
        # A supplied Cantonese track keeps Cantonese's own script, traditional, whatever its lines: its notes are told
        # and its glosses spelt in traditional (wordgloss._told, han.cantonese_spellings), and its layer stores them
        # converted to the script it finds (layers._han_script).
        for code, lines, script in (("zh", traditional, "Hant"), ("zh", simplified, "Hans"), ("zh", ["你好"], "Hans"),
                                    ("yue", simplified, "Hant"), ("yue", ["你好"], "Hant"), ("de", ["Guten Tag"], "Latn")):
            with self.subTest(code=code, lines=lines[0]):
                tr = langs.translation(code, lines=lines)
                self.assertEqual((tr.code, tr.region, tr.script), (code, None, script))
                if script == langs.REGISTRY[code]["script"]:  # lines in its own script: as without them
                    self.assertEqual(tr, langs.translation(code))
        self.assertIsNone(langs.translation("und", allow_und=True, lines=traditional).script)
        self.assertEqual(langs.script_name(langs.translation("zh", lines=traditional)), "traditional Chinese characters")

    def test_a_region_a_language_does_not_have_is_refused(self):
        for code, region in (("de", "TW"), ("zh", "HK"), ("zh", ""), ("yue", "TW")):
            with self.subTest(code=code, region=region):
                with self.assertRaises(ValueError):
                    langs.translation(code, region=region)
        with self.assertRaises(ValueError):
            langs.translation("und", region="TW", allow_und=True)

    def test_lines_are_judged_against_the_script_given_in_place_of_their_language_s(self):
        self.assertIsNone(langs.wrong_script("zh", TRADITIONAL_SUBTITLES, "Hant"))
        self.assertEqual(langs.wrong_script("zh", SIMPLIFIED, "Hant"), langs.wrong_script("yue", SIMPLIFIED))


class VarietyTest(unittest.TestCase):
    def test_written_chinese_is_not_cantonese(self):
        self.assertEqual(langs.judge_variety("yue", WRITTEN)[1], "cantonesedetect labels the lines swc, not cantonese")
        self.assertIsNone(langs.judge_variety("yue", SPOKEN)[1])
        self.assertEqual(langs.judge_variety("zh", WRITTEN), (None, None))   # no other language is checked
        self.assertEqual(langs.judge_variety("en", ["Hello."]), (None, None))

    def test_a_batch_with_no_marker_of_either_variety_passes(self):
        # Qwen's 好。 "OK." and 多謝。 "thanks." are neutral: cantonese alone failed 41 of its 109 lines one at a time.
        for lines in (["好。"], ["多謝。"], ["好。", "多謝。"]):
            with self.subTest(lines=lines):
                self.assertEqual(langs.judge_variety("yue", lines), ("neutral", None))
        # So is a short line of written Chinese with no telling word: 我不知道。 "I don't know." (Cantonese 我唔知。).
        self.assertEqual(langs.judge_variety("yue", ["我不知道。"]), ("neutral", None))
        self.assertEqual(langs.judge_variety("yue", ["我唔知。"]), ("cantonese", None))
        self.assertEqual(langs.judge_variety("yue", WRITTEN), ("swc", "cantonesedetect labels the lines swc, not cantonese"))
        self.assertEqual(langs.judge_variety("zh", WRITTEN), (None, None))

    def test_a_mixed_batch_fails(self):
        # Two of Qwen's lines ("yes, it's the knife. Er,", "it's all a show anyway."): 係啊 "yes" is Cantonese, the
        # detector reads 靠把刀 "relying on the knife" as written Chinese. Not a real failure, but one it keeps
        # failing: the last answer is kept.
        self.assertEqual(langs.judge_variety("yue", ["係啊，靠把刀。誒，", "總之都係show嚟嘅啫嘛。"]),
                         ("mixed", "cantonesedetect labels the lines mixed, not cantonese"))


def key(request):
    """The name gloss_batch caches an answer under, for the request it was the answer to."""
    return gloss.hashlib.sha256(json.dumps(request, sort_keys=True).encode()).hexdigest()


def answer(lines, cost=0.001):
    body = {"choices": [{"message": {"content": json.dumps({"lines": lines}, ensure_ascii=False)}}], "usage": {"cost": cost}}
    return SimpleNamespace(status_code=200, json=lambda: body, text="")


class GlossScriptTest(unittest.TestCase):
    def batch(self, target, *answers, cues=3, region=None, cache=None, source=LANG, texts=None):
        """gloss_batch of `source` lines (`texts`, or "line 0", "line 1"...) into `target` (of `region`) with the
        provider giving `answers` in turn: what it returned or raised, each cost reported, the requests sent, what was
        cached, and what it printed. The cache is a new one, or the directory `cache`; self.keys is what the cached
        answers are named."""
        spent, calls, printed = [], [], []

        class Client:
            async def post(self, url, json):
                calls.append(copy.deepcopy(json))  # the request as sent: gloss_batch changes it for the next
                return answers[len(calls) - 1]

        with tempfile.TemporaryDirectory() as temp, patch.object(gloss, "CACHE", Path(cache or temp)), \
                patch("asyncio.sleep", AsyncMock()), patch("builtins.print", lambda *a, **k: printed.append(" ".join(map(str, a)))):
            try:
                tr = langs.translation(target, region=region)
                lines = texts or [f"line {i}" for i in range(cues)]
                out = asyncio.run(gloss.gloss_batch(Client(), asyncio.Semaphore(1), source, tr, [],
                                                    [Cue(i, i + 1, t) for i, t in enumerate(lines)], gloss.Tally(spent.append)))
            except RuntimeError as e:
                out = e
            files = sorted(Path(cache or temp).iterdir())
            cached = [json.loads(p.read_text())["choices"][0]["message"]["content"] for p in files]
            self.keys = [p.stem for p in files]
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

    def test_a_simplified_gloss_answered_in_traditional_is_asked_for_again(self):
        out, spent, calls, cached, printed = self.batch("zh", answer(TRADITIONAL_SUBTITLES), answer(SIMPLIFIED[:3] + SIMPLIFIED[:5]),
                                                        cues=len(TRADITIONAL_SUBTITLES))
        self.assertEqual(out, SIMPLIFIED[:3] + SIMPLIFIED[:5])
        self.assertEqual((len(calls), len(spent), len(cached)), (2, 2, 1))
        self.assertEqual(printed, ["  gloss: asked again, the lines are mostly in traditional Chinese characters, not "
                                   "simplified Chinese characters (13 characters written only in traditional, 0 only in simplified)"])

    def test_the_prompt_of_a_taiwan_gloss_names_its_script_and_its_words(self):
        _, _, calls, _, _ = self.batch("zh", answer(["x", "y", "z"]), region="TW")
        self.assertIn(" as Chinese writes them. Write the Chinese in traditional Chinese characters, with the words used "
                      "in Taiwan, and every person's name written in Chinese characters as Taiwan transliterates it, never "
                      "in Latin letters.\n", calls[0]["messages"][0]["content"])

    def test_a_taiwan_gloss_answered_in_simplified_is_asked_for_again(self):
        traditional = TRADITIONAL_TRANSCRIPT + TRADITIONAL_E01[:2]
        out, spent, calls, cached, printed = self.batch("zh", answer(SIMPLIFIED), answer(traditional), cues=len(SIMPLIFIED),
                                                        region="TW")
        self.assertEqual(out, traditional)
        self.assertEqual((len(calls), len(spent), len(cached)), (2, 2, 1))
        self.assertEqual(printed, ["  gloss: asked again, the lines are mostly in simplified Chinese characters, not "
                                   "traditional Chinese characters (22 characters written only in simplified, 0 only in traditional)"])

    def test_offline_a_cached_answer_in_the_wrong_script_is_one_request_not_sent(self):
        # What an offline run of a film whose cache kept such an answer finds (one cached before the check knew the
        # script): the run that pays asks again once, with the next seed, and nothing says it was asked 4 times.
        cues = [Cue(i, i + 1, f"line {i}") for i in range(len(TRADITIONAL_E01))]
        tr, sent = langs.translation("zh"), []

        class Client:
            async def post(self, url, json):
                sent.append(json)
                raise AssertionError("offline: nothing is sent")

        with tempfile.TemporaryDirectory() as temp, patch.object(gloss, "CACHE", Path(temp)), \
                patch("builtins.print", lambda *a, **k: None):
            _, _, calls, _, _ = self.batch("zh", *[answer(TRADITIONAL_E01)] * 4, cues=len(cues))  # the request it was cached under
            key = gloss.hashlib.sha256(json.dumps(calls[0], sort_keys=True).encode()).hexdigest()
            (Path(temp) / f"{key}.json").write_text(json.dumps(answer(TRADITIONAL_E01).json()))
            with credentials.offline() as unsent:
                with self.assertRaises(credentials.Offline) as raised:
                    asyncio.run(gloss.gloss_batch(Client(), asyncio.Semaphore(1), LANG, tr, [], cues, gloss.Tally()))
        self.assertEqual((unsent, raised.exception.count, sent), ({"gloss": 1}, 1, []))

    def test_a_miscounted_answer_is_still_split_into_smaller_batches(self):
        out, _, calls, _, _ = self.batch("sr", *[answer(SERBIAN[:2])] * 4, answer(SERBIAN[:1]), answer(SERBIAN[1:]))
        self.assertEqual(out, SERBIAN)
        self.assertEqual(len(calls), 6)

    def test_a_cantonese_gloss_in_written_chinese_is_asked_for_again(self):
        out, spent, calls, cached, printed = self.batch("yue", answer(WRITTEN), answer(SPOKEN), cues=len(SPOKEN))
        self.assertEqual(out, SPOKEN)
        self.assertEqual((len(calls), len(spent)), (2, 2))
        self.assertEqual(self.keys, [key(calls[1])])  # the second answer, under its own request
        self.assertEqual(printed, ["  gloss: asked again, cantonesedetect labels the lines swc, not cantonese"])

    def test_the_last_answer_that_passed_the_script_check_is_kept(self):
        with tempfile.TemporaryDirectory() as where, trace.recording(Path(where)):
            out, spent, calls, cached, printed = self.batch("yue", *[answer(WRITTEN)] * 4, cues=len(SPOKEN))
            notes = [json.loads(line) for line in (Path(where) / "trace.jsonl").read_text().splitlines()]
        self.assertEqual(out, WRITTEN)  # not a RuntimeError: the detector errs on short lines, and a gloss shouldn't fail on it
        self.assertEqual((len(calls), len(spent)), (4, 4))
        self.assertEqual(calls[3]["seed"], 3)
        self.assertEqual(self.keys, [key(calls[3])])  # under the batch's last request, so an offline replay finds it
        self.assertEqual([n["kind"] for n in notes], ["gloss.variety"])
        self.assertEqual({k: v for k, v in notes[0].items() if k != "at"},
                         {"kind": "gloss.variety", "t0": 0, "t1": len(SPOKEN), "lines": len(SPOKEN), "label": "swc", "tries": 4})
        self.assertEqual(printed, ["  gloss: asked again, cantonesedetect labels the lines swc, not cantonese"] * 4
                         + ["  gloss: kept, cantonesedetect labels the lines swc, not cantonese, 4 times"])
        self.assertFalse(set("".join(printed) + json.dumps(notes, ensure_ascii=False)) & set("".join(WRITTEN)))  # no text of theirs

    def test_an_answer_in_the_wrong_script_after_one_kept_does_not_fail_the_gloss(self):
        second = WRITTEN[1:] + WRITTEN[:1]  # another answer in written Chinese, to tell the two apart
        out, _, calls, _, printed = self.batch("yue", answer(WRITTEN), answer(second), answer(SIMPLIFIED[:3] + SIMPLIFIED[:5]),
                                               answer(SIMPLIFIED[:3] + SIMPLIFIED[:5]), cues=len(SPOKEN))
        self.assertEqual(out, second)  # the last that passed the script check
        self.assertEqual(len(calls), 4)
        self.assertEqual(self.keys, [key(calls[3])])
        self.assertEqual(printed[-1], "  gloss: kept, cantonesedetect labels the lines swc, not cantonese, 4 times")

    def test_offline_the_kept_answer_is_found_and_nothing_is_counted(self):
        with tempfile.TemporaryDirectory() as cache:
            paid = self.batch("yue", *[answer(WRITTEN)] * 4, cues=len(SPOKEN), cache=cache)[0]
            with credentials.offline() as unsent:
                out, spent, calls, _, _ = self.batch("yue", cues=len(SPOKEN), cache=cache)
        self.assertEqual((paid, out), (WRITTEN, WRITTEN))
        self.assertEqual((unsent, spent, calls), ({}, [], []))

    def test_offline_an_older_cached_answer_that_isnt_cantonese_is_a_request_not_sent(self):
        # As 4a's code cached it: under the batch's first request, the first answer in traditional characters.
        first = self.batch("yue", answer(SPOKEN), cues=len(SPOKEN))[2][0]
        with tempfile.TemporaryDirectory() as cache:
            (Path(cache) / f"{key(first)}.json").write_text(json.dumps(answer(WRITTEN).json()))
            with credentials.offline() as unsent:
                out, spent, calls, _, _ = self.batch("yue", cues=len(SPOKEN), cache=cache)
        self.assertIsInstance(out, credentials.Offline)
        self.assertEqual((unsent, out.count, spent, calls), ({"gloss": 1}, 1, [], []))

    def test_a_paying_run_asks_again_for_an_older_cached_answer_that_isnt_cantonese(self):
        first = self.batch("yue", answer(SPOKEN), cues=len(SPOKEN))[2][0]
        with tempfile.TemporaryDirectory() as cache:
            (Path(cache) / f"{key(first)}.json").write_text(json.dumps(answer(WRITTEN).json()))
            out, spent, calls, _, _ = self.batch("yue", answer(SPOKEN), cues=len(SPOKEN), cache=cache)
        self.assertEqual(out, SPOKEN)
        self.assertEqual((len(calls), calls[0]["seed"], len(spent)), (1, 1, 1))

    def test_a_paying_rerun_of_a_kept_batch_sends_nothing(self):
        # With the cache the first run left (the debugger's, kept between runs): the kept answer is under the batch's
        # last request, and the run asks for none of those before it, which the first run couldn't use.
        simplified = SIMPLIFIED[:3] + SIMPLIFIED[:5]
        for name, answers, kept in (("written Chinese 4 times", [WRITTEN] * 4, WRITTEN),
                                    ("wrong script, then written Chinese", [simplified] + [WRITTEN] * 3, WRITTEN),
                                    ("written Chinese, then the wrong script", [WRITTEN] + [simplified] * 3, WRITTEN)):
            with self.subTest(name), tempfile.TemporaryDirectory() as cache:
                first = self.batch("yue", *map(answer, answers), cues=len(SPOKEN), cache=cache)
                again = self.batch("yue", *[answer(SPOKEN)] * 4, cues=len(SPOKEN), cache=cache)
                self.assertEqual((first[0], len(first[2])), (kept, 4))
                self.assertEqual((again[0], again[1], again[2]), (kept, [], []))

    def test_a_paying_rerun_and_an_offline_replay_of_the_same_cache_agree(self):
        # The same lines, and the replay counts as unsent what the paying run sends: none.
        for name, answers in (("Cantonese the first time", [SPOKEN]), ("written Chinese, then Cantonese", [WRITTEN, SPOKEN]),
                              ("written Chinese 4 times", [WRITTEN] * 4)):
            with self.subTest(name), tempfile.TemporaryDirectory() as cache, tempfile.TemporaryDirectory() as copy_:
                self.batch("yue", *map(answer, answers), cues=len(SPOKEN), cache=cache)
                for p in Path(cache).iterdir():
                    (Path(copy_) / p.name).write_bytes(p.read_bytes())
                out, _, calls, _, _ = self.batch("yue", *[answer(SPOKEN)] * 4, cues=len(SPOKEN), cache=cache)
                with credentials.offline() as unsent:
                    replayed = self.batch("yue", cues=len(SPOKEN), cache=copy_)[0]
                self.assertEqual(replayed, out)
                self.assertEqual(answers[-1], out)
                self.assertEqual((len(calls), sum(unsent.values())), (0, 0))

    def test_other_languages_are_not_checked(self):
        # A Taiwan gloss is traditional characters, as WRITTEN is, and written Chinese is what it should be.
        out, _, calls, _, printed = self.batch("zh", answer(WRITTEN), cues=len(WRITTEN), region="TW")
        self.assertEqual((out, len(calls), printed), (WRITTEN, 1, []))

    def test_other_languages_send_and_cache_what_they_did_before_the_check(self):
        # The requests each batch sends and where its answer is cached, as at 54b48417, before the variety check: the
        # same, so the caches still answer and no batch costs more. To recompute: `git worktree add <dir> 54b48417`,
        # copy this file's WRITTEN, its `key` helper (that file has none) and these four cases into that tree's
        # tests/test_gloss_script.py, and print [key(c)[:16] for c in calls] for each (the class's batch helper there
        # has no `cache` and no self.keys). Taiwan's is its request with the phrase as it now is (zh.regions.TW.ask,
        # which has since asked for people's names in characters): with the phrase 54b48417 had, it was 15b3612d9c9d5ebd.
        for name, target, region, answers, cues, sent, under in (
                ("en", "en", None, [answer(["I told you.", "Batou!", "Hello."])], 3, ["a23bfc2b54cf3c0c"], 0),
                ("zh, wrong script then right", "zh", None, [answer(TRADITIONAL_SUBTITLES), answer(SIMPLIFIED[:3] + SIMPLIFIED[:5])],
                 8, ["b5d286a2fa91f6ba", "f0117c80c1e562a2"], 1),
                ("zh, Taiwan", "zh", "TW", [answer(WRITTEN)], 8, ["ecd6280dc46c65f4"], 0),
                ("zh, wrong script 4 times", "zh", None, [answer(WRITTEN)] * 4, 8,
                 ["b5d286a2fa91f6ba", "f0117c80c1e562a2", "5492f4187e0ce294", "eb7a23366b9e7be0"], None)):
            with self.subTest(name):
                out, _, calls, _, _ = self.batch(target, *answers, cues=cues, region=region)
                self.assertEqual([key(c)[:16] for c in calls], sent)
                self.assertEqual(self.keys, [] if under is None else [key(calls[under])])
                self.assertIsInstance(out, RuntimeError if under is None else list)


# An English gloss of Another World's CantoCaptions lines (work/another-world-cc, aw30) with the rare particles 𡁜 and 𠸏
# copied into it, and the same lines without them; "Kenji!" stays alike.
WITH_HAN = ["She said this means hungry𡁜", "so different from what I see𠸏?", "Kenji!"]
ONE_HAN = ["She said this means hungry", "so different from what I see𠸏?", "Kenji!"]
WITHOUT = ["She said this means hungry, wo", "so different from what I see, ge?", "Kenji!"]


class StrayHanTest(unittest.TestCase):
    """A gloss in Latin script with a Han character in a line: the source's characters copied (a particle, a word),
    which a viewer who reads Latin letters can't read. Asked for again as a batch in the wrong script is, and when
    every answer has one, the answer with the fewest such lines is kept: never a line dropped, never the gloss failed."""

    batch = GlossScriptTest.batch

    def test_which_lines_hold_one(self):
        self.assertEqual(langs.stray_han("Latn", WITH_HAN), 2)
        self.assertEqual(langs.stray_han("Latn", WITHOUT), 0)
        # a letter of another script, named in a line about it (tedx-federmesser-ru: "on Ш the man says"), is not Han
        self.assertEqual(langs.stray_han("Latn", ['on Ш the man says: "Shufutinsky"']), 0)
        for script in ("Hans", "Hant", "Jpan", "Kore", "Cyrl"):  # never a Chinese, Japanese or Korean gloss of anything
            with self.subTest(script):
                self.assertEqual(langs.stray_han(script, CHINESE + ["你好𡁜", "나는 學生이다"]), 0)

    def test_an_answer_with_one_is_asked_for_again(self):
        out, spent, calls, cached, printed = self.batch("en", answer(WITH_HAN, 0.002), answer(WITHOUT, 0.003))
        self.assertEqual(out, WITHOUT)
        self.assertEqual((spent, [c.get("seed") for c in calls]), ([0.002, 0.003], [None, 1]))
        self.assertEqual(self.keys, [key(calls[1])])  # the answer taken, under its own request
        self.assertEqual(printed, ["  gloss: asked again, 2 of 3 lines hold a Han character, not Latin script"])

    def test_when_every_answer_has_one_the_one_with_fewest_is_kept(self):
        with tempfile.TemporaryDirectory() as where, trace.recording(Path(where)):
            out, spent, calls, cached, printed = self.batch("en", answer(WITH_HAN), answer(ONE_HAN), answer(WITH_HAN),
                                                            answer(WITH_HAN))
            notes = [json.loads(line) for line in (Path(where) / "trace.jsonl").read_text().splitlines()]
        self.assertEqual(out, ONE_HAN)  # every line kept: not a RuntimeError, not split
        self.assertEqual((len(calls), len(spent), calls[3]["seed"]), (4, 4, 3))
        self.assertEqual(self.keys, [key(calls[3])])  # under the batch's last request, so an offline replay finds it
        self.assertEqual({k: v for k, v in notes[0].items() if k != "at"},
                         {"kind": "gloss.han", "t0": 0, "t1": 3, "lines": 3, "han": 1, "tries": 4})
        self.assertEqual(printed[-1], "  gloss: kept, 1 of 3 lines hold a Han character, not Latin script, 4 times")
        self.assertFalse(set("".join(printed) + json.dumps(notes, ensure_ascii=False)) & set("𡁜𠸏"))  # no text of theirs

    def test_offline_the_kept_answer_is_found_and_nothing_is_counted(self):
        for answers, kept in (([WITH_HAN, ONE_HAN, WITH_HAN, WITH_HAN], ONE_HAN), ([WITH_HAN, WITHOUT], WITHOUT)):
            with self.subTest(kept), tempfile.TemporaryDirectory() as cache:
                paid = self.batch("en", *map(answer, answers), cache=cache)[0]
                again = self.batch("en", *[answer(WITHOUT)] * 4, cache=cache)  # a paying rerun sends nothing
                with credentials.offline() as unsent:
                    out, spent, calls, _, _ = self.batch("en", cache=cache)
                self.assertEqual((paid, again[0], again[2], out), (kept, kept, [], kept))
                self.assertEqual((unsent, spent, calls), ({}, [], []))

    def test_an_older_cached_answer_with_one_is_a_request_offline_and_asked_again_paying(self):
        first = self.batch("en", answer(WITHOUT))[2][0]
        with tempfile.TemporaryDirectory() as cache:
            (Path(cache) / f"{key(first)}.json").write_text(json.dumps(answer(WITH_HAN).json()))
            with credentials.offline() as unsent:
                out = self.batch("en", cache=cache)[0]
            self.assertIsInstance(out, credentials.Offline)
            self.assertEqual(unsent, {"gloss": 1})
            out, spent, calls, _, _ = self.batch("en", answer(WITHOUT), cache=cache)
        self.assertEqual((out, len(calls), calls[0]["seed"]), (WITHOUT, 1, 1))

    def test_a_chinese_japanese_or_korean_gloss_is_taken_as_it_was(self):
        for target, lines in (("zh", SIMPLIFIED[:3]), ("yue", SPOKEN[:3]), ("ja", ["モトコ、バトーはどこですか？", "人々", "東京"]),
                              ("ko", ["나는 學生이다", "바토!", "안녕"])):
            with self.subTest(target):
                out, _, calls, _, printed = self.batch(target, answer(lines))
                self.assertEqual((out, len(calls), printed), (lines, 1, []))


class ParticlePromptTest(unittest.TestCase):
    """A gloss of Chinese (Cantonese or Mandarin) lines is told that a sentence particle is grammar, not a filler to keep
    romanised: told only to keep fillers, the model wrote "We made a promise, gaa maa" for 8.7% of a Cantonese film's
    lines and "Daughter, ah" for 1-2% of a Mandarin series'. Not into Chinese, whose own particles are a gloss's right
    words; and every other source's request is as it was."""

    batch = GlossScriptTest.batch
    SAID = ("romanised where {T} has no word for them. A particle that closes a sentence or a clause is grammar, not a "
            "filler: put its sense into the {T} wording, or leave it out where {T} has no way to say it, but never write "
            "it as a romanised syllable. But write every line as")

    def prompt(self, source, target, region=None):
        return self.batch(target, *[answer(["x", "y", "z"])] * 4, source=langs.get(source), region=region)[2][0]["messages"][0]["content"]

    def test_a_chinese_source_s_gloss_is_told_a_particle_is_grammar(self):
        for source, target in (("yue", "en"), ("zh", "en"), ("yue", "ru"), ("zh", "ja"), ("yue", "ko")):
            with self.subTest(source=source, target=target):
                self.assertIn(self.SAID.replace("{T}", langs.translation(target).name), self.prompt(source, target))

    def test_not_a_gloss_into_chinese(self):
        for source, target, region in (("yue", "zh", None), ("zh", "zh", "TW"), ("zh", "yue", None)):
            with self.subTest(source=source, target=target, region=region):
                self.assertNotIn("grammar, not a filler", self.prompt(source, target, region))

    def test_other_sources_send_what_they_did_before(self):
        # The first request of each, as at 10cf2811, before the sentence: the same, so their caches still answer.
        # (gloss_batch of "line 0", "line 1", "line 2", key(calls[0])[:16].)
        for source, target, region, sent in (("ja", "en", None, "314f75e708d92646"), ("ko", "en", None, "f7c092a715f3a5ef"),
                                             ("es", "en", None, "292a9f2bc725b719"), ("ja", "ru", None, "9b60930f8170cafa"),
                                             ("en", "zh", None, "2a1d3ef6933ead31"), ("yue", "zh", None, "bdd96c32e60c847d"),
                                             ("zh", "zh", "TW", "5e38422c13ad18a0")):
            with self.subTest(source=source, target=target, region=region):
                calls = self.batch(target, *[answer(["x", "y", "z"])] * 4, source=langs.get(source), region=region)[2]
                self.assertEqual(key(calls[0])[:16], sent)


# Made-up Cantonese lines ("it's really expensive here", "let's go together", "he says he isn't coming"), their English
# gloss with each particle romanised as the model wrote Another World's, with one of them, and with none.
PARTICLE_LINES = ["呢度好貴㗎", "一齊去啦", "佢話唔嚟喎"]
ROMANISED = ["It's expensive here, gaa", "Let's go together, laa", "He says he isn't coming, wo"]
ONE_ROMANISED = ["It's really expensive here", "Let's go together, laa", "He says he isn't coming"]
UNROMANISED = ["It's really expensive here", "Let's go together", "He says he isn't coming"]


class RomanisedParticleTest(unittest.TestCase):
    """An English gloss of Cantonese lines that writes a sentence particle as a romanised syllable ("We made a promise,
    gaa maa") is asked for again, as one with a Han character is, by spellings that are no English word: a particle's
    Jyutping with a tone digit, or one of a short list at a clause's end, in a line whose source has a particle."""

    batch = GlossScriptTest.batch
    YUE = langs.get("yue")

    def test_which_lines_hold_one(self):
        from learnsubs.langs import yue
        for source, gloss_line, found in (
                *zip(PARTICLE_LINES, ROMANISED, (["gaa"], ["laa"], ["wo"])),
                *zip(PARTICLE_LINES, UNROMANISED, ([], [], [])),
                ("佢係老闆嘛", "He's the boss, maa3", ["maa3"]),     # a tone digit: anywhere in the line
                ("佢係老闆嘛", "He's the boss gaa3 maa3", ["gaa3", "maa3"]),
                ("佢係老闆嘛", "He's the boss, gaa", ["gaa"]),       # another particle's syllable: the line has one
                ("我係阿嘉啊", "- It's me, Ah Gaa - Yes, aa", ["aa"]),  # a turn's end
                ("係啊", "Yes, a", []), ("點算呢", "What now, ne?", []),  # words the check leaves to the prompt
                ("呢度好貴㗎", "Gaa, it's expensive here", []),      # never a clause's first word
                ("呢度好貴㗎", "the gaa thing is expensive", []),    # nor inside one
                ("我係阿嘉啊", "I'm Ah Gaa", []),                   # nor a name
                ("我哋走", "We go, gaa", []),                       # nor where the line has no particle
                ("啊！", "Aa!", []),                                # a cry is no particle
                ("呢度好貴㗎", "- gaa, it's expensive here", []),     # nor a turn's first word in lower case
                ("呢度好貴㗎", "It's expensive here. gaa", []),       # nor a sentence's
                ("呢度好貴㗎", "The aa’s sound is long", []),         # an apostrophe before a letter ends no clause
                ("呢度好貴㗎", "The aa's sound is long", []),
                ("呢度好貴㗎", "It's expensive here, gaa’", ["gaa"]),  # one closing the line does
                # a tone digit only on a syllable in lower case closing a clause or before another such syllable,
                # not a code or a name that happens to spell one
                ("呢度好貴㗎", "Which flight, LO3?", []), ("呢度好貴㗎", "Gate GE6, right?", []),
                ("呢度好貴㗎", "It's a Bo3 match", []), ("呢度好貴㗎", "Model aa1 is broken", []),
                ("佢係老闆嘛", "He's the boss, ge2?", ["ge2"]),
                ("佢係啦啦隊", "She's a cheerleader, la", []),        # 啦啦隊 "cheerleaders": a word, no particle
                ("佢係啦啦隊", "She's a cheerleader, laa", []),
                ("佢係啦啦隊嚟㗎", "She's a cheerleader, gaa", ["gaa"])):
            with self.subTest(source=source, gloss=gloss_line):
                self.assertEqual(yue.romanised(source, gloss_line), found)

    def test_a_spelling_english_has_counts_only_for_its_own_particle_set_off(self):
        # ah, ha, la, lo, wa, ja... are English words or sounds: one counts only where the same particle closes a
        # clause of the source after a word, set off by a comma or after a name called, closing the gloss's clause.
        from learnsubs.langs import yue
        for source, gloss_line, found in (
                ("等埋我啊", "Wait for me, ah", ["ah"]), ("你去邊啊", "Where are you going, ah?", ["ah"]),
                ("一齊去啦", "Let's go together, la", ["la"]), ("咪行囉", "Then just go, lo.", ["lo"]),
                ("咪行囉", "Then just go, lor", ["lor"]), ("好勁哇！", "So strong, wa!", ["wa"]),
                ("一陣咋", "Just a moment, ja", ["ja"]), ("快啲走啦吓", "Hurry up and go, ha!", ["ha"]),
                ("你唔信我咩？", "You don't believe me, meh?", ["meh"]),
                ("阿明啊", "Ah Ming ah", ["ah"]),                     # after a name called, closing the line
                ("- 阿明啊 - 乜嘢？", "- Ming ah - What?", ["ah"]),   # or the turn
                ("呢度好貴㗎", "It's expensive here, ah", []),        # another particle's sound: not this tier
                ("等埋我啊", "Wait for me ah", []),                  # not set off
                ("等埋我啊", "the ah sound", []),                    # not closing a clause
                ("嗯，阿明啦。唉，", "Mm, Ming la. Ai,", []),         # a name, but mid-line
                ("啊，係你", "Ah, it's you", []),                    # first word (and a cry in the source)
                ("等埋我啊", "- Wait for me - Ah!", []),             # a turn's first word
                ("走啊！啊！", "Go, ah!", []),                       # the source has a cry of that sound too
                ("好痛啊", "It hurts, oh, ah!", []),                 # after a cry: a cry repeated
                ("好痛啊", "It hurts! Ahh, ah", []), ("好痛啊", "It hurts, nn, ah", []),
                ("佢唱歌啦", "He sings, la, la, la", []),            # a sound repeated: singing, laughing
                ("好好笑吓", "That's funny, ha, ha", []),
                ("我哋走", "We go, ah", []),                         # the source has no such particle
                ("咪行囉", "Lo and behold, he went", []),
                ("其實國王佢係咩", "Actually, the King, he", [])):   # not a spelling of this tier
            with self.subTest(source=source, gloss=gloss_line):
                self.assertEqual(yue.romanised(source, gloss_line), found)

    def test_an_answer_with_one_is_asked_for_again(self):
        out, spent, calls, cached, printed = self.batch("en", answer(ROMANISED, 0.002), answer(UNROMANISED, 0.003),
                                                        source=self.YUE, texts=PARTICLE_LINES)
        self.assertEqual(out, UNROMANISED)
        self.assertEqual((spent, [c.get("seed") for c in calls]), ([0.002, 0.003], [None, 1]))
        self.assertEqual(self.keys, [key(calls[1])])  # the answer taken, under its own request
        self.assertEqual(printed, ["  gloss: asked again, 3 of 3 lines hold a romanised particle"])

    def test_when_every_answer_has_one_the_one_with_fewest_is_kept(self):
        with tempfile.TemporaryDirectory() as where, trace.recording(Path(where)):
            out, spent, calls, cached, printed = self.batch("en", answer(ROMANISED), answer(ONE_ROMANISED),
                                                            answer(ROMANISED), answer(ROMANISED), source=self.YUE,
                                                            texts=PARTICLE_LINES)
            notes = [json.loads(line) for line in (Path(where) / "trace.jsonl").read_text().splitlines()]
        self.assertEqual(out, ONE_ROMANISED)  # every line kept: not a RuntimeError, not split
        self.assertEqual((len(calls), len(spent), calls[3]["seed"]), (4, 4, 3))
        self.assertEqual(self.keys, [key(calls[3])])  # under the batch's last request, so an offline replay finds it
        self.assertEqual([{k: v for k, v in n.items() if k != "at"} for n in notes],
                         [{"kind": "gloss.particles", "t0": 0, "t1": 3, "lines": 3, "particles": 1, "tries": 4}])
        self.assertEqual(printed[-1], "  gloss: kept, 1 of 3 lines hold a romanised particle, 4 times")
        self.assertFalse(set("".join(printed) + json.dumps(notes, ensure_ascii=False)) & set("".join(PARTICLE_LINES)))

    def test_a_han_character_counts_before_a_particle(self):
        # Both in one answer: the reasons said together; the answer with the fewest Han lines kept, then particles.
        with_both = ["It's expensive here𠸏, gaa", "Let's go together", "He says he isn't coming"]
        with tempfile.TemporaryDirectory() as where, trace.recording(Path(where)):
            out, _, calls, _, printed = self.batch("en", answer(with_both), answer(ROMANISED), answer(with_both),
                                                   answer(with_both), source=self.YUE, texts=PARTICLE_LINES)
            kinds = [json.loads(line)["kind"] for line in (Path(where) / "trace.jsonl").read_text().splitlines()]
        self.assertEqual((out, kinds), (ROMANISED, ["gloss.particles"]))
        self.assertEqual(printed[0], "  gloss: asked again, 1 of 3 lines hold a Han character, not Latin script; 1 of 3 "
                                     "lines hold a romanised particle")

    def test_offline_the_kept_answer_is_found_and_nothing_is_counted(self):
        for answers, kept in (([ROMANISED, ONE_ROMANISED, ROMANISED, ROMANISED], ONE_ROMANISED),
                              ([ROMANISED, UNROMANISED], UNROMANISED)):
            with self.subTest(kept), tempfile.TemporaryDirectory() as cache:
                paid = self.batch("en", *map(answer, answers), cache=cache, source=self.YUE, texts=PARTICLE_LINES)[0]
                again = self.batch("en", *[answer(UNROMANISED)] * 4, cache=cache, source=self.YUE, texts=PARTICLE_LINES)
                with credentials.offline() as unsent:
                    out, spent, calls, _, _ = self.batch("en", cache=cache, source=self.YUE, texts=PARTICLE_LINES)
                self.assertEqual((paid, again[0], again[2], out), (kept, kept, [], kept))
                self.assertEqual((unsent, spent, calls), ({}, [], []))

    def test_only_an_english_gloss_of_cantonese_is_checked(self):
        # Mandarin's romanised particles (ba, ne, a, ma, la) are English words or too like them; German has "wo".
        for source, target in (("zh", "en"), ("en", "en"), ("ja", "en"), ("yue", "de"), ("yue", "fr")):
            with self.subTest(source=source, target=target):
                out, _, calls, _, printed = self.batch(target, answer(ROMANISED), source=langs.get(source),
                                                       texts=PARTICLE_LINES)
                self.assertEqual((out, len(calls), printed), (ROMANISED, 1, []))


class MendedTest(unittest.TestCase):
    """A Taiwan gloss's lines with a simplified character the batch's check let through made traditional
    (han.mend_simplified), after the checks and outside the cache; no other gloss's lines pass through it."""

    # Real Taiwan lines: "really upset" with 难 for 難, "can't see" with 见 for 見, then "he invented", "the coolest guy"
    # and "on the stage", which a conversion of the whole line would change (發明瞭, 傢夥, 臺).
    STRAY = ["真的很难過。", "看不见它們。", "他發明了鮑伯頭。", "最酷的傢伙，", "她當時在台上。"]
    MENDED = ["真的很難過。", "看不見它們。", "他發明了鮑伯頭。", "最酷的傢伙，", "她當時在台上。"]

    def glossed(self, target, lines, region=None, cache=None):
        """gloss.srt's lines from gloss_srt into `target` (of `region`), the provider answering `lines` for the one
        batch; with what was cached, and the lines han.mend_simplified was given."""
        given = []
        mend = langs.han.mend_simplified

        async def post(client, sem, body, what):
            return answer(lines).json()

        with tempfile.TemporaryDirectory() as d, tempfile.TemporaryDirectory() as temp, \
                patch.object(gloss, "CACHE", Path(cache or temp)), \
                patch.object(gloss, "provider", return_value=("https://provider.invalid", "offline")), \
                patch.object(gloss, "post", post), contextlib.redirect_stdout(io.StringIO()), \
                patch.object(langs.han, "mend_simplified", lambda s: given.append(s) or mend(s)):
            subs = pysubs2.SSAFile()
            for i in range(len(lines)):
                subs.append(pysubs2.SSAEvent(start=1000 * i, end=1000 * i + 900, text=f"line {i}"))
            subs.save(str(Path(d) / "src.srt"))
            asyncio.run(gloss.gloss_srt(Path(d), LANG, target=target, region=region))
            out = [e.text for e in pysubs2.load(str(Path(d) / "gloss.srt"))]
            cached = [json.loads(json.loads(p.read_text())["choices"][0]["message"]["content"])["lines"]
                      for p in Path(cache or temp).iterdir()]
        return out, cached, given

    def test_a_taiwan_gloss_s_stray_simplified_characters_are_made_traditional_and_cached_as_answered(self):
        with tempfile.TemporaryDirectory() as cache:
            out, cached, given = self.glossed("zh", self.STRAY, region="TW", cache=cache)
            self.assertEqual(out, self.MENDED)
            self.assertEqual(cached, [self.STRAY])  # the model's own text: a replay mends it again
            self.assertEqual(given, self.STRAY)
            with credentials.offline() as unsent:
                again, _, _ = self.glossed("zh", ["unused"] * 5, region="TW", cache=cache)
            self.assertEqual((again, dict(unsent)), (self.MENDED, {}))

    def test_a_cantonese_gloss_is_spelt_as_cantocaptions_writes_it_and_cached_as_answered(self):
        # "where can I find someone to chat with?", "no need": han.cantonese_spellings after the checks; a Mandarin
        # gloss's 惟有 "can only" stays
        lines, spelt = ["去邊度搵人傾計？", "唔駛。"], ["去邊度揾人傾偈？", "唔使。"]
        with tempfile.TemporaryDirectory() as cache:
            out, cached, _ = self.glossed("yue", lines, cache=cache)
            self.assertEqual((out, cached), (spelt, [lines]))
        self.assertEqual(self.glossed("zh", ["我惟有走。"], region="TW")[0], ["我惟有走。"])

    def test_no_other_gloss_passes_through_it(self):
        for target, lines in (("zh", ["真的很难过。", "看不见它们。"]), ("en", ["Really upset.", "Can't see them."]),
                              ("yue", ["真係好难過。", "睇唔见佢哋。"])):
            with self.subTest(target=target):
                out, _, given = self.glossed(target, lines)
                self.assertEqual((out, given), (lines, []))


if __name__ == "__main__":
    unittest.main()
