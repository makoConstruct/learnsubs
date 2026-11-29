"""Supplied subtitles in a spoken language written with spaces, read as the source (ingest.as_srt): who made them is not
said. Lines are copied from the first Russian, Korean and Hebrew films (round 2026-11-18: nofilms-1967-ru,
tedx-federmesser-ru, sebasi-namina-ko, undergroundms-e01-he, tedx-yanai-he), with English beside each."""
import json
import tempfile
import unittest
from pathlib import Path

import pysubs2

from learnsubs import ingest, langs, trace
from learnsubs.text import canon, load_cues


def write(path: Path, events):
    subs = pysubs2.SSAFile()
    subs.events = [pysubs2.SSAEvent(start=a, end=b, text=t) for a, b, t in events]
    subs.save(str(path), format_="srt")


class Reader(unittest.TestCase):
    def convert(self, events, code):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.d = d = Path(temp.name)
        write(d / "native.srt", events)
        lang = langs.get(code)
        with trace.recording(d):
            ingest.as_srt(d / "native.srt", d / "src.srt", lang=lang)
        rows = [json.loads(line) for line in (d / "trace.jsonl").read_text().splitlines()]
        self.read = next(r for r in rows if r["kind"] == "ingest.read")
        return [(c.start, c.end, canon(c.raw)) for c in load_cues(d / "src.srt", lang.clean)]

    def dropped(self, why):
        return [x["text"] for x in self.read["dropped"] if x["why"] == why]


class CreditTest(Reader):
    """A line at the file's start or end naming who wrote, translated or edited the subtitles is not said: TED's
    translator and editor at 0:00-0:07, an uploader's credit and link as the last line. Aligned, it was put on silence
    (word scores 0.00-0.23) and glossed into the first sentence."""

    def test_ted_credit_at_the_start_is_not_said(self):
        # Translator: Olga Lazareva / Editor: Olga Mansurova; then "Scary, right? A nightmare — / working in a hospice,
        # everyone dies,"
        self.assertEqual(self.convert([
            (0, 7000, "Переводчик: Olga Lazareva\nРедактор: Olga Mansurova"),
            (8570, 11920, "Страшно, да? Кошмар —\nв хосписе работать, все умирают,"),
        ], "ru"), [(8570, 11920, "Страшно, да? Кошмар —\nв хосписе работать, все умирают,")])
        self.assertEqual(self.dropped("credit"), ["Переводчик: Olga Lazareva\nРедактор: Olga Mansurova"])

    def test_hebrew_ted_credit_under_the_first_line_is_not_said(self):
        # Transcription: Gavriella Pollack / Editing: Adham Tarek; then "It is hard for me to understand my sister."
        self.assertEqual(self.convert([
            (0, 7000, "תמלול: Gavriella Pollack\nעריכה: Adham Tarek"),
            (5196, 6556, "קשה לי להבין את אחותי."),
            (7876, 10556, "קשה לי לדעת מה היא מרגישה וחושבת."),
        ], "he")[0], (5196, 6556, "קשה לי להבין את אחותי."))
        self.assertEqual(self.dropped("credit"), ["תמלול: Gavriella Pollack\nעריכה: Adham Tarek"])

    def test_an_uploaders_credit_and_link_at_the_end_are_not_said(self):
        # "This, it seems, is no longer the research lab."; then Subtitles: Yuri Belov, 2024 / linkedin.com/in/belov
        self.assertEqual(self.convert([
            (849494, 850558, "Это..."),
            (851411, 854697, "Это, кажется, уже не НИР."),
            (906644, 909139, "Субтитры: Юрий Белов, 2024\nlinkedin.com/in/belov"),
        ], "ru")[-1], (851411, 854697, "Это, кажется, уже не НИР."))
        self.assertEqual(self.dropped("credit"), ["Субтитры: Юрий Белов, 2024\nlinkedin.com/in/belov"])

    def test_a_few_words_under_a_credit_row_are_the_credits_too(self):
        # Grannar, Städdag (round 2026-11-29): "It's so nice in the yard."; then UR's last line, Swedish subtitling:
        # Per Lundgren / Iyuno for UR, whose second row has no colon: it was aligned onto the closing music
        self.assertEqual(self.convert([
            (240240, 243520, "Vad fint det blev på gården."),
            (256120, 260118, "Svensktextning: Per Lundgren\nIyuno för UR"),
        ], "sv"), [(240240, 243520, "Vad fint det blev på gården.")])
        self.assertEqual(self.dropped("credit"), ["Svensktextning: Per Lundgren\nIyuno för UR"])
        # not under TED's shape, where no credit word says the row is one; nor a sign read out with a colon in it
        # ("At ten: everyone cleans the yard.", the film's second line)
        self.assertFalse(ingest.credit_line("Narrator: John Smith\nlong ago", (), first_at_0=True))
        self.assertFalse(ingest.credit_line('"Klockan tio: alla städar gården."', langs.get("sv").credits, first_at_0=False))

    def test_teds_shape_is_a_credit_at_0_ms_in_a_language_whose_words_are_not_known(self):
        # The English track of the same talk, read as an English source: TED writes it in every language.
        self.convert([(0, 7000, "Translator: Maria Amelchenko\nReviewer: Yulia Kallistratova"),
                      (8570, 11920, "Scary, eh? Working in a hospice\nis a nightmare, everyone's dying,")], "en")
        self.assertEqual(self.dropped("credit"), ["Translator: Maria Amelchenko\nReviewer: Yulia Kallistratova"])

    def test_speech_with_a_colon_at_the_start_is_said(self):
        # She: "You understand, we went into the ward. / She says: "Sasha died."" (TEDx, reported speech)
        lines = [(0, 2000, "Она: «Вы понимаете, мы заехали в палату."), (3000, 5000, "Она говорит: «Саша умер».")]
        self.assertEqual([t for _, _, t in self.convert(lines, "ru")], [t for _, _, t in lines])
        self.assertEqual(self.dropped("credit"), [])

    def test_a_name_after_a_word_that_is_no_credit_is_said_away_from_0_ms(self):
        # A speaker and a name: only at the file's very start (0 ms) is TED's shape a credit
        lines = [(1000, 2000, "Mother: Lucy Smith"), (3000, 5000, "Hello.")]
        self.assertEqual(len(self.convert(lines, "en")), 2)

    def test_a_credit_inside_the_file_is_left_to_the_other_rules(self):
        lines = [(0, 2000, "Алло. Кого? Сейчас."), (3000, 5000, "Субтитры: Юрий Белов, 2024"),
                 (6000, 7000, "Мам! Это Люську.")]  # Hello. Who? Just a moment. / Mom! It's for Lyuska.
        self.assertEqual(len(self.convert(lines, "ru")), 3)

    def test_a_line_that_is_only_an_ad_for_a_site_is_not_said(self):
        # Poor Things (YTS): "Downloaded from / YTS.MX", "Official YIFY movies site: / YTS.MX", then the film
        self.convert([(2000, 5000, "Downloaded from\nYTS.MX"), (8000, 11000, "Official YIFY movies site:\nYTS.MX"),
                      (60000, 62000, "Felicity...")], "en")
        self.assertEqual(self.dropped("credit"), ["Downloaded from\nYTS.MX", "Official YIFY movies site:\nYTS.MX"])

    def test_a_translations_credits_are_not_translations(self):
        # The English tracks beside the Russian films; a translation's language isn't told, so every language's credit
        # words are looked for. The TED one was a page of its own over the silence before the talk.
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        d = Path(temp.name)
        write(d / "tr.subs", [(0, 7000, "Translator: Maria Amelchenko\nReviewer: Yulia Kallistratova"),
                              (8570, 11920, "Scary, eh? Working in a hospice\nis a nightmare, everyone's dying,"),
                              (906644, 909139, "Subtitles: Iouri Belov, 2024\nlinkedin.com/in/belov")])
        with trace.recording(d):
            ingest.as_srt(d / "tr.subs", d / "tr.srt")
        read = next(json.loads(r) for r in (d / "trace.jsonl").read_text().splitlines() if '"ingest.read"' in r)
        self.assertEqual([x["text"] for x in read["dropped"] if x["why"] == "credit"],
                         ["Translator: Maria Amelchenko\nReviewer: Yulia Kallistratova",
                          "Subtitles: Iouri Belov, 2024\nlinkedin.com/in/belov"])
        self.assertEqual([e.start for e in pysubs2.load(str(d / "tr.srt"))], [8570])

    def test_every_line_a_credit_drops_none(self):
        self.convert([(0, 7000, "Переводчик: Olga Lazareva")], "ru")
        self.assertEqual(self.dropped("credit"), [])


class ShownTest(Reader):
    """What a line of a spaced language's subtitles shows that isn't said (spaced.shown): the aligner was never given
    it (spaced.clean), but it stayed in the shown text, and each was an invariant's FAIL."""

    def test_a_note_in_square_brackets_at_a_rows_start_is_not_shown(self):
        # [voice] Interesting! Very interesting.
        self.assertEqual(self.convert([(101444, 103500, "[голос] Интересная! Очень интересная.")], "ru"),
                         [(101444, 103500, "Интересная! Очень интересная.")])
        self.assertEqual([(c["text"], c["now"], c["why"]) for c in self.read["changed"]],
                         [("[голос] Интересная! Очень интересная.", "Интересная! Очень интересная.", "label")])
        # [music] and the English lyric sung under it, which stays said as a lyric between ♪ does
        self.assertEqual(self.convert([(1001590, 1009000, "[음악] Some where over the rainbow way of high")], "ko"),
                         [(1001590, 1009000, "Some where over the rainbow way of high")])

    def test_a_note_in_brackets_after_the_rows_sentence_is_not_shown(self):
        # Kan writes the Hebrew for a Yiddish word after it: "Shaygetz! (Sheketz)", the one parenthesis inside a row of
        # either Hebrew film
        self.assertEqual(self.convert([(76880, 78500, "שייגעץ! (שקץ) ")], "he"), [(76880, 78500, "שייגעץ!")])
        self.assertEqual([c["why"] for c in self.read["changed"]], ["bracket"])

    def test_a_starred_correction_in_brackets_is_not_shown_wherever_it_is(self):
        # Why Learn Icelandic? 1:41.6 (round 2026-11-29): the speaker, a learner, corrects his own case after the word
        # he said: "But as we see from this (*this, in the dative) survey..."
        self.assertEqual(self.convert([(101600, 104500, "En eins og við sjáum frá þessa (*þessari) könnun...")], "is"),
                         [(101600, 104500, "En eins og við sjáum frá þessa könnun...")])
        self.assertEqual([c["why"] for c in self.read["changed"]], ["bracket"])

    def test_names_in_brackets_inside_a_sentence_are_shown(self):
        # Arabic subtitles put names in brackets: "in (Harima) Science City in 1998.", "(Daisuke Aramaki) on the same
        # day," (Ghost in the Shell's Arabic track)
        lines = [(0, 2000, "في مدينة (هاريما) العلمية عام 1998."), (3000, 5000, "(دايسكي أراماكي) في اليوم نفسه،")]
        self.assertEqual([t for _, _, t in self.convert(lines, "ar")], [t for _, _, t in lines])
        self.assertEqual(self.read["changed"], [])

    def test_a_line_of_nothing_but_a_note_is_still_left_out(self):
        # (Laughter), then "Smoking, beer — that was easy to arrange."; [applause]
        self.assertEqual(self.convert([(290810, 291800, "(Смех)"),
                                       (291840, 295000, "Покурить, пиво — это легко организовали.")], "ru"),
                         [(291840, 295000, "Покурить, пиво — это легко организовали.")])
        self.assertEqual(self.convert([(1389130, 1390865, "여러분 들어주셔서 감사합니다"), (1390865, 1396170, "[박수]")],
                                      "ko"), [(1389130, 1390865, "여러분 들어주셔서 감사합니다")])  # Thank you for listening

    def test_dashes_and_notes_of_music_are_shown(self):
        # - What? A vlog? / - Yeah, say hi; ♪ The moment I first met you ♪
        lines = [(249640, 252000, "- 뭐야? 브이로그?\n- 응, 인사해"), (32816, 37551, "♪ 널 처음 마주친 그 순간이 ♪")]
        self.assertEqual(sorted(t for _, _, t in self.convert(lines, "ko")), sorted(t for _, _, t in lines))
        self.assertEqual(self.read["changed"], [])


class TidyTest(Reader):
    """What is left of a line once its notes are out reads as the file writes its lines: Alice and Steve's English SDH
    captions (round 2026-11-18-alice, S01E01 and S01E02), whose two-speaker lines are dash rows ("-Hi."), each speaker's
    label and sound in square brackets."""

    def test_a_row_left_alone_loses_its_dialogue_dash(self):
        # The other speaker's row was only a sound: one speaker is left, and a dash marks none
        self.assertEqual([t for *_, t in self.convert([
            (9330, 11500, "-And Mike's star will continue…\n-[sniffles]"),
            (15210, 17000, "-[dog whimpers]\n-Goodbye, Mike."),
            (105960, 107500, "-[friend] To Mike.\n-[patrons cheer]"),
            (341960, 343000, "-[groans] Mum.\n-[grunts]")], "en")],
            ["And Mike's star will continue…", "Goodbye, Mike.", "To Mike.", "Mum."])

    def test_a_dash_keeps_its_own_spacing_where_a_label_went(self):
        self.assertEqual([t for *_, t in self.convert([
            (103830, 105900, "-To Mike.\n-[patrons] To Mike!"),
            (170670, 172500, "-[Daniel] What are you doing, Alice?\n-Ow! [groans]"),
            (821750, 823000, "-[Alice] Mmm.\n-[Izzy] Mmm.")], "en")],
            ["-To Mike.\n-To Mike!", "-What are you doing, Alice?\n-Ow!", "-Mmm.\n-Mmm."])
        # A file that spaces its dashes keeps them spaced (made up after the Korean "- 뭐야? 브이로그? / - 응, 인사해")
        self.assertEqual([t for *_, t in self.convert([(0, 2000, "- [Alice] Sorry to bother you.\n- Hi.")], "en")],
                         ["- Sorry to bother you.\n- Hi."])

    def test_a_sound_between_two_ellipses_leaves_one(self):
        self.assertEqual([t for *_, t in self.convert([
            (379540, 382000, "I mean, not, you know, yay,\nbut… [stammers] …yay."),
            (550250, 553000, "Oh, no… [chuckles] …no, no don't, Alice."),
            (1024830, 1027000, "Now, what… [chuckles] …what about you?")], "en")],
            ["I mean, not, you know, yay,\nbut… yay.", "Oh, no… no, no don't, Alice.", "Now, what… what about you?"])
        # Across rows, each row's own (the file carries a line over so)
        self.assertEqual([t for *_, t in self.convert([
            (138540, 141000, "I, um… I've had a… [inhales sharply]\n…regular amount of sex.")], "en")],
            ["I, um… I've had a…\n…regular amount of sex."])

    def test_lines_with_no_word_to_align_are_traced_and_kept_in_the_file(self):
        # Left out of the source by text.load_cues (nothing for the aligner), as before; now each is in the trace
        lines = [(10290, 11710, "-[sighs]\n-[phone buzzes]"), (13920, 15170, "Sorry."),
                 (1293880, 1295380, '[♪ "Do You Trust Me?" playing]')]
        self.assertEqual(self.convert(lines, "en"), [(13920, 15170, "Sorry.")])
        self.assertEqual(self.dropped("no-words"), ["-[sighs]\n-[phone buzzes]", '[♪ "Do You Trust Me?" playing]'])
        self.assertEqual(len(pysubs2.load(str(self.d / "src.srt"))), 3)


class NumbersTest(unittest.TestCase):
    """The aligner gets a number as it is said, and a mark between its digits means what the language writes it for:
    Hebrew, English and Korean group thousands with a comma and write a decimal point; Russian, German and the other
    languages of `"decimal": ","` (languages.json) the other way round. "5,000" in Hebrew was given the aligner as
    "five" (חמש, scored 0.03) and "1,250,000" as "one point two five, zero"."""

    def said(self, code, text, word=0):
        return langs.get(code).tokenize(text)[word].roman

    def test_thousands_with_a_comma(self):
        from num2words import num2words
        from learnsubs.langs import spaced
        # "We already have 5,000 views on it." (Underground Mea Shearim)
        self.assertEqual(self.said("he", "5,000 צפיות יש לנו על זה כבר."), spaced.uromanize("חמשת אלפים", "heb"))
        self.assertEqual(self.said("en", "Your total is 1,160 yen.", 3),
                         spaced.romanize(num2words(1160, lang="en"), None))
        self.assertEqual(spaced.spell_numbers("1,250,000", "en"), f" {num2words(1250000, lang='en')} ")

    def test_a_decimal_point(self):
        from learnsubs.langs import spaced
        # "1.5 days" (Sebasi talk: the 36 hours her husband takes the children away)
        self.assertEqual(self.said("ko", "1.5일을"), spaced.uromanize("일 점 오일을", "kor"))

    def test_a_year_stays_a_year(self):
        from learnsubs.langs import spaced
        # "born in 1911" (TEDx Federmesser)
        self.assertEqual(self.said("ru", "1911 года рождения."),
                         spaced.uromanize("одна тысяча девятьсот одиннадцать", "rus"))

    def test_thousands_with_a_dot_and_a_decimal_comma(self):
        from num2words import num2words
        from learnsubs.langs import spaced
        # "That comes to 1,160 yen." and "a Seburo with a 3.5-inch barrel" in the German track of Chainsmoker Cat and
        # Ghost in the Shell, "Totalnya 1.160 yen." in the Indonesian
        self.assertEqual(self.said("de", "Das macht 1.160 Yen.", 2), "eintausendeinhundertsechzig")
        self.assertIn("drei Komma fünf", spaced.spell_numbers("Eine Seburo mit 3,5-Zoll-Lauf", "de", ","))
        self.assertEqual(self.said("id", "Totalnya 1.160 yen.", 1), spaced.romanize(num2words(1160, lang="id"), None))
        # Polish-style clock times and dates are no thousands: 6.00, 5.03.2029
        self.assertEqual(spaced.spell_numbers("o 6.00", "de", ",").split(), ["o", "sechs", ".", "null"])


if __name__ == "__main__":
    unittest.main()
