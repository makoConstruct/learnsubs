"""A WebVTT file's character references read as the characters they name (ingest.as_srt); SRT's and ASS's text is
literal."""
import contextlib
import io
import json
import tempfile
import unittest
from pathlib import Path

from learnsubs import ingest, langs, trace
from learnsubs.text import clean_tr, load_cues, tokenize_tr

from test_typeset_subs import HEADER

# Te Papa's English for He Paki Taonga i a Māui E15, as uploaded (YouTube's WebVTT, no hours in its times): two of its
# 70 cues end in &nbsp;, which was shown as written on two pages and in the words' cores ("waka.&nbsp").
PAKI = """WEBVTT

01:46.000 --> 01:49.959
The blade bit over and over

01:51.000 --> 01:54.680
until the tree crashed to the ground.&nbsp;

02:45.000 --> 02:48.199
He really wanted that waka.&nbsp;
"""


class WebVttTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.dir = Path(temp.name)

    def read(self, name, text, lang=None):
        """The file as_srt writes from `text`, as the translation's lines are read (or the source's, with `lang`)."""
        (self.dir / name).write_text(text, encoding="utf-8")
        out = self.dir / ("src.srt" if lang else "tr.srt")
        with contextlib.redirect_stdout(io.StringIO()):
            ingest.as_srt(self.dir / name, out, lang=lang)
        return out

    def test_a_no_break_space_written_as_a_reference_is_one_and_no_part_of_a_word(self):
        cues = load_cues(self.read("tr.subs", PAKI), clean_tr)
        self.assertEqual([c.text for c in cues], ["The blade bit over and over", "until the tree crashed to the ground.",
                                                  "He really wanted that waka."])
        self.assertEqual([(c.start, c.end) for c in cues], [(106000, 109959), (111000, 114680), (165000, 168199)])
        self.assertEqual([w.core for w in tokenize_tr(cues[2].text)], ["He", "really", "wanted", "that", "waka"])

    def test_every_reference_webvtt_names_and_numbered_ones_are_read(self):
        vtt = ("WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nTom &amp; Jerry &lt;3\n\n"
               "00:00:03.000 --> 00:00:04.000\n&lrm;Wait&#8212;what&#x2019;s that?&nbsp;Run!\n\n"
               "00:00:05.000 --> 00:00:06.000\n3 &gt; 2, AT&T &c\n")
        cues = load_cues(self.read("tr.subs", vtt), clean_tr)
        # &lrm; is a direction mark, taken out of text not written right to left as one written as itself is; what
        # names no character stays as written. (A "<" read so is one as the lines are read after: before a ">",
        # text.canon takes the two for a tag, as it does where an SRT file writes them.)
        self.assertEqual([c.text for c in cues], ["Tom & Jerry <3", "Wait—what’s that? Run!",
                                                  "3 > 2, AT&T &c"])
        self.assertEqual([w.surface for w in tokenize_tr(cues[1].text)], ["Wait—what’s", "that?", "Run!"])

    def test_a_right_to_left_source_keeps_its_marks_written_as_references(self):
        # שלום "hello", with a right-to-left mark after its question mark, as the file writes it in either form
        vtt = "WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nשלום?&rlm;\n\n00:00:03.000 --> 00:00:04.000\nשלום?‏\n"
        raw = [c.raw for c in load_cues(self.read("src.subs", vtt, langs.get("he")), lambda t: t)]
        self.assertEqual(raw, ["שלום?‏", "שלום?‏"])

    def test_srt_and_ass_text_is_as_written(self):
        srt = "1\n00:01:51,000 --> 00:01:54,680\nuntil the tree crashed to the ground.&nbsp; Tom &amp; Jerry\n"
        self.assertEqual([c.text for c in load_cues(self.read("tr.subs", srt), clean_tr)],
                         ["until the tree crashed to the ground.&nbsp; Tom &amp; Jerry"])
        ass = HEADER + "Dialogue: 0,0:01:51.00,0:01:54.68,Default,,0,0,0,,Tom &amp; Jerry\n"
        self.assertEqual([c.text for c in load_cues(self.read("tr.ass", ass), clean_tr)], ["Tom &amp; Jerry"])

    def test_the_trace_counts_the_references_read(self):
        (self.dir / "tr.subs").write_text(PAKI, encoding="utf-8")
        with trace.recording(self.dir), contextlib.redirect_stdout(io.StringIO()) as log:
            ingest.as_srt(self.dir / "tr.subs", self.dir / "tr.srt")
        read = next(json.loads(r) for r in (self.dir / "trace.jsonl").read_text().splitlines() if '"ingest.read"' in r)
        self.assertEqual(read["references"], 2)
        self.assertIn("2 character references read", log.getvalue())


if __name__ == "__main__":
    unittest.main()
