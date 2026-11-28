"""The scorecard of one job of a run (see docs/superpowers/specs/2026-11-16-pipeline-rounds-design.md):

    python -m learnsubs.debug score RUN [--job=N] [--against=prev|N|none] [--runs=DIR] [--json]

Everything is computed from the job's bundle and job directory as they are (reading.py): nothing is stored, and a
number a bundle predates is "n/a". card() is the scorecard: the film, language and engines; each source's lines; each
translation's units and pages; what every rule decided (query.decisions, counted); the job's own checks; the two
sources compared; what was spent. INVARIANTS fail the score outright (exit status 1). The rest is compared with the
job before it in the same run directory (against()): each number has, in MEASURES, whether more or less of it is
better and how far it may move the wrong way before the score says so (exit status 2). Two jobs made from different
inputs (another film file, clip, track or language) are not compared.

Imports the standard library and the debugger's own modules only; when a score is made it reads the line limit
(transcribe.MAX_CUE_S) and the job's language (langs.get, which loads the language's module and the packages it
needs) from the pipeline."""
import argparse
import json
import re
import sys
import unicodedata

from . import bundle, query, reading
from .query import wrapped
from .reading import Reading, clock
from .tracks import load_json, sung

SHORT_LINE_S = 0.5  # a source line shorter than this is counted (a viewer can't read it)
SHORT_PAGE_S, LONG_PAGE_S = 0.6, 7.0  # a page shown for less, or more, is counted (pagination's own limit is 7 s)
APART_MS = 300  # how far apart two starts may be and still agree (compare.NEAR_MS: within it words are paired)
TRANSLATIONS = ("subtitles", "gloss")

# What isn't said and must not be in a source's shown text or words.
BRACKETS = re.compile(r"[()（）\[\]［］]")  # of either width: a speaker label, a sound, a reading
# A speaker label that isn't in brackets, at a row's start: "MAN:", "DR. JONES:", "ИВАН:", "- 田中：". A label in
# brackets is counted by them. Capitals only before a half-width colon, in any script that has them (Latin, Cyrillic,
# Greek, Armenian): "Note: he left" is something said, and so is TEDx Federmesser's "Говорит: «Знаете," ("she says:
# 'You know,'"), which a label in a capital and small letters ("Она: «Вы понимаете…", "She: 'You see…'") can't be told
# from; nor can a script without capitals (Hebrew "נתון מפתיע:", "a surprising fact:", is said). Letters only, eight
# at most, before a full-width colon ("３時：" isn't a name).
CAPITALS = "A-ZÀ-ÖØ-ÞЀ-ЯΆΈ-ΏΑ-ΩԱ-Ֆ"
LABEL = re.compile(rf"^\s*[-‐‑–—―－]?\s*(?:[{CAPITALS}][{CAPITALS}0-9 .'’-]{{1,24}}:(?=\s|$)|[^\W\d_]{{1,8}}：)", re.M)
JOINERS = "‌‍"  # zero-width (non-)joiners are spelling in Persian and the Indic scripts, not format
# Scripts written together in one word: Chinese characters, kana and hangul with each other and with Latin letters
# (Ｔシャツ, CD를, 我々)
EAST = {"CJK", "IDEOGRAPHIC", "HIRAGANA", "KATAKANA", "KATAKANA-HIRAGANA", "HALFWIDTH", "FULLWIDTH", "HANGUL", "LATIN"}
DIRECTION = "‎‏؜‪‫‬‭‮⁦⁧⁨⁩"  # text.DIRECTIONAL


def line_limit() -> float:
    """The longest a source line may be, in s (transcribe.MAX_CUE_S)."""
    from ..transcribe import MAX_CUE_S
    return MAX_CUE_S


def right_to_left(lang: str | None) -> bool:
    """Whether the language is written right to left: its direction marks stay in its text (ingest.as_srt)."""
    try:
        from .. import langs
        return bool(getattr(langs.get(lang), "rtl", False))
    except Exception:
        return False


def unsaid(text: str, rtl: bool = False, line: bool = True) -> list[str]:
    """What a shown text (a line's, or with line=False a word's) holds that isn't said: "brackets", "label" (a
    speaker's, at a row's start), "invisible" (a format character: a direction mark where the script isn't written
    right to left, a BOM, a zero-width space or word joiner)."""
    found = []
    if BRACKETS.search(text):
        found.append("brackets")
    if line and LABEL.search(text):
        found.append("label")
    if any(unicodedata.category(c) == "Cf" and c not in JOINERS and not (rtl and c in DIRECTION) for c in text):
        found.append("invisible")
    return found


def mixed_script(text: str) -> bool:
    """Whether a word has two letters side by side of two scripts that aren't written together: TEDx Yanai's
    transcript wrote وترשו for ותרשו ("and allow me"), its first three letters Arabic; a Cyrillic word with a Latin
    letter looks right and is no word. Letters only (ל-white is a Hebrew prefix on an English word)."""
    def script(c):
        name = unicodedata.name(c, "").split(" ")[0]
        return None if not c.isalpha() or name in ("", "MODIFIER", "COMBINING") else name

    for a, b in zip(text, text[1:]):
        x, y = script(a), script(b)
        if x and y and x != y and not (x in EAST and y in EAST):
            return True
    return False


# The scorecard.

def card(r: Reading) -> dict:
    """The scorecard of a job (the module's docstring), without its comparison with another job."""
    m = r.manifest
    options, film = m.get("options") or {}, m.get("film") or {}
    decided = query.decisions(r)
    out = {
        "run": r.name, "job": r.n, "created": m.get("created"), "state": m.get("state"),
        "film": {k: film.get(k) for k in ("path", "duration_ms", "clip")},
        "lang": options.get("lang"), "target": options.get("target"), "tr_language": options.get("trLanguage"),
        "source": options.get("source"), "variants": r.variants, "engines": engines(r),
        "git": m.get("git") or {}, "inputs": inputs(r),
        "sources": {v: s for v in r.variants if (s := source(r, v)) is not None},
        "translations": {f"{v}/{t}": u for v in r.variants for t in TRANSLATIONS
                         if (u := translation(r, v, t)) is not None},
        "rules": rules(r, decided), "checks": checks(r), "compare": compared(r), "spend": spend(r),
    }
    out["invariants"] = invariants(r, out)
    return out


def engines(r: Reading) -> dict:
    """What made each layer, as the job reported it (the source and translation events' engines), by variant; the
    code's own table (serve.ENGINES, as the run read it) under "code"."""
    out = {}
    for v in r.variants:
        made = dict((r.data("source", v).get("source") or {}).get("engine") or {})
        for t in TRANSLATIONS:
            for k, x in ((r.data("layer", v, t).get("translation") or {}).get("engine") or {}).items():
                made.setdefault(k, x)
        if made:
            out[v] = made
    return {**out, "code": r.manifest.get("engines") or {}}


def inputs(r: Reading) -> dict:
    """What the job was made from: two jobs are compared only when these are the same. The film (its path, clip and
    the audio's length), the tracks chosen, the languages and the gloss's region, and the sizes of the extracted audio
    and subtitle files."""
    film, options = r.manifest.get("film") or {}, r.manifest.get("options") or {}
    chosen = r.data("select").get("chosen") or {}
    files = r.data("inputs").get("files") or {}
    return {"film": film.get("path"), "clip": film.get("clip"), "duration_ms": film.get("duration_ms"),
            **{k: chosen.get(k) for k in ("audioTrack", "srcSubs", "trSubs")},
            **{k: options.get(k) for k in ("lang", "target", "targetRegion", "trLanguage")},
            "files": {k: files.get(k) for k in ("audio.wav", "src.subs", "tr.subs") if k in files}}


def source(r: Reading, v: str) -> dict | None:
    """A source's lines: how many, their words, those over the limit and under SHORT_LINE_S, the longest; those that
    overlap the next, split into the ones whose own cues overlap in the file (attrs.own: tracks.Variant.source) and
    the ones alignment made (their cues don't, and they do as shown); what isn't said in shown text or words; and
    `unknown_starts`, the lines the bundle found no reason for the start of (boundaries.lines' "unknown": a transcript
    line with no note of the transcriber's at its cue; None for a bundle without that track). None for a variant
    without a source."""
    lines, words = r.items(f"{v}.src.lines"), r.items(f"{v}.src.words")
    if not lines:
        return None
    limit, rtl = line_limit(), right_to_left(r.lang())
    seconds = [(i["t1"] - i["t0"]) / 1000 for i in lines]
    over = [line_ref(i) for i, s in zip(lines, seconds) if s > limit]
    in_file, made = [], []
    for a, b in zip(lines, lines[1:]):
        if b["t0"] < a["t1"]:
            own_a, own_b = a["attrs"].get("own"), b["attrs"].get("own")
            (in_file if own_a and own_b and own_b[0] < own_a[1] else made).append(
                {**line_ref(a), "by_ms": a["t1"] - b["t0"], "next": query.flat(b["text"])})
    bad_lines = [{**line_ref(i), "what": what} for i in lines if (what := unsaid(i["text"], rtl))]
    bad_words = [{"t0": w["t0"], "text": w["text"], "what": what, "line": w["attrs"].get("line")}
                 for w in words if (what := unsaid(w["text"], rtl, line=False))]
    starts = r.items(f"{v}.boundaries.lines")
    mixed = [{"t0": w["t0"], "text": w["text"]} for w in words if mixed_script(w["text"])]
    return {"lines": len(lines), "words": len(words), "over_limit": len(over),
            "under_short": sum(s < SHORT_LINE_S for s in seconds), "longest_s": round(max(seconds), 2),
            "overlaps": len(in_file) + len(made), "overlaps_file": len(in_file), "overlaps_made": len(made),
            "unsaid_lines": len(bad_lines), "unsaid_words": len(bad_words),
            "unknown_starts": sum(i["attrs"].get("reason") == "unknown" for i in starts) if starts else None,
            "mixed_script": len(mixed),
            "detail": {"over_limit": over, "overlaps_made": made, "unsaid_lines": bad_lines,
                       "unsaid_words": bad_words, "mixed_script": mixed}}


def line_ref(i: dict) -> dict:
    return {"line": int(i["id"]) if str(i["id"]).isdigit() else i["id"], "t0": i["t0"], "t1": i["t1"],
            "text": query.flat(i["text"])}


def translation(r: Reading, v: str, t: str) -> dict | None:
    """A translation's units as its layer has them (merged): how many, those without a translation's word and
    without a source's, the longest; and its pages: how many, those under SHORT_PAGE_S and over LONG_PAGE_S (None
    for each when its pages weren't made: no node). None for a translation that made no units."""
    units = r.units(v, t)
    if not units:
        return None
    pages = r.items(f"{v}.{t}.pages")
    shown = [(i["t1"] - i["t0"]) / 1000 for i in pages]
    paged = bool(pages)
    return {"units": len(units), "no_translation": sum(not u["cols"] for u in units),
            "no_source": sum(not u["rows"] for u in units),
            "longest_unit_s": round(max((u["t1"] - u["t0"]) / 1000 for u in units), 2),
            "pages": len(pages) if paged else None,
            "pages_short": sum(s < SHORT_PAGE_S for s in shown) if paged else None,
            "pages_long": sum(s > LONG_PAGE_S for s in shown) if paged else None,
            **(gloss_agreement(r, v, units) if t == "subtitles" else {})}


SENTENCE_END = re.compile(r"[.?!…。！？][\"'”’)\]」』]*$")


def gloss_agreement(r: Reading, v: str, units: list[dict]) -> dict:
    """How the supplied translation's units (merged) agree with the gloss of the source words under them (the job's
    gloss units that hold those words: a gloss is written line by line, so its lines say what each source line says):
    `gloss_agree`, the mean share of a unit's tokens (retime.tokens: words of 4 letters or more, folded and cut to 5)
    the gloss of its source holds, over the units with two or more; `gloss_none`, units of three or more sharing none;
    `gloss_crossed`, units whose source runs on, two words or more either side, past a line whose gloss ends a sentence.
    A translation over the wrong speech shares little with the gloss of what is said under it, and one merged across
    speakers runs past the end of what the first one said: Te Karere's captions, late by 3 to 6 s on its live crosses,
    put Te Okiwa's "That's when I stopped giving them the benefit of the doubt." over Scotty's "Engari Te Okiwa," ("But
    Te Okiwa,"). None for each when the job has no gloss of this source, or one in another language."""
    none = {"gloss_agree": None, "gloss_none": None, "gloss_crossed": None}
    options = r.manifest.get("options") or {}
    gloss = r.units(v, "gloss")
    if not gloss or options.get("target", "en") != options.get("trLanguage", "en"):
        return none
    from ..retime import tokens
    of = {}  # each source word's gloss unit
    for k, g in enumerate(gloss):
        for row in g["rows"]:
            of.setdefault(row["ref"], k)
    said = [" ".join(c["text"] for c in g["cols"]) for g in gloss]
    shares, apart, crossed = [], 0, 0
    for u in units:
        if not u["rows"] or not u["cols"]:
            continue
        under = [of.get(row["ref"]) for row in u["rows"]]
        held = set(tokens(" ".join(said[k] for k in dict.fromkeys(k for k in under if k is not None))))
        own = set(tokens(" ".join(c["text"] for c in u["cols"])))
        if len(own) >= 2:
            shares.append(len(own & held) / len(own))
        apart += len(own) >= 3 and not own & held
        # where one gloss line gives way to the next inside the unit's source, the first ending a sentence
        crossed += any(k is not None and k != under[i + 1] and i + 1 >= 2 and len(under) - i - 1 >= 2
                       and SENTENCE_END.search(said[k].strip()) for i, k in enumerate(under[:-1]))
    if not shares:
        return none
    return {"gloss_agree": round(sum(shares) / len(shares), 3), "gloss_none": apart, "gloss_crossed": crossed}


def rules(r: Reading, decided: list[dict]) -> dict:
    """What each rule decided, counted from its decisions (query.decisions): {variant: {rule: {"n", "by": {reason:
    n}}}}, checks aside, which have their own part, and each translation's merges under "variant/translation"; for a
    transcript, "song_spans", the stretches left out as songs ([start, end] ms); and for supplied subtitles,
    "first_found_before_cue", how many of their lines alignment first found before their cue."""
    out = {}
    for d in decided:
        if d["rule"] == "check":
            continue
        scope = d["variant"] if not d["rule"].startswith("merge") else f"{d['variant']}/{d['translation']}"
        rule = out.setdefault(scope, {}).setdefault(d["rule"], {"n": 0, "by": {}})
        rule["n"] += 1
        if d["reason"] is not None:
            rule["by"][d["reason"]] = rule["by"].get(d["reason"], 0) + 1
    for v in r.variants:
        if spans := r.data("transcribe", v).get("untranslated"):
            out.setdefault(v, {})["song_spans"] = spans
        guard = next(iter(reversed(r.notes(v, "align.guard"))), None)
        if guard and guard.get("before_cue") is not None:
            out.setdefault(v, {})["first_found_before_cue"] = {"n": guard["before_cue"], "of": guard.get("lines")}
    return out


def checks(r: Reading) -> list[dict]:
    """The checks the job noted, in order, each with its stage; a transcript's untimed.words, where the aligner timed
    its words, as aligner_untimed counts them; and in a run of both sources, stray.unheard (unheard_strays)."""
    out = [{"stage": s["id"], "variant": s["variant"], "translation": s["translation"], **c}
           for s in r.stages for c in s.get("checks") or []]
    for c in out:
        if c["name"] == "untimed.words" and (n := aligner_untimed(r, c["variant"])) is not None:
            c.update({"value": n, "pass": n <= c["threshold"]})
    if all(v in r.variants for v in ("subtitles", "transcript")):
        lost = unheard_strays(r)
        out.append({"stage": "transcribe", "variant": "transcript", "translation": None, "name": "stray.unheard",
                    "value": len(lost), "op": "", "threshold": None, "applies": False, "pass": True, "detail": lost})
    return out


def unheard_strays(r: Reading) -> list[str]:
    """The transcript's lines left out as sounds alone or Latin letters (transcribe.stray_lines) over a line of the
    supplied subtitles that no kept transcript line is heard under, each as text: where what was said is heard nowhere
    in the transcript, which wrote a sound for it, a recogniser's miss the rule can't repair (Another World, 2026-11-24:
    4 such sounds under words, and one under a sound the subtitles write otherwise). Reported, not a limit: a line
    beside the one that has the words (嗯。 "mm." at 25:14) is not one."""
    said = [i for i in r.items("subtitles.src.lines") if not sung(i["text"])]
    heard = r.items("transcript.src.lines")
    meet = lambda a, b: min(a["t1"], b["t1"]) - max(a["t0"], b["t0"]) > 0
    out = []
    for d in r.items("transcript.dropped"):
        if (d["attrs"].get("why") or "").split(":")[0] not in ("cry", "latin"):
            continue
        if over := [i for i in said if meet(i, d) and not any(meet(i, h) for h in heard)]:
            out.append(f"{clock(d['t0'])} {query.flat(d['text'])}  |  the subtitles' line {clock(over[0]['t0'])}: "
                       f"{query.flat(over[0]['text'])}")
    return out


def aligner_untimed(r: Reading, v: str) -> int | None:
    """A transcript's words with no time of their own, in a language whose transcript has none and has its words timed
    by the aligner (Lang.times "aligner": Cantonese): those of the transcript the aligner couldn't time (each was put
    beside its neighbours, with no score: align.chunk_words), counted in job.<n>/<variant>/transcript.json, the words
    source_timing.asr_section times the lines from, and the lines' words none of them matched (its align.offsets
    note), as asr_section now notes it. A job made before it did noted only the latter, which is every word's time
    found and so 0. None for another language (or a code that names none: langs.get's ValueError), or where the job
    directory or the note isn't there any more."""
    from .. import langs
    try:
        lang = langs.get(r.lang())
    except ValueError:
        return None
    if getattr(lang, "times", None) != "aligner":
        return None
    transcript = load_json(r.job_dir / v / "transcript.json")
    offsets = next(iter(reversed(r.notes(v, "align.offsets"))), None)
    if not isinstance(transcript, dict) or not offsets:
        return None
    return (offsets["stats"]["untimed_words"]
            + sum(w.get("score") is None for w in transcript.get("words") or []))


def compared(r: Reading) -> dict | None:
    """The two sources compared: the comparison's summary (the count of each kind; `disagreements`; `homophones`;
    heard_frac; dt_abs_p90_ms; all of the dialogue's, the lyrics' apart in `sung`, which a job recorded before they
    were is None for; `strict`, the four kinds as the comparison first counted them, which is all a job recorded
    before the kinds were told apart has), `apart_share` (of the dialogue's equal pairs with both times, those more
    than APART_MS apart), `starts_agree` (for each source, the share of its lines that start within APART_MS of
    a line start of the other) and `particles` (the dialogue's pairs noted compare.PARTICLE by kind, for a language
    whose comparison notes them, else None). None for a job whose sources weren't compared."""
    summary = (r.comparison() or {}).get("summary") or r.data("compare").get("summary")
    if not summary:
        return None
    refined = "spelling" in summary  # else recorded before the kinds were told apart: its four are the strict ones
    kinds = ("equal", "spelling", "sound", "different", "only-written", "only-heard")
    out = {k: summary.get(k) if refined else None for k in kinds}
    out["disagreements"] = summary.get("disagreements", sum(summary.get(k) or 0 for k in kinds[3:])) if refined else None
    out["homophones"] = (summary.get("notes") or {}).get("homophone") if refined else None
    out["strict"] = summary.get("strict") or ({k: summary.get(k) for k in ("equal", "different", "only-written",
                                                                          "only-heard")} if not refined else None)
    for k in ("only_heard_outside", "written", "heard", "heard_frac", "dt_abs_median_ms", "dt_abs_p90_ms"):
        out[k] = summary.get(k)
    out["sung"] = summary.get("sung")  # None for a job that counted the lyrics' words with the dialogue's
    lyrics = {x["line"] for x in (r.comparison() or {}).get("lines") or [] if x.get("sung")}
    apart = [abs(p["dt_ms"]) for p in (r.comparison() or {}).get("pairs") or []
             if p.get("kind") == "equal" and p.get("dt_ms") is not None and p.get("line") not in lyrics]
    out["apart_share"] = round(sum(d > APART_MS for d in apart) / len(apart), 4) if apart else None
    out["apart"] = {"n": sum(d > APART_MS for d in apart), "of": len(apart)} if apart else None
    # The dialogue's pairs that differ only in their sentence-final particles (compare.PARTICLE), by kind: of a
    # language whose summary counts them (Cantonese), else None (and without the comparison's pairs).
    pairs = (r.comparison() or {}).get("pairs")
    out["particles"] = {k: sum(p.get("kind") == k and "particle" in (p.get("notes") or ()) and
                               p.get("line") not in lyrics for p in pairs)
                        for k in kinds[1:]} if "particle" in (summary.get("notes") or {}) and pairs else None
    starts = {v: sorted(i["t0"] for i in r.items(f"{v}.src.lines")) for v in ("subtitles", "transcript")}
    out["starts_agree"] = {}
    for v, other in (("subtitles", "transcript"), ("transcript", "subtitles")):
        near = sum(any(abs(a - b) <= APART_MS for b in window(starts[other], a)) for a in starts[v])
        out["starts_agree"][v] = {"share": round(near / len(starts[v]), 4), "n": near, "of": len(starts[v])} \
            if starts[v] and starts[other] else None
    return out


def window(starts: list[int], t: int) -> list[int]:
    """The sorted starts within APART_MS of t."""
    import bisect
    return starts[bisect.bisect_left(starts, t - APART_MS):bisect.bisect_right(starts, t + APART_MS)]


def spend(r: Reading) -> dict:
    """What the job spent (USD): in all, and by stage ("stage.variant[.translation]") where it spent anything."""
    stages = {".".join(p for p in (s["id"], s["variant"], s["translation"]) if p): round(s["usd"], 6)
              for s in r.stages if s.get("usd")}
    return {"total": round(sum(s.get("usd") or 0 for s in r.stages), 6), "stages": stages,
            "estimated": any(s.get("estimated") for s in r.stages)}


# Invariants: what fails the score outright.

def invariants(r: Reading, c: dict) -> list[dict]:
    """Each invariant as {"name", "pass", "detail": [what broke it, as text]}; those that apply to a source say so
    for each. An invariant that can't be told for this job (one source only) passes, saying why."""
    out = []

    def say(name, broken, note=None):
        out.append({"name": name, "pass": not broken, "detail": list(broken) or ([note] if note else [])})

    say("the bundle is valid", bundle.validate(r.bundle))
    failed = [f"{'/'.join(p for p in (s['variant'], s['translation'], s['id']) if p)}: {s['error']}"
              for s in r.stages if s["state"] == "failed"]
    if c["state"] != "done" and not failed:
        failed = [f"the run is {c['state']}" + (f": {(r.manifest.get('launch') or {}).get('error')}"
                                                if (r.manifest.get("launch") or {}).get("error") else "")]
    say("no stage failed", failed)
    limit = line_limit()
    say(f"no source line over {limit:g} s",
        [f"{v} {clock(x['t0'])} {(x['t1'] - x['t0']) / 1000:.1f} s: {x['text']}"
         for v, s in c["sources"].items() for x in s["detail"]["over_limit"]])
    say("nothing unsaid in shown text or words",
        [f"{v} {clock(x['t0'])} {', '.join(x['what'])}: {query.flat(x['text'])!r}"
         for v, s in c["sources"].items() for x in s["detail"]["unsaid_lines"] + s["detail"]["unsaid_words"]])
    say("no overlap alignment made",
        [f"{v} {clock(x['t0'])} over the next by {x['by_ms']} ms: {x['text']}  |  {x['next']}"
         for v, s in c["sources"].items() for x in s["detail"]["overlaps_made"]])
    after, told = [], False
    for v in r.variants:
        if (end := audio_ms(r, v)) is None:
            continue
        told = True
        for t in TRANSLATIONS:
            for u in r.units(v, t):
                if u["t0"] >= end:
                    after.append(f"{v}/{t} {clock(u['t0'])} (the audio ends at {clock(end)}): "
                                 + " | ".join(query.english_at(r, v, u["t0"], u["t1"])))
    say("no translation unit after the audio's end", after, None if told else "not told: no audio in the job")
    if all(v in c["sources"] for v in ("subtitles", "transcript")):
        said = [i for i in r.items("subtitles.src.lines") if not sung(i["text"])]  # a lyric line is no dialogue
        lost = []
        for d in r.items("transcript.dropped"):
            if not (d["attrs"].get("why") or "").startswith("song"):
                continue
            over = [i for i in said if min(i["t1"], d["t1"]) - max(i["t0"], d["t0"]) > 0]
            if over:
                lost.append(f"{clock(d['t0'])} {query.flat(d['text'])}  |  the subtitles' line {clock(over[0]['t0'])}: "
                            f"{query.flat(over[0]['text'])}")
        say("no song line dropped over a subtitle's dialogue line", lost)
    else:
        say("no song line dropped over a subtitle's dialogue line", [], "not told: the run isn't of both sources")
    return out


def audio_ms(r: Reading, v: str) -> int | None:
    """The length of variant v's audio (ms): its job directory's src_full.wav (16 kHz PCM), read by the standard
    library; None without one."""
    import wave
    try:
        with wave.open(str(r.job_dir / v / "src_full.wav")) as w:
            return round(w.getnframes() * 1000 / w.getframerate())
    except (OSError, EOFError, wave.Error):
        return None


# Against another job.

# Every number of the scorecard that is compared, by its name (its key's last part; `rule.*` and `spend.*` by their
# first): (which way is better: "lower", "higher" or None, when it is only reported; how far it may move the wrong
# way and not be said: an amount, and a share of what it was, whichever is more), and why. Tolerances are of the
# size the four films' reruns of 2026-11-15/16 moved when nothing was wrong.
MEASURES = {
    # Sources.
    "lines": (None, 0, 0),  # how the speech is cut is what every round changes: neither more nor fewer is better
    "words": (None, 0, 0),  # the tokenizer's, and the reader's text: reported
    "over_limit": ("lower", 0, 0),  # an invariant: any line over the limit is one too many
    # Lines too short to read. A third: a cry cut off at a pause is a short line and right (Chainsmoker Cat's
    # transcript went from 55 to 71 when pauses began to cut), and the player holds a short line on screen
    # (pages_short counts what is still flashed); framing lines by their words took Ghost in the Shell E01's supplied
    # lines from 1 to 40, which was a defect.
    "under_short": ("lower", 3, 0.33),
    "longest_s": ("lower", 0.5, 0),  # under the limit, half a second longer is still a line
    "overlaps": ("lower", 2, 0.25),  # all of them, the file's own included
    "overlaps_file": (None, 0, 0),  # the file's authors' (two speakers at once): reported
    "overlaps_made": ("lower", 0, 0),  # an invariant
    "unsaid_lines": ("lower", 0, 0),  # an invariant
    "unsaid_words": ("lower", 0, 0),  # an invariant
    # Lines the bundle found no reason for the start of: none on the four films since a line is joined to the
    # transcriber's note by its own cue (a third of them before), so any is the join, or the trace, gone wrong. Not
    # an invariant: the job's own output is as sound either way.
    "unknown_starts": ("lower", 0, 0),
    # Words with letters of two scripts side by side: none in the 13 films of round 2026-11-18 but one, a transcript's
    # Hebrew word begun in Arabic letters. Not an invariant: a viewer reads it, wrong.
    "mixed_script": ("lower", 0, 0),
    # Translations.
    "units": (None, 0, 0),  # follows the lines
    "no_translation": ("lower", 2, 0.1),  # source lines shown with no English: a sound kept, a line pulled off its cue
    "no_source": ("lower", 2, 0.1),  # English shown with nothing said under it: a sign, a line the source lost
    "longest_unit_s": ("lower", 1.0, 0),  # a merge too many makes one much longer, not a second longer
    "pages": (None, 0, 0),
    "pages_short": ("lower", 2, 0.25),  # pages flashed: from one-word lines
    "pages_long": ("lower", 1, 0.25),  # pages held past the player's own limit: a unit that couldn't be split
    # The supplied translation against the gloss of the source under it (gloss_agreement). On the stored runs of
    # 2026-11-28 the mean share is 0.21 to 0.25 on Te Karere and 0.33 to 0.55 on the films in sync; re-timed by
    # caption (stand-in gloss, before merging) Te Karere's went from 0.23 to 0.30. Tolerances: a few units' worth.
    "gloss_agree": ("higher", 0.02, 0),
    "gloss_none": ("lower", 3, 0.1),  # units sharing nothing with the gloss under them: over another speaker
    "gloss_crossed": ("lower", 2, 0.1),  # units running past the end of a sentence of the gloss: merged across
    # The sources compared. Neither is ground truth for the other's text, but every fix so far brought them together.
    "disagreements": ("lower", 5, 0.1),
    "different": ("lower", 5, 0.1),
    "only-written": ("lower", 5, 0.15),  # written and not heard: a label, a sound line kept, the transcript's miss
    "only-heard": ("lower", 5, 0.15),  # heard and not written: a song line, a line the reader dropped
    "equal": (None, 0, 0),  # follows how many words the reader leaves to compare
    "written": (None, 0, 0), "heard": (None, 0, 0),  # the words each side had to compare
    "spelling": (None, 0, 0),  # the same word delivered differently: nobody's error
    "sound": (None, 0, 0),  # cries and laughs: the files write them, the transcriber mostly doesn't
    "homophones": (None, 0, 0),  # the transcriber's guess at a name or a rare word: reported
    # Pairs that differ only in their sentence-final particles (Cantonese), by kind: a recogniser writes no tone, and
    # the subtitles write particles it drops. Reported: they are in the kinds' counts above.
    "particles": (None, 0, 0),
    "only_heard_outside": (None, 0, 0),  # heard where the subtitles have no line: a song's edge, a scene's murmur
    "heard_frac": ("higher", 0.01, 0),  # the share of the subtitles' sounds the transcript has
    "dt_abs_p90_ms": ("lower", 15, 0),  # same-word starts: a frame (20 ms) is the aligner's grain
    "dt_abs_median_ms": ("lower", 10, 0),
    "apart_share": ("lower", 0.005, 0),  # same word, over 300 ms apart: a line put on the wrong audio
    "starts_agree": ("higher", 0.03, 0),  # lines of one source starting with a line of the other: the cutting agrees
    # The comparison as it first counted, which is all a job recorded before the kinds has: 38 to 49% of its
    # disagreements were the comparison's own, and a cry heard and not written is one (taking sound lines out of
    # Ghost in the Shell E01's subtitles took its only-heard from 24 to 32). Reported.
    "strict": (None, 0, 0),
    # The lyrics (subtitle lines in music notes), counted apart from the dialogue the numbers above are of: the
    # transcript leaves out by design what the translation doesn't translate, songs among it, so Alice and Steve
    # S01E01's final song, left out, took its only-written from 305 to 353 and its heard share from 0.902 to 0.886 with
    # nothing heard worse. Reported.
    "sung": (None, 0, 0),
    # The job's own checks, by name (a check that fails is said whatever its number did).
    "check.alignment.fit": ("higher", 0.05, 0),  # the share of lines whose shift agrees with their neighbours'
    "check.alignment.confidence": (None, 0, 0),  # whether the aligner's model would have written it: not timing
    "check.alignment.unwritten": (None, 0, 0),
    "check.stray.unheard": (None, 0, 0),  # a sound left out where the transcript missed what was said: reported
    "check.alignment.local_fit": ("higher", 0.05, 0),  # the least share of 40 lines in a row that fit their shift
    "check.alignment.before_cue": ("lower", 0.02, 0),  # lines first found before their cue: mostly wrong when checked
    "check.coverage": ("higher", 0.02, 0),  # the translation's lines over the source's
    "check.translation.after_audio": ("lower", 0, 0),  # its lines after the audio's end, dropped (sync.drop_after)
    "check.unit.longest_s": ("lower", 1.0, 0),
    # A transcript's longest line as published, framed by its words (source_timing.asr_section): the lines its
    # source's longest_s measures, so it repeats that number (to rounding). Until 2026-11-24 a job noted
    # line.longest_s instead, of its lines as cut before alignment, which are longer (The Last Dance 550-850 s: 6.941 s
    # cut, 4.283 s published): a job against one of those compares neither, and two such jobs still compare theirs.
    "check.line.published_longest_s": ("lower", 0.5, 0),
    "check.line.longest_s": ("lower", 0.5, 0),
    "check.untimed.words": ("lower", 0, 0),
    "check.chars": (None, 0, 0), "check.questions": (None, 0, 0), "check.minutes": (None, 0, 0),
    "check.compare.heard_frac": (None, 0, 0), "check.compare.dt_p90_ms": (None, 0, 0),  # said under the comparison
    # What a rule did is what a change means to change: reported, never better or worse by its count.
    "rule": (None, 0, 0),
    "spend": (None, 0, 0),  # a rerun pays only for what changed: it says how much did, not how good it is
    "checks_failed": ("lower", 0, 0),
}


def measure_name(key: str) -> str:
    """The name in MEASURES of a number, by its key (numbers())."""
    parts = key.split(".")
    if parts[0] in ("rule", "spend"):
        return parts[0]
    if parts[0] == "check":
        return "check." + ".".join(parts[2:]).split("@")[0]
    return next((name for name in ("strict", "starts_agree", "sung", "particles") if name in parts), parts[-1])


def measure(key: str) -> tuple:
    """A number's entry in MEASURES; one the table doesn't name (a check the job newly notes) is only reported."""
    return MEASURES.get(measure_name(key), (None, 0, 0))


def numbers(c: dict) -> dict:
    """The scorecard's numbers, flat: {key: value}, None for what the job doesn't have. Keys: source.<variant>.<name>,
    translation.<variant>/<translation>.<name>, rule.<scope>.<rule>[.<reason>], check.<scope>.<name>[@<side>],
    checks_failed, compare.<name> (compare.sung.<name>: the lyrics'), spend.total and spend.<stage>."""
    out = {}
    for v, s in c["sources"].items():
        out.update({f"source.{v}.{k}": x for k, x in s.items() if k != "detail"})
    for vt, u in c["translations"].items():
        out.update({f"translation.{vt}.{k}": x for k, x in u.items()})
    for scope, found in c["rules"].items():
        for rule, n in found.items():
            if rule == "song_spans":
                out[f"rule.{scope}.song_spans"] = len(n)
                continue
            out[f"rule.{scope}.{rule}"] = n["n"]
            if len(n.get("by") or {}) > 1:  # a rule with one reason is its count
                out.update({f"rule.{scope}.{rule}.{reason}": k for reason, k in n["by"].items()})
    for ch in c["checks"]:
        scope = "/".join(p for p in (ch["variant"], ch["translation"]) if p) or "run"
        out[f"check.{scope}.{ch['name']}" + (f"@{ch['side']}" if ch.get("side") else "")] = ch.get("value")
    out["checks_failed"] = sum(not ch.get("pass") for ch in c["checks"])
    for k, x in (c["compare"] or {}).items():
        if k == "strict":
            out.update({f"compare.strict.{kind}": n for kind, n in (x or {}).items()})
        elif k == "starts_agree":
            out.update({f"compare.starts_agree.{v}": (s or {}).get("share") for v, s in x.items()})
        elif k in ("sung", "particles"):
            out.update({f"compare.{k}.{name}": n for name, n in (x or {}).items()})
        elif k != "apart" and not isinstance(x, dict):
            out[f"compare.{k}"] = x
    out["spend.total"] = c["spend"]["total"]
    out.update({f"spend.{k}": x for k, x in c["spend"]["stages"].items()})
    return out


def same_inputs(a: dict, b: dict) -> list[str]:
    """Why two jobs' inputs (inputs()) aren't the same: what differs, as text; [] when they are."""
    names = {"film": "the film file", "clip": "the clip", "duration_ms": "the audio's length",
             "audioTrack": "the audio track", "srcSubs": "the spoken-language subtitles", "trSubs": "the translation "
             "subtitles", "lang": "the spoken language", "target": "the gloss's language", "targetRegion": "the "
             "gloss's region", "trLanguage": "the translation subtitles' language"}
    out = [f"{what}: {b.get(k)!r}, then {a.get(k)!r}" for k, what in names.items() if a.get(k) != b.get(k)]
    for name in sorted(set(a.get("files") or {}) | set(b.get("files") or {})):
        x, y = (a.get("files") or {}).get(name), (b.get("files") or {}).get(name)
        if x != y and None not in (x, y):
            out.append(f"the extracted {name}: {y} bytes, then {x}")
    return out


def against(c: dict, before: dict) -> dict:
    """The scorecard `c` against that of the job `before`: {"job", "comparable", "why" (what differs in their
    inputs), "worse", "better", "changed"}: lists of {"key", "before", "now", "delta", "better" (which way is),
    "tolerance"}. worse: moved the wrong way past its tolerance; better: the right way, at all; changed: a number
    that is only reported and isn't what it was. A number either job doesn't have isn't compared."""
    differs = same_inputs(c["inputs"], before["inputs"])
    out = {"job": before["job"], "comparable": not differs, "why": differs, "worse": [], "better": [], "changed": []}
    if differs:
        return out
    was, now = numbers(before), numbers(c)
    for key in sorted(set(was) | set(now), key=order):
        x, y = was.get(key), now.get(key)
        better, amount, share = measure(key)
        if better is None and key.startswith("rule.") and (x is None) != (y is None):
            x, y = x or 0, y or 0  # a rule that decided nothing has no count: 0, where the other job has one
        if not isinstance(x, (int, float)) or not isinstance(y, (int, float)) or isinstance(x, bool) or x == y:
            continue
        if isinstance(y - x, float) and abs(y - x) < 0.0005:
            continue  # the same, as it is printed
        delta = round(y - x, 6)
        tolerance = round(max(amount, share * abs(x)), 6)
        row = {"key": key, "before": x, "now": y, "delta": delta, "better": better, "tolerance": tolerance}
        if better is None:
            out["changed"].append(row)
        elif (delta > 0) == (better == "higher"):
            out["better"].append(row)
        elif abs(delta) > tolerance:
            out["worse"].append(row)
    return out


def order(key: str) -> tuple:
    parts = ("source", "translation", "compare", "check", "checks_failed", "rule", "spend")
    head = key.split(".")[0]
    return (parts.index(head) if head in parts else len(parts), key)


def status(c: dict) -> int:
    """The score's exit status: 1 when an invariant fails, else 2 when a number moved the wrong way past its
    tolerance against the job before, else 0."""
    if not all(i["pass"] for i in c["invariants"]):
        return 1
    return 2 if (c.get("against") or {}).get("worse") else 0


def scored(run_dir, n=None, versus="prev") -> dict:
    """The scorecard of job n (default: the newest) of the run, with `against`: its comparison with the job before
    ("prev": the last job before it that has a bundle; a number: that job; "none": no comparison). against is None
    when there is no job to compare with."""
    r = Reading(run_dir, n)
    c = card(r)
    c["against"] = None
    if versus != "none":
        earlier = [k for k in reading.jobs(r.run_dir) if k < r.n]
        other = (earlier[-1] if earlier else None) if versus == "prev" else int(versus)
        if other is not None:
            c["against"] = against(c, card(Reading(run_dir, other)))
    c["status"] = status(c)
    return c


# As text.

def number(x, unit="") -> str:
    if x is None:
        return "n/a"
    if isinstance(x, float):
        return f"{x:.3f}".rstrip("0").rstrip(".") + unit
    return f"{x}{unit}"


def percent(share) -> str:
    return "n/a" if share is None else f"{100 * share:.1f}%"


def rule_text(found: dict) -> list[str]:
    out = []
    for rule, n in found.items():
        if rule == "song_spans":
            out.append("song spans " + ", ".join(f"{reading.span(a, b)} ({(b - a) / 1000:.0f} s)" for a, b in n))
        elif rule == "first_found_before_cue":
            out.append(f"first found before their cue {n['n']} of {n['of']} lines")
        else:
            by = f" ({', '.join(f'{k} {x}' for k, x in n['by'].items())})" if len(n.get("by") or {}) > 1 else ""
            out.append(f"{rule} {n['n']}{by}")
    return out


def moved_text(row: dict, tolerance: bool) -> str:
    said = f"; {row['better']} is better, tolerance {number(row['tolerance'])}" if tolerance else ""
    return (f"    {row['key']:<46} {number(row['before']):>9} -> {number(row['now']):<9} "
            f"({'+' if row['delta'] > 0 else ''}{number(row['delta'])}{said})")


def reported(row: dict) -> bool:
    """Whether a number that only changed is said in the text: not a check's (its value is in the checks) nor a
    stage's spend (the total is)."""
    return not row["key"].startswith("check.") and (not row["key"].startswith("spend.") or row["key"] == "spend.total")


def text(c: dict) -> str:
    """The scorecard for a reader, about 120 columns wide: what failed first."""
    out = []
    film = c["film"]
    versus = c.get("against")
    region = (c.get("inputs") or {}).get("targetRegion")
    gloss = f"{c['target']}-{region}" if region else c["target"]  # a Taiwan gloss: zh-TW
    out.append(f"{c['run']} job {c['job']} ({(c['created'] or '?')[:16].replace('T', ' ')} UTC, {c['state']})"
               + (f", against job {versus['job']}" if versus else ", against no job"))
    failed = [i for i in c["invariants"] if not i["pass"]]
    worse = (versus or {}).get("worse") or []
    out.append("SCORE: " + (f"{len(failed)} INVARIANT{'S' * (len(failed) != 1)} FAILED" if failed else
                            f"{len(worse)} number{'s' * (len(worse) != 1)} moved the wrong way past tolerance" if worse
                            else "ok"))
    out.append(f"  film     {film.get('path')}")
    out.append(f"           {clock(film.get('duration_ms'))} of audio" + (f", clip {film['clip']}" if film.get("clip") else "")
               + f"; {c['lang']}, translation subtitles in {c['tr_language']}, gloss in {gloss}; source: {c['source']}")
    layers = {v: made for v, made in c["engines"].items() if v != "code" and made}
    for v, made in (layers or {"the code's": c["engines"].get("code") or {}}).items():
        if made:
            out += wrapped(f"  engines  {v}: ", [f"{k} = {x}" for k, x in made.items()], sep="; ")
    git = c["git"]
    out.append(f"  code     {(git.get('commit') or '?')[:8]}{' (with uncommitted changes)' if git.get('dirty') else ''}")

    out.append("")
    out.append(f"INVARIANTS: {len(c['invariants']) - len(failed)} pass, {len(failed)} fail")
    for i in sorted(c["invariants"], key=lambda i: i["pass"]):
        out.append(f"  {'pass' if i['pass'] else 'FAIL'}  {i['name']}" + (f" ({len(i['detail'])})" if not i["pass"] else
                                                                        f" ({i['detail'][0]})" if i["detail"] else ""))
        if not i["pass"]:
            out += [f"        {d}" for d in i["detail"][:8]]
            if len(i["detail"]) > 8:
                out.append(f"        ... and {len(i['detail']) - 8} more (--json has them all)")

    if versus:
        out.append("")
        if not versus["comparable"]:
            out.append(f"AGAINST JOB {versus['job']}: not compared, the two were made from different inputs")
            out += [f"    {w}" for w in versus["why"]]
        else:
            out.append(f"AGAINST JOB {versus['job']}: {len(versus['worse'])} worse past tolerance, "
                       f"{len(versus['better'])} better, {len(versus['changed'])} changed that are only reported")
            for name, title in (("worse", "worse, past tolerance"), ("better", "better")):
                if versus[name]:
                    out.append(f"  {title}:")
                    out += [moved_text(row, name == "worse") for row in versus[name]]
            if said := [row for row in versus["changed"] if reported(row)]:
                out.append("  changed (neither way is better):")
                out += wrapped("    ", [f"{row['key']} {number(row['before'])} -> {number(row['now'])}"
                                        for row in said], sep="; ")

    limit = line_limit()
    out.append("")
    # A heading over every number, and over each group of them one more: the overlaps with the next line (all of
    # them, those whose cues overlap in the file, those alignment made) and what is unsaid (lines, words).
    labels = ["lines", "words", f">{limit:g} s", f"<{SHORT_LINE_S:g} s", "longest", "all", "in the file", "alignment's",
              "lines", "words"]
    widths = [5, 5, 4, 6, 7, 4, 11, 11, 6, 5]
    columns = lambda xs: "  ".join(f"{x:>{w}}" for x, w in zip(xs, widths))
    start = lambda k: 15 + sum(widths[:k]) + 2 * k  # where column k starts, after "  <source>    "
    out.append(f"{'SOURCES':<{start(5)}}{'overlap the next:':<{start(8) - start(5)}}unsaid:")
    out.append(" " * 15 + columns(labels))
    for v, s in c["sources"].items():
        out.append(f"  {v:<12} " + columns([s["lines"], s["words"], s["over_limit"], s["under_short"],
                                            f"{s['longest_s']:.2f}s", s["overlaps"], s["overlaps_file"],
                                            s["overlaps_made"], s["unsaid_lines"], s["unsaid_words"]]))
    out.append("  starts with no reason noted (boundaries.lines \"unknown\"): "
               + ", ".join(f"{v} {number(s['unknown_starts'])}" for v, s in c["sources"].items()))
    out += wrapped("  words of two scripts: ", [
        f"{v} {number(s.get('mixed_script'))}" + "".join(f" ({clock(x['t0'])} {x['text']})"
                                                         for x in (s.get("detail") or {}).get("mixed_script") or [])
        for v, s in c["sources"].items()], sep=", ")
    out.append("")
    out.append(f"TRANSLATIONS             units  no translation  no source  longest   pages  <{SHORT_PAGE_S:g} s  "
               f">{LONG_PAGE_S:g} s")
    for vt, u in c["translations"].items():
        out.append(f"  {vt:<22} {u['units']:>5}  {u['no_translation']:>14}  {u['no_source']:>9}  "
                   f"{u['longest_unit_s']:>6.2f}s  {number(u['pages']):>6}  {number(u['pages_short']):>6}  "
                   f"{number(u['pages_long']):>5}")
    if agreed := [(vt, u) for vt, u in c["translations"].items() if u.get("gloss_agree") is not None]:
        # the share of their words the gloss under them holds, the units sharing none, those past a sentence's end
        out += wrapped("  against the gloss: ", [f"{vt} holds {u['gloss_agree']:.2f}, none {u['gloss_none']}, past a "
                                                 f"sentence {u['gloss_crossed']}" for vt, u in agreed], sep="; ")
    out.append("")
    out.append("RULES (what each decided; `decisions RUN --rule=NAME` lists them)")
    for scope, found in c["rules"].items():
        out += wrapped(f"  {scope:<21} ", rule_text(found))
    out.append("")
    bad = [ch for ch in c["checks"] if not ch.get("pass")]
    out.append(f"CHECKS: {len(c['checks'])} noted, {len(bad)} failed")
    for ch in c["checks"]:
        if ch["name"] == "chars" or ch["name"].startswith("compare."):
            continue  # a size limit; and the comparison's two, said below
        scope = "/".join(p for p in (ch["variant"], ch["translation"]) if p) or "run"
        limit_text = f"{ch.get('op')} {number(ch.get('threshold'))}" if ch.get("threshold") is not None else "(no limit)"
        out.append(f"  {'pass' if ch.get('pass') else 'FAIL'}  {scope:<22} {ch['name']:<22} {number(ch.get('value')):>9} "
                   f"{limit_text}" + ("" if ch.get("applies", True) else "  (reported only)"))
        detail = ch.get("detail") or []  # stray.unheard's lines, as an invariant's are listed
        out += [f"        {line}" for line in detail[:8]]
        if len(detail) > 8:
            out.append(f"        ... and {len(detail) - 8} more (--json has them all)")
    out.append("")
    cmp = c["compare"]
    if not cmp:
        out.append("SOURCES COMPARED: not compared (not a run of both sources, or a job failed)")
    else:
        out.append("SOURCES COMPARED (the subtitles' words against the transcript's)")
        kinds = ", ".join(f"{k} {number(cmp[k])}" for k in ("different", "only-written", "only-heard"))
        out.append(f"  disagreements {number(cmp['disagreements'])} ({kinds}); homophones {number(cmp['homophones'])}; "
                   f"equal {number(cmp['equal'])}, spelling {number(cmp['spelling'])}, sound {number(cmp['sound'])}"
                   if cmp["disagreements"] is not None else
                   "  disagreements n/a: recorded before the comparison told its kinds apart")
        if (part := cmp.get("particles")) is not None:
            kinds = ", ".join(f"{k} {number(part[k])}" for k in ("different", "only-written", "only-heard"))
            alone = sum(part[k] for k in ("different", "only-written", "only-heard"))
            out.append(f"  particles alone: disagreements {number(alone)} ({kinds}), words "
                       f"{number(cmp['disagreements'] - alone)}; another tone: spelling {number(part['spelling'])}")
        if cmp.get("strict"):
            out.append("  as first counted (strict): " + ", ".join(f"{k} {number(x)}" for k, x in cmp["strict"].items()))
        apart = cmp.get("apart")
        out.append(f"  heard {percent(cmp['heard_frac'])} of the subtitles' sounds; heard where no subtitle line is: "
                   f"{number(cmp['only_heard_outside'])} words")
        if (sung := cmp.get("sung")) is not None:
            kinds = ", ".join(f"{k} {number(sung[k])}" for k in ("different", "only-written", "only-heard"))
            out.append(f"  lyrics (lines in music notes), counted apart: {number(sung['lines'])} lines, disagreements "
                       f"{number(sung['disagreements'])} ({kinds}), heard {percent(sung['heard_frac'])} of their sounds"
                       if sung["lines"] else "  lyrics (lines in music notes): none")
        out.append(f"  same-word starts differ by {number(cmp['dt_abs_median_ms'])} ms (median), "
                   f"{number(cmp['dt_abs_p90_ms'])} ms (90th percentile); over {APART_MS} ms apart: "
                   f"{percent(cmp['apart_share'])}" + (f" ({apart['n']} of {apart['of']})" if apart else ""))
        out.append(f"  line starts within {APART_MS} ms of one of the other source's: " + "; ".join(
            f"{v} {percent(a['share'])} ({a['n']} of {a['of']})" if a else f"{v} n/a"
            for v, a in cmp["starts_agree"].items()))
    out.append("")
    sp = c["spend"]
    out += wrapped(f"SPEND: ${sp['total']:.4f}{' (with an estimate)' if sp['estimated'] else ''}"
                   + (": " if sp["stages"] else ""), [f"{k} ${x:.4f}" for k, x in sp["stages"].items()])
    return "\n".join(out)


def main(argv) -> int:
    p = query.arguments("score", "The scorecard of one job of a run: invariants, what moved against the job before, "
                        "and every number. Exit status 1: an invariant failed; 2: a number moved the wrong way past "
                        "its tolerance.")
    p.add_argument("--against", default="prev", metavar="prev|N|none",
                   help="the job it is compared with: the one before it (default), job N, or none")
    args = p.parse_args(argv)
    if args.against not in ("prev", "none") and not args.against.isdigit():
        p.error("--against is prev, none or a job's number")
    try:
        c = scored(reading.find(args.run, args.runs), args.job, args.against)
    except reading.NoRun as e:
        print(e, file=sys.stderr)
        return 1
    print(json.dumps(c, ensure_ascii=False, indent=1) if args.json else text(c))
    return c["status"]
