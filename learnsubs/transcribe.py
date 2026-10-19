"""Whisper (large-v3-turbo via OpenRouter) transcription of each section.

Used to (a) flag cues whose subtitle text diverges from what is actually said,
(b) give an independent timing reference for the forced aligner, and (c) supply the spoken-language text
when the source has no subtitles in it.
"""
import difflib
import io
import json
import os
import re
import subprocess
import sys
from pathlib import Path

import httpx
import numpy as np
import pysubs2

from .extract import WORK, load_config, section_lang, source, sub_file
from .text import clean_en, load_cues, spoken_en

URL = "https://openrouter.ai/api/v1/audio/transcriptions"
MODEL = "openai/whisper-large-v3-turbo"
MAX_CHUNK_S = 25.0
MAX_CUE_S = 7.0  # longer Whisper segments are split into sentences
SNAP = 3  # letters; how far an EN cue boundary inside a Whisper segment may move to punctuation
SPEECH_FILTER_VERSION = 1
SPEECH_TOLERANCE_S = 0.15  # tolerate small ASR/VAD boundary disagreements, not silent gaps


def api_key():
    if "OPENROUTER_API_KEY" not in os.environ:
        for line in Path("env").read_text().splitlines():
            if line.startswith("OPENROUTER_API_KEY="):
                os.environ["OPENROUTER_API_KEY"] = line.split("=", 1)[1].strip()
    return os.environ["OPENROUTER_API_KEY"]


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


def detect_speech(wav: Path):
    import torch
    from silero_vad import get_speech_timestamps, load_silero_vad
    pcm = subprocess.run(["ffmpeg", "-v", "error", "-i", str(wav), "-ac", "1", "-ar", "16000", "-f", "s16le", "-"],
                         check=True, capture_output=True).stdout
    x = np.frombuffer(pcm, np.int16).astype(np.float32) / 32768
    speech = get_speech_timestamps(torch.from_numpy(x), load_silero_vad(), sampling_rate=16000, return_seconds=True)
    return x, speech


def speech_chunks(wav: Path, total_s, pad=0.4, merge_gap=2.0, *, cues=()):
    """Return padded transcription chunks and unpadded speech regions from Silero VAD.

    Nearby speech is merged up to MAX_CHUNK_S; longer speech is cut at its quietest 0.1 s.
    Provided dialogue cues rescue quiet speech that VAD misses. Retain unpadded regions
    to reject hallucinations in padding and gaps inside merged chunks."""
    x, speech = detect_speech(wav)
    rms = np.sqrt((x[:len(x) // 1600 * 1600].reshape(-1, 1600) ** 2).mean(1))  # per 0.1 s
    merged = []
    for t in sorted([*speech, *cue_support(cues)], key=lambda t: t["start"]):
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
    print(f"  VAD: {len(speech)} speech regions; with dialogue hints, {sum(b - a for a, b in out):.0f} of {total_s:.0f} s sent to Whisper",
          flush=True)
    return out, speech


def cue_support(cues):
    return [{"start": c.start / 1000, "end": c.end / 1000} for c in cues if spoken_en(c.text)]


def has_speech(start, end, speech, tolerance=SPEECH_TOLERANCE_S):
    return end > start and any(min(end, s["end"] + tolerance)
                               > max(start, s["start"] - tolerance) for s in speech)


def supported(start, end, speech, subtitles):
    # Subtitle hints corroborate their own interval, not surrounding silence.
    return has_speech(start, end, speech) or has_speech(start, end, subtitles, tolerance=0)


def filter_silence(res, speech, subtitles=()):
    """Reject ASR segments supported by neither audio nor provided dialogue timing."""
    original_segments = res.get("raw_segments", res["segments"])
    original_words = res.get("raw_words", res["words"])
    kept, removed = [], []
    for segment in original_segments:
        (kept if supported(segment["start"], segment["end"], speech, subtitles) else removed).append(segment)
    words = [w for w in original_words
             if any(s["start"] <= (w["start"] + w["end"]) / 2 <= s["end"] for s in kept)]
    print(f"  Speech check: rejected {len(removed)} unsupported Whisper segments", flush=True)
    return {**res, "segments": kept, "words": words, "speech": speech,
            "subtitle_support": list(subtitles), "raw_segments": original_segments, "raw_words": original_words,
            "filtered_segments": removed, "speech_filter_version": SPEECH_FILTER_VERSION}


def transcribe_clip(client, wav: Path, a: float, b: float, lang, prompt=None):
    mp3 = subprocess.run(["ffmpeg", "-v", "error", "-ss", str(a), "-t", str(b - a), "-i", str(wav),
                          "-ac", "1", "-ar", "16000", "-b:a", "64k", "-f", "mp3", "-"],
                         check=True, capture_output=True).stdout
    r = client.post(URL, headers={"Authorization": f"Bearer {api_key()}"},
                    files={"file": ("clip.mp3", io.BytesIO(mp3), "audio/mpeg")},
                    data={"model": MODEL, "language": lang.code, "response_format": "verbose_json",
                          "timestamp_granularities[]": ["word", "segment"],
                          **({"prompt": prompt} if prompt else {})})
    r.raise_for_status()
    return r.json()


def transcribe_section(d: Path, lang, chunk_cues=None, prompt=None):
    """Transcribe speech and provided dialogue windows; never use cue hints to admit the whole file."""
    out = d / "whisper.json"
    # Only explicitly supplied, independent cues may corroborate ASR. src.srt may
    # itself have been generated from this transcript and must not validate itself.
    cues = chunk_cues if chunk_cues is not None else []
    subtitles = cue_support(cues)
    cached = json.loads(out.read_text()) if out.exists() else None
    if cached is not None and cached.get("speech_filter_version") == SPEECH_FILTER_VERSION:
        if cached.get("subtitle_support") == subtitles:
            return cached
        res = filter_silence(cached, cached["speech"], subtitles)
        out.write_text(json.dumps(res, ensure_ascii=False, indent=1))
        return res
    wav = d / "src_full.wav"  # Whisper copes with music; keeps it independent of the separator
    total = float(subprocess.run(["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0",
                                  str(wav)], capture_output=True, text=True, check=True).stdout)
    chunks, speech = speech_chunks(wav, total, cues=cues)
    if cached is not None:
        # Validate older cached results without making another paid transcription request.
        res = filter_silence(cached, speech, subtitles)
        out.write_text(json.dumps(res, ensure_ascii=False, indent=1))
        return res
    if cues:
        boundaries = chunks_from_cues(cues, total)
        chunks = [(max(a, c), min(b, e)) for a, b in chunks for c, e in boundaries
                  if supported(max(a, c), min(b, e), speech, subtitles)]
    res = {"segments": [], "words": [], "cost": 0.0, "audio": wav.name}
    with httpx.Client(timeout=120) as client:
        for k, (a, b) in enumerate(chunks):
            if k % 50 == 0 and len(chunks) > 50:
                print(f"  whisper chunk {k}/{len(chunks)}", flush=True)
            j = transcribe_clip(client, wav, a, b, lang, prompt)
            res["cost"] += j.get("usage", {}).get("cost", 0) or 0
            for s in j.get("segments", []):
                res["segments"].append({**s, "start": a + s["start"], "end": a + s["end"]})
            for w in j.get("words", []):
                res["words"].append({"word": w["word"], "start": a + w["start"], "end": a + w["end"]})
    res = filter_silence(res, speech, subtitles)
    out.write_text(json.dumps(res, ensure_ascii=False, indent=1))
    return res


def _letters(s):
    return len(re.sub(r"\W|_", "", s))


SENTENCE_END = r"(?<=[.?!…。？！])(?![.?!…。？！,;:\d])\s*"  # not inside "...", "etc., " or "3.5"
CLAUSE_END = r"(?<=[,;:、])\s*"


def cue_cuts(cues) -> list[float]:
    """Times (s) between consecutive cues: the middle of the gap, or where the next cue starts if they overlap."""
    return [(a.end + b.start) / 2000 if b.start >= a.end else b.start / 1000 for a, b in zip(cues, cues[1:])]


def sentence_cues(seg, words, max_s=MAX_CUE_S, cuts=()):
    """A Whisper segment as cues: first cut at `cuts` (the EN cue boundaries, so each EN cue gets its own src
    cue and neighbouring lines, often different speakers, stay apart), then each piece longer than max_s as
    whole sentences, each <= max_s where possible, a sentence longer than that cut at commas.

    Split times come from Whisper's word timestamps, matched by letter count since its word tokens don't
    follow the text's spaces (" C", "'est"); proportional to letters when the words don't cover the segment.
    A cut moves to punctuation or a space up to SNAP letters away, and is dropped that close to either end."""
    text, a, b = seg["text"].strip(), seg["start"], seg["end"]
    cuts = [t for t in cuts if a < t < b]
    total = _letters(text)
    if b - a <= max_s and not cuts or not total:
        return [(a, b, text)]
    ws = [w for w in words if a - 0.3 <= w["start"] < b + 0.3]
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
        out = []
        for p in re.split(pattern, text):
            if p.strip():
                n = _letters(p)
                out.append([at(k, False), at(max(k, k + n - 1), True), p, k])
                k += n
        return out

    def greedy(ps):
        out = []
        for p in ps:
            if out and p[1] - out[-1][0] <= max_s:
                out[-1][1:3] = [p[1], out[-1][2] + " " + p[2]]
            else:
                out.append(list(p))
        return out

    def letters_before(t):  # letters before the first word centred after time t
        if not exact:
            return round(total * (t - a) / (b - a))
        return min((m[0] for m in marks if (m[1] + m[2]) / 2 >= t), default=total)

    pos = [i for i, ch in enumerate(text) if re.match(r"\w", ch) and ch != "_"]  # char index of each letter
    # Where a cut may move, best first: punctuation, a space (Whisper's Japanese has them between phrases),
    # the segment's ends (no cut: Whisper's word times drift, so a cut a letter or two in is usually wrong).
    snaps = [[k for k in range(1, total) if re.search(r"[.?!…。？！,;:、]\s*$", text[:pos[k]])],
             [k for k in range(1, total) if text[pos[k] - 1].isspace()], [0, total]]
    ks = []
    for t in cuts:
        k = letters_before(t)
        k = next((min(c, key=lambda s: abs(s - k)) for c in ([s for s in tier if abs(s - k) <= SNAP] for tier in snaps)
                  if c), k)
        if (ks[-1] if ks else 0) < k < total:
            ks.append(k)
    parts = [[at(k0, False), at(k1 - 1, True), text[pos[k0] if k0 else 0:pos[k1] if k1 < total else None].strip(), k0]
             for k0, k1 in zip([0] + ks, ks + [total])]
    parts[0][0], parts[-1][1] = a, b

    cues = []
    for part in parts:
        if part[1] - part[0] <= max_s:
            cues.append(part)
            continue
        for c in greedy(pieces(part[2], part[3], SENTENCE_END)):
            cues += greedy(pieces(c[2], c[3], CLAUSE_END)) if c[1] - c[0] > max_s else [c]
    return [(max(a, s0), min(b, max(s1, s0 + 0.2)), t) for s0, s1, t, _ in cues]


def whisper_srt(d: Path, lang, prompt=None):
    """src.srt from Whisper, for sources without subtitles in the spoken language.

    Detected speech and provided dialogue windows are transcribed. EN cues also provide
    chunk and cue boundary hints, but their presence never bypasses speech detection."""
    en = d / "en.srt"
    en_cues = load_cues(en, clean_en) if en.exists() else []
    res = transcribe_section(d, lang, en_cues, prompt)
    cuts = cue_cuts([c for c in en_cues if spoken_en(c.text)])  # not at "[music]"
    subs = pysubs2.SSAFile()
    for seg in res["segments"]:
        if not seg["text"].strip() or lang.hallucinations.search(seg["text"]):
            continue
        for a, b, text in sentence_cues(seg, res["words"], cuts=cuts):
            if not supported(a, b, res["speech"], res["subtitle_support"]):
                continue
            subs.append(pysubs2.SSAEvent(start=int(a * 1000), end=int(b * 1000), text=text))
    subs.save(str(d / "src.srt"))
    print(f"  src.srt from Whisper: {len(subs)} cues, ${res['cost']:.5f}", flush=True)


def compare(d: Path, lang, aligned_name="src_aligned.json"):
    """How much of each cue Whisper actually heard.

    The subtitle cue times are offset from the audio (by up to ~1.5 s), so instead of windowing
    by cue time the full Whisper transcript is sequence-aligned to the concatenated subtitle text (as lang.compare_key, e.g. kana), and each cue
    gets the fraction of its characters that were matched.
    """
    wh = json.loads((d / "whisper.json").read_text())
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
               "mean_align_conf": round(float(np.mean(confs)), 3),
               "low_conf_cues": sum(c < 0.15 for c in confs)}
    return summary, report


def main():
    cfg = load_config()
    names = [a for a in sys.argv[1:] if not a.startswith("--")]
    for sec in cfg["sections"]:
        if not names or sec["name"] in names:
            d, lang = WORK / sec["name"], section_lang(cfg, sec["name"])
            film = source(cfg, sec)
            provided = next(((d / f"{side}.srt", clean) for side, clean in (("en", clean_en), ("src", lang.clean))
                             if sub_file(film, side) is not None), None)
            cues = load_cues(*provided) if provided else []
            res = transcribe_section(d, lang, cues)
            print(sec["name"], f"whisper on {res['audio']}, cost ${res['cost']:.5f}")
            if (d / "src_aligned.json").exists():
                summary, report = compare(d, lang)
                (d / "compare.json").write_text(
                    json.dumps({"summary": summary, "cues": report}, ensure_ascii=False, indent=1))
                print("  compare", summary)


if __name__ == "__main__":
    main()
