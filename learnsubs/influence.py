"""Translation<->src word influence with Jev (src: the spoken language, e.g. Japanese; the translation is in
any langs.TrLang, English by default; units call its side "tr": tr_words, tr_text).

1. merge_crossed: adjacent units whose translated lines borrow from each other's src lines get merged (never a
   gloss's, made line by line, nor a line that opens by repeating the one before it).
2. Each spoken translated word is asked which src word it is aligned with, and each src word which translated word
   (one choice question a word, the other side's allowed words and then the no-word option offered, two requests a
   unit: directions); the pairs the answers claim are kept, scored from both answers in 0..1 (claims.matrix). The
   pair modes, still selectable, ask a Score question for each translated×src word pair instead (unit_influence).
3. In the claims mode, each word the kept pairs leave out is given a host, a word of its own line it serves: by its
   language's rule (Lang.host) or by one choice question a word (hosts); the hosts kept join their words to the pairs'
   words, and each set of three words or more with a word on each side is a group (groups.py).

Questions name the translation's language as {T}; for English they are word for word what they were before
translations had other languages, so Jev's cache and scores for English are unchanged.

Repeated words need disambiguation, since Jev can't count reliably. Two reference modes:
  "num":    "the" (occurrence 2 of "the" in the English text)
  "prefix": the final "the" in this excerpt of the English text: "I saw the cat and the"
  "ctx":    every word quoted with its neighbours, e.g. 「１」 (in 「全艦 第１種戦闘配置」), so look-alikes
            ("1" vs the 1 of "Unit 01") are told apart; repeats also get their ordinal.
"""
import asyncio
import dataclasses
import json
import sys
import unicodedata
from pathlib import Path

from . import claims, groups, langs, trace
from .extract import WORK, load_config, section_lang
from .jev import Jev, score01

CTX = 3  # neighbours on each side quoted by the "ctx" reference mode
# Two neighbouring units' translations cross (merge_crossed) when one of its two answers is likely (over 0.5) and the
# two add up to this. Of the 36 merges four episodes made on one likely answer alone (both sources, the subtitles and
# the gloss), 21 were crossings read by eye (the translation reorders across the boundary), and their answers add up
# to 0.83 to 1.59; 15 were not (each line translates its own), and 14 of those add up to 0.56 to 0.74: one answer
# barely likely, 0.51 to 0.62, and the other 0.05 to 0.21. The other adds up to 0.89, at a cut that is no longer made.
CROSSED_SUM = 0.8
# Words repeated across a boundary are no evidence of a crossing (each line's translation has its own copy of them), but
# Jev reads them as one. On the 2026-11-18 corpus every merge of a pair whose second line opens with the words the first
# ended on, or with the two or more it began with, was each line translating its own: Federmesser (Russian TEDx) 8:15
# "...очень любивший музыку. | Любивший музыку — я всю жизнь..." ("...and very loving music. | Loving music — all my
# life I..."), twice, and 16:38 "...осмелеть. | Осмелеть. ..." ("...get bold. | Get bold. ..."); Link Click S01E01
# 14:52 "...谁愿意干这倒霉活 | 倒霉活" ("...who'd do this rotten job | Rotten job"); and S01E03's chant "龙阳龙阳 称霸球场 |
# 龙阳龙阳 势不可挡" ("Longyang Longyang, rule the court | Longyang Longyang, unstoppable"), five times: 9 merges, none
# a crossing, and none of the other 72 pairs merged in supplied subtitles (13 films) opens so. Words
# repeated anywhere else stay askable: Sebasi (Korean talk) 4:18 repeats "잠들어 있을 거야" ("will be asleep") at both
# lines' ends, and 1:49 opens both lines with one word alike (그래서, "so"), and the English reorders each's clauses.
ECHO_OPENING = 2  # words two lines must open with alike for the second to repeat the first's opening
ORDINAL = ["first", "second", "third", "fourth", "fifth", "sixth", "seventh", "eighth", "ninth", "tenth"]

# Question texts name the spoken language as {L} ("Japanese") and the translation's as {T} ("English").
TR_FROM_SRC = [
    "None: the {T} word takes none of its meaning from the {L} word",
    "Slight: only a minor nuance or grammatical hint of the {T} word comes from the {L} word",
    "Substantial: a large part of the {T} word's meaning comes from the {L} word",
    "Full: the {T} word is a direct translation of the {L} word",
]
SRC_TO_TR = [
    "None: the {L} word contributes nothing to the {T} word",
    "Slight: the {L} word contributes only a minor nuance or grammatical hint to the {T} word",
    "Substantial: the {L} word supplies a large part of the {T} word's meaning",
    "Full: the {T} word is a direct translation of the {L} word",
]

# Appended to each question by the "note" flag: Jev otherwise scores every occurrence of a repeated word alike.
REPEAT_NOTE = ("The same word can occur more than once in a text. Judge only these specific occurrences: "
               "if this {T} word translates a different occurrence of the same {L} word, the answer is None.")

# Alternative src->translation phrasings (mode flag of the same name), each with its own criteria.
PHRASINGS = {
    "aligned": (
        "In a word-by-word alignment of this translation, is the {T} word {en} aligned with the {L} word {src}?",
        ["Not aligned: the {T} word aligns with a different {L} word (or a different occurrence of the "
         "same word), or with nothing",
         "Weakly aligned: only a minor part of the {T} word's meaning comes from here",
         "Partly aligned: a large part of the {T} word's meaning comes from here",
         "Aligned: this is where the {T} word comes from"]),
    "gloss": (
        "If this translation were laid out as an interlinear gloss, with each {T} word written under the {L} "
        "word it translates, would the {T} word {en} be written under the {L} word {src}?",
        ["No: it would go under another {L} word (or another occurrence of the same word), or nowhere",
         "Barely: only a minor nuance or grammatical hint belongs here",
         "Partly: a large part of its meaning belongs here",
         "Yes: it goes right under this {L} word"]),
}

# Terse variant: criteria are repeated in every question, so they dominate the input tokens.
SHORT = ["none", "slight hint", "substantial part", "direct translation"]


def word_refs(words: list[str], lang, mode: str) -> list[str]:
    """Human-readable reference to each word, disambiguating repeats per `mode`. lang: a langs.Lang (spoken) or
    langs.TrLang (translation); None: English."""
    lang = lang or langs.translation("en")
    norm = [w.lower() for w in words] if lang.cased else list(words)
    q = lang.q
    text_name = f"{lang.name} text"
    joiner = lang.joiner
    refs, seen = [], {}
    for i, w in enumerate(words):
        seen[norm[i]] = seen.get(norm[i], 0) + 1
        if mode == "ctx":
            k = seen[norm[i]]
            ctx = joiner.join(words[max(0, i - CTX):i + CTX + 1])
            ordinal = (f"the {ORDINAL[k - 1] if k <= 10 else str(k) + 'th'} occurrence of "
                       if norm.count(norm[i]) > 1 else "")
            refs.append(f"{ordinal}{q(w)} (as in {q(ctx)})")
        elif norm.count(norm[i]) == 1:
            refs.append(q(w))
        elif mode == "num":
            k = seen[norm[i]]
            refs.append(f"{q(w)} (the {ORDINAL[k - 1] if k <= 10 else str(k) + 'th'} occurrence of {q(w)} "
                        f"in the {text_name})")
        else:
            prefix = joiner.join(words[:i + 1])
            refs.append(f"the final {q(w)} in this excerpt from the start of the {text_name}: {q(prefix)}")
    return refs


def labels(lang, tr):
    """(lang, tr) as named in questions. A translation into the spoken language itself (a Japanese gloss of
    Japanese) would make "the Japanese word" ambiguous: then they are the original and the translated Japanese."""
    tr = tr or langs.translation("en")
    if tr.name == lang.name:
        lang = dataclasses.replace(lang, name=f"original {lang.name}")
        tr = dataclasses.replace(tr, name=f"translated {tr.name}")
    return lang, tr


def _key(name: str) -> str:
    return name.lower().replace(" ", "_")


def _cores(unit):
    src = [w["core"] for w in unit["src_words"]]
    en = [w["core"] or w["surface"] for w in unit["tr_words"]]
    return src, en


def said_words(unit) -> list[str]:
    """A unit's src words as echoed() compares them: each word's core, case folded, without punctuation."""
    folded = (unicodedata.normalize("NFC", w.get("core") or "").casefold() for w in unit["src_words"])
    return [k for k in ("".join(c for c in f if unicodedata.category(c)[0] in "LNM") for f in folded) if k]


def echoed(a: list[str], b: list[str]) -> bool:
    """Whether line b (its said_words) opens by repeating line a, the line before it: with the words a ended on, or
    with the ECHO_OPENING or more that a began with."""
    n = min(len(a), len(b))
    return any(a[-k:] == b[:k] for k in range(1, n + 1)) or n >= ECHO_OPENING and a[:ECHO_OPENING] == b[:ECHO_OPENING]


async def together(aws) -> list:
    """The awaitables' results, run at once, as gather's. The first one to raise stops the others (cancelled, and
    awaited), and its error is raised: nothing goes on being paid for once the outcome is decided."""
    tasks = [asyncio.ensure_future(a) for a in aws]
    try:
        return await asyncio.gather(*tasks)
    finally:
        for t in tasks:
            t.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)


async def merge_crossed(jev: Jev, units: list[dict], lang, max_gap=2.0, max_len=15.0, tr=None, trace_dir=None):
    """Merge neighbours when a translated line translates content of the other unit's src line: two questions, one
    each way, whose answers together say so (CROSSED_SUM). The trace's influence.merge has the answers of each merge
    made ("crossed") and of each pair kept apart on one likely answer alone ("one-sided").
    Never asked: units of a gloss (marked "gloss" by pair.pair_section), whose lines each translate their own, so none
    is merged (one note, "gloss"); and a pair whose second line opens by repeating the first (echoed: "echo").
    tr: the translation's langs.TrLang (None: English). trace_dir: the directory's name its trace notes give (dir):
    a job scores its translations at once.

    The question about each pair of neighbours the walk could ask goes out at once first, once for each alike pair, and
    the walk takes the answers from Jev's cache: it only asks again about a pair that follows a merge (whose first unit
    is then the merged one), so a question asked ahead about the unit after a merged one is paid for and not used."""
    if any(u.get("gloss") for u in units):
        trace.note("influence.merge", dir=trace_dir, why="gloss")
        return units
    joiner = (tr or langs.translation("en")).joiner  # between the translated texts of merged units
    lines = {u["id"]: said_words(u) for u in units}  # as paired: the walk changes a unit it merges into in place
    named, tr = labels(lang, tr)
    L, key, T, tkey = named.name, _key(named.name), tr.name, _key(tr.name)

    async def crossed(a, b):
        state = {f"{key}_line_1": a["src_text"], f"{tkey}_line_1": a["tr_text"],
                 f"{key}_line_2": b["src_text"], f"{tkey}_line_2": b["tr_text"]}
        ans = await jev.ask(state, {
            "e1j2": {"type": "noul", "instructions":
                     f"Part of {T} line 1 is a translation of something said only in {L} line 2."},
            "e2j1": {"type": "noul", "instructions":
                     f"Part of {T} line 2 is a translation of something said only in {L} line 1."},
        })
        return ans["e1j2"]["noul"], ans["e2j1"]["noul"]

    def yes(answers):
        """Whether the two answers (how likely each way is, 0 to 1) say the lines cross: one of them likely, and
        the two together CROSSED_SUM: both likely enough, or one of them surely."""
        return max(answers) > 0.5 and sum(answers) >= CROSSED_SUM

    def askable(p, u):
        bilingual = p["src_words"] and p["tr_words"] and u["src_words"] and u["tr_words"]
        return bilingual and not limit(p, u)

    def limit(p, u):
        """What keeps two bilingual neighbours from being asked about (the trace's influence.merge), if anything."""
        if p["src_words"] and p["tr_words"] and u["src_words"] and u["tr_words"]:
            if not u["start"] - p["end"] < max_gap:
                return "gap"
            if not u["end"] - p["start"] < max_len:
                return "length"
            if echoed(lines[p.get("merged", [p["id"]])[-1]], lines[u["id"]]):
                return "echo"

    # Alike pairs (a line repeated) make the same request: asked at once, each would be paid for.
    ahead = {(a["src_text"], a["tr_text"], b["src_text"], b["tr_text"]): (a, b)
             for a, b in zip(units, units[1:]) if askable(a, b)}
    await together(crossed(a, b) for a, b in ahead.values())

    out, said = [units[0]], {}  # said: the answers each merged unit was made on, by the unit (the trace's)
    for u in units[1:]:
        p = out[-1]
        answers = await crossed(p, u) if askable(p, u) else None
        if answers and yes(answers):
            said.setdefault(id(p), []).append(list(answers))
            p["src_words"][-1]["surface"] = p["src_words"][-1]["surface"].rstrip() + lang.cue_sep
            # Crossed translations: every translated word may draw on every src word of the other unit.
            nsrc_p, nsrc_u = len(p["src_words"]), len(u["src_words"])
            p["allowed"] = [row + [1] * nsrc_u for row in p["allowed"]] + \
                           [[1] * nsrc_p + row for row in u["allowed"]]
            p.update(end=max(p["end"], u["end"]), src_text=p["src_text"] + lang.cue_sep + u["src_text"],
                     tr_text=p["tr_text"] + joiner + u["tr_text"], src_words=p["src_words"] + u["src_words"],
                     tr_words=p["tr_words"] + u["tr_words"], merged=p.get("merged", [p["id"]]) + [u["id"]])
        else:
            if trace.active() and (why := limit(p, u)):
                trace.note("influence.merge", dir=trace_dir, a=p.get("merged", [p["id"]])[-1], b=u["id"], why=why)
            elif answers and max(answers) > 0.5:  # one answer likely, and not enough with the other: kept apart
                trace.note("influence.merge", dir=trace_dir, a=p.get("merged", [p["id"]])[-1], b=u["id"],
                           why="one-sided", answers=list(answers))
            out.append(u)
    for k, u in enumerate(out):
        u["id"] = k
        if "merged" in u:
            trace.note("influence.merge", dir=trace_dir, into=k, **{"from": u["merged"]}, why="crossed",
                       answers=said[id(u)])
    return out


async def unit_influence(jev: Jev, unit: dict, lang, mode: str, **kw) -> list[list[float]]:
    """influence[en][src]; kw tr: the translation's langs.TrLang (None: English). Translated words that aren't
    spoken (empty core: a dialogue dash, "[door slams]") are shown
    but never asked about: their rows are 0."""
    said = [i for i, w in enumerate(unit["tr_words"]) if w["core"]]
    if len(said) == len(unit["tr_words"]):
        return await _influence(jev, unit, lang, mode, **kw)
    sub = dict(unit, tr_words=[unit["tr_words"][i] for i in said])
    if unit.get("allowed"):
        sub["allowed"] = [unit["allowed"][i] for i in said]
    rows = dict(zip(said, await _influence(jev, sub, lang, mode, **kw) if said else []))
    return [rows.get(i, [0.0] * len(unit["src_words"])) for i in range(len(unit["tr_words"]))]


async def _influence(jev: Jev, unit: dict, lang, mode: str, short=False, direction="both",
                     masked=True, repeat_note=False, phrasing=None, tr=None) -> list[list[float]]:
    """direction: "both" averages the two question directions; "en"/"src" use only one (half the cost).
    masked: skip word pairs whose cues don't overlap in time (unit["allowed"])."""
    code = lang.code
    lang, tr = labels(lang, tr)
    L, T = lang.name, tr.name
    src, en = _cores(unit)
    tr_from_src, src_to_tr = (SHORT, SHORT) if short else ([c.format(L=L, T=T) for c in TR_FROM_SRC],
                                                           [c.format(L=L, T=T) for c in SRC_TO_TR])
    src_ref, en_ref = word_refs(src, lang, mode), word_refs(en, tr, mode)
    state = {_key(L): unit["src_text"], _key(T): unit["tr_text"]}
    # Pairs from cues that are far apart in time are never asked about (they stay 0).
    ok = unit.get("allowed") if masked else None
    allowed = (lambda i, j: ok[i][j]) if ok else (lambda i, j: True)
    tail = " " + REPEAT_NOTE.format(L=L, T=T) if repeat_note else ""
    k = code  # question keys

    async def en_row(i):
        js = [j for j in range(len(src)) if allowed(i, j)]
        if not js:
            return [0.0] * len(src)
        ans = await jev.ask(state, {f"{k}{j}": {
            "type": "score", "criteria": tr_from_src,
            "instructions": f"How much of the meaning of the {T} word {en_ref[i]} comes from the "
                            f"{L} word {src_ref[j]}?" + tail} for j in js})
        return [score01(ans[f"{k}{j}"], len(tr_from_src)) if j in js else 0.0 for j in range(len(src))]

    async def src_col(j):
        is_ = [i for i in range(len(en)) if allowed(i, j)]
        if not is_:
            return [0.0] * len(en)
        if phrasing:
            tmpl, crit = PHRASINGS[phrasing]
            crit = [c.format(L=L, T=T) for c in crit]
            qs = {f"en{i}": {"type": "score", "criteria": crit,
                             "instructions": tmpl.format(L=L, T=T, src=src_ref[j], en=en_ref[i]) + tail}
                  for i in is_}
        else:
            crit = src_to_tr
            qs = {f"en{i}": {"type": "score", "criteria": crit,
                             "instructions": f"How much does the {L} word {src_ref[j]} contribute to the meaning "
                                             f"of the {T} word {en_ref[i]} in this translation?" + tail}
                  for i in is_}
        ans = await jev.ask(state, qs)
        return [score01(ans[f"en{i}"], len(crit)) if i in is_ else 0.0 for i in range(len(en))]

    if direction in ("both", "en"):
        rows = await asyncio.gather(*(en_row(i) for i in range(len(en))))
        if direction == "en":
            return [[round(x, 3) for x in r] for r in rows]
    cols = await asyncio.gather(*(src_col(j) for j in range(len(src))))
    if direction == "src":
        return [[round(cols[j][i], 3) for j in range(len(src))] for i in range(len(en))]
    return [[round((rows[i][j] + cols[j][i]) / 2, 3) for j in range(len(src))] for i in range(len(en))]


# The claims mode's two choice questions (directions), each word asked for its counterpart, with the no-word option
# offered last. These texts are exact: the evaluation was run on them, and Jev's answers move with the wording of the
# no-word option. Jev's cache finds an answer by the hash of the whole request, so one changed letter asks anew.
WHICH_SRC = "In a word-by-word alignment of this translation, which {L} word is the {T} word {w} aligned with?"
NO_SRC = "none: it aligns with no {L} word (the translator added it, or it is grammar the {L} does not say)"
WHICH_TR = "In a word-by-word alignment of this translation, which {T} word is the {L} word {w} aligned with?"
NO_TR = "none: no {T} word translates it (the translation leaves it out, or it is grammar the {T} does not say)"
# The host question (hosts): which word of its own line a word that shows no cell serves, the other words of that side
# offered and then the no-word option. {L} names the word's side. Exact too: the groups were measured with them.
WHICH_HOST = ("In this {L} line, the {L} word {w} belongs to a phrase. Which word is the head of that phrase: the "
              "content word it serves? (For a particle, preposition or article: the noun it marks. For an auxiliary, "
              "copula or subject pronoun: the main verb or predicate word. For a conjunction: the main word of what it "
              "introduces.)")
NO_HOST = "none: it stands alone (an interjection, a filler, or a word that serves no other word of the line)"


async def directions(jev: Jev, unit: dict, lang, mode: str, masked=True, tr=None):
    """(a, b, offered), the three matrices claims.matrix takes, [translated word][spoken word] over the whole unit:
    a[i][k] the probability translated word i's question gave spoken word k, b[i][k] the probability spoken word k's
    gave translated word i (0 where not asked), offered[i][k] 1 for each pair put in a question. Two requests, sent
    together: one question for each spoken translated word, and one for each spoken word, each offering the other
    side's words it is allowed (masked: unit["allowed"]; else every pair). Translated words that aren't spoken (empty
    core) are named in no question and offered to none, so their rows are 0; a side with no question isn't asked."""
    lang, tr = labels(lang, tr)
    L, T = lang.name, tr.name
    src, en = _cores(unit)
    src_ref, en_ref = word_refs(src, lang, mode), word_refs(en, tr, mode)
    state = {_key(L): unit["src_text"], _key(T): unit["tr_text"]}
    said = [i for i, w in enumerate(unit["tr_words"]) if w["core"]]
    ok = unit.get("allowed") if masked else None
    offered = [[0] * len(src) for _ in en]
    for i in said:
        for k in range(len(src)):
            offered[i][k] = 1 if not ok or ok[i][k] else 0
    to_src = {f"en{i}": {"type": "choice", "instructions": WHICH_SRC.format(L=L, T=T, w=en_ref[i]),
                         "criteria": {**{f"j{k}": src_ref[k] for k in ks}, "none": NO_SRC.format(L=L, T=T)}}
              for i in said if (ks := [k for k in range(len(src)) if offered[i][k]])}
    to_tr = {f"s{k}": {"type": "choice", "instructions": WHICH_TR.format(L=L, T=T, w=src_ref[k]),
                       "criteria": {**{f"e{i}": en_ref[i] for i in is_}, "none": NO_TR.format(L=L, T=T)}}
             for k in range(len(src)) if (is_ := [i for i in said if offered[i][k]])}

    async def ask(questions):
        return await jev.ask(state, questions) if questions else {}

    tr_said, src_said = await together([ask(to_src), ask(to_tr)])  # the answers, by question key
    a = [[tr_said[f"en{i}"]["probabilities"].get(f"j{k}", 0.0) if offered[i][k] else 0.0 for k in range(len(src))]
         for i in range(len(en))]
    b = [[src_said[f"s{k}"]["probabilities"].get(f"e{i}", 0.0) if offered[i][k] else 0.0 for k in range(len(src))]
         for i in range(len(en))]
    return a, b, offered


async def _hosted(jev: Jev, unit: dict, lang, mode: str, m, tr=None) -> dict:
    """hosts' entries, each with how its host was found: {side: {word: (host, p, how)}}, how "rule", "question" or
    "none" (nothing was asked), each side's words in order."""
    rule = lang.host
    unknown = tr is not None and tr.code == langs.UNDETERMINED
    lang, tr = labels(lang, tr)
    src, en = _cores(unit)
    said = [i for i, w in enumerate(unit["tr_words"]) if w["core"]]
    lit_tr = {i for i, row in enumerate(m) if any(v > 0 for v in row)}
    lit_src = {k for row in m for k, v in enumerate(row) if v > 0}
    found, requests = {}, []
    for side, named, words, pool, lit, text in (("src", lang, src, range(len(src)), lit_src, unit["src_text"]),
                                                ("tr", tr, en, said, lit_tr, unit["tr_text"])):
        refs = word_refs(words, named, mode)
        entries, questions = {}, {}
        for w in (w for w in pool if w not in lit):
            if not lit or len(pool) < 2 or (side == "tr" and unknown):
                entries[w] = (None, None, "none")
            elif side == "src" and rule and (h := rule(words, w)) != langs.ASK:
                entries[w] = (h, None, "rule")
            else:
                entries[w] = None  # from its answer, below
                questions[f"w{w}"] = {"type": "choice", "instructions": WHICH_HOST.format(L=named.name, w=refs[w]),
                                      "criteria": {**{f"j{x}": refs[x] for x in pool if x != w}, "none": NO_HOST}}
        found[side] = entries
        requests.append(({_key(named.name): text}, questions))

    async def ask(state, questions):
        return await jev.ask(state, questions) if questions else {}

    # A question left unanswered, or answered with an option it didn't offer, is answered none with no probability.
    for side, (_, questions), answers in zip(found, requests, await together(ask(*r) for r in requests)):
        for key, q in questions.items():
            a = answers.get(key) or {}
            if (c := a.get("choice")) not in q["criteria"]:
                a, c = {"probabilities": {}}, "none"
            found[side][int(key[1:])] = (None if c == "none" else int(c[1:]), a["probabilities"].get(c, 0.0),
                                         "question")
    return found


async def hosts(jev: Jev, unit: dict, lang, mode: str, m, tr=None) -> dict:
    """The hosts of the words of a unit that show no cell of its matrix m ([translated word][spoken word]), as
    groups.joined takes them: {"tr": {i: (host, p)}, "src": {k: (host, p)}}, of translated words the spoken ones. A host
    is a word of the same side, or None; p is the probability of the answer that gave it, None where none did.
    A spoken word is hosted by its language's rule where it has one (Lang.host) and the rule doesn't leave it to a
    question (ASK); every other word is asked, in one choice question a word, which word of its line it serves, the
    other words of its side offered (a translated word's: the other spoken translated words) and then the no-word
    option: one request a side, the side's line its state, the two sent together. Nothing is asked about a side of
    fewer than two words, about a translation of unknown language (langs.UNDETERMINED), nor in a unit where no word
    shows a cell, where no word could join one: those words have no host, (None, None). mode: the reference mode, as
    directions'; tr: the translation's langs.TrLang (None: English)."""
    found = await _hosted(jev, unit, lang, mode, m, tr=tr)
    return {side: {w: (host, p) for w, (host, p, _) in entries.items()} for side, entries in found.items()}


# Each word asked once for its counterpart, from both sides, and the pairs the answers claim kept (directions,
# claims.matrix). Over the unseen parts of the hand-annotated evaluation sets (eval/), as the player shows them, it
# lights 8.9% of the translated words that have no source where the pair questions lit 38.9% (ctx_srconly_aligned: a
# Score question for each pair, src->translation only, phrased as word alignment), and 94.7% of the sure links where
# they lit 97.8% (docs/superpowers/specs/2026-11-21-influence-claims-design.md). The words it leaves with no pair are
# given hosts, and the hosts it is sure of make the unit's groups, which the player shows when paused or in its
# Advanced view (hosts, groups.py; over the same parts a word with a sure link has one in its group 98 to 99% of the
# time: docs/superpowers/specs/2026-11-22-influence-groups-design.md).
# With the host questions it costs a little over half what the pair questions do (56% over the twelve sets' units,
# 61% on a whole film; the two directions alone 46% and 51%). The pair modes stay selectable (--modes) and make no
# groups; the stored jobs hold ctx_srconly_aligned's scores. Going back is the mode here, themes/default.json's method
# (jev_<mode>: render.py reads the scores and groups files it names), serve.ENGINES["influence"], and
# tests/events.json written again (EVENTS=write); new learnsubs then carry no groups.
DEFAULT_MODE = "ctx_claims"
EXPERIMENTS = ("ctx", "num", "num_nomask", "prefix", "num_short", "num_enonly", "num_srconly")
# The parts a mode is made of: a reference mode, then any of the flags score_units reads, joined by "_".
REFS = ("ctx", "num", "prefix")
FLAGS = ("short", "enonly", "srconly", "nomask", "note", "claims", *PHRASINGS)


async def score_units(jev: Jev, units, lang, mode, tr=None, scored=lambda unit: None, trace_dir=None):
    """Each unit's matrix, [translated word][spoken word]. scored: called with each unit as its scores come back.
    trace_dir: as merge_crossed. A mode with the claims flag asks each word for its counterpart (directions) and keeps
    the pairs claims.matrix does; the trace's influence.directions has both sides' answers, before the unit's
    influence.raw. No host is asked for: score_units_grouped's groups need them."""
    return (await _scored(jev, units, lang, mode, tr, scored, trace_dir, grouping=False))[0]


async def score_units_grouped(jev: Jev, units, lang, mode, tr=None, scored=lambda unit: None, trace_dir=None):
    """(score_units' matrices, {unit id: its groups} for the units that have any), the groups as groups.groups gives
    them: in a mode with the claims flag, each unit's words that show no cell are given hosts (hosts), and the trace's
    influence.hosts, after the unit's influence.raw, has each such word (its side, how its host was found, the host,
    the answer's probability, the word it reached and whether it was kept) and the groups. A pair mode makes none."""
    return await _scored(jev, units, lang, mode, tr, scored, trace_dir, grouping=True)


async def _scored(jev: Jev, units, lang, mode, tr, scored, trace_dir, grouping: bool):
    """score_units_grouped's two, the groups only where grouping (and the mode is a claims mode's)."""
    ref_mode, *flags = mode.split("_")
    direction = "en" if "enonly" in flags else "src" if "srconly" in flags else "both"
    made = {}

    async def one(u):
        if "claims" in flags:
            a, b, offered = await directions(jev, u, lang, ref_mode, masked="nomask" not in flags, tr=tr)
            trace.note("influence.directions", dir=trace_dir, unit=u["id"], a=a, b=b)
            m = claims.matrix(a, b, offered)
        else:
            m = await unit_influence(jev, u, lang, ref_mode, tr=tr, short="short" in flags, direction=direction,
                                     masked="nomask" not in flags, repeat_note="note" in flags,
                                     phrasing=next((f for f in flags if f in PHRASINGS), None))
        trace.note("influence.raw", dir=trace_dir, unit=u["id"], scores=m)
        if grouping and "claims" in flags:
            found = await _hosted(jev, u, lang, ref_mode, m, tr=tr)
            joined = groups.joined(m, claims.scores(a, b, offered),
                                   {side: {w: e[:2] for w, e in entries.items()} for side, entries in found.items()})
            made[u["id"]] = groups.groups(m, [(side, w, r) for (side, w), (r, kept) in joined.items() if kept])
            trace.note("influence.hosts", dir=trace_dir, unit=u["id"],
                       words=[{"side": side, "word": w, "how": how, "host": host, "p": p,
                               "reached": joined[(side, w)][0], "kept": joined[(side, w)][1]}
                              for side, entries in found.items() for w, (host, p, how) in entries.items()],
                       groups=made[u["id"]])
        scored(u)
        return m

    mats = await asyncio.gather(*map(one, units))
    return mats, {u["id"]: made[u["id"]] for u in units if made.get(u["id"])}


async def run_section(d: Path, lang, modes=(DEFAULT_MODE,), tr=None, spend=lambda usd: None, max_questions=None,
                      progress=lambda done, total: None):
    """modes: <ref mode>[_claims|_short|_enonly|_srconly|_<phrasing>|_nomask|_note]; each writes
    influence_jev_<mode>.json (and its .cost.json: what its answers cost, cached ones included, host questions too,
    for comparing modes). claims: each word asked for its counterpart (directions), and the mode also writes
    groups_jev_<mode>.json, {unit id: groups} for the units that have any (score_units_grouped); the others shape the
    pair questions, and nomask the claims questions too.
    tr: the language of the translation (tr.srt) as a langs.TrLang; None: English.
    spend: called with each new request's cost as it is paid, merging included.
    max_questions: ValueError before scoring if the units' word pairs are more than this.
    progress: called with (word pairs scored, of how many: those of the merged units, in each mode; host questions
    are not counted), once before scoring and then as each unit's scores and groups come back.
    What it prints starts with the directory's name: a job scores its translations together."""
    jev = Jev(spend=spend)
    try:
        units = json.loads((d / "units.json").read_text())
        units = await merge_crossed(jev, units, lang, tr=tr, trace_dir=d.name)
        merged = [u for u in units if "merged" in u]
        print(f"  {d.name}: merged {len(merged)} unit groups")
        (d / "units_merged.json").write_text(json.dumps(units, ensure_ascii=False, indent=1))
        questions = sum(len(u["src_words"]) * len(u["tr_words"]) for u in units)
        if max_questions is not None:
            trace.note("check", name="questions", dir=d.name, value=questions, op="<=", threshold=max_questions,
                       **{"pass": questions <= max_questions})
        if max_questions is not None and questions > max_questions:
            raise ValueError(f"these subtitles make {questions} word pairs to score, more than the {max_questions} "
                             "this much dialogue may")
        todo = [u for u in units if u["src_words"] and u["tr_words"]]
        done, total = 0, questions * len(modes)
        progress(done, total)

        def scored(u):
            nonlocal done
            done += len(u["src_words"]) * len(u["tr_words"])
            progress(done, total)

        for mode in modes:
            before = jev.cost_all
            mats, grouped = await score_units_grouped(jev, todo, lang, mode, tr=tr, scored=scored, trace_dir=d.name)
            out = {u["id"]: m for u, m in zip(todo, mats)}
            (d / f"influence_jev_{mode}.json").write_text(json.dumps(out))
            if "claims" in mode.split("_"):
                (d / f"groups_jev_{mode}.json").write_text(json.dumps(grouped))
            cost = jev.cost_all - before
            (d / f"influence_jev_{mode}.cost.json").write_text(json.dumps({"cost": cost}))
            print(f"  {d.name}: jev/{mode}: {len(todo)} units, cost ${cost:.4f}")
        print(f"  {d.name}: jev total: {jev.calls} calls ({jev.cached} cached), {jev.input_tokens} input tokens, "
              f"${jev.cost:.4f}")
    finally:
        await jev.close()


async def run_eval(d: Path, lang, modes):
    """Score the frozen evaluation units (eval/<section>/units_merged.json) without re-merging."""
    jev = Jev()
    try:
        units = [u for u in json.loads((d / "units_merged.json").read_text()) if u["src_words"] and u["tr_words"]]
        for mode in modes:
            before = jev.cost_all
            mats = await score_units(jev, units, lang, mode)
            (d / f"influence_jev_{mode}.json").write_text(json.dumps({u["id"]: m for u, m in zip(units, mats)}))
            (d / f"influence_jev_{mode}.cost.json").write_text(json.dumps({"cost": jev.cost_all - before}))
            print(f"  eval jev/{mode}: cost ${jev.cost_all - before:.4f}")
        print(f"  new spend ${jev.cost:.4f}, {jev.calls} calls ({jev.cached} cached)")
    finally:
        await jev.close()


def main():
    cfg = load_config()
    names = [a for a in sys.argv[1:] if not a.startswith("--")]
    modes = next((a.split("=", 1)[1].split(",") for a in sys.argv if a.startswith("--modes=")), None)
    if "--eval" in sys.argv:
        for name in names:
            print("eval influence", name)
            asyncio.run(run_eval(Path("eval") / name, section_lang(cfg, name), modes or ["num"]))
        return
    for sec in cfg["sections"]:
        if not names or sec["name"] in names:
            print("influence", sec["name"])
            modes = EXPERIMENTS if "--experiments" in sys.argv else modes or (DEFAULT_MODE,)
            asyncio.run(run_section(WORK / sec["name"], section_lang(cfg, sec["name"]), modes))


if __name__ == "__main__":
    main()
