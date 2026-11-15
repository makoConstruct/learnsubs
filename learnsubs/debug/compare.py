"""The source bench's comparison: a run's two sources of one film, the supplied subtitles aligned to the audio and the
transcript, aligned to each other word by word (compare), and the bundle's `compare` stage of it (stage).

Both sources are src_aligned.json values, each its job directory's own (job.<n>/<variant>/src_aligned.json): what
alignment or the transcript's timing wrote, every word with its score and times, and the words the bundle's
<variant>.src.words track lists, by the same place. (The copy step 2 rebuilds from the layer,
translations/src_aligned.json, is that file without the scores and without a word the layer couldn't place in its
line's text.)

Words are compared as a sequence, by content: each word's comparison key (the language's compare_key of its core, or
of its surface: kana for Japanese, toneless pinyin for Chinese, a-z for the rest, so 今日 and きょう are one word).
Times are reported, never used to pair: a pair's dt_ms is the transcript word's start less the subtitle word's, both
on the audio's timeline (a subtitle word's times are where alignment found it, after its line's shift).

Standard library only (the language's compare_key is given with `lang`)."""
import bisect
import difflib
import math
import statistics

from .tracks import item, ms, track, word_span

KINDS = ("equal", "different", "only-written", "only-heard")
# How far a word only heard may be from a subtitle line and still be counted with it, and how far apart in time two
# words paired by position (different) may be.
MARGIN_MS = 2000
LONG_MS = 30_000  # a line longer than this (a sign) is looked at apart by nearest_line
# The bundle's word tracks the comparison refers to: <variant>.src.words
WRITTEN, HEARD = "subtitles", "transcript"


def flat(aligned: dict) -> list[tuple[int, dict]]:
    """Every word of an aligned source, in order, with its line: the place in this list is the word's id in the
    bundle's <variant>.src.words."""
    return [(i, w) for i, line in enumerate(aligned["cues"]) for w in line["words"]]


def compare(subtitles: dict, transcript: dict, lang) -> dict:
    """The two sources' words aligned (see the module's docstring).

    `pairs`, in order: {"sub": the subtitle word's place (flat) or None, "heard": the transcript word's or None,
    "kind", "line", "dt_ms"}. "equal": the same key; "different": paired by position between equal words, with another
    key (in a stretch where they differ, words are paired in order until one side runs out), and no further apart than
    MARGIN_MS when both have a start (else they are one only written and one only heard); "only-written", "only-heard":
    the rest. A word whose key is empty (punctuation alone) is in no pair. dt_ms of an equal or different pair whose
    words both have a start, else None.

    A pair's `line` is the subtitle line it is counted with: its subtitle word's; for a word only heard, the line whose
    span (as shown, after its shift) holds the word's start (its line's start, for a word without times), else the
    nearest line no further than MARGIN_MS from it, else None: heard where no subtitle line is (speech or a song the
    subtitles leave out), counted in the summary as only_heard_outside.

    `lines`: for each subtitle line, `heard_frac`, the count of each kind and `dt_ms`, the median of its equal pairs'
    (None without one). heard_frac is the share of the line's key characters matched in sequence alignment, as
    transcribe.compare measures it: all of an equal word's, and in a stretch where the two differ, the characters a
    character-level match of the stretch's keys finds. Like transcribe.compare's it has a chance baseline: unrelated
    text in the same script shares characters (kana, a-z) in order, so a line nobody said scores above 0, and short
    lines most. None for a line with no key character.

    `summary`: the count of each kind, only_heard_outside (of the only-heard), `written` and `heard` (the words each
    side had with a key), `heard_frac` over all lines, and the median and 90th percentile (nearest rank) of the equal
    pairs' |dt_ms|, `dt_abs_median_ms` and `dt_abs_p90_ms` (None without one)."""
    keys = {}

    def key(w):
        text = w.get("core") or w.get("surface") or ""
        if text not in keys:
            keys[text] = lang.compare_key(text)
        return keys[text]

    written, heard = flat(subtitles), flat(transcript)
    heard_at = [t0 for t0, _ in spans(transcript)]  # each transcript word's start, or its line's (ms)
    a = [(k, key(w)) for k, (_, w) in enumerate(written) if key(w)]
    b = [(k, key(w)) for k, (_, w) in enumerate(heard) if key(w)]
    credit = {k: 0 for k, _ in a}  # each subtitle word's key characters heard
    pairs = []

    def dt(i, j):
        s, h = written[i][1].get("start"), heard[j][1].get("start")
        return None if s is None or h is None else round((h - s) * 1000)

    def pair(i, j, kind):
        pairs.append({"sub": i, "heard": j, "kind": kind,
                      "line": written[i][0] if i is not None else None,
                      "dt_ms": dt(i, j) if i is not None and j is not None else None})

    matcher = difflib.SequenceMatcher(None, [k for _, k in a], [k for _, k in b], autojunk=False)
    for tag, i1, i2, j1, j2 in matcher.get_opcodes():
        if tag == "equal":
            for (i, k), (j, _) in zip(a[i1:i2], b[j1:j2]):
                pair(i, j, "equal")
                credit[i] = len(k)
            continue
        n = min(i2 - i1, j2 - j1)
        for (i, _), (j, _) in zip(a[i1:i1 + n], b[j1:j1 + n]):
            if (apart := dt(i, j)) is not None and abs(apart) > MARGIN_MS:
                pair(i, None, "only-written")
                pair(None, j, "only-heard")
            else:
                pair(i, j, "different")
        for i, _ in a[i1 + n:i2]:
            pair(i, None, "only-written")
        for j, _ in b[j1 + n:j2]:
            pair(None, j, "only-heard")
        # What of the stretch's written characters were heard, as transcribe.compare finds it for whole lines
        owner = [i for i, k in a[i1:i2] for _ in k]
        chars = difflib.SequenceMatcher(None, "".join(k for _, k in a[i1:i2]), "".join(k for _, k in b[j1:j2]),
                                        autojunk=False)
        for m in chars.get_matching_blocks():
            for c in range(m.a, m.a + m.size):
                credit[owner[c]] += 1

    near = nearest_line(subtitles)
    for p in pairs:
        if p["sub"] is None:
            p["line"] = near(heard_at[p["heard"]])

    count = [{kind: 0 for kind in KINDS} for _ in subtitles["cues"]]
    together = [[] for _ in subtitles["cues"]]  # each line's equal pairs' dt_ms
    for p in pairs:
        if p["line"] is not None:
            count[p["line"]][p["kind"]] += 1
            if p["kind"] == "equal" and p["dt_ms"] is not None:
                together[p["line"]].append(p["dt_ms"])
    chars, got = [0] * len(count), [0] * len(count)
    for k, text in a:
        chars[written[k][0]] += len(text)
        got[written[k][0]] += credit[k]
    lines = [{"line": i, "heard_frac": round(got[i] / chars[i], 3) if chars[i] else None, **count[i],
              "dt_ms": round(statistics.median(together[i])) if together[i] else None} for i in range(len(count))]

    chars = sum(len(k) for _, k in a)
    apart = sorted(abs(p["dt_ms"]) for p in pairs if p["kind"] == "equal" and p["dt_ms"] is not None)
    summary = {**{kind: sum(p["kind"] == kind for p in pairs) for kind in KINDS},
               "only_heard_outside": sum(p["line"] is None for p in pairs), "written": len(a), "heard": len(b),
               "heard_frac": round(sum(credit.values()) / chars, 3) if chars else None,
               "dt_abs_median_ms": round(statistics.median(apart)) if apart else None,
               "dt_abs_p90_ms": apart[math.ceil(0.9 * len(apart)) - 1] if apart else None}
    return {"pairs": pairs, "lines": lines, "summary": summary}


def nearest_line(aligned: dict):
    """A function of a time (ms) giving the line of `aligned` whose span (as shown) holds it, else the nearest one no
    further than MARGIN_MS from it, else None; of lines as near, the shortest, then the earlier (so a word said during
    a sign shown for minutes goes to the dialogue line that holds it too).

    Each call looks at the lines starting from MARGIN_MS plus the longest line's length before the time to MARGIN_MS
    after it (bisected on the sorted starts), lines longer than LONG_MS aside: those few are looked at every time, so
    one long line doesn't widen every call's look."""
    spans_ms = sorted((ms(c["start"]), ms(c["end"]), i) for i, c in enumerate(aligned["cues"]))
    starts = [a for a, _, _ in spans_ms]
    long = [x for x in spans_ms if x[1] - x[0] > LONG_MS]
    longest = max((b - a for a, b, _ in spans_ms if b - a <= LONG_MS), default=0)

    def near(t: int):
        lo = bisect.bisect_left(starts, t - MARGIN_MS - longest)
        hi = bisect.bisect_right(starts, t + MARGIN_MS)
        best = None
        for a, b, i in [*(x for x in spans_ms[lo:hi] if x[1] - x[0] <= LONG_MS), *long]:
            d = 0 if a <= t <= b else a - t if t < a else t - b
            if d <= MARGIN_MS and (best is None or (d, b - a, i) < best):
                best = (d, b - a, i)
        return None if best is None else best[2]
    return near


def checks(comparison: dict) -> list[dict]:
    """The compare stage's checks: informational (op "info", no threshold), nothing passes or fails by them."""
    s = comparison["summary"]
    return [{"name": name, "value": s[field], "op": "info", "threshold": None, "pass": True}
            for name, field in (("compare.heard_frac", "heard_frac"), ("compare.dt_p90_ms", "dt_abs_p90_ms"))]


def spans(aligned: dict) -> list[tuple[int, int]]:
    """Each word's span (ms) as the bundle's <variant>.src.words has it (tracks.word_span)."""
    return [word_span(w, line)[:2] for line in aligned["cues"] for w in line["words"]]


def stage(comparison: dict, subtitles: dict, transcript: dict) -> dict:
    """The bundle's compare stage of a comparison of these two sources: a matching of kind "compare" for each subtitle
    line with a word (rows: its words, subtitles.src.words; columns: the transcript words counted with it, those paired
    with its words and those only heard within its span or MARGIN_MS of it, in order, transcript.src.words; `equal` 1
    where the two are an equal pair; attrs: the line's numbers and its shift), the track compare.disagreements (an item
    for each pair that isn't equal, from both its words, with its kind, the text of both sides, its line (None for a
    word heard where no subtitle line is), dt_ms, the subtitle word's score and its line's shift) and the summary and
    lines in data."""
    written, heard = flat(subtitles), flat(transcript)
    at = {"sub": spans(subtitles), "heard": spans(transcript)}
    shift = [ms(line.get("offset") or 0) for line in subtitles["cues"]]
    ref = {"sub": lambda k: f"{WRITTEN}.src.words/{k}", "heard": lambda k: f"{HEARD}.src.words/{k}"}
    by_line, words_of = {}, {}
    for p in comparison["pairs"]:
        by_line.setdefault(p["line"], []).append(p)
    for k, (n, _) in enumerate(written):
        words_of.setdefault(n, []).append(k)
    matchings, items = [], []
    for numbers, cue in zip(comparison["lines"], subtitles["cues"]):
        i = numbers["line"]
        rows = words_of.get(i)
        if not rows:
            continue
        mine = by_line.get(i, [])
        cols = sorted({p["heard"] for p in mine if p["heard"] is not None})
        equal = {(p["sub"], p["heard"]) for p in mine if p["kind"] == "equal"}
        matchings.append({
            "id": f"compare.line.{i}", "kind": "compare", "t0": ms(cue["start"]), "t1": ms(cue["end"]),
            "rows": [{"ref": ref["sub"](k), "text": written[k][1].get("surface", "")} for k in rows],
            "cols": [{"ref": ref["heard"](k), "text": heard[k][1].get("surface", "")} for k in cols],
            "matrices": {"equal": [[int((r, c) in equal) for r in rows] for c in cols]},
            "attrs": {**numbers, "shift_ms": shift[i]}})
    for p in comparison["pairs"]:
        if p["kind"] == "equal":
            continue
        ends = [at[side][p[side]] for side in ("sub", "heard") if p[side] is not None]
        sub = written[p["sub"]][1] if p["sub"] is not None else {}
        said = heard[p["heard"]][1] if p["heard"] is not None else {}
        texts = {"written": sub.get("surface", "") if sub else None, "heard": said.get("surface", "") if said else None}
        items.append(item(len(items), min(a for a, _ in ends), max(b for _, b in ends),
                          " / ".join(t for t in texts.values() if t is not None),
                          {"kind": p["kind"], **texts, "line": p["line"], "dt_ms": p["dt_ms"],
                           "score": sub.get("score"), "shift_ms": None if p["line"] is None else shift[p["line"]]},
                          [ref[side](p[side]) for side in ("sub", "heard") if p[side] is not None]))
    return {"tracks": [track("compare.disagreements", "interval", items)] if items else [], "matchings": matchings,
            "data": {"summary": comparison["summary"], "lines": comparison["lines"]}}
