"""The source bench's comparison: a run's two sources of one film, the supplied subtitles aligned to the audio and the
transcript, aligned to each other word by word (compare), and the bundle's `compare` stage of it (stage).

Both sources are src_aligned.json values, each its job directory's own (job.<n>/<variant>/src_aligned.json): what
alignment or the transcript's timing wrote, every word with its score and times, and the words the bundle's
<variant>.src.words track lists, by the same place. (The copy step 2 rebuilds from the layer,
translations/src_aligned.json, is that file without the scores and without a word the layer couldn't place in its
line's text.)

Words are compared as a sequence, by their sound, and each difference is told for what it is: the comparison's kinds.
A word's facts are the language's (Lang.compare_words: for Japanese its sound is the reading its own line's
tokenisation gave it, its written form has full and half width and kanji numerals as one, its loose sound drops how its
end was delivered, its lemma names the word, and it is vocal when it is a sound a voice makes; for Cantonese its sound
is its toneless Jyutping, its sentence-final particles' own characters, its loose sound those particles' syllables
without tone, its lemma its characters in simplified form with the conventions' spellings as one, and its stem the
sound and lemma of the word without its particles: yue.compare_words); a language written
with spaces, which has none, gets spaced.py's (its compare_key without the marks inside a word; its numbers and
abbreviations as said; stutters, false starts and its own rules, Korean particles and Hebrew vowel letters, out of its
loose sound; its sounds a voice makes; and a word in digits' numeral, which makes 4-м and четвёртом one number).

- equal: one word, or one run of words cut differently (今月|金 written, 今月金 heard: "split"): written alike (３ and 3,
  １ and 一), or alike in sound and the same word in another script (後 and あと, 臭い and 匂い: "script"); or one word
  each side alone that the two put in another order (вы бы written, бы вы heard: "moved").
- spelling: the same word said with a vowel held or cut, or a small っ or ー at its end (なあ and な, だろ and だろう,
  ホント and 本当); in a spaced language, as its loose sound or numeral has it; with "moved", one such word each side
  alone that the two put in another order (-Mum. against Mom. said earlier, in a line of two speakers).
- sound: a vocal sound (a cry, a laugh, a grunt) on one side only, or on both spelled differently.
- different, only-written, only-heard: the disagreements. different includes a homophone: alike in sound, other words
  (要度 and 洋度, わ and は; Cantonese 牙 "tooth" and 芽 "sprout", alike without tone: "homophone").

In a language whose words name their sentence-final particles (Cantonese), a pair that differs only in them, or a word
alone that is particles alone, is noted "particle" (PARTICLE): a particle written for another tone is spelling (喇 and
啦, laa3 and laa1: a recogniser writes no tone), another particle different (㗎 and 嘅), one dropped or added only
written or only heard, so they are counted apart from the words (the summary's notes, the scorecard's particles).

A stretch where the sequences differ is first cut into runs of up to GROUP words a side whose written forms, sounds or
loose sounds, joined, are alike (the most characters so matched); the words left between them are paired by time (the
pairs whose spans overlap most, or come within NEAR_MS of each other, none crossing another), not by place, and a word
with no partner is on one side only. A lone word the sequences align with one of the same sound more than MARGIN_MS
from it (another of a short word, at another place) is such a stretch too; a run of such words is equal however far
apart, its dt saying how far. Last, a word only written and one only heard, equal or of one spelling, within NEAR_MS
or counted with one subtitle line and within MARGIN_MS, are one pair ("moved"). Times are reported as dt_ms: the transcript word's start less the subtitle word's, both on the audio's
timeline (a subtitle word's times are where alignment found it, after its line's shift).

Standard library and spaced.py only (the language's facts are given with `lang`)."""
import bisect
import difflib
import math
import statistics

from . import spaced
from .tracks import item, ms, track, word_span

KINDS = ("equal", "spelling", "sound", "different", "only-written", "only-heard")
DISAGREEMENTS = ("different", "only-written", "only-heard")
STRICT = ("equal", "different", "only-written", "only-heard")  # the kinds by surface keys and place (strict)
NOTES = ("split", "script", "homophone", "moved")
# A pair that differs only in its sentence-final particles, or a word alone that is particles alone, of a language
# whose words name their particles apart (their facts' `stem`: Cantonese). Counted in the summary's notes only for such
# a language, so the summary of another is as it was.
PARTICLE = "particle"
# How far a word only heard may be from a subtitle line and still be counted with it, and how far apart in time two
# words may start and still be one run (or, in the strict count, a pair by place).
MARGIN_MS = 2000
NEAR_MS = 300  # words left in a stretch that differs are paired when their spans overlap or are no further apart
GROUP = 4  # the most words of a side one run of a stretch may join
LONG_MS = 30_000  # a line longer than this (a sign) is looked at apart by nearest_line
MAX_CELLS = 40_000  # a stretch of more words a side by the other's than this is paired by time alone
# The bundle's word tracks the comparison refers to: <variant>.src.words
WRITTEN, HEARD = "subtitles", "transcript"


def flat(aligned: dict) -> list[tuple[int, dict]]:
    """Every word of an aligned source, in order, with its line: the place in this list is the word's id in the
    bundle's <variant>.src.words."""
    return [(i, w) for i, line in enumerate(aligned["cues"]) for w in line["words"]]


def facts(aligned: dict, lang) -> list[dict]:
    """Each word's facts (flat order), the language's (Lang.compare_words, given each line's text and words) or, for a
    language written with spaces that has none, spaced.compare_words's (its compare_key, without the marks inside a
    word, as written form; numbers and abbreviations as said as sound; stutters, and its own rules, out of its loose
    sound; its sounds a voice makes as vocal; a word in digits' numeral). A word whose sound is empty is compared as
    its written form; one with neither (punctuation alone) isn't compared."""
    out, seen = [], {}
    words_of = lang.compare_words or (lambda text, words: spaced.compare_words(lang, text, words))
    for line in aligned["cues"]:
        texts = [w.get("core") or w.get("surface") or "" for w in line["words"]]
        at = (line.get("text") or "", tuple((t, w.get("surface") or "", w.get("reading") or "")
                                           for t, w in zip(texts, line["words"])))
        if at not in seen:
            seen[at] = words_of(at[0], line["words"])
        for f in seen[at]:
            out.append({**f, "sound": f["sound"] or f["written"], "loose": f["loose"] or f["sound"] or f["written"]})
    return out


def compare(subtitles: dict, transcript: dict, lang, sung=()) -> dict:
    """The two sources' words aligned (see the module's docstring). `sung`: the subtitle lines that are a song's lyrics
    (tracks.sung of their text as shown), whose pairs are counted apart in the summary.

    `pairs`, in order: {"sub": the subtitle word's place (flat) or None, "heard": the transcript word's or None,
    "kind" (KINDS), "line", "dt_ms"}, with "notes" (NOTES) when it has any, and "group" (a number shared by the pairs of
    one run of words cut differently, its notes saying "split"). Every word with a sound or written form is in one pair
    exactly: a run of words cut differently is paired word by word where their characters overlap most, and the words
    left over are pairs of one side of its kind (今月|金 and 今月金: 今月 with 今月金, 金 alone, both equal). dt_ms of a
    pair whose words both have a start, else None; a run's is its first words' (on its first pair of two), the one
    boundary both sides share inside it.

    A pair's `line` is the subtitle line it is counted with: its subtitle word's, or for a word of a run without one,
    the run's first subtitle word's; for a word only heard, the line whose span (as shown, after its shift) holds the
    word's start (its line's start, for a word without times), else the nearest line no further than MARGIN_MS from it,
    else None: heard where no subtitle line is (speech or a song the subtitles leave out), counted in the summary as
    only_heard_outside.

    `lines`: for each subtitle line, `heard_frac`, the count of each kind and `dt_ms`, the median of its equal pairs'
    (None without one), and `sung` for a line of `sung`. heard_frac is the share of the line's sound characters matched in sequence alignment, as
    transcribe.compare measures it: all of a word that is equal (or of one sound with its partner, a homophone), and in
    a stretch where the two differ, of the words left the characters a character-level match finds. Like
    transcribe.compare's it has a chance baseline: unrelated text in the same script shares characters (kana, a-z) in
    order, so a line nobody said scores above 0, and short lines most. None for a line with no sound character.

    `summary`, of the pairs not counted with a sung line (dialogue, and what is heard where no line is): the count of
    each kind, `disagreements` (different, only-written and only-heard together), only_heard_outside (pairs without a
    line), `written` and `heard` (the words each side compared: the pairs with a word of that side), `notes` (the pairs
    with each note), `heard_frac` over the lines not sung, the median and 90th percentile (nearest rank) of the equal
    pairs' |dt_ms|, `dt_abs_median_ms` and `dt_abs_p90_ms` (None without one); `sung`, the sung lines' own: `lines`, the
    count of each kind, `disagreements`, `written`, `heard` and `heard_frac` (None without a sound character); and
    `strict`: the count of each of the four kinds the comparison had before it told them apart (strict), over every
    line, so nothing the kinds fold is hidden.

    Lyrics are counted apart because the transcript leaves out by design what the translation doesn't translate (songs
    among it) and the transcriber hears a song's words worst: counted with dialogue, a song the subtitles write in full
    would make a film's only-written and heard share say how its songs are subtitled, not how its speech is heard."""
    written, heard = flat(subtitles), flat(transcript)
    fw, fh = facts(subtitles, lang), facts(transcript, lang)
    same = lang.same_word or (lambda x, y: True)
    heard_at = [t0 for t0, _ in spans(transcript)]  # each transcript word's start, or its line's (ms)
    a = [k for k in range(len(written)) if fw[k]["sound"]]
    b = [k for k in range(len(heard)) if fh[k]["sound"]]
    credit = {k: 0 for k in a}  # each subtitle word's sound characters heard
    pairs, groups = [], [0]

    def start(side, k):
        return (written if side == "sub" else heard)[k][1].get("start")

    def dt(i, j):
        s, h = start("sub", i), start("heard", j)
        return None if s is None or h is None else round((h - s) * 1000)

    def pair(i, j, kind, notes=(), group=None, apart=None, line=None):
        p = {"sub": i, "heard": j, "kind": kind, "line": written[i][0] if i is not None else line, "dt_ms": apart}
        if notes:
            p["notes"] = list(notes)
        if group is not None:
            p["group"] = group
        pairs.append(p)

    def joined(fs: list[dict]) -> dict:
        lemmas = [f["lemma"] for f in fs]
        return {"sound": "".join(f["sound"] for f in fs), "written": "".join(f["written"] for f in fs),
                "loose": "".join(f["loose"] for f in fs), "vocal": all(f["vocal"] for f in fs),
                "lemma": None if None in lemmas else tuple(x for lemma in lemmas for x in lemma),
                "numeral": fs[0].get("numeral") if len(fs) == 1 else None,
                "stem": None if any(f.get("stem") is None for f in fs) else
                ("".join(f["stem"][0] for f in fs), tuple(x for f in fs for x in f["stem"][1]))}

    def particles(x: dict, y: dict | None) -> tuple:
        """(PARTICLE,) for a pair that differs only in its particles (each side without them, its `stem`, alike), or
        for a word with no partner that is particles alone (its stem empty); else ()."""
        if x["stem"] is None or y is not None and y["stem"] is None:
            return ()
        if y is None:
            return (PARTICLE,) if not x["stem"][0] and not x["stem"][1] else ()
        return (PARTICLE,) if x["stem"] == y["stem"] else ()

    def judge(I: list[int], J: list[int]) -> tuple[str, tuple]:
        x, y = joined([fw[i] for i in I]), joined([fh[j] for j in J])
        if x["written"] == y["written"]:
            return "equal", ()
        kind, notes = kind_of(x, y)
        return kind, notes + (particles(x, y) if kind != "equal" else ())

    def kind_of(x: dict, y: dict) -> tuple[str, tuple]:
        """judge's, of two runs joined that aren't written alike."""
        one = same(x, y)
        if x["sound"] == y["sound"]:
            return ("equal", ("script",)) if one else ("different", ("homophone",))
        if x["loose"] == y["loose"] and one:
            return "spelling", ()
        if (x["numeral"] is None) != (y["numeral"] is None) and \
                spaced.numeral_alike(x["numeral"] or y["numeral"], (y if x["numeral"] else x)["sound"]):
            return "spelling", ()  # 4-м and четвёртом: a number in digits and in words
        if x["vocal"] and y["vocal"]:
            return "sound", ()
        return "different", ()

    def alone(i, j):
        """A word with no partner: a sound when it is vocal; noted PARTICLE when it is particles alone."""
        if i is not None:
            pair(i, None, "sound" if fw[i]["vocal"] else "only-written", particles(joined([fw[i]]), None))
        else:
            pair(None, j, "sound" if fh[j]["vocal"] else "only-heard", particles(joined([fh[j]]), None))

    def run(I: list[int], J: list[int]) -> str:
        """A run of words of each side judged together: one pair, or the run's words paired where their characters
        overlap most and the rest alone, all of the run's kind; the run's dt on its first pair of two. Its kind."""
        kind, notes = judge(I, J)
        if kind == "equal" or "homophone" in notes:
            for i in I:
                credit[i] = len(fw[i]["sound"])
        if len(I) == len(J) == 1:
            pair(I[0], J[0], kind, notes, apart=dt(I[0], J[0]))
            return kind
        groups[0] += 1
        key = "written" if kind == "equal" and not notes else "sound" if kind in ("equal", "different") else "loose"

        def places(ids, fs):
            out, at = [], 0
            for k in ids:
                out.append((at, at + len(fs[k][key]), k))
                at += len(fs[k][key])
            return out

        pw, ph = places(I, fw), places(J, fh)
        overlap = sorted(((min(e, f) - max(s, t), i, j) for s, e, i in pw for t, f, j in ph if min(e, f) > max(s, t)),
                         key=lambda o: (-o[0], o[1], o[2]))
        partner, taken = {}, set()
        for _, i, j in overlap:
            if i not in partner and j not in taken:
                partner[i] = j
                taken.add(j)
        notes, first = ("split", *notes), True
        for i in I:
            if i in partner:
                pair(i, partner[i], kind, notes, groups[0], dt(I[0], J[0]) if first else None)
                first = False
            else:
                pair(i, None, kind, notes, groups[0])
        for j in J:
            if j not in taken:
                pair(None, j, kind, notes, groups[0], line=written[I[0]][0])
        return kind

    def runs(I: list[int], J: list[int]) -> list[tuple[int, int, int, int]]:
        """The runs a stretch is cut into, (i, p, j, q): I[i:i+p] alike J[j:j+q], in order, the most characters alike
        (a run of loose sounds counts 0.8 a character, and each word more in a run a little less), each run's sides
        starting no further apart than MARGIN_MS."""
        n, m = len(I), len(J)
        if not n or not m or n * m > MAX_CELLS:
            return []
        xs = {(i, p): joined([fw[k] for k in I[i:i + p]]) for i in range(n) for p in range(1, min(GROUP, n - i) + 1)}
        ys = {(j, q): joined([fh[k] for k in J[j:j + q]]) for j in range(m) for q in range(1, min(GROUP, m - j) + 1)}
        best = [[0.0] * (m + 1) for _ in range(n + 1)]
        step = [[None] * (m + 1) for _ in range(n + 1)]
        for i in range(n - 1, -1, -1):
            for j in range(m - 1, -1, -1):
                best[i][j], step[i][j] = max((best[i + 1][j], None), (best[i][j + 1], None), key=lambda x: x[0])
                d = dt(I[i], J[j])
                if d is not None and abs(d) > MARGIN_MS:
                    continue
                for p in range(1, min(GROUP, n - i) + 1):
                    x = xs[i, p]
                    for q in range(1, min(GROUP, m - j) + 1):
                        y = ys[j, q]
                        if x["written"] == y["written"] or x["sound"] == y["sound"]:
                            weight = 1.0
                        elif x["loose"] == y["loose"]:
                            weight = 0.8
                        else:
                            continue
                        score = weight * len(x["sound"]) - 0.01 * (p + q - 2) + best[i + p][j + q]
                        if score > best[i][j]:
                            best[i][j], step[i][j] = score, (p, q)
        out, i, j = [], 0, 0
        while i < n and j < m:
            if step[i][j] is None:
                if best[i][j] == best[i + 1][j]:
                    i += 1
                else:
                    j += 1
                continue
            p, q = step[i][j]
            out.append((i, p, j, q))
            i, j = i + p, j + q
        return out

    def by_time(I: list[int], J: list[int]) -> list[tuple[int | None, int | None]]:
        """Words left between a stretch's runs paired by time: the pairs whose spans overlap most (or come within
        NEAR_MS), each word once; then a word without times with the next word left on the other side, as by place;
        the rest alone. In the order of their words."""
        def span(side, k):
            w = (written if side == "sub" else heard)[k][1]
            return (w.get("start"), w.get("end")) if None not in (w.get("start"), w.get("end")) else None

        near = []
        for i in I:
            for j in J:
                x, y = span("sub", i), span("heard", j)
                if x and y and (o := min(x[1], y[1]) - max(x[0], y[0])) > -NEAR_MS / 1000:
                    near.append((o, i, j))
        partner, taken = {}, set()
        for _, i, j in sorted(near, key=lambda o: (-o[0], o[1], o[2])):  # in order: no pair crosses another
            if i not in partner and j not in taken and all((i < x) == (j < y) for x, y in partner.items()):
                partner[i] = j
                taken.add(j)
        left_i, left_j = [i for i in I if i not in partner], [j for j in J if j not in taken]
        for i, j in zip(left_i, left_j):
            if dt(i, j) is None and (span("sub", i) is None or span("heard", j) is None):
                partner[i] = j
                taken.add(j)
        out = [(i, partner.get(i)) for i in I] + [(None, j) for j in J if j not in taken]
        return sorted(out, key=lambda p: (start("sub", p[0]) if p[0] is not None else start("heard", p[1])) or 0)

    def stretch(I: list[int], J: list[int]) -> None:
        """A stretch where the sequences differ: cut into runs, the words between them paired by time; then the
        characters of the words not equal matched as transcribe.compare matches lines, for heard_frac."""
        i0 = j0 = 0
        cut = runs(I, J)
        rest_i, rest_j = [], []
        for i, p, j, q in [*cut, (len(I), 0, len(J), 0)]:
            for x, y in by_time(I[i0:i], J[j0:j]):
                if x is not None and y is not None:
                    kind, notes = judge([x], [y])
                    pair(x, y, kind, notes, apart=dt(x, y))
                else:
                    alone(x, y)
                rest_i += [x] if x is not None else []
                rest_j += [y] if y is not None else []
            if p:
                if run(I[i:i + p], J[j:j + q]) != "equal":
                    rest_i += I[i:i + p]
                    rest_j += J[j:j + q]
            i0, j0 = i + p, j + q
        rest_i = [k for k in sorted(rest_i) if not credit[k]]
        owner = [k for k in rest_i for _ in fw[k]["sound"]]
        chars = difflib.SequenceMatcher(None, "".join(fw[k]["sound"] for k in rest_i),
                                        "".join(fh[k]["sound"] for k in sorted(rest_j)), autojunk=False)
        for m in chars.get_matching_blocks():
            for c in range(m.a, m.a + m.size):
                credit[owner[c]] += 1

    def moved() -> None:
        """A word only written and one only heard, alike (equal) or the same word delivered otherwise (spelling),
        whose spans overlap or come within NEAR_MS, or which are counted with one subtitle line and start within
        MARGIN_MS of each other: one word the two sources put in another order (вы бы and бы вы, "you would"; дверцы
        холодильника and холодильника дверцы, "the fridge's door"; in a line of two speakers, the second's "Hi." said
        during the first's words, which alignment can only put after them: "-Uh, Zuli, Tray, and Nelson. / -Hi."),
        which the sequences could pair only one side of. One pair of that kind, noted "moved", where the word written
        was; the nearest first, each word once."""
        def span(side, k):
            w = (written if side == "sub" else heard)[k][1]
            return (w.get("start"), w.get("end")) if None not in (w.get("start"), w.get("end")) else None

        lone_w = [(n, p["sub"]) for n, p in enumerate(pairs) if p["kind"] == "only-written" and "group" not in p]
        lone_h = [(n, p["heard"]) for n, p in enumerate(pairs) if p["kind"] == "only-heard" and "group" not in p]
        near = []
        for n, i in lone_w:
            for m, j in lone_h:
                x, y = span("sub", i), span("heard", j)
                if not (x and y):
                    continue
                o = min(x[1], y[1]) - max(x[0], y[0])
                one_line = written[i][0] == line_of(heard_at[j]) and abs(dt(i, j)) <= MARGIN_MS
                if (o > -NEAR_MS / 1000 or one_line) and (judged := judge([i], [j]))[0] in ("equal", "spelling"):
                    near.append((o, n, m, *judged))
        gone, taken = set(), set()
        for _, n, m, kind, notes in sorted(near, key=lambda o: (-o[0], o[1], o[2])):
            if n not in taken and m not in gone:
                i, j = pairs[n]["sub"], pairs[m]["heard"]
                pairs[n] = {"sub": i, "heard": j, "kind": kind, "line": pairs[n]["line"], "dt_ms": dt(i, j),
                            "notes": ["moved", *(x for x in notes if x == PARTICLE)]}
                if kind == "equal":
                    credit[i] = len(fw[i]["sound"])
                taken.add(n)
                gone.add(m)
        pairs[:] = [p for m, p in enumerate(pairs) if m not in gone]

    matcher = difflib.SequenceMatcher(None, [fw[k]["sound"] for k in a], [fh[k]["sound"] for k in b], autojunk=False)
    for tag, i1, i2, j1, j2 in matcher.get_opcodes():
        if tag == "equal":
            if i2 - i1 == 1 and (apart := dt(a[i1], b[j1])) is not None and abs(apart) > MARGIN_MS:
                stretch([a[i1]], [b[j1]])  # one word of a sound the other said far from it: no pair
                continue
            for i, j in zip(a[i1:i2], b[j1:j2]):
                run([i], [j])
        else:
            stretch(a[i1:i2], b[j1:j2])
    line_of = nearest_line(subtitles)
    moved()

    for p in pairs:
        if p["sub"] is None and "group" not in p:
            p["line"] = line_of(heard_at[p["heard"]])

    count = [{kind: 0 for kind in KINDS} for _ in subtitles["cues"]]
    together = [[] for _ in subtitles["cues"]]  # each line's equal pairs' dt_ms
    for p in pairs:
        if p["line"] is not None:
            count[p["line"]][p["kind"]] += 1
            if p["kind"] == "equal" and p["dt_ms"] is not None:
                together[p["line"]].append(p["dt_ms"])
    chars, got = [0] * len(count), [0] * len(count)
    for k in a:
        chars[written[k][0]] += len(fw[k]["sound"])
        got[written[k][0]] += credit[k]
    sung = set(sung)
    lines = [{"line": i, "heard_frac": round(got[i] / chars[i], 3) if chars[i] else None, **count[i],
              "dt_ms": round(statistics.median(together[i])) if together[i] else None,
              **({"sung": True} if i in sung else {})} for i in range(len(count))]

    def counted(ps: list[dict], ks: list[int]) -> dict:
        """The summary's counts of these pairs, and heard_frac of these subtitle words."""
        heard_chars = sum(len(fw[k]["sound"]) for k in ks)
        kinds = {kind: sum(p["kind"] == kind for p in ps) for kind in KINDS}
        return {**kinds, "disagreements": sum(kinds[k] for k in DISAGREEMENTS),
                "written": sum(p["sub"] is not None for p in ps), "heard": sum(p["heard"] is not None for p in ps),
                "heard_frac": round(sum(credit[k] for k in ks) / heard_chars, 3) if heard_chars else None}

    said = [p for p in pairs if p["line"] not in sung]
    apart = sorted(abs(p["dt_ms"]) for p in said if p["kind"] == "equal" and p["dt_ms"] is not None)
    summary = {**counted(said, [k for k in a if written[k][0] not in sung]),
               "only_heard_outside": sum(p["line"] is None for p in said),
               "notes": {n: sum(n in p.get("notes", ()) for p in said)
                         for n in NOTES + ((PARTICLE,) if any("stem" in f for f in fw + fh) else ())},
               "dt_abs_median_ms": round(statistics.median(apart)) if apart else None,
               "dt_abs_p90_ms": apart[math.ceil(0.9 * len(apart)) - 1] if apart else None,
               "sung": {"lines": len(sung), **counted([p for p in pairs if p["line"] in sung],
                                                      [k for k in a if written[k][0] in sung])},
               "strict": strict(subtitles, transcript, lang)}
    return {"pairs": pairs, "lines": lines, "summary": summary}


def strict(subtitles: dict, transcript: dict, lang) -> dict:
    """The count of each of the four kinds (STRICT) as the comparison had them before it told them apart: each word
    keyed by the language's compare_key of its surface (its core) alone, equal when the keys are; in a stretch where
    they differ, words paired in order until one side runs out, different unless both have a start more than MARGIN_MS
    apart (then one only written and one only heard), the rest only written or only heard."""
    keys = {}

    def key(w):
        text = w.get("core") or w.get("surface") or ""
        if text not in keys:
            keys[text] = lang.compare_key(text)
        return keys[text]

    written, heard = [w for _, w in flat(subtitles)], [w for _, w in flat(transcript)]
    a, b = [w for w in written if key(w)], [w for w in heard if key(w)]
    out = {kind: 0 for kind in STRICT}
    matcher = difflib.SequenceMatcher(None, [key(w) for w in a], [key(w) for w in b], autojunk=False)
    for tag, i1, i2, j1, j2 in matcher.get_opcodes():
        if tag == "equal":
            out["equal"] += i2 - i1
            continue
        n = min(i2 - i1, j2 - j1)
        for x, y in zip(a[i1:i1 + n], b[j1:j1 + n]):
            if x.get("start") is not None and y.get("start") is not None and \
                    abs(round((y["start"] - x["start"]) * 1000)) > MARGIN_MS:
                out["only-written"] += 1
                out["only-heard"] += 1
            else:
                out["different"] += 1
        out["only-written"] += i2 - i1 - n
        out["only-heard"] += j2 - j1 - n
    return out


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
    with its words and those only heard within its span or MARGIN_MS of it, in order, transcript.src.words; matrices:
    `equal` 1 where the two are an equal pair or words of one equal run cut differently, `split` 1 where they are words
    of one run cut differently (of any kind), `dt_ms` a pair's of two words' dt_ms (None elsewhere, and on a run's pairs
    but its first); attrs: the line's numbers and its shift), the tracks compare.disagreements (an item for each pair
    of kind different, only-written or only-heard) and compare.minor (spelling and sound), each item from both its
    words, with its kind, the text of both sides, its line (None for a word heard where no subtitle line is), dt_ms,
    the subtitle word's score, its line's shift and its notes and group where it has them; and the summary and lines in
    data. A comparison recorded before its kinds were told apart has only the four kinds and no notes."""
    written, heard = flat(subtitles), flat(transcript)
    at = {"sub": spans(subtitles), "heard": spans(transcript)}
    shift = [ms(line.get("offset") or 0) for line in subtitles["cues"]]
    ref = {"sub": lambda k: f"{WRITTEN}.src.words/{k}", "heard": lambda k: f"{HEARD}.src.words/{k}"}
    by_line, words_of, runs = {}, {}, {}
    for p in comparison["pairs"]:
        by_line.setdefault(p["line"], []).append(p)
        if "group" in p:
            runs.setdefault(p["group"], []).append(p)
    for k, (n, _) in enumerate(written):
        words_of.setdefault(n, []).append(k)
    split, together = set(), set()  # cells of a run cut differently, and of an equal one
    for members in runs.values():
        cells = {(x["sub"], y["heard"]) for x in members for y in members
                 if x["sub"] is not None and y["heard"] is not None}
        split |= cells
        if members[0]["kind"] == "equal":
            together |= cells
    matchings, items = [], {"compare.disagreements": [], "compare.minor": []}
    for numbers, cue in zip(comparison["lines"], subtitles["cues"]):
        i = numbers["line"]
        rows = words_of.get(i)
        if not rows:
            continue
        mine = by_line.get(i, [])
        cols = sorted({p["heard"] for p in mine if p["heard"] is not None})
        equal = {(p["sub"], p["heard"]) for p in mine if p["kind"] == "equal"} | together
        apart = {(p["sub"], p["heard"]): p["dt_ms"] for p in mine if p["sub"] is not None and p["heard"] is not None}
        matrices = {"equal": [[int((r, c) in equal) for r in rows] for c in cols],
                    "dt_ms": [[apart.get((r, c)) for r in rows] for c in cols]}
        if any((r, c) in split for r in rows for c in cols):
            matrices["split"] = [[int((r, c) in split) for r in rows] for c in cols]
        matchings.append({
            "id": f"compare.line.{i}", "kind": "compare", "t0": ms(cue["start"]), "t1": ms(cue["end"]),
            "rows": [{"ref": ref["sub"](k), "text": written[k][1].get("surface", "")} for k in rows],
            "cols": [{"ref": ref["heard"](k), "text": heard[k][1].get("surface", "")} for k in cols],
            "matrices": matrices, "attrs": {**numbers, "shift_ms": shift[i]}})
    for p in comparison["pairs"]:
        if p["kind"] == "equal":
            continue
        ends = [at[side][p[side]] for side in ("sub", "heard") if p[side] is not None]
        sub = written[p["sub"]][1] if p["sub"] is not None else {}
        said = heard[p["heard"]][1] if p["heard"] is not None else {}
        texts = {"written": sub.get("surface", "") if sub else None, "heard": said.get("surface", "") if said else None}
        extra = {k: p[k] for k in ("notes", "group") if k in p}
        into = items["compare.disagreements" if p["kind"] in DISAGREEMENTS else "compare.minor"]
        into.append(item(len(into), min(a for a, _ in ends), max(b for _, b in ends),
                         " / ".join(t for t in texts.values() if t is not None),
                         {"kind": p["kind"], **texts, "line": p["line"], "dt_ms": p["dt_ms"], "score": sub.get("score"),
                          "shift_ms": None if p["line"] is None else shift[p["line"]], **extra},
                         [ref[side](p[side]) for side in ("sub", "heard") if p[side] is not None]))
    return {"tracks": [track(id, "interval", found) for id, found in items.items() if found], "matchings": matchings,
            "data": {"summary": comparison["summary"], "lines": comparison["lines"]}}
