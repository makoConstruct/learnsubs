"""A gloss: gloss.srt written from src.srt as a close translation of each cue into the viewer's language
(`target`, a langs.TRANSLATION_NAMES code), on the same timings.

Used when the viewer has no subtitles in a language they read, or alongside them. Cues go to a chat LLM in
batches, each with the lines just before and after it for context. The prompt names the script to write in, and an
answer in another script is asked for again (langs.wrong_script): on 2026-11-10 the model wrote Serbian in Latin
letters every time it wasn't told, and answered one of two identical Georgian requests in Russian (work/gloss-script);
told to write simplified Chinese characters, it wrote 3 batches of 141 in traditional (alicesteve-s01e01-en, s01e02-en).
A gloss asked for in Cantonese is also checked to be Cantonese (langs.judge_variety: cantonesedetect on the batch), as
the model often writes standard written Chinese, in the same traditional characters, instead: on E6's 30-line batches,
1 false alarm in 48 good batches and every batch with 6 or more written-Chinese lines in 30 caught
(work/chinese-support/experiments/e6-gloss, out/gate.md); in a real run, glossing a 495-line English episode into
Cantonese (Alice and Steve S01E01), 16 of 17 batches passed first time and 1 natural batch was labelled mixed four
times and kept (probably for 的確 "indeed", which uses a written-Chinese particle): 1 false alarm in 17, at a cost of 3
extra requests (work/chinese-varieties-4b/step4); a batch with no marker of either (neutral) passes too, with its
figures at langs.CANTONESE_PASSES. A batch it doesn't find Cantonese is asked again as one in the wrong script is,
but when the tries run out the last answer in the right script is kept: the check errs on short lines, and a gloss
shouldn't fail on it. A Cantonese batch's answer is cached under the request it answered, or, kept, under the last; a
run that finds it there, paying or not, asks for none before it.

A gloss in Latin script with a Han character in a line (langs.stray_han), which the script check lets through as the
rest of the line is Latin, is asked for again the same way, and when the tries run out the answer with the fewest such
lines is kept, cached as a kept Cantonese one is: a line is never dropped for it. On 2026-11-24, 10 of 7,921 saved
glosses into Latin script of Japanese, Mandarin and Cantonese lines held one (work/another-world-cc/p2): Another World's
rare particles copied ("She said this means hungry𡁜"), and words left untranslated by older models (腐海 "sea of
decay"). Asked again, Another World's batch held both particles at seed 1 and neither at seed 2.

The prompt asks for grammatical English in English word order: asked for a translation "as literal as readable
English allows", keeping "the order of ideas", the model sometimes wrote a whole batch word for word ("I young was",
"He to war went and died": tedx-federmesser-ru lines 60-89, 0 of 30 long lines with an article; Kan, Link Click), and
did again when the new prompt still said "literally". In round 2026-11-18, batches where fewer than a quarter of the
long lines had an article went from 15 to 9 on the 13 corpus films; a character's verbal tic (Chainsmoker Cat's にゃ,
"nya") is kept as often as before only because the prompt names it.

Told to keep fillers, the model took Chinese sentence particles for them and romanised them: "I already said it, aa,
there's more than one human ghost here, gaa", "We made a promise, gaa maa" (Another World, 2026-11-24). Counted on
every saved English gloss, a line whose gloss holds the romanisation of a particle its own source line ends a clause
with: Cantonese 2.4% to 16% of a run's lines (Another World's CantoCaptions subtitles 108 of 1,241, its transcript 32
of 1,251; The Last Dance's transcript up to 19 of 118), Mandarin 0.7% to 2.4% (Link Click, almost all "ah" for 啊:
"Daughter, ah"), Japanese 4 lines of 7,925 and Korean none of 4,627. So a gloss of Cantonese or Mandarin lines is told
a particle is grammar, not a filler (GRAMMAR), unless it is into Chinese, whose own particles are a gloss's right
words; every other source's request is as it was. On 12 batches of Another World's subtitles, 4 of its transcript and
4 of Link Click's, asked once each: lines holding one went from 85 of 360, 12 of 120 and 6 of 120 to 5, 1 and 1, the
5 all one batch's, in Jyutping with tone digits ("zaa3 maa3"); with three examples added, 10, 0 and 0, the 10 another
single batch's; the 24 lines that are an interjection alone (嗯, 喂, 哎吔) kept as one in every wording. Scratch:
work/another-world-cc/fix2/t3/, which may not last.

What the sentence leaves, a batch at a time, is caught as a Han character is: an English gloss of Cantonese lines with
a line that writes a particle in a spelling no English word has (langs.yue.romanised: a syllable of the particle table
with a tone digit, "zaa3", or gaa, laa, aa, wo, ge... at a clause's end, in a line whose source has a particle) is
asked for again, and when every answer has one, the answer with the fewest such lines is kept, after the fewest with a
Han character (`particles`). Mandarin's particles are left to the prompt, as their Pinyin (ba, ne, a, ma, la) are all
English words or sounds. One line is enough to ask again: on every
saved English gloss of Cantonese lines the check fired on no line that held no romanised particle (each of the 8
lines the line-by-line count missed was another particle's syllable, 𠸏 as "gwa", 咯 as "lok"), and none on the
experiment's 8 clean batches in any wording; under the sentence it fired on one batch of 20 (9 lines, tone digits),
which its cost of up to 3 more requests is worth. On the film's gloss under the sentence and that check (job.4's two
sources, 2026-11-24), what was left was those English spellings (17 lines: "Kenji ah", "..., lo.", "..., ha!", "So
strong, wa!"), so they count too, but only for their own particle, set off by a comma or after a name called: "ah"
only where the line has 啊, 吖 or 呀 after a word and no 啊 as a cry (走啊！啊！), never first nor after a sound
("Oh, ah, ah."). On every saved English gloss of Cantonese lines that fired on 132 of 5,196 lines, every one a
romanised particle by the line-by-line count. A name mid-line ("Mm, Kinji la. Aai,") is left out: a rule for it
would take "Kenji's here" too readily. Measured on the film again with both (2026-11-24): the check fired on 4 of
1,241 subtitle lines and 6 of 1,251 transcript lines, where it fires on 95 and 20 of job.4's; by the line-by-line
count 108 lines became 3 and 32 became 7 (not counting cries glossed as cries), at 25 more requests, with 3 batches
in each source kept after 4 asks; the transcript's 7 are all "..., ah".
"""
import asyncio
import hashlib
import json
import re
from pathlib import Path

import httpx
import pysubs2

from . import langs, trace
from .langs import han
from .ingest import given_turns
from .text import canon, load_cues
from .credentials import is_offline, provider, sending

# A dated snapshot, which won't change under its name. Chosen over deepseek-v4-flash on 2026-11-23 (work/gloss-model, six
# films): about as good a line gloss, the word glosses of an English film for a Chinese viewer far more often in simplified
# characters (20 of 485 units left without, against 120 and 140), twice the cost. It leaves a line without the
# punctuation its source line lacks (99% of Link Click's glossed lines, against about 30%).
MODEL = "deepseek/deepseek-v4.1-flash-1017"
# No thinking: keeps it cheap. Providers ignored: Alibaba refuses what it judges inappropriate (403 "Output data may
# contain inappropriate content", which post doesn't retry, so the whole gloss fails): 2 of Alice & Steve 2's 16 batches,
# every time, for sex and swearing that the 47 other endpoints all translated (work/gloss-model, 2026-11-23). The other
# mainland Chinese hosts passed those, and are left out in case they filter politics.
EXTRA = {"reasoning": {"enabled": False},
         "provider": {"ignore": ["alibaba", "baidu", "streamlake", "siliconflow", "antdigital"]}}
CACHE = Path("work/cache/gloss")
BATCH = 30    # cues per request
CONTEXT = 8   # cues before the batch, shown but not glossed
AFTER = 3     # and after it
ANSWERS = 4   # asked for, per batch, before a miscounted one is split up, one in the wrong script fails the gloss, or
              # one in the wrong variety is kept
ATTEMPTS = 5  # per request, 2, 4, 8 and 16 s apart, on transport errors, 408, 429 and 5xx

PROMPT = """You write a gloss of {L} film subtitles for people learning {L}: a close {T} translation of each line, read
beside it.

Stay close to the {L}: give each word the sense it has in its line, keep a word's own meaning rather than a looser
idiom, and don't add, drop or smooth over anything that is said: keep a speaker's interjections, fillers and verbal
tics (an ending a character puts on every line), romanised where {T} has no word for them.{grammar} But write every line as
grammatical {T}, in {T} word order, with the articles, linking verbs and pronouns {T} needs where {L} leaves them out:
"I was young", never "I young was". Translate greetings, slang and set phrases by what they mean where they are said,
not word by word. Keep the names of people and places as names, as {T} writes them. Write the {T} in {S}.

The lines follow each other in one film: read them together, as a sentence can run on from one line to the next, and
give a word the same sense throughout. Translate each line as one line of the gloss. In a line where turns start with
a dash ("- ... - ..."), each turn is a different speaker's: translate each turn on its own, after its dash.

{context}Lines to translate (index: text):
{lines}
{after}
Reply with JSON only: {{"lines": [...{n} strings, one {T} line per index, in order...]}}"""
# Said after the verbal-tics sentence for a gloss of Chinese lines (Cantonese or Mandarin) into a language not written
# in Chinese characters (GRAMMAR_FROM, grammar): told only to keep fillers, the model took sentence particles for them
# and romanised them ("We made a promise, gaa maa"; the module docstring has the figures). Not into Chinese, whose own
# particles (啊, 吧, 呢) are a gloss's right words, and which has no romanised syllable to forbid.
GRAMMAR = (" A particle that closes a sentence or a clause is grammar, not a filler: put its sense into the {T} wording, "
           "or leave it out where {T} has no way to say it, but never write it as a romanised syllable.")
GRAMMAR_FROM = frozenset({"yue", "zh"})


def grammar(lang, tr) -> str:
    """The sentence on particles for a gloss of `lang`'s lines into `tr` (GRAMMAR), or nothing."""
    return GRAMMAR.format(T=tr.name) if lang.code in GRAMMAR_FROM and tr.script not in ("Hans", "Hant") else ""


# Where a supplied line gives a speaker's turn: a dash at a row's start ("- 근데 하영아\n- 응?", replay-e01-ko), or after
# a sentence's end inside a row ("חברים יקרים, רוצים להיות בשמחה? -כן." Dear friends, want to be happy? -Yes., Kan;
# "Здорово! - Привет!" Hi! - Hello!, nofilms-1967-ru). Not a dash inside a sentence ("Снимать нельзя - туча большая."
# We can't film - a big cloud.), nor a hyphen inside a word.
TURN = re.compile(r"^[ \t]*[-–—][ \t]*|(?<=[.?!…])[ \t]+[-–—][ \t]*(?=\w)", re.M)


def turns(clean, given: dict[str, list[str]] | None = None):
    """A cleaner (lang.clean) that keeps a line's speakers apart: where a line holds two turns or more, each is cleaned
    on its own and written after a dash ("- 근데 하영아 - 응?"). Cleaned as one, the two read as one sentence, and its
    gloss joined them in 6 of the 18 such lines of replay-e01-ko ("But Hayoung – Yeah?" as "But Hayoung, huh?").
    given: the turns of lines whose dashes aren't in their text (ingest.given_turns: Chinese's, which zh.shown takes
    out), by the line's text (text.canon of it). Without them a Chinese line of two speakers was glossed as one
    sentence: Another World's "I think…" / "Kenji" as "I think... Kenji." (work/another-world-cc, aw30)."""
    def cleaner(text: str) -> str:
        rows = re.sub(r"{[^}]*}", "", text).replace("\\N", "\n")
        if given and (parts := given.get(canon(rows))):
            said = [c for part in parts if (c := clean(part))]
            return " ".join(f"- {c}" for c in said) if len(said) > 1 else clean(text)
        said = [c for part in TURN.split(rows) if (c := clean(part))]
        return " ".join(f"- {c}" for c in said) if len(said) > 1 and TURN.search(rows) else clean(text)
    return cleaner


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


def particles(lang, tr, cues, lines) -> int:
    """How many of `lines`, an English gloss of the Cantonese `cues`, write a sentence particle as a romanised syllable
    (langs.yue.romanised: only spellings that are no English word, "We made a promise, gaa maa"); 0 for any other
    gloss. Mandarin's are left to the prompt: its particles' Pinyin (ba, ne, a, ma, la) are English words or sounds."""
    if lang.code != "yue" or tr.code != "en":
        return 0
    from .langs import yue
    return sum(bool(yue.romanised(c.text.replace("\n", " "), line)) for c, line in zip(cues, lines))


async def gloss_batch(client, sem, lang, tr, before, cues, tally: Tally, after=()):
    """tr: the langs.TrLang to translate into. before, after: the cues around them, shown as context."""
    oneline = lambda c: c.text.replace("\n", " ")
    context = ("Context, the lines just before:\n" + "\n".join(oneline(c) for c in before) + "\n\n") if before else ""
    after_text = ("\nContext, the lines just after:\n" + "\n".join(oneline(c) for c in after) + "\n") if after else ""
    body = {"model": MODEL, "messages": [{"role": "user", "content": PROMPT.format(
                L=lang.name, T=tr.name, S=langs.script_name(tr), grammar=grammar(lang, tr), context=context, n=len(cues),
                after=after_text,
                lines="\n".join(f"{i}: {oneline(c)}" for i, c in enumerate(cues)))}],
            "response_format": {"type": "json_object"}, "temperature": 0, "max_tokens": 8000, **EXTRA}
    where = lambda b: CACHE / f"{hashlib.sha256(json.dumps(b, sort_keys=True).encode()).hexdigest()}.json"
    # A batch whose variety is checked: where each of its requests' answers is cached (the first has no seed). This code
    # caches one answer a batch, but in a cache code without the check wrote to, an answer under the first request can
    # sit beside one this code cached under a later request after reading the first and finding it not Cantonese: each
    # is read in turn. Either way, an answer under a later request means the run that cached it couldn't use those
    # before it: a run that pays isn't charged for them again, as an offline one isn't.
    # A batch in Latin script, whose lines are checked for Han characters (langs.stray_han), likewise, and so is one
    # in English of Cantonese lines, checked for romanised particles (particles) as well.
    ahead = (([where(body)] + [where({**body, "seed": a}) for a in range(1, ANSWERS)])
             if langs.checks_variety(tr.code) or tr.script == "Latn" else ())
    off = None  # why the last answer was in the wrong script, if that is what was wrong with it
    kept = None  # (lines, answer, attempt, why, label) of the last answer in the right script but not its variety
    # ((lines with a Han character, lines with a romanised particle), lines, answer, attempt, why) of the answer with
    # the fewest of them, Han characters first
    fewest = None
    unkept = False  # in an offline run (the debugger's): a request of this batch's wasn't in the cache
    for attempt in range(ANSWERS):
        path = where(body)
        if path.exists():
            res = json.loads(path.read_text())
        elif is_offline():
            # Not asked. An answer that couldn't be used was never kept, so the run that paid for this batch asked
            # again, and kept the answer it could use under that request (the next seed's), or under those for the
            # lines in smaller batches: they are looked for there, as that run went.
            unkept = True
            body["seed"] = attempt + 1
            continue
        elif any(p.exists() for p in ahead[attempt + 1:]):
            body["seed"] = attempt + 1  # a later request's answer is cached: not asked, as offline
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
            off = langs.wrong_script(tr.code, lines, tr.script)
            label, why = (None, None) if off else langs.judge_variety(tr.code, lines)
            stray = 0 if off or why else langs.stray_han(tr.script, lines)
            roman = 0 if off or why else particles(lang, tr, cues, lines)
            if not off and not why and not stray and not roman:
                path.write_text(json.dumps(res))
                return lines
            if why:
                kept = (lines, res, attempt, why, label)
            if stray or roman:
                why = "; ".join(
                    ([f"{stray} of {len(lines)} lines hold a Han character, not {langs.SCRIPTS[tr.script]['name']}"]
                     if stray else []) + ([f"{roman} of {len(lines)} lines hold a romanised particle"] if roman else []))
                if fewest is None or (stray, roman) < fewest[0]:
                    fewest = ((stray, roman), lines, res, attempt, why)
            print(f"  gloss: asked again, {off or why}", flush=True)
        body["seed"] = attempt + 1  # vary the request so the retry isn't identical
    if kept:  # the variety check errs on short lines: the last answer in the right script is better than none
        lines, res, attempt, why, label = kept
        if attempt < ANSWERS - 1 and is_offline():
            # Found under an earlier request, as code without the check cached it: the run that paid asked again,
            # and kept what it kept under the batch's last request, which isn't in the cache (counted, Offline raised)
            sending("gloss")
        path.write_text(json.dumps(res))  # under the batch's last request (the loop's last path), where a replay finds it
        trace.note("gloss.variety", t0=cues[0].start, t1=cues[-1].end, lines=len(cues), label=label, tries=ANSWERS)
        print(f"  gloss: kept, {why}, {ANSWERS} times", flush=True)
        return lines
    if fewest:  # a gloss with a copied character or a romanised particle in a line is better than none, and no line
        # is dropped
        (stray, roman), lines, res, attempt, why = fewest
        if attempt < ANSWERS - 1 and is_offline():
            sending("gloss")  # found under an earlier request, cached by code without the check: as above
        path.write_text(json.dumps(res))  # under the batch's last request, where a replay finds it
        if stray:
            trace.note("gloss.han", t0=cues[0].start, t1=cues[-1].end, lines=len(cues), han=stray, tries=ANSWERS)
        if roman:
            trace.note("gloss.particles", t0=cues[0].start, t1=cues[-1].end, lines=len(cues), particles=roman,
                       tries=ANSWERS)
        print(f"  gloss: kept, {why}, {ANSWERS} times", flush=True)
        return lines
    if off:  # smaller batches wouldn't change the script, and a wrong one is no gloss
        if unkept:
            sending("gloss")  # offline: the run that paid asked again, with a request not in the cache (counted)
        raise RuntimeError(f"gloss: {off}, {ANSWERS} times")
    if len(cues) > 1:  # the model keeps miscounting: smaller batches
        h = len(cues) // 2
        return (await gloss_batch(client, sem, lang, tr, before, cues[:h], tally, (cues[h:] + list(after))[:AFTER])
                + await gloss_batch(client, sem, lang, tr, (before + cues[:h])[-CONTEXT:], cues[h:], tally, after))
    if unkept:
        sending("gloss")  # offline, and no answer for this line is in the cache: counted, and Offline raised
    raise RuntimeError(f"gloss: no usable answer for line {cues[0].text!r}")


async def gloss_srt(d: Path, lang, progress=lambda done, total: None, target: str = "en",
                    spend=lambda usd: None, region: str | None = None) -> float:
    """gloss.srt from src.srt, in language `target` (in the words of `region`, one of its `regions`, where given);
    supplied subtitles (tr.srt) are retained. Returns what it cost; spend is called with each request's cost as it is
    paid."""
    tr = langs.translation(target, region=region)
    CACHE.mkdir(parents=True, exist_ok=True)
    cues = load_cues(d / "src.srt", turns(lang.clean, given_turns(d / "src.srt")))
    tally, done = Tally(spend), 0
    sem = asyncio.Semaphore(8)

    async def one(k):
        nonlocal done
        out = await gloss_batch(client, sem, lang, tr, cues[max(0, k - CONTEXT):k], cues[k:k + BATCH], tally,
                                cues[k + BATCH:k + BATCH + AFTER])
        done += len(out)
        progress(done, len(cues))
        return out

    base, token = provider()
    async with httpx.AsyncClient(timeout=180, base_url=base, headers={"Authorization": f"Bearer {token}"}) as client:
        parts = await asyncio.gather(*(one(k) for k in range(0, len(cues), BATCH)))
    lines = [s for p in parts for s in p]
    if tr.region is not None and tr.script == "Hant":
        # Taiwan's: a simplified character the batch's check let through, made traditional (the cache keeps the
        # model's own text, so a replay mends it again)
        lines = [han.mend_simplified(s) for s in lines]
    if tr.code == "yue":  # Cantonese as CantoCaptions spells it (揾 "look for", 傾偈 "chat"), mended so as above
        lines = [han.cantonese_spellings(s) for s in lines]
    subs = pysubs2.SSAFile()
    for c, text in zip(cues, lines):
        if text:
            subs.append(pysubs2.SSAEvent(start=c.start, end=c.end, text=text.replace("\n", "\\N")))
    subs.save(str(d / "gloss.srt"))
    print(f"  gloss.srt glossed from {len(cues)} {lang.name} cues into {tr.name}, ${tally.cost:.5f}", flush=True)
    return tally.cost
