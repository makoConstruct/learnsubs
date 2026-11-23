"""A section aligned on the CTC engine: the src_aligned.json contract and the emissions cache, on synthetic log-probs;
supplied subtitles (align_section) and a transcript with no word times of its own (align_transcript)."""
import contextlib
import hashlib
import importlib.util
import io
import json
import string
import tempfile
import unittest
from dataclasses import fields, replace
from pathlib import Path

from learnsubs import langs
from learnsubs.ctc import engine
from learnsubs.ctc.models import REGISTRY
from learnsubs.text import Word

HAS_TORCH = all(importlib.util.find_spec(m) for m in ("torch", "torchaudio", "soundfile"))

SPEC = REGISTRY["mms"]
VOCAB = {"<blank>": 0, **{ch: i + 1 for i, ch in enumerate(string.ascii_lowercase)}}
FRAME_S = 0.02
SRT = "1\n00:00:04,000 --> 00:00:05,000\n{}\n"


def write_section(d: Path, text: str):
    import numpy as np
    import soundfile as sf
    sf.write(d / "src_mono16k.wav", np.zeros(8 * 16000, dtype=np.float32), 16000)
    (d / "src.srt").write_text(SRT.format(text), encoding="utf-8")


def synthetic(aligner, text: str, calls: list, said=None):
    """Stands in for the model: 0.9 of each frame's mass on the blank, except where each letter of `text` peaks, every
    3 frames from 4.0 s; or, given `said` ([(start s, letters)]), each piece's letters every 3 frames from its start."""
    import math

    import torch

    def emissions(audio, columns):
        calls.append(columns)
        aligner.set_columns(columns)
        n = int(len(audio) / 16000 / FRAME_S)
        top = torch.full((n,), aligner.blank)
        for at, letters in said or [(4.0, text)]:
            for k, ch in enumerate(ch for ch in letters.lower() if ch in VOCAB):
                top[round(at / FRAME_S) + 3 * k] = aligner.local[VOCAB[ch]]
        em = torch.full((n, len(aligner.local)), math.log(0.1 / (len(aligner.local) - 1)))
        em[torch.arange(n), top] = math.log(0.9)
        # no two exactly equal, as a model's: torchaudio's forced_align can return a worse path than either of two ties
        em += 1e-4 * torch.randn(em.shape, generator=torch.Generator().manual_seed(0))
        em = torch.cat([em, torch.full((n, 1), aligner.spec.star_lp)], dim=1)
        return em, FRAME_S

    aligner.emissions = emissions
    return aligner


@unittest.skipUnless(HAS_TORCH, "needs torch, torchaudio and soundfile")
class AlignSectionTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.d = Path(tmp.name)

    def aligner(self, text, calls, spec=SPEC):
        return synthetic(engine.CtcAligner(spec, VOCAB, remote=True), text, calls)

    def test_a_section_writes_the_aligned_contract_for_the_mms_stream(self):
        from learnsubs.align import align_section
        write_section(self.d, "Bonjour mon ami.")
        calls = []
        align_section(self.aligner("Bonjour mon ami", calls), self.d, langs.get("fr"))
        result = json.loads((self.d / "src_aligned.json").read_text())
        self.assertEqual(set(result), {"lang", "offset_stats", "guard", "audio", "readings", "cues"})
        self.assertEqual(result["guard"], {"lines": 1, "before_cue": 0, "moved": []})
        self.assertEqual((result["lang"], result["audio"]), ("fr", "src_mono16k.wav"))
        self.assertIn("cues_used", result["offset_stats"])
        self.assertEqual(calls, [[0, 1, 2, 9, 10, 13, 14, 15, 18, 21]])  # the blank, then a b i j m n o r u
        [cue] = result["cues"]
        self.assertEqual(set(cue), {"start", "end", "offset", "text", "words"})
        self.assertEqual(cue["text"], "Bonjour mon ami.")
        self.assertEqual([w["surface"] for w in cue["words"]], ["Bonjour", "mon", "ami."])
        for w in cue["words"]:
            self.assertEqual(set(w), {f.name for f in fields(Word)})
        # 13 letters peaking every 3 frames from frame 200; each word's end runs on to the next word's start
        self.assertEqual([(w["start"], w["end"], w["score"]) for w in cue["words"]],
                         [(4.0, 4.42, 0.9), (4.42, 4.6, 0.9), (4.6, 4.74, 0.9)])
        # The line runs from its first word to its last (frames.by_words), where its cue ran from 4 s to 5 s. Its shift
        # is the middle of those that keep its speech in the search's window (3.85 to 5.15 s): -0.35 to +0.15 s.
        self.assertEqual((cue["start"], cue["end"], cue["offset"]), (4.0, 4.74, -0.1))

    def test_a_sung_line_is_not_what_the_shifts_are_fitted_to_and_the_trace_says_so(self):
        from learnsubs import trace
        from learnsubs.align import align_section
        write_section(self.d, "♪ Bonjour mon ami ♪")
        kept = self.d / "kept"
        kept.mkdir()
        with trace.recording(kept):
            align_section(self.aligner("Bonjour mon ami", []), self.d, langs.get("fr"))
        result = json.loads((self.d / "src_aligned.json").read_text())
        # its own shift, -0.1 s, isn't taken: with no line heard, the file's times are kept
        self.assertEqual({k: result["offset_stats"][k] for k in ("cues_used", "cues_fitted", "median")},
                         {"cues_used": 1, "cues_fitted": 0, "median": -0.1})
        self.assertEqual(result["cues"][0]["offset"], 0.0)
        notes = [json.loads(line) for line in (kept / "trace.jsonl").read_text().splitlines()]
        [note] = [n for n in notes if n["kind"] == "align.unfitted"]
        self.assertEqual({k: note[k] for k in ("t0", "t1", "text", "line", "why", "shift_s")},
                         {"t0": 4000, "t1": 5000, "text": "Bonjour mon ami", "line": 0, "why": "sung", "shift_s": 0.0})

    def test_cache_is_not_reused_with_different_columns(self):
        import torch
        from learnsubs.align import align_section
        write_section(self.d, "Bonjour")
        calls = []
        align_section(self.aligner("Bonjour", calls), self.d, langs.get("fr"))
        first = (self.d / "src_aligned.json").read_text()
        align_section(self.aligner("Bonjour", calls), self.d, langs.get("fr"))
        self.assertEqual(len(calls), 1)  # same columns: the cache is used, and aligns the same
        self.assertEqual((self.d / "src_aligned.json").read_text(), first)

        (self.d / "src.srt").write_text(SRT.format("Merci"), encoding="utf-8")
        align_section(self.aligner("Merci", calls), self.d, langs.get("fr"))
        self.assertEqual(len(calls), 2)
        _, _, columns, cut = torch.load(self.d / "emissions_src_mono16k_mms.pt")
        self.assertEqual((columns, cut), (calls[1], [30.0, 2.0, 0.0]))

    def test_cache_is_not_reused_when_the_audio_is_cut_differently_for_the_model(self):
        import torch
        from learnsubs.align import align_section
        write_section(self.d, "Bonjour")
        calls = []
        align_section(self.aligner("Bonjour", calls), self.d, langs.get("fr"))
        align_section(self.aligner("Bonjour", calls, replace(SPEC, chunk_s=5.0, pad_s=0.5)), self.d, langs.get("fr"))
        self.assertEqual(len(calls), 2)
        self.assertEqual(torch.load(self.d / "emissions_src_mono16k_mms.pt")[3], [5.0, 2.0, 0.5])
        # nor one kept from before the cut was recorded (emissions, frame seconds, columns)
        em, frame_s, columns, _ = torch.load(self.d / "emissions_src_mono16k_mms.pt")
        torch.save((em, frame_s, columns), self.d / "emissions_src_mono16k_mms.pt")
        align_section(self.aligner("Bonjour", calls, replace(SPEC, chunk_s=5.0, pad_s=0.5)), self.d, langs.get("fr"))
        self.assertEqual(len(calls), 3)

    def test_cache_is_not_reused_for_another_model_key(self):
        from learnsubs.align import align_section
        write_section(self.d, "Bonjour")
        calls = []
        align_section(self.aligner("Bonjour", calls), self.d, langs.get("fr"))
        other = []
        align_section(self.aligner("Bonjour", other, replace(SPEC, key="mms-other")), self.d, langs.get("fr"))
        self.assertEqual((len(calls), len(other)), (1, 1))
        self.assertTrue((self.d / "emissions_src_mono16k_mms-other.pt").exists())


def write_transcript(d: Path, chunks: list[tuple[float, float]], lines: list[tuple[int, int, str]], seconds=30):
    """A transcript timed by the aligner, as transcribe_section and transcript_srt leave it: transcript.json with a
    segment for each chunk (s), text only, and src.srt's lines (ms, text); and seconds of the audio."""
    import numpy as np
    import soundfile as sf
    sf.write(d / "src_mono16k.wav", np.zeros(seconds * 16000, dtype=np.float32), 16000)
    (d / "transcript.json").write_text(json.dumps(
        {"segments": [{"start": a, "end": b, "text": "x"} for a, b in chunks], "words": [], "cost": 0.0,
         "audio": "src_full.wav", "model": "qwen/qwen3-asr-1.7b"}), encoding="utf-8")
    clock = lambda ms: f"00:{ms // 60000:02d}:{ms // 1000 % 60:02d},{ms % 1000:03d}"
    (d / "src.srt").write_text("".join(f"{k + 1}\n{clock(a)} --> {clock(b)}\n{text}\n\n"
                                       for k, (a, b, text) in enumerate(lines)), encoding="utf-8")


@unittest.skipUnless(HAS_TORCH, "needs torch, torchaudio and soundfile")
class AlignTranscriptTest(unittest.TestCase):
    """A transcript with no word times of its own (Cantonese: Lang.times "aligner"), each run of chunks its lines span
    aligned together inside it."""

    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.d = Path(tmp.name)
        self.yue = langs.in_script(langs.get("yue"), "Hant")

    def aligner(self, said, calls, cues):
        """The synthetic model hearing `said`; each align_cue call recorded in `cues`: (start, end, the words' surfaces,
        the bounds it was given)."""
        aligner = synthetic(engine.CtcAligner(SPEC, VOCAB, remote=True), "", calls, said)
        align_cue = aligner.align_cue

        def recorded(em, frame_s, start_s, end_s, words, *bounds):
            cues.append((start_s, end_s, [w.surface for w in words], bounds))
            align_cue(em, frame_s, start_s, end_s, words, *bounds)
        aligner.align_cue = recorded
        return aligner

    def assert_inside(self, windows, out):
        """Each line of `out` (src_aligned.json's cues) inside its window, longer than nothing, its words inside it, and
        none before the end of the one before."""
        for k, (line, (a, b)) in enumerate(zip(out, windows, strict=True)):
            with self.subTest(line=k):
                self.assertTrue(a <= line["start"] < line["end"] <= b, (a, b, line["start"], line["end"]))
                for w in line["words"]:
                    self.assertTrue(line["start"] <= w["start"] <= w["end"] <= line["end"])
                if k:
                    self.assertLessEqual(out[k - 1]["end"], line["start"])

    def test_windows_are_the_chunks_joined_where_a_line_spans_more_than_one(self):
        from learnsubs.align import windows
        self.assertEqual(windows([(0, 2), (2, 5), (5, 9)], [(0, 5), (5, 12)]), [(0, 5, [0, 1]), (5, 12, [2])])
        self.assertEqual(windows([(0, 2), (4, 7), (7, 9)], [(0, 5), (5, 12)]), [(0, 12, [0, 1, 2])])
        self.assertEqual(windows([(0, 2), (5, 9), (20, 22)], [(0, 5), (5, 12)]),
                         [(0, 5, [0]), (5, 12, [1]), (20, 22, [2])])
        # src.srt's times are whole milliseconds, cut short: a line starting at a chunk's 15.3585 s starts at 15.358
        self.assertEqual(windows([(0.5, 15.0), (15.358, 20.0)], [(0, 15.3585), (15.3585, 22.25)]),
                         [(0, 15.3585, [0]), (15.3585, 22.25, [1])])
        # a chunk with no line (its text all dropped) is no window
        self.assertEqual(windows([(6, 9)], [(0, 5), (5, 12)]), [(5, 12, [0])])

    def test_each_chunk_s_lines_are_aligned_together_inside_it(self):
        from learnsubs import trace
        from learnsubs.align import align_transcript
        # "Hello." "Let's go." in the first chunk, "He's here." in the second
        write_transcript(self.d, [(0.0, 10.0), (10.0, 20.0)],
                         [(500, 4000, "你好。"), (4500, 9000, "我哋走啦。"), (10500, 15000, "佢喺度。")])
        calls, cues = [], []
        aligner = self.aligner([(1.0, "nihao"), (5.0, "wodiezoula"), (11.0, "quxidu")], calls, cues)
        kept = self.d / "kept"
        kept.mkdir()
        with trace.recording(kept), contextlib.redirect_stdout(io.StringIO()):
            align_transcript(aligner, self.d, self.yue)
        # one call a window, with all of its words, held inside it
        self.assertEqual(cues, [(0.0, 10.0, ["你", "好。", "我哋", "走啦。"], (0.0, 10.0)),
                                (10.0, 20.0, ["佢", "喺度。"], (10.0, 20.0))])
        result = json.loads((self.d / "src_aligned.json").read_text())
        self.assertEqual(set(result), {"lang", "audio", "readings", "timing", "cues"})
        self.assertEqual((result["lang"], result["audio"]), ("yue", "src_mono16k.wav"))
        self.assertEqual(result["timing"], {
            "method": "aligner", "model": "qwen/qwen3-asr-1.7b", "windows": 2, "untimed_words": 0,
            "transcript_sha256": hashlib.sha256((self.d / "transcript.json").read_bytes()).hexdigest()})
        self.assertTrue((self.d / "emissions_src_mono16k_mms.pt").exists())
        lines = result["cues"]
        self.assertEqual([line["text"] for line in lines], ["你好。", "我哋走啦。", "佢喺度。"])
        for line in lines:
            self.assertEqual(set(line), {"start", "end", "offset", "text", "words"})
            self.assertEqual(line["offset"], 0)
            self.assertTrue(all(w["score"] is not None for w in line["words"]))
            self.assertEqual((line["start"], line["end"]), (line["words"][0]["start"], line["words"][-1]["end"]))
        self.assertEqual([w["above"] for line in lines for w in line["words"]],
                         ["nei5", "hou2", "ngo5 dei6", "zau2 laa1", "keoi5", "hai2 dou6"])  # Jyutping over each word
        # each word where its letters were heard: 5 letters from 1 s, 10 from 5 s, 6 from 11 s, a letter in 3 frames
        self.assertEqual([w["start"] for line in lines for w in line["words"]], [1.0, 1.12, 5.0, 5.3, 11.0, 11.12])
        self.assertEqual([(line["start"], line["end"]) for line in lines], [(1.0, 1.26), (5.0, 5.56), (11.0, 11.32)])
        notes = [json.loads(line) for line in (kept / "trace.jsonl").read_text().splitlines()]
        [note] = [n for n in notes if n["kind"] == "align.windows"]
        self.assertEqual(note["windows"], [{"t0": 0, "t1": 10000, "lines": [0, 1]}, {"t0": 10000, "t1": 20000, "lines": [2]}])
        checks = {n["name"]: (n["value"], n["pass"]) for n in notes if n["kind"] == "check"}
        self.assertEqual(checks, {"untimed.words": (0, True), "line.longest_s": (4.5, True)})

    def test_lines_without_word_times_of_their_own_keep_inside_their_window_and_apart(self):
        from learnsubs.addition import rebuild_source
        from learnsubs.align import align_transcript
        from learnsubs.layers import source_layer
        lines = [(500, 4000, "你係咪㗎？"),  # "Is it you?": its particle 㗎 has no letters for the aligner
                 (4000, 8000, "OK，走啦。"),  # "OK, let's go.", a line joined across the first two chunks
                 (9000, 10000, "OK。"),  # no letters at all
                 (10000, 11500, "我哋走啦。"),  # "Let's go."
                 (12500, 15000, "佢喺度。"),  # "He's here.", heard only past its chunk's end
                 (16500, 18000, "㗎。")]  # a chunk of only the particle: nothing to align
        chunks = [(0.0, 6.0), (6.0, 12.0), (12.0, 16.0), (16.0, 20.0)]
        write_transcript(self.d, chunks, lines)
        calls, cues = [], []
        aligner = self.aligner([(1.0, "niximi"), (5.0, "zoula"), (10.0, "wodiezoula"), (16.1, "quxidu")], calls, cues)
        with contextlib.redirect_stdout(io.StringIO()):
            align_transcript(aligner, self.d, self.yue)
        self.assertEqual([c[:2] for c in cues], [(0.0, 12.0), (12.0, 16.0)])  # the last window isn't aligned
        result = json.loads((self.d / "src_aligned.json").read_text())
        self.assertEqual({k: result["timing"][k] for k in ("windows", "untimed_words")}, {"windows": 3, "untimed_words": 4})
        out = result["cues"]
        timed = [[w["score"] is not None for w in line["words"]] for line in out]
        self.assertEqual(timed, [[True, True, True, False], [False, True], [False], [True, True], [True, True], [False]])
        # The particle and the OK after it share the pause between 咪 and 走: it is split where the second line's cue
        # starts. "OK。" fills its own pause, up to where the next line's cue starts. A window without letters is its
        # line's.
        self.assertEqual([(w["start"], w["end"]) for w in out[0]["words"][-1:] + out[1]["words"][:1]],
                         [(1.32, 4.0), (4.0, 5.0)])
        self.assertEqual([(line["start"], line["end"]) for line in out[2:4] + out[5:]],
                         [(9.0, 10.0), (10.0, 10.56), (16.0, 20.0)])
        # The words heard only past their window are placed inside it all the same, and their line with them
        self.assertTrue(all(12.0 <= w["start"] <= w["end"] <= 16.0 for w in out[4]["words"]))
        self.assert_inside([(0.0, 12.0)] * 4 + [(12.0, 16.0), (16.0, 20.0)], out)
        # The layer this source makes records its script and its lines in simplified, and is rebuilt as it was.
        layer = source_layer(self.d, self.yue, result)
        self.assertEqual((layer["script"], layer["scripts"]["Hans"]["texts"][0]), ("Hant", "你系咪㗎？"))
        rebuilt = self.d / "rebuilt"
        rebuilt.mkdir()
        rebuild_source(layer, self.yue, rebuilt)
        again = json.loads((rebuilt / "src_aligned.json").read_text())["cues"]
        self.assertEqual([(line["start"], line["end"], line["text"]) for line in again],
                         [(line["start"], line["end"], line["text"]) for line in out])
        self.assertEqual([[(w["surface"], w["start"], w["end"]) for w in line["words"]] for line in again],
                         [[(w["surface"], w["start"], w["end"]) for w in line["words"]] for line in out])


    def aligned(self, chunks, lines, said, seconds=30):
        """align_transcript's lines for a transcript of `chunks` and `lines`, the model hearing `said`; and its calls."""
        from learnsubs.align import align_transcript
        write_transcript(self.d, chunks, lines, seconds)
        calls, cues = [], []
        with contextlib.redirect_stdout(io.StringIO()):
            align_transcript(self.aligner(said, calls, cues), self.d, self.yue)
        return json.loads((self.d / "src_aligned.json").read_text())["cues"], cues

    def test_a_line_with_no_word_of_its_own_is_never_held_to_nothing(self):
        # "Hello." heard at 1 s, the particle 㗎 alone, "Let's go." heard at 6 s, in one 0-12 s chunk. With the cues
        # starting at 0.5, 7 and 8 s, or at 0.5, 0.8 and 1 s, the particle's line was held to 6.0-6.0 or 1.26-1.26
        # (both its cuts at a timed word): it has the time between the two lines' words instead.
        for starts in ((500, 7000, 8000), (500, 800, 1000)):
            with self.subTest(starts=starts):
                out, _ = self.aligned([(0.0, 12.0)], [(starts[0], starts[1], "你好。"), (starts[1], starts[2], "㗎。"),
                                                      (starts[2], 11000, "我哋走啦。")],
                                      [(1.0, "nihao"), (6.0, "wodiezoula")])
                self.assertEqual((out[1]["start"], out[1]["end"]), (1.26, 6.0))
                self.assert_inside([(0.0, 12.0)] * 3, out)
        # Two such lines share that time by their cues' lengths: the particle's 1 s, "OK"'s 3 s
        out, _ = self.aligned([(0.0, 12.0)], [(500, 7000, "你好。"), (7000, 7200, "㗎。"), (7200, 7800, "OK。"),
                                              (7800, 11000, "我哋走啦。")], [(1.0, "nihao"), (6.0, "wodiezoula")])
        self.assertEqual([(line["start"], line["end"]) for line in out[1:3]], [(1.26, 2.445), (2.445, 6.0)])
        self.assert_inside([(0.0, 12.0)] * 4, out)
        # Where the words either side touch (好 ends at 1.26 s as 我 starts), each gives up its second half
        out, _ = self.aligned([(0.0, 6.0)], [(500, 1000, "你好。"), (1000, 1200, "㗎。"), (1200, 5000, "我哋走啦。")],
                              [(1.0, "nihao"), (1.26, "wodiezoula")])
        self.assertEqual((out[1]["start"], out[1]["end"]), (1.19, 1.39))
        self.assert_inside([(0.0, 6.0)] * 3, out)

    def test_lines_sharing_a_gap_of_a_few_milliseconds_are_each_a_millisecond_long_at_least(self):
        # "Hello." heard to 1.26 s, the particle 㗎 and "OK" with no letters, "Let's go." heard from 1.28 s: 20 ms
        # between them. (a) Shared by their cues' lengths (0.1 s and 9 s), the particle's 0.22 ms was stored as
        # (1.26, 1.26). (b) With cues at 1.279, 1.281 and 1.3 s, their outer cuts held them to 1 ms between them.
        cases = {"a": [(500, 1000, "你好。"), (1000, 1100, "㗎。"), (1100, 10100, "OK。"), (10100, 11500, "我哋走啦。")],
                 "b": [(500, 1279, "你好。"), (1279, 1281, "㗎。"), (1281, 1300, "OK。"), (1300, 5000, "我哋走啦。")]}
        for case, lines in cases.items():
            with self.subTest(case=case):
                out, _ = self.aligned([(0.0, 12.0)], lines, [(1.0, "nihao"), (1.28, "wodiezoula")])
                spans = [(line["start"], line["end"]) for line in out[1:3]]
                self.assertEqual((spans[0][0], spans[1][1]), (1.26, 1.28))
                self.assertTrue(all(round(b - a, 3) >= 0.001 for a, b in spans), spans)
                self.assert_inside([(0.0, 12.0)] * 4, out)

    def test_a_line_whose_window_is_too_short_for_its_words_stays_inside_it(self):
        # "Let's go." (10 letters) alone in a 0.1 s chunk, heard just before it: the engine drops the window's start
        # as a bound (too few frames after it) and finds the words at 4.44-5.02 s; they are put inside the window.
        out, _ = self.aligned([(0.0, 5.0), (5.0, 5.1), (5.1, 12.0)],
                              [(500, 4000, "你好。"), (5000, 5100, "我哋走啦。"), (6000, 9000, "佢喺度。")],
                              [(1.0, "nihao"), (4.44, "wodiezoula"), (7.0, "quxidu")])
        self.assertEqual((out[1]["start"], out[1]["end"]), (5.0, 5.1))
        self.assert_inside([(0.0, 5.0), (5.0, 5.1), (5.1, 12.0)], out)

    def test_a_transcript_with_nothing_the_aligner_can_time_is_refused_before_anything_is_paid_for(self):
        from learnsubs.align import align_transcript
        # "OK, go." "Yes.": Latin words, which MMS's pinyin has no letters for
        write_transcript(self.d, [(0.0, 6.0)], [(500, 2000, "OK，go。"), (2500, 4000, "Yes。")])
        calls, cues = [], []
        with self.assertRaisesRegex(ValueError, "no words the aligner can time"):
            align_transcript(self.aligner([], calls, cues), self.d, self.yue)
        self.assertEqual((calls, cues), ([], []))  # no emissions made: nothing sent to the CTC app
        self.assertFalse((self.d / "src_aligned.json").exists())

    def test_a_run_of_chunks_too_long_for_one_window_is_aligned_a_chunk_at_a_time(self):
        from learnsubs.align import MAX_WINDOW_S, windows
        # six 25 s chunks, a line straddling each boundary (more of it after), and one inside each: one run, 150 s
        chunks = [(25.0 * k, 25.0 * k + 25) for k in range(6)]
        lines = sorted([(25 * k + 8, 25 * k + 18) for k in range(6)] + [(25 * k + 23, 25 * k + 30) for k in range(5)])
        self.assertGreater(150, MAX_WINDOW_S)
        found = windows(lines, chunks)
        self.assertEqual(found, [(0.0, 25.0, [0])] + [(25.0 * k, 25.0 * k + 25, [2 * k - 1, 2 * k]) for k in range(1, 6)])
        self.assertEqual(windows(lines[:4], chunks), [(0.0, 75.0, [0, 1, 2, 3])])  # a run of 75 s stays one
        out, cues = self.aligned(chunks, [(a * 1000, b * 1000, "我哋走啦。") for a, b in lines],
                                 [(a + 1, "wodiezoula") for a, b in lines], seconds=160)
        self.assertEqual([c[:2] for c in cues], [(a, b) for a, b, _ in found])
        given = {k: (a, b) for a, b, idx in found for k in idx}
        self.assert_inside([given[k] for k in range(len(lines))], out)

@unittest.skipUnless(HAS_TORCH, "needs torch, torchaudio and soundfile")
class SaidOrWrittenTest(unittest.TestCase):
    def test_a_word_with_a_reading_from_its_file_is_matched_as_said_or_as_written_whichever_fits(self):
        from learnsubs.align import align_said

        class Heard:  # stands in for the aligner: each word scores what the model would write of it, as it is matched
            def __init__(self, heard):
                self.heard, self.calls = heard, 0

            def align_cue(self, em, frame_s, start_s, end_s, words, not_before=None, not_after=None):
                self.calls += 1
                self.bounds = (not_before, not_after)
                for k, w in enumerate(words):
                    w.start, w.end, w.score = start_s + k, start_s + k + 1, self.heard.get(w.said or w.core, 0.0)

        word = lambda core, said="": Word(core, core, "", "", "", said=said)
        # "I like the 2007" said "twenty-oh-seven"; "Sagawa", a name the model writes in kanji
        words = [word("俺は"), word("2007", "トゥエンティオーセブン"), word("佐川", "さがわ")]
        heard = Heard({"俺は": 0.9, "トゥエンティオーセブン": 0.3, "佐川": 0.7, "さがわ": 0.01})
        written = align_said(heard, None, FRAME_S, 0, 3, words)
        self.assertEqual([(w.core, w.said, w.score) for w in words],
                         [("俺は", "", 0.9), ("2007", "トゥエンティオーセブン", 0.3), ("佐川", "", 0.7)])
        self.assertEqual(([w.core for w in written], heard.calls), (["佐川"], 3))
        plain = [word("俺は")]
        self.assertEqual((align_said(heard, None, FRAME_S, 0, 1, plain), heard.calls), ([], 4))
        # words already placed within a line's bounds (align_lines): only the trials as written run, within the same
        placed = [word("佐川", "さがわ")]
        placed[0].start, placed[0].end, placed[0].score = 0.5, 1.0, 0.01
        self.assertEqual(([w.core for w in align_said(heard, None, FRAME_S, 0, 1, placed, 0.5, 2.0, placed=True)],
                          heard.calls, heard.bounds, placed[0].score), (["佐川"], 5, (0.5, 2.0), 0.7))


if __name__ == "__main__":
    unittest.main()
