"""A section aligned on the CTC engine: the src_aligned.json contract and the emissions cache, on synthetic log-probs;
supplied subtitles (align_section), and the words of a transcript with no word times of its own (chunk_words), which
then go on as a transcriber's."""
import contextlib
import importlib.util
import io
import json
import string
import tempfile
import unittest
from dataclasses import fields, replace
from pathlib import Path
from unittest.mock import patch

from learnsubs import langs
from learnsubs.ctc import engine, streams
from learnsubs.ctc.models import REGISTRY
from learnsubs.ctc.streams import Targets
from learnsubs.text import Word

HAS_TORCH = all(importlib.util.find_spec(m) for m in ("torch", "torchaudio", "soundfile"))

# The one spec, as these tests were written for it: its letters' probabilities as the model gives them, no tail, a
# character of any width weighing 1. The tests that need those turn them on (replace).
SPEC = replace(REGISTRY["omniasr-300m-v2"], renorm=False, tail_s=0.0, wide=1.0, stream="written")
VOCAB = {"<blank>": 0, **{ch: i + 1 for i, ch in enumerate(string.ascii_lowercase)}}
CACHE = f"emissions_src_mono16k_{SPEC.key}.pt"


def as_said(words, vocab, blank):
    """A stand-in model that writes a-z and hears a word as its a-z spelling as said (Word.roman: a Cantonese word's
    toneless pinyin), so that a word with no such letters (a Latin word in Cantonese) has no target."""
    return Targets([[vocab[ch] for ch in w.roman if vocab.get(ch, blank) != blank] for w in words])


# For a transcript with no word times of its own (Cantonese's): what the synthetic model is told to hear are pinyin.
PINYIN = replace(SPEC, stream="as_said")


def hearing_pinyin(test):
    """`test`'s STREAMS with as_said, until it ends."""
    patcher = patch.dict(streams.STREAMS, {"as_said": as_said})
    patcher.start()
    test.addCleanup(patcher.stop)
FRAME_S = 0.02
SRT = "1\n00:00:04,000 --> 00:00:05,000\n{}\n"


def write_section(d: Path, text: str):
    import numpy as np
    import soundfile as sf
    sf.write(d / "src_mono16k.wav", np.zeros(8 * 16000, dtype=np.float32), 16000)
    (d / "src.srt").write_text(SRT.format(text), encoding="utf-8")


def synthetic(aligner, text: str, calls: list, said=None, vocab=VOCAB):
    """Stands in for the model: 0.9 of each frame's mass on the blank, except where each letter of `text` peaks, every
    3 frames from 4.0 s; or, given `said` ([(start s, letters)]), each piece's letters every 3 frames from its start.
    `vocab`: the model's, whose characters are the letters that peak."""
    import math

    import torch

    def emissions(audio, columns):
        calls.append(columns)
        aligner.set_columns(columns)
        n = int(len(audio) / 16000 / FRAME_S)
        top = torch.full((n,), aligner.blank)
        for at, letters in said or [(4.0, text)]:
            for k, ch in enumerate(ch for ch in letters.lower() if ch in vocab):
                top[round(at / FRAME_S) + 3 * k] = aligner.local[vocab[ch]]
        em = torch.full((n, len(aligner.local)), math.log(0.1 / max(1, len(aligner.local) - 1)))  # the rest shared
        em[torch.arange(n), top] = math.log(0.9)
        # no two exactly equal, as a model's: torchaudio's forced_align can return a worse path than either of two ties
        em += 1e-4 * torch.randn(em.shape, generator=torch.Generator().manual_seed(0))
        return engine._table([em], [(0, 0, 0, n)], aligner.spec, aligner.blank), FRAME_S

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

    def test_a_section_writes_the_aligned_contract(self):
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

    def test_a_lines_last_word_runs_its_tail_no_later_than_the_next_lines_first_word(self):
        from learnsubs.align import align_section
        write_section(self.d, "")
        (self.d / "src.srt").write_text("1\n00:00:04,000 --> 00:00:04,400\nBonjour\n\n"
                                        "2\n00:00:04,420 --> 00:00:05,000\nami\n", encoding="utf-8")
        a = synthetic(engine.CtcAligner(replace(SPEC, tail_s=0.08), VOCAB, remote=True), "", [],
                      said=[(4.0, "bonjour"), (4.42, "ami")])
        align_section(a, self.d, langs.get("fr"))
        first, second = (c["words"] for c in json.loads((self.d / "src_aligned.json").read_text())["cues"])
        # Bonjour's r is said at 4.36 s, its path ends at 4.38; ami 0.04 s later. Its tail would run to 4.46.
        self.assertEqual(second[0]["start"], 4.42)
        self.assertEqual(first[-1]["end"], 4.42)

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
        _, _, columns, cut, _ = torch.load(self.d / CACHE)
        self.assertEqual((columns, cut), (calls[1], [30.0, 2.0, 0.0]))

    def test_cache_is_not_reused_when_the_audio_is_cut_differently_for_the_model(self):
        import torch
        from learnsubs.align import align_section
        write_section(self.d, "Bonjour")
        calls = []
        align_section(self.aligner("Bonjour", calls), self.d, langs.get("fr"))
        align_section(self.aligner("Bonjour", calls, replace(SPEC, chunk_s=5.0, pad_s=0.5)), self.d, langs.get("fr"))
        self.assertEqual(len(calls), 2)
        self.assertEqual(torch.load(self.d / CACHE)[3], [5.0, 2.0, 0.5])
        # nor one kept from before the cut was recorded (emissions, frame seconds, columns)
        em, frame_s, columns, *_ = torch.load(self.d / CACHE)
        torch.save((em, frame_s, columns), self.d / CACHE)
        align_section(self.aligner("Bonjour", calls, replace(SPEC, chunk_s=5.0, pad_s=0.5)), self.d, langs.get("fr"))
        self.assertEqual(len(calls), 3)

    def test_cache_is_not_reused_for_another_table_layout(self):
        import torch
        from learnsubs.align import align_section
        write_section(self.d, "Bonjour")
        cache, calls = self.d / CACHE, []
        align_section(self.aligner("Bonjour", calls), self.d, langs.get("fr"))
        self.assertEqual(torch.load(cache)[4], ["any-1", False])
        align_section(self.aligner("Bonjour", calls, replace(SPEC, renorm=True)), self.d, langs.get("fr"))
        self.assertEqual(len(calls), 2)
        self.assertEqual(torch.load(cache)[4], ["any-1", True])
        # nor one kept from before the layout was recorded, its <star> in the column after the kept ones
        em, frame_s, columns, cut, _ = torch.load(cache)
        torch.save((em[:, :len(columns) + 1], frame_s, columns, cut), cache)
        align_section(self.aligner("Bonjour", calls, replace(SPEC, renorm=True)), self.d, langs.get("fr"))
        self.assertEqual(len(calls), 3)

    def test_cache_is_not_reused_for_another_model_key(self):
        from learnsubs.align import align_section
        write_section(self.d, "Bonjour")
        calls = []
        align_section(self.aligner("Bonjour", calls), self.d, langs.get("fr"))
        other = []
        align_section(self.aligner("Bonjour", other, replace(SPEC, key="another-model")), self.d, langs.get("fr"))
        self.assertEqual((len(calls), len(other)), (1, 1))
        self.assertTrue((self.d / "emissions_src_mono16k_another-model.pt").exists())


@unittest.skipUnless(HAS_TORCH, "needs torch, torchaudio and soundfile")
class MainTest(unittest.TestCase):
    def test_one_aligner_a_language(self):
        # Japanese's aligner reads its words with a stream of its own (ctc/models.py for_language): it is not another
        # language's, though the model is the same
        from learnsubs import align
        codes = {"fr1": "fr", "ja1": "ja", "fr2": "fr"}
        made, used = [], []
        with patch.object(align, "load_config", return_value={"sections": [{"name": name} for name in codes]}), \
                patch.object(align, "section_lang", lambda cfg, name: langs.get(codes[name])), \
                patch.object(align, "make_aligner",
                             lambda lang, remote=True: made.append(lang.code) or f"{lang.code}'s aligner"), \
                patch.object(align, "align_section", lambda a, d, lang, separate: used.append((d.name, a))), \
                patch("sys.argv", ["align"]), contextlib.redirect_stdout(io.StringIO()):
            align.main()
        self.assertEqual(made, ["fr", "ja"])
        self.assertEqual(used, [("fr1", "fr's aligner"), ("ja1", "ja's aligner"), ("fr2", "fr's aligner")])


def write_audio(d: Path, seconds: int) -> None:
    """src_mono16k.wav: `seconds` of silence (the synthetic model hears what it is told to)."""
    import numpy as np
    import soundfile as sf
    sf.write(d / "src_mono16k.wav", np.zeros(seconds * 16000, dtype=np.float32), 16000)


def recorded(aligner, cues: list):
    """`aligner` with each align_cue call recorded in `cues`: (start, end, the words' surfaces, the bounds given)."""
    align_cue = aligner.align_cue

    def call(em, frame_s, start_s, end_s, words, *bounds):
        cues.append((start_s, end_s, [w.surface for w in words], bounds))
        align_cue(em, frame_s, start_s, end_s, words, *bounds)
    aligner.align_cue = call
    return aligner


@unittest.skipUnless(HAS_TORCH, "needs torch, torchaudio and soundfile")
class ChunkWordsTest(unittest.TestCase):
    """A transcript with no word times of its own (Cantonese: Lang.times "aligner"): each chunk's words aligned inside
    it, before any line is cut, in the shape a transcriber's words have."""

    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.d = Path(tmp.name)
        self.yue = langs.get("yue")
        hearing_pinyin(self)

    def words(self, chunks, said, seconds=30, spec=PINYIN, vocab=VOCAB):
        """chunk_words for `chunks` ((start, end, text) each), the model (its vocabulary `vocab`) hearing `said`; and
        its align_cue calls."""
        from learnsubs.align import chunk_words
        write_audio(self.d, seconds)
        calls, cues = [], []
        aligner = recorded(synthetic(engine.CtcAligner(spec, vocab, remote=True), "", calls, said, vocab), cues)
        with contextlib.redirect_stdout(io.StringIO()):
            out = chunk_words(aligner, self.d, self.yue, [{"start": a, "end": b, "text": t} for a, b, t in chunks])
        return out, cues

    def assert_in_order(self, chunks, out):
        """Each chunk's words inside it, in order, apart, and a millisecond long at least, as stored."""
        for a, b, text in chunks:
            mine = [w for w in out if a <= w["start"] < b]
            self.assertEqual("".join(w["word"] for w in mine), text.replace(" ", ""))
            for k, w in enumerate(mine):
                self.assertTrue(a <= w["start"] and round(w["end"] - w["start"], 3) >= 0.001 and w["end"] <= b, w)
                if k:
                    self.assertLessEqual(mine[k - 1]["end"], w["start"])

    def test_each_chunk_s_words_are_aligned_inside_it_with_its_span_as_bounds(self):
        # "Hello. Let's go." in the first chunk, "He's here." in the second
        chunks = [(0.0, 10.0, "你好。我哋走啦。"), (10.0, 20.0, "佢喺度。")]
        out, cues = self.words(chunks, [(1.0, "nihao"), (5.0, "wodiezoula"), (11.0, "quxidu")])
        # one call a chunk, with all of its words, held inside it
        self.assertEqual(cues, [(0.0, 10.0, ["你", "好。", "我哋", "走啦。"], (0.0, 10.0)),
                                (10.0, 20.0, ["佢", "喺度。"], (10.0, 20.0))])
        self.assertTrue((self.d / CACHE).exists())
        # a transcriber's words: each word where its letters were heard (5 letters from 1 s, 10 from 5 s, 6 from 11 s,
        # a letter every 3 frames), its end on to the next word's start, and the aligner's score
        self.assertEqual([set(w) for w in out], [{"word", "start", "end", "score"}] * 6)
        self.assertEqual([(w["word"], w["start"]) for w in out],
                         [("你", 1.0), ("好。", 1.12), ("我哋", 5.0), ("走啦。", 5.3), ("佢", 11.0), ("喺度。", 11.12)])
        self.assertTrue(all(w["score"] is not None for w in out))
        self.assert_in_order(chunks, out)

    def test_a_word_the_aligner_cannot_time_is_put_between_its_neighbours(self):
        # "Is it Joe? OK, let's go.": "Joe" and "OK" have no pinyin (Latin words). Each lasts as long
        # as a word of its characters may (1.0 s: a character for each three letters), straight after 咪; the rest of
        # the time to 走 stays a pause.
        out, _ = self.words([(0.0, 10.0, "你係咪Joe？OK，走啦。")], [(1.0, "niximi"), (5.0, "zoula")])
        self.assertEqual([(w["word"], w["start"], w["end"], w["score"] is None) for w in out[2:6]],
                         [("咪", 1.24, 1.32, False), ("Joe？", 1.32, 2.32, True), ("OK，", 2.32, 3.32, True),
                          ("走啦。", 5.0, 5.26, False)])
        # Where the time between them is shorter than that (1.18 s for 2.0 s), they share it in order, by their
        # letters (3 and 2)
        out, _ = self.words([(0.0, 10.0, "你係咪Joe？OK，走啦。")], [(1.0, "niximi"), (2.5, "zoula")])
        self.assertEqual([(w["word"], w["start"], w["end"]) for w in out[2:5]],
                         [("咪", 1.24, 1.32), ("Joe？", 1.32, 2.028), ("OK，", 2.028, 2.5)])
        # Where the words either side touch (咪 ends at 1.32 s as 走 starts), the word before gives up its second half
        out, _ = self.words([(0.0, 10.0, "你係咪Joe？走啦。")], [(1.0, "niximi"), (1.32, "zoula")])
        self.assertEqual([(w["word"], w["start"], w["end"]) for w in out[2:5]],
                         [("咪", 1.24, 1.28), ("Joe？", 1.28, 1.32), ("走啦。", 1.32, 1.58)])
        self.assert_in_order([(0.0, 10.0, "你係咪Joe？走啦。")], out)

    def test_a_chunk_with_no_word_timed_has_its_words_spread_over_it(self):
        # "OK, go." (Latin, no letters for the aligner) alone in its chunk, beside "Hello." heard in the one before
        chunks = [(0.0, 4.0, "你好。"), (4.0, 7.0, "OK，go。")]
        out, cues = self.words(chunks, [(1.0, "nihao")])
        self.assertEqual([c[:2] for c in cues], [(0.0, 4.0), (4.0, 7.0)])  # each chunk is given to the aligner
        self.assertEqual([(w["word"], w["start"], w["end"], w["score"]) for w in out[2:]],
                         [("OK，", 4.0, 5.5, None), ("go。", 5.5, 7.0, None)])
        self.assert_in_order(chunks, out)

    def test_words_whose_chunk_is_too_short_for_them_stay_inside_it(self):
        # "Let's go." (10 letters) alone in a 0.1 s chunk, heard just before it: the engine drops the chunk's start as
        # a bound (too few frames after it) and finds the words at 4.44-5.02 s; they are put inside the chunk.
        chunks = [(0.0, 5.0, "你好。"), (5.0, 5.1, "我哋走啦。"), (5.1, 12.0, "佢喺度。")]
        out, _ = self.words(chunks, [(1.0, "nihao"), (4.44, "wodiezoula"), (7.0, "quxidu")])
        self.assertEqual([(w["word"], w["start"], w["end"], w["score"]) for w in out[2:4]],
                         [("我哋", 5.0, 5.05, None), ("走啦。", 5.05, 5.1, None)])
        self.assert_in_order(chunks, out)

    def test_a_word_the_aligner_stretched_over_a_silence_ends_its_characters_time_after_it_starts(self):
        from learnsubs.align import CAPPED_CHARACTER_S, CAPPED_WORD_S
        self.assertEqual((CAPPED_WORD_S, CAPPED_CHARACTER_S), (1.0, 0.3))
        # "In 1997 he came." with the year written out (一九九七年, five characters: 2.2 s at most), its last letter heard
        # 5 s after its first; then 佢嚟咗 "he came", each word shorter than its 1.0 s, as it was aligned. And the year
        # in digits (1997年: 1997 said 一九九七, 1.9 s at most), its last letter 5 s on.
        out, _ = self.words([(0.0, 9.0, "一九九七年佢嚟咗。"), (9.0, 18.0, "1997年佢嚟咗。")],
                            [(1.0, "yijiujiuqinia"), (6.0, "n"), (6.5, "qulizuo"),
                             (10.0, "yijiujiuq"), (15.0, "inian"), (15.5, "qulizuo")])
        self.assertEqual([(w["word"], w["start"], w["end"]) for w in out],
                         [("一九九七年", 1.0, 3.2), ("佢", 6.5, 6.62), ("嚟", 6.62, 6.74), ("咗。", 6.74, 6.88),
                          ("1997", 10.0, 11.9), ("年", 15.06, 15.5), ("佢", 15.5, 15.62), ("嚟", 15.62, 15.74),
                          ("咗。", 15.74, 15.88)])
        # A bare 1997 is said as a number, 一千九百九十七 "one thousand nine hundred and ninety-seven": 2.8 s
        from learnsubs.align import said_characters
        [w] = self.yue.tokenize("1997")
        self.assertEqual((w.above, said_characters(w)), ("jat1 cin1 gau2 baak3 gau2 sap6 cat1", 7))
        [w] = self.yue.tokenize("Hello")  # a Latin word: a character for each three letters, rounded up
        self.assertEqual(said_characters(w), 2)

    def test_a_word_without_a_time_after_a_capped_one_is_put_after_its_capped_end(self):
        # "Collect... OK, let's go.": 收 (one character, 1.0 s at most) heard from 1.0 s, its last letter at 5.0 s;
        # "OK" has no letters, and is put straight after 收's capped end, for 1.0 s at most: the rest of the time to 走
        # stays a pause
        out, _ = self.words([(0.0, 9.0, "收OK，走啦。")], [(1.0, "sho"), (5.0, "u"), (5.5, "zoula")])
        self.assertEqual([(w["word"], w["start"], w["end"], w["score"] is None) for w in out],
                         [("收", 1.0, 2.0, False), ("OK，", 2.0, 3.0, True), ("走啦。", 5.5, 5.76, False)])

    def test_a_word_the_aligner_timed_takes_its_tail_before_it_is_capped(self):
        # 收 heard from 1.0 s, its last letter at 5.0 s, with a spec whose words run 0.08 s past their path ends: 收 ends
        # the 1.0 s a word of one character may last after its start, the tail inside it; 走啦 (its last letter at
        # 5.74 s, its path end 5.76 s) runs its tail
        out, _ = self.words([(0.0, 9.0, "收，走啦。")], [(1.0, "sho"), (5.0, "u"), (5.5, "zoula")],
                            spec=replace(PINYIN, tail_s=0.08))
        self.assertEqual([(w["word"], w["start"], w["end"]) for w in out], [("收，", 1.0, 2.0), ("走啦。", 5.5, 5.84)])

    def test_a_word_put_between_its_neighbours_takes_no_tail(self):
        # "Is it Joe?" with nothing heard after 咪, and a 0.08 s tail: 咪 runs its tail (its path end 1.32 s), and
        # "Joe", put straight after it, lasts the 1.0 s a word of its characters may, no more
        out, _ = self.words([(0.0, 10.0, "你係咪Joe？")], [(1.0, "niximi")], spec=replace(PINYIN, tail_s=0.08))
        self.assertEqual([(w["word"], w["start"], w["end"], w["score"] is None) for w in out[2:]],
                         [("咪", 1.24, 1.4, False), ("Joe？", 1.4, 2.4, True)])

    def test_a_word_runs_on_to_the_next_only_where_no_word_without_a_time_is_between(self):
        # 咪 ends at 1.32 s and 走 starts 0.18 s later, with "Joe" between them: 咪 keeps its end and "Joe" is given the
        # gap; without "Joe", 咪 runs on to 走's start
        out, _ = self.words([(0.0, 10.0, "你係咪Joe？走啦。")], [(1.0, "niximi"), (1.5, "zoula")])
        self.assertEqual([(w["word"], w["start"], w["end"]) for w in out[2:5]],
                         [("咪", 1.24, 1.32), ("Joe？", 1.32, 1.5), ("走啦。", 1.5, 1.76)])
        out, _ = self.words([(0.0, 10.0, "你係咪走啦。")], [(1.0, "niximi"), (1.5, "zoula")])
        self.assertEqual([(w["word"], w["start"], w["end"]) for w in out[2:4]], [("咪", 1.24, 1.5), ("走啦。", 1.5, 1.76)])

    def test_a_word_without_a_time_at_a_chunk_s_end_or_start_keeps_to_its_timed_neighbour(self):
        # "Is it Joe?" with nothing heard after 咪: "Joe" lasts 1.0 s after it, not to the chunk's end (10 s)
        out, _ = self.words([(0.0, 10.0, "你係咪Joe？")], [(1.0, "niximi")])
        self.assertEqual([(w["word"], w["start"], w["end"]) for w in out[2:]], [("咪", 1.24, 1.32), ("Joe？", 1.32, 2.32)])
        # "Sorry, let's go." with nothing heard before 走: "Sorry" (five letters, two characters: 1.3 s at most) ends
        # where 走 starts, not from the chunk's start (0 s)
        out, _ = self.words([(0.0, 10.0, "Sorry，走啦。")], [(5.0, "zoula")])
        self.assertEqual([(w["word"], w["start"], w["end"]) for w in out[:2]],
                         [("Sorry，", 3.7, 5.0), ("走啦。", 5.0, 5.26)])

    def test_a_word_the_model_has_no_letters_for_is_timed_by_the_aligner(self):
        # "OK, hello." with a model that writes Latin letters only, given each word as written: 你 and 好 are any-letter
        # tokens, timed by the path around OK's letters (heard at 1.0 s) and scoring nothing; no word is left without a
        # time of its own
        out, cues = self.words([(0.0, 6.0, "OK，你好。")], [(1.0, "ok")], spec=SPEC)
        self.assertEqual([c[2] for c in cues], [["OK，", "你", "好。"]])
        self.assertEqual([(w["word"], w["score"]) for w in out[1:]], [("你", 0.0), ("好。", 0.0)])
        self.assertEqual((out[0]["word"], out[0]["start"]), ("OK，", 1.0))
        self.assertGreater(out[0]["score"], 0.5)
        self.assert_in_order([(0.0, 6.0, "OK，你好。")], out)

    def test_a_model_that_writes_han_times_each_word_at_its_first_characters_peak(self):
        # "Leave on 15 March." as Cantonese is given to the CTC app since 2026-11-25: the production stream, each word
        # as written (Word.written), over a vocabulary with the chunk's characters. The number span 15日 is said all
        # by its first word (十五號), and 日 has nothing written: no target. Each character peaks 3 frames after the one
        # before, 三 at 1.0 s, 走 at 3.0 s.
        han = {**VOCAB, **{ch: len(VOCAB) + k for k, ch in enumerate("三月十五號走啦")}}
        chunks = [(0.0, 6.0, "3月15日走啦。")]
        self.assertEqual([(w.core, w.written) for w in self.yue.tokenize(chunks[0][2])],
                         [("3", "三"), ("月", "月"), ("15", "十五號"), ("日", ""), ("走啦", "走啦")])
        out, cues = self.words(chunks, [(1.0, "三月十五號"), (3.0, "走啦")], spec=SPEC, vocab=han)
        self.assertEqual([c[2] for c in cues], [["3", "月", "15", "日", "走啦。"]])
        starts = {w["word"]: w["start"] for w in out}
        self.assertEqual([starts[k] for k in ("3", "月", "15", "走啦。")], [1.0, 1.06, 1.12, 3.0])
        fifteen, day = out[2], out[3]
        self.assertTrue(all(w["score"] is not None for w in out if w is not day))
        # 日 is put straight after 15, its timed neighbour (whose path ends at 1.26 s), for the 1.0 s a word of one
        # character may last, with no score of its own
        self.assertEqual(fifteen["end"], 1.26)
        self.assertEqual((day["word"], day["start"], day["end"], day["score"]), ("日", 1.26, 2.26, None))
        self.assert_in_order(chunks, out)

    def test_a_transcript_with_no_words_is_refused_before_anything_is_paid_for(self):
        from learnsubs.align import chunk_words
        write_audio(self.d, 10)
        calls, cues = [], []
        aligner = recorded(synthetic(engine.CtcAligner(PINYIN, VOCAB, remote=True), "", calls, []), cues)
        for segments in ([], [{"start": 0.0, "end": 6.0, "text": "♪♪"}]):  # nothing transcribed, or no words in it
            with self.subTest(segments=segments), self.assertRaisesRegex(ValueError, "has no words"):
                chunk_words(aligner, self.d, self.yue, segments)
        self.assertEqual((calls, cues), ([], []))  # no emissions made: nothing sent to the CTC app
        # A transcript with words is timed, even where the model has letters for none of them ("OK, go.": Latin words,
        # which have no pinyin): they are put over their chunk
        with contextlib.redirect_stdout(io.StringIO()):
            out = chunk_words(aligner, self.d, self.yue, [{"start": 0.0, "end": 6.0, "text": "OK，go。"}])
        self.assertEqual([(w["word"], w["start"], w["end"], w["score"]) for w in out],
                         [("OK，", 0.0, 3.0, None), ("go。", 3.0, 6.0, None)])


# The Last Dance 550-850 s (work/chinese-varieties-4a/runs/ld1), the transcript's chunk at 16.833-33.05 s: "Uncle,
# Uncle Ming. Uncle. Have a cup of tea, thank you, thank you. What's up? The brat's useless, don't mention it. Ah
# Suk-yin." (收 sau1 "collect" for 叔 suk1 "uncle", as Qwen heard it). "Uncle, Uncle Ming. Uncle." is said at 16.7 to
# 18.1 s and "have a cup of tea" 7.6 s later.
UNCLE_MING = "收，啱面收。收。一杯茶，唔該唔該。咩事啊？衰仔唔生事，唔好提。阿淑燕咯。"
# The film's own subtitles there, on the audio's timeline: "Why such a temper?", "Uncle Ming", "Have some tea", "Thank
# you", "What happened?", "The brat's good for nothing, don't mention it", "Go have a smoke"
UNCLE_MING_TR = [(14875, 16833, "為什麼大發雷霆了？"), (16833, 18458, "明叔"), (25083, 25708, "喝茶吧"),
                 (25708, 26583, "謝謝"), (27458, 28583, "發生什麼事了？"), (28583, 30083, "臭小子不長進，別提了"),
                 (32250, 33250, "去抽煙吧")]


@unittest.skipUnless(HAS_TORCH, "needs torch, torchaudio and soundfile")
class TranscriptTimedByTheAlignerTest(unittest.TestCase):
    """A transcript whose words the aligner times goes on as any transcriber's: its lines cut by the same rules on its
    words' times (transcribe.transcript_lines), and timed from them (source_timing.asr_section)."""

    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.d = Path(tmp.name)
        hearing_pinyin(self)

    def source(self, span, text, said, tr=()):
        """The source made from a transcript of one chunk (`span`, s) whose answer is `text`, the model hearing `said`,
        beside translation lines `tr` ((start, end ms, text)): transcript.json's words and src_aligned.json's lines."""
        from types import SimpleNamespace

        from learnsubs import source_timing, transcribe
        write_audio(self.d, 40)
        clock = lambda ms: f"00:{ms // 60000:02d}:{ms // 1000 % 60:02d},{ms % 1000:03d}"
        if tr:
            (self.d / "tr.srt").write_text("".join(f"{k + 1}\n{clock(a)} --> {clock(b)}\n{t}\n\n"
                                                   for k, (a, b, t) in enumerate(tr)), encoding="utf-8")
        aligner = synthetic(engine.CtcAligner(PINYIN, VOCAB, remote=True), "", [], said)
        with patch.object(transcribe, "sound_chunks", return_value=([span], [{"start": 0.0, "end": 40.0}])), \
                patch.object(transcribe, "chunks_from_cues", return_value=[(0.0, 40.0)]), \
                patch.object(transcribe.subprocess, "run", return_value=SimpleNamespace(stdout="40")), \
                patch.object(transcribe, "transcribe_clip", return_value={"text": text}), \
                contextlib.redirect_stdout(io.StringIO()):
            transcribe.transcript_srt(self.d, langs.get("yue"), aligner=aligner)
            yue = langs.in_script(langs.get("yue"), "Hant")  # as make_source reads the transcript's lines
            source_timing.asr_section(self.d, yue)
        words = json.loads((self.d / "transcript.json").read_text())["words"]
        return words, json.loads((self.d / "src_aligned.json").read_text())

    def test_a_line_is_cut_where_the_speech_stops_as_the_aligner_heard_it(self):
        # 收，啱面收。收。 from 16.9 s, 19 letters 0.06 s apart (to 18.04 s), and 一杯茶 7.6 s later
        words, result = self.source((16.833, 33.05), UNCLE_MING, [
            (16.9, "shouyanmianshoushou"), (25.64, "yibeicha"), (26.3, "wugaiwugai"), (27.5, "mieshia"),
            (28.7, "shuaizaiwushengshi"), (29.9, "wuhaoti"), (32.3, "ashuyange")], UNCLE_MING_TR)
        lines = result["cues"]
        self.assertEqual([line["text"] for line in lines], ["收，啱面收。收。", "一杯茶，唔該唔該。", "咩事啊？",
                                                            "衰仔唔生事，唔好提。", "阿淑燕咯。"])
        # 收。's last letter at 17.98 s; 一杯茶's end runs on to 唔該's start (0.22 s on), and 唔該。 ends at 26.86 s
        self.assertEqual([(line["start"], line["end"]) for line in lines[:2]], [(16.9, 18.0), (25.64, 26.86)])
        for line in lines:
            with self.subTest(line=line["text"]):
                self.assertLessEqual(line["end"] - line["start"], 7.0)
                ws = line["words"]
                self.assertTrue(all(b["start"] - a["end"] <= 2.5 for a, b in zip(ws, ws[1:])))
        # every word has the time the aligner gave it
        self.assertEqual([(w["surface"], w["start"], w["end"]) for line in lines for w in line["words"]],
                         [(w["word"], w["start"], w["end"]) for w in words])
        self.assertEqual(result["timing"]["method"], "asr")

    def test_a_word_the_aligner_stretched_over_a_silence_does_not_hold_its_line_over_it(self):
        # As MMS, the aligner then in use, heard The Last Dance's chunk (2026-11-24): the third 收 "collect" from
        # 17.56 s, its last letter at 25.0 s, after the 7.3 s silence; the fourth 收 and 一杯茶 "a cup of tea" straight
        # after it. 收's end is held to 1.0 s after its start: the line is cut at the silence, which no line spans.
        words, result = self.source((16.833, 33.05), UNCLE_MING, [
            (16.9, "shouyanmiansho"), (25.0, "ushouyibeicha"), (26.3, "wugaiwugai"), (27.5, "mieshia"),
            (28.7, "shuaizaiwushengshi"), (29.9, "wuhaoti"), (32.3, "ashuyange")], UNCLE_MING_TR)
        self.assertEqual([(w["word"], w["start"], w["end"]) for w in words[1:4]],
                         [("啱面", 17.14, 17.56), ("收。", 17.56, 18.56), ("收。", 25.06, 25.3)])
        lines = result["cues"]
        self.assertEqual([(line["text"], line["start"], line["end"]) for line in lines[:2]],
                         [("收，啱面收。", 16.9, 18.56), ("收。一杯茶，", 25.06, 25.74)])
        self.assertTrue(all(line["end"] - line["start"] <= 7.0 for line in lines))

    def test_a_word_without_a_time_does_not_hold_its_line_over_a_pause(self):
        # "Is it Joe? Let's go.": 你係咪 heard from 1.0 s and 走啦 at 17.0 s in a chunk of 0.5 to 20 s. "Joe" has no
        # letters (a Latin word): it lasts 1.0 s at most after 咪, so the line ends there and the next starts at 17.0 s.
        words, result = self.source((0.5, 20.0), "你係咪Joe？走啦。", [(1.0, "niximi"), (17.0, "zoula")])
        lines = result["cues"]
        self.assertEqual([line["text"] for line in lines], ["你係咪Joe？", "走啦。"])
        mi, joe = words[2], words[3]
        self.assertEqual((mi["word"], joe["word"], joe["start"], joe["score"]), ("咪", "Joe？", mi["end"], None))
        self.assertEqual((lines[0]["end"], lines[1]["start"]), (round(mi["end"] + 1.0, 3), 17.0))
        self.assertLessEqual(lines[0]["end"] - joe["start"], 1.0)

    def test_a_stock_phrase_in_a_chunk_leaves_the_rest_of_it_with_its_times(self):
        # "Hello. Thanks for watching! Let's go.": 多謝大家收看 "thanks for watching" is never aligned; 你好 heard at 1.0 s
        # and 走啦 at 5.0 s keep those times
        words, result = self.source((0.5, 9.0), "你好。多謝大家收看！走啦。", [(1.0, "nihao"), (5.0, "zoula")])
        self.assertEqual([(w["word"], w["start"]) for w in words], [("你", 1.0), ("好。", 1.12), ("走啦。", 5.0)])
        self.assertEqual("".join(line["text"] for line in result["cues"]), "你好。走啦。")

    def test_a_word_keeps_the_time_the_aligner_gave_it_through_the_whole_path(self):
        # "He gave me $20, see you at 3:15, OK? That guy is handsome.": numbers said as words (二十蚊 "twenty dollars",
        # 三點三 "three fifteen"), a Latin word with no letters, the particle 㗎 (ga) and 嗰 "that" (ge), words of two
        # characters
        from learnsubs.addition import rebuild_source
        from learnsubs.layers import source_layer
        text = "佢俾咗$20我，3:15見，OK㗎？嗰個人好靚仔。"
        words, result = self.source((0.5, 9.0), text, [(1.0, "qubizuoershiwenwo"), (3.0, "sandiansanjian"),
                                                       (5.5, "ga"), (6.0, "gegerenhaoliangzai")])
        got = [(w["surface"], w["start"], w["end"]) for line in result["cues"] for w in line["words"]]
        self.assertEqual(got, [(w["word"], w["start"], w["end"]) for w in words])
        given = {w["word"]: (w["start"], w["score"] is not None) for w in words}
        # $20 after 佢俾咗's 7 letters; OK after 見's last letter (3.78 s), before 㗎, heard at 5.5 s
        self.assertEqual({k: given[k] for k in ("$20", "3:15", "OK", "㗎？", "嗰個", "靚仔。")},
                         {"$20": (1.42, True), "3:15": (3.0, True), "OK": (3.8, False), "㗎？": (5.5, True),
                          "嗰個": (6.0, True), "靚仔。": (6.6, True)})
        # The layer this source makes records its script and its lines in simplified (嗰 kept), and is rebuilt as it was
        yue = langs.in_script(langs.get("yue"), "Hant")
        layer = source_layer(self.d, yue, result)
        self.assertEqual(layer["script"], "Hant")
        # one line: its chunk is 8.5 s long, its words 1.0 to 7.04 s; 俾 "give" written 畀 (han.SPELLINGS), its words,
        # letters and times those of 俾 (the 7 letters above)
        self.assertEqual([line["text"] for line in result["cues"]], [text.replace("俾", "畀")])
        self.assertEqual(layer["scripts"]["Hans"]["texts"], ["佢畀咗$20我，3:15见，OK㗎？嗰个人好靓仔。"])
        rebuilt = self.d / "rebuilt"
        rebuilt.mkdir()
        rebuild_source(layer, yue, rebuilt)
        again = json.loads((rebuilt / "src_aligned.json").read_text())["cues"]
        self.assertEqual([(line["start"], line["end"], line["text"]) for line in again],
                         [(line["start"], line["end"], line["text"]) for line in result["cues"]])
        self.assertEqual([(w["surface"], w["start"], w["end"]) for line in again for w in line["words"]], got)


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
