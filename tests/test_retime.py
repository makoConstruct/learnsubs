"""Each caption of a translation put on the speech it translates (retime.py), from real captions and the stand-in
gloss of their transcripts' sentences (tests/fixtures/retime_*.json: each file says what it holds). Te Karere 2022-03-02:
TVNZ's English captions of its te reo Māori bulletin, live crosses captioned late and a soundbite early, once anchors.py
had put their pieces on the audio (the deployed job jn77f203wmcs5jfxp4xpcx7sm98k27kp); He Paki Taonga i a Māui (Te
Papa's English, in sync but for ±1.5 s) and Link Click S01E03 (in sync; the nearest any film in sync came to a move)
move nothing. The stand-in: the job's own English gloss of its transcript's lines, each sentence given the glossed lines
whose middle is in it; the job's gloss of the sentences themselves (retime.glossed) is a paid request the fixtures
predate."""
import contextlib
import io
import json
import re
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

import numpy as np

from learnsubs import ingest, retime, trace, transcribe

FIXTURES = Path(__file__).parent / "fixtures"


def fixture(name):
    data = json.loads((FIXTURES / f"retime_{name}.json").read_text(encoding="utf-8"))
    return [tuple(c) for c in data["cues"]], [tuple(l) for l in data["lines"]]


KARERE = fixture("tekarere")


def stamp(s):
    ms = round(s * 1000)
    return f"{ms // 3600000:02d}:{ms // 60000 % 60:02d}:{ms // 1000 % 60:02d},{ms % 1000:03d}"


def srt(cues):
    return "".join(f"{i}\n{stamp(a)} --> {stamp(b)}\n{text}\n\n" for i, (a, b, text) in enumerate(cues, 1))


def index(cues, text):
    """The caption that holds `text` (its rows as one, either apostrophe)."""
    flat = lambda t: " ".join(t.split()).replace("’", "'")
    return next(k for k, c in enumerate(cues) if flat(text) in flat(c[2]))


def recorded(run):
    with tempfile.TemporaryDirectory() as temp:
        with trace.recording(Path(temp)):
            out = run()
        path = Path(temp) / "trace.jsonl"
        return out, [json.loads(l) for l in path.read_text().splitlines()] if path.exists() else []


class TeKarereTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.cues, cls.lines = KARERE
        cls.off, cls.info = retime.offsets(cls.cues, cls.lines)
        cls.spans, cls.short = retime.placed(cls.cues, cls.off)

    def at(self, text):
        k = index(self.cues, text)
        return self.off[k], self.spans[k]

    def test_te_okiwa_is_no_longer_over_scottys_question(self):
        """16:56: Te Okiwa's "That's when I stopped giving them the benefit of the doubt." (captioned 16:59.6, 5.9 s
        after "I reira ka mutu taku tautoko", "That's when my support ended", at 16:53.7) was over Scotty's "Engari Te
        Okiwa," ("But Te Okiwa,", 16:59.15 to 16:59.91), and his "Te Okiwa, some of us are trying to compare this
        protest" (17:04.9) over the answer's next words. Moved back, each is over its own speaker."""
        moved, (start, end) = self.at("That’s when I stopped giving them")
        self.assertGreater(moved, 5.0)
        self.assertLess(start, 16 * 60 + 54.5)
        self.assertLessEqual(end, 16 * 60 + 59.15 + 0.1)  # ends where Scotty begins
        moved, (start, _) = self.at("Te Okiwa, some of us are trying")
        self.assertAlmostEqual(start, 16 * 60 + 59.1, delta=0.5)  # "Engari Te Okiwa," is said from 16:59.15
        _, (start, _) = self.at("Protests like the Springbok Tour protest,")
        # "Te porotū i whakahaerehia hei whakahē i te taenga mai o ngā Springboks", the protest held to oppose the
        # Springboks' arrival, glossed from 17:08.4
        self.assertAlmostEqual(start, 17 * 60 + 8.4, delta=1.0)

    def test_the_soundbite_captioned_early_is_moved_on(self):
        """3:52 to 4:10: Kura Moeahu's soundbite was captioned ahead of him, by more the longer he spoke: "They called
        us a Māori trust." (3:52.2; glossed "it is a Māori trust" from 3:56.7), "They didn't come to see me face to
        face as per Māori custom." (4:07.1; "They will not come to see me face to face", 4:21.4). The narrator after
        him, "The protest lasted 23 days." (4:29.6), is on her speech and stays."""
        moved, (start, _) = self.at("They called us a Māori trust.")
        self.assertLess(moved, -2.0)
        moved, (start, _) = self.at("They didn't come to see me face to face")
        self.assertLess(moved, -10.0)
        self.assertAlmostEqual(start, 4 * 60 + 21.4, delta=2.0)
        moved, _ = self.at("The protest lasted 23 days.")
        self.assertEqual(moved, 0.0)

    def test_order_lengths_and_no_overlap(self):
        """Every caption keeps its place in order and its length, and no two moved overlap; one the next caption moved
        further back over is cut short to where that one starts, MIN_SHOWN_S at least."""
        starts = [a for a, _ in self.spans]
        self.assertEqual(starts, sorted(starts))
        for (a, b, _), (s, e), d, nxt in zip(self.cues, self.spans, self.off, [*self.spans[1:], None]):
            if nxt is not None and nxt[0] < e:
                self.fail(f"overlap at {s}")
            if e - s < (b - a) - 1e-6:  # cut short
                self.assertGreaterEqual(e - s, min(retime.MIN_SHOWN_S, b - a) - 1e-6)
            else:
                self.assertAlmostEqual(e - s, b - a, places=6)
        self.assertTrue(all(abs(d) <= retime.REACH_S for d in self.off))

    def test_how_much_moves(self):
        """About half the captions move, in stretches either way; the stand-in's figures, which the paid rerun's gloss
        replaces."""
        moved = int(np.count_nonzero(self.off))
        self.assertGreater(moved, 120)
        self.assertLess(moved, 260)
        self.assertGreater(float(np.max(self.off)), 5.0)
        self.assertLess(float(np.min(self.off)), -10.0)


class InSyncTest(unittest.TestCase):
    def test_translations_in_sync_move_nothing(self):
        """He Paki Taonga (Te Papa's captions jitter ±1.5 s) and Link Click S01E03: no stretch opens (GATE), so no
        caption moves, and the file is left as it is."""
        for name in ("pakitaonga", "linkclick"):
            cues, lines = fixture(name)
            off, info = retime.offsets(cues, lines)
            self.assertFalse(np.any(off), name)
            self.assertLess(max(r["open"] for r in info["rows"]), retime.GATE, name)
            with tempfile.TemporaryDirectory() as temp:
                path = Path(temp) / "tr.srt"
                path.write_text(srt(cues), encoding="utf-8")
                before = path.read_bytes()
                with contextlib.redirect_stdout(io.StringIO()):
                    self.assertIsNone(retime.retime(path, lines, "transcript"))
                self.assertEqual(path.read_bytes(), before)

    def test_another_films_gloss_moves_nothing(self):
        """Te Karere's captions against Link Click's gloss: nothing is shared, nothing moves."""
        cues, _ = KARERE
        _, lines = fixture("linkclick")
        off, _ = retime.offsets(cues, lines)
        self.assertFalse(np.any(off))


class PlacedTest(unittest.TestCase):
    def test_captions_that_overlap_in_the_file_and_stay_are_left(self):
        cues = [(10.0, 12.0, "a"), (11.5, 13.0, "b"), (13.0, 15.0, "c")]
        spans, short = retime.placed(cues, [0.0, 0.0, 0.0])
        self.assertEqual(spans, [(10.0, 12.0), (11.5, 13.0), (13.0, 15.0)])
        self.assertEqual(short, 0)

    def test_one_moved_further_back_cuts_the_one_before_short(self):
        cues = [(10.0, 14.0, "a"), (14.0, 18.0, "b")]
        spans, short = retime.placed(cues, [0.0, 3.0])
        self.assertEqual(spans, [(10.0, 11.0), (11.0, 15.0)])
        self.assertEqual(short, 1)
        spans, _ = retime.placed(cues, [0.0, 3.8])  # not under MIN_SHOWN_S: the next pushed on
        self.assertEqual(spans[0], (10.0, 10.0 + retime.MIN_SHOWN_S))
        self.assertAlmostEqual(spans[1][0], 10.0 + retime.MIN_SHOWN_S)


class SentencesTest(unittest.TestCase):
    def test_a_line_is_cut_at_the_sentences_it_ends_inside(self):
        """Te Karere's stored run, 16:53.7: "...ki te hunga e porotū ana i waho i te Whare Pāremata. Engari, te Te
        Okiwa, ko ētahi-" ("...to the people protesting outside Parliament House. But, Te Okiwa, some-"), Te Okiwa's
        answer ending and Scotty's question starting, one line of the transcript's under 7 s: two to gloss, cut where
        "Engari" starts."""
        words = [(1013.67, 1013.73, "I"), (1013.77, 1014.05, "reira"), (1014.09, 1014.21, "ka"),
                 (1014.25, 1014.49, "mutu"), (1014.55, 1014.75, "taku"), (1014.81, 1015.19, "tautoko"),
                 (1015.25, 1015.43, "atu"), (1016.03, 1016.13, "ki"), (1016.21, 1016.29, "te"),
                 (1016.33, 1016.59, "hunga"), (1016.83, 1016.87, "e"), (1016.95, 1017.29, "porotū"),
                 (1017.33, 1017.45, "ana"), (1017.49, 1017.51, "i"), (1017.55, 1017.75, "waho"),
                 (1017.79, 1017.83, "i"), (1017.89, 1017.97, "te"), (1018.01, 1018.19, "Whare"),
                 (1018.25, 1018.79, "Pāremata."), (1019.13, 1019.39, "Engari,"), (1019.47, 1019.55, "te"),
                 (1019.57, 1019.57, "Te"), (1019.61, 1019.91, "Okiwa,"), (1019.99, 1020.07, "ko"),
                 (1020.15, 1020.51, "ētahi-")]
        text = " ".join(w for _, _, w in words)
        res = {"words": [{"start": a, "end": b, "word": w} for a, b, w in words]}
        with patch.object(transcribe, "transcript_lines", return_value=[(1013.67, 1020.51, text)]):
            lines = retime.sentences(res, SimpleNamespace())
        self.assertEqual([t for _, _, t in lines], [text[:text.index(" Engari")], text[text.index("Engari"):]])
        self.assertEqual([(a, b) for a, b, _ in lines], [(1013.67, 1018.79), (1019.13, 1020.51)])

    def test_its_notes_are_not_the_jobs(self):
        def lines(res, lang):
            trace.note("transcribe.boundary", t=0)
            return []
        with patch.object(transcribe, "transcript_lines", lines):
            _, notes = recorded(lambda: retime.sentences({"words": []}, SimpleNamespace()))
        self.assertEqual(notes, [])


class FileTest(unittest.TestCase):
    def test_the_file_is_rewritten_each_stretch_traced_and_its_map_moves_songs_and_signs(self):
        cues, lines = KARERE
        with tempfile.TemporaryDirectory() as temp:
            path = Path(temp) / "tr.srt"
            path.write_text(srt(cues), encoding="utf-8")
            with contextlib.redirect_stdout(io.StringIO()):
                moved, notes = recorded(lambda: retime.retime(path, lines, "transcript"))
            import pysubs2
            now = [(e.start / 1000, e.end / 1000, e.plaintext) for e in pysubs2.load(str(path))]
        self.assertEqual([t for _, _, t in now], [t for _, _, t in cues])
        stretches = [n for n in notes if n["kind"] == "retime.stretch"]
        self.assertTrue(stretches)
        self.assertEqual(sum(n["lines"] for n in stretches), sum(a != c[0] for (a, _, _), c in zip(now, cues)))
        first = stretches[0]
        for key in ("t0", "t1", "text", "file", "audio", "measured", "moved_s", "each_s", "why", "thresholds"):
            self.assertIn(key, first)
        # a caption of the file goes where it was put; a window between captions by the offset at it
        k = index(cues, "That’s when I stopped giving them")
        a, b, _ = cues[k]
        self.assertEqual(moved.apply(round(a * 1000), round(b * 1000)), (round(now[k][0] * 1000),
                                                                         round(now[k][1] * 1000)))
        [(w0, w1)] = ingest.moved_windows(moved, [[round(a * 1000) + 100, round(b * 1000) - 100]])
        self.assertLess(w0, round(a * 1000))
        self.assertLess(w0, w1)


class GlossTest(unittest.TestCase):
    def test_no_gloss_is_asked_without_a_language_or_in_the_transcripts(self):
        lang = SimpleNamespace(code="mi")
        with patch("learnsubs.gloss.gloss_srt") as gloss:
            for tr_language in (None, "mi", "und"):
                got, notes = recorded(lambda: retime.glossed(Path("/nonexistent"), {}, lang, tr_language))
                self.assertIsNone(got)
                self.assertEqual([n["kind"] for n in notes], ["retime.skipped"])
            gloss.assert_not_called()

    def test_the_sentences_are_glossed_in_the_translations_language(self):
        """One gloss of the transcript's sentences, in d/retime, in the translation's language; its lines come back."""
        lang = SimpleNamespace(code="mi")
        asked = []

        async def gloss_srt(d, lang, target="en", spend=None, **_):
            asked.append((d.name, target, (d / "src.srt").read_text(encoding="utf-8")))
            (d / "gloss.srt").write_text(srt([(1.0, 2.5, "Hello to the people.")]), encoding="utf-8")
            return 0.0

        with tempfile.TemporaryDirectory() as temp, \
                patch("learnsubs.gloss.gloss_srt", gloss_srt), \
                patch.object(retime, "sentences", return_value=[(1.0, 2.5, "Kia ora e te iwi.")]), \
                contextlib.redirect_stdout(io.StringIO()):
            got = retime.glossed(Path(temp), {}, lang, "en")
        self.assertEqual(got, [(1.0, 2.5, "Hello to the people.")])
        self.assertEqual([(d, t) for d, t, _ in asked], [(retime.DIR, "en")])
        self.assertIn("Kia ora e te iwi.", asked[0][2])

    def test_a_gloss_that_fails_leaves_the_captions(self):
        cues, _ = KARERE
        with tempfile.TemporaryDirectory() as temp:
            d = Path(temp)
            (d / "tr.srt").write_text(srt(cues), encoding="utf-8")
            before = (d / "tr.srt").read_bytes()
            with patch.object(retime, "glossed", side_effect=RuntimeError("gloss: no usable answer")), \
                    contextlib.redirect_stdout(io.StringIO()):
                got, notes = recorded(lambda: retime.retime_evidence(d, {}, SimpleNamespace(code="mi"), "en", []))
            self.assertIsNone(got)
            self.assertEqual((d / "tr.srt").read_bytes(), before)
            self.assertEqual([n["kind"] for n in notes], ["retime.skipped"])

    def test_step_2_takes_the_gloss_step_1_left(self):
        cues, lines = KARERE
        with tempfile.TemporaryDirectory() as temp:
            d = Path(temp)
            path = d / "tr.srt"
            path.write_text(srt(cues), encoding="utf-8")
            with contextlib.redirect_stdout(io.StringIO()):
                self.assertIsNone(retime.retime_translation(path, d))  # no gloss: a source of subtitles
                (d / retime.DIR).mkdir()
                (d / retime.DIR / "gloss.srt").write_text(srt(lines), encoding="utf-8")
                self.assertIsNotNone(retime.retime_translation(path, d))


class TranscriptSrtTest(unittest.TestCase):
    def test_the_transcript_is_cut_at_the_retimed_captions(self):
        """transcript_srt: after anchors.py, the captions re-timed by the gloss of the transcript's sentences (in the
        job's translation language), its support asked again where they now are, and its lines cut at them."""
        cues, lines = KARERE
        with tempfile.TemporaryDirectory() as temp:
            d = Path(temp)
            (d / "tr.srt").write_text(srt(cues), encoding="utf-8")
            res = {"segments": [], "words": [], "raw_segments": [], "raw_words": [], "sound": [],
                   "subtitle_support": [], "cost": 0}
            lang = SimpleNamespace(hallucinations=re.compile("never-match"), tokenize=lambda text: [], code="mi")
            asked = []
            with patch.object(transcribe, "transcribe_section", return_value=res), \
                    patch("learnsubs.anchors.retime_evidence", return_value=None), \
                    patch.object(retime, "glossed", lambda d, res, lang, tr, spend: asked.append(tr) or lines), \
                    patch.object(transcribe, "transcript_lines", return_value=[]) as cut, \
                    contextlib.redirect_stdout(io.StringIO()):
                transcribe.transcript_srt(d, lang, tr_language="en")
            self.assertEqual(asked, ["en"])
            k = index(cues, "That’s when I stopped giving them")
            self.assertLess(cut.call_args.args[2][k].start / 1000, cues[k][0] - 5.0)
            hints = json.loads((d / "transcript.json").read_text())["subtitle_support"]
            self.assertTrue(hints)


if __name__ == "__main__":
    unittest.main()


# Common Thai news words (written for these tests; my Thai is limited, but each is a dictionary word): government,
# police, protesters, parliament, prime minister, school, hospital, the people, economy, law, election, flood, Bangkok,
# Chiang Mai, soldiers, students, teacher, price, oil, rice, farmers, road, train, airport, tourism, vaccine, doctor,
# fire, market, bank, tax, budget, meeting, minister, station, border, river, sea, mountain, weather, football, sport,
# song, film, book, university, company, employees, wage, union, electricity, temple, festival, car, motorcycle,
# accident, village, factory, fisherman, forest.
THAI_WORDS = ("รัฐบาล ตำรวจ ผู้ประท้วง รัฐสภา นายกรัฐมนตรี โรงเรียน โรงพยาบาล ประชาชน เศรษฐกิจ กฎหมาย การเลือกตั้ง "
              "น้ำท่วม กรุงเทพ เชียงใหม่ ทหาร นักเรียน ครู ราคา น้ำมัน ข้าว ชาวนา ถนน รถไฟ สนามบิน ท่องเที่ยว วัคซีน หมอ "
              "ไฟไหม้ ตลาด ธนาคาร ภาษี งบประมาณ ประชุม รัฐมนตรี สถานี ชายแดน แม่น้ำ ทะเล ภูเขา อากาศ ฟุตบอล กีฬา เพลง "
              "ภาพยนตร์ หนังสือ มหาวิทยาลัย บริษัท พนักงาน ค่าแรง สหภาพ ไฟฟ้า วัด เทศกาล รถยนต์ มอเตอร์ไซค์ อุบัติเหตุ "
              "หมู่บ้าน โรงงาน ชาวประมง ป่า").split()


# Twenty more, for a second text that shares no word with the first: cat, dog, fish, chicken, pig, money, gold, city,
# country, world, star, boat, elephant, horse, cow, tiger, bird, bee, banana, mango.
MORE_THAI = "แมว หมา ปลา ไก่ หมู เงิน ทอง เมือง ประเทศ โลก ดาว เรือ ช้าง ม้า วัว เสือ นก ผึ้ง กล้วย มะม่วง".split()


def vocabularies():
    """THAI_WORDS and MORE_THAI in two lists whose words share no token (ICU cuts some compounds: ผู้ประท้วง
    "protesters" is ผู้ + ประท้วง, "person" + "protest"), so that two texts made from them share nothing."""
    first, second, mine, theirs = [], [], set(), set()
    for k, word in enumerate(THAI_WORDS + MORE_THAI):
        got = set(retime.tokens(word))
        for words, own, other in ((first, mine, theirs), (second, theirs, mine))[::1 if k % 2 == 0 else -1]:
            if not got & other:
                words.append(word)
                own |= got
                break
    return first, second


def thai(n, seed, words):
    """n made-up Thai lines, each three of `words`: as a caption (joined by "and", "at", no spaces, as Thai is
    written) and as a gloss of the same speech in another order with other small words ("of", "in")."""
    rng = np.random.default_rng(seed)
    out = []
    for _ in range(n):
        a, b, c = rng.choice(words, 3, replace=False)
        out.append((f"{a}และ{b}ที่{c}", f"{c}ของ{a}ใน{b}"))
    return out


class TokensTest(unittest.TestCase):
    def test_spaced_chinese_japanese_and_korean_lines_are_cut_as_before(self):
        nfd = lambda s: __import__("unicodedata").normalize("NFD", s)
        self.assertEqual(retime.tokens("Wellington's 2022 café—Ngāti Toa"), ["welli", "2022", "cafe", "ngati"])
        self.assertEqual(retime.tokens("我们明天去北京开会"), ["我们", "们明", "明天", "天去", "去北", "北京", "京开", "开会"])
        self.assertEqual(retime.tokens("きょうはいいてんきですね")[:3], ["きょ", "ょう", "うは"])
        for line in ("학교에 갔다", "학교는 크다", "학교를 봤다"):  # "went to school", "the school is big", "saw the school"
            self.assertEqual(retime.tokens(line)[0], nfd("학교"))

    def test_thai_is_cut_into_its_words(self):
        """"Yesterday protesters gathered in front of parliament", two ways: written without spaces, it was one token a
        line, cut to STEM letters, and the two shared nothing."""
        a = retime.tokens("เมื่อวานนี้ผู้ประท้วงรวมตัวกันหน้ารัฐสภา")
        b = retime.tokens("ผู้ประท้วงชุมนุมกันที่หน้ารัฐสภาเมื่อวาน")
        self.assertGreaterEqual(len(set(a) & set(b)), 3, (a, b))
        for line in (a, b):  # "protest" (of ผู้ประท้วง, "protesters") and "parliament", whole: no STEM cut
            self.assertIn(retime._base("ประท้วง"), line)
            self.assertIn(retime._base("รัฐสภา"), line)

    def test_a_mixed_thai_line_keeps_its_latin_words_and_numbers(self):
        self.assertEqual(retime.tokens("ผมไป Bangkok 25 ครั้ง")[-3:], ["bangk", "25", retime.fold("ครั้ง")])

    def test_indic_words_keep_their_vowel_signs_together(self):
        """"Meeting of the government and police in front of parliament" (Hindi): the vowel signs that are spacing marks
        (ा ि) cut every word into pieces, so it gave no token. Now parliament, in front, government, police and meeting
        are words; of, and (की, के, और) are too short to count."""
        got = retime.tokens("संसद के सामने सरकार और पुलिस की बैठक")
        self.assertEqual(len(got), 5, got)
        for short in ("के", "और", "की"):
            self.assertNotIn(retime.fold(short), got)

    def test_lao_and_khmer_share_words(self):
        """Lao and Khmer: "parliament" in two lines. ICU cuts these less consistently than Thai (ມື້ວານນີ້ "yesterday" is
        one word, ມື້ວານ two), so this asks only that something is shared."""
        lao = retime.tokens("ສະພາແຫ່ງຊາດປະຊຸມມື້ວານນີ້"), retime.tokens("ມື້ວານສະພາແຫ່ງຊາດໄດ້ປະຊຸມ")
        khmer = retime.tokens("រដ្ឋសភាបានប្រជុំកាលពីម្សិលមិញ"), retime.tokens("កាលពីម្សិលមិញ រដ្ឋសភាបានប្រជុំ")
        for a, b in (lao, khmer):
            self.assertTrue(set(a) & set(b), (a, b))


class ThaiTest(unittest.TestCase):
    def test_a_late_stretch_of_thai_captions_moves_back_and_the_rest_stays(self):
        """60 made-up Thai captions 5 s apart and the gloss of the same speech; captions 15 to 44 are 4 s late. That
        stretch moves back 4 s, within 1 s; the others don't move."""
        pairs = thai(60, 7, vocabularies()[0])
        lines = [(5.0 * i, 5.0 * i + 4, g) for i, (_, g) in enumerate(pairs)]
        cues = [(5.0 * i + (4 if 15 <= i < 45 else 0), 5.0 * i + 4 + (4 if 15 <= i < 45 else 0), c)
                for i, (c, _) in enumerate(pairs)]
        off, _ = retime.offsets(cues, lines)
        self.assertTrue(np.all(np.abs(off[20:40] - 4) <= 1), off[15:45])
        self.assertFalse(np.any(off[:10]), off[:15])
        self.assertFalse(np.any(off[50:]), off[45:])

    def test_thai_captions_in_sync_and_another_texts_gloss_move_nothing(self):
        """The same captions in sync with their gloss, and against the gloss of a text sharing no word with them."""
        first, second = vocabularies()
        self.assertGreaterEqual(min(len(first), len(second)), 35)
        pairs = thai(60, 7, first)
        cues = [(5.0 * i, 5.0 * i + 4, c) for i, (c, _) in enumerate(pairs)]
        own = [(5.0 * i, 5.0 * i + 4, g) for i, (_, g) in enumerate(pairs)]
        other = [(5.0 * i, 5.0 * i + 4, g) for i, (_, g) in enumerate(thai(60, 8, second))]
        for lines in (own, other):
            off, _ = retime.offsets(cues, lines)
            self.assertFalse(np.any(off))
