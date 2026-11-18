"""Word-level forced alignment of the spoken-language subtitle text against (vocal-separated) audio.

Each section's language routes to a CTC model spec (ctc/models.py); the spec's target stream turns each word into the
model's token ids (ctc/streams/: for MMS, the a-z romanisation langs/ makes of the word as written, by uroman for
scripts other than Latin; for reazon-ja, the word as written, or its kana for a kanji the model's vocabulary lacks).
The reading aids readings.py writes (Arabic and Hebrew vowelled forms among them) are for learners, not the aligner.
The engine (ctc/engine.py) aligns per cue inside the cue's time window (plus padding), with a free-of-cost <star> token
at both ends to absorb neighbouring speech; a line found outside its cue on no evidence, or on a neighbour's words, is
aligned again inside it (CtcAligner.align_lines).
"""
import json
import os
import subprocess
import sys
from dataclasses import asdict, replace
from pathlib import Path

import numpy as np
import soundfile as sf
import torch

from . import frames, readings, trace
from .ctc import models, streams
from .ctc.engine import PAD_S, CtcAligner
from .ctc.pieces import SR
from .extract import WORK, load_config, section_lang
from .ingest import source_words
from .text import load_cues


def make_aligner(lang, remote: bool = True, force: str | None = None) -> CtcAligner:
    """The aligner for `lang`'s routed spec; remote=False loads the model in-process for the CPU. Remote, it calls the
    CTC app with this machine's Modal client, or through the debugger's relay when a run has one (LEARNSUBS_RELAY_URL
    and LEARNSUBS_RELAY_TOKEN, as credentials.provider() takes them)."""
    spec = models.for_language(lang.code, force)
    if remote and os.environ.get("LEARNSUBS_RELAY_URL") and os.environ.get("LEARNSUBS_RELAY_TOKEN"):
        from .debug.relay_client import RelayedAligner
        return RelayedAligner(spec, streams.load_vocab(spec))
    return CtcAligner(spec, streams.load_vocab(spec), remote=remote)


def cue_conf(words):
    scores = [w.score for w in words if w.score is not None]
    return float(np.mean(scores)) if scores else 0.0


def align_said(aligner, em, frame_s, start_s, end_s, words, not_before=None, not_after=None, placed=False) -> list:
    """aligner.align_cue for a line whose file gave readings for some words (Word.said): each of those is matched as it
    is said or as it is written, whichever the audio fits better (its score). The reading is what is heard, but the
    model writes kanji and digits where it knows them (佐川 for さがわ, 2033 for にまるさんさん), and kana or nothing where
    the reading isn't the word's own (ゴーストコントローラー for 洗脳装置, トゥエンティオーセブン for 2007). A word matched
    as written loses its `said` (its aids keep the reading); returns those. placed: the words are already timed as
    said (aligner.align_lines), within not_before and not_after, which the words as written are held to as well."""
    if not placed:
        aligner.align_cue(em, frame_s, start_s, end_s, words, not_before, not_after)
    written = []
    for i, w in enumerate(words):
        if not w.said:
            continue
        trial = [replace(x, start=None, end=None, score=None) for x in words]
        trial[i].said = ""
        aligner.align_cue(em, frame_s, start_s, end_s, trial, not_before, not_after)
        if (trial[i].score or 0) > (w.score or 0):
            for x, t in zip(words, trial):
                x.start, x.end, x.score, x.said = t.start, t.end, t.score, t.said
            written.append(w)
    return written


def realign_separated(aligner: CtcAligner, d: Path, spans, cues_words, columns, bounds):
    """Separate only the windows around low-confidence cues and realign those cues on the vocals, each within the
    bounds it was held to on the raw mix (align_lines' "bounds").

    Keeps the new alignment of a cue only when it is more confident than the raw-mix one. Returns how many improved."""
    from .separate import separate_windows

    low = [i for i, (_, words) in enumerate(cues_words) if cue_conf(words) < aligner.spec.low_conf]
    if not low:
        return 0, 0
    windows = []  # merged (start, end, [cue indices])
    for i in low:
        a, b = spans[i][0] - PAD_S - aligner.spec.context_s, spans[i][1] + PAD_S + aligner.spec.context_s
        if windows and a <= windows[-1][1]:
            windows[-1][1] = max(windows[-1][1], b)
            windows[-1][2].append(i)
        else:
            windows.append([max(0.0, a), b, [i]])
    total = sum(b - a for a, b, _ in windows)
    print(f"  separating {len(windows)} windows ({total:.0f} s) around {len(low)} low-confidence cues", flush=True)
    improved = 0
    for (w0, _, idx), audio in zip(windows, separate_windows(d, [(a, b) for a, b, _ in windows])):
        em, frame_s = aligner.emissions(audio, columns)
        for i in idx:
            (s, e), old = spans[i], cues_words[i][1]
            words = [replace(w, start=None, end=None, score=None) for w in old]
            aligner.align_cue(em, frame_s, s - w0, e - w0, words, *(b if b is None else b - w0 for b in bounds[i]))
            for w in words:
                if w.start is not None:
                    w.start, w.end = round(w.start + w0, 3), round(w.end + w0, 3)
            if cue_conf(words) > cue_conf(old):
                CtcAligner.finish(words, s, e)
                cues_words[i] = (cues_words[i][0], words)
                improved += 1
    return len(low), improved


def align_section(aligner: CtcAligner, d: Path, lang, separate=False, spend=lambda usd: None):
    """Aligns against the raw mix. With separate=True, aligns against vocals.wav when the whole section was
    separated, otherwise separates and realigns only the low-confidence cues. spend: as readings.annotate."""
    audio_path = d / "vocals.wav"
    hybrid = separate and not audio_path.exists()
    if not separate or hybrid:
        audio_path = d / "src_mono16k.wav"
    if not audio_path.exists():
        subprocess.run(["ffmpeg", "-v", "error", "-y", "-i", str(d / "src_full.wav"), "-ac", "1", "-ar", "16000",
                        str(audio_path)], check=True)
    cues = load_cues(d / "src.srt", lang.clean)
    # each word as the subtitles' own readings say it is said, where they gave one (切れ者(もん))
    cues_words = [((c.start / 1000, c.end / 1000), words) for c, words in zip(cues, source_words(d / "src.srt", lang, cues))]
    # Before the columns are planned: a stream may read what the aids write (Word.above).
    aids = readings.annotate(lang, [(c.text, words) for c, (_, words) in zip(cues, cues_words)], spend)
    # with the columns of the words as written that a file's reading says otherwise: align_said tries both
    columns = aligner.plan_columns(cues_words + [(None, [replace(w, said="") for _, words in cues_words
                                                         for w in words if w.said])])
    cache = d / f"emissions_{audio_path.stem}_{aligner.spec.key}.pt"
    fresh = cache.exists() and cache.stat().st_mtime > audio_path.stat().st_mtime
    cached = torch.load(cache) if fresh else None
    # how the audio was cut for the model, which the emissions depend on as they do on the columns kept
    cut = [getattr(aligner.spec, k, None) for k in ("chunk_s", "context_s", "pad_s")]
    if cached is not None and list(cached[2:]) == [columns, cut]:
        em, frame_s = cached[:2]
        aligner.set_columns(columns)
    else:
        audio, sr = sf.read(audio_path, dtype="float32")
        assert sr == SR
        em, frame_s = aligner.emissions(audio, columns)
        torch.save((em, frame_s, columns, cut), cache)
    from .transcribe import sung
    songs = [k for k, c in enumerate(cues) if sung(c.raw)]  # a song's lines are no evidence of the file's shift
    offsets, stats = aligner.estimate_offsets(em, frame_s, cues_words, sung=songs)
    left_out = stats.pop("left_out", {})
    print(f"  subtitle offsets {stats}")
    trace.note("align.offsets", stats=stats, offsets_s=offsets)
    for k, why in sorted(left_out.items()):  # the lines whose own shift wasn't taken: each voted as the heard around it
        trace.note("align.unfitted", t0=cues[k].start, t1=cues[k].end, text=cues[k].text, line=k, why=why,
                   shift_s=offsets[k])
    spans = [(s + off, e + off) for ((s, e), _), off in zip(cues_words, offsets)]
    guard = aligner.align_lines(em, frame_s, cues_words, offsets)
    bounds = guard.pop("bounds")
    left = sum(m["why"] == "after-earlier-cue" for m in guard["moved"])
    print(f"  {guard['before_cue']} of {guard['lines']} lines first found before their cue; {len(guard['moved']) - left} "
          f"held to their cue or off a neighbour's words, {left} left where an earlier line's last word ran on")
    trace.note("align.guard", **guard)
    written = []  # of the words a file's reading says otherwise (align.said), those matched as written after all
    for i, ((s, e), (_, words)) in enumerate(zip(spans, cues_words)):
        if any(w.said for w in words):
            written += [{"cue": i, "word": w.surface} for w in align_said(aligner, em, frame_s, s, e, words, *bounds[i],
                                                                          placed=True)]
    if written:
        trace.note("align.written", words=written)
    for (s, e), (_, words) in zip(spans, cues_words):
        CtcAligner.finish(words, s, e)
    result = {"lang": lang.code, "offset_stats": stats, "guard": guard, "audio": audio_path.name, "readings": aids}
    if hybrid:
        n_low, n_better = realign_separated(aligner, d, spans, cues_words, columns, bounds)
        result["audio"] += " + separated low-confidence cues"
        result["realigned"] = {"low_conf_cues": n_low, "improved": n_better}
        print(f"  realigned on separated vocals: {n_better} of {n_low} low-confidence cues improved")
    out = [{"start": round(s, 3), "end": round(e, 3), "offset": off, "text": c.text,
            "words": [asdict(w) for w in words]}
           for c, (s, e), off, (_, words) in zip(cues, spans, offsets, cues_words)]
    # Each line from its first found word to its last, not at its cue: finish gave the words not found a time in between.
    frames.by_words(cues, out, lambda w: w["score"] is not None, frames.shortest)
    result["cues"] = out
    (d / "src_aligned.json").write_text(
        json.dumps(result, ensure_ascii=False, indent=1))
    scores = [w["score"] for c in out for w in c["words"] if w["score"] is not None]
    print(f"  {len(out)} cues, {sum(len(c['words']) for c in out)} words, mean char prob {np.mean(scores):.2f}")


def main():
    cfg = load_config()
    separate = "--separate" in sys.argv
    names = [a for a in sys.argv[1:] if not a.startswith("--")]
    aligners = {}  # spec key -> aligner
    for sec in cfg["sections"]:
        if not names or sec["name"] in names:
            print("aligning", sec["name"], "(with separation)" if separate else "", flush=True)
            lang = section_lang(cfg, sec["name"])
            key = models.for_language(lang.code).key
            if key not in aligners:
                aligners[key] = make_aligner(lang, remote="--local" not in sys.argv)
            align_section(aligners[key], WORK / sec["name"], lang, separate)


if __name__ == "__main__":
    main()
