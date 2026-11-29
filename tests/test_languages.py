"""Spoken languages: every one loads, splits into words and gives the aligner a-z; reading-aid answers are checked."""
import re
import tempfile
import unittest
import unittest.mock
from pathlib import Path
from types import SimpleNamespace

from learnsubs import langs, readings, transcribe
from learnsubs.langs import spaced, zh
from learnsubs.text import load_cues

SPOKEN = "zh yue ru ar en hi ur fa es ko tr he uk id pt fr de sw mi sv da nb is it nl vi el".split()  # and ja, which needs MeCab
SAMPLES = {
    "zh": "你好！我不知道。", "yue": "佢哋喺邊度？", "ru": "Привет, как дела?", "ar": "مرحبا، كيف حالك؟", "en": "Hello, how are you?",
    "hi": "पता नहीं, आप कैसे हैं?", "ur": "آپ كيسے ہيں؟", "fa": "سلام، نمی‌دونم.", "es": "¿Qué tal, amigo?",
    "ko": "안녕하세요? 학교에 갔어요.", "tr": "Anlamıyorum, çok güzel!", "he": "שלום, מה שלומך?",
    "uk": "Привіт, як справи?", "id": "Apa kabar, teman?", "pt": "Olá, tudo bem?", "fr": "« Quoi ? » dit-il.",
    "de": "Wie geht's, Straße?", "sw": "Habari yako, rafiki?",
    "mi": "Kia ora, kei te pēhea koe?",
    "sv": "Hej, hur är läget på ön?", "da": "Hej, hvordan går det på øen?", "nb": "Hei, hvordan går det på øya?",
    "is": "Sæll, hvað segir þú, bróðir?",
    "it": "Ciao, come stai, perché?", "nl": "Hé, hoe gaat het met jou?", "vi": "Xin chào, bạn khỏe không?",
    "el": "Γεια σου, τι κάνεις;",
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

    def test_persian_and_maori_are_transcribed_by_scribe_cantonese_by_qwen_and_the_rest_by_mai(self):
        for code in ("fa", "mi"):
            self.assertEqual(langs.get(code).transcriber, "elevenlabs/scribe-v2")
        self.assertEqual(langs.get("yue").transcriber, "qwen/qwen3-asr-1.7b")
        self.assertEqual({langs.get(c).transcriber for c in SPOKEN if c not in ("fa", "mi", "yue")}, {langs.MAI})

    def test_vowel_signs_stay_part_of_the_word(self):
        self.assertEqual([w.core for w in langs.get("hi").tokenize("पता नहीं,")], ["पता", "नहीं"])
        self.assertEqual(langs.get("ar").tokenize("كَيْفَ؟")[0].core, "كَيْفَ")

    def test_points_are_dropped_for_the_aligner_only(self):
        word = langs.get("he").tokenize("שָׁלוֹם")[0]
        self.assertEqual((word.surface, word.written), ("שָׁלוֹם", "שלום"))
        word = langs.get("ar").tokenize("كِتَاب")[0]
        self.assertEqual((word.surface, word.written), ("كِتَاب", "كتاب"))

    def test_numbers_are_written_out_in_the_language(self):
        self.assertEqual(langs.get("ru").tokenize("15")[0].written, "пятнадцать")
        self.assertTrue(langs.get("zh").tokenize("3点")[0].written.startswith("三"))
        # a language with no speller keeps the digits, which the aligner gives a letter it doesn't name
        self.assertEqual(langs.get("hi").tokenize("15")[0].written, "15")
        self.assertEqual(langs.get("hi").tokenize("15")[0].roman, "")

    def test_hindi_keeps_its_vowel_signs(self):
        self.assertEqual(langs.get("hi").tokenize("पता")[0].written, "पता")
        self.assertIn("ा", langs.get("hi").tokenize("पता")[0].written)

    def test_english_keeps_its_apostrophe_and_loses_its_hyphen(self):
        words = langs.get("en").tokenize("Well-known, don't ’cause dogs’")
        self.assertEqual([w.written for w in words], ["wellknown", "don't", "cause", "dogs"])

    def test_written_is_nfc_lowercase(self):
        self.assertEqual(spaced.as_written("ÉTÉ"), "été")
        self.assertEqual(spaced.as_written("Straße"), "straße")
        self.assertEqual(spaced.as_written("'Tis’"), "tis")  # an apostrophe only inside the word
        self.assertEqual(spaced.as_written("rock-’n’-roll 5,000"), "rock'n'roll5000")

    def test_turkish_capital_dotted_i_is_written_i(self):
        self.assertEqual(langs.get("tr").tokenize("İstanbul")[0].written, "istanbul")
        self.assertEqual(spaced.as_written("I\u0307STANBUL"), "istanbul")  # decomposed, as NFC composes it

    def test_turkish_capital_i_is_written_dotless(self):
        tr = langs.get("tr")
        self.assertEqual([w.written for w in tr.tokenize("I\u015f\u0131k \u0130stanbul I\u015eIK")], ["\u0131\u015f\u0131k", "istanbul", "\u0131\u015f\u0131k"])
        self.assertEqual(tr.tokenize("I\u015f\u0131k")[0].roman, "isik")  # its a-z spelling as said is as it was
        self.assertEqual(langs.get("en").tokenize("I")[0].written, "i")
        self.assertEqual(langs.get("de").tokenize("Ich")[0].written, "ich")

    def test_the_arabic_tatweel_is_dropped(self):
        word = langs.get("ar").tokenize("الـكتاب")[0]
        self.assertEqual((word.surface, word.written), ("الـكتاب", "الكتاب"))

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

    def test_norwegian_numbers_are_spelled_though_num2words_knows_it_as_no(self):
        word = langs.get("nb").tokenize("40")[0]
        self.assertEqual((word.written, word.roman), ("førti", "forti"))

    def test_icelandic_eth_and_thorn_are_read_as_d_and_th(self):
        self.assertEqual([w.roman for w in langs.get("is").tokenize("Það er þriðjudagur")], ["thad", "er", "thridjudagur"])
        self.assertEqual(langs.get("is").tokenize("13")[0].roman, "threttan")  # þrettán: a number's letters too

    def test_a_spelled_number_keeps_its_letters_that_are_not_a_to_z(self):
        self.assertEqual(langs.get("de").tokenize("30")[0].roman, "dreissig")  # dreißig, which was dreiig

    def test_two_words_an_ellipsis_links_are_two_words(self):
        # Why Learn Icelandic? (round 2026-11-29): "And...a short while ago, I sent out a survey..."; Grannar, Städdag:
        # "He...isn't here."; each was one word (ogfyrir, hanär), lit across the pause
        words = langs.get("is").tokenize("Og...fyrir stuttu síðan, þá sendi ég út könnun...")
        self.assertEqual([(w.surface, w.written) for w in words[:3]], [("Og...", "og"), ("fyrir", "fyrir"), ("stuttu", "stuttu")])
        self.assertEqual(words[-1].surface, "könnun...")
        self.assertEqual([w.surface for w in langs.get("sv").tokenize("Han...är inte här.")], ["Han...", "är", "inte", "här."])
        self.assertEqual([w.surface for w in langs.get("en").tokenize("Well… I…don't know.")], ["Well…", "I…", "don't", "know."])
        # Replay EP01: 뭐...그 "what...that" is two words; two dots are a stutter or a word broken off, and stay one
        # (아..아니야 "n..no", 괜찮..으면 "if it's o..kay")
        self.assertEqual([w.surface for w in langs.get("ko").tokenize("뭐...그 아..아니야 괜찮..으면")],
                         ["뭐...", "그", "아..아니야", "괜찮..으면"])
        # and in a translation written with spaces
        from learnsubs.text import tokenize_tr
        self.assertEqual([w.surface for w in tokenize_tr("on my Facebook page...not Facebook", "en")],
                         ["on", "my", "Facebook", "page...", "not", "Facebook"])

    def test_greek_numbers_are_spelled_as_counted(self):
        # num2words has no Greek: ours, in the neuter, with 3, 4 and the hundreds feminine before χιλιάδες "thousands"
        self.assertEqual([spaced.greek_number(n) for n in (0, 13, 25, 100, 101, 1984, 3000, 200000, 2500000)],
                         ["μηδέν", "δεκατρία", "είκοσι πέντε", "εκατό", "εκατόν ένα", "χίλια εννιακόσια ογδόντα τέσσερα",
                          "τρεις χιλιάδες", "διακόσιες χιλιάδες", "δύο εκατομμύρια πεντακόσιες χιλιάδες"])
        word = langs.get("el").tokenize("15")[0]
        self.assertEqual((word.written, word.roman), ("δεκαπέντε", "dekapende"))

    def test_vietnamese_numbers_are_spelled_as_said(self):
        # ours, where num2words writes lẻ before any group under a hundred ("hai nghìn lẻ mười một" for 2011)
        self.assertEqual([spaced.vietnamese_number(n) for n in (0, 5, 10, 15, 21, 24, 25, 105, 110, 2005, 2011, 2024, 1984, 1000000, 1005000)],
                         ["không", "năm", "mười", "mười lăm", "hai mươi mốt", "hai mươi bốn", "hai mươi lăm", "một trăm lẻ năm",
                          "một trăm mười", "hai nghìn không trăm lẻ năm", "hai nghìn không trăm mười một",
                          "hai nghìn không trăm hai mươi bốn", "một nghìn chín trăm tám mươi bốn", "một triệu",
                          "một triệu không trăm lẻ năm nghìn"])
        self.assertEqual(spaced.spell_numbers("3,5", "vi", ",").strip(), "ba phẩy năm")  # num2words: ba phẩy năm mươi
        self.assertEqual(spaced.spell_numbers("3,05", "vi", ",").strip(), "ba phẩy không năm")
        self.assertEqual(spaced.spell_numbers("3,5", "el", ",").strip(), "τρία κόμμα πέντε")

    def test_greek_is_written_with_its_accents_and_final_sigma(self):
        self.assertEqual([w.written for w in langs.get("el").tokenize("ΣΟΦΟΣ Γιατί;")], ["σοφος", "γιατί"])

    def test_vietnamese_keeps_its_tone_marks_for_the_aligner_and_a_syllable_is_a_word(self):
        words = langs.get("vi").tokenize("Sinh viên được không?")  # sinh viên "student" is two syllables, written apart
        self.assertEqual([(w.written, w.roman) for w in words], [("sinh", "sinh"), ("viên", "vien"), ("được", "duoc"), ("không", "khong")])

    def test_maori_macrons_are_dropped_for_the_aligner(self):
        words = langs.get("mi").tokenize("Kei te pēhea koe?")
        self.assertEqual([w.roman for w in words], ["kei", "te", "pehea", "koe"])
        self.assertEqual(words[2].core, "pēhea")

    def test_chinese_words_get_pinyin_over_them(self):
        words = langs.get("zh").tokenize("我不知道")
        self.assertEqual([(w.core, w.above) for w in words], [("我", "wǒ"), ("不", "bù"), ("知道", "zhīdào")])
        self.assertEqual(words[2].roman, "zhidao")

    def test_korean_learners_get_its_romanisation(self):
        ko = langs.get("ko")
        words = ko.tokenize("학교에")
        self.assertEqual((words[0].roman, words[0].below), ("haggyoe", ""))  # its letters (Word.roman), and no aid yet
        readings.annotate(ko, [("학교에", words)])
        self.assertEqual(words[0].below, "hakgyo-e")  # the Revised Romanization, as said

    def test_urdu_takes_the_urdu_letter_forms(self):
        self.assertEqual(langs.get("ur").clean("آپ كيسے ہيں"), "آپ کیسے ہیں")


# A few ordinary words in each spoken language, in its own script; and for each language with a number speller, a
# phrase with 15 in it
PLAIN = {
    "zh": "我们回家吧", "yue": "我哋返屋企", "ru": "Я иду домой", "ar": "ذهبت إلى البيت", "en": "The black cat",
    "hi": "घर बहुत दूर", "ur": "میں گھر گیا", "fa": "من خانه رفتم", "es": "El gato negro", "ko": "고양이가 집에 갔다",
    "tr": "Kedi eve gitti", "he": "החתול הלך הביתה", "uk": "Кіт пішов додому", "id": "Kucing itu pulang",
    "pt": "O gato preto", "ja": "猫が家に帰った", "fr": "Le chat noir", "de": "Die schwarze Katze",
    "sw": "Paka mweusi amelala", "mi": "Kei te haere ahau",
    "sv": "Den svarta katten sover", "da": "Den sorte kat sover", "nb": "Den svarte katten sover",
    "is": "Svarti kötturinn sefur",
    "it": "Il gatto nero dorme", "nl": "De zwarte kat slaapt", "vi": "Con mèo đen đang ngủ", "el": "Η μαύρη γάτα κοιμάται",
}
FIFTEEN = {
    "ru": "Мне 15 лет", "ar": "عمري 15 سنة", "en": "I am 15", "fa": "من 15 سال دارم", "es": "Tengo 15 años",
    "ko": "나는 15살이야", "tr": "15 yaşındayım", "he": "אני בן 15", "uk": "Мені 15 років", "id": "Umur saya 15",
    "pt": "Tenho 15 anos", "fr": "J'ai 15 ans", "de": "Ich bin 15", "sw": "Miaka 15", "mi": "15 tau",
    "sv": "Jag är 15 år", "da": "Jeg er 15 år", "nb": "Jeg er 15 år", "is": "Ég er 15 ára",
    "it": "Ho 15 anni", "nl": "Ik ben 15 jaar", "vi": "Tôi 15 tuổi", "el": "Είμαι 15 χρονών",
}


class WrittenTest(unittest.TestCase):
    """Every spoken language gives the aligner each word as written (Word.written), its numbers spelled out where it
    has a speller."""

    def words(self, code, text):
        try:
            lang = langs.get(code)
            return lang.tokenize(lang.clean(text))
        except ImportError as e:  # Cantonese's and Japanese's packages: ./deploy --test has them
            self.skipTest(f"{code}: {e}")

    def test_every_spoken_language_fills_written(self):
        self.assertEqual(set(PLAIN), set(langs.SPOKEN))
        for code in langs.SPOKEN:
            with self.subTest(code):
                words = [w for w in self.words(code, PLAIN[code]) if any(c.isalpha() for c in w.core)]
                self.assertGreaterEqual(len(words), 2)
                self.assertEqual([w.core for w in words if not w.written], [])

    def test_a_language_with_a_number_speller_spells_its_numbers_out(self):
        spelled = [c for c in langs.SPOKEN if langs.REGISTRY[c]["spoken"].get("numbers")]
        self.assertEqual(set(FIFTEEN), set(spelled))
        for code in spelled:
            with self.subTest(code):
                [number] = [w for w in self.words(code, FIFTEEN[code]) if "15" in w.core]
                self.assertTrue(number.written and not re.search(r"\d", number.written), number.written)


class HostRulesTest(unittest.TestCase):
    """The word a spoken word that shows no cell serves (influence.hosts), by its language's rule where it has one."""

    def test_a_japanese_word_serves_the_word_before_it(self):
        host = langs.get("ja").host
        self.assertEqual([host(["猫", "が", "寝る"], k) for k in range(3)], [None, 0, 1])

    def test_chinese_particles_serve_the_word_before_them_and_prepositions_and_adverbs_the_word_after(self):
        host = langs.get("zh").host
        for w in "的 了 着 过 吧 吗 呢 啊 得 地 啦 嘛 呀 哦 哈 呗 的话 而已".split():
            with self.subTest(w):
                self.assertEqual((host(["书", w, "书"], 1), host([w, "书"], 0)), (0, None))
        for w in "把 被 在 给 从 对 跟 向 让 都 也 就 还 才 又 再 很 太 不 没 别".split():
            with self.subTest(w):
                self.assertEqual((host(["书", w, "书"], 1), host(["书", w], 1)), (2, None))
        self.assertEqual([host(["老师", "的", "书"], k) for k in (0, 2)], [langs.ASK, langs.ASK])

    def test_traditional_chinese_words_follow_the_rule_in_their_simplified_form(self):
        host = langs.get("zh").host
        for w in "著 過 嗎 唄 的話".split():
            with self.subTest(w):
                self.assertEqual((host(["書", w, "書"], 1), host([w, "書"], 0)), (0, None))
        for w in "給 從 對 讓 還 沒 別".split():
            with self.subTest(w):
                self.assertEqual((host(["書", w, "書"], 1), host(["書", w], 1)), (2, None))
        self.assertEqual([host(["老師", "的", "書"], k) for k in (0, 2)], [langs.ASK, langs.ASK])
        # 著 is 着 in traditional text alone: in simplified text, and in a zhù word, it is zhù (鲁迅著 "by Lu Xun")
        self.assertEqual((host(["鲁迅", "著"], 1), host(["名", "著", "書"], 1)), (langs.ASK, langs.ASK))

    def test_a_language_without_a_rule_has_none(self):
        self.assertIsNone(langs.get("fr").host)
        self.assertIsNone(langs.get("ko").host)


class NotedWordsTest(unittest.TestCase):
    """The words of a line that play several roles, with the roles a gloss of each chooses between (wordgloss.py)."""

    def test_japanese_particles_have_notes_and_other_words_none(self):
        noted = langs.get("ja").noted
        self.assertEqual(list(noted(["猫", "が", "魚", "の", "骨", "を", "食べる", "か"])), ["が", "の", "か"])
        self.assertEqual(sorted(w for w in "の に が と で も か は を よ ね".split() if noted([w])), sorted("の に が と で も か".split()))
        self.assertTrue(noted(["が"])["が"].startswith("[subject] — "))
        self.assertEqual(noted(["猫", "魚"]), {})

    def test_chinese_words_have_notes_looked_up_in_simplified_form_and_kept_as_written(self):
        noted = langs.get("zh").noted
        self.assertEqual(sorted(w for w in "的 了 吧 呢 就 才 都 还 着 过 吗 把".split() if noted([w])), sorted("的 了 吧 呢 就 才 都 还".split()))
        self.assertEqual(list(noted(["我", "还", "没", "吃", "的", "还"])), ["还", "的"])
        self.assertEqual(noted(["還", "沒", "吃"]), {"還": noted(["还"])["还"]})
        self.assertTrue(noted(["了"])["了"].startswith("[completed] — "))

    def test_cantonese_words_have_notes_their_other_spellings_share_and_are_kept_as_written(self):
        noted = langs.get("yue").noted
        self.assertEqual(sorted(w for w in "嘅 㗎 啊 啦 咯 喎 啫 嘛 呢 嚟 畀 俾 咗 緊 過 都 就 咪 咩 係 嘢".split() if noted([w])),
                         sorted("嘅 㗎 啊 啦 咯 喎 啫 嘛 呢 嚟".split()))
        self.assertEqual(list(noted(["佢", "話", "唔", "嚟", "喎", "畀", "我", "嘅"])), ["嚟", "喎", "嘅"])
        # a transcript's characters carry no tone, and a particle's other spellings play the same roles: one note each
        for spelling, word in (("喇", "啦"), ("囉", "咯"), ("囖", "咯"), ("呀", "啊"), ("吖", "啊"), ("噃", "喎"), ("唧", "啫"),
                               ("嘎", "㗎")):
            with self.subTest(spelling=spelling):
                self.assertEqual(noted(["好", spelling]), {spelling: noted([word])[word]})
        self.assertTrue(noted(["嘅"])["嘅"].startswith("[possessive] — "))
        self.assertEqual(noted(["好", "嘅", "嘢"]), {"嘅": noted(["嘅"])["嘅"]})
        self.assertEqual(noted(["食", "飯"]), {})
        # a supplied simplified source is read as tokenize reads it (in_script): its 啰 is 囉
        self.assertEqual(langs.in_script(langs.get("yue"), "Hans").noted(["係", "啰"]), {"啰": noted(["咯"])["咯"]})

    def test_a_cantonese_particle_character_in_an_ordinary_word_has_no_note(self):
        noted = langs.get("yue").noted
        # 呢 "this" before a measure word, a number, 度 "here" and the like, or itself again; the particle elsewhere,
        # last in its line too
        for line in (["放低", "啊", "呢", "個"], ["我", "呢", "度"], ["呢", "呢", "幾副"], ["呢", "啲", "賣", "㗎"],
                     ["呢", "邊", "都"], ["呢", "排", "好忙"], ["呢", "三", "日"], ["呢", "張", "嘢"]):
            with self.subTest(line=line):
                self.assertNotIn("呢", noted(line))
        for line in (["有咩", "分別", "呢"], ["門面", "靚啲", "呢", "我", "諗"], ["叫", "我", "嚟", "呢", "同", "你"]):
            with self.subTest(line=line):
                self.assertIn("呢", noted(line))
        # a word the tokenizer splits: 喇叭 "horn", 喇嘛 "lama", 升呢 "level up", 啫哩 "jelly"
        self.assertEqual(noted(["按", "喇", "叭"]), {})
        self.assertEqual(noted(["佢", "係", "喇", "嘛"]), {})
        self.assertEqual(noted(["升", "呢", "喇"]), {"喇": noted(["喇"])["喇"]})
        self.assertEqual(noted(["食", "啫", "哩"]), {})
        self.assertIn("喇", noted(["好", "喇"]))

    def test_cantonese_notes_are_all_labels_which_every_translation_language_can_be_told(self):
        # a translation language without the notes written is told notes whose roles are all labels (wordgloss._labels)
        for word in "嘅 㗎 啊 啦 咯 喎 啫 嘛 呢 嚟".split():
            with self.subTest(word=word):
                self.assertTrue(all(role.startswith("[") for role in langs.get("yue").noted([word])[word].split("; ")))

    def test_every_role_of_a_note_is_a_gloss_a_dash_and_when(self):
        for code, words in (("ja", "の に が と で も か"), ("zh", "的 了 吧 呢 就 才 都 还"),
                            ("yue", "嘅 㗎 啊 啦 咯 喎 啫 嘛 呢 嚟")):
            for w in words.split():
                for role in langs.get(code).noted([w])[w].split("; "):
                    with self.subTest(w=w, role=role):
                        self.assertRegex(role, r"^(\[[a-z -]+\]|[a-z][a-z -]*) — \S")

    def test_a_language_without_notes_has_none(self):
        self.assertIsNone(langs.get("fr").noted)
        self.assertIsNone(langs.get("ko").noted)


class ChineseScriptsTest(unittest.TestCase):
    """Traditional text is segmented and read through its simplified form; surfaces stay as written."""

    def words(self, text):
        return [(w.surface, w.above) for w in langs.get("zh").tokenize(text)]

    def test_traditional_is_segmented_and_read_like_simplified(self):
        self.assertEqual(self.words("你快跟著我兩年了"), [
            ("你", "nǐ"), ("快", "kuài"), ("跟著", "gēnzhe"), ("我", "wǒ"), ("兩年", "liǎngnián"), ("了", "le")])
        self.assertEqual(self.words("跟著我說"), [("跟著", "gēnzhe"), ("我", "wǒ"), ("說", "shuō")])
        self.assertEqual(self.words("我可是在幫你還債")[-1], ("還債", "huánzhài"))
        self.assertEqual(self.words("乾淨衛生"), [("乾淨", "gānjìng"), ("衛生", "wèishēng")])
        self.assertEqual(self.words("可惡"), [("可惡", "kěwù")])
        self.assertEqual(self.words("突然犯噁心")[-1], ("噁心", "ěxīn"))

    def test_zhu_words_keep_zhu(self):
        for text, pinyin in (("著名", "zhùmíng"), ("顯著", "xiǎnzhù"), ("土著", "tǔzhù")):
            self.assertEqual(self.words(text), [(text, pinyin)])
        self.assertEqual(self.words("見微知著"), [("見微知著", "jiànwēizhīzhù")])
        self.assertIn(("著書立說", "zhùshūlìshuō"), self.words("他著書立說"))
        self.assertIn(("著作權", "zhùzuòquán"), self.words("這是著作權的問題"))
        self.assertIn(("著作权", "zhùzuòquán"), self.words("这是著作权的问题"))

    def test_zhu_in_traditional_dialogue_is_the_verb_suffix(self):
        for text, word in (("這樣看著有點怪", ("看著", "kànzhe")), ("聽著有道理", ("著", "zhe")), ("拿著有什麼用", ("著", "zhe")),
                           ("他大著膽子說", ("著", "zhe")), ("他看著書睡著了", ("看著", "kànzhe")),
                           ("拿著文件過來", ("著", "zhe")), ("他合著眼睛說話", ("著", "zhe")),
                           ("他不知著急什麼", ("著急", "zháojí")), ("重新著手調查", ("著手", "zhuóshǒu")),
                           ("看著譯文", ("看著", "kànzhe")), ("對著譯者說", ("著", "zhe")), ("討論著呢", ("著", "zhe")),
                           ("夾雜著哭聲", ("夾雜著", "jiāzázhe")), ("他編著謊話", ("編著", "biānzhe")),
                           ("他正翻譯著一本書", ("著", "zhe")), ("你們聽著錄音", ("著", "zhe")),
                           ("你們看著作品", ("看著", "kànzhe")), ("他寫著作業呢", ("著", "zhe")),
                           ("他著有三本書", ("著", "zhe"))):  # the last should be zhù: a known limit
            self.assertIn(word, self.words(text), text)

    def test_zhu_in_simplified_text_is_read_as_before(self):
        for text, pinyin in (("合著", ["hézhù"]), ("译著", ["yìzhù"]), ("著书", ["zhùshū"]),
                           ("他著有三本书", ["tā", "zhù", "yǒu", "sān", "běnshū"]), ("见微知著", ["jiànwēizhīzhù"]),
                           ("著书立说", ["zhùshūlìshuō"]), ("鲁迅著", ["lǔxùn", "zhù"]),
                           ("这本书是他著的", ["zhè", "běnshū", "shì", "tā", "zhù", "de"]), ("著名", ["zhùmíng"]),
                           ("显著", ["xiǎnzhù"]), ("看着我", ["kànzhe", "wǒ"])):
            self.assertEqual([k for _, k in self.words(text)], pinyin, text)
        self.assertEqual(zh.roman("这本书是他著的"), "zhebenshushitazhude")

    def test_traditional_segments_at_the_simplified_boundaries(self):
        cut = lambda t: [len(w.surface) for w in langs.get("zh").tokenize(t)]
        self.assertEqual(cut("希望我們能在雀德遊戲後天公布第三季財報之前"), cut("希望我们能在雀德游戏后天公布第三季财报之前"))

    def test_latin_in_traditional_has_no_pinyin(self):
        words = self.words("這張是EMMA前天晚上十點")
        self.assertIn(("EMMA", ""), words)
        self.assertEqual(words[-1], ("十點", "shídiǎn"))

    def test_mei_guo_duo_jiu_in_both_scripts(self):
        self.assertEqual(self.words("没过多久"), [("没过多久", "méiguòduōjiǔ")])
        self.assertEqual(self.words("沒過多久"), [("沒過多久", "méiguòduōjiǔ")])

    def test_roman_folds_scripts(self):
        self.assertEqual(zh.roman("乾淨衛生"), "ganjingweisheng")
        self.assertEqual(zh.roman("干净卫生"), "ganjingweisheng")

    def test_simplified_is_unchanged(self):
        words = langs.get("zh").tokenize("看你爸还怎么找新租户")
        self.assertEqual([(w.surface, w.core, w.above, w.roman) for w in words], [
            ("看", "看", "kàn", "kan"), ("你", "你", "nǐ", "ni"), ("爸", "爸", "bà", "ba"), ("还", "还", "hái", "hai"),
            ("怎么", "怎么", "zěnme", "zenme"), ("找", "找", "zhǎo", "zhao"), ("新", "新", "xīn", "xin"),
            ("租户", "租户", "zūhù", "zuhu")])
        self.assertEqual(self.words("你快跟着我两年了"), [
            ("你", "nǐ"), ("快", "kuài"), ("跟着", "gēnzhe"), ("我", "wǒ"), ("两年", "liǎngnián"), ("了", "le")])
        self.assertEqual(self.words("干净卫生"), [("干净", "gānjìng"), ("卫生", "wèishēng")])
        self.assertEqual(self.words("你干嘛"), [("你", "nǐ"), ("干嘛", "gànmá")])
        self.assertEqual(self.words("我很着急"), [("我", "wǒ"), ("很着急", "hěnzháojí")])
        self.assertEqual(self.words("他著名的作品"), [("他", "tā"), ("著名", "zhùmíng"), ("的", "de"), ("作品", "zuòpǐn")])
        self.assertEqual(zh.roman("看你爸还怎么找新租户"), "kannibahaizenmezhaoxinzuhu")

    def test_punctuation_and_latin_stay_as_written(self):
        tokenize = langs.get("zh").tokenize
        self.assertEqual(tokenize(""), [])
        self.assertEqual(tokenize("！？"), [])
        self.assertEqual([(w.surface, w.core, w.above) for w in tokenize("OK, fine!")], [("OK,", "OK", ""), ("fine!", "fine", "")])
        self.assertEqual([(w.surface, w.core, w.above) for w in tokenize("“你好！”他說。")], [
            ("“你好！”", "你好", "nǐhǎo"), ("他", "他", "tā"), ("說。", "說", "shuō")])
        words = tokenize("（音乐）你好，ＡＩ １２個小時！")
        self.assertEqual([(w.surface, w.core) for w in words], [
            ("（音乐）", "音乐"), ("你好，", "你好"), ("ＡＩ", "ＡＩ"), ("１２", "１２"), ("個", "個"), ("小時！", "小時")])
        self.assertEqual(words[3].above, "shí'èr")

    def test_years_are_read_digit_by_digit(self):
        readings = lambda t: [k for _, k in self.words(t)]
        self.assertEqual(readings("2023年"), ["èrlíng'èrsān", "nián"])
        self.assertEqual(readings("1998年"), ["yījiǔjiǔbā", "nián"])
        self.assertEqual(readings("2023年12月"), ["èrlíng'èrsān", "nián", "shí'èr", "yuè"])
        self.assertEqual(readings("在2023 年的时候")[:3], ["zài", "èrlíng'èrsān", "nián"])
        self.assertEqual(zh.roman("2023年"), "erlingersannian")
        self.assertEqual(zh.roman("2023年12月"), "erlingersannianshieryue")
        self.assertEqual(zh.roman("1980年代"), "yijiubalingniandai")
        # A duration, or a number we can't tell from one, stays a number: two-digit years (98年) are left too.
        for text, reading in (("3年", "sān"), ("过了3年", "sān"), ("10年前", "shí"), ("98年", "jiǔshíbā"),
                              ("80年代", "bāshí"), ("999年", "jiǔbǎijiǔshíjiǔ"), ("3000年", "sānqiān"),
                              ("12023年", "yīwàn'èrqiānlíng'èrshísān")):
            self.assertIn(reading, readings(text), text)
        self.assertEqual(readings("三年"), ["sānnián"])
        self.assertEqual(zh.roman("3年"), "sannian")

    def test_percentages_are_read_as_bai_fen_zhi(self):
        words = langs.get("zh").tokenize("10%的人")
        self.assertEqual([(w.surface, w.core, w.above, w.roman) for w in words][0], ("10%", "10", "bǎifēnzhīshí", "baifenzhishi"))
        for text, word in (("100%", ("100%", "bǎifēnzhīyìbǎi")), ("0.5%", ("0.5%", "bǎifēnzhīlíngdiǎnwǔ")),
                           ("3.5%", ("3.5%", "bǎifēnzhīsāndiǎnwǔ")), ("15％", ("15％", "bǎifēnzhīshíwǔ")),
                           ("增長10%", ("10%", "bǎifēnzhīshí")), ("10%的人們", ("10%", "bǎifēnzhīshí")),
                           ("10 %", ("10 %", "bǎifēnzhīshí"))):
            self.assertIn(word, self.words(text), text)
        self.assertEqual(zh.roman("增長10%"), "zengzhangbaifenzhishi")
        self.assertEqual(zh.roman("１５％的人"), "baifenzhishiwuderen")

    def test_other_numbers_read_as_before(self):
        tokenize = langs.get("zh").tokenize
        self.assertEqual(tokenize("3")[0].roman, "san")
        self.assertEqual(zh.roman("3.5元"), "sandianwuyuan")
        words = tokenize("１２個小時")
        self.assertEqual((words[0].surface, words[0].core, words[0].above), ("１２", "１２", "shí'èr"))
        self.assertEqual([(w.surface, w.above) for w in tokenize("Wi-Fi 6")], [("Wi-", ""), ("Fi", ""), ("6", "liù")])

    def test_analysis_keeps_positions(self):
        for text in ("你快跟著我兩年了", "跟著我說", "我可是在幫你還債", "乾淨衛生", "可惡", "著名", "顯著", "土著", "沒過多久",
                     "希望我們能在雀德遊戲後天公布第三季財報之前", "這張是EMMA前天晚上十點", "看你爸还怎么找新租户", ""):
            self.assertEqual(len(zh._analysis(text)), len(text), text)
        self.assertEqual(zh._analysis("看你爸还怎么找新租户"), "看你爸还怎么找新租户")
        self.assertEqual(zh._analysis("１２ＡＩｂ，（好）"), "12AIb，（好）")
        self.assertEqual(zh._analysis("跟著他，顯著，著急"), "跟着他，显著，着急")
        self.assertEqual(zh._analysis("跟著我"), "跟著我")  # nothing else traditional: read as simplified
        with unittest.mock.patch.object(zh._T2S, "convert", lambda t: t + "x"):
            self.assertEqual(zh._analysis("跟著他說１２"), "跟著他說12")


class ChineseCleanTest(unittest.TestCase):
    """Lyric lines (♪…♪) leave Chinese cues, and so do speaker dashes inside a line."""

    def test_a_line_wrapped_in_notes_is_a_lyric_and_is_dropped(self):
        self.assertEqual(zh.clean("♪I got lost in the history that I'm living in♪"), "")
        self.assertEqual(zh.clean("♪無意識看了看我的右手♪"), "")
        self.assertEqual(zh.clean(" ♫ 无意识看了看我的右手 ♪ "), "")
        self.assertEqual(zh.clean("♪無意識看了看我的右手♪\\N你來了"), "你來了")
        self.assertEqual(zh.clean("你來了\n♪無意識看了看我的右手♪"), "你來了")

    def test_a_line_with_a_note_inside_keeps_its_words(self):
        self.assertEqual(zh.clean("星空下才能看清你的臉 yay♪"), "星空下才能看清你的臉 yay")
        self.assertEqual(zh.clean("♪星空下才能看清你的臉"), "星空下才能看清你的臉")

    def test_a_speaker_dash_inside_a_line_is_dropped(self):
        self.assertEqual(zh.clean("昨晚在城郊河內發現一具女屍 - 陸光呢"), "昨晚在城郊河內發現一具女屍 陸光呢")
        self.assertEqual(zh.clean("我... -听我的"), "我... 听我的")
        self.assertEqual(zh.clean("好 —走吧"), "好 走吧")
        self.assertEqual(zh.clean("-听我的"), "听我的")
        self.assertEqual(zh.clean("- 你好\\N- 再见"), "你好 再见")

    def test_a_minus_sign_keeps_its_dash(self):
        for text in ("气温 -5度", "零下 -5 度", "比分 3 -2", "相差 2 - 3 天", "气温 －5度", "相差 2 – 3 天"):
            self.assertEqual(zh.clean(text), text)
        # A speaker dash before a line that starts with a digit still goes when the words before it aren't a number.
        self.assertEqual(zh.clean("女屍 - 3個人"), "女屍 3個人")
        self.assertEqual(zh.clean("第2 - 你來"), "第2 你來")

    def test_a_lyric_line_behind_a_speaker_dash_is_dropped(self):
        self.assertEqual(zh.clean("- ♪無意識看了看我的右手♪"), "")
        self.assertEqual(zh.clean("-♪無意識看了看我的右手♪"), "")
        self.assertEqual(zh.clean("-♪無意識看了看我的右手♪\\N-你來了"), "你來了")
        self.assertEqual(zh.clean("♪-你好"), "你好")
        self.assertEqual(zh.clean("-♪你好"), "你好")

    def test_hyphens_inside_words_stay(self):
        for text in ("這張是EMMA前天晚上十點", "連上Wi-Fi了", "我看K-ON", "2023-12-03那天", "一個e-mail", "他說 ——我不去"):
            self.assertEqual(zh.clean(text), text)

    def test_lyric_only_cues_leave_the_source(self):
        srt = ("1\n00:00:01,000 --> 00:00:02,000\n♪無意識看了看我的右手♪\n\n"
               "2\n00:00:03,000 --> 00:00:04,000\n♪無意識看了看我的右手♪\n你來了\n\n"
               "3\n00:00:05,000 --> 00:00:06,000\n星空下才能看清你的臉 yay♪\n\n"
               "4\n00:00:07,000 --> 00:00:08,000\n{\\an8}♪I got lost in the history♪\n\n")
        with tempfile.TemporaryDirectory() as d:
            path = Path(d) / "src.srt"
            path.write_text(srt, encoding="utf-8")
            cues = load_cues(path, zh.clean)
        self.assertEqual([(c.start, c.text) for c in cues], [(3000, "你來了"), (5000, "星空下才能看清你的臉 yay")])


class ReadingAidsTest(unittest.TestCase):
    lang = SimpleNamespace(name="Arabic", asks=("harakat", "a transliteration"), aids={})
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
        ru = SimpleNamespace(name="Russian", asks=("stress", None), aids={})
        self.assertEqual(readings._accept(ru, [SimpleNamespace(core="туда"), SimpleNamespace(core="ещё")],
                                          ["туда́", "ещё"]), [("туда́", ""), ("", "")])

    def test_languages_without_aids_cost_nothing(self):
        self.assertEqual(readings.annotate(langs.get("es"), [("Hola", [])])["cost"], 0.0)

    def test_only_llm_written_aids_are_asked_for(self):
        ko, ru = langs.get("ko"), langs.get("ru")
        self.assertEqual(ko.asks, (None, None))  # its romanisation is a library's (langs/ko_roman.py)
        with unittest.mock.patch.object(readings, "_annotate", side_effect=AssertionError("asked an LLM")):
            self.assertEqual(readings.annotate(ko, [("학교에", ko.tokenize("학교에"))])["cost"], 0.0)
        self.assertTrue(ru.asks[0].startswith("a combining acute accent"))
        self.assertIsNone(ru.asks[1])


class RegistryTest(unittest.TestCase):
    def test_the_spoken_list_names_the_languages_with_a_spoken_record(self):
        self.assertEqual(set(langs.SPOKEN), {code for code, e in langs.REGISTRY.items() if "spoken" in e})
        self.assertEqual(len(langs.SPOKEN), len(set(langs.SPOKEN)))

    def test_an_aid_has_a_prompt_only_where_an_llm_writes_it(self):
        for code in langs.SPOKEN:
            aids = langs.REGISTRY[code]["spoken"].get("aids", {})
            self.assertLessEqual(set(aids), {"above", "below"}, code)
            for where, aid in aids.items():
                with self.subTest(code=code, aid=where):
                    self.assertIn(aid["by"], ("module", "aligner", "llm", "library"))
                    self.assertEqual("library" in aid, aid["by"] == "library")
                    self.assertEqual("ask" in aid, aid["by"] == "llm")
                    self.assertTrue(aid["id"])
                    self.assertEqual(aid.get("draw"), None if where == "below" else aid["draw"])
                    if where == "above":
                        self.assertIn(aid["draw"], ("ruby", "inline"))

    def test_a_language_can_be_a_key_and_its_aids_cannot_be_changed(self):
        # a Lang is frozen: it holds the record's aids to read, not the registry's own dicts to write
        fa = langs.get("fa")
        self.assertEqual({fa: 1}[langs.get("fa")], 1)
        self.assertEqual(hash(langs.get("en")), hash(langs.get("en")))
        with self.assertRaises(TypeError):
            fa.aids["above"] = {}
        with self.assertRaises(TypeError):
            fa.aids["above"]["ask"] = "anything"
        self.assertEqual(langs.REGISTRY["fa"]["spoken"]["aids"]["above"]["id"], "vowels")
        self.assertEqual(dict(langs.get("en").aids), {})

    def test_a_language_without_a_record_is_refused(self):
        with self.assertRaisesRegex(ValueError, "'pl'"):
            langs.get("pl")
        with self.assertRaisesRegex(ValueError, "'xx'"):
            langs.get("xx")


class ReadinessTest(unittest.TestCase):
    """What was checked for each language, as languages.json records it (docs/language-support.md has the runs)."""
    LEVELS = {"transcribe": ("film", "unscripted", "read"), "align": ("film", "read", "none"),
              "influence": ("set", "none"), "aids": ("library", "unmeasured")}

    def test_every_spoken_language_says_what_was_checked(self):
        for code in langs.SPOKEN:
            record = langs.REGISTRY[code]["spoken"]
            with self.subTest(code):
                checked, aids = record["checked"], record.get("aids", {})
                self.assertEqual(set(checked), {"transcribe", "align", "influence"} | ({"aids"} if aids else set()))
                for what, level in checked.items():
                    self.assertIn(level, self.LEVELS[what], what)
                if aids:  # aids a model writes haven't been measured against a reference; code's are a library's
                    self.assertEqual(checked["aids"] == "unmeasured", any(a["by"] == "llm" for a in aids.values()))

    def test_the_values_are_what_was_measured(self):
        checked = {code: langs.REGISTRY[code]["spoken"]["checked"] for code in langs.SPOKEN}
        by = lambda what, level: sorted(code for code, c in checked.items() if c[what] == level)
        self.assertEqual(by("transcribe", "film"), ["ja"])
        self.assertEqual(by("transcribe", "read"), ["da", "el", "id", "is", "it", "mi", "nb", "nl", "sv", "uk", "vi"])
        self.assertEqual(by("align", "film"), ["ja", "yue"])
        self.assertEqual(by("align", "none"), ["mi"])
        self.assertEqual(by("influence", "set"), sorted(set(langs.SPOKEN) - {"yue"}))

    def test_a_gloss_target_says_only_what_is_known(self):
        sampled = sorted(code for code, e in langs.REGISTRY.items() if "gloss" in e)
        self.assertEqual(sampled, sorted("sr ka sq ga lo km my de am mn".split()))
        self.assertEqual({langs.REGISTRY[code]["gloss"] for code in sampled}, {"sample"})

    def test_the_language_notes_hold_the_generated_table(self):
        from learnsubs.langs.__main__ import table
        doc = (Path(__file__).parents[1] / "docs" / "language-support.md").read_text(encoding="utf-8")
        start, end = "<!-- generated by: python -m learnsubs.langs -->\n", "<!-- end generated -->"
        self.assertIn(start, doc)
        self.assertEqual(doc.split(start)[1].split(end)[0], table() + "\n")
        self.assertEqual(len(table().splitlines()), 2 + len(langs.SPOKEN))


class TranscriptTagsTest(unittest.TestCase):
    def test_scribe_audio_event_tags_are_removed(self):
        self.assertEqual(transcribe.EVENT.sub("", "سلام [music] خوبی؟ (laughs)"), "سلام خوبی؟")
        self.assertTrue(transcribe.EVENT.fullmatch("[outro jingle]"))


if __name__ == "__main__":
    unittest.main()
