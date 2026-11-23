"""Translations in other languages than English: names, tokenisation and Jev question wording, offline."""
import asyncio
import unittest
import unittest.mock

from learnsubs import influence, langs
from learnsubs.pair import build_units
from learnsubs.text import spoken_tr, tokenize_tr

WEB_CODES = ("af am ar az be bg bn bs ca cs cy da de el en eo es et eu fa fi fil fr ga gl gu he hi hr hu hy id is it "
             "ja ka kk km kn ko ky lo lt lv mi mk ml mn mr ms my nb ne nl pa pl ps pt ro ru si sk sl sq sr sv sw ta te "
             "th tr uk ur uz vi yue zh zu").split()


def words(text, code):
    return [(w.surface, w.core, w.br) for w in tokenize_tr(text, code)]


class RegistryTest(unittest.TestCase):
    """learnsubs/langs/languages.json is the one list of languages, read by the pipeline, the site and Convex."""

    def test_a_language_has_a_module_only_where_its_words_are_not_split_by_spaces(self):
        from pathlib import Path
        import importlib
        modules = {p.stem for p in Path(langs.__file__).parent.glob("*.py")} - {"__init__", "__main__", "spaced", "scripts", "noted",
                                                                                "ko_roman", "han", "yue_numbers", "yue_names"}
        # A language split by spaces may keep helpers of its own (ko: its grammar's clause ends, transcribe.py), but no
        # Lang: spaced.py makes that.
        helpers = {code for code in modules if code in langs.SPOKEN and code not in langs.UNSPACED}
        for code in helpers:
            module = importlib.import_module(f"learnsubs.langs.{code}")
            self.assertFalse({"clean", "tokenize", "compare_key"} & set(vars(module)), code)
        self.assertEqual(modules - helpers, {code for code in langs.SPOKEN if code in langs.UNSPACED})

    def test_spoken_modules_take_name_and_direction_from_the_registry(self):
        for code in langs.SPOKEN:
            if code == "ja":
                continue  # needs MeCab: covered by its own tests
            with self.subTest(code):
                lang = langs.get(code)
                self.assertEqual(lang.name, langs.info(code)["name"])
                self.assertEqual(lang.rtl, langs.info(code).get("rtl", False))

    def test_unspaced_languages_come_from_their_segmenter(self):
        self.assertEqual(langs.UNSPACED, {"ja", "zh", "yue", "th", "lo", "km", "my"})
        self.assertEqual(langs.info("zh")["script"], "Hans")


class NamesTest(unittest.TestCase):
    def test_every_language_the_web_offers_has_a_name(self):
        self.assertEqual(sorted(langs.TRANSLATION_NAMES), sorted(WEB_CODES))
        self.assertEqual(langs.translation("de").name, "German")
        self.assertEqual(langs.translation("yue").name, "Cantonese")

    def test_unknown_codes_are_errors(self):
        for code in ("xx", "EN", "pt-BR", "", None, "und"):
            with self.subTest(code=code), self.assertRaisesRegex(ValueError, "translation language"):
                langs.translation(code)
        self.assertEqual(langs.translation("und", allow_und=True).name, "translated")


class TokenizeTest(unittest.TestCase):
    def test_english_is_split_at_whitespace_as_before(self):
        self.assertEqual(words("Hello there,\n- [door slams] (sighs) Yes!", "en"), [
            ("Hello", "Hello", True), ("there,", "there", False), ("-", "", True), ("[door", "", False),
            ("slams]", "", False), ("(sighs)", "", False), ("Yes!", "Yes", False)])
        self.assertEqual(tokenize_tr("Hello there"), tokenize_tr("Hello there", "en"))

    def test_spaced_languages_keep_combining_marks(self):
        self.assertEqual(words("नमस्ते दोस्त।", "hi"), [("नमस्ते", "नमस्ते", True), ("दोस्त।", "दोस्त", False)])
        self.assertEqual(words("Привет, мир!", "ru"), [("Привет,", "Привет", True), ("мир!", "мир", False)])

    def test_latin_letters_in_a_cantonese_line_are_one_word_behind_a_quote_too(self):
        # a run of letters and characters (OK啦) is cut at its characters; what leads the line is before the word
        self.assertEqual(words("OK啦", "yue"), [("OK", "OK", True), ("啦", "啦", False)])
        self.assertEqual(words("“OK啦", "yue"), [("“OK", "OK", True), ("啦", "啦", False)])

    def test_chinese_uses_jieba_words_as_spoken_chinese_does(self):
        line = "我不知道他去哪儿了"
        self.assertEqual([c for _, c, _ in words(line, "zh")], [w.core for w in langs.get("zh").tokenize(line)])
        self.assertIn("哪儿", [c for _, c, _ in words(line, "zh")])
        self.assertEqual(words("我爱你，北京。\n（音乐）你好ABC 123！", "zh"), [
            ("我爱你，", "我爱你", True), ("北京。", "北京", False), ("（音乐）", "", True), ("你好", "你好", False),
            ("ABC", "ABC", False), ("123！", "123", False)])

    def test_traditional_chinese_is_split_through_its_simplified_form(self):
        self.assertEqual(words("你快跟著我兩年了\n（音樂）乾淨衛生。", "zh"), [
            ("你", "你", True), ("快", "快", False), ("跟著", "跟著", False), ("我", "我", False), ("兩年", "兩年", False),
            ("了", "了", False), ("（音樂）", "", True), ("乾淨", "乾淨", False), ("衛生。", "衛生", False)])

    def test_cantonese_uses_pycantonese_words_as_spoken_cantonese_does(self):
        self.assertEqual(words("佢哋喺邊度？", "yue"), [("佢哋", "佢哋", True), ("喺", "喺", False), ("邊度？", "邊度", False)])

    def test_thai_lao_khmer_and_burmese_are_split_by_icu(self):
        self.assertEqual([c for _, c, _ in words("ผมไม่รู้ว่าเขาไปไหน", "th")], ["ผม", "ไม่รู้", "ว่า", "เขา", "ไป", "ไหน"])
        self.assertEqual([c for _, c, _ in words("ຂ້ອຍບໍ່ຮູ້", "lo")], ["ຂ້ອຍ", "ບໍ່", "ຮູ້"])
        self.assertEqual([c for _, c, _ in words("ខ្ញុំមិនដឹងទេ", "km")], ["ខ្ញុំ", "មិនដឹង", "ទេ"])
        self.assertEqual(words("ผมไม่รู้!\n[เสียงเพลง] ไปไหน", "th"), [
            ("ผม", "ผม", True), ("ไม่รู้!", "ไม่รู้", False), ("[เสียงเพลง]", "", True), ("ไป", "ไป", False),
            ("ไหน", "ไหน", False)])
        self.assertEqual(langs.translation("th").joiner, "")

    def test_thai_keeps_the_spaces_between_its_clauses(self):
        # Thai writes no spaces between words but one between clauses: a word before one keeps it.
        self.assertEqual([s for s, _, _ in words("ผมไม่รู้ ไปไหน", "th")], ["ผม", "ไม่รู้ ", "ไป", "ไหน"])

    def test_japanese_uses_mecab_words(self):
        self.assertEqual(words("「行こう」と言った。\n（音楽）私は学生です", "ja"), [
            ("「行こう」", "行こう", True), ("と", "と", False), ("言った。", "言った", False),
            ("（音楽）", "", True), ("私", "私", False), ("は", "は", False), ("学生です", "学生です", False)])

    def test_sound_cues_only_are_not_spoken(self):
        self.assertFalse(spoken_tr("（音楽）", "ja"))
        self.assertFalse(spoken_tr("[music]"))
        self.assertTrue(spoken_tr("你好", "zh"))

    def test_units_quote_unspaced_translations_without_spaces(self):
        src = [{"start": 0, "end": 1, "text": "Bonjour", "words": [{"surface": "Bonjour", "core": "Bonjour"}]}]
        tr = [{"start": 0, "end": 1, "text": "你好\n朋友"}]
        [unit] = build_units(src, tr, langs.get("fr"), langs.translation("zh"))
        self.assertEqual(unit["tr_text"], "你好朋友")
        self.assertEqual([w["core"] for w in unit["tr_words"]], ["你好", "朋友"])
        self.assertEqual(len(unit["allowed"]), 2)


class FakeJev:
    def __init__(self):
        self.calls = []

    async def ask(self, state, questions):
        self.calls.append((state, questions))
        return {k: {"noul": 0.0} if q["type"] == "noul" else {"score": 1} for k, q in questions.items()}


def unit(tr_words):
    return {"id": 0, "start": 0, "end": 1, "src_text": "le chat", "tr_text": " ".join(tr_words),
            "src_words": [{"core": "le", "surface": "le"}, {"core": "chat", "surface": "chat"}],
            "tr_words": [{"core": w, "surface": w} for w in tr_words], "allowed": [[1, 1]] * len(tr_words)}


class QuestionsTest(unittest.TestCase):
    def ask(self, tr, words=("die", "Katze")):
        jev = FakeJev()
        # The pair questions' wording, pinned: their mode by name, since the default asks choice questions instead.
        with unittest.mock.patch.object(influence, "score01", lambda answer, n: 0.5):
            asyncio.run(influence.score_units(jev, [unit(list(words))], langs.get("fr"), "ctx_srconly_aligned", tr=tr))
        return jev.calls

    def test_english_questions_are_unchanged(self):
        self.assertEqual(self.ask(None), self.ask(langs.translation("en")))
        state, questions = self.ask(None)[0]
        self.assertEqual(set(state), {"french", "english"})
        self.assertEqual(questions["en0"]["instructions"],
                         'In a word-by-word alignment of this translation, is the English word "die" (as in "die '
                         'Katze") aligned with the French word «le» (as in «le chat»)?')

    def test_questions_name_the_translation_language(self):
        state, questions = self.ask(langs.translation("de"))[0]
        self.assertEqual(state, {"french": "le chat", "german": "die Katze"})
        q = questions["en0"]
        self.assertIn("the German word \"die\"", q["instructions"])
        self.assertTrue(all("English" not in c for c in q["criteria"]))
        self.assertIn("Aligned: this is where the German word comes from", q["criteria"])

    def test_unspaced_translation_is_quoted_without_spaces(self):
        _, questions = self.ask(langs.translation("zh"), words=("猫", "咪"))[0]
        self.assertIn('the Chinese word "猫" (as in "猫咪")', questions["en0"]["instructions"])

    def test_translation_into_the_spoken_language_is_told_apart(self):
        state, questions = self.ask(langs.translation("fr"), words=("le", "chat"))[0]
        self.assertEqual(set(state), {"original_french", "translated_french"})
        self.assertIn("the translated French word", questions["en0"]["instructions"])
        self.assertIn("the original French word", questions["en0"]["instructions"])

    def test_merge_questions_name_the_translation_language(self):
        jev = FakeJev()
        # line 2 says something of its own: one repeating line 1 isn't asked about (influence.echoed)
        a, b = unit(["die", "Katze"]), dict(unit(["schläft"]), id=1, start=1.1, end=2, src_text="dort",
                                            src_words=[{"core": "dort", "surface": "dort"}], allowed=[[1]])
        merged = asyncio.run(influence.merge_crossed(jev, [a, b], langs.get("fr"), tr=langs.translation("de")))
        self.assertEqual(len(merged), 2)
        state, questions = jev.calls[0]
        self.assertEqual(set(state), {"french_line_1", "german_line_1", "french_line_2", "german_line_2"})
        self.assertEqual(questions["e1j2"]["instructions"],
                         "Part of German line 1 is a translation of something said only in French line 2.")


if __name__ == "__main__":
    unittest.main()
