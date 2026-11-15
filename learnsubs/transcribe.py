"""Transcription of each section, by Microsoft's MAI-Transcribe-2 via OpenRouter (Scribe v2 for Persian: lang.transcriber).

Whisper via OpenRouter was dropped (2026-10): OpenRouter sends most whisper-large-v3-turbo requests to a provider
whose transcripts drop words and invent phrases, and its transcription endpoint can't be pinned to a provider. MAI
has a single provider (Microsoft's own Azure) and was the most accurate of the models tried, in every language
measured (docs/language-support.md). Its verbose_json has Whisper's shape: segments, and words with times.

Used to (a) flag cues whose subtitle text diverges from what is actually said,
(b) give an independent timing reference for the forced aligner, and (c) supply the spoken-language text
when the source has no subtitles in it.
"""
import difflib
import hashlib
import io
import json
import re
import subprocess
import sys
import time
from pathlib import Path

import httpx
import numpy as np
import pysubs2

from . import trace
from .extract import WORK, load_config, section_lang, source, sub_file
from .langs import CLAUSE_MARKS, SENTENCE_MARKS
from .text import canon, clean_tr, load_cues, spoken_tr
from .credentials import provider

# Where the transcriber's answers are kept, by what was asked (transcribe_clip), and taken from instead of asking again:
# set for a job (job.job_caches), not otherwise.
CACHE: Path | None = None
EVENT = re.compile(r"\s*[\[(][^\])]*[\])]")  # Scribe's audio-event tags: "[music]", "(laughs)"
MAX_CHUNK_S = 25.0
ATTEMPTS = 4  # per chunk, 2, 4 and 8 s apart, on transport errors, 408, 429 and 5xx
MAX_CUE_S = 7.0  # longer transcript segments are split into sentences
SNAP = 3  # letters; how far a translation cue boundary inside a transcript segment may move to punctuation
SPEECH_FILTER_VERSION = 2  # 1: Silero VAD speech; 2: anything louder than silence
SILENCE_DB = -60  # dBFS RMS per 0.1 s. Film silence is rarely digital: 8% of Evangelion is quieter, but under 1% of its
                  # subtitled lines (at -50: 21% of the film, and 3% of the lines)
SPEECH_TOLERANCE_S = 0.15  # tolerate small boundary disagreements, not silent gaps


def chunks_from_cues(cues, total_s):
    """Chunk boundaries placed in gaps between cues, each chunk <= MAX_CHUNK_S where possible."""
    bounds, cur = [], 0.0
    for a, b in zip(cues, cues[1:]):
        gap_mid = (a.end + b.start) / 2000
        if gap_mid - cur > MAX_CHUNK_S * 0.6 and b.start >= a.end:
            bounds.append((cur, gap_mid))
            cur = gap_mid
    bounds.append((cur, total_s))
    out = []
    for a, b in bounds:  # hard split anything still too long
        while b - a > MAX_CHUNK_S * 1.5:
            out.append((a, a + MAX_CHUNK_S))
            a += MAX_CHUNK_S
        out.append((a, b))
    return out


def detect_sound(wav: Path, min_gap=1.0):
    """The audio, and its non-silent regions: 0.1 s frames louder than SILENCE_DB, gaps under min_gap s bridged.

    Not speech detection: Silero VAD missed most dialogue under music in films (docs/language-support.md), and MAI
    doesn't invent dialogue over music the way Whisper did, so everything but silence is sent."""
    pcm = subprocess.run(["ffmpeg", "-v", "error", "-i", str(wav), "-ac", "1", "-ar", "16000", "-f", "s16le", "-"],
                          check=True, capture_output=True).stdout
    x = np.frombuffer(pcm, np.int16).astype(np.float32) / 32768
    loud = _rms(x) > 10 ** (SILENCE_DB / 20)
    sound = []
    for k in np.flatnonzero(loud):
        if sound and k / 10 - sound[-1]["end"] < min_gap:
            sound[-1]["end"] = (k + 1) / 10
        else:
            sound.append({"start": k / 10, "end": (k + 1) / 10})
    return x, sound


def _rms(x):
    """Per 0.1 s of 16 kHz audio."""
    return np.sqrt((x[:len(x) // 1600 * 1600].reshape(-1, 1600) ** 2).mean(1))


def sound_chunks(wav: Path, total_s, pad=0.4, merge_gap=2.0, *, cues=(), songs=()):
    """Return padded transcription chunks and unpadded non-silent regions.

    Nearby sound is merged up to MAX_CHUNK_S; longer stretches are cut at their quietest 0.1 s.
    Provided dialogue cues rescue speech too quiet to pass as sound. Retain unpadded regions
    to reject segments the transcriber puts in padding and silent gaps inside merged chunks.
    `songs` ((start, end) s: where the subtitles' song lyrics were) don't count as sound, so they are sent only where
    a dialogue cue is, and what the transcriber hears of them elsewhere is rejected."""
    x, sound = detect_sound(wav)
    sound = without(sound, songs)
    rms = _rms(x)
    merged = []
    for t in sorted([*sound, *cue_support(cues)], key=lambda t: t["start"]):
        a, b = max(0.0, t["start"] - pad), min(total_s, t["end"] + pad)
        if b <= a:
            continue
        if merged and (a <= merged[-1][1]
                       or a - merged[-1][1] < merge_gap and b - merged[-1][0] <= MAX_CHUNK_S):
            merged[-1][1] = max(b, merged[-1][1])
        else:
            merged.append([max(a, merged[-1][1]) if merged else a, b])
    out = []
    for a, b in merged:
        while b - a > MAX_CHUNK_S:
            lo, hi = int((a + MAX_CHUNK_S * 0.6) * 10), int((a + MAX_CHUNK_S) * 10)
            cut = (lo + int(np.argmin(rms[lo:hi])) + 0.5) / 10
            out.append((a, cut))
            a = cut
        out.append((a, b))
    sung = f", {sum(b - a for a, b in songs):.0f} s of songs left out" if songs else ""
    print(f"  {len(sound)} non-silent regions{sung}; with dialogue hints, {sum(b - a for a, b in out):.0f} of {total_s:.0f} s sent to the transcriber",
          flush=True)
    return out, sound


def without(regions, windows):
    """The regions ({"start", "end"}, s) less the windows ((start, end), s)."""
    out = []
    for r in regions:
        pieces = [(r["start"], r["end"])]
        for a, b in windows:
            pieces = [p for s, e in pieces for p in ((s, min(e, a)), (max(s, b), e)) if p[1] > p[0]]
        out += [{"start": s, "end": e} for s, e in pieces]
    return out


def cue_support(cues):
    return [{"start": c.start / 1000, "end": c.end / 1000} for c in cues if spoken_tr(c.text)]


def has_sound(start, end, sound, tolerance=SPEECH_TOLERANCE_S):
    return end > start and any(min(end, s["end"] + tolerance)
                               > max(start, s["start"] - tolerance) for s in sound)


def supported(start, end, sound, subtitles, songs=()):
    # Subtitle hints corroborate their own interval, not surrounding silence. Sound near a song (sound_chunks) doesn't
    # stretch into it: a segment centred in one, like its first syllable, needs a dialogue cue.
    sung = any(a <= (start + end) / 2 <= b for a, b in songs)
    return has_sound(start, end, sound) and not sung or has_sound(start, end, subtitles, tolerance=0)


def _ms(t: float) -> int:
    return round(t * 1000)


def _note_dropped(start: float, end: float, text: str, why: str) -> None:
    """The trace's transcribe.dropped: a transcript segment or line (s) left out of the source, and why."""
    trace.note("transcribe.dropped", t0=_ms(start), t1=_ms(end), text=text, why=why)


def _note_sound(sound, chunks, subtitles, songs) -> None:
    """The trace's transcribe.sound, in ms: the non-silent regions, the chunks sent to the transcriber (null when the
    transcript was taken from transcript.json, sending none), the dialogue cues that may support a segment, the songs
    left out."""
    if trace.active():
        spans = lambda pairs: [[_ms(a), _ms(b)] for a, b in pairs]
        trace.note("transcribe.sound", sound=spans((s["start"], s["end"]) for s in sound),
                   chunks=None if chunks is None else spans(chunks),
                   subtitle_support=spans((s["start"], s["end"]) for s in subtitles), songs=spans(songs))


def filter_silence(res, sound, subtitles=(), songs=()):
    """Reject ASR segments supported by neither audio nor provided dialogue timing, or sung (sound_chunks)."""
    original_segments = res.get("raw_segments", res["segments"])
    original_words = res.get("raw_words", res["words"])
    kept, removed = [], []
    for segment in original_segments:
        (kept if supported(segment["start"], segment["end"], sound, subtitles, songs) else removed).append(segment)
    words = [w for w in original_words
             if any(s["start"] <= (w["start"] + w["end"]) / 2 <= s["end"] for s in kept)]
    print(f"  Silence check: rejected {len(removed)} unsupported transcript segments", flush=True)
    for segment in removed if trace.active() else ():  # silent, or sung without a dialogue cue
        _note_dropped(segment["start"], segment["end"], segment["text"],
                      "silence" if not has_sound(segment["start"], segment["end"], sound) else "unsupported")
    return {**res, "segments": kept, "words": words, "sound": sound,
            "subtitle_support": list(subtitles), "raw_segments": original_segments, "raw_words": original_words,
            "filtered_segments": removed, "speech_filter_version": SPEECH_FILTER_VERSION}


def transcribe_clip(client, wav: Path, a: float, b: float, lang, prompt=None):
    """The transcriber's answer for wav's a to b s, as it came. With CACHE set, one it gave before for the same clip,
    model, language and prompt, with its usage.cost 0: it was paid for when it was asked."""
    # WAV, not MP3: MAI doesn't skip an MP3 encoder's start delay, so its times came back 80 ms late
    clip = subprocess.run(["ffmpeg", "-v", "error", "-ss", str(a), "-t", str(b - a), "-i", str(wav),
                           "-ac", "1", "-ar", "16000", "-c:a", "pcm_s16le", "-f", "wav", "-"],
                          check=True, capture_output=True).stdout
    kept = None
    if CACHE is not None:
        asked = hashlib.sha256(json.dumps([lang.transcriber, lang.code, prompt or ""]).encode())
        asked.update(clip)
        kept = CACHE / f"{asked.hexdigest()}.json"
        if kept.exists():
            answer = json.loads(kept.read_bytes())
            return {**answer, "usage": {**(answer.get("usage") or {}), "cost": 0}}
    base, token = provider()
    for attempt in range(ATTEMPTS):
        if attempt:
            time.sleep(2 ** attempt)
        try:
            r = client.post(f"{base}/audio/transcriptions", headers={"Authorization": f"Bearer {token}"},
                            files={"file": ("clip.wav", io.BytesIO(clip), "audio/wav")},
                            data={"model": lang.transcriber, "language": lang.code, "response_format": "verbose_json",
                                  "timestamp_granularities[]": ["word", "segment"],
                                  **({"prompt": prompt} if prompt else {})})
        except httpx.TransportError:
            if attempt == ATTEMPTS - 1:
                raise
            continue
        if not (r.status_code in (408, 429) or r.status_code >= 500) or attempt == ATTEMPTS - 1:
            r.raise_for_status()
            answer = r.json()
            # Only an answer with its segments is kept, as it came: anything else would be kept across runs for good.
            if kept is not None and isinstance(answer, dict) and isinstance(answer.get("segments"), list):
                kept.parent.mkdir(parents=True, exist_ok=True)
                (part := kept.with_suffix(".part")).write_bytes(r.content)
                part.replace(kept)  # whole or not at all: a run stopped while writing leaves no half an answer
            return answer


def transcribe_section(d: Path, lang, chunk_cues=None, prompt=None, spend=lambda usd: None, songs=()):
    """Transcribe non-silent audio and provided dialogue windows; never use cue hints to admit the whole file.
    spend: called with each chunk's cost as it is paid. songs: as sound_chunks."""
    out = d / "transcript.json"
    # Only explicitly supplied, independent cues may corroborate ASR. src.srt may
    # itself have been generated from this transcript and must not validate itself.
    cues = chunk_cues if chunk_cues is not None else []
    subtitles = cue_support(cues)
    cached = json.loads(out.read_text()) if out.exists() else None
    if cached is not None and cached.get("speech_filter_version") == SPEECH_FILTER_VERSION:
        if trace.active():
            _note_sound(cached["sound"], None, subtitles, songs)
        if cached.get("subtitle_support") == subtitles:
            return cached
        res = filter_silence(cached, cached["sound"], subtitles, songs)
        out.write_text(json.dumps(res, ensure_ascii=False, indent=1))
        return res
    wav = d / "src_full.wav"  # the transcriber copes with music; keeps it independent of the separator
    total = float(subprocess.run(["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0",
                                  str(wav)], capture_output=True, text=True, check=True).stdout)
    chunks, sound = sound_chunks(wav, total, cues=cues, songs=songs)
    if cached is not None:
        # Validate older cached results without making another paid transcription request.
        _note_sound(sound, None, subtitles, songs)
        res = filter_silence(cached, sound, subtitles, songs)
        out.write_text(json.dumps(res, ensure_ascii=False, indent=1))
        return res
    if cues:
        boundaries = chunks_from_cues(cues, total)
        chunks = [(max(a, c), min(b, e)) for a, b in chunks for c, e in boundaries
                  if supported(max(a, c), min(b, e), sound, subtitles, songs)]
    _note_sound(sound, chunks, subtitles, songs)
    res = {"segments": [], "words": [], "cost": 0.0, "audio": wav.name, "model": lang.transcriber}
    with httpx.Client(timeout=120) as client:
        for k, (a, b) in enumerate(chunks):
            if k % 50 == 0 and len(chunks) > 50:
                print(f"  transcribing chunk {k}/{len(chunks)}", flush=True)
            j = transcribe_clip(client, wav, a, b, lang, prompt)
            cost = j.get("usage", {}).get("cost", 0) or 0
            res["cost"] += cost
            spend(cost)
            for s in j.get("segments", []):
                res["segments"].append({**s, "text": EVENT.sub("", s["text"]), "start": a + s["start"], "end": a + s["end"]})
            for w in j.get("words", []):
                if w.get("type") not in ("audio_event", "spacing") and not EVENT.fullmatch(w["word"]):
                    res["words"].append({**w, "start": a + w["start"], "end": a + w["end"]})
    res = filter_silence(res, sound, subtitles, songs)
    out.write_text(json.dumps(res, ensure_ascii=False, indent=1))
    return res


def _letters(s):
    return len(re.sub(r"\W|_", "", s))


_S, _C = re.escape(SENTENCE_MARKS), re.escape(CLAUSE_MARKS)
SENTENCE_END = rf"(?<=[{_S}])(?![{_S}{_C}\d])\s*"  # not inside "...", "etc., " or "3.5"
CLAUSE_END = rf"(?<=[{_C}])\s*"
PUNCTUATED = rf"[{_S}{_C}]\s*$"  # text that ends at either


def cue_cuts(cues) -> list[float]:
    """Times (s) between consecutive cues: the middle of the gap, or where the next cue starts if they overlap."""
    return [(a.end + b.start) / 2000 if b.start >= a.end else b.start / 1000 for a, b in zip(cues, cues[1:])]


def word_starts(text, tokenize) -> list[int]:
    """Letters before each word of `text` as `tokenize` (lang.tokenize) splits it; [] when its words don't cover the
    text letter for letter."""
    starts, n = [], 0
    for w in tokenize(text):
        starts.append(n)
        n += _letters(w.surface)
    return starts if n == _letters(text) else []


def sentence_cues(seg, words, max_s=MAX_CUE_S, cuts=(), tokenize=None, last=False):
    """A transcript segment as cues: first cut at `cuts` (the translation cue boundaries, so each such cue gets its own src
    cue and neighbouring lines, often different speakers, stay apart), then each piece longer than max_s as
    whole sentences, each <= max_s where possible, a sentence longer than that cut at commas.

    Split times come from the segment's own words' timestamps (those centred in [start, end), or [start, end] for the
    transcript's `last` segment: a neighbouring segment's word would shift every letter by one word; one centred on a
    boundary two segments share is the later one's), matched by letter count since word tokens needn't follow the
    text's spaces (" C", "'est"); proportional to letters when the words don't cover the segment.
    A cut moves to punctuation, else a word boundary (a space, or between `tokenize`'s words, for scripts without
    spaces), up to SNAP letters away, and is dropped that close to either end."""
    text, a, b = seg["text"].strip(), seg["start"], seg["end"]
    # The place in `cuts` as given of each cut inside the segment, which its boundary names (traced only)
    places = [k for k, t in enumerate(cuts) if a < t < b] if trace.active() else ()
    cuts = [t for t in cuts if a < t < b]
    total = _letters(text)
    if b - a <= max_s and not cuts or not total:
        trace.note("transcribe.boundary", t=_ms(a), why="segment")
        return [(a, b, text)]
    ws = [w for w in words if a <= (mid := (w["start"] + w["end"]) / 2) < b or last and mid == b]
    marks, n = [], 0  # (letters before this word, word start, word end)
    for w in ws:
        marks.append((n, w["start"], w["end"]))
        n += _letters(w["word"])
    exact = total and abs(n - total) <= 0.1 * total

    def at(k, end):
        if not exact:
            return a + (b - a) * k / max(1, total)
        m = max((m for m in marks if m[0] <= k), default=marks[0])
        return m[2] if end else m[1]

    def pieces(text, k, pattern):
        """[start, end, text, letters before it, what followed it in the text] of each piece between the pattern's
        matches."""
        out, split = [], re.split(f"({pattern})", text)
        for p, after in zip(split[::2], split[1::2] + [""]):
            if p.strip():
                n = _letters(p)
                out.append([at(k, False), at(max(k, k + n - 1), True), p, k, after])
                k += n
        return out

    def greedy(ps):  # pieces joined again with what was between them: nothing in Chinese, a space in English
        out = []
        for p in ps:
            if out and p[1] - out[-1][0] <= max_s:
                out[-1][1:3] = [p[1], out[-1][2] + out[-1][4] + p[2]]
                out[-1][4] = p[4]
            else:
                out.append(list(p))
        return out

    def letters_before(t):  # letters before the first word centred after time t
        if not exact:
            return round(total * (t - a) / (b - a))
        return min((m[0] for m in marks if (m[1] + m[2]) / 2 >= t), default=total)

    pos = [i for i, ch in enumerate(text) if re.match(r"\w", ch) and ch != "_"]  # char index of each letter
    # Where a cut may move, best first: punctuation, the segment's ends (no cut: word times drift, so a cut a letter
    # or two in is usually wrong), a word boundary.
    starts = set(word_starts(text, tokenize)) if tokenize else set()
    snaps = [[k for k in range(1, total) if re.search(PUNCTUATED, text[:pos[k]])], [0, total],
             [k for k in range(1, total) if text[pos[k] - 1].isspace() or k in starts]]
    ks, came = [], []  # came: the cut each of ks was made at, (its place in `cuts` as given, its time) (traced only)
    for j, t in enumerate(cuts):
        k = letters_before(t)
        k = next((min(c, key=lambda s: abs(s - k)) for c in ([s for s in tier if abs(s - k) <= SNAP] for tier in snaps)
                  if c), k)
        if (ks[-1] if ks else 0) < k < total:
            ks.append(k)
            if trace.active():
                came.append((places[j], t))
    parts = [[at(k0, False), at(k1 - 1, True), text[pos[k0] if k0 else 0:pos[k1] if k1 < total else None].strip(), k0]
             for k0, k1 in zip([0] + ks, ks + [total])]
    parts[0][0], parts[-1][1] = a, b

    cues, whys, cut_at = [], [], []  # why each cue starts where it does (the trace's transcribe.boundary), and its cut
    for i, part in enumerate(parts):
        n = len(cues)
        if part[1] - part[0] <= max_s:
            cues.append(part)
        else:
            for c in greedy(pieces(part[2], part[3], SENTENCE_END)):
                cues += greedy(pieces(c[2], c[3], CLAUSE_END)) if c[1] - c[0] > max_s else [c]
        if len(cues) > n:
            whys += ["translation" if i else "segment"] + ["punctuation"] * (len(cues) - n - 1)
            if came:
                cut_at += [came[i - 1] if i else None] + [None] * (len(cues) - n - 1)
    out = [(max(a, s0), min(b, max(s1, s0 + 0.2)), t) for s0, s1, t, *_ in cues]
    for k, ((start, _, _), why) in enumerate(zip(out, whys) if trace.active() else ()):
        # A translation boundary names the cut it was made at: its place in `cuts` as given, and its time unsnapped.
        cut = cut_at[k] if k < len(cut_at) else None
        trace.note("transcribe.boundary", t=_ms(start), why=why,
                   **({"cut": {"index": cut[0], "t": _ms(cut[1])}} if cut is not None else {}))
    return out


def transcript_srt(d: Path, lang, prompt=None, spend=lambda usd: None, songs=()):
    """src.srt from the transcriber, for sources without subtitles in the spoken language.

    Non-silent audio and provided dialogue windows are transcribed. The translation's cues (tr.srt, any language:
    only their timing is used) also provide chunk and cue boundary hints, but their presence never bypasses
    silence detection. spend: as transcribe_section. songs: [start, end] ms where the subtitles' song lyrics were
    (ingest.song_windows), left untranscribed."""
    en = d / "tr.srt"
    tr_cues = load_cues(en, clean_tr) if en.exists() else []
    songs = [(a / 1000, b / 1000) for a, b in songs]
    res = transcribe_section(d, lang, tr_cues, prompt, spend, songs=songs)
    spoken = [c for c in tr_cues if spoken_tr(c.text)]
    cuts = cue_cuts(spoken)  # not at "[music]"
    if trace.active():  # each cut, with the translation's cue it starts (by its place in tr.srt's cues)
        places = [k for k, c in enumerate(tr_cues) if spoken_tr(c.text)]
        trace.note("transcribe.cuts", cuts=[{"t": _ms(t), "cue": k, "start": c.start, "end": c.end, "text": canon(c.raw)}
                                            for t, c, k in zip(cuts, spoken[1:], places[1:])])
    subs = pysubs2.SSAFile()
    for seg in res["segments"]:  # in time order
        if not seg["text"].strip():
            continue
        if lang.hallucinations.search(seg["text"]):
            _note_dropped(seg["start"], seg["end"], seg["text"], "hallucination")
            continue
        for a, b, text in sentence_cues(seg, res["words"], cuts=cuts, tokenize=lang.tokenize,
                                        last=seg is res["segments"][-1]):
            if not supported(a, b, res["sound"], res["subtitle_support"], songs):
                _note_dropped(a, b, text, "unsupported")
                continue
            subs.append(pysubs2.SSAEvent(start=int(a * 1000), end=int(b * 1000), text=text))
    subs.save(str(d / "src.srt"))
    print(f"  src.srt transcribed: {len(subs)} cues, ${res['cost']:.5f}", flush=True)


def compare(d: Path, lang, aligned_name="src_aligned.json"):
    """How much of each cue the transcriber actually heard.

    The subtitle cue times are offset from the audio (by up to ~1.5 s), so instead of windowing
    by cue time the full transcript is sequence-aligned to the concatenated subtitle text (as lang.compare_key, e.g. kana), and each cue
    gets the fraction of its characters that were matched.
    """
    wh = json.loads((d / "transcript.json").read_text())
    cues = json.loads((d / aligned_name).read_text())["cues"]
    heard = lang.compare_key("".join(s["text"] for s in wh["segments"]))
    subs = [lang.compare_key(c["text"]) for c in cues]
    owner = [i for i, s in enumerate(subs) for _ in s]
    matched = [0] * len(cues)
    for m in difflib.SequenceMatcher(None, "".join(subs), heard, autojunk=False).get_matching_blocks():
        for k in range(m.a, m.a + m.size):
            matched[owner[k]] += 1
    report = []
    for c, s, n in zip(cues, subs, matched):
        conf = [w["score"] for w in c["words"] if w["score"] is not None]
        report.append({"start": c["start"], "sub": c["text"], "heard_frac": round(n / max(1, len(s)), 2),
                       "align_conf": round(float(np.mean(conf)), 3) if conf else None})
    confs = [r["align_conf"] for r in report if r["align_conf"] is not None]
    summary = {"cues": len(report),
               "heard_frac": round(sum(matched) / max(1, sum(map(len, subs))), 3),
               "cues_mostly_unheard": sum(r["heard_frac"] < 0.6 for r in report),
               "mean_align_conf": round(float(np.mean(confs)), 3) if confs else None,
               "low_conf_cues": sum(c < 0.15 for c in confs)}
    return summary, report


def main():
    cfg = load_config()
    names = [a for a in sys.argv[1:] if not a.startswith("--")]
    for sec in cfg["sections"]:
        if not names or sec["name"] in names:
            d, lang = WORK / sec["name"], section_lang(cfg, sec["name"])
            film = source(cfg, sec)
            provided = next(((d / f"{side}.srt", clean) for side, clean in (("tr", clean_tr), ("src", lang.clean))
                             if sub_file(film, side) is not None), None)
            cues = load_cues(*provided) if provided else []
            res = transcribe_section(d, lang, cues)
            print(sec["name"], f"transcribed {res['audio']}, cost ${res['cost']:.5f}")
            if (d / "src_aligned.json").exists():
                summary, report = compare(d, lang)
                (d / "compare.json").write_text(
                    json.dumps({"summary": summary, "cues": report}, ensure_ascii=False, indent=1))
                print("  compare", summary)


if __name__ == "__main__":
    main()
