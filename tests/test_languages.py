"""Spoken languages: every one loads, splits into words and gives the aligner a-z; reading-aid answers are checked."""
import re
import unittest
from types import SimpleNamespace

from learnsubs import langs, readings, transcribe
from learnsubs.langs import Aids, spaced

SPOKEN = "zh ru ar en hi ur fa es ko tr he uk id pt fr de sw mi".split()  # and ja, which needs MeCab
SAMPLES = {
    "zh": "你好！我不知道。", "ru": "Привет, как дела?", "ar": "مرحبا، كيف حالك؟", "en": "Hello, how are you?",
    "hi": "पता नहीं, आप कैसे हैं?", "ur": "آپ كيسے ہيں؟", "fa": "سلام، نمی‌دونم.", "es": "¿Qué tal, amigo?",
    "ko": "안녕하세요? 학교에 갔어요.", "tr": "Anlamıyorum, çok güzel!", "he": "שלום, מה שלומך?",
    "uk": "Привіт, як справи?", "id": "Apa kabar, teman?", "pt": "Olá, tudo bem?", "fr": "« Quoi ? » dit-il.",
    "de": "Wie geht's, Straße?", "sw": "Habari yako, rafiki?",
    "mi": "Kia ora, kei te pēhea koe?",
}


class SpokenLanguagesTest(unittest.TestCase):
    def test_every_language_gives_words_and_aligner_letters(self):
        for code in SPOKEN:
            with self.subTest(code):
                lang = langs.get(code)
                self.assertEqual(lang.code, code)
                words = lang.tokenize(lang.clean(SAMPLES[code]))
                self.assertGreaterEqual(len(words), 2)
                for w in words:
                    self.assertTrue(w.core and re.fullmatch(r"[a-z']+", w.roman), (code, w))
                self.assertEqual(lang.rtl, code in ("ar", "fa", "ur", "he"))

    def test_persian_and_maori_are_transcribed_by_scribe_and_the_rest_by_mai(self):
        for code in ("fa", "mi"):
            self.assertEqual(langs.get(code).transcriber, "elevenlabs/scribe-v2")
        self.assertEqual({langs.get(c).transcriber for c in SPOKEN if c not in ("fa", "mi")}, {langs.MAI})

    def test_vowel_signs_stay_part_of_the_word(self):
        self.assertEqual([w.core for w in langs.get("hi").tokenize("पता नहीं,")], ["पता", "नहीं"])
        self.assertEqual(langs.get("ar").tokenize("كَيْفَ؟")[0].core, "كَيْفَ")

    def test_turkish_dotless_i_is_read_as_i(self):
        self.assertEqual(langs.get("tr").tokenize("Anlamıyorum")[0].roman, "anlamiyorum")

    def test_numbers_are_spelled_in_the_language(self):
        self.assertEqual(spaced.swahili_number(1984), "elfu moja mia tisa themanini na nne")
        self.assertEqual(spaced.swahili_number(105), "mia moja na tano")
        self.assertEqual(langs.get("sw").tokenize("25")[0].roman, "ishirininatano")
        self.assertEqual(langs.get("zh").tokenize("3")[0].roman, "san")
        self.assertEqual(spaced.maori_number(1984), "kotahi mano iwa rau waru tekau mā whā")
        self.assertEqual(spaced.maori_number(105), "kotahi rau mā rima")
        self.assertEqual(spaced.maori_number(10), "tekau")
        self.assertEqual(langs.get("mi").tokenize("24")[0].roman, "ruatekaumawha")

    def test_maori_macrons_are_dropped_for_the_aligner(self):
        words = langs.get("mi").tokenize("Kei te pēhea koe?")
        self.assertEqual([w.roman for w in words], ["kei", "te", "pehea", "koe"])
        self.assertEqual(words[2].core, "pēhea")

    def test_chinese_words_get_pinyin_over_them(self):
        words = langs.get("zh").tokenize("我不知道")
        self.assertEqual([(w.core, w.kana) for w in words], [("我", "wǒ"), ("不", "bù"), ("知道", "zhīdào")])
        self.assertEqual(words[2].roman, "zhidao")

    def test_korean_learners_get_its_romanisation(self):
        self.assertEqual(langs.get("ko").tokenize("학교에")[0].romaji, "haggyoe")

    def test_urdu_takes_the_urdu_letter_forms(self):
        self.assertEqual(langs.get("ur").clean("آپ كيسے ہيں"), "آپ کیسے ہیں")


class ReadingAidsTest(unittest.TestCase):
    lang = SimpleNamespace(name="Arabic", aids=Aids(form="harakat", roman="a transliteration"))
    words = [SimpleNamespace(core="كيف"), SimpleNamespace(core="حالك")]

    def test_a_rewritten_word_must_be_the_same_word_and_a_romanisation_latin(self):
        self.assertEqual(readings._accept(self.lang, self.words, [["كَيْفَ", "kayfa"], ["حَالَكَ", "7alak"]]),
                         [("كَيْفَ", "kayfa"), ("حَالَكَ", "")])
        # a different word (a letter changed) isn't shown in place of the one said
        self.assertEqual(readings._accept(self.lang, self.words, [["كَيْفَ", "kayfa"], ["حَالُهُ", "haluhu"]])[1],
                         ("", "haluhu"))

    def test_an_answer_that_miscounts_the_words_is_refused(self):
        self.assertIsNone(readings._accept(self.lang, self.words, [["كَيْفَ", "kayfa"]]))
        self.assertIsNone(readings._accept(self.lang, self.words, ["كَيْفَ", "حَالَكَ"]))

    def test_stress_marks_count_as_marks(self):
        ru = SimpleNamespace(name="Russian", aids=Aids(form="stress"))
        self.assertEqual(readings._accept(ru, [SimpleNamespace(core="туда"), SimpleNamespace(core="ещё")],
                                          ["туда́", "ещё"]), [("туда́", ""), ("", "")])

    def test_languages_without_aids_cost_nothing(self):
        self.assertEqual(readings.annotate(langs.get("es"), [("Hola", [])])["cost"], 0.0)

    def test_registry_matches_the_language_modules(self):
        # languages.json's transcribers and llmAids feed the web cost estimate, so they must say what the modules do
        registry = langs._JSON
        for code in registry["spoken"]:
            with self.subTest(code):
                try:
                    lang = langs.get(code)
                except ImportError:
                    self.skipTest(f"{code} needs its tokenizer installed")
                self.assertEqual(lang.transcriber, registry["transcribers"].get(code, langs.MAI))
                self.assertEqual(bool(lang.aids), code in registry["llmAids"])


class TranscriptTagsTest(unittest.TestCase):
    def test_scribe_audio_event_tags_are_removed(self):
        self.assertEqual(transcribe.EVENT.sub("", "سلام [music] خوبی؟ (laughs)"), "سلام خوبی؟")
        self.assertTrue(transcribe.EVENT.fullmatch("[outro jingle]"))


if __name__ == "__main__":
    unittest.main()
