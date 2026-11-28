"""Telling typeset dialogue from signs and karaoke in the viewer's ASS tracks (ingest.as_srt)."""
import contextlib
import io
import json
import tempfile
import unittest
from pathlib import Path

import pysubs2

from learnsubs import ingest

HEADER = """[Script Info]
ScriptType: v4.00+
PlayResX: 640
PlayResY: 360

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Default,Arial,20,&H00FFFFFF,&H000000FF,&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,2,1,2,10,10,18,0

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
"""


def ts(ms):
    return pysubs2.time.ms_to_str(ms, fractions=True)[:-1]


def event(start, end, style, text, effect=""):
    return f"Dialogue: 0,{ts(start)},{ts(end)},{style},,0,0,0,{effect},{text}\n"


def furigana_line(start, end, pieces, y=327):
    """A karaskel furigana line: (x, text, reading) pieces, the reading above the piece."""
    out = ""
    for x, text, reading in pieces:
        out += event(start, end, "mainja", f"{{\\pos({x},{y})\\an5\\k1}}{text}", "fx")
    for x, text, reading in pieces:
        if reading:
            out += event(start, end, "mainja-furigana", f"{{\\pos({x},{y - 19})\\an5\\k1}}{reading}", "fx")
    return out


# A minute-long episode: nine lines spread over it, a typeset credit at the end.
LINES = [(1900 + 6000 * i, 4000 + 6000 * i) for i in range(9)]
FURIGANA = "".join(furigana_line(a, b, [(250, "これから", ""), (330, "一", "いっ"), (350, "緒", "しょ"),
                                         (400, f" に {i}", "")]) for i, (a, b) in enumerate(LINES))
FURIGANA += event(57970, 59980, "credits", "{\\pos(20,336)\\an5\\k2}転") \
    + event(57970, 59980, "credits", "{\\pos(70,336)\\an5\\k1}: someone") \
    + event(57970, 59980, "credits-furigana", "{\\pos(18,326)\\an5\\k1}てん")


class TypesetSubsTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.dir = Path(temp.name)

    def convert(self, events, other=None):
        path = self.dir / "src.subs"
        path.write_text(HEADER + events, encoding="utf-8")
        if other is not None:
            (self.dir / "tr.subs").write_text(other, encoding="utf-8")
        ingest.as_srt(path, self.dir / "src.srt", other=self.dir / "tr.subs" if other is not None else None)
        return [(e.start, e.end, e.text) for e in pysubs2.load(str(self.dir / "src.srt"))]

    def test_furigana_track_is_rebuilt_into_its_dialogue_lines(self):
        self.assertEqual(self.convert(FURIGANA),
                         [(a, b, f"これから一緒 に {i}") for i, (a, b) in enumerate(LINES)])

    def test_typeset_lines_off_one_baseline_are_dialogue_when_they_start_with_the_translation(self):
        events = "".join(event(a, b, "Default", f"{{\\pos(320,{40 + 35 * i})}}line {i}") for i, (a, b) in enumerate(LINES))
        tr = pysubs2.SSAFile()
        tr.events = [pysubs2.SSAEvent(start=a, end=b, text=f"Line {i}") for i, (a, b) in enumerate(LINES)]
        other = tr.to_string("srt")
        self.assertEqual(len(self.convert(events, other)), 9)
        with self.assertRaises(ValueError):
            self.convert(events)

    def test_pieces_on_two_rows_are_two_lines_of_one_cue(self):
        events = FURIGANA + event(56000, 57000, "mainja", "{\\pos(400,300)\\an5}の") \
            + event(56000, 57000, "mainja", "{\\pos(300,300)\\an5}上") \
            + event(56000, 57000, "mainja", "{\\pos(320,327)\\an5}下")
        self.assertIn((56000, 57000, "上の\\N下"), self.convert(events))

    def test_scattered_signs_are_dropped_and_plain_dialogue_kept(self):
        events = "".join(event(a, b, "Default", f"line {i}") for i, (a, b) in enumerate(LINES))
        events += "".join(event(a, a + 500, "Sign", f"{{\\pos({60 * i},{30 * i})}}sign {i}") for i, (a, _) in enumerate(LINES))
        self.assertEqual([t for _, _, t in self.convert(events)], [f"line {i}" for i in range(9)])

    def test_karaoke_bunched_in_the_songs_is_dropped_though_on_one_baseline(self):
        song = [(5000 * i, 5000 * i + 4500) for i in range(18)]  # the OP's 90 s of a 24 min episode
        events = "".join(event(a, b, "OP", f"{{\\pos(320,30)\\k20}}la {i}") for i, (a, b) in enumerate(song))
        events += "".join(event(100_000 + 70_000 * i, 102_000 + 70_000 * i, "Default", f"line {i}") for i in range(20))
        self.assertEqual([t for _, _, t in self.convert(events)], [f"line {i}" for i in range(20)])

    def test_song_lyrics_are_dropped_however_plainly_typeset_and_their_times_returned(self):
        """An EMBER release's Dialogue track: the OP and ED in romaji and English as plain lines, named for the song."""
        op = [(16_000 + 7000 * i, 22_000 + 7000 * i) for i in range(9)]
        ed = [(1_273_000 + 5000 * i, 1_277_000 + 5000 * i) for i in range(15)]
        events = "".join(event(a, b, f"OP02_{s}", f"{{\\blur1.7}}{s} {i}") for s in ("Romaji", "English") for i, (a, b) in enumerate(op))
        events += "".join(event(a, b, f"ED02_{s}", f"{{\\blur2}}{s} {i}") for s in ("Romaji", "English") for i, (a, b) in enumerate(ed))
        events += "".join(event(100_000 + 50_000 * i, 102_000 + 50_000 * i, "Default", f"line {i}") for i in range(20))
        path = self.dir / "tr.subs"
        path.write_text(HEADER + events, encoding="utf-8")
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            songs = ingest.as_srt(path, self.dir / "tr.srt")
        self.assertEqual([e.text for e in pysubs2.load(str(self.dir / "tr.srt"))], [f"line {i}" for i in range(20)])
        self.assertIn("48 signs or karaoke (ED02_English, ED02_Romaji, OP02_English, OP02_Romaji)", out.getvalue())
        self.assertEqual(songs, [[16_000, 78_000], [1_273_000, 1_347_000]])

    def test_a_lyric_in_two_scripts_is_a_song_whatever_its_styles_are_called(self):
        song = [(5000 * i, 5000 * i + 4500) for i in range(6)]
        events = "".join(event(a, b, style, f"{style} {i}") for style in ("Style1", "Style2") for i, (a, b) in enumerate(song))
        events += "".join(event(100_000 + 70_000 * i, 102_000 + 70_000 * i, "Default", f"line {i}") for i in range(20))
        self.assertEqual([t for _, _, t in self.convert(events)], [f"line {i}" for i in range(20)])

    def test_captions_shown_only_with_another_style_are_signs_not_songs(self):
        """Link Click S01E01's English "Dialogue" track: a "News" style of on-screen captions over a newscast, bunched
        (18:07.8 and 21:21.2 to 21:25.2) and shown only at the "Signs" style's times, as a lyric in two scripts is. 186
        of its 269 rows are in capitals ("Breaking News" is the rest). As a song it put windows on dialogue: 18:07.8 to
        18:14.5 over the newsreader's 昨日新闻雀德游戏因财报数据做假而遭停牌 ("Yesterday's news: Quede Games
        suspended for faked financial data"), and the ending's from 21:21.2 for 21:29.3. It is a sign: dropped as one,
        with no song window."""
        news = [(1_087_770, 1_094_450, ["Breaking News", "QUEDE GAMES SUSPENDED DUE TO FRAUD"])]
        news += [(1_281_170 + 40 * k, 1_281_210 + 40 * k, ["Breaking News", "FEMALE BODY FOUND IN RIVER",
                                                           "PHOTO OF DECEASED"]) for k in range(100)]
        events = "".join(event(a, b, "Signs", f"{{\\an7\\pos(571.2,{686.4 - k})\\p1}}m -90 -22 l 75 -22 75 23 -90 23")
                         + "".join(event(a, b, "News", f"{{\\pos(564,{687 - k})\\blur0.8}}{t}") for t in texts)
                         for k, (a, b, texts) in enumerate(news))  # the camera pans: each frame placed anew
        ending = [(1_289_300 + 4000 * i, 1_293_000 + 4000 * i) for i in range(16)]
        events += "".join(event(a, b, "Ending OverThink Bottom", f"{{\\pos(960,1000)}}Didn't answer that call {i}")
                          for i, (a, b) in enumerate(ending))
        events += "".join(event(20_000 + 65_000 * i, 22_000 + 65_000 * i, "Default", f"line {i}") for i in range(20))
        events += "".join(event(25_000 + 65_000 * i, 26_000 + 65_000 * i, "Signs", f"{{\\pos({60 * i},{30 * i})}}sign {i}")
                          for i in range(20))  # signs over the whole episode, as its 1099 rows are
        events += event(1_087_070, 1_090_910, "Default", "Yesterday, Quede Games was suspended")
        path = self.dir / "tr.subs"
        path.write_text(HEADER + events, encoding="utf-8")
        from learnsubs import trace
        with contextlib.redirect_stdout(io.StringIO()), trace.recording(self.dir):
            songs = ingest.as_srt(path, self.dir / "tr.srt")
        self.assertEqual(songs, [[1_289_300, 1_353_000]])
        self.assertEqual(len(pysubs2.load(str(self.dir / "tr.srt"))), 21)
        [read] = [json.loads(x) for x in (self.dir / "trace.jsonl").read_text(encoding="utf-8").splitlines()
                  if '"ingest.read"' in x]
        self.assertEqual((read["song_styles"], read["sign_styles"], read["caption_styles"]),
                         (["Ending OverThink Bottom"], ["News", "Signs"], {"News": {"rows": 302, "on_screen": 201}}))
        self.assertEqual({d["why"] for d in read["dropped"] if d["text"] == "Breaking News"}, {"sign"})

    def test_a_lyric_in_two_scripts_stays_a_song_beside_captions(self):
        """Evangelion 1.0's songs-and-signs track: its ending in English (EDE) and in romaji (EDR), each shown only at
        the other's times, styles named for no song. No row is in capitals: a song, as before."""
        lyrics = [("It's only love", "It's only love"),
                  ("If I can be granted just one wish", "moshimo negai hitotsu dake kanau nara"),
                  ("Let me sleep by your side, wherever that may be", "kimi no soba de nemurasete donna basho demo ii yo"),
                  ("Beautiful world", "Beautiful world")]
        ed = [(5_733_200 + 5000 * i, 5_737_700 + 5000 * i) for i in range(len(lyrics))]
        events = "".join(event(a, b, "EDE", en) + event(a, b, "EDR", romaji) for (a, b), (en, romaji) in zip(ed, lyrics))
        events += "".join(event(100_000 + 280_000 * i, 102_000 + 280_000 * i, "Default", f"line {i}") for i in range(20))
        path = self.dir / "tr.subs"
        path.write_text(HEADER + events, encoding="utf-8")
        with contextlib.redirect_stdout(io.StringIO()):
            songs = ingest.as_srt(path, self.dir / "tr.srt")
        self.assertEqual(songs, [[5_733_200, 5_752_700]])
        self.assertEqual(len(pysubs2.load(str(self.dir / "tr.srt"))), 20)

    def test_a_character_named_like_a_song_keeps_its_lines(self):
        """"Ed" is a character's style; only OP/ED in capitals or lower case name a song."""
        events = "".join(event(100_000 + 70_000 * i, 102_000 + 70_000 * i, "Ed" if i % 3 else "Default", f"line {i}")
                         for i in range(20))
        self.assertEqual(len(self.convert(events)), 20)

    def test_a_track_of_only_signs_fails_plainly(self):
        events = "".join(event(a, a + 500, "Sign", f"{{\\pos({60 * i},{30 * i})}}sign {i}") for i, (a, _) in enumerate(LINES))
        with self.assertRaisesRegex(ValueError, "no dialogue left .*: 9 lines in, 0 dialogue lines out; "
                                                "9 signs or karaoke \\(Sign\\)$"):
            self.convert(events)

    def test_shared_cases_summarise_as_the_browser_predicts(self):
        """subtitle_cases.json: the summaries web/src/lib/subs/analyse.ts must also give for the same subtitles."""
        for case in json.loads((Path(__file__).parent / "subtitle_cases.json").read_text(encoding="utf-8")):
            with self.subTest(case["name"]):
                (self.dir / "src.subs").write_text(case["subs"], encoding="utf-8")
                other = self.dir / "tr.subs" if "other" in case else None
                if other:
                    other.write_text(case["other"], encoding="utf-8")
                out = io.StringIO()
                with contextlib.redirect_stdout(out), contextlib.suppress(ValueError):
                    ingest.as_srt(self.dir / "src.subs", self.dir / "src.srt", other=other)
                self.assertEqual(out.getvalue().strip().splitlines()[-1], f"src: {case['summary']}")


def srt(*texts):
    return "".join(f"{i + 1}\n00:00:0{i + 1},000 --> 00:00:0{i + 1},900\n{t}\n\n" for i, t in enumerate(texts))


class ByteOrderMarkTests(unittest.TestCase):
    """Official Bilibili tracks put a U+FEFF before most cue texts; a word carrying one used to get no runs."""

    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.dir = Path(temp.name)

    def convert(self, subs, name="src"):
        path = self.dir / f"{name}.subs"
        path.write_text(subs, encoding="utf-8")
        with contextlib.redirect_stdout(io.StringIO()):
            ingest.as_srt(path, self.dir / f"{name}.srt")
        return (self.dir / f"{name}.srt").read_text(encoding="utf-8")

    def misses(self, code, subs):
        """Words of src.srt that the timings export can't find in their cue, as with the job's own words."""
        from learnsubs import langs, text, timings
        lang = langs.get(code)
        out = self.convert(subs)
        self.convert(srt("tr"), "tr")
        cues = text.load_cues(self.dir / "src.srt", lang.clean)
        units = [{"id": i, "start": c.start / 1000, "end": c.end / 1000, "tr_words": [],
                  "src_words": [{"cue": i, "surface": w.surface, "start": None, "end": None} for w in lang.tokenize(c.text)]}
                 for i, c in enumerate(cues)]
        exported, misses = timings.export(self.dir, lang, units, {}, with_text=True)
        return out, exported["source"]["texts"], misses

    def test_chinese_words_after_a_bom_are_found(self):
        lines = ["\ufeff你只有12个小时", "\ufeff\ufeff您要不还是早点回家吧\ufeff", "她现在\ufeff过得好不好"]
        ass = HEADER + "Dialogue: 0,0:00:01.00,0:00:02.00,Default,,0,0,0,,\ufeff这张是EMMA前天晚上十点\n"
        for kind, subs in (("srt", srt(*lines)), ("ass", ass)):
            with self.subTest(kind):
                out, texts, misses = self.misses("zh", subs)
                self.assertNotIn("\ufeff", out)
                self.assertEqual(misses, [])
        self.assertEqual(self.misses("zh", srt(*lines))[1], ["你只有12个小时", "您要不还是早点回家吧", "她现在过得好不好"])

    def test_spaced_words_after_a_bom_are_found_and_a_zwnj_kept(self):
        for code, line, want in (("en", "\ufeffHello there", "Hello there"),
                                 ("fa", "\ufeffمی\u200cخواهم بروم", "می\u200cخواهم بروم")):
            with self.subTest(code):
                out, texts, misses = self.misses(code, srt(line))
                self.assertNotIn("\ufeff", out)
                self.assertEqual(misses, [])
                self.assertEqual(texts, [want])

    def test_direction_marks_are_shown_only_where_text_is_written_right_to_left(self):
        """U+200E/U+200F and the embeddings draw a right-to-left line's punctuation and Latin words where they belong:
        Hebrew and Arabic keep them on screen and their words are found all the same; elsewhere they are no text."""
        from learnsubs import langs, text
        for code, line in (("he", "‏שלום, John.‏"), ("ar", "‫مرحبا‏!‬ يا John‎.")):
            with self.subTest(code):
                out, texts, misses = self.misses(code, srt(line))
                self.assertEqual(texts, [line])
                self.assertEqual(misses, [])
                lang = langs.get(code)
                with contextlib.redirect_stdout(io.StringIO()):  # the source's language known, as a job reads it
                    ingest.as_srt(self.dir / "src.subs", self.dir / "src.srt", lang=lang)
                [cue] = text.load_cues(self.dir / "src.srt", lang.clean)
                self.assertEqual(text.canon(cue.raw), line)
                self.assertFalse([w.surface for w in lang.tokenize(cue.text) if text.DIRECTIONAL.search(w.surface)])
        for code, line, want in (("en", "‎Hello there‎.", "Hello there."),
                                 ("zh", "‎你只有12个小时", "你只有12个小时"), ("ja", "‎頑張った‎にゃ", "頑張ったにゃ")):
            with self.subTest(code):
                out, texts, misses = self.misses(code, srt(line))
                self.assertEqual(texts, [want])
                self.assertEqual(misses, [])
        # a translation's language isn't told to the reader: its marks stay when it has right-to-left letters
        self.assertEqual(self.convert(srt("‏שלום.‏"), "tr").strip().splitlines()[-1], "‏שלום.‏")
        self.assertEqual(self.convert(srt("‎Hello.‎"), "tr").strip().splitlines()[-1], "Hello.")

    def test_zero_width_characters_that_are_text_go_through_unchanged(self):
        """Persian ZWNJ, Hindi ZWJ, Thai/Khmer/Lao ZWSP and the word joiner are part of their text."""
        lines = ["می\u200cخواهم", "क्\u200dष", "สวัสดี\u200bครับ", "ខ្ញុំ\u200bទៅ", "ສະບາຍ\u200bດີ", "a\u2060b"]
        self.assertEqual([e.text for e in pysubs2.SSAFile.from_string(self.convert(srt(*lines)))], lines)


# Link Click S01E02's English subtitles (Bilibili, 23:04): its opening's lyrics after the cold open, its insert song
# in two layers (fill and shadow) over a scene, one lyric under "This one...", and its ending, 9 s before the end.
LINK_CLICK = (event(52_740, 52_740, "Opening Dive Back In Time", "{OP}")
              + event(53_910, 56_410, "Opening Dive Back In Time", "{\\fad(200,200)\\blur1}It didn’t take too long to realize")
              + event(56_410, 59_460, "Opening Dive Back In Time",
                      "{\\fad(200,200)\\blur1}Something has changed in the back of my mind")
              + event(59_460, 60_790, "Opening Dive Back In Time", "{\\fad(200,432)\\blur1}Your eyes")
              + "".join(event(a, b, "Insert Song 02", f"{{\\pos(1700,90)\\blur0.5{tag}}}{text}")
                        for a, b, text in [(1_142_330, 1_146_290, "Someone's always there, waiting in the light"),
                                           (1_147_960, 1_151_000, "whenever you want to lean out,"),
                                           (1_151_250, 1_155_760, "Out into that open window,")]
                        for tag in ("\\c&H9D9D9D&", "\\bord0"))
              + event(1_153_420, 1_154_900, "Default", "This one...")
              + "".join(event(1_308_100 + 5000 * i, 1_312_600 + 5000 * i, "Ending OverThink", f"Overthink {i}")
                        for i in range(14))
              + "".join(event(100_000 + 50_000 * i, 102_000 + 50_000 * i, "Default", f"line {i}") for i in range(20)))
LINK_CLICK_S = 1384.3


class KeptSongTest(unittest.TestCase):
    """A song style's lyrics are taken out only where the song closes the film (ingest.as_srt `closes`): the owner's
    decision of 2026-11-28, a song anywhere else kept, its translation with it."""

    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.dir = Path(tmp.name)
        (self.dir / "tr.subs").write_text(HEADER.replace(
            "Style: Default,", "".join(f"Style: {s},Arial,20,&H00FFFFFF,&H000000FF,&H00000000,&H00000000,0,0,0,0,100,"
                                       f"100,0,0,1,2,1,2,10,10,18,0\n" for s in
                                       ("Opening Dive Back In Time", "Insert Song 02", "Ending OverThink"))
            + "Style: Default,"), encoding="utf-8")
        with (self.dir / "tr.subs").open("a", encoding="utf-8") as f:
            f.write(LINK_CLICK)

    def read(self, **kw):
        with contextlib.redirect_stdout(io.StringIO()):
            songs = ingest.as_srt(self.dir / "tr.subs", self.dir / "tr.srt", **kw)
        return songs, [(e.start, e.text) for e in pysubs2.load(str(self.dir / "tr.srt")) if not e.text.startswith("line")]

    def test_without_the_films_length_every_song_is_taken_out_as_before(self):
        songs, lines = self.read()
        self.assertEqual(lines, [(1_153_420, "This one...")])
        self.assertEqual(len(songs), 3)

    def test_the_songs_that_dont_close_the_film_keep_their_lyrics_once_and_not_over_dialogue(self):
        kept = []
        songs, lines = self.read(closes=lambda w: LINK_CLICK_S - w[1] / 1000 <= 60, kept_songs=kept)
        self.assertEqual(lines, [(53_910, "It didn’t take too long to realize"),
                                 (56_410, "Something has changed in the back of my mind"), (59_460, "Your eyes"),
                                 (1_142_330, "Someone's always there, waiting in the light"),
                                 (1_147_960, "whenever you want to lean out,"), (1_153_420, "This one...")])
        self.assertEqual(songs, [[1_308_100, 1_377_600]])  # the ending, 6 s before the end: taken out
        self.assertEqual(kept, [[52_740, 60_790], [1_142_330, 1_155_760]])

    def test_a_song_in_two_styles_keeps_no_lyrics(self):
        """EMBER's OP in romaji and English: which is the translation's can't be told."""
        events = "".join(event(16_000 + 7000 * i, 22_000 + 7000 * i, f"OP02_{s}", f"{s} {i}")
                         for s in ("Romaji", "English") for i in range(9))
        events += "".join(event(100_000 + 50_000 * i, 102_000 + 50_000 * i, "Default", f"line {i}") for i in range(20))
        (self.dir / "tr.subs").write_text(HEADER + events, encoding="utf-8")
        songs, lines = self.read(closes=lambda w: False)
        self.assertEqual((songs, lines), ([], []))

    def test_a_sources_song_style_follows_the_same_rule(self):
        """The same file read as a film's source (its opening sung in English): the opening stays a line of the source,
        the ending goes."""
        from learnsubs import langs
        src = self.dir / "src.subs"
        src.write_text((self.dir / "tr.subs").read_text(encoding="utf-8"), encoding="utf-8")
        with contextlib.redirect_stdout(io.StringIO()):
            songs = ingest.as_srt(src, self.dir / "src.srt", lang=langs.get("en"),
                                  closes=lambda w: LINK_CLICK_S - w[1] / 1000 <= 60)
        texts = [e.text for e in pysubs2.load(str(self.dir / "src.srt"))]
        self.assertIn("It didn’t take too long to realize", texts)
        self.assertFalse(any(t.startswith("Overthink") for t in texts))
        self.assertEqual(songs, [[1_308_100, 1_377_600]])

    def test_a_kept_songs_lyrics_the_source_has_no_line_under_are_taken_out(self):
        """Link Click's Chinese subtitles leave its songs out: the translation's lyrics would be units with no
        source. Where a transcript has the song, they stay."""
        kept = []
        with contextlib.redirect_stdout(io.StringIO()):
            ingest.as_srt(self.dir / "tr.subs", self.dir / "tr.srt", closes=lambda w: False, kept_songs=kept)
        src = pysubs2.SSAFile()
        src.append(pysubs2.SSAEvent(start=56_500, end=59_000, text="变了"))  # a line heard under the second lyric
        src.save(str(self.dir / "src.srt"))
        with contextlib.redirect_stdout(io.StringIO()):
            ingest.lyrics_without_source(self.dir / "tr.srt", self.dir / "src.srt", kept)
        lyrics = [e.text for e in pysubs2.load(str(self.dir / "tr.srt"))
                  if not e.text.startswith("line") and e.text != "This one..."]
        self.assertEqual(lyrics, ["Something has changed in the back of my mind"])


if __name__ == "__main__":
    unittest.main()
