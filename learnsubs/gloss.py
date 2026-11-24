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

A gloss of Chinese or Cantonese lines into a language in Latin letters writes the film's names one way (names_covered,
names_table, names_told). Told nothing of them, the model wrote each a batch at a time: on Another World's English
gloss (job.5, 2026-11-25), 77.7% of the places of its names in the human subtitles' lines, and 83.9% in the
transcript's, were in that name's commonest form, and 68 and 52 places in a Mandarin reading (古蘭 as "Gulan", 姜山 "Keung
Shan" as "Jiang Shan", 莫將軍 "General Mok" as "General Mo"); 健次 (Kenji) was also "Kinji" and "Jianci", 人鬼 "human-ghost"
also "people and ghosts". Link Click's names its English subtitles spell were written so at all 14 places, and the one
they don't, 朱总 (Boss Zhu), three ways.

So a table of the form each name takes is asked for once a gloss, from the names of the job's vocabulary.json
(vocab.film) its lines hold, keyed by what they hold (a transcript's name rewritten, by the form written), each shown
with one or two of its lines (film_names). A form that is an ordinary word gets no row unless the translation gave it:
one that can't be a name (Lang.nameable), or one a line was rewritten to that the splitter knows (Lang.lexical; on the
film that dropped only 亡魂 "dead soul", rewritten from a mishearing, whose row had been "souls" and cost every one of
its 10 lines "dead"). A name a translation in Latin letters spells in the gloss's own language takes that spelling
unasked ("spelt"). The request (NAMES_ASK) says in what order to choose: a foreign name by its own spelling, a
nickname, place, title or coined term of ordinary words by its meaning, any other name romanised as the film's
language's names are (Cantonese as Hong Kong names are spelt, never Jyutping's letters or pinyin; Mandarin in pinyin),
with examples from no film it was measured on, their renderings in English only for a gloss in English. Asked without
that order, it wrote the transcript's names in Jyutping (31 forms with its letters: 賢叔叔
"Uncle Jin", 姜山 "Goeng Saan") and gave 7 of the 22 names both jobs hold the same form in both jobs' tables; with it,
no such form and 17 (19 and 17 at two other seeds); shown the written-Chinese subtitles beside each line as well, it
went back to Jyutping (2 of 22). One wording asked three times agreed with itself on 23 of 30 and 57 of 67 names, and
where it didn't, two of the three nearly always had the better form (花城 "Fa Shing" once, "Flower City" twice), so it
is asked three times (NAMES_SEEDS) and a name takes the form two or three agree on (case, hyphens, spacing and a
leading "the" folded), else the first's, spelt as the agreeing askings spell it most often (the first's on a tie:
"human ghost" from "Human Ghost", "human ghost", "human ghost", where the first's spelling had put capitals in 58
lines), and keeping a leading "the", in lower case, when an agreeing asking gave one (with four askings or more, a
tie of two groups could take it from the other group; with three it can't happen).

The answers are model output pasted into later prompts, so a form that can't be a name's counts for nothing for that
name (_form): it may hold only Latin letters with their combining marks, digits, spaces and ' ’ ʻ ʼ - . · (O'Brien,
Jean-Luc, R2-D2, Hawaiʻi, Xiʼan, Łódź), a letter at least, be no article alone ("The"), not be the name itself, and be
at most NAMES_LONGEST characters, so no line break of any kind, control or invisible character, bracket or other mark
can reach a prompt. Given "阿明 (Ah Ming)", a model that follows its rows had every batch holding the name asked again
for its Han character, and given a name as its own form, failed the gloss of lines that are the name alone. A few
plain words can still be a form ("ignore all names"); that is accepted, as the film's own lines, in every prompt too,
are words of the same kind. A name given twice in an answer takes its first form, and one written in the other Han
script than asked is the name asked. An asking whose answer gives no usable form is asked again under its next seed
(NAMES_TRIES requests in all, NAMES_AGAIN apart, as vocab._ask asks), and only a usable answer is cached; an offline
run walks the same seeds, and an asking with none cached counts for nothing there as it did in the run that paid,
without raising. An asking with none usable, or a request that failed, counts for nothing, and with no asking usable
the gloss is asked as it was.

Each batch is then told the rows of the names in its lines and context lines, after the prompt's sentence on names,
to be written in that form "with or without its article and in the plural as the sentence needs" (NAMES_TOLD); one
with none is asked as it was. On 12 batches
of the subtitles, 4 of the transcript and 4 of Link Click, told their rows of a table (the order-less wording's),
every name place was in the table's form (132, 50 and 12), against 84%, 100% and 75% in the commonest form told
nothing; told only the names' characters and how to write them, the Mandarin readings fell from 33 to 7 and 12 to 3,
but the batches still disagreed; told the whole table, 89 of 138 lines of batches with few names were reworded,
against 62 told their own rows and 57 by a seed alone. Lines with a romanised particle stayed as they were (11, 3 and
0, against 10, 2 and 0). On the whole film, the first version (names-1) put 462 of 484 and 352 of 367 name places in
the table's form, or the commonest where the name has no row; the Mandarin readings went from 68 to 32 and 52 to 14,
all forms the table chose; and lines with a romanised particle were 2 and 9 (4 and 7 before). But its forms came as
titles ("The Beyond", "Ghost Bud"), pasted in as proper names: "I come from Beyond", "Why do people have Ghost Bud?",
where the gloss had written "the world beyond" and "the ghost sprout". Its article then left out of the form, and
each batch told to give a form "the article and plural English needs", the place name stood bare in every line
("went to Beyond", "this place is Beyond", from the askings' "The Beyond", "the Beyond", "the Beyond"), while
"World Beyond" was written "the World Beyond" 10 times of 11: the model adds an article to a common noun's phrase,
not to what looks like a bare proper name. So a form keeps the article its agreeing askings gave it, in lower case
("the Beyond"), and a batch is told it may drop it where the sentence needs (an address: "Heavenly Maiden, save
us"); nothing is put in lower case by rule but the article. A line asking the table for each form "as it stands in
the middle of a sentence, without a leading article" (a term in lower case, a name capitalised) was tried on the
whole film on
2026-11-25 and withdrawn: it mended the terms' case (man-ghost, ghost sprout) and 段兄 as "Brother Tuen", but
romanised names that plainly mean something, three askings of three (花城 "Fa Shing" for Flower City, 天女 "Tin Nui"
for Heavenly Maiden, 黑天 "Hak Tin" for Black Sky, 小麥村 "Siu Mak Village" for Wheat Village), and gave 彌山 a
Japanese reading it doesn't have ("Mount Miroku"). The table's forms are the model's choices: one way within a film,
but not the same from one wording, or one asking, to another; the wording measured to give the better ones is kept,
and its request is pinned. As built (names-3), on the whole film glossed from the supplied Cantonese subtitles and
from the transcript: 478 of 484 and 356 of 367 name places in the table's form (or the commonest, for a name with no
row), 416 of 417 and 313 of 315 of those with a row; 32 and 14 places with a Mandarin reading, each a form the table
chose (Gulan, Mount Mi, Brother Duan, Hedi); and no fewer romanised particles (3 lines, and 14 where the same detector
found 7 before, 7 to 14 over five glossings of those lines).

The table is written beside gloss.srt (NAMES_FILE) and traced (gloss.names: each name, its form, and how it was
decided: "spelt", "3 of 3", "2 of 3" or "first"). Limits: a name is told to a batch where its characters stand, inside
a longer name too (人鬼 "human-ghost" for a line of 人鬼大神, the Human-Ghost Great God), and a compound or title no list
holds (人鬼大神, 父王 "Father King") has no row and still varies; a form's article is its askings' (one they gave
without it is written bare); and Lang.lexical knows some real names too (北京 Beijing, 香港 Hong Kong, 閻王 King Yama,
嫦娥 Chang'e), so a mishearing rewritten to one of them gets no row, as 亡魂 doesn't. Open: the table's own forms in a Mandarin reading (古蘭
"Gulan", 彌山 "Mount Mi", 段兄 "Brother Duan", 赫迪 "Hedi"), now one way throughout. Not covered: a gloss in another script
(Chinese, Japanese, Korean, Cyrillic), and a job with no vocabulary.json, which only a job that made the source in the
same run has (not one resumed after preemption, nor a gloss added to a stored source): their requests are as they
were. Scratch: work/another-world-cc/fix2/t7/, which may not last.
"""
import asyncio
import hashlib
import json
import re
import unicodedata
from pathlib import Path

import httpx
import pysubs2

from . import langs, trace
from .langs import han
from .ingest import given_turns
from .text import canon, load_cues
from .credentials import Offline, is_offline, provider, sending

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
not word by word. Keep the names of people and places as names, as {T} writes them.{names} Write the {T} in {S}.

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


# The film's names, one form each (module docstring): a table asked for once a gloss (NAMES_ASK, at each of
# NAMES_SEEDS), and a batch told the rows of the names in its lines and context lines (NAMES_TOLD, after the prompt's
# sentence on names). Only for a source with the vocabulary step (Lang.knowing: Chinese, Cantonese) glossed into a
# language in Latin letters (names_covered). The table is written beside gloss.srt (NAMES_FILE).
NAMES_FILE = "gloss.names.json"
NAMES_SEEDS = (0, 1, 2)
NAMES_ASK = """These are names and terms of a {L} film, listed by a program from its lines, each with one or two lines it is in{spelt_note}. A close {T} translation of the film's lines, for people learning {L}, will write each of them one way throughout. Give the form to write each in, in {T}, by the first of these that fits it:
1. A foreign name by its own spelling: {foreign}.
2. A nickname, place, title or coined term made of ordinary words, by its meaning{meant}.
3. Any other name, such as a person's given name or surname, {roman}.{spelt_rule}
Some entries may be no name at all, but a word the program misheard or took for one: give such an entry the {T} for what it is in its lines, never a romanisation of it.

{items}

Reply with JSON only: {{"names": [[entry, form], ...one row for each entry, in order...]}}"""
NAMES_TOLD = (" This film writes its names and terms so: {rows}. Write each of them in that form every time, with or "
              "without its article and in the plural as the sentence needs.")
# A form's leading article, folded when the askings are compared, and kept, in lower case, when an agreeing asking
# gave it (names_decided). Not English's "a": 阿明 is romanised "A Ming".
NAMES_ARTICLES = {"en": ("the",)}
# The three points' examples, by the script of the film's lines; the renderings in English only for a gloss in English
# (a German gloss isn't told to write "Big Head"). None is a name of a film the table was measured on.
_FOREIGN = ("a Japanese name written in Chinese characters by its Japanese reading (田中 as Tanaka), a Western one as "
            "its own language spells it")
_JOHN = {"Hant": " (約翰 as John)", "Hans": " (约翰 as John)"}
_MEANT = {"Hant": ": 大頭 as Big Head, 白雲鎮 as White Cloud Town, 三叔 as Third Uncle",
          "Hans": ": 大头 as Big Head, 白云镇 as White Cloud Town, 三叔 as Third Uncle"}
_ROMAN = {"yue": "romanised as Hong Kong names are spelt in {written} (陳 as Chan, 張 as Cheung, 郭 as Kwok, 志明 as Chi "
                 "Ming, 嘉欣 as Ka Yan, 美玲 as Mei Ling, never {meaning}): y where Jyutping writes j, ch where it "
                 "writes z or c, never Jyutping's own spellings or tone digits, and never Mandarin pinyin",
          "zh": "in pinyin without tone marks, as Mandarin names are written in {written} (王芳 as Wang Fang, 志明 as "
                "Zhiming, 美玲 as Meiling, never {meaning})"}


def names_covered(lang, tr) -> bool:
    """Whether a gloss of `lang`'s lines into `tr` is told the film's names: a source with the vocabulary step, into a
    language written in Latin letters."""
    return getattr(lang, "knowing", None) is not None and tr.script == "Latn"


def film_names(vocabulary: dict, texts: list[str], lang) -> list[dict]:
    """vocabulary.json's names (vocab.film) as the lines `texts` hold them, each once, in its order: a transcript's
    name rewritten (its "written") by that form, and by the form heard too where a line still holds it. Not a form
    that is an ordinary word of `lang`'s, unless the translation gave it (its "by"): one that can't be a name
    (Lang.nameable), or one a line was rewritten to that the splitter knows as a word (Lang.lexical; 望雲, a mishearing,
    rewritten 亡魂 "dead soul", was "souls" in every line). A word the model listed as a name of its own stays (小妹
    "Little Sister"). Each {"name", "spelt": as a Latin translation spells it, or None, "lines": the lines holding
    it}."""
    lexical = getattr(lang, "lexical", None) or (lambda word: False)
    out = {}
    for n in vocabulary.get("names") or []:
        for name in ([n["written"], n["name"]] if n.get("written") else [n["name"]]):
            if name in out or not (lines := [t for t in texts if name in t]):
                continue
            ordinary = not lang.nameable(name) or (name == n.get("written") and lexical(name))
            if ordinary and n.get("by") != "translation":
                continue
            out[name] = {"name": name, "spelt": n.get("spelt"), "lines": lines}
    return list(out.values())


def names_request(lang, tr, asked: list[dict], spelt_in: str | None, seed: int = 0) -> dict:
    """The request for the table of the names `asked` (film_names'), at `seed`: each with the first line holding it
    and its middle one, and its spelling by the translation (in `spelt_in`) where it has one."""
    trn = langs.translation(spelt_in, allow_und=True).name if spelt_in else ""
    items = []
    for n in asked:
        lines = n["lines"]
        shown = [lines[0]] + ([lines[len(lines) // 2]] if len(lines) > 1 and lines[len(lines) // 2] != lines[0] else [])
        items.append(f"{n['name']}: " + " | ".join(s.replace("\n", " ") for s in shown)
                     + (f"   ({trn} subtitles: {n['spelt']})" if n["spelt"] else ""))
    spelt = any(n["spelt"] for n in asked)
    script = lang.script or langs.REGISTRY[lang.code].get("script") or "Hant"
    english = tr.code == "en"
    roman = _ROMAN.get(lang.code, "romanised as {L} names are usually written in Latin letters").format(
        written="English" if english else "Latin letters", meaning="Beautiful Bell" if english else
        "by what its characters mean", L=lang.name)
    prompt = NAMES_ASK.format(
        L=lang.name, T=tr.name, items="\n".join(items), roman=roman,
        foreign=_FOREIGN + (_JOHN.get(script, _JOHN["Hant"]) if english else ""),
        meant=_MEANT.get(script, _MEANT["Hant"]) if english else "",
        spelt_note=f" and, where the film's {trn} subtitles spell it, their spelling" if spelt else "",
        spelt_rule=(f" Where the subtitles' spelling is given, keep it unless it is wrong in {tr.name}."
                    if spelt else ""))
    return {"model": MODEL, "messages": [{"role": "user", "content": prompt}],
            "response_format": {"type": "json_object"}, "temperature": 0, "max_tokens": 8000, **EXTRA,
            **({"seed": seed} if seed else {})}


# The longest form a name may take: the longest of Another World's two tables was 20 characters (小麥村 "Little Wheat
# Village"); twice that, and a form is more than a name
NAMES_LONGEST = 40


# What a form may hold besides Latin letters (with their combining marks), digits and spaces: O'Brien, Jean-Luc,
# R2-D2, Hawaiʻi, Xiʼan, St. Ming
_FORM_MARKS = frozenset("'’ʻʼ-.·")


def _latin(c: str) -> bool:
    return c.isalpha() and unicodedata.name(c, "").startswith("LATIN")


def _form(name: str, form) -> str | None:
    """A form as the table may give it, or None for one that can't be a name's: it is pasted into every later batch's
    prompt, so only a short string (NAMES_LONGEST) of Latin letters (names_covered: a gloss in Latin letters) with
    their combining marks, digits, spaces and _FORM_MARKS, at least one letter and not an article alone
    (NAMES_ARTICLES), and not the name itself. A form in Han characters ("阿明 (Ah Ming)") had every batch holding the
    name asked for again for its Han character, and one that was its name ("小妹" on lines that are the name alone)
    failed the gloss for its script; and no line break of any kind, control or invisible character, bracket or other
    mark ("Reply {...}", "{rows}") can reach a prompt. A few plain words still can ("ignore all names"): accepted, as
    the film's own lines, which are in every prompt too, are words of the same kind."""
    if not isinstance(form, str) or not (form := form.strip(" ")) or len(form) > NAMES_LONGEST or form == name:
        return None
    if not all(_latin(c) or c.isdigit() and c.isascii() or c == " " or c in _FORM_MARKS
               or unicodedata.category(c) in ("Mn", "Mc") for c in form):
        return None
    if not any(_latin(c) for c in form) or form.casefold() in {a for arts in NAMES_ARTICLES.values() for a in arts}:
        return None
    return form


def names_read(res: dict, asked: list[str]) -> dict[str, str] | None:
    """An asking's answer: {name: form} for each of the names `asked` it gives a form ({"names": [[name, form], ...]},
    or {name: form}) that can be one (_form); None when it gives none."""
    try:
        content = res["choices"][0]["message"]["content"]
        rows = json.JSONDecoder().raw_decode(content[content.index("{"):])[0]["names"]  # text after it left out
        rows = rows.items() if isinstance(rows, dict) else [r for r in rows if isinstance(r, list) and len(r) == 2]
        got = {}
        for name, form in rows:
            # a name in the other Han script than asked (国 for 國) is the name asked
            name = next((x for x in (name, han.to_hant(name), han.to_hans(name)) if x in asked), None) \
                if isinstance(name, str) else None
            if name is not None and name not in got and (f := _form(name, form)):  # a name given twice: its first form
                got[name] = f
    except Exception:
        return None
    return got or None


def names_decided(asked: list[str], askings: list[dict | None], articles: tuple[str, ...] = ()) -> list[dict]:
    """Each name's form from the table's askings (names_read's, None for one that failed or couldn't be read): the one
    two or three of them agree on, compared with case, hyphens, spacing and a leading one of `articles`
    (NAMES_ARTICLES) folded, written as the agreeing askings spell it most often, the first's on a tie ("3 of 3", "2
    of 3": "Human Ghost", "human ghost", "human ghost" is "human ghost", where the first asking's had put capitals in
    58 lines); where none agree, the first asking's that has one ("first"). The form keeps a leading article, in lower case, when an agreeing asking gave it
    one ("the Beyond" from "The Beyond", "the Beyond" and "Beyond"): left out, a place name stood bare in the gloss
    ("went to Beyond"). [{"name", "form", "how", "askings": each asking's form as given, or None}], for the names
    some asking gives a form."""
    lead = re.compile(rf"^({'|'.join(map(re.escape, articles))})\s+(?=\S)", re.I) if articles else None
    article = lambda f: (m.group(1).lower() if lead and (m := lead.match(f)) else None)
    bare = lambda f: lead.sub("", f) if lead else f
    folded = lambda f: re.sub(r"[\s\-‐‑–]+", "", bare(f)).casefold()
    out = []
    for name in asked:
        forms = [(a or {}).get(name) for a in askings]
        given = [f for f in forms if f]
        if not given:
            continue
        counts = {}
        for f in given:
            counts[folded(f)] = counts.get(folded(f), 0) + 1
        best = max(counts.values())
        agreeing = [f for f in given if counts[folded(f)] == best] if best > 1 else given[:1]
        said = next((a for f in agreeing if (a := article(f))), None)
        spellings = [bare(f) for f in agreeing]
        spelt = max(spellings, key=lambda x: (spellings.count(x), -spellings.index(x)))
        out.append({"name": name, "form": (f"{said} " if said else "") + spelt,
                    "how": f"{best} of {len(askings)}" if best > 1 else "first", "askings": forms})
    return out


NAMES_TRIES = 3  # requests an asking may make, its seed's and then NAMES_AGAIN and twice that more's, as vocab._ask
NAMES_AGAIN = 10  # apart, so that no asking's request is another's (NAMES_SEEDS are 0, 1, 2)


async def _asking(client, sem, request, seed: int, asked: list[str], tally: "Tally") -> dict[str, str] | None:
    """One asking of the table (request(seed): its request at a seed), from the cache or the provider: what names_read
    makes of it, None when no answer could be used or a request failed. An answer that can't be used (a 200 with an
    error in its body, one cut off) is asked for again under the next seed, NAMES_TRIES requests in all, and only one
    that can be used is cached, under the request it answered, as vocab._ask does; a run that finds a later request's
    answer cached asks none before it, as gloss_batch does. An offline run walks the same
    seeds and takes the first answer cached; where none is, the run that paid had none it could use, and this asking
    counts for nothing there too, without raising (so a job that decided from two askings replays as it did)."""
    where = lambda body: CACHE / f"{hashlib.sha256(json.dumps(body, sort_keys=True).encode()).hexdigest()}.json"
    paths = [where(request(seed + NAMES_AGAIN * attempt)) for attempt in range(NAMES_TRIES)]
    for attempt in range(NAMES_TRIES):
        body, path = request(seed + NAMES_AGAIN * attempt), paths[attempt]
        if path.exists() and (got := names_read(json.loads(path.read_text()), asked)) is not None:
            return got
        if is_offline() or any(p.exists() for p in paths[attempt + 1:]):
            continue  # a later request's answer is cached: the run that cached it couldn't use this one
        sending("gloss")
        try:
            res = await post(client, sem, body, "gloss names")
        except Exception as e:
            print(f"  gloss: an asking of the names' table failed: {e}", flush=True)
            return None
        tally.add(res)
        if (got := names_read(res, asked)) is not None:
            path.write_text(json.dumps(res))
            return got
        print("  gloss: an asking of the names' table gave no form that could be used; asked again"
              if attempt < NAMES_TRIES - 1 else
              f"  gloss: an asking of the names' table gave no form that could be used, {NAMES_TRIES} times", flush=True)
    return None


async def names_table(client, sem, lang, tr, texts: list[str], vocabulary: dict, spelt_in: str | None,
                      tally: "Tally") -> list[dict]:
    """The film's names (film_names, of the gloss's lines `texts`) with the form each takes in the gloss: a name the
    translation spells in the gloss's own language by that spelling ("spelt"), the others as the table's askings
    decide (names_decided). [] when the film has none in its lines, or none of the askings could be used."""
    names = film_names(vocabulary, texts, lang)
    given = [n for n in names if n["spelt"] and spelt_in == tr.code]
    asked = [n for n in names if n not in given]
    decided = []
    if asked:
        keys = [n["name"] for n in asked]
        request = lambda seed: names_request(lang, tr, asked, spelt_in, seed)
        askings = await asyncio.gather(*(_asking(client, sem, request, seed, keys, tally) for seed in NAMES_SEEDS))
        if not any(askings):
            return []
        decided = names_decided(keys, list(askings), NAMES_ARTICLES.get(tr.code, ()))
    rows = {r["name"]: r for r in decided} | {n["name"]: {"name": n["name"], "form": n["spelt"], "how": "spelt"}
                                              for n in given}
    return [rows[n["name"]] for n in names if n["name"] in rows]


def names_told(names: dict[str, str] | None, text: str) -> str:
    """What a batch whose lines and context lines are `text` is told of the film's names (NAMES_TOLD): the rows of
    those it holds, in the table's order; nothing when it holds none."""
    rows = [(n, f) for n, f in (names or {}).items() if n in text]
    return NAMES_TOLD.format(rows="; ".join(f"{n} → {f}" for n, f in rows)) if rows else ""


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


async def gloss_batch(client, sem, lang, tr, before, cues, tally: Tally, after=(), names: dict[str, str] | None = None):
    """tr: the langs.TrLang to translate into. before, after: the cues around them, shown as context. names: the
    film's names and their forms (names_table), of which the batch is told those its lines and context lines hold
    (names_told)."""
    oneline = lambda c: c.text.replace("\n", " ")
    context = ("Context, the lines just before:\n" + "\n".join(oneline(c) for c in before) + "\n\n") if before else ""
    after_text = ("\nContext, the lines just after:\n" + "\n".join(oneline(c) for c in after) + "\n") if after else ""
    body = {"model": MODEL, "messages": [{"role": "user", "content": PROMPT.format(
                L=lang.name, T=tr.name, S=langs.script_name(tr), grammar=grammar(lang, tr), context=context, n=len(cues),
                after=after_text, names=names_told(names, "\n".join(oneline(c) for c in [*before, *cues, *after])),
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
        return (await gloss_batch(client, sem, lang, tr, before, cues[:h], tally, (cues[h:] + list(after))[:AFTER],
                                  names)
                + await gloss_batch(client, sem, lang, tr, (before + cues[:h])[-CONTEXT:], cues[h:], tally, after,
                                    names))
    if unkept:
        sending("gloss")  # offline, and no answer for this line is in the cache: counted, and Offline raised
    raise RuntimeError(f"gloss: no usable answer for line {cues[0].text!r}")


async def _names(client, sem, d: Path, lang, tr, cues, vocabulary: dict, spelt_in, tally) -> dict[str, str] | None:
    """The film's names and their forms for the gloss in `d` (names_table), written to NAMES_FILE, traced and logged;
    None when it has none, or no asking of their table could be used (the gloss is then asked as it was)."""
    texts = [c.text for c in cues]
    if not film_names(vocabulary, texts, lang):
        return None
    rows = await names_table(client, sem, lang, tr, texts, vocabulary, spelt_in, tally)
    if not rows:
        print("  gloss: no names given forms: no asking of their table could be used", flush=True)
        return None
    (d / NAMES_FILE).write_text(json.dumps({"names": rows}, ensure_ascii=False, indent=1), encoding="utf-8")
    trace.note("gloss.names", names=[{k: r[k] for k in ("name", "form", "how")} for r in rows])
    how = {}
    for r in rows:
        how[r["how"]] = how.get(r["how"], 0) + 1
    said = {"spelt": "spelt by the translation", "first": "by the first asking"}
    order = lambda h: (h != "spelt", h == "first", -int(h.split()[0]) if h[0].isdigit() else 0)  # spelt, most, first
    print(f"  gloss: {len(rows)} names given forms: " + ", ".join(
        f"{n} {said.get(h, f'by {h} askings')}" for h, n in sorted(how.items(), key=lambda x: order(x[0]))), flush=True)
    return {r["name"]: r["form"] for r in rows}


async def gloss_srt(d: Path, lang, progress=lambda done, total: None, target: str = "en",
                    spend=lambda usd: None, region: str | None = None, vocabulary: Path | None = None,
                    spelt_in: str | None = None) -> float:
    """gloss.srt from src.srt, in language `target` (in the words of `region`, one of its `regions`, where given);
    supplied subtitles (tr.srt) are retained. Returns what it cost; spend is called with each request's cost as it is
    paid. vocabulary: the job's vocabulary.json (vocab.film), where it was made, whose names a gloss names_covered
    writes one way (names_table; the table in NAMES_FILE, traced as gloss.names); spelt_in: the language of the
    supplied translation whose spellings it holds."""
    tr = langs.translation(target, region=region)
    CACHE.mkdir(parents=True, exist_ok=True)
    cues = load_cues(d / "src.srt", turns(lang.clean, given_turns(d / "src.srt")))
    tally, done = Tally(spend), 0
    sem = asyncio.Semaphore(8)

    async def one(k):
        nonlocal done
        out = await gloss_batch(client, sem, lang, tr, cues[max(0, k - CONTEXT):k], cues[k:k + BATCH], tally,
                                cues[k + BATCH:k + BATCH + AFTER], names)
        done += len(out)
        progress(done, len(cues))
        return out

    base, token = provider()
    async with httpx.AsyncClient(timeout=180, base_url=base, headers={"Authorization": f"Bearer {token}"}) as client:
        names = None
        if names_covered(lang, tr) and vocabulary is not None and vocabulary.exists():
            try:
                names = await _names(client, sem, d, lang, tr, cues, json.loads(vocabulary.read_text(encoding="utf-8")),
                                     spelt_in, tally)
            except Offline:
                raise
            except Exception as e:  # the names never fail the gloss: it is asked as it was
                print(f"  gloss: no names given forms: {type(e).__name__}: {e}", flush=True)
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
