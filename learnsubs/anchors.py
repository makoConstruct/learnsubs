"""A translation off the audio in pieces, found by the words it shares with the source.

Broadcast captions can keep the broadcast's timing, ad breaks in, on a recording the breaks were cut from: Te Karere
2022-03-02 (TVNZ's English captions on its te reo Māori bulletin) is on its speech up to the first break, at 13:05, and
then minutes late, later after each break: +234 s from 13:13 and +445 s from 22:16, so that its captions run to 32:17
on 24:53 of audio. sync.py can't see it: its correlations search ±100 s, and against a transcript the translation's
line starts match the transcript's wherever they are, since the transcript's lines are cut at them. What can see it is
what the two texts share, the names and loanwords both write (Springboks, Molesworth, Jackson, Tūmatauenga): each of
the translation's lines that has one is shown over the source's word when the line is moved by the right shift, and by
a wrong one few are.

So the translation is cut into pieces at its gaps of GAP_S or more, and each piece after the first is moved by the
shift that most of its lines with a shared word put the word under them at (with SLACK_S), when that is clear: it holds
MIN_ANCHORS lines or more and RATIO times as many as any shift more than APART_S from it does. The shift only grows (a
broadcast's breaks are cut out of the audio, never put in), and each step is no more than the gap before its piece,
where the stretch the audio lacks was (both within TOL_S). A piece that shares too few words with the source (Japanese
and English share none) decides nothing and keeps the shift before it, which it is at least as late as. The first
piece is the base: sync.py puts the file on the audio as a whole, so the map moves each later piece by its shift less
the first's (the first's when clear, else 0: so what error the anchors share in every piece cancels), a move of less
than MIN_SHIFT_S none.

It runs twice in a job: on a transcript's evidence, against the transcript's words, before the translation's lines cut
it or support what is heard (transcribe.transcript_srt: retime_evidence), and on every supplied translation in step 2,
against the source layer's words, before it is synced to the source's line starts and paired (retime_translation): a
source made from subtitles has its words timed on the audio too, and sync.py's reach is the same for it. Each piece
after the first, moved or not, is traced (anchors.piece) with why."""
import json
import re
import unicodedata
from pathlib import Path

import numpy as np

from . import sync, trace

# A piece starts after a gap of the translation's this long. Te Karere's breaks leave gaps of 243.5 and 213.2 s; the
# corpus's in-sync translations have gaps of 63 to 95 s (Ghost in the Shell's songs, Chainsmoker Cat's, Link Click's
# opening), which decide nothing: none of their lines shares a word with the source. Any limit from 30 s to 210 s
# decides the same on every film of the corpus; a step can't be longer than the gap it is in.
GAP_S = 60.0
MIN_LETTERS = 4  # a shared word has this many letters or more: "kia", "ora", "the" name nothing
# A word in more of the translation's lines than this is no anchor: put under any of its places in the source, it
# fits many shifts. On Te Karere "Okiwa" (the reporter's name) is in 19 lines, "Parliament" in 25; a name of the day's
# news in 1 to 8. With 12 the third piece's best shift held 7 lines against 3 elsewhere, with 8, 7 against 2.
MAX_LINES = 8
SLACK_S = 1.5  # a word said this far outside its line still falls under it: loose timing (Te Papa's English ±1.5 s)
STEP_S = 0.5  # the shifts tried, this far apart
APART_S = 20.0  # another shift than the one found, for the comparison: further from it than this
TOL_S = 5.0  # a piece's shift may be this much under the one before, or over it by this more than the gap before it
# Clear, from the cases either side (tests/test_anchors.py): on Te Karere the three pieces' shifts hold 20, 12 and 7
# lines against at most 6, 2 and 2 at any other shift (with the source layer's words, fewer of them timed: 19, 7 and
# 6 against 4, 2 and 2), and He Paki Taonga's (in sync) 24 against 8: the least ratio 3.0. Its captions' windows of 15
# to 80 lines put against the other film's words (no true shift anywhere) held at most 4 lines at a shift, against 2
# elsewhere: the most ratio 2.0. Thin both ways: 5 lines against 4, a ratio of 2.5 between 2.0 and 3.0.
MIN_ANCHORS = 5
RATIO = 2.5


def fold(text: str) -> str:
    """Lower case, without accents or macrons: Pāremata and Paremata are one word."""
    return "".join(c for c in unicodedata.normalize("NFD", text.lower()) if unicodedata.category(c) != "Mn")


def tokens(text: str) -> set[str]:
    """The words of a text that can be shared with another language's: runs of letters, MIN_LETTERS or more, folded."""
    return {t for t in re.findall(r"[^\W\d_]+", fold(text)) if len(t) >= MIN_LETTERS}


def pieces(cues) -> list[list[int]]:
    """The cues ((start, end ms, text), in order of their starts) by piece: a new one after each gap of GAP_S or more
    from the latest end so far to the next line's start."""
    out, reach = [], -np.inf
    for i, (start, end, _) in enumerate(cues):
        if not out or start - reach >= GAP_S * 1000:
            out.append([])
        out[-1].append(i)
        reach = max(reach, end)
    return out


def shared_words(cues, words) -> dict[str, list]:
    """The source's words (words: (start, end s, text)) by the tokens they share with the translation's lines (cues:
    (start, end ms, text)), of a token in MAX_LINES of those lines or fewer: {token: [(start, end s)]}."""
    lines: dict[str, int] = {}
    for _, _, text in cues:
        for t in tokens(text):
            lines[t] = lines.get(t, 0) + 1
    out: dict[str, list] = {}
    for w0, w1, text in words:
        for t in tokens(text):
            if 0 < lines.get(t, 0) <= MAX_LINES:
                out.setdefault(t, []).append((w0, w1))
    return out


def _hits(cue, shared, grid) -> tuple[np.ndarray, list]:
    """Where on the grid of shifts (s) the cue, moved that much earlier, has a shared word under it (give or take
    SLACK_S), and each such word's (start, end s)."""
    start, end = cue[0] / 1000, cue[1] / 1000
    hit, found = np.zeros(len(grid), bool), []
    for t in sorted(tokens(cue[2]) & shared.keys()):
        for w0, w1 in shared[t]:
            hit |= (grid >= start - w1 - SLACK_S) & (grid <= end - w0 + SLACK_S)
            found.append((w0, w1))
    return hit, found


def piece(cues, idx, shared, lo: float, hi: float, span: float) -> dict:
    """The shift (s) between lo and hi that most of the piece's cues (indices idx) have a shared word under: "anchors",
    how many; "next", the most any shift over -span..span more than APART_S from it has; "clear"; "shift_s", the median
    of those cues' shifts, each from its midpoint to the midpoint of the word nearest it there (a line's word is
    anywhere in it: its midpoint is where it is likeliest, for lines of every length)."""
    grid = np.arange(-span, span + STEP_S / 2, STEP_S)
    count, hits = np.zeros(len(grid), int), []
    for i in idx:
        hit, found = _hits(cues[i], shared, grid)
        count += hit
        hits.append((i, hit, found))
    inside = (grid >= lo) & (grid <= hi)
    most = int(count[inside].max()) if inside.any() else 0
    at = grid[inside & (count == most)]
    best = float(np.median(at)) if most else 0.0
    other = int(count[np.abs(grid - best) > APART_S].max(initial=0))
    k = int(np.argmin(np.abs(grid - best)))
    offsets = []
    for i, hit, found in hits:
        if hit[k]:
            mid = (cues[i][0] + cues[i][1]) / 2000
            offsets.append(min((mid - (w0 + w1) / 2 for w0, w1 in found), key=lambda d: abs(d - best)))
    return {"anchors": most, "next": other, "best_s": round(best, 1),
            "shift_s": round(float(np.median(offsets)), 1) if offsets else round(best, 1),
            "clear": most >= MIN_ANCHORS and most >= RATIO * max(other, 1)}


def shifts(cues, words, audio_s: float) -> list[dict]:
    """Each piece of the translation (cues: (start, end ms, text) in order of their starts; words: the source's,
    (start, end s, text)), as piece() finds it, with "cues" (its indices), "gap_s" (the gap before it), "decided" and
    "shift_s", the shift it is at: its own when clear and MIN_SHIFT_S or more from the one before, else the one before
    (the first's: 0). The first is searched over every shift, each later one from the one before less TOL_S to it
    plus the gap and TOL_S."""
    if not cues:
        return []
    shared = shared_words(cues, words)
    span = max(audio_s, max(end for _, end, _ in cues) / 1000)
    out, before = [], 0.0
    for k, idx in enumerate(pieces(cues)):
        gap = (cues[idx[0]][0] - max(cues[i][1] for i in range(idx[0]))) / 1000 if k else 0.0
        lo, hi = (-span, span) if k == 0 else (before - TOL_S, before + gap + TOL_S)
        found = piece(cues, idx, shared, lo, hi, span)
        step = found["clear"] and abs(found["shift_s"] - before) >= (sync.MIN_SHIFT_S if k else 0)
        row = {"cues": idx, "gap_s": round(gap, 1), **found, "decided": found["clear"],
               "shift_s": found["shift_s"] if step else before, "found_s": found["shift_s"]}
        if not found["clear"]:
            row["why"] = (f"{found['anchors']} lines have a word they share with the source under them at best "
                          f"({found['best_s']:+.1f} s), fewer than {MIN_ANCHORS}" if found["anchors"] < MIN_ANCHORS
                          else f"{found['anchors']} lines have a word they share with the source under them at "
                               f"{found['best_s']:+.1f} s and {found['next']} at another shift, not {RATIO:g} times "
                               "as many")
            row["why"] += f"; it keeps the shift before it, {before:+.1f} s" if k else "; it is the base at 0"
        elif not step:
            row["why"] = (f"{found['anchors']} lines have a word they share with the source under them at "
                          f"{found['shift_s']:+.1f} s, at most {found['next']} at any shift {APART_S:g} s from it: "
                          "where the piece before is")
        else:
            row["why"] = (f"{found['anchors']} lines have a word they share with the source under them at "
                          f"{found['shift_s']:+.1f} s, at most {found['next']} at any shift {APART_S:g} s from it")
        before = row["shift_s"]
        out.append(row)
    return out


def time_map(cues, words, audio_s: float, against: str) -> "sync.TimeMap | None":
    """The map that puts the translation's pieces (cues: (start, end ms, text) of its dialogue) on the audio by their
    shifts (shifts), each less the first's (0 when it isn't clear), a move under MIN_SHIFT_S none: a segment a piece,
    from its first line's start. Each piece after the first is traced (anchors.piece: its first line where it is put
    on the audio, the piece's span in the file and on the audio, the gap before it, the shift found and taken, how
    many lines hold it and elsewhere, why). None when no piece moves. against: the source's words' kind, for the trace ("transcript", "source")."""
    cues = sorted(cues, key=lambda c: c[0])
    rows = shifts(cues, words, audio_s)
    if len(rows) < 2:
        return None
    segments = []
    for k, row in enumerate(rows):
        lag = row["shift_s"] - rows[0]["shift_s"]
        lag = lag if abs(lag) >= sync.MIN_SHIFT_S else 0.0
        first, last = cues[row["cues"][0]], max(cues[i][1] for i in row["cues"])
        if k:
            # t0, t1, text: the piece's first line, where it is put; the whole piece in the file's time and on the audio
            trace.note("anchors.piece", against=against, t0=round(first[0] - lag * 1000),
                       t1=round(first[1] - lag * 1000), text=first[2], file=[first[0], last],
                       audio=[round(first[0] - lag * 1000), round(last - lag * 1000)], lines=len(row["cues"]),
                       gap_s=row["gap_s"],
                       moved_s=round(lag, 1), found_s=row["found_s"], first_s=rows[0]["shift_s"],
                       anchors=row["anchors"], next=row["next"], decided=row["decided"], why=row["why"],
                       thresholds={"gap_s": GAP_S, "min_anchors": MIN_ANCHORS, "ratio": RATIO, "apart_s": APART_S,
                                   "max_lines": MAX_LINES, "slack_s": SLACK_S, "tol_s": TOL_S})
        start = -np.inf if k == 0 else float(first[0])
        if segments and segments[-1].lag_ms == round(lag * 1000):
            continue
        if segments:
            segments[-1].sub_to_ms = start
        segments.append(sync.Segment(start, np.inf, 1.0, round(lag * 1000)))
    if all(s.lag_ms == 0 for s in segments):
        return None
    return sync.TimeMap(segments)


def retime(srt: Path, words, audio_s, against: str) -> dict | None:
    """srt (a translation's SRT) rewritten through its time_map against the source's words (words(): (start, end s,
    text); audio_s(): the audio's length), when a piece moves: sync.rewrite's account (its sync.map traced with
    reference "words"); None, and the file untouched, otherwise. Neither is called for a file of one piece."""
    subs = sync._load(srt)
    cues = sorted((e.start, e.end, e.plaintext) for e in subs if sync._is_dialogue(e))
    if len(pieces(cues)) < 2:  # nothing to move: the words and the audio aren't read
        return None
    m = time_map(cues, words(), audio_s(), against)
    return None if m is None else sync.rewrite(srt, subs, m, "words")


def audio_seconds(wav: Path) -> float:
    """The audio's length, 0 when there is none that can be read (a translation added to a stored source has none):
    the shifts are then tried up to the translation's own end."""
    import soundfile as sf
    try:
        return float(sf.info(str(wav)).duration)
    except Exception:
        return 0.0


def retime_evidence(d: Path, res: dict, songs) -> list | None:
    """For transcribe.transcript_srt, once the transcript (`res`, transcribe_section's) is made: d/tr.srt, the
    translation that cuts its lines and supports what is heard, put on the audio by the words it shares with the
    transcript (all it heard, raw_words, whatever the translation supported). Returns the songs ((start, end) s, on the
    translation's timeline as given) moved with it, when it was moved; else None, and the file is untouched."""
    def words():
        return [(w["start"], w["end"], w["word"]) for w in res.get("raw_words", res["words"])]

    if (moved := retime(d / "tr.srt", words, lambda: audio_seconds(d / "src_full.wav"), "transcript")) is None:
        return None
    from .ingest import moved_note, moved_windows
    print(f"tr: {moved_note(moved, 'transcript')}")
    return [(a / 1000, b / 1000) for a, b in moved_windows(moved["map"], [[round(a * 1000), round(b * 1000)]
                                                                         for a, b in songs])]


def retime_translation(tr_srt: Path, aligned: Path, wav: Path) -> "sync.TimeMap | None":
    """A supplied translation (tr_srt) put on the audio by the words it shares with its source (aligned: the source's
    src_aligned.json, its words timed on the audio), before anything else reads it (job.add_translations). Returns the
    map it was moved by, for what else came from its file (signs); None when it wasn't moved."""
    def words():
        return [(w["start"], w["end"], w.get("surface", "")) for c in json.loads(aligned.read_text())["cues"]
                for w in c["words"] if w.get("start") is not None and w.get("end") is not None]

    if (moved := retime(tr_srt, words, lambda: audio_seconds(wav), "source")) is None:
        return None
    from .ingest import moved_note
    print(f"tr: {moved_note(moved, 'source words')}")
    return moved["map"]


class Then:
    """Two time maps one after the other, as signs.placed applies one (apply): a cue the first drops is dropped."""

    def __init__(self, first, second):
        self.first, self.second = first, second

    def apply(self, start_ms: float, end_ms: float):
        if (span := self.first.apply(start_ms, end_ms)) is None:
            return None
        return self.second.apply(*span)


def then(first, second):
    """first, then second (time maps, either None for none), as one: Then, or the one given, or None."""
    return Then(first, second) if first is not None and second is not None else first if second is None else second
