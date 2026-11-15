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


if __name__ == "__main__":
    unittest.main()
