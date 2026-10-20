"""Reading aids from a chat LLM, for languages whose script leaves out what learners need (langs.Aids): vowels
(Arabic, Persian, Urdu, Hebrew), stress (Russian, Ukrainian), a romanisation (Hindi, Urdu, and the rest).

Runs on the tokenised cues at alignment, and only adds to them: the aligner keeps the tokenizer's romanisation. A rewritten word ("form") must be the word itself once its marks are taken off, or it is dropped; a romanisation
must be Latin letters. Words the model gets wrong keep the tokenizer's values.
"""
import asyncio
import hashlib
import json
import re
import unicodedata
from pathlib import Path

import httpx

from .gloss import EXTRA, MODEL, URL
from .langs import spaced
from .credentials import api_key

CACHE = Path("work/cache/readings")
BATCH = 25  # cues per request

PROMPT = """You annotate {L} film subtitles for people learning {L}. For each word listed under each line, give
{wants}.

Annotate each word as it is used in its line. Keep the words exactly as listed, one answer per word, in order.
A romanisation is lowercase but for names, with no hyphens between syllables or capitals for stress, and letters
only: no digits for sounds (not "3" or "7").

{lines}

Reply with JSON only: {{"lines": [...{n} arrays, one per line, each with one answer per word, in order...]}}{shape}"""


def _bare(s: str) -> str:
    """Without combining marks or tatweel, NFC: what the word is once its vowel/stress marks are taken off."""
    return unicodedata.normalize("NFC", "".join(c for c in unicodedata.normalize("NFD", s)
                                               if not unicodedata.combining(c) and c != "ـ"))


def _prompt(lang, cues_words):
    aids = lang.aids
    form = aids.form and f"the same word, in the same {lang.name} letters, with {aids.form} added"
    wants = f"(a) {form} and (b) {aids.roman}" if form and aids.roman else (form or aids.roman)
    shape = ('\nEach answer is a pair ["(a)", "(b)"].' if aids.form and aids.roman else "\nEach answer is a string.")
    lines = "\n".join(f"{i}: {text}\n   words: {json.dumps([w.core for w in words], ensure_ascii=False)}"
                      for i, (text, words) in enumerate(cues_words))
    return PROMPT.format(L=lang.name, wants=wants, lines=lines, n=len(cues_words), shape=shape)


def _accept(lang, words, answers) -> list[tuple[str, str]] | None:
    """(form, roman) per word, "" where an answer fails its check; None if the answer doesn't fit the words."""
    aids = lang.aids
    if not isinstance(answers, list) or len(answers) != len(words):
        return None
    out = []
    for w, a in zip(words, answers):
        if aids.form and aids.roman:
            if not (isinstance(a, list) and len(a) == 2 and all(isinstance(x, str) for x in a)):
                return None
            form, roman = a
        elif isinstance(a, str):
            form, roman = (a, "") if aids.form else ("", a)
        else:
            return None
        form = unicodedata.normalize("NFC", form.strip())
        if _bare(form) != _bare(w.core):
            form = ""
        roman = roman.strip()
        if not re.fullmatch(r"[A-Za-zÀ-ɏ'’ʼ\- ]+", roman):
            roman = ""
        out.append((form if form != w.core else "", roman))
    return out


async def _batch(client, sem, lang, cues_words, tally):
    body = {"model": MODEL, "messages": [{"role": "user", "content": _prompt(lang, cues_words)}],
            "response_format": {"type": "json_object"}, "temperature": 0, "max_tokens": 16000, **EXTRA}
    for attempt in range(3):
        path = CACHE / f"{hashlib.sha256(json.dumps(body, sort_keys=True).encode()).hexdigest()}.json"
        if path.exists():
            res = json.loads(path.read_text())
        else:
            async with sem:
                r = await client.post(URL, json=body)
            if r.status_code == 429 or r.status_code >= 500:
                await asyncio.sleep(2 ** attempt)
                continue
            if r.status_code >= 400:
                raise RuntimeError(f"readings: {r.status_code} {r.text[:300]}")
            res = r.json()
            tally["cost"] += res.get("usage", {}).get("cost", 0) or 0
        try:
            lines = json.loads(re.search(r"\{.*\}", res["choices"][0]["message"]["content"], re.S).group(0))["lines"]
            assert isinstance(lines, list) and len(lines) == len(cues_words)
            out = [_accept(lang, words, a) for (_, words), a in zip(cues_words, lines)]
            path.write_text(json.dumps(res))
            if len(cues_words) == 1 or all(o is not None for o in out):
                return out
            # some lines miscounted: those again, on their own
            redo = [k for k, o in enumerate(out) if o is None]
            again = await asyncio.gather(*(_batch(client, sem, lang, [cues_words[k]], tally) for k in redo))
            for k, a in zip(redo, again):
                out[k] = a[0]
            return out
        except Exception:
            body["seed"] = attempt + 1
    if len(cues_words) > 1:
        h = len(cues_words) // 2
        return (await _batch(client, sem, lang, cues_words[:h], tally)
                + await _batch(client, sem, lang, cues_words[h:], tally))
    return [None]


async def _annotate(lang, cues_words):
    CACHE.mkdir(parents=True, exist_ok=True)
    tally = {"cost": 0.0}
    sem = asyncio.Semaphore(16)
    async with httpx.AsyncClient(timeout=300, headers={"Authorization": f"Bearer {api_key()}"}) as client:
        parts = await asyncio.gather(*(_batch(client, sem, lang, cues_words[k:k + BATCH], tally)
                                       for k in range(0, len(cues_words), BATCH)))
    return [a for p in parts for a in p], tally["cost"]


def annotate(lang, cues: list[tuple[str, list]]) -> dict:
    """Fill Word.kana (form) and Word.romaji (roman) for (cue text, words) pairs
    in place. Returns {"cost", "words", "forms", "romans"}: what it cost and how many words got each aid."""
    if not lang.aids:
        return {"cost": 0.0, "words": 0, "forms": 0, "romans": 0}
    todo = [(text, words) for text, words in cues if words]
    answers, cost = asyncio.run(_annotate(lang, todo))
    forms = romans = 0
    for (_, words), ans in zip(todo, answers):
        for w, (form, roman) in zip(words, ans or ()):
            w.kana, w.romaji = form, roman
            forms += bool(form)
            romans += bool(roman)
    n = sum(len(w) for _, w in todo)
    print(f"  reading aids for {n} words: {forms} rewritten, {romans} romanised, ${cost:.5f}", flush=True)
    return {"cost": cost, "words": n, "forms": forms, "romans": romans}
