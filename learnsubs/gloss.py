"""A gloss: gloss.srt written from src.srt as a very direct translation of each cue into the viewer's language
(`target`, a langs.TRANSLATION_NAMES code), on the same timings.

Used when the viewer has no subtitles in a language they read, or alongside them. Cues go to a chat LLM in
batches, each with a few lines before it for context. The prompt names the script to write in, and an answer in
another script is asked for again (langs.wrong_script): on 2026-11-10 the model wrote Serbian in Latin letters every
time it wasn't told, and answered one of two identical Georgian requests in Russian (work/gloss-script).
"""
import asyncio
import hashlib
import json
import re
from pathlib import Path

import httpx
import pysubs2

from . import langs
from .text import load_cues
from .credentials import is_offline, provider, sending

MODEL = "deepseek/deepseek-v4-flash"
EXTRA = {"reasoning": {"enabled": False}}  # no thinking: keeps it cheap
CACHE = Path("work/cache/gloss")
BATCH = 30    # cues per request
CONTEXT = 4   # cues before the batch, shown but not glossed
ANSWERS = 4   # asked for, per batch, before a miscounted one is split up or one in the wrong script fails the gloss
ATTEMPTS = 5  # per request, 2, 4, 8 and 16 s apart, on transport errors, 408, 429 and 5xx

PROMPT = """You write a gloss of {L} film subtitles for people learning {L}: a very direct {T} translation of each line.

Translate as literally as readable {T} allows. Keep each {L} word's own meaning rather than an idiomatic
equivalent, keep the order of ideas where {T} permits, and don't add, drop or smooth over anything that is
said. Write the {T} in {S}. Keep names as they are. Each line is translated on its own; the lines before it are only context.

{context}Lines to translate (index: text):
{lines}

Reply with JSON only: {{"lines": [...{n} strings, one {T} line per index, in order...]}}"""


class Tally:
    """What requests have cost, each cost also passed to `spend` as it is paid (a job reports spend as it goes)."""

    def __init__(self, spend=lambda usd: None):
        self.cost, self.spend = 0.0, spend

    def add(self, res: dict):
        cost = res.get("usage", {}).get("cost", 0) or 0
        self.cost += cost
        self.spend(cost)


async def post(client, sem, body, what: str) -> dict:
    """The JSON response to a chat request, retrying transient failures a few times. what: for errors."""
    for attempt in range(ATTEMPTS):
        if attempt:
            await asyncio.sleep(2 ** attempt)
        try:
            async with sem:
                r = await client.post("chat/completions", json=body)  # at its base_url
        except httpx.TransportError as e:
            error = type(e).__name__
            continue
        if r.status_code in (408, 429) or r.status_code >= 500:
            error = f"{r.status_code} {r.text[:300]}"
            continue
        if r.status_code >= 400:
            raise RuntimeError(f"{what}: {r.status_code} {r.text[:300]}")
        return r.json()
    raise RuntimeError(f"{what}: {error}, {ATTEMPTS} times")


async def gloss_batch(client, sem, lang, tr, before, cues, tally: Tally):
    """tr: the langs.TrLang to translate into."""
    oneline = lambda c: c.text.replace("\n", " ")
    context = ("Context, the lines just before:\n" + "\n".join(oneline(c) for c in before) + "\n\n") if before else ""
    body = {"model": MODEL, "messages": [{"role": "user", "content": PROMPT.format(
                L=lang.name, T=tr.name, S=langs.script_name(tr.code), context=context, n=len(cues),
                lines="\n".join(f"{i}: {oneline(c)}" for i, c in enumerate(cues)))}],
            "response_format": {"type": "json_object"}, "temperature": 0, "max_tokens": 8000, **EXTRA}
    off = None  # why the last answer was in the wrong script, if that is what was wrong with it
    unkept = False  # in an offline run (the debugger's): a request of this batch's wasn't in the cache
    for attempt in range(ANSWERS):
        path = CACHE / f"{hashlib.sha256(json.dumps(body, sort_keys=True).encode()).hexdigest()}.json"
        if path.exists():
            res = json.loads(path.read_text())
        elif is_offline():
            # Not asked. An answer that couldn't be used was never kept, so the run that paid for this batch asked
            # again, and kept the answer it could use under that request (the next seed's), or under those for the
            # lines in smaller batches: they are looked for there, as that run went.
            unkept = True
            body["seed"] = attempt + 1
            continue
        else:
            sending("gloss")
            res = await post(client, sem, body, "gloss")
            tally.add(res)
        try:
            lines = json.loads(re.search(r"\{.*\}", res["choices"][0]["message"]["content"], re.S).group(0))["lines"]
            assert len(lines) == len(cues) and all(isinstance(s, str) for s in lines)
            lines, off = [s.strip() for s in lines], None
        except Exception:
            lines, off = None, None
        if lines is not None:
            off = langs.wrong_script(tr.code, lines)
            if not off:
                path.write_text(json.dumps(res))
                return lines
            print(f"  gloss: asked again, {off}", flush=True)
        body["seed"] = attempt + 1  # vary the request so the retry isn't identical
    if off:  # smaller batches wouldn't change the script, and a wrong one is no gloss
        raise RuntimeError(f"gloss: {off}, {ANSWERS} times")
    if len(cues) > 1:  # the model keeps miscounting: smaller batches
        h = len(cues) // 2
        return (await gloss_batch(client, sem, lang, tr, before, cues[:h], tally)
                + await gloss_batch(client, sem, lang, tr, (before + cues[:h])[-CONTEXT:], cues[h:], tally))
    if unkept:
        sending("gloss")  # offline, and no answer for this line is in the cache: counted, and Offline raised
    raise RuntimeError(f"gloss: no usable answer for line {cues[0].text!r}")


async def gloss_srt(d: Path, lang, progress=lambda done, total: None, target: str = "en",
                    spend=lambda usd: None) -> float:
    """gloss.srt from src.srt, in language `target`; supplied subtitles (tr.srt) are retained. Returns what it cost;
    spend is called with each request's cost as it is paid."""
    tr = langs.translation(target)
    CACHE.mkdir(parents=True, exist_ok=True)
    cues = load_cues(d / "src.srt", lang.clean)
    tally, done = Tally(spend), 0
    sem = asyncio.Semaphore(8)

    async def one(k):
        nonlocal done
        out = await gloss_batch(client, sem, lang, tr, cues[max(0, k - CONTEXT):k], cues[k:k + BATCH], tally)
        done += len(out)
        progress(done, len(cues))
        return out

    base, token = provider()
    async with httpx.AsyncClient(timeout=180, base_url=base, headers={"Authorization": f"Bearer {token}"}) as client:
        parts = await asyncio.gather(*(one(k) for k in range(0, len(cues), BATCH)))
    subs = pysubs2.SSAFile()
    for c, text in zip(cues, (s for p in parts for s in p)):
        if text:
            subs.append(pysubs2.SSAEvent(start=c.start, end=c.end, text=text.replace("\n", "\\N")))
    subs.save(str(d / "gloss.srt"))
    print(f"  gloss.srt glossed from {len(cues)} {lang.name} cues into {tr.name}, ${tally.cost:.5f}", flush=True)
    return tally.cost
