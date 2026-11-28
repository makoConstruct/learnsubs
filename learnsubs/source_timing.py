"""Inherit provider word timestamps for generated transcripts, without acoustic alignment."""
import hashlib
import json
import math
import re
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


def _timed(start, end) -> bool:
    """Whether a transcriber's word has times: finite, from 0, and ending no sooner than it starts. A word that starts
    where it ends has an instant and no length, and is timed there: ElevenLabs Scribe gives some particles none (He
    Paki Taonga i a Māui's "e" at 0:49.56, in Kāore e rite te kaitā ki taku waka "Its size isn't equal to my waka"; 29
    of Te Karere 2022-03-02's 4,296 words), and a word without times would leave its whole line untimed (15 words of
    that line; 369 in 22 lines of Te Karere). It keeps its instant, not the time up to the next word, which is a time
    the transcriber didn't give: 30 of those films' 32 such words are within 0.06 s of the next word, under the
    player's 0.08 s rise into a word (themes/default.json attack), so the viewer sees the word lit as briefly as any;
    the other two are 0.33 and 0.47 s before it, a pause they would be lit through."""
    return all(type(t) in (int, float) and math.isfinite(t) for t in (start, end)) and 0 <= start <= end


def _records(provider_words):
    """The provider's words as records ({"start", "end", "valid", "lo", "hi": its letters' place in the text}), the
    text of their letters (_key), each letter's record, and the number of words with invalid text or times."""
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
        valid = _timed(start, end)
        invalid += int(not valid)
        records.append({"start": start, "end": end, "valid": valid, "lo": position, "hi": position + len(key)})
        pieces.append(key)
        owners.extend([len(records) - 1] * len(key))
        position += len(key)
    return records, "".join(pieces), owners, invalid


def inherit_timestamps(cues_words, provider_words, pieces=None):
    """Match exact text occurrences inside each cue's time window.

    Splitting a provider token shares its whole interval; merging tokens takes
    their interval union. No interpolation, offset estimation or aligner fallback.
    Ambiguous/missing matches stay untimed. Character ownership and a forward
    cursor distinguish repeated words, including cue cuts inside a provider word.

    pieces: the same words cut finer, their letters the same (by_character). A line is found by provider_words, as
    without them, and its words take their times from the pieces under them. Found by the pieces, a line could start
    or end inside a provider word: 係。 "yes." matched the 係 of 係咪 "isn't it" in the next line, whose cue starts
    where its own ends, as well as its own word, and was left untimed.
    """
    records, text, owners, invalid = _records(provider_words)
    times, timed_text, timed_owners, _ = _records(pieces) if pieces is not None else (records, text, owners, 0)
    if timed_text != text:  # not the same letters (by_character keeps them): the words' own times
        times, timed_owners = records, owners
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
            indices = set(timed_owners[at:at + len(key)])
            if indices:
                w.start = min(times[i]["start"] for i in indices)
                w.end = max(times[i]["end"] for i in indices)
                timed += 1
            else:
                untimed += 1
            at += len(key)
        cursor = at
    return {"timed_words": timed, "untimed_words": untimed,
            "unmatched_cues": unmatched, "invalid_provider_words": invalid}


_HAN = re.compile(r"[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\U00020000-\U0003134f〇々]")  # as align.py's


def by_character(words: list[dict]) -> list[dict]:
    """A transcriber's words ({"word", "start", "end" (s), "score"}, in order), each word whose letters (as _key reads
    them) are 2 or more Han characters cut into one word a character, the marks after a character staying with it
    (靚仔。 "handsome guy." is 靚 and 仔。; marks before the first, with the first), the pieces sharing its interval in
    equal parts, the last ending at its end exactly, each keeping its other fields (its score); a word of no length,
    each at its instant. Other words (Latin, one character, no valid times: _timed) as they are. So inherit_timestamps,
    given them as pieces, gives a word equal to a word of `words` exactly its interval, a word joining several their
    union, and a word cut out of one its characters' share of its time."""
    out = []
    for raw in words:
        text, start, end = raw.get("word"), raw.get("start"), raw.get("end")
        letters = [k for k, c in enumerate(text) if _key(c)] if isinstance(text, str) else []
        if (raw.get("type") in ("audio_event", "spacing") or len(letters) < 2
                or not _timed(start, end)
                or len(_key(text)) != len(letters) or not all(_HAN.fullmatch(text[k]) for k in letters)):
            out.append(raw)
            continue
        n, cuts = len(letters), [0, *letters[1:], len(text)]
        out += [{**raw, "word": text[cuts[i]:cuts[i + 1]], "start": start + (end - start) * i / n,
                 "end": end if i == n - 1 else start + (end - start) * (i + 1) / n} for i in range(n)]
    return out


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
    """Write the existing downstream source contract from a generated ASR transcript. spend: as readings.annotate.

    A transcript whose words the aligner timed (Lang.times "aligner": Cantonese's, align.chunk_words) had them timed
    inside each chunk before the film's own words were known (vocab.py, which may cut a guess the aligner timed whole,
    by its verdict or by the free rule: 嚟拍檔 "come + partner" into 嚟|拍檔): its lines are found by its words, and
    their words timed by those words cut into characters (by_character), so a word cut out of a timed word takes its
    characters' share of the time, not the whole word's."""
    raw = (d / "transcript.json").read_bytes()
    transcript = json.loads(raw)
    cues = load_cues(d / "src.srt", lang.clean)
    cues_words = [(c, lang.tokenize(c.text)) for c in cues]
    aligned = getattr(lang, "times", None) == "aligner"  # a Lang, or a test's stand-in without it
    words = transcript.get("words", [])
    stats = inherit_timestamps(cues_words, words, by_character(words) if aligned else None)
    if trace.active():  # the transcriber's times are kept: no line is moved
        trace.note("align.offsets", stats=stats, offsets_s=[0] * len(cues))
        # Informational: words no transcript words matched, and those the aligner gave no time of their own (each has
        # times, put beside its neighbours, and no score: align.chunk_words, whose note align.chunks counts them too)
        untimed = stats["untimed_words"] + (sum(w.get("score") is None for w in words) if aligned else 0)
        trace.note("check", name="untimed.words", value=untimed, op="<=", threshold=0, **{"pass": untimed <= 0})
    if not stats["timed_words"]:
        raise ValueError("The transcription has no usable word timestamps matching its text; cannot time this learnsub.")
    aids = readings.annotate(lang, [(c.text, ws) for c, ws in cues_words], spend)
    out = [{"start": cue.start / 1000, "end": cue.end / 1000, "offset": 0, "text": cue.text,
            "words": [asdict(w) for w in words]} for cue, words in cues_words]
    # Each line from its first timed word to its last, as aligned subtitles' are, not at its segment's times: a
    # segment can start seconds before its first word and end seconds after its last.
    frames.by_words(cues, out, lambda w: w["start"] is not None and w["end"] is not None)
    if trace.active():  # informational: the longest line as published, framed by its words (its cut: sentence_cues).
        # Named apart from line.longest_s, which jobs noted until 2026-11-24 of the lines as cut, before alignment:
        # one name would compare the two measures as one (debug/score.py MEASURES).
        from .transcribe import MAX_CUE_S
        longest = max((round(line["end"] - line["start"], 3) for line in out), default=0)
        trace.note("check", name="line.published_longest_s", value=longest, op="<=", threshold=MAX_CUE_S,
                   **{"pass": longest <= MAX_CUE_S})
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
    aligners = {}  # language code -> aligner (Japanese's stream is its own), made when a section first needs it
    for sec in cfg["sections"]:
        if names and sec["name"] not in names:
            continue
        d, lang = WORK / sec["name"], section_lang(cfg, sec["name"])
        if sub_file(source(cfg, sec), "src") is None:
            asr_section(d, lang)
        else:
            from .align import align_section, make_aligner
            if lang.code not in aligners:
                aligners[lang.code] = make_aligner(lang, remote="--local" not in sys.argv)
            align_section(aligners[lang.code], d, lang, "--separate" in sys.argv)


if __name__ == "__main__":
    main()
