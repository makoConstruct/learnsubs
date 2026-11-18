"""A section aligned on the CTC engine: the src_aligned.json contract and the emissions cache, on synthetic log-probs."""
import importlib.util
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


def synthetic(aligner, text: str, calls: list):
    """Stands in for the model: 0.9 of each frame's mass on the blank, except where each letter of `text` peaks, every
    3 frames from 4.0 s."""
    import math

    import torch

    def emissions(audio, columns):
        calls.append(columns)
        aligner.set_columns(columns)
        n = int(len(audio) / 16000 / FRAME_S)
        top = torch.full((n,), aligner.blank)
        for k, ch in enumerate(ch for ch in text.lower() if ch in VOCAB):
            top[200 + 3 * k] = aligner.local[VOCAB[ch]]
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
