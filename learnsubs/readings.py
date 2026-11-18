"""Reading aids from a chat LLM, for languages whose script leaves out what learners need (Lang.asks): vowels
(Arabic, Persian, Urdu, Hebrew), stress (Russian, Ukrainian), a romanisation (Hindi, Urdu, and the rest).

Runs on the tokenised cues at alignment, and only adds to them: the aligner keeps the tokenizer's romanisation. A
rewritten word ("form") must be the word itself once its marks are taken off (in Hebrew, with the vowel letters it
leaves out put back: _matres), or it is dropped; a romanisation must be Latin letters. Words the model gets wrong keep
the tokenizer's values.
"""
import asyncio
import hashlib
import json
import re
import unicodedata
from pathlib import Path

import httpx

from . import trace
from .gloss import EXTRA, MODEL, Tally, post
from .langs import ko_roman, spaced
from .credentials import is_offline, provider, sending

CACHE = Path("work/cache/readings")
BATCH = 25  # cues per request

# A name is read as the name (round 2026-11-18: Ра́хманинов for Рахма́нинов; the Hebrew names it now writes with a
# capital went from 4 to 37 of 4,436 words, though the sister שני Shani is still read "two" in 7 of 10 lines). Hebrew's
# transliteration is asked for in one scheme (languages.json): kh for ח and for כ without dagesh went from 349 of 797 to
# 784 of 791, ts for צ from 155 of 246 to 237 of 246.
PROMPT = """You annotate {L} film subtitles for people learning {L}. For each word listed under each line, give
{wants}.

Annotate each word as it is used in its line, and a name (of a person, a place) as that name is said, not as a word
it is spelt like. Keep the words exactly as listed, one answer per word, in order.
A romanisation is lowercase but for names, with no hyphens between syllables or capitals for stress, and letters
only: no digits for sounds (not "3" or "7").

{lines}

Reply with JSON only: {{"lines": [...{n} arrays, one per line, each with one answer per word, in order...]}}{shape}"""


def _bare(s: str) -> str:
    """Without combining marks or tatweel, NFC: what the word is once its vowel/stress marks are taken off."""
    return unicodedata.normalize("NFC", "".join(c for c in unicodedata.normalize("NFD", s)
                                               if not unicodedata.combining(c) and c != "ـ"))


def _clusters(s: str) -> list[str]:
    """Each letter of s (NFD) with the marks after it."""
    out = []
    for c in unicodedata.normalize("NFD", s):
        if out and unicodedata.combining(c):
            out[-1] += c
        else:
            out.append(c)
    return out


# Hebrew writes a vowel with a letter or without it (a mater lectionis): subtitles spell המוח "the brain", הכול
# "everything", שינויים "changes" with the vav or yod a pointed text leaves out, and the model points the word as a
# pointed text spells it (הַמֹּחַ, הַכֹּל, הַשִּׁנּוּיִים): 395 of the 4,424 Hebrew words of round 2026-11-18, dropped
# until then (of 402 that left a letter out, 7 were other words). The letters are put back so the word keeps its
# subtitle's spelling (languages.json "matres", the letters an `above` aid may leave out): a holam onto the vav it is
# then written with (הַמּוֹחַ), and a qamats said o too (עָצְמַת as עוֹצְמַת "strength"), a qubbutz as a shuruk
# (מְאוּבְחֶנֶת), a yod after its hiriq or tsere bare (הַשִּׁינּוּיִים), and a vav or yod doubled for a consonant bare
# before the pointed one (מִקְווֶה "mikveh", קַייֶּמֶת "exists").
HOLAM, QUBBUTZ, DAGESH = "\u05b9", "\u05bb", "\u05bc"
O = (HOLAM, "\u05b8", "\u05b3")  # holam, and qamats and hataf qamats, which a vav after them shows are said o
I = ("\u05b4", "\u05b5")  # hiriq and tsere, which a yod after them writes (חירשת "deaf", said chereshet)


def _matres(form: str, word: str, letters: str) -> str | None:
    """form with the `letters` (matres lectionis) that `word` spells and form leaves out put back, so that it is
    `word` once its marks are taken off; None if form isn't word less some of those letters, or if one would follow
    a letter without the vowel it writes: form is then another word (נגיד "let's say" pointed as נֶגֶד "against", ואני
    "and I" as אֲנִי "I")."""
    out, rest = [], _clusters(form)
    for ch in _bare(word):
        if rest and rest[0][0] == ch:
            out.append(rest.pop(0))
            continue
        if ch not in letters or not out:
            return None
        prev = out[-1]
        if prev[0] == ch:  # doubled: the vowel on the second
            out[-1:] = [ch, prev]
        elif rest and rest[0][0] == ch:
            out.append(ch)
        elif ch == "ו" and (o := next((m for m in O if m in prev), None)):
            out[-1:] = [prev.replace(o, ""), "ו" + HOLAM]
        elif ch == "ו" and QUBBUTZ in prev:
            out[-1:] = [prev.replace(QUBBUTZ, ""), "ו" + DAGESH]
        elif ch == "י" and any(m in prev for m in I):
            out.append(ch)
        else:
            return None
    return None if rest else unicodedata.normalize("NFC", "".join(out))


# A stress aid (languages.json "vowels": the letters a stress mark goes on) writes one acute (U+0301) on a vowel of
# each part of a word with more than one vowel, and may write a "stressed" letter for the one it stands for (ё for е),
# which is stressed itself. The model doesn't always: of the 7,038 Russian words of round 2026-11-18 it marked 123
# with one vowel ("Ну́" well, "во́т" here, "не́" not), one with a grave (U+0300, "перевелѝ" translated), one with two
# acutes ("отве́тственне́йшие" most responsible) and one with an acute beside its ё ("тяжёлу́ю" heavy).
ACUTE = "\u0301"


def _stress(form: str, word: str, aid) -> tuple[str, str | None]:
    """The stress-marked word that form gives, as the aid writes it ("" where form is more than word with its stress
    marked), and why it isn't form as given (None where it is)."""
    vowels, stressed = aid["vowels"], aid.get("stressed", "")
    plain = unicodedata.normalize("NFC", unicodedata.normalize("NFD", form).replace(ACUTE, ""))
    if len(plain) != len(word) or any(p != w and not (p.lower() in stressed and _bare(p) == w)
                                      for p, w in zip(plain, word)):
        return "", "not a stress mark"
    if sum(c.lower() in vowels for c in word) < 2:
        return plain, ("one vowel" if plain != form else None)
    parts, why = [], None
    for part in unicodedata.normalize("NFD", form).split("-"):
        if part.count(ACUTE) > 1:
            return "", "two stresses"
        if ACUTE in part and any(c.lower() in stressed for c in unicodedata.normalize("NFC", part)):
            part, why = part.replace(ACUTE, ""), f"stressed by {stressed}"
        elif ACUTE in part and _bare(part[part.index(ACUTE) - 1]).lower() not in vowels:
            return "", "not on a vowel"
        parts.append(part)
    return unicodedata.normalize("NFC", "-".join(parts)), why


def _prompt(lang, cues_words):
    marks, roman = lang.asks
    form = marks and f"the same word, in the same {lang.name} letters, with {marks} added"
    wants = f"(a) {form} and (b) {roman}" if form and roman else (form or roman)
    shape = ('\nEach answer is a pair ["(a)", "(b)"].' if marks and roman else "\nEach answer is a string.")
    lines = "\n".join(f"{i}: {text}\n   words: {json.dumps([w.core for w in words], ensure_ascii=False)}"
                      for i, (text, words) in enumerate(cues_words))
    return PROMPT.format(L=lang.name, wants=wants, lines=lines, n=len(cues_words), shape=shape)


def _accept(lang, words, answers) -> list[tuple[str, str]] | None:
    """(form, roman) per word, "" where an answer fails its check; None if the answer doesn't fit the words. A form
    refused or respelt is traced (`readings`), with why."""
    marks, romanised = lang.asks
    aid = getattr(lang, "aids", {}).get("above", {})
    matres = aid.get("matres", "")
    if not isinstance(answers, list) or len(answers) != len(words):
        return None
    out, notes = [], []
    for w, a in zip(words, answers):
        if marks and romanised:
            if not (isinstance(a, list) and len(a) == 2 and all(isinstance(x, str) for x in a)):
                return None
            form, roman = a
        elif isinstance(a, str):
            form, roman = (a, "") if marks else ("", a)
        else:
            return None
        form = unicodedata.normalize("NFC", form.strip())
        roman = roman.strip()
        if "vowels" in aid:
            form, why = _stress(form, w.core, aid)
            if why:
                notes.append({"text": w.core, "answer": a, "form": form, "why": why})
        elif _bare(form) != _bare(w.core):
            put = matres and _matres(form, w.core, matres)
            notes.append({"text": w.core, "answer": form, "form": put or "",
                          "why": "letters put back" if put else "another word"})
            form = put or ""
        if not re.fullmatch(r"[A-Za-zÀ-ɏ'’ʼ\- ]+", roman):
            roman = ""
        out.append((form if form != w.core else "", roman))
    for n in notes:
        trace.note("readings", **n)
    return out


async def _batch(client, sem, lang, cues_words, tally):
    body = {"model": MODEL, "messages": [{"role": "user", "content": _prompt(lang, cues_words)}],
            "response_format": {"type": "json_object"}, "temperature": 0, "max_tokens": 16000, **EXTRA}
    for attempt in range(3):
        path = CACHE / f"{hashlib.sha256(json.dumps(body, sort_keys=True).encode()).hexdigest()}.json"
        if path.exists():
            res = json.loads(path.read_text())
        elif is_offline() and attempt < 2:
            # An offline run (the debugger's): an answer that couldn't be used was never kept, so the run that paid
            # asked again, and kept that answer under the next seed's request (as gloss.gloss_batch looks for it).
            body["seed"] = attempt + 1
            continue
        else:
            sending("readings")  # an offline run stops here: the batch is counted, not asked
            res = await post(client, sem, body, "readings")
            tally.add(res)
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


async def _annotate(lang, cues_words, spend):
    CACHE.mkdir(parents=True, exist_ok=True)
    tally = Tally(spend)
    sem = asyncio.Semaphore(16)
    base, token = provider()  # gloss.post asks at base
    async with httpx.AsyncClient(timeout=300, base_url=base, headers={"Authorization": f"Bearer {token}"}) as client:
        parts = await asyncio.gather(*(_batch(client, sem, lang, cues_words[k:k + BATCH], tally)
                                       for k in range(0, len(cues_words), BATCH)))
    return [a for p in parts for a in p], tally.cost


# What writes an aid "by": "library", by its record's "library": a word -> the aid ("" for none).
LIBRARIES = {"ko_roman": ko_roman.romanise}


def _library(lang, cues) -> dict:
    """Fill the aids a library writes (`by`: "library") for (cue text, words) pairs in place; annotate's counts."""
    words = [w for _, ws in cues for w in ws]
    for where, aid in lang.aids.items():
        if aid.get("by") == "library":
            for w in words:
                setattr(w, where, LIBRARIES[aid["library"]](w.core))
    counts = {"cost": 0.0, "words": len(words), "forms": sum(bool(w.above) for w in words),
              "romans": sum(bool(w.below) for w in words)}
    print(f"  reading aids for {len(words)} words: {counts['forms']} rewritten, {counts['romans']} romanised, by "
          f"{', '.join(aid['library'] for aid in lang.aids.values() if aid.get('by') == 'library')}", flush=True)
    return counts


def annotate(lang, cues: list[tuple[str, list]], spend=lambda usd: None) -> dict:
    """Fill Word.above (form) and Word.below (roman) for (cue text, words) pairs in place: by a library (an aid "by":
    "library") or an LLM (Lang.asks). Returns {"cost", "words", "forms", "romans"}: what it cost and how many words
    got each aid. spend: called with each request's cost as it is paid."""
    if any(aid.get("by") == "library" for aid in getattr(lang, "aids", {}).values()):
        if any(lang.asks):
            raise ValueError(f"{lang.code}: aids by a library and by an LLM")  # not yet needed
        return _library(lang, cues)
    if not any(lang.asks):  # no aids, or its tokenizer or the aligner writes them
        return {"cost": 0.0, "words": 0, "forms": 0, "romans": 0}
    todo = [(text, words) for text, words in cues if words]
    answers, cost = asyncio.run(_annotate(lang, todo, spend))
    forms = romans = 0
    for (_, words), ans in zip(todo, answers):
        for w, (form, roman) in zip(words, ans or ()):
            w.above, w.below = form, roman
            forms += bool(form)
            romans += bool(roman)
    n = sum(len(w) for _, w in todo)
    print(f"  reading aids for {n} words: {forms} rewritten, {romans} romanised, ${cost:.5f}", flush=True)
    return {"cost": cost, "words": n, "forms": forms, "romans": romans}
