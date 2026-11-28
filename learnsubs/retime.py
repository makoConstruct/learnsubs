"""Each caption of a translation put on the speech it translates, where the translation runs off it by a few seconds
and by different amounts from one caption to the next.

Live captions lag the speech they caption, and by more or less as the captioner keeps up; a pre-recorded story's can
run ahead of it. Te Karere 2022-03-02 (TVNZ's English captions of its te reo Māori bulletin), once anchors.py had put
its pieces on the audio, still had its live crosses late by 3 to 6 s and Kura Moeahu's soundbite at 3:52 to 4:10 early
by 5 to 14 s. The pipeline takes a translation for one timed to within a second or so: the transcript's lines were cut
at the captions' starts mid-phrase (...I reira ka mutu taku tautoko atu ki te | hunga e porotū ana..., "...That's when
my support for the | people protesting..."), and pairing by overlap put Te Okiwa's "That's when I stopped giving them
the benefit of the doubt." (16:59.6) over Scotty's next question, "Engari Te Okiwa," ("But Te Okiwa,", 16:59.2); merged
across, 28 of its units ran over 10 s.

What tells where a caption belongs is what it says. The transcript's own sentences, cut without the translation
(sentences), are glossed into the translation's language (gloss.gloss_srt: one more pass of the gloss model, under its
cache), and the captions are aligned with those lines in order (beads): a group of one to MAX_GROUP captions with a group
of one to MAX_GROUP lines, by the words they share (tokens: folded, cut to STEM letters; Chinese and kana by pairs, Thai,
Lao, Khmer and Burmese by their ICU words, Indic words whole with their vowel signs; a word in more than STOP_SHARE
of the captions counting for nothing, a rarer one for more), less a cost for each line in a group past one and for
groups of unlike lengths; a caption or a line may go unmatched. A matched group's captions are laid over its lines,
first start to first start and last end to last end, and each caption measured by where its start falls
(measurements).

One group's measure says little: two translations of one speech share few words, and in different order. So a caption
moves only where its neighbours agree (offsets): the weighted median of the measures of the WINDOW captions measured
before and after it, of MIN_GROUPS groups or more, is DEAD_S or more off, with SIGN of their weight on that side; and only
in a stretch where such windows are common, GATE of the measured captions within NEAR_S. A caption that moves takes its
own measure, or, where that is more than AGREE_S from its window's, what its neighbours take; a moved run is carried on
over the measured captions next to it that carry its trend on; a caption no group measured takes what the captions
either side of it take, in proportion to where it is; every other caption stays. Moves are bounded by REACH_S, which
is also as far as a group may be from its lines. A caption keeps its length, unless the next one was moved further
back: it then ends where that one starts (MIN_SHOWN_S of it at least, the next pushed on past that).

A translation in sync decides nothing: on the 14 transcript-source films of the corpus whose translations are on the
speech (their glosses standing in for this one's: see the thresholds' comments), no stretch opens. Each stretch moved is
traced (retime.stretch), and a translation that decides nothing for want of a gloss is noted why (retime.skipped).

It runs twice in a job, as anchors.py does: in step 1 on the transcript's evidence, after anchors.py and before its lines
cut the transcript or support what is heard (transcribe.transcript_srt: retime_evidence), which glosses; and in step 2
on the supplied translation of that transcript, after anchors.py and before it is synced to the source's line starts
and paired (job.add_translations: retime_translation), against the same gloss, which step 1 left in the job's
directory. A translation of supplied source subtitles isn't re-timed: their lines are the authors', not cut at the
translation's, so syncing to their starts (sync.py) isn't circular, and no film of the corpus has a translation off its
subtitles by caption."""
import asyncio
import json
import math
import re
import unicodedata
from collections import Counter
from pathlib import Path

import numpy as np

from . import trace

# Tokens: a word of this many letters or more, folded (no case, accents or macrons) and cut to STEM letters, so that
# "protest", "protesters" and "protesting" are one; runs of Chinese characters and kana by their pairs; numbers of two
# digits or more. Shorter words are mostly the language's grammar ("the", "and", "was"), which every line has.
MIN_LETTERS, STEM = 4, 5
# A token in more than this share of the captions names no place ("that", "they", "this"): weight 0. A rarer one
# weighs log(captions / captions with it).
STOP_SHARE = 0.08
MAX_GROUP = 3  # captions, and lines, in one group
GROUP_COST = 1.0  # for each caption or line in a group past the first of each
LENGTH_COST = 2.0  # times |letters of the captions - letters of the lines| / both
MIN_SHARED = 2.0  # a group shares this much weight or more, else its captions and lines go unmatched
# A group's captions start within this of its lines; a move is no more. Kura Moeahu's soundbite, the furthest any
# caption was found off on Te Karere, is 14.3 s early at 4:07.1 ("They didn't come to see me face to face as per Māori
# custom.", glossed "They will not come to see me face to face" at 4:21.4).
REACH_S = 20.0
WINDOW = 4  # measured captions either side in a caption's window, within WINDOW_S
WINDOW_S = 40.0
MIN_GROUPS = 5  # of different groups in a window, or it says nothing
GROUP_WEIGHT = 20.0  # a group's weight in a window is what its captions and lines share, up to this, split among its captions
# The thresholds, from the cases either side (tests/test_retime.py; work/retime in the worktree of 2026-11-28, which
# may not last). Te Karere's captions (the stored run's, and the deployed job's) were measured against a stand-in gloss:
# the transcript's sentences (sentences) glossed by the job's own gloss of its lines, each sentence given the glossed
# lines whose middle is in it. The 14 films in sync were measured the same way.
# DEAD_S: a window's median past it moves. On the films in sync at most 8 of a film's 10 to 392 measured captions have
# a window past 1.5 s (Link Click E03, at a chant said four times, "Longyang, Longyang! Dominate the ball!", whose
# captions were aligned with another time it is said); on Te Karere 103 of 260 (134 of 268 on the deployed job's
# transcript). Alone it can't tell them apart: such windows on the films in sync have up to all their weight on one side
# (SIGN 0.74 to 1.00 on the five that have any).
DEAD_S = 1.5
SIGN = 0.6  # of a window's weight on its median's side of 0, where a stretch is open (GATE)
# GATE, which decides: the share of the measured captions within NEAR_S whose windows are past DEAD_S. On the films in
# sync it is at most 0.15 anywhere (Link Click E03 again, and He Paki Taonga, whose 39 measured captions make two
# windows a large share; 0.07 or less on the other 12); on Te Karere it is 0.3 or more around 73% of its measured
# captions, its median 0.39 (the deployed job's: 82%, 0.52). Thin one way only: a translation off by caption for less
# than a minute or so, among captions in sync, opens nothing.
GATE, NEAR_S = 0.3, 120.0
AGREE_S = 5.0  # a moved caption's own measure this far from its window's isn't taken: its neighbours' is
MIN_SHOWN_S = 0.8  # a caption cut short by the next one moved back over it still shows this long
# A move under this is none: what a caption gets between one that moves and one that stays, or by its place in its
# group, when it is that near; captions in sync are off their speech by as much (Te Papa's English by up to 1.5 s).
MIN_MOVE_S = 0.5


def fold(text: str) -> str:
    return "".join(c for c in unicodedata.normalize("NFD", text.lower()) if unicodedata.category(c) != "Mn")


# Scripts cut otherwise than at spaces. EAST, Chinese characters and kana: by pairs, most Chinese words being two
# characters. UNSPACED, Thai, Lao, Khmer and Burmese, written without spaces between words: into words by ICU (as
# text.tokenize_tr cuts them), before folding (ICU cuts folded Thai into nonsense), each a token whole when it has
# MIN_UNSPACED base letters or more: their content words are short (หน้า "front", วาน "yesterday" have 3 and 2), and
# STOP_SHARE takes their particles. On 12 Thai news sentences written two ways (a hand-made check, 2026-11-28; no film
# of the corpus has a translation in these scripts, so no threshold here was tried on real captions), words of 2 letters
# or more matched every sentence with its other way (shared weight 9.9 to 12.4 a pair, the best wrong pair 3.9), of 4 or
# more only 11 of 12; character pairs matched too but gave 25 tokens a line, a weight past GROUP_WEIGHT and wrong pairs
# up to 11.7. ICU cuts Lao and Khmer less consistently than Thai (ມື້ວານນີ້ "yesterday" whole in one line, ມື້ວານ in
# another), so they match less. INDIC, the scripts of India and Sri Lanka, keep their words whole: a word is taken with
# its vowel signs (spacing marks, Mc, at which the word pattern alone cut it: संसद "parliament" and पुलिस "police" were
# lost, a Hindi line of 8 words gave no token) and counted by its base letters, MIN_INDIC or more, under which are its
# particles (की, के, को "of, to").
EAST = "぀-ヿ㐀-鿿豈-﫿"
UNSPACED = "฀-໿က-႟ក-៿᧠-᧿ꧠ-꧿ꩠ-ꩿ"
INDIC = "ऀ-෿"
MIN_UNSPACED, MIN_INDIC = 2, 3


def _words(text: str) -> list[str]:
    """Runs of letters, digits and the marks that go with them (any combining mark: Thai, Indic and Burmese vowel signs
    are marks, some of them spacing), unfolded."""
    out, word = [], []
    for ch in text:
        if (ch.isalnum() and ch != "_") or (word and unicodedata.category(ch).startswith("M")):
            word.append(ch)
        elif word:
            out.append("".join(word))
            word = []
    if word:
        out.append("".join(word))
    return out


def _base(word: str) -> str:
    """A word folded (no case or accents) and without its marks, spacing ones too: what is counted and compared."""
    return "".join(c for c in unicodedata.normalize("NFD", word.lower()) if not unicodedata.category(c).startswith("M"))


def _icu_words(run: str) -> list[str]:
    from icu4py.breakers import WordBreaker  # as text._icu_words; in the pipeline's image
    return [w for w in WordBreaker(run, "th") if any(c.isalnum() for c in w)]  # ICU cuts by script, whatever language


def tokens(text: str) -> list[str]:
    """The tokens of a line (a caption or a gloss), in order: its words of MIN_LETTERS or more, folded, cut to STEM; its
    runs of Chinese characters and kana by their pairs; its Thai, Lao, Khmer and Burmese words (cut by ICU) whole, of
    MIN_UNSPACED letters or more; its Indic words of MIN_INDIC base letters or more, cut to STEM; its numbers of two
    digits or more; markup and line breaks aside."""
    text = re.sub(r"\{[^}]*\}|<[^>]*>", " ", text).replace("\\N", " ")
    out = []
    for raw in _words(text):
        if re.search(f"[{UNSPACED}]", raw):
            for word in _icu_words(raw):
                w = _base(word)
                if re.search(f"[{UNSPACED}]", word):
                    out += [w] if len(w) >= MIN_UNSPACED else []
                else:
                    out += _token(w)
            continue
        out += _token(_base(raw), MIN_INDIC if re.search(f"[{INDIC}]", raw) else MIN_LETTERS)
    return out


def _token(w: str, least: int = MIN_LETTERS) -> list[str]:
    """A folded word's tokens: Chinese characters and kana by pairs, a number of two digits or more, a word of `least`
    letters or more cut to STEM."""
    if re.search(f"[{EAST}]", w):
        return [run[i:i + 2] for run in re.findall(f"[{EAST}]+", w) for i in range(len(run) - 1)]
    if w.isdigit():
        return [w] if len(w) >= 2 else []
    return [w[:STEM]] if len(w) >= least else []


def weights(cues) -> dict[str, float]:
    """Each token's weight, by how many of the captions (start s, end s, text) hold it."""
    held = Counter(t for _, _, text in cues for t in set(tokens(text)))
    return {t: 0.0 if n > STOP_SHARE * len(cues) else math.log(len(cues) / n) for t, n in held.items()}


def beads(cues, lines) -> list[tuple[list[int], list[int], float]]:
    """The captions (start s, end s, text) aligned in order with the gloss's lines (the same): (captions, lines, the
    weight they share), the groups that maximise what is shared less GROUP_COST and LENGTH_COST, a group's captions
    starting within REACH_S of its lines; the rest go unmatched."""
    wt = weights(cues)
    ct = [Counter(tokens(t)) for _, _, t in cues]
    gt = [Counter(tokens(t)) for _, _, t in lines]
    cl, gl = [len(t) for _, _, t in cues], [len(t) for _, _, t in lines]
    n, m = len(cues), len(lines)
    score = np.full((n + 1, m + 1), -np.inf)
    score[0, 0] = 0.0
    back = {}
    gstart = np.array([a for a, _, _ in lines])
    for i in range(n + 1):
        if i < n:  # the lines a group of caption i may start at
            lo = int(np.searchsorted(gstart, cues[i][0] - REACH_S))
            hi = int(np.searchsorted(gstart, cues[i][0] + REACH_S, side="right"))
        for j in range(m + 1):
            s = score[i, j]
            if s == -np.inf:
                continue
            for a, b in ((1, 0), (0, 1)):  # a caption, or a line, unmatched
                if i + a <= n and j + b <= m and s > score[i + a, j + b]:
                    score[i + a, j + b] = s
                    back[(i + a, j + b)] = (i, j, 0.0)
            if i >= n or not lo <= j < hi:
                continue
            said = Counter()
            for a in range(1, min(MAX_GROUP, n - i) + 1):
                said += ct[i + a - 1]
                heard = Counter()
                for b in range(1, min(MAX_GROUP, m - j) + 1):
                    heard += gt[j + b - 1]
                    shared = sum(wt.get(t, 0.0) * min(k, heard[t]) for t, k in said.items() if t in heard)
                    if shared < MIN_SHARED:
                        continue
                    la, lb = sum(cl[i:i + a]), sum(gl[j:j + b])
                    v = s + shared - GROUP_COST * (a + b - 2) - LENGTH_COST * abs(la - lb) / max(la + lb, 1)
                    if v > score[i + a, j + b]:
                        score[i + a, j + b] = v
                        back[(i + a, j + b)] = (i, j, shared)
    out, (i, j) = [], (n, m)
    while (i, j) != (0, 0):
        pi, pj, shared = back[(i, j)]
        if i > pi and j > pj:
            out.append((list(range(pi, i)), list(range(pj, j)), shared))
        i, j = pi, pj
    return out[::-1]


def measurements(cues, lines, groups) -> dict[int, tuple[float, float, int]]:
    """{caption: (how far its start is after where its group puts it, s; its weight in a window; its group)}: a group's
    captions, from the first's start to the last's end, laid over its lines from the first's start to the last's end,
    each where its start falls in proportion. A group's first caption is measured start to start; live captions shown
    slower than the speech they caption are measured later the further into their group they are (Te Karere's "But when
    mana whenua Ngāti Toa, Taranaki Whānui, and Te Āti Awa" | "asked the protesters to leave their territory," over
    10.2 s, glossed in 5.4 s: +2.1 and +4.8 s)."""
    out = {}
    for k, (cs, gs, shared) in enumerate(groups):
        c0, c1 = cues[cs[0]][0], cues[cs[-1]][1]
        g0, g1 = lines[gs[0]][0], lines[gs[-1]][1]
        for c in cs:
            at = g0 + (cues[c][0] - c0) / (c1 - c0) * (g1 - g0) if c1 > c0 else g0
            out[c] = (cues[c][0] - at, min(shared, GROUP_WEIGHT) / len(cs), k)
    return out


def _wmedian(values, weights) -> float:
    order = np.argsort(values)
    v, w = np.asarray(values, float)[order], np.asarray(weights, float)[order]
    c = np.cumsum(w)
    return float(v[np.searchsorted(c, c[-1] / 2)])


def offsets(cues, lines) -> tuple[np.ndarray, dict]:
    """How far each caption (start s, end s, text; in order) is to move back (s; forward when negative) onto the
    speech the gloss's lines (the same) are timed on, and what decided it: {"groups", "rows": each measured caption's
    {cue, own, window, sign, open, moved}}."""
    groups = beads(cues, lines)
    measured = measurements(cues, lines, groups)
    rows = [{"cue": c, "own": own, "weight": w, "group": g} for c, (own, w, g) in sorted(measured.items())]
    mid = lambda c: (cues[c][0] + cues[c][1]) / 2
    for k, r in enumerate(rows):
        win = [q for q in rows[max(0, k - WINDOW):k + WINDOW + 1] if abs(mid(q["cue"]) - mid(r["cue"])) <= WINDOW_S]
        vals, ws = np.array([q["own"] for q in win]), np.array([q["weight"] for q in win])
        s = _wmedian(vals, ws)
        r["window"] = s
        r["sign"] = float(ws[np.sign(vals) == np.sign(s)].sum() / ws.sum()) if s else 0.0
        r["past"] = len({q["group"] for q in win}) >= MIN_GROUPS and abs(s) >= DEAD_S
    times = np.array([mid(r["cue"]) for r in rows])
    past = np.array([r["past"] for r in rows])
    for r in rows:
        near = np.abs(times - mid(r["cue"])) <= NEAR_S
        r["open"] = float(past[near].mean()) if near.any() else 0.0
        r["moved"] = r["open"] >= GATE and r["past"] and r["sign"] >= SIGN
        # moved: its own measure, or (None) its neighbours'; a caption whose window isn't past DEAD_S stays (0)
        r["off"] = ((r["own"] if abs(r["own"] - r["window"]) <= AGREE_S else None) if r["moved"]
                    else 0.0 if not r["past"] or r["open"] < GATE else None)
    for k, r in enumerate(rows):  # a moved run carried on over the captions that carry its trend on
        if not r["moved"] or r["off"] is None:
            continue
        for step in (-1, 1):
            j = k + step
            while 0 <= j < len(rows) and not rows[j]["moved"] and rows[j]["open"] >= GATE:
                q, e = rows[j], rows[j - step]
                if not (np.sign(q["own"]) == np.sign(e["own"]) and abs(q["own"]) >= DEAD_S
                        and abs(q["own"] - e["own"]) <= AGREE_S):
                    break
                q.update(moved=True, off=q["own"], carried=True)
                j += step
    off = np.full(len(cues), np.nan)
    for r in rows:
        if r["off"] is not None:
            off[r["cue"]] = r["off"]
    mids = np.array([mid(c) for c in range(len(cues))])
    known = np.flatnonzero(~np.isnan(off))
    known = known[np.argsort(mids[known], kind="stable")]  # a caption inside a longer one has its middle before it
    out = np.interp(mids, mids[known], off[known]) if len(known) else np.zeros(len(cues))
    out[np.abs(out) < MIN_MOVE_S] = 0.0
    return np.clip(out, -REACH_S, REACH_S), {"groups": groups, "rows": rows}


def placed(cues, off) -> tuple[list[tuple[float, float]], int]:
    """Each caption's (start, end) s moved back by its offset, its length and the order kept: where one of two
    captions in a row moved and the second now starts inside the first, the first ends where the second starts,
    MIN_SHOWN_S of it at least (the second pushed on past that). Captions that overlap in the file and didn't move
    are left as they are. Returns the spans and how many were cut short."""
    spans, short = [], 0
    for k, ((a, b, _), d) in enumerate(zip(cues, off)):
        start = a - d
        if spans and (d or off[k - 1]):
            p0, p1 = spans[-1]
            start = max(start, p0 + min(MIN_SHOWN_S, p1 - p0))
            if p1 > start:
                spans[-1] = (p0, start)
                short += 1
        spans.append((start, start + (b - a)))
    return spans, short


class CueMap:
    """A translation's file time to the audio's, by its captions' offsets (offsets, at their starts): a caption of the
    file goes where placed() put it, any other time (a sign, a song window) by the offset at it, as the captions either
    side of it are moved, in proportion. apply and window as sync.TimeMap's (anchors.then chains them)."""

    def __init__(self, cues, off, spans):
        self.starts = np.array([a * 1000 for a, _, _ in cues])
        self.off = np.asarray(off, float) * 1000
        self.at = {(round(a * 1000), round(b * 1000)): (round(s * 1000), round(e * 1000))
                   for (a, b, _), (s, e) in zip(cues, spans)}

    def shift(self, ms: float) -> float:
        return float(np.interp(ms, self.starts, self.off)) if len(self.starts) else 0.0

    def apply(self, start_ms: float, end_ms: float, index=None):
        if (span := self.at.get((round(start_ms), round(end_ms)))) is not None:
            return span
        d = self.shift(start_ms)
        return max(0, round(start_ms - d)), round(end_ms - d)

    def window(self, start_ms: float, end_ms: float):
        a, b = round(start_ms - self.shift(start_ms)), round(end_ms - self.shift(end_ms))
        return None if b <= 0 else (max(0, a), max(a, b))

    def windows(self, windows) -> list[list[int]]:
        """Song windows ([start, end] ms) where they are once moved (ingest.moved_windows' for this map)."""
        return sorted(list(w) for start, end in windows if (w := self.window(start, end)))


def stretches(cues, off, spans, info, against: str) -> list[dict]:
    """The runs of captions moved one way, each traced (retime.stretch): its first caption where it now is (t0, t1),
    its span in the file and on the audio, how many captions and how many measured, the least, median and most move,
    and why."""
    rows = {r["cue"]: r for r in info["rows"]}
    out, i = [], 0
    while i < len(cues):
        if off[i] == 0:
            i += 1
            continue
        j = i
        while j + 1 < len(cues) and off[j + 1] != 0 and np.sign(off[j + 1]) == np.sign(off[i]):
            j += 1
        moves = off[i:j + 1]
        measured = [rows[c] for c in range(i, j + 1) if c in rows and rows[c]["moved"]]
        row = {"t0": round(spans[i][0] * 1000), "t1": round(spans[i][1] * 1000), "text": cues[i][2],
               "file": [round(cues[i][0] * 1000), round(cues[j][1] * 1000)],
               "audio": [round(spans[i][0] * 1000), round(spans[j][1] * 1000)], "lines": j - i + 1,
               "measured": len(measured), "carried": sum(bool(r.get("carried")) for r in measured),
               "moved_s": {"least": round(float(moves[np.argmin(np.abs(moves))]), 1),
                           "median": round(float(np.median(moves)), 1),
                           "most": round(float(moves[np.argmax(np.abs(moves))]), 1)},
               "each_s": [round(float(d), 1) for d in moves]}
        row["why"] = (f"{len(measured)} of its {j - i + 1} lines, aligned with the gloss of the {against}'s sentences by "
                      f"the words they share, are {'late' if moves[0] > 0 else 'early'} by {abs(row['moved_s']['median']):.1f} s "
                      f"(median), as their neighbours are: moved {'back' if moves[0] > 0 else 'on'}; the others in "
                      "proportion to where they are between them")
        trace.note("retime.stretch", against=against, **row,
                   thresholds={"dead_s": DEAD_S, "sign": SIGN, "gate": GATE, "near_s": NEAR_S, "window": WINDOW,
                               "min_groups": MIN_GROUPS, "agree_s": AGREE_S, "reach_s": REACH_S})
        out.append(row)
        i = j + 1
    return out


def retime(srt: Path, lines, against: str) -> CueMap | None:
    """srt (a translation's SRT) rewritten with each dialogue caption moved by its offset against the gloss's `lines`
    ((start s, end s, text)), when one moves: the map it was moved by (CueMap). None, and the file untouched,
    otherwise."""
    import pysubs2
    from .sync import _is_dialogue, _load
    subs = _load(srt)
    said = sorted((e for e in subs if _is_dialogue(e)), key=lambda e: e.start)
    cues = [(e.start / 1000, e.end / 1000, e.plaintext) for e in said]
    if len(cues) < 2 or not lines:
        return None
    off, info = offsets(cues, sorted(lines))
    if not np.any(off):
        return None
    spans, short = placed(cues, off)
    found = stretches(cues, off, spans, info, against)
    for e, (start, end) in zip(said, spans):
        e.start, e.end = round(start * 1000), round(end * 1000)
    subs.sort()
    subs.save(str(srt), format_="srt")
    moved = int(np.count_nonzero(off))
    print(f"tr: {moved} of {len(cues)} lines re-timed onto the {against}'s speech by its gloss, in {len(found)} "
          f"stretches (median {np.median(off[off != 0]):+.1f} s){f', {short} cut short' if short else ''}", flush=True)
    return CueMap(cues, off, spans)


def gloss_lines(path: Path) -> list[tuple[float, float, str]]:
    """The lines of a gloss.srt: (start s, end s, text)."""
    import pysubs2
    return [(e.start / 1000, e.end / 1000, e.plaintext) for e in pysubs2.load(str(path)) if e.plaintext.strip()]


DIR = "retime"  # in the job's directory: src.srt, the transcript's sentences, and gloss.srt, their gloss


ENDS = re.compile(r"(?<=[.?!。！？…])\s*(?=[^\s.?!。！？…\"'”’)\]])")  # a sentence's end inside a line


def sentences(res, lang) -> list[tuple[float, float, str]]:
    """The transcript's lines (transcribe_section's `res`) as transcribe.transcript_lines cuts them without a
    translation, at its pauses and, in a long one, its sentences; then each at every sentence it ends inside it, by its
    words' times (those centred in it, by their letters). Under 7 s a line isn't cut at its sentences, and two speakers
    are one line where nothing parts them: Te Karere's "...i waho i te Whare Pāremata. Engari, te Te Okiwa, ko ētahi-"
    ("...outside Parliament House. But, Te Okiwa, some-", 16:53.7 to 17:00.5), whose captions' group then measured Te
    Okiwa's question from the start of the answer before it, 10.8 s off. Its notes aren't the job's, and aren't kept."""
    from .transcribe import _letters, transcript_lines
    with trace.silenced():
        lines = transcript_lines(res, lang)
    words = res["words"]
    out = []
    for a, b, text in lines:
        pieces = [p for p in ENDS.split(text) if p.strip()]
        ws = [w for w in words if a <= (w["start"] + w["end"]) / 2 < b]
        if len(pieces) < 2 or len(ws) < 2:
            out.append((a, b, text))
            continue
        before, n, cut = [], 0, []  # the letters before each word; each piece's first word
        for w in ws:
            before.append(n)
            n += _letters(w["word"])
        letters = 0
        for p in pieces[:-1]:
            letters += _letters(p)
            cut.append(next((k for k, x in enumerate(before) if x >= letters - 0.5), len(ws)))
        bounds = [0, *cut, len(ws)]
        if any(j <= i for i, j in zip(bounds, bounds[1:])):  # a piece no word was found for: the line as it is
            out.append((a, b, text))
            continue
        for k, p in enumerate(pieces):
            i, j = bounds[k], bounds[k + 1]
            start = a if k == 0 else ws[i]["start"]
            end = b if k == len(pieces) - 1 else ws[j - 1]["end"]
            out.append((start, end, p.strip()))
    return out


def glossed(d: Path, res, lang, tr_language: str, spend=lambda usd: None) -> list | None:
    """The transcript's sentences (sentences) glossed into `tr_language` (gloss.gloss_srt, in d/DIR: one pass of the
    gloss model, under its cache), as lines (start s, end s, text); None when the gloss can't be asked in that language,
    or is of the transcript's own (noted, retime.skipped). Raises what the gloss raises."""
    import pysubs2
    from . import langs
    from .gloss import gloss_srt
    why = None
    if not tr_language or tr_language == lang.code:
        why = f"the translation is in {tr_language or 'no language given'}, which a gloss isn't asked in"
    else:
        try:
            langs.translation(tr_language)
        except Exception as e:
            why = f"no gloss is asked in {tr_language}: {e}"
    if why:
        trace.note("retime.skipped", why=why)
        return None
    lines = sentences(res, lang)
    if not lines:
        trace.note("retime.skipped", why="the transcript has no lines to gloss")
        return None
    out = d / DIR
    out.mkdir(exist_ok=True)
    subs = pysubs2.SSAFile()
    for a, b, text in lines:
        subs.append(pysubs2.SSAEvent(start=round(a * 1000), end=round(b * 1000), text=text))
    subs.save(str(out / "src.srt"))
    asyncio.run(gloss_srt(out, lang, target=tr_language, spend=spend))
    return gloss_lines(out / "gloss.srt")


def retime_evidence(d: Path, res, lang, tr_language: str, songs, spend=lambda usd: None) -> list | None:
    """For transcribe.transcript_srt, once the transcript (`res`) is made and anchors.py has put d/tr.srt's pieces on
    the audio: d/tr.srt, the translation that cuts its lines and supports what is heard, re-timed caption by caption
    against the gloss of the transcript's sentences (glossed, paid). Returns the songs ((start, end) s, on the
    translation's timeline as given) moved with it, when it was moved; else None, and the file is untouched."""
    from .credentials import Offline
    try:
        lines = glossed(d, res, lang, tr_language, spend)
    except Offline:  # the debugger's replay without this gloss in its cache fails its stage, as for any request
        raise
    except Exception as e:  # a gloss that fails leaves the captions where they are: the transcript is made as before
        print(f"tr: not re-timed by caption, the gloss of the transcript's sentences failed: {type(e).__name__}: {e}",
              flush=True)
        trace.note("retime.skipped", why=f"the gloss of the transcript's sentences failed: {type(e).__name__}: {e}")
        return None
    if not lines or (moved := retime(d / "tr.srt", lines, "transcript")) is None:
        return None
    return [(a / 1000, b / 1000) for a, b in moved.windows([[round(a * 1000), round(b * 1000)] for a, b in songs])]


def retime_translation(tr_srt: Path, d: Path) -> CueMap | None:
    """A supplied translation of a transcript (tr_srt), once anchors.py has put its pieces on the audio, re-timed
    caption by caption against the gloss step 1 made of the transcript's sentences (d/DIR/gloss.srt), before it is synced
    to the source's line starts and paired (job.add_translations). The map it was moved by, for what else came from its
    file (signs); None when it wasn't moved, or there is no such gloss: a source of subtitles, or a translation added to
    a stored transcript (noted, retime.skipped)."""
    path = d / DIR / "gloss.srt"
    if not path.exists():
        if (d / DIR).exists() or (d / "transcript.json").exists():
            trace.note("retime.skipped", why="no gloss of the transcript's sentences in this job's directory")
        return None
    return retime(tr_srt, gloss_lines(path), "source")
