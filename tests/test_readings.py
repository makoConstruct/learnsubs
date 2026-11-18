"""readings._accept: which of the model's answers become a word's reading aids, from the answers of round 2026-11-18
(work/pipeline-rounds/2026-11-18: tedx-yanai-he, undergroundms-e01-he)."""
import unicodedata
import unittest

from learnsubs import langs, readings


def accept(code, line, answers):
    lang = langs.get(code)
    return readings._accept(lang, lang.tokenize(line), answers)


class HebrewMatresTest(unittest.TestCase):
    """The subtitles spell a vowel with a vav or yod that the model's pointed form leaves out (it points the word as a
    pointed text spells it): the letters are put back, so the word keeps its subtitle's spelling."""

    def test_a_holam_goes_onto_the_vav_the_subtitle_writes(self):
        # "Already then I believed that brain research would teach us a new language about ourselves." (tedx-yanai-he)
        got = accept("he", "כבר אז האמנתי שחקר המוח ילמד אותנו שפה חדשה על עצמנו.",
                     [["כְּבָר", "kvar"], ["אָז", "az"], ["הֶאֱמַנְתִּי", "he'emanti"], ["שֶׁחֵקֶר", "shecheker"],
                      ["הַמֹּחַ", "hamoach"], ["יְלַמֵּד", "yelamed"], ["אוֹתָנוּ", "otanu"], ["שָׂפָה", "safa"],
                      ["חֲדָשָׁה", "chadasha"], ["עַל", "al"], ["עַצְמֵנוּ", "atsmenu"]])
        self.assertEqual(got[4], ("הַמּוֹחַ", "hamoach"))  # the brain
        # "Everything is vanity of vanities, everything is nonsense" (undergroundms-e01-he, a rap lyric)
        got = accept("he", "הכול הבל הבלים, הכול שטויות",
                     [["הַכֹּל", "hakol"], ["הֶבֶל", "hevel"], ["הֲבָלִים", "havalim"], ["הַכֹּל", "hakol"],
                      ["שְׁטֻיּוֹת", "shtuyot"]])
        self.assertEqual([f for f, _ in got], ["הַכּוֹל", "הֶבֶל", "הֲבָלִים", "הַכּוֹל", "שְׁטוּיּוֹת"])

    def test_a_qamats_said_o_is_a_holam_on_the_vav_and_a_qubbutz_a_shuruk(self):
        # "genes that have the potential to affect the strength of the brain's activity" (tedx-yanai-he)
        got = accept("he", "אלו גנים שיש להם פוטנציאל להשפיע על עוצמת הפעילות של המוח.",
                     [["אֵלּוּ", "elu"], ["גֵּנִים", "genim"], ["שֶׁיֵּשׁ", "sheyesh"], ["לָהֶם", "lahem"],
                      ["פּוֹטֶנְצְיָאל", "potentsyal"], ["לְהַשְׁפִּיעַ", "lehashpia"], ["עַל", "al"],
                      ["עָצְמַת", "otsmat"], ["הַפְּעִילוּת", "hape'ilut"], ["שֶׁל", "shel"], ["הַמֹּחַ", "hamoach"]])
        self.assertEqual(got[7][0], "עוֹצְמַת")  # strength
        self.assertEqual(readings._matres("מְאֻבְחֶנֶת", "מאובחנת", "וי"), "מְאוּבְחֶנֶת")  # diagnosed

    def test_a_yod_goes_after_its_hiriq_and_a_doubled_letter_before_the_pointed_one(self):
        self.assertEqual(readings._matres("הַשִּׁנּוּיִים", "השינויים", "וי"), "הַשִּׁינּוּיִים")  # the changes
        # "I'm cancelling your membership of the mikveh," (undergroundms-e01-he)
        got = accept("he", "אני מבטל לך את המינוי של המקווה,",
                     [["אֲנִי", "ani"], ["מְבַטֵּל", "mevatel"], ["לְךָ", "lekha"], ["אֶת", "et"],
                      ["הַמִּנּוּי", "haminui"], ["שֶׁל", "shel"], ["הַמִּקְוֶה", "hamikve"]])
        self.assertEqual(got[4][0], "הַמִּינּוּי")
        self.assertEqual(got[6][0], "הַמִּקְווֶה")
        self.assertEqual(readings._matres("קַיֶּמֶת", "קיימת", "וי"), "קַייֶּמֶת")  # exists

    def test_a_letter_the_form_does_not_say_is_another_word(self):
        # נגיד "let's say" pointed as נֶגֶד "against": a yod after a segol is no mater
        self.assertIsNone(readings._matres("נֶגֶד", "נגיד", "וי"))
        # לטיפולים "to treatments" pointed לִטְפוּלִים: the yod would follow a sheva
        self.assertIsNone(readings._matres("לִטְפוּלִים", "לטיפולים", "וי"))
        self.assertIsNone(readings._matres("אֲנִי", "ואני", "וי"))  # "and I" as "I"
        # שקרי "false" pointed as שַׁקְרָן "liar": other letters, dropped as before
        self.assertEqual(accept("he", "שקרי", [["שַׁקְרָן", "shakran"]]), [("", "shakran")])

    def test_the_word_keeps_its_letters(self):
        for form, word in (("הַמֹּחַ", "המוח"), ("הַשִּׁנּוּיִים", "השינויים"), ("מִקְוֶה", "מקווה"), ("הַי", "היי"),
                           ("יֵאוּשׁ", "ייאוש"), ("עָלַי", "עליי")):
            got = readings._matres(form, word, "וי")
            self.assertEqual(readings._bare(got), word, form)
            self.assertEqual(got, unicodedata.normalize("NFC", got))


class RussianStressTest(unittest.TestCase):
    """A stress mark is one acute on a vowel of each part of a word of more than one vowel; ё is stressed itself."""

    def test_a_word_of_one_vowel_gets_none(self):
        # "transferred a young boy of 16 from Dima Rogachev's centre." (tedx-federmesser-ru)
        got = accept("ru", "перевели молодого мальчишку 16-летнего из центра Димы Рогачёва.",
                     ["перевелѝ", "молодо́го", "мальчи́шку", "16-ле́тнего", "и́з", "це́нтра", "Ди́мы", "Рогачёва"])
        self.assertEqual([f for f, _ in got], ["", "молодо́го", "мальчи́шку", "16-ле́тнего", "", "це́нтра", "Ди́мы", ""])

    def test_a_grave_or_two_stresses_are_no_stress_mark(self):
        self.assertEqual(readings._stress("перевелѝ", "перевели", langs.get("ru").aids["above"]),
                         ("", "not a stress mark"))  # transferred
        # "I can't carry out the most responsible tests God knows where." (nofilms-1967-ru)
        got = accept("ru", "Я не могу проводить ответственнейшие испытания чёрт знает где.",
                     ["Я", "не", "могу́", "проводи́ть", "отве́тственне́йшие", "испыта́ния", "чёрт", "зна́ет", "где"])
        self.assertEqual(got[4], ("", ""))
        # "Scientific research work": one stress in each part of a hyphenated word (nofilms-1967-ru)
        got = accept("ru", "НИР? Это сокращенно научно-исследовательская работа.",
                     ["НИР", "Э́то", "сокращённо", "нау́чно-иссле́довательская", "рабо́та"])
        self.assertEqual([f for f, _ in got], ["", "Э́то", "сокращённо", "нау́чно-иссле́довательская", "рабо́та"])

    def test_a_word_with_e_umlaut_needs_no_acute(self):
        # "She lived a very hard life, and she understood," (tedx-federmesser-ru)
        got = accept("ru", "Она очень тяжёлую жизнь прожила, и она понимала,",
                     ["Она́", "о́чень", "тяжёлу́ю", "жизнь", "прожила́", "и", "она́", "понима́ла"])
        self.assertEqual(got[2], ("", ""))
        self.assertEqual(readings._stress("тяжёлу́ю", "тяжелую", langs.get("ru").aids["above"]),
                         ("тяжёлую", "stressed by ё"))


class KoreanRomanizationTest(unittest.TestCase):
    """Korean's line under is the Revised Romanization as the words are said (replay-e01-ko, sebasi-namina-ko), not
    the aligner's letter-by-letter uroman (wai, coinjong)."""

    def test_the_letters_as_rr_writes_them(self):
        from learnsubs.langs import ko_roman
        for word, rr in (("왜", "wae"), ("초인종", "choinjong"), ("친하게", "chinhage"), ("그때", "geuttae"),
                         ("윤동주의", "yundongjuui"), ("박수", "baksu"), ("돼지야", "dwaejiya")):
            self.assertEqual(ko_roman.romanise(word), rr, word)

    def test_the_sound_changes_inside_a_word(self):
        from learnsubs.langs import ko_roman
        for word, rr in (("없는", "eomneun"), ("있냐면", "innyamyeon"), ("들릴", "deullil"), ("찾아", "chaja"),
                         ("들립니다", "deullimnida"), ("알았지", "aratji"), ("않으니까요", "aneunikkayo"),
                         ("닫는", "danneun"), ("동물이에요", "dongmurieyo")):
            self.assertEqual(ko_roman.romanise(word), rr, word)

    def test_what_isnt_hangul_is_kept_or_has_none(self):
        from learnsubs.langs import ko_roman
        self.assertEqual(ko_roman.romanise("5대5"), "5dae5")  # "5 to 5": the library alone drops the digits
        self.assertEqual(ko_roman.romanise("가-깜빡했다"), "ga-kkamppakhaetda")  # "I f- forgot"
        self.assertEqual(ko_roman.romanise("DNA"), "")
        self.assertEqual(ko_roman.romanise("ㅋㅋ"), "")  # the library has no rule for lone jamo

    def test_a_line_gets_it_free(self):
        ko = langs.get("ko")
        words = ko.tokenize("근데 하영아")  # "But Hayoung" (replay-e01-ko)
        got = readings.annotate(ko, [("근데 하영아", words)])
        self.assertEqual((got["cost"], [w.below for w in words]), (0.0, ["geunde", "hayeong-a"]))


if __name__ == "__main__":
    unittest.main()
