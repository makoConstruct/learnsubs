"""Telling typeset dialogue from signs and karaoke in the viewer's ASS tracks (serve.as_srt)."""
import contextlib
import io
import json
import tempfile
import unittest
from pathlib import Path

import pysubs2

from learnsubs import serve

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
        serve.as_srt(path, self.dir / "src.srt", other=self.dir / "tr.subs" if other is not None else None)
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
                    serve.as_srt(self.dir / "src.subs", self.dir / "src.srt", other=other)
                self.assertEqual(out.getvalue().strip().splitlines()[-1], f"src: {case['summary']}")


if __name__ == "__main__":
    unittest.main()
