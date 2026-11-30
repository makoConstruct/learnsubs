"""Idiom lines: for a gloss's spoken lines that say much more, or other, than their words, a natural translation of
the line, kept beside the gloss and shown under its line in the player's Advanced view.

A gloss (gloss.py) is a close translation, which keeps each word's own sense; a line carried by an idiom, a set phrase
or a figure of speech reads oddly in it, or misleads. So once a gloss is written, Jev is asked how idiomatic each of
its spoken lines is (`judge`: a score question a line, BATCH lines with their glosses a request), and a line at
IDIOMATIC or over is given an idiom line: the supplied subtitles' line, where the job has subtitles in the gloss's
language and one of their lines fits it (`fitting`, then `fits`), else one the gloss's model writes (`write`). A line
whose idiom line reads as its gloss gets none. Each idiom line is then scored against its spoken line as a translation
is (influence's claims mode, with its groups), so its words light and take their colours by their own links.

Calibrated 2026-11-30 on 622 lines (Nichijou 06 and 10 and Evangelion 3.33's Wunder clip in Japanese, Menus Plaisirs
in French), glossed into English. Jev's score is an expectation over the levels, so a line is counted at a level where
its score rounds to it: at Largely or over, a score of 0.5 or more (IDIOMATIC). Asked a line a request, with a first
wording that didn't say a cry is literal, Jev put 22 at Largely or over, many of them a cry alone (おわっ! "Whoa!" three times) or a note (BGM, 意味不明 "meaning
unclear"); with the wording here, batched 10 lines a request, 26 (4%): the puns and idioms (流しそうめんだけに水に流して
くれ, "since it's flowing somen, let it flow away", i.e. forgive me; ああいえばこういう, "say this and they say that",
always has a comeback; どんだけ涼しい子なんだい, "how cool a kid are you", how unflappable; Ça va fuser, "it'll shoot
off", it'll get heated; a parody of Bashō on the Mogami river), and most of the rest a garbled transcript of a song.
Asked a line a request with the same wording, 17, missing several of those; batched is a fifth of the requests. The
two together cost $0.02 for the 622 lines. Scratch: the session's scratchpad (cal/), which won't last.

The first build took IDIOMATIC as 2/3, the score of Largely exactly, which keeps 4 of those 26, and none of three
textbook idioms of Tange Sazen (1935), each batched at 0.55 to 0.56 with its close gloss: 宝の持ち腐れ ("a treasure
left to rot", a waste of a good thing), 開いた口がふさがらない ("the open mouth won't close", dumbfounded), 武士に二言は
ない ("a samurai has no second word", a samurai's word is his bond). At 0.5, 26 of the 622 (4%), and 101 of the 1,163
lines of Tange Sazen's rough transcript (9%), many of those a mishearing, as on the corpus clips.
"""
import asyncio
import dataclasses
import hashlib
import json
import re
from pathlib import Path

import httpx

from . import langs, trace
from .credentials import is_offline, provider, sending
from .jev import Jev, score01
from .text import canon, tokenize_tr

# The idiom question's levels, low to high. Its text is exact: Jev's cache finds an answer by the hash of the request.
LEVELS = [
    "Literal: its words, each in its plain sense, say what the line means (a cry, an interjection, a sound or a name "
    "alone is literal)",
    "Slightly figurative: a word or two is used in a set or figurative sense, but the words still give the meaning",
    "Largely idiomatic: an idiom, a set phrase, a pun or a figure of speech carries much of the meaning, which the "
    "words alone don't give",
    "Wholly idiomatic: what the line means can't be got from its words; translated word for word it would make no "
    "sense or would mislead",
]
QUESTION = ("How idiomatic is the {L} line: how far is what it means, where it is said, from what its words say one "
            "by one? A close {T} gloss of it is given.")
QUESTION_NUMBERED = ("How idiomatic is {L} line {n}: how far is what it means, where it is said, from what its words "
                     "say one by one? Its close {T} gloss is gloss {n}.")
IDIOMATIC = 0.5  # the score (0..1) from which a line is given an idiom line: one that rounds to Largely idiomatic or over
BATCH = 10  # lines a request, in `judge`'s batched form


def _key(name: str) -> str:
    return name.lower().replace(" ", "_")


async def judge(jev: Jev, lang, tr, lines: list[str], glosses: list[str], batch: int | None = None) -> list[float]:
    """How idiomatic each spoken line is, 0..1 (LEVELS' place over their number less one), from Jev: each line shown
    with its gloss (`glosses`, the same length) and the lines just before and after it. batch: that many lines a
    request, numbered, each asked about by its number (a request a line without it)."""
    L, T = lang.name, tr.name
    crit = [c.format(L=L, T=T) for c in LEVELS]
    q = QUESTION.format(L=L, T=T)
    near = lambda k: lines[k] if 0 <= k < len(lines) else ""

    async def one(k):
        state = {_key(L): lines[k], f"{_key(T)}_gloss": glosses[k], "line_before": near(k - 1),
                 "line_after": near(k + 1)}
        ans = await jev.ask(state, {"q": {"type": "score", "criteria": crit, "instructions": q}})
        return score01(ans["q"], len(crit))

    async def many(k0):
        ks = range(k0, min(k0 + batch, len(lines)))
        numbered = lambda xs: "\n".join(f"{k - k0 + 1}: {x}" for k, x in zip(ks, xs))
        state = {f"{_key(L)}_lines": numbered([lines[k] for k in ks]),
                 f"{_key(T)}_glosses": numbered([glosses[k] for k in ks]),
                 "line_before": near(k0 - 1), "line_after": near(ks[-1] + 1)}
        ans = await jev.ask(state, {f"l{k - k0 + 1}": {
            "type": "score", "criteria": crit, "instructions": QUESTION_NUMBERED.format(L=L, T=T, n=k - k0 + 1)}
            for k in ks})
        return [score01(ans[f"l{k - k0 + 1}"], len(crit)) for k in ks]

    if batch is None:
        return list(await asyncio.gather(*(one(k) for k in range(len(lines)))))
    parts = await asyncio.gather(*(many(k) for k in range(0, len(lines), batch)))
    return [s for p in parts for s in p]


# Supplied subtitles' line fits a spoken line when it translates that line alone: pairing gave it a unit of its own
# with no other spoken line (and the unit was never merged with a neighbour), and Jev says it translates all of the
# line and nothing more (FITS, over FIT_P).
FIT_QUESTION = "Does the {T} subtitle translate this {L} line: all of what the line says, and nothing more?"
FITS = {"all": "yes: it translates the whole line, and nothing from other lines",
        "part": "partly: it leaves out much of what the line says, or adds what other lines say",
        "other": "no: it translates something else"}
FIT_P = 0.5

MODEL = "deepseek/deepseek-v4.1-flash-1017"  # the gloss's (gloss.MODEL), with its EXTRA
CACHE = Path("work/cache/idiom")
WRITE_BATCH = 20  # idiom lines a request
ASKS = 3  # a batch's requests (seeds none, 1, 2) before its lines are left without idiom lines
PROMPT = """These are lines of a {L} film whose meaning is carried by an idiom, a set phrase, a pun or a figure of \
speech. People learning {L} read a close {T} gloss of each, which keeps each word's own sense, and beside it a natural \
{T} translation of what the line means where it is said. Write that natural translation of each line: as a {T} \
speaker would say it, an idiom by a {T} idiom of the same sense where {T} has one, else by its sense, about as long \
as the line. Keep the names as the gloss writes them. Write the {T} in {S}. Where the gloss already says what the \
line means as a {T} speaker would, give the gloss unchanged.

{lines}

Reply with JSON only: {{"lines": [...{n} strings, one {T} line per index, in order...]}}"""


def _same(a: str, b: str) -> bool:
    """Two lines alike but for case, spacing and punctuation: an idiom line that is its gloss is no idiom line."""
    bare = lambda s: re.sub(r"[\W_]+", "", s.casefold())
    return bare(a) == bare(b)


def _cues(u: dict) -> tuple[int, ...]:
    return tuple(sorted({w["cue"] for w in u["src_words"]}))


def fitting(gloss_units: list[dict], subtitle_units: list[dict]) -> dict[int, str]:
    """{gloss unit id: the text of the subtitles' unit that is paired with exactly the same spoken lines}, for each
    gloss unit whose spoken lines a subtitles unit has alone (one never merged, with words on both sides)."""
    by = {}
    for s in subtitle_units:
        if s["src_words"] and s["tr_words"] and "merged" not in s:
            by.setdefault(_cues(s), []).append(s)
    return {u["id"]: by[_cues(u)][0]["tr_text"] for u in gloss_units
            if u["src_words"] and len(by.get(_cues(u), ())) == 1}


async def fits(jev: Jev, lang, tr, pairs: list[tuple[str, str]]) -> list[bool]:
    """For each (spoken line, subtitle line), whether Jev says the subtitle translates all of the line and nothing more
    (FITS["all"] over FIT_P)."""
    L, T = lang.name, tr.name

    async def one(line, sub):
        ans = await jev.ask({_key(L): line, f"{_key(T)}_subtitle": sub},
                            {"fit": {"type": "choice", "instructions": FIT_QUESTION.format(L=L, T=T),
                                     "criteria": FITS}})
        return ans["fit"]["probabilities"].get("all", 0.0) > FIT_P

    return list(await asyncio.gather(*(one(line, sub) for line, sub in pairs)))


async def write(client, sem, lang, tr, items: list[dict], tally) -> list[str | None]:
    """A natural translation of each of `items` ({line, gloss, before, after}), or None where no answer could be used:
    WRITE_BATCH a request, each asked up to ASKS times for an answer with a line for each and in tr's script."""
    from .gloss import EXTRA, post

    async def batch(part):
        def entry(i, x):
            return (f"{i}: {x['line']}\n   close gloss: {x['gloss']}"
                    + (f"\n   the line before: {x['before']}" if x["before"] else "")
                    + (f"\n   the line after: {x['after']}" if x["after"] else ""))
        body = {"model": MODEL, "messages": [{"role": "user", "content": PROMPT.format(
                    L=lang.name, T=tr.name, S=langs.script_name(tr), n=len(part),
                    lines="\n".join(entry(i, x) for i, x in enumerate(part)))}],
                "response_format": {"type": "json_object"}, "temperature": 0, "max_tokens": 4000, **EXTRA}
        for attempt in range(ASKS):
            if attempt:
                body["seed"] = attempt
            path = CACHE / f"{hashlib.sha256(json.dumps(body, sort_keys=True).encode()).hexdigest()}.json"
            if path.exists():
                res = json.loads(path.read_text())
            else:
                if is_offline() and attempt < ASKS - 1 and any(
                        (CACHE / f"{hashlib.sha256(json.dumps({**body, 'seed': a}, sort_keys=True).encode()).hexdigest()}"
                         ".json").exists() for a in range(attempt + 1, ASKS)):
                    continue  # the run that paid used a later seed's answer
                sending("idiom")
                res = await post(client, sem, body, "idiom")
                tally.add(res)
            try:
                lines = json.loads(re.search(r"\{.*\}", res["choices"][0]["message"]["content"], re.S).group(0))["lines"]
                assert len(lines) == len(part) and all(isinstance(s, str) for s in lines)
            except Exception:
                continue
            lines = [s.strip() for s in lines]
            if langs.wrong_script(tr.code, lines, tr.script):
                continue
            path.write_text(json.dumps(res))
            return lines
        return [None] * len(part)

    CACHE.mkdir(parents=True, exist_ok=True)
    parts = await asyncio.gather(*(batch(items[k:k + WRITE_BATCH]) for k in range(0, len(items), WRITE_BATCH)))
    return [s for p in parts for s in p]


def idiom_unit(u: dict, text: str, cue: int, code: str) -> dict:
    """The gloss unit `u` with `text` as its translation, for scoring (influence.score_units_grouped): its words those
    of the idiom line, the `cue`-th of the idioms track, every pair allowed (one line, at the unit's times)."""
    words = [dict(dataclasses.asdict(w), cue=cue) for w in tokenize_tr(text, code)]
    return {**u, "tr_text": text, "tr_words": words, "allowed": [[1] * len(u["src_words"]) for _ in words]}


async def run(d: Path, lang, tr, subtitles: Path | None = None, spend=lambda usd: None) -> dict:
    """idioms.json in the gloss's directory `d` (its units_merged.json, glossed and scored), and what it holds:
    {unit id: {text, from ("subtitles" or "model"), influence, groups?}} for each unit given an idiom line, in order of
    the units. subtitles: the supplied subtitles' directory, where they are in the gloss's language (its
    units_merged.json), whose fitting lines are taken before any is written. Asks Jev and the gloss's model, each cost
    passed to `spend`. A unit's idiom line is its own natural line, with its own influence and groups (the claims
    mode's: influence.DEFAULT_MODE)."""
    from .gloss import Tally
    from .influence import DEFAULT_MODE, score_units_grouped

    units = [u for u in json.loads((d / "units_merged.json").read_text()) if u["src_words"] and u["tr_words"]]
    jev, tally = Jev(spend=spend), Tally(spend)
    try:
        lines, glosses = [u["src_text"].replace("\n", " ") for u in units], [u["tr_text"] for u in units]
        scores = await judge(jev, lang, tr, lines, glosses, batch=BATCH)
        flagged = [k for k, s in enumerate(scores) if s >= IDIOMATIC]
        texts, source = {}, {}
        if subtitles is not None and flagged:
            subs = json.loads((subtitles / "units_merged.json").read_text())
            found = fitting([units[k] for k in flagged], subs)
            ks = [k for k in flagged if units[k]["id"] in found]
            ok = await fits(jev, lang, tr, [(lines[k], found[units[k]["id"]]) for k in ks])
            for k, good in zip(ks, ok):
                if good:
                    texts[k], source[k] = found[units[k]["id"]].replace("\n", " "), "subtitles"
        asked = [k for k in flagged if k not in texts]
        if asked:
            near = lambda k: lines[k] if 0 <= k < len(lines) else ""
            base, token = provider()
            async with httpx.AsyncClient(timeout=180, base_url=base,
                                         headers={"Authorization": f"Bearer {token}"}) as client:
                written = await write(client, asyncio.Semaphore(8), lang, tr,
                                      [{"line": lines[k], "gloss": glosses[k], "before": near(k - 1),
                                        "after": near(k + 1)} for k in asked], tally)
            for k, text in zip(asked, written):
                if text and not _same(text, glosses[k]):
                    texts[k], source[k] = text, "model"
        kept = sorted(k for k in texts if not _same(texts[k], glosses[k]))
        scoring = [idiom_unit(units[k], canon(texts[k]), n, tr.code) for n, k in enumerate(kept)]
        mats, grouped = await score_units_grouped(jev, scoring, lang, DEFAULT_MODE, tr=tr, trace_dir=f"{d.name}/idiom")
    finally:
        await jev.close()
    made = {}
    for k, u, m in zip(kept, scoring, mats):
        made[str(u["id"])] = {"text": u["tr_text"], "from": source[k], "influence": m,
                              **({"groups": grouped[u["id"]]} if grouped.get(u["id"]) else {})}
    (d / "idioms.json").write_text(json.dumps(made, ensure_ascii=False))
    trace.note("idiom.lines", dir=d.name, lines=len(units), flagged=len(flagged),
               subtitles=sum(source[k] == "subtitles" for k in kept), written=sum(source[k] == "model" for k in kept),
               kept=len(kept), cost=jev.cost + tally.cost)
    print(f"  {d.name}: idiom lines for {len(kept)} of {len(units)} lines ({len(flagged)} judged idiomatic), "
          f"${jev.cost + tally.cost:.5f}", flush=True)
    return made
