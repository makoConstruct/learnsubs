"""Word-level forced alignment of the spoken-language subtitle text against (vocal-separated) audio.

Each word's pronunciation is romanised (see langs/: kana -> romaji for Japanese, accents dropped for
French, uroman for other scripts, from the vowelled form readings.py writes for Arabic and Hebrew) and aligned with the MMS-300m forced-alignment CTC model (character vocabulary a-z). Alignment
runs per cue inside the cue's time window (plus padding), with a free-of-cost <star> token at both ends to absorb neighbouring speech.
"""
import json
import subprocess
import sys
import time
from dataclasses import asdict, replace
from pathlib import Path

import numpy as np
import soundfile as sf
import torch
import torchaudio.functional as AF
from huggingface_hub import hf_hub_download

from . import mms, readings
from .extract import WORK, load_config, section_lang
from .text import load_cues

SR = mms.SR
PAD_S = 0.6
LOW_CONF = 0.15  # mean char prob below which a raw-mix cue is redone on separated vocals


class Aligner:
    def __init__(self, remote=True):
        self.remote = remote
        self.gpu_seconds = 0.0  # wall-clock seconds of remote MMS calls, for the spend record
        self.model = None if remote else mms.load_model()
        self.vocab = json.loads(Path(hf_hub_download(mms.MODEL_ID, "vocab.json")).read_text())
        self.blank = self.vocab["<blank>"]
        self.star = len(self.vocab)  # extra emission column

    def emissions(self, audio: np.ndarray) -> tuple[torch.Tensor, float]:
        """Log-probs for the whole file (on Modal unless remote=False). Returns (T x C+1, frame seconds)."""
        t = time.time()
        em = mms.logprobs(audio, self.remote, self.model)
        if self.remote:
            self.gpu_seconds += time.time() - t
        print(f"  MMS on {'Modal' if self.remote else 'CPU'}: {len(audio) / SR:.0f} s of audio in {time.time() - t:.1f} s",
              flush=True)
        frame_s = len(audio) / SR / em.shape[0]
        # <star>: a flat mildly-penalised "anything" token that soaks up neighbouring speech at cue edges.
        em = torch.cat([em, torch.full((em.shape[0], 1), -2.0)], dim=1)
        return em, frame_s

    def targets(self, words):
        tokens, owner = [self.star], [-1]
        for i, w in enumerate(words):
            for ch in w.roman:
                if ch in self.vocab:
                    tokens.append(self.vocab[ch])
                    owner.append(i)
        tokens.append(self.star)
        owner.append(-1)
        return tokens, owner

    def path_logprob(self, em, frame_s, start_s, end_s, tokens):
        f0, f1 = max(0, int(start_s / frame_s)), min(em.shape[0], int(end_s / frame_s))
        if f1 - f0 < 2 * len(tokens):
            return None
        _, scores = AF.forced_align(em[None, f0:f1], torch.tensor([tokens], dtype=torch.int32), blank=self.blank)
        return float(scores.sum())

    def estimate_offsets(self, em, frame_s, cues_words, search=3.0, step=0.05, window=9):
        """Subtitle tracks ripped from other releases are shifted, and the shift drifts (A: +0.25 s,
        B: -1.52 s in Eva 3.33). For each cue find the shift that best explains its text, then smooth
        with a running median over neighbouring cues. Cues too short to judge take their neighbours'."""
        offsets = np.arange(-search, search + 1e-9, step)
        best = np.full(len(cues_words), np.nan)
        for k, ((s, e), words) in enumerate(cues_words):
            tokens, _ = self.targets(words)
            if len(tokens) < 8:
                continue
            lps = [self.path_logprob(em, frame_s, s + o - 0.15, e + o + 0.15, tokens) for o in offsets]
            if any(lp is None for lp in lps):
                continue
            best[k] = offsets[int(np.argmax(lps))]
        known = np.flatnonzero(~np.isnan(best))
        if not len(known):  # no cue long enough to judge: keep the subtitles' own times
            return [0.0] * len(best), {"cues_used": 0}
        smooth = []
        for k in range(len(best)):
            near = known[np.argsort(np.abs(known - k))[:window]]
            smooth.append(round(float(np.median(best[near])), 3))
        dev = np.abs(best[known] - np.array(smooth)[known])
        return smooth, {"cues_used": int(len(known)), "median": round(float(np.median(best[known])), 3),
                        "range": [min(smooth), max(smooth)], "mad_after_smoothing": round(float(np.median(dev)), 3),
                        "within_0.3s": round(float(np.mean(dev < 0.3)), 2)}

    def align_cue(self, em, frame_s, start_s, end_s, words):
        tokens, owner = self.targets(words)
        if len(tokens) == 2:
            return
        f0 = max(0, int((start_s - PAD_S) / frame_s))
        f1 = min(em.shape[0], int((end_s + PAD_S) / frame_s))
        # CTC needs >= one frame per token plus blanks between repeats.
        need = len(tokens) + sum(a == b for a, b in zip(tokens, tokens[1:]))
        while f1 - f0 < need and (f0 > 0 or f1 < em.shape[0]):
            f0, f1 = max(0, f0 - 5), min(em.shape[0], f1 + 5)
        if f1 - f0 < need:
            return
        seg = em[f0:f1]
        path, scores = AF.forced_align(seg[None], torch.tensor([tokens], dtype=torch.int32), blank=self.blank)
        spans = AF.merge_tokens(path[0], scores[0].exp(), blank=self.blank)
        assert len(spans) == len(tokens)
        per_word: dict[int, list] = {}
        for o, sp in zip(owner, spans):
            if o < 0:
                continue
            w = per_word.setdefault(o, [sp.start, sp.end, []])
            w[0], w[1] = min(w[0], sp.start), max(w[1], sp.end)
            w[2].append(sp.score)
        for i, (a, b, ps) in per_word.items():
            words[i].start = round((f0 + a) * frame_s, 3)
            words[i].end = round((f0 + b) * frame_s, 3)
            words[i].score = round(float(np.mean(ps)), 3)

    @staticmethod
    def finish(words, start_s, end_s):
        """Interpolate unaligned words; extend each word's end towards the next word's start."""
        known = [i for i, w in enumerate(words) if w.start is not None]
        for i, w in enumerate(words):
            if w.start is None:
                lo = max((k for k in known if k < i), default=None)
                hi = min((k for k in known if k > i), default=None)
                a = words[lo].end if lo is not None else start_s
                b = words[hi].start if hi is not None else end_s
                w.start, w.end = round(a, 3), round(max(a, b), 3)
        for w, nxt in zip(words, words[1:]):
            gap = nxt.start - w.end
            if 0 < gap < 0.25:
                w.end = nxt.start


def cue_conf(words):
    scores = [w.score for w in words if w.score is not None]
    return float(np.mean(scores)) if scores else 0.0


def realign_separated(aligner: Aligner, d: Path, spans, cues_words):
    """Separate only the windows around low-confidence cues and realign those cues on the vocals.

    Keeps the new alignment of a cue only when it is more confident than the raw-mix one. Returns how many improved."""
    from .separate import separate_windows

    low = [i for i, (_, words) in enumerate(cues_words) if cue_conf(words) < LOW_CONF]
    if not low:
        return 0, 0
    windows = []  # merged (start, end, [cue indices])
    for i in low:
        a, b = spans[i][0] - PAD_S - mms.CONTEXT_S, spans[i][1] + PAD_S + mms.CONTEXT_S
        if windows and a <= windows[-1][1]:
            windows[-1][1] = max(windows[-1][1], b)
            windows[-1][2].append(i)
        else:
            windows.append([max(0.0, a), b, [i]])
    total = sum(b - a for a, b, _ in windows)
    print(f"  separating {len(windows)} windows ({total:.0f} s) around {len(low)} low-confidence cues", flush=True)
    improved = 0
    for (w0, _, idx), audio in zip(windows, separate_windows(d, [(a, b) for a, b, _ in windows])):
        em, frame_s = aligner.emissions(audio)
        for i in idx:
            (s, e), old = spans[i], cues_words[i][1]
            words = [replace(w, start=None, end=None, score=None) for w in old]
            aligner.align_cue(em, frame_s, s - w0, e - w0, words)
            for w in words:
                if w.start is not None:
                    w.start, w.end = round(w.start + w0, 3), round(w.end + w0, 3)
            if cue_conf(words) > cue_conf(old):
                Aligner.finish(words, s, e)
                cues_words[i] = (cues_words[i][0], words)
                improved += 1
    return len(low), improved


def align_section(aligner: Aligner, d: Path, lang, separate=False, spend=lambda usd: None):
    """Aligns against the raw mix. With separate=True, aligns against vocals.wav when the whole section was
    separated, otherwise separates and realigns only the low-confidence cues. spend: as readings.annotate."""
    audio_path = d / "vocals.wav"
    hybrid = separate and not audio_path.exists()
    if not separate or hybrid:
        audio_path = d / "src_mono16k.wav"
    if not audio_path.exists():
        subprocess.run(["ffmpeg", "-v", "error", "-y", "-i", str(d / "src_full.wav"), "-ac", "1", "-ar", "16000",
                        str(audio_path)], check=True)
    cache = d / f"emissions_{audio_path.stem}.pt"
    if cache.exists() and cache.stat().st_mtime > audio_path.stat().st_mtime:
        em, frame_s = torch.load(cache)
    else:
        audio, sr = sf.read(audio_path, dtype="float32")
        assert sr == SR
        em, frame_s = aligner.emissions(audio)
        torch.save((em, frame_s), cache)
    cues = load_cues(d / "src.srt", lang.clean)
    cues_words = [((c.start / 1000, c.end / 1000), lang.tokenize(c.text)) for c in cues]
    aids = readings.annotate(lang, [(c.text, words) for c, (_, words) in zip(cues, cues_words)], spend)
    offsets, stats = aligner.estimate_offsets(em, frame_s, cues_words)
    print(f"  subtitle offsets {stats}")
    spans = [(s + off, e + off) for ((s, e), _), off in zip(cues_words, offsets)]
    for (s, e), (_, words) in zip(spans, cues_words):
        aligner.align_cue(em, frame_s, s, e, words)
        Aligner.finish(words, s, e)
    result = {"lang": lang.code, "offset_stats": stats, "audio": audio_path.name, "readings": aids}
    if hybrid:
        n_low, n_better = realign_separated(aligner, d, spans, cues_words)
        result["audio"] += " + separated low-confidence cues"
        result["realigned"] = {"low_conf_cues": n_low, "improved": n_better}
        print(f"  realigned on separated vocals: {n_better} of {n_low} low-confidence cues improved")
    out = [{"start": round(s, 3), "end": round(e, 3), "offset": off, "text": c.text,
            "words": [asdict(w) for w in words]}
           for c, (s, e), off, (_, words) in zip(cues, spans, offsets, cues_words)]
    result["cues"] = out
    (d / "src_aligned.json").write_text(
        json.dumps(result, ensure_ascii=False, indent=1))
    scores = [w["score"] for c in out for w in c["words"] if w["score"] is not None]
    print(f"  {len(out)} cues, {sum(len(c['words']) for c in out)} words, mean char prob {np.mean(scores):.2f}")


def main():
    cfg = load_config()
    separate = "--separate" in sys.argv
    names = [a for a in sys.argv[1:] if not a.startswith("--")]
    aligner = Aligner(remote="--local" not in sys.argv)
    for sec in cfg["sections"]:
        if not names or sec["name"] in names:
            print("aligning", sec["name"], "(with separation)" if separate else "", flush=True)
            align_section(aligner, WORK / sec["name"], section_lang(cfg, sec["name"]), separate)


if __name__ == "__main__":
    main()
