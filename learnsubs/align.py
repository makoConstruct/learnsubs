"""Word-level forced alignment of the spoken-language subtitle text against (vocal-separated) audio.

Every language is aligned by the one CTC model spec (ctc/models.py); its target stream turns each word into the model's
token ids (ctc/streams/written.py: the word as the model writes it, which langs/ makes (Word.written), a character the
vocabulary lacks an any-letter token; Japanese's the word as written, or its kana for a kanji the vocabulary lacks).
The reading aids readings.py writes (Arabic and Hebrew vowelled forms among them) are for learners, not the aligner.
The engine (ctc/engine.py) aligns per cue inside the cue's time window (plus padding), with a free-of-cost <star> token
at both ends to absorb neighbouring speech; a line found outside its cue on no evidence, or on a neighbour's words, is
aligned again inside it (CtcAligner.align_lines).

A transcript with no word times of its own (Cantonese's: Lang.times "aligner") has its words aligned too, each chunk's
inside it, before its lines are cut (chunk_words): it then goes on as any transcriber's, its words' times its own.
"""
import json
import math
import os
import re
import subprocess
import sys
from dataclasses import asdict, replace
from pathlib import Path

import numpy as np
import soundfile as sf
import torch

from . import frames, readings, trace
from .ctc import models, streams
from .ctc.engine import LAYOUT, PAD_S, CtcAligner
from .ctc.pieces import SR
from .extract import WORK, load_config, section_lang
from .ingest import source_words
from .text import load_cues


def make_aligner(lang, remote: bool = True) -> CtcAligner:
    """The aligner for `lang`, with its spec's stream (models.for_language); remote=False loads the model in-process
    for the CPU. Remote, it calls the CTC app with this machine's Modal client, or through the debugger's relay when a
    run has one (LEARNSUBS_RELAY_URL and LEARNSUBS_RELAY_TOKEN, as credentials.provider() takes them)."""
    spec = models.for_language(lang.code)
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
                CtcAligner.finish(words, s, e, aligner.spec.tail_s, bounds[i][1])
                cues_words[i] = (cues_words[i][0], words)
                improved += 1
    return len(low), improved


def tails_until(cues_words, bounds) -> list[float | None]:
    """How late each line's words may end with the spec's tail (CtcAligner.finish), from where the path put them,
    before any line is finished: no later than the bound align_lines held the line to (its not_after), nor than the
    next line's first found word starts where that is at or after this line's words end (lines the file shows
    together may share audio: a next line found before this one ends is no cap). None where neither applies."""
    found = [[w for w in words if w.score is not None] for _, words in cues_words]
    out = []
    for k, words in enumerate(found):
        caps = [] if bounds[k][1] is None else [bounds[k][1]]
        if words and k + 1 < len(found) and found[k + 1]:
            if (nxt := min(w.start for w in found[k + 1])) >= max(w.end for w in words):
                caps.append(nxt)
        out.append(min(caps, default=None))
    return out


def decoded(d: Path, audio_path: Path) -> None:
    """audio_path (in d) made from d/src_full.wav, 16 kHz mono, unless it is there."""
    if not audio_path.exists():
        subprocess.run(["ffmpeg", "-v", "error", "-y", "-i", str(d / "src_full.wav"), "-ac", "1", "-ar", "16000",
                        str(audio_path)], check=True)


def emissions(aligner: CtcAligner, d: Path, audio_path: Path, columns: list[int]) -> tuple["torch.Tensor", float]:
    """The model's emissions for audio_path over `columns` (aligner.plan_columns), which become the aligner's columns,
    with the seconds of a frame. Kept in d (emissions_<audio>_<model key>.pt) and taken from there while they are newer
    than the audio and were made for the same columns, the same cut of the audio for the model and the same layout of
    the table (engine.LAYOUT, and whether the spec renormalises it)."""
    cache = d / f"emissions_{audio_path.stem}_{aligner.spec.key}.pt"
    fresh = cache.exists() and cache.stat().st_mtime > audio_path.stat().st_mtime
    cached = torch.load(cache) if fresh else None
    # how the audio was cut for the model, which the emissions depend on as they do on the columns kept
    cut = [getattr(aligner.spec, k, None) for k in ("chunk_s", "context_s", "pad_s")]
    # and what the table holds: the columns it adds to the model's (engine.LAYOUT), and whether they are renormalised
    layout = [LAYOUT, getattr(aligner.spec, "renorm", None)]
    if cached is not None and list(cached[2:]) == [columns, cut, layout]:
        em, frame_s = cached[:2]
        aligner.set_columns(columns)
    else:
        audio, sr = sf.read(audio_path, dtype="float32")
        assert sr == SR
        em, frame_s = aligner.emissions(audio, columns)
        torch.save((em, frame_s, columns, cut, layout), cache)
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
    for (s, e), (_, words), until in zip(spans, cues_words, tails_until(cues_words, bounds)):
        CtcAligner.finish(words, s, e, aligner.spec.tail_s, until)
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


# A word of a transcript timed by the aligner (chunk_words), whether the aligner timed it or not, lasts no longer than
# this, and this more for each character it says beyond its first (said_characters): an aligner can stretch a word it
# barely hears over a silence, its first letters where it was said and its last at the next speech. In The Last Dance
# (550-850 s) MMS, the aligner then in use, spread one 收 ("collect", heard for 叔 "uncle") over a 7.6 s silence
# (2026-11-24), and the line holding it ran 7.93 s; with every word ended no more than a flat 1.0 s after its start,
# the two real 300 s clips' longest lines were 4.28 and 3.76 s. omniasr-300m-v2 stretches too (2026-11-25): over the
# same silence it ran 一杯茶 ("a cup of tea", said at 25.0 s) from 17.95 to 25.64 s, one of the 4 words of the two clips
# it capped, whose longest lines were then 3.80 and 3.36 s. A word the aligner couldn't time (spread) was likewise put
# over the whole pause beside it, which the line rules then never saw. A word of several characters takes longer to
# say: 一九九七年 ("the year 1997") may run 2.2 s.
CAPPED_WORD_S, CAPPED_CHARACTER_S = 1.0, 0.3
_HAN = re.compile(r"[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\U00020000-\U0003134f〇々]")


def said_characters(word) -> int:
    """How many characters `word` says: its Han characters, or the syllables of its reading (Word.above, one a
    character said: a number expression's spoken form, 1997 said 一九九七), whichever is more; a word of Latin letters
    one for each three of them, rounded up."""
    n = max(len(_HAN.findall(word.core)), len(word.above.split()))
    return n or math.ceil(len(re.sub(r"[^A-Za-z]", "", word.core)) / 3)


def longest_s(word) -> float:
    """How long `word` may last (s): CAPPED_WORD_S, and CAPPED_CHARACTER_S for each character it says beyond its
    first."""
    return CAPPED_WORD_S + CAPPED_CHARACTER_S * max(0, said_characters(word) - 1)


def capped(word) -> bool:
    """Ends a word the aligner timed no later than its characters take to say (longest_s) after its start, which stays;
    whether it was shortened."""
    longest = longest_s(word)
    if word.end - word.start <= longest:
        return False
    word.end = round(word.start + longest, 3)
    return True


def spread(words, start: float, end: float) -> None:
    """Times each run of a chunk's `words` that have none (a word the aligner couldn't place) between the words either
    side of it that have one, or the chunk's start or end (s), in order. Each lasts as long as a word of its characters
    may (longest_s), the run packed against the word before it, or, at the chunk's start, against the word after it:
    the rest of the time between them stays a pause, as the line rules must see it. Where that time is shorter than
    the run's, or the chunk has no word with a time, the run shares it, each word by its share of the run's letters and
    a millisecond at least. Where the words either side touch, the word before gives up the second half of its time
    (its end is the aligner's least sure time: the word's last letter, run on to the next word), or, at the chunk's
    start, the word after the first half of its own. So every word is in order and lasts a millisecond at least as
    stored, as a transcriber's must for source_timing.inherit_timestamps to take it, unless the chunk is shorter than
    its words."""
    ms = lambda t, to: to(round(t * 1000, 6))  # a time in whole milliseconds, rounded `to` math.floor or math.ceil
    k = 0
    while k < len(words):
        if words[k].start is not None:
            k += 1
            continue
        m = k  # words k to m - 1: a run without times
        while m < len(words) and words[m].start is None:
            m += 1
        before, after = words[k - 1] if k else None, words[m] if m < len(words) else None
        a = ms(before.end, math.ceil) if before else ms(start, math.ceil)
        b = ms(after.start, math.floor) if after else ms(end, math.floor)
        n = m - k
        if b - a < n and before is not None:
            a = max(ms((before.start + before.end) / 2, math.floor), ms(before.start, math.ceil) + 1)
            before.end = a / 1000
        elif b - a < n and after is not None:
            b = min(ms((after.start + after.end) / 2, math.ceil), ms(after.end, math.floor) - 1)
            after.start = b / 1000
        longest = [round(longest_s(w) * 1000) for w in words[k:m]]
        if (before or after) and b - a >= sum(longest):
            at = a if before else b - sum(longest)  # against the word before it, else the word after it
            for w, ms_long in zip(words[k:m], longest):
                w.start, at = at / 1000, at + ms_long
                w.end = at / 1000
            k = m
            continue
        total = max(0, b - a)
        floors = 1 if total >= n else 0  # under a millisecond a word only where the chunk itself is that short
        sizes = [max(1, len(re.sub(r"\W|_", "", w.surface))) for w in words[k:m]]
        at = 0
        for i, w in enumerate(words[k:m]):
            w.start = (a + floors * i + round((total - floors * n) * at / sum(sizes))) / 1000
            at += sizes[i]
            w.end = (a + floors * (i + 1) + round((total - floors * n) * at / sum(sizes))) / 1000
        k = m


def chunk_words(aligner: CtcAligner, d: Path, lang, segments: list[dict]) -> list[dict]:
    """The words of a transcript with no word times of its own (Lang.times "aligner": transcribe_section's segments,
    one a chunk, {"start", "end", "text"}), timed before any of its lines is cut, in the shape a transcriber's answer
    gives its words: {"word": as written, "start", "end" (s), "score": the aligner's, None for a word with no time of
    its own}, in order. From then on the transcript is timed as any other (transcribe.transcript_lines cuts its lines
    on these times, source_timing.asr_section times them from them).

    Each chunk's words (lang.tokenize: Cantonese's PyCantonese words, each as the model writes it) are aligned in one
    path (align_cue, with <star> ends) inside the chunk's span, its bounds, against src_mono16k.wav, the emissions made,
    and kept, as align_section's are. On two real 300 s clips of Qwen's text, against MAI's character times, the bounds
    put 98.0% and 92.0% of word starts within 100 ms and left 0.7% and 3.3% of words without a time of their own (MMS,
    the aligner then in use, 2026-11-24), where the engine's padding (as experiment E2 measured it), the words it found
    outside the chunk losing their times, gave 98.2% and 90.3%, and 3.3% and 7.0%. With omniasr-300m-v2 (2026-11-25, by
    work/chinese-varieties-4a/rework/measure.py's method, on which MMS had 98.3% and 89.1%) 98.8% and 91.8% were within
    100 ms (6 of The Last Dance's 24 misses a repeated phrase paired with the wrong repeat), every word timed: a
    character the model has no token for is an any-letter token, and a word of only those is timed by the path around
    it, with a score of 0.0. A word still found outside its chunk (the engine looks past its bounds when they hold too
    few frames for the words) has no time of its own, nor has a word with nothing written (a word of a number span after
    its first, which says it all). Each run of words the aligner timed ends as CtcAligner.finish ends it, the spec's
    tail past its path end and on to the next word's start where that is under 0.25 s away, no later than the next timed
    word starts or the chunk ends; then each is ended no later than its characters take to say (capped), so the cap
    holds the word as it ends up. Last, the words without a time are put beside their timed neighbours, each no longer
    than its characters take to say (spread), with no tail.
    Raises ValueError, before anything is paid for, when the transcript has no words at all: as asr_section does for a
    transcript none of whose words have times, there would be nothing to time."""
    audio_path = d / "src_mono16k.wav"
    chunks = [((s["start"], s["end"]), lang.tokenize(s["text"])) for s in segments]
    if not any(words for _, words in chunks):
        raise ValueError("The transcription has no words; cannot time this learnsub.")
    decoded(d, audio_path)
    em, frame_s = emissions(aligner, d, audio_path, aligner.plan_columns(chunks))
    out, untimed, shortened = [], 0, 0
    for (start, end), words in chunks:
        aligner.align_cue(em, frame_s, start, end, words, start, end)
        for w in words:
            if w.start is not None and not start <= w.start <= w.end <= end:
                w.start = w.end = w.score = None
        untimed += sum(w.start is None for w in words)
        k = 0
        while k < len(words):  # each run of timed words ends as it will, before capped judges it; no further than the
            # next timed word past the words without a time between, whose room spread then shares
            if words[k].start is None:
                k += 1
                continue
            m = next((i for i in range(k, len(words)) if words[i].start is None), len(words))
            until = next((w.start for w in words[m:] if w.start is not None), end)
            CtcAligner.finish(words[k:m], start, end, aligner.spec.tail_s, until)
            k = m
        shortened += sum(capped(w) for w in words if w.start is not None)  # before the words without a time are placed
        spread(words, start, end)
        out += [{"word": w.surface, "start": w.start, "end": w.end, "score": w.score} for w in words]
    trace.note("align.chunks", chunks=len(chunks), words=len(out), untimed=untimed, capped=shortened)
    print(f"  {len(out)} words aligned in {len(chunks)} chunks, {untimed} without a time of their own, {shortened} "
          "ended sooner (capped)", flush=True)
    return out


def main():
    cfg = load_config()
    separate = "--separate" in sys.argv
    names = [a for a in sys.argv[1:] if not a.startswith("--")]
    aligners = {}  # language code -> aligner (Japanese's stream is its own)
    for sec in cfg["sections"]:
        if not names or sec["name"] in names:
            print("aligning", sec["name"], "(with separation)" if separate else "", flush=True)
            lang = section_lang(cfg, sec["name"])
            if lang.code not in aligners:
                aligners[lang.code] = make_aligner(lang, remote="--local" not in sys.argv)
            align_section(aligners[lang.code], WORK / sec["name"], lang, separate)


if __name__ == "__main__":
    main()
