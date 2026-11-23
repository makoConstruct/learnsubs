"""Inherit provider word timestamps for generated transcripts, without acoustic alignment (a transcript with no word
times of its own, Lang.times "aligner", is aligned instead: align.align_transcript)."""
import hashlib
import json
import math
import unicodedata
from bisect import bisect_left, bisect_right
from dataclasses import asdict

from . import frames, readings, trace
from .text import load_cues


def _key(text):
    # Compare written text, not pronunciation. Keep diacritics and distinguish
    # different words; ignore case, spacing and punctuation added by ASR formatting.
    return "".join(c for c in unicodedata.normalize("NFC", text).casefold()
                   if unicodedata.category(c)[0] in "LNM")


def inherit_timestamps(cues_words, provider_words):
    """Match exact text occurrences inside each cue's time window.

    Splitting a provider token shares its whole interval; merging tokens takes
    their interval union. No interpolation, offset estimation or MMS fallback.
    Ambiguous/missing matches stay untimed. Character ownership and a forward
    cursor distinguish repeated words, including cue cuts inside a provider word.
    """
    records, pieces, owners, invalid = [], [], [], 0
    position = 0
    for raw in provider_words:
        if raw.get("type") in ("audio_event", "spacing"):
            continue
        text = raw.get("word")
        if not isinstance(text, str):
            invalid += 1
            continue
        key = _key(text)
        if not key:
            continue
        start, end = raw.get("start"), raw.get("end")
        valid = (all(type(t) in (int, float) and math.isfinite(t) for t in (start, end))
                 and 0 <= start < end)
        invalid += int(not valid)
        records.append({"start": start, "end": end, "valid": valid, "lo": position, "hi": position + len(key)})
        pieces.append(key)
        owners.extend([len(records) - 1] * len(key))
        position += len(key)
    text = "".join(pieces)
    # Interval lookup avoids scanning a movie's whole transcript for every cue.
    ordered = sorted((r["start"], i) for i, r in enumerate(records) if r["valid"])
    starts, max_ends, last_end = [], [], 0
    for start, i in ordered:
        starts.append(start)
        last_end = max(last_end, records[i]["end"])
        max_ends.append(last_end)

    def completes_token(end, cue_index):
        """Prove a cut token's tail using complete following cue text and timings."""
        while end != records[owners[end - 1]]["hi"]:
            cue_index += 1
            if cue_index == len(cues_words):
                return False
            next_cue, next_words = cues_words[cue_index]
            key = _key(next_cue.text)
            if (not key or "".join(_key(w.surface) for w in next_words) != key
                    or not text.startswith(key, end)):
                return False
            for i in set(owners[end:end + len(key)]):
                r = records[i]
                if not (r["valid"] and r["start"] < next_cue.end / 1000 + .001
                        and r["end"] > next_cue.start / 1000 - .001):
                    return False
            end += len(key)
        return True

    cursor, timed, untimed, unmatched = 0, 0, 0, 0
    for cue_index, (cue, words) in enumerate(cues_words):
        for w in words:
            w.start = w.end = w.score = None
        source = _key(cue.text)
        keys = [_key(w.surface) for w in words]
        # SRT quantizes to milliseconds. This tolerance only selects candidates;
        # the stored provider timestamps themselves are never rounded or shifted.
        a, b = cue.start / 1000 - .001, cue.end / 1000 + .001
        lo, hi = bisect_right(max_ends, a), bisect_left(starts, b)
        eligible = {i for _, i in ordered[lo:hi] if records[i]["end"] > a}
        matches = []
        if source and "".join(keys) == source and eligible:
            begin = max(cursor, min(records[i]["lo"] for i in eligible))
            stop = max(records[i]["hi"] for i in eligible)
            at = text.find(source, begin, stop)
            while at >= 0:
                end = at + len(source)
                first = records[owners[at]]
                owned = all(i in eligible for i in owners[at:end])
                start_ok = at == first["lo"] or at == cursor
                if owned and start_ok and completes_token(end, cue_index):
                    matches.append(at)
                    if len(matches) == 2:
                        break
                at = text.find(source, at + 1, stop)
        if len(matches) != 1:
            untimed += len(words)
            unmatched += 1
            continue
        at = matches[0]
        for w, key in zip(words, keys):
            indices = set(owners[at:at + len(key)])
            if indices:
                w.start = min(records[i]["start"] for i in indices)
                w.end = max(records[i]["end"] for i in indices)
                timed += 1
            else:
                untimed += 1
            at += len(key)
        cursor = at
    return {"timed_words": timed, "untimed_words": untimed,
            "unmatched_cues": unmatched, "invalid_provider_words": invalid}


def respell(provider_words, start_ms, end_ms, old: str, new: str) -> bool:
    """Rewrites the transcriber's words under a line whose text is changed from `old` to `new`, letters for letters
    (a name the transcript wrote several ways, written one way: vocab.py), so that inherit_timestamps still finds
    the line's words by their text, each with the times it had. The words are those it would look among (they
    overlap the line's times), and the line must be written in them once, as it must be to be timed. False, with
    nothing changed, when it isn't, or when `new` hasn't a letter for each of `old`'s."""
    was, now = _key(old), [c for c in new if _key(c)]  # `new`'s letters as it writes them
    if len(was) != len(now) or len(_key(new)) != len(now) or was == _key(new):
        return False
    a, b = start_ms / 1000 - .001, end_ms / 1000 + .001
    places = []  # for each letter of the words under the line: (the word, where the letter is in its text)
    for raw in provider_words:
        text, start, end = raw.get("word"), raw.get("start"), raw.get("end")
        if (raw.get("type") in ("audio_event", "spacing") or not isinstance(text, str)
                or not all(type(t) in (int, float) and math.isfinite(t) for t in (start, end))
                or not (start < b and end > a)):
            continue
        letters = [(raw, k) for k, c in enumerate(text) if _key(c)]
        if len(letters) != len(_key(text)):  # a letter that isn't one letter of the key (ß, a mark of its own)
            return False
        places += letters
    under = "".join(_key(raw["word"][k]) for raw, k in places)
    at = under.find(was)
    if at < 0 or under.find(was, at + 1) >= 0:
        return False
    for (raw, k), c, wanted in zip(places[at:at + len(was)], was, now):
        if c != _key(wanted):
            raw["word"] = raw["word"][:k] + wanted + raw["word"][k + 1:]
    return True


def asr_section(d, lang, spend=lambda usd: None):
    """Write the existing downstream source contract from a generated ASR transcript. spend: as readings.annotate."""
    raw = (d / "transcript.json").read_bytes()
    transcript = json.loads(raw)
    cues = load_cues(d / "src.srt", lang.clean)
    cues_words = [(c, lang.tokenize(c.text)) for c in cues]
    stats = inherit_timestamps(cues_words, transcript.get("words", []))
    if trace.active():  # the transcriber's times are kept: no line is moved
        from .transcribe import MAX_CUE_S
        trace.note("align.offsets", stats=stats, offsets_s=[0] * len(cues))
        # Informational: words no transcript words matched, and the longest line (transcribe.sentence_cues)
        untimed = stats["untimed_words"]
        trace.note("check", name="untimed.words", value=untimed, op="<=", threshold=0, **{"pass": untimed <= 0})
        longest = max(((c.end - c.start) / 1000 for c in cues), default=0)
        trace.note("check", name="line.longest_s", value=longest, op="<=", threshold=MAX_CUE_S,
                   **{"pass": longest <= MAX_CUE_S})
    if not stats["timed_words"]:
        raise ValueError("The transcription has no usable word timestamps matching its text; cannot time this learnsub.")
    aids = readings.annotate(lang, [(c.text, ws) for c, ws in cues_words], spend)
    out = [{"start": cue.start / 1000, "end": cue.end / 1000, "offset": 0, "text": cue.text,
            "words": [asdict(w) for w in words]} for cue, words in cues_words]
    # Each line from its first timed word to its last, as aligned subtitles' are, not at its segment's times: a
    # segment can start seconds before its first word and end seconds after its last.
    frames.by_words(cues, out, lambda w: w["start"] is not None and w["end"] is not None)
    result = {"lang": lang.code, "audio": transcript.get("audio", "src_full.wav"), "readings": aids,
              "timing": {"method": "asr", "model": transcript.get("model"),
                         "transcript_sha256": hashlib.sha256(raw).hexdigest(), **stats}, "cues": out}
    (d / "src_aligned.json").write_text(json.dumps(result, ensure_ascii=False, indent=1, allow_nan=False))
    print(f"  ASR timestamps: {stats['timed_words']} words; {stats['untimed_words']} untimed "
          f"in {stats['unmatched_cues']} unmatched cues; no acoustic alignment")


def main():
    """The section runner uses the same automatic timing choice as hosted jobs."""
    import sys
    from .extract import WORK, load_config, section_lang, source, sub_file
    cfg = load_config()
    names = [a for a in sys.argv[1:] if not a.startswith("--")]
    aligners = {}  # spec key -> aligner, made when a section first needs it
    for sec in cfg["sections"]:
        if names and sec["name"] not in names:
            continue
        d, lang = WORK / sec["name"], section_lang(cfg, sec["name"])
        transcribed = sub_file(source(cfg, sec), "src") is None
        if transcribed and getattr(lang, "times", None) != "aligner":
            asr_section(d, lang)
        else:  # supplied subtitles, or a transcript with no word times of its own (align.align_transcript)
            from .align import make_aligner
            from .ctc import models
            key = models.for_language(lang.code).key
            if key not in aligners:
                aligners[key] = make_aligner(lang, remote="--local" not in sys.argv)
            if transcribed:
                from .align import align_transcript
                align_transcript(aligners[key], d, lang)
            else:
                from .align import align_section
                align_section(aligners[key], d, lang, "--separate" in sys.argv)


if __name__ == "__main__":
    main()
