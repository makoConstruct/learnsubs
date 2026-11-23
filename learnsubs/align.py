"""Word-level forced alignment of the spoken-language subtitle text against (vocal-separated) audio.

Each section's language routes to a CTC model spec (ctc/models.py); the spec's target stream turns each word into the
model's token ids (ctc/streams/: for MMS, the a-z romanisation langs/ makes of the word as written, by uroman for
scripts other than Latin; for reazon-ja, the word as written, or its kana for a kanji the model's vocabulary lacks).
The reading aids readings.py writes (Arabic and Hebrew vowelled forms among them) are for learners, not the aligner.
The engine (ctc/engine.py) aligns per cue inside the cue's time window (plus padding), with a free-of-cost <star> token
at both ends to absorb neighbouring speech; a line found outside its cue on no evidence, or on a neighbour's words, is
aligned again inside it (CtcAligner.align_lines).

A transcript with no word times of its own (Cantonese's: Lang.times "aligner") is aligned too (align_transcript): each
run of the chunks it was transcribed in that its lines span, all of those lines' words together inside it.
"""
import hashlib
import json
import math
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


def decoded(d: Path, audio_path: Path) -> None:
    """audio_path (in d) made from d/src_full.wav, 16 kHz mono, unless it is there."""
    if not audio_path.exists():
        subprocess.run(["ffmpeg", "-v", "error", "-y", "-i", str(d / "src_full.wav"), "-ac", "1", "-ar", "16000",
                        str(audio_path)], check=True)


def emissions(aligner: CtcAligner, d: Path, audio_path: Path, columns: list[int]) -> tuple["torch.Tensor", float]:
    """The model's emissions for audio_path over `columns` (aligner.plan_columns), which become the aligner's columns,
    with the seconds of a frame. Kept in d (emissions_<audio>_<model key>.pt) and taken from there while they are newer
    than the audio and were made for the same columns and the same cut of the audio for the model."""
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
    return em, frame_s


def align_section(aligner: CtcAligner, d: Path, lang, separate=False, spend=lambda usd: None):
    """Aligns against the raw mix. With separate=True, aligns against vocals.wav when the whole section was
    separated, otherwise separates and realigns only the low-confidence cues. spend: as readings.annotate."""
    audio_path = d / "vocals.wav"
    hybrid = separate and not audio_path.exists()
    if not separate or hybrid:
        audio_path = d / "src_mono16k.wav"
    decoded(d, audio_path)
    cues = load_cues(d / "src.srt", lang.clean)
    # each word as the subtitles' own readings say it is said, where they gave one (切れ者(もん))
    cues_words = [((c.start / 1000, c.end / 1000), words) for c, words in zip(cues, source_words(d / "src.srt", lang, cues))]
    # Before the columns are planned: a stream may read what the aids write (Word.above).
    aids = readings.annotate(lang, [(c.text, words) for c, (_, words) in zip(cues, cues_words)], spend)
    # with the columns of the words as written that a file's reading says otherwise: align_said tries both
    columns = aligner.plan_columns(cues_words + [(None, [replace(w, said="") for _, words in cues_words
                                                         for w in words if w.said])])
    em, frame_s = emissions(aligner, d, audio_path, columns)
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


OVERLAP_S = 0.001  # a line overlaps a chunk by more than this: src.srt's times are whole milliseconds, cut short
# The longest run of chunks aligned as one window (s): forced alignment's time and memory grow with frames x targets,
# so a longer run (lines straddling chunk after chunk) is aligned a chunk at a time. No run was joined at all in two
# real 300 s Cantonese clips; a chunk is at most transcribe.MAX_CHUNK_S.
MAX_WINDOW_S = 120.0


def windows(lines: list[tuple[float, float]], chunks: list[tuple[float, float]]) -> list[tuple[float, float, list[int]]]:
    """Where a transcript timed by the aligner has its lines aligned: the chunks it was transcribed in (`chunks`, (start,
    end) s, in order: its segments, one a chunk) joined into one run wherever a line (`lines`, (start, end) s, in order)
    overlaps more than one (transcribe.join_fragments joins a fragment a chunk's end cut to the next line), each run with
    the lines, by index, that overlap it: (start, end, lines). A run longer than MAX_WINDOW_S is its chunks again, each
    with the lines that overlap it most. A line overlapping no chunk is a window of its own span, and a run or chunk no
    line is given (a chunk whose text was all dropped) is none. In time order."""
    overlap = lambda n, k: min(lines[n][1], chunks[k][1]) - max(lines[n][0], chunks[k][0])
    hits = [[k for k in range(len(chunks)) if overlap(n, k) > OVERLAP_S] for n in range(len(lines))]
    joined = set()  # k: chunk k runs on into chunk k + 1
    for ks in hits:
        joined.update(range(min(ks, default=0), max(ks, default=0)))
    runs, run_of = [], []  # [first chunk, last chunk, its lines]; each chunk's run
    for k in range(len(chunks)):
        if k - 1 not in joined:
            runs.append([k, k, []])
        runs[-1][1] = k
        run_of.append(len(runs) - 1)
    out = []
    for n, ks in enumerate(hits):
        if ks:
            runs[run_of[ks[0]]][2].append(n)
        else:
            out.append((lines[n][0], lines[n][1], [n]))
    for first, last, idx in runs:
        if chunks[last][1] - chunks[first][0] <= MAX_WINDOW_S:
            out += [(chunks[first][0], chunks[last][1], idx)] if idx else []
            continue
        given: dict[int, list[int]] = {}  # chunk: the lines that overlap it most (the earlier chunk on a tie)
        for n in idx:
            given.setdefault(max(hits[n], key=lambda k: (overlap(n, k), -k)), []).append(n)
        out += [(chunks[k][0], chunks[k][1], given[k]) for k in sorted(given)]
    return sorted(out, key=lambda w: (w[0], w[2]))


def finish_lines(lines: list[tuple[tuple[float, float], list]], start: float, end: float) -> None:
    """CtcAligner.finish for each of a window's lines (((cue start, cue end) s, words), in order) inside the window,
    from start to end s, as align_section finishes each cue inside its own span. A line's span runs from where its cue
    starts to where the next one's does, each held between the words with a time of their own either side of it: so the
    words without one between two of a line's are put between them, those before its first or after its last up to
    its neighbours' (a pause the words of two lines without times share is split where the later one's cue starts),
    and no line reaches into another's.

    Lines in a row with no word of their own, one of whose spans would be under a millisecond as stored (their cues'
    starts held to the same time), share the time between their outer cuts instead, or, where that has no millisecond
    for each of them, the time between the words with one either side of them: each a millisecond, and the rest in
    proportion to its cue's length. Where even that is too short (those words touch), the word before gives up its
    second half and the word after its first, neither below a millisecond. So no line is under a millisecond as
    stored unless its window is."""
    own = [[w for w in words if w.start is not None] for _, words in lines]
    after, s = [], end  # for each line, the earliest start of a word with a time of its own in it or a later one
    for words in reversed(own):
        s = min([s] + [w.start for w in words])
        after.append(s)
    after = after[::-1] + [end]
    before, e = [start], start  # for each line, the latest end of such a word in an earlier line
    for words in own[:-1]:
        e = max([e] + [w.end for w in words])
        before.append(e)
    cuts = [start] + [min(max(lines[k][0][0], before[k]), after[k]) for k in range(1, len(lines))] + [end]
    ms = lambda t, to: to(round(t * 1000, 6))  # a time in whole milliseconds, rounded `to` math.floor or math.ceil
    k = 0
    while k < len(lines):
        m = k  # lines k to m - 1: a run with no word of its own
        while m < len(lines) and not own[m]:
            m += 1
        n = m - k
        if n and any(ms(cuts[i + 1], math.floor) - ms(cuts[i], math.ceil) < 1 for i in range(k, m)):
            a, b = cuts[k], cuts[m]
            if ms(b, math.floor) - ms(a, math.ceil) < n:
                a, b = before[k], after[m]
            if ms(b, math.floor) - ms(a, math.ceil) < n and start < end:  # the words either side (nearly) touch
                last = max((w for words in own[:k] for w in words), key=lambda w: w.end, default=None)
                first = min((w for words in own[m:] for w in words), key=lambda w: w.start, default=None)
                if last is not None:
                    last.end = max(round((last.start + last.end) / 2, 3), round(last.start + 0.001, 3))
                if first is not None:
                    first.start = min(round((first.start + first.end) / 2, 3), round(first.end - 0.001, 3))
                a, b = last.end if last else start, first.start if first else end
            # in whole milliseconds, inside the window; a cue a millisecond long or less is a window of its own
            # (OVERLAP_S), alone in its run, so the weights only ever share among cues longer than that
            a0, total = ms(a, math.ceil), max(0, ms(b, math.floor) - ms(a, math.ceil))
            sizes = [max(cue_end - cue_start, 0.001) for (cue_start, cue_end), _ in lines[k:m]]
            floors = 1 if total >= n else 0  # under a millisecond a line only where the window itself is that short
            rest, at = total - floors * n, 0.0
            for i, size in enumerate(sizes):
                cuts[k + i] = (a0 + floors * i + math.floor(rest * at / sum(sizes))) / 1000
                at += size
            cuts[m] = (a0 + total) / 1000
        k = max(m, k + 1)
    for (_, words), a, b in zip(lines, cuts, cuts[1:]):
        CtcAligner.finish(words, a, b)


def align_transcript(aligner: CtcAligner, d: Path, lang, spend=lambda usd: None) -> None:
    """d/src_aligned.json for a transcript with no word times of its own (Lang.times "aligner": transcribe_section's
    segments in d/transcript.json are its chunks, text only), from its lines in d/src.srt: each window's (windows: a
    chunk, or the run of chunks its lines span) lines' words aligned together inside it, in one path (align_cue, with
    <star> ends), against src_mono16k.wav. The window is the path's bounds: on two real 300 s clips of Qwen's text,
    against MAI's character times, bounds put 98.0% and 92.0% of word starts within 100 ms and left 0.7% and 3.3% of
    words without a time of their own, where the engine's padding (as experiment E2 measured it), with the words found
    outside the window losing their times, gave 98.2% and 90.3%, and 3.3% and 7.0%; E2 kept the times found outside
    the chunk, which no line may have here. A word still found outside its window (the engine looks past its bounds
    when they hold too few frames for the words) has no time of its own, nor has one the model has no letters for
    (Latin words and 㗎 for MMS's pinyin: a window of only those isn't aligned at all): such words are put between their
    neighbours (finish_lines), and each line runs from its first word to its last (frames.by_words). A transcriber's
    lines keep no shift (offset 0); the supplied subtitles' search for one, their guards and the check that they fit
    the audio don't apply. The emissions are made, and kept, as align_section's are. spend: as readings.annotate.
    Raises ValueError, before anything is paid for, when no line has a word the model has letters for: as asr_section
    does for a transcript none of whose words have times, nothing would be heard to time it."""
    raw = (d / "transcript.json").read_bytes()
    transcript = json.loads(raw)
    audio_path = d / "src_mono16k.wav"
    decoded(d, audio_path)
    cues = load_cues(d / "src.srt", lang.clean)
    lines = [((c.start / 1000, c.end / 1000), lang.tokenize(c.text)) for c in cues]
    aids = readings.annotate(lang, [(c.text, words) for c, (_, words) in zip(cues, lines)], spend)
    columns = aligner.plan_columns(lines)  # after the aids, which a stream may read
    found = windows([span for span, _ in lines], [(s["start"], s["end"]) for s in transcript.get("segments", [])])
    stream = streams.STREAMS[aligner.spec.stream]
    heard = [any(stream([w for k in idx for w in lines[k][1]], aligner.vocab, aligner.spec.blank).ids)
             for _, _, idx in found]
    if not any(heard):
        raise ValueError("The transcription has no words the aligner can time; cannot time this learnsub.")
    em, frame_s = emissions(aligner, d, audio_path, columns)
    untimed = 0
    for (start, end, idx), aligned in zip(found, heard):
        words = [w for k in idx for w in lines[k][1]]
        if aligned:
            aligner.align_cue(em, frame_s, start, end, words, start, end)
        for w in words:
            if w.start is not None and not start <= w.start <= w.end <= end:
                w.start = w.end = w.score = None
        untimed += sum(w.start is None for w in words)
        finish_lines([lines[k] for k in idx], start, end)
    # A line's time before its words frame it is its cue's, inside its window (a run cut back into its chunks gives a
    # line straddling two the one it overlaps most): frames.by_words keeps a line's end no later.
    ends = {k: end for _, end, idx in found for k in idx}
    out = [{"start": s, "end": min(e, ends[k]), "offset": 0, "text": c.text, "words": [asdict(w) for w in words]}
           for k, (c, ((s, e), words)) in enumerate(zip(cues, lines))]
    # Each line from its first word to its last: every word has a time now, its own or one between its neighbours'.
    frames.by_words(cues, out, lambda w: w["start"] is not None, frames.shortest)
    if trace.active():
        from .transcribe import MAX_CUE_S
        trace.note("align.windows", windows=[{"t0": round(a * 1000), "t1": round(b * 1000), "lines": idx}
                                             for a, b, idx in found])
        # Informational, as for a transcript with its transcriber's times: words without a time of their own, and the
        # longest line (transcribe.sentence_cues)
        trace.note("check", name="untimed.words", value=untimed, op="<=", threshold=0, **{"pass": untimed <= 0})
        longest = max(((c.end - c.start) / 1000 for c in cues), default=0)
        trace.note("check", name="line.longest_s", value=longest, op="<=", threshold=MAX_CUE_S,
                   **{"pass": longest <= MAX_CUE_S})
    result = {"lang": lang.code, "audio": audio_path.name, "readings": aids,
              "timing": {"method": "aligner", "model": transcript.get("model"),
                         "transcript_sha256": hashlib.sha256(raw).hexdigest(), "windows": len(found),
                         "untimed_words": untimed},
              "cues": out}
    (d / "src_aligned.json").write_text(json.dumps(result, ensure_ascii=False, indent=1, allow_nan=False))
    print(f"  {len(out)} lines aligned in {len(found)} windows: {sum(len(words) for _, words in lines)} words, "
          f"{untimed} without a time of their own")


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
