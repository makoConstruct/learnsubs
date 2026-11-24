"""A film's own words, for a language whose tokenizer knows only a dictionary (Chinese: Lang.spelt, nameable, guessed,
unglued, knowing), found once, after the source's lines exist and before they are split into words (job.make_source).

jieba cuts 程小时 (Cheng Xiaoshi, Link Click's lead) as 程|小时 "Cheng, hours", and where no dictionary word fits it
guesses: that keeps 陆光 (Lu Guang) whole and finds 床戏 "bed scene", and it glues 问乔苓 ("ask" and the name Qiao
Ling) and 这新 ("this" and "new") into words that don't exist. What the film itself gives, each feeding the next:

1. The names its translation spells (translation_names; free). A supplied translation in Latin letters writes a name
   as capitalised words, "Cheng Xiaoshi", "Quede": a run of the source's characters near one in time that the words
   spell is that name. The two files needn't be lined up: the matches pile up at their offset (offset), which is
   traced, as a second opinion on the sync. A name is read as it is spelt: where pypinyin reads a character of it
   another way than the spelling has (单 dān in a name spelt "Shan"), the reading the spelling has is taken.
   And in a transcript, the places one spelling matched are one name, which the transcriber may have written several
   ways (林真, 林震, 林珍, 林臻 for "Lin Zhen"): they are written as the one written most often (respellings,
   rewrite), in src.srt and in the transcriber's words, before the model reads the lines and the words are timed.
2. The names the gloss model lists (NAMES; about $0.0002 a film). It reads the lines, told the names of 1 as the
   translation writes them, and lists the names: only those the lines write, that could be one (Lang.nameable) and
   hold no name already known are taken (accepted). On the two films that added 朱总 (Boss Zhu) and 香花草 (a herb).
   It is not asked for other "words": asked twice, it listed different ones, and long phrases.
3. The model's verdict on each word the tokenizer still guesses once those names are words (WORDS; asked twice,
   about $0.001): one word as used in its line, or else its parts in order (judged).
4. Where the two askings differ or only one judged a word, Lang.unglued, the free rule, decides; and it alone for
   a guess with no verdict (the model failed, or left it out).
5. With a translation in written Chinese (a Hong Kong film's standard-Chinese subtitles; for a language with
   Lang.sounds: Cantonese), the names and terms it writes, which it writes right: the names the model lists from its
   lines (NAMES again, told nothing; about as much as 2) and the terms it quotes in two lines or more (quoted: 人鬼
   "human-ghost"), each taken as Chinese takes a name (accepted), and each a word of the film where its lines write
   it. And in a transcript, once the model has answered about the lines as they were heard, the one stretch near a
   line of the translation that sounds like a name the line writes, and could be a name, is written as it writes it
   (heard_as), and so is a name of 1 or 2 at its places (as_translated; rewrite): 鬼之牙 "ghost's fang" as 鬼之芽
   "ghost's sprout". On the whole of Another World (heard_as) that put 27 more of 483 places of its names right, and
   1 wrong, and made 人鬼 a word at every place it stands in both of its sources.

A guess is asked about alone, in Cantonese as in Mandarin: shown between the words either side of it, for the model
to re-cut a confident cut beside it (司|機嚟 for 司機 "driver" and a particle), it was no better beyond noise on E8's
199 film-like Cantonese lines (lines with a split wrong for study, two askings each: 36 and 31, against 38 and 33
alone; two askings of one way differ by 5), and 132 to 146 of 324 answers could not be read, against 5 of 312
(work/chinese-varieties-4b/alone, 2026-11-24).

Against the labels of the 147 words jieba guessed on the two films (65 places of names, 8 of names glued to a
neighbour, 35 of real words, 175 of glues), 1 and 4 alone keep and set right 65, 6, 33 and 132; with 2 and 3, 65, 8,
31 to 34 and 165 to 171, by which two answers of the model's they are (judged).

The model's answers are kept by request (CACHE, as readings.py keeps its own), an answer that can't be used is asked
for again with a seed, an offline run counts a request it lacks and stops (credentials.sending), and a model that
fails never fails the job: what it didn't answer goes by 4, and one line of the log says so.

film returns the Lang whose `tokenize` knows them, writes them to vocabulary.json in the job's directory, and notes
them for the debugger (vocab.offset, vocab.names, vocab.respelt, vocab.words: the rules names-offset, name, respelt
and word of `decisions`). The lines themselves (transcribe.sentence_cues' cuts) were made before, by the plain
tokenizer.
"""
import asyncio
import hashlib
import json
import re
import statistics
from collections import Counter
from dataclasses import replace
from pathlib import Path

import httpx

from . import langs, trace
from .credentials import Offline, is_offline, provider, sending
from .gloss import EXTRA, MODEL, Tally, post
from .text import clean_tr, load_cues

CACHE = Path("work/cache/vocab")
LINES = 800  # lines per request for names: a film's are one request, a long one's two or three
BATCH = 150  # guessed words per request for verdicts

NAMES = """These are lines of a {L} film, in order. A program is about to split them into words for people learning {L}, and it knows only dictionary words. List every name in the lines, which it can't know: people (also their nicknames and short forms), places, companies, brands, titles of works.
Write each exactly as it is written in the lines, as the shortest string that is the name itself (no titles, particles or verbs attached). Don't list ordinary words. List each once.
{hint}
Lines:
{lines}

Reply with JSON only: {{"names": [...]}}"""
HINT = ("The film's {T} translation writes these names: {names}. Each is in the lines, perhaps written in more than "
        "one way: list each way it is written, once.\n")
WORDS = """A program split the lines of a {L} film into words. The strings below aren't in its dictionary: it guessed that each is one word. For each, say whether it is one word as used in its line (a name, a term, slang, a set phrase: what a learner should see as one unit), or separate words that happen to stand together, and then give its parts in order.
{known}
{items}

Reply with JSON only: {{"words": [{{"i": 0, "one": true}}, {{"i": 1, "one": false, "parts": ["...", "..."]}}, ...]}}"""
KNOWN = "The program already knows these names of the film: {names}.\n"

NEAR_MS = 3000  # how far from a line of the translation a line of the source may be, and still write the name it spells
# The files' offset is the densest 4 s of the differences between a spelt name's line and each line that spells it
# (two bins of BIN_MS): believed with PILE matches or more there, and CLEAR times the next densest 2 s elsewhere.
# Bilibili's own Chinese file against the English of the same film's MKV: 16 matches at +35.33 s on Link Click S01E01
# and 23 at +35.45 s on S01E02, against 2 and 3. Files already lined up pile at 0, where they are taken to be anyway.
BIN_MS, PILE, CLEAR = 2000, 5, 3
_CAPITALISED = re.compile(r"\b[A-Z][a-z]+\b")
_HYPHENATED = re.compile(r"\b[A-Z][a-z]+(?:-[A-Za-z]+)*\b")  # Tai-man, Au-Yeung, Chi-Bun: one word (Lang.hyphens)


def spellings(tr, hyphens: bool = False) -> list[dict[str, str]]:
    """For each line of the translation (a Cue), the names it may spell, {the letters in lower case: as it writes
    them}: each word it writes with a capital and nowhere in lower case ("Quede"; not "Hey", which it also writes
    "hey"), and two or three of them in a row, joined ("chengxiaoshi": "Cheng Xiaoshi"). hyphens: a capitalised word
    joined by hyphens to further letters is one word, its letters without them ("taiman": "Tai-man"), and no name
    where the translation also writes it in lower case ("well-known" for "Well-known")."""
    text = " ".join(c.text for c in tr)
    lower = set(re.findall(r"\b[a-z]+\b", text))
    if hyphens:
        lower |= {w.replace("-", "") for w in re.findall(r"\b[a-z]+(?:-[a-z]+)+\b", text)}
    out = []
    for c in tr:
        keys, row = {}, []  # row: the capitalised words that stand in a row, up to here
        last = None
        for m in (_HYPHENATED if hyphens else _CAPITALISED).finditer(c.text):
            if m.group().replace("-", "").lower() in lower:
                row, last = [], None
                continue
            if last is None or c.text[last:m.start()].strip():
                row = []
            row.append(m.group())
            last = m.end()
            for n in (1, 2, 3):
                if n <= len(row):
                    keys["".join(row[-n:]).replace("-", "").lower()] = " ".join(row[-n:])
        out.append(keys)
    return out


def offset(apart: list[int]) -> tuple[int, int, int]:
    """How far the source's lines are from the translation's (ms), from how far apart every spelt name's line and
    every line that spells it are (`apart`, source less translation): where they pile up, when they clearly do, else
    0. With how many are in the pile, and in the next densest 2 s elsewhere."""
    if not apart:
        return 0, 0, 0
    bins = Counter(round(d / BIN_MS) for d in apart)
    top = max(bins, key=lambda b: (bins[b], -abs(b)))
    pile = [d for d in apart if abs(d - top * BIN_MS) <= BIN_MS]
    rest = max((n for b, n in bins.items() if abs(b - top) > 1), default=0)
    if len(pile) >= PILE and len(pile) >= CLEAR * rest:
        return round(statistics.median(pile)), len(pile), rest
    return 0, sum(abs(d) <= BIN_MS for d in apart), rest


def translation_names(lang, src, tr) -> dict:
    """The names the translation spells in the source's lines (Cues, both): {"names": {name, as the lines write it:
    {"key": the spelling, a-z, "spelt": as the translation writes it, "places": how many}}, "places": [(line, start,
    end, key)], each place a line writes one, "offset_ms", "pile", "rest": offset's}.

    A run of 2 to 4 characters is a name when a line of the translation within NEAR_MS of its line, the files' offset
    apart, spells it (Lang.spelt, spellings). The longest name at a place wins: 小时 "hours" inside 程小时 is no name
    unless it is spelt on its own more often than 程小时 is. Found on Link Click S01E01 and S01E02: 程小时 乔苓 陆光
    雀德 and 乔苓 予夏 夏林 林贞 襄庄 陆光, and nothing else; in their transcripts, also the transcriber's spellings
    (程笑时, 乔玲, 林真, 林震, 香庄, 乡庄)."""
    keys = spellings(tr, hyphens=lang.hyphens)
    written = {key: as_written for line in keys for key, as_written in line.items()}
    by_key: dict[str, list[int]] = {}
    for j, line in enumerate(keys):
        for key in line:
            by_key.setdefault(key, []).append(j)
    found = lang.spelt([c.text for c in src], set(written)) if written else []
    off, pile, rest = offset([src[i].start - tr[j].start for i, _, _, key in found for j in by_key[key]])

    def near(i, j):
        return src[i].start - off < tr[j].end + NEAR_MS and src[i].end - off > tr[j].start - NEAR_MS

    votes, spelt_by, places = Counter(), {}, []
    for i, a, b, key in found:
        if n := sum(near(i, j) for j in by_key[key]):
            name = src[i].text[a:b]
            votes[name] += n
            spelt_by.setdefault(name, Counter())[key] += n
            places.append((i, a, b, key))
    names = {}
    for name, n in votes.items():
        if not any(name != other and name in other and votes[other] >= n for other in votes):
            key = spelt_by[name].most_common(1)[0][0]
            names[name] = {"key": key, "spelt": written[key], "places": n}
    places = [(i, a, b, key) for i, a, b, key in places if src[i].text[a:b] in names]
    return {"names": names, "places": places, "offset_ms": off, "pile": pile, "rest": rest}


def respellings(lang, src, places) -> list[dict]:
    """The places where a transcript writes a name another way than it writes it most often: {"line", "start",
    "end", "from", "to", "key"} each. places: translation_names', where the lines write what the translation spells.

    The places one spelling of the translation matched are one name (the longest name at a place is the one there).
    Where the transcriber wrote it several ways that are no dictionary word (林真 4 times, 林震 twice, 林珍 and 林臻
    for "Lin Zhen"; 香庄 6 times and 乡庄 once for "Xiang Zhuang"; 程小时 twice and 程笑时 once), they are all to be
    written as the one written most often, when one is: a tie is left. Only at those places, never wherever the
    characters stand; never a dictionary word (缺德 "wicked", heard twice for Quede and 确德 once, and the 小时
    "hours" of 12个小时), which may be what was said; and only for as many characters, so that each keeps the time
    the transcriber gave it."""
    longest: dict[tuple, tuple] = {}  # (line, a character's place): the longest name written over it
    for i, a, b, key in places:
        for p in range(a, b):
            if b - a > longest.get((i, p), (0,))[0]:
                longest[i, p] = (b - a, a, b, key)
    there = sorted({(i, a, b, key) for (i, p), (_, a, b, key) in longest.items() if p == a})
    ways: dict[str, Counter] = {}
    for i, a, b, key in there:
        if lang.nameable(src[i].text[a:b]):
            ways.setdefault(key, Counter())[src[i].text[a:b]] += 1
    out = []
    for i, a, b, key in there:
        written, (most, n) = src[i].text[a:b], (ways.get(key) or Counter({"": 0})).most_common(1)[0]
        if (written != most and written in ways.get(key, ()) and len(written) == len(most)
                and sum(m == n for m in ways[key].values()) == 1):
            out.append({"line": i, "start": a, "end": b, "from": written, "to": most, "key": key})
    return out


def as_translated(lang, src, tr, names) -> list[dict]:
    """The places where a transcript writes a name of the film (`names`: as `film` has them so far, decided from the
    lines as they were heard) with other characters than its translation into written Chinese writes what sounds the
    same there (Lang.sounds): {"line", "start", "end", "from", "to", "as": the translation's line} each. src, tr: the
    transcript's lines and the translation's (Cues), on one timeline.

    A Hong Kong film's standard-Chinese subtitles translate the speech, but write its names in the characters the film
    means; a recogniser writes what it hears: 鬼之牙 "ghost's fang" for 鬼之芽 "ghost's sprout", 聶耳國 and 獵耳國 for
    涅爾國. A name is written as the translation writes it where a line of the translation within NEAR_MS of its line
    writes, with other characters, a stretch as long that gives the same sounds and could be a name (Lang.nameable:
    no dictionary word), and no other such stretch. As many characters as were heard, so that each keeps the time the
    aligner gave it: a name the translation writes longer stays as heard (嚴叔 for 賢叔叔 "Uncle Yin" becomes 賢叔).
    Only at a name's places, never wherever its characters stand, and nothing that is no name: 你 "you" over 您 "you
    (polite)", 冇 "haven't" over 無, 俾 over 被 sound alike and are each language's own word.

    Measured on Another World 10:00-40:00 (2026-11-24; the transcript's 39 names, the model's, 26 of them misheard):
    21 places of names put right (鬼之牙 11 times, 靈手 for 靈守 twice, 劍翅 for 健次 twice, 涅爾國 for three of its five
    spellings, 小貴 for 小鬼, 燕叔叔 for 賢叔叔, 姜生 for 姜山) and 嚴叔 made 賢叔, the person right and a 叔 still missing;
    none put wrong. The same with lines of the translation 0 to 5 s either side taken as near (NEAR_MS is 3 s). With
    n and l one but codas as written, 17 put right: the bar set before building was 20 places and 5 right for each
    wrong, and the codas by manner were chosen after seeing these places, on this film (yue.sounds)."""
    if getattr(lang, "sounds", None) is None or not tr or not names:
        return []
    said = [lang.sounds(c.text) for c in tr]
    forms = sorted((n for n in names if n), key=lambda n: (-len(n), n))
    out = []
    for i, cue in enumerate(src):
        heard, taken = lang.sounds(cue.text), set()
        near = [j for j, c in enumerate(tr) if cue.start < c.end + NEAR_MS and cue.end > c.start - NEAR_MS]
        for name in forms:
            for m in re.finditer(re.escape(name), cue.text):
                a, b = m.start(), m.end()
                if taken.intersection(range(a, b)):
                    continue
                taken.update(range(a, b))
                key = heard[a:b]
                if not all(key):
                    continue
                offered = {}
                for j in near:
                    for k in range(len(tr[j].text) - (b - a) + 1):
                        if said[j][k:k + b - a] == key:
                            offered.setdefault(tr[j].text[k:k + b - a], tr[j].text)
                offered = {s: line for s, line in offered.items() if s == name or lang.nameable(s)}
                if len(offered) == 1 and (to := next(iter(offered))) != name:
                    out.append({"line": i, "start": a, "end": b, "from": name, "to": to, "as": offered[to]})
    return out


# A translation into written Chinese writes a film's own terms in corner quotes, and quotes speech, a word someone said
# or a line of a poem, in them too. A term is quoted again and again: in Another World's standard-Chinese subtitles
# (2026-11-24, work/another-world-cc/fix2/t2/quotes2.txt), by the lines quoting it, 人鬼 "human-ghost" 60, 鬼之芽
# "ghost's sprout" 31, 鬼公主 "ghost princess" 6, 靈守 "spirit guardian" 5 and 大地之母 "Mother Earth" 2; and one line
# each 累 "tired", 掛念 "miss (someone)", 捨不得 "can't bear to part", 肚子餓 "hungry" and a 5-character line of a
# poem. A term is quoted in two lines or more, and can be a name as Chinese reads it (accepted: 2 to 4 characters, no
# word of jieba's). Either keeps out all five on this film; each alone is thin: the count's margin is 大地之母 at 2,
# and Cantonese's nameable, which reads only HKCanCor's words, would let 掛念, 捨不得 and 肚子餓 through.
QUOTED = 2
_MARKS = "「」『』｢｣"
_QUOTE = re.compile("|".join(f"{a}([^{_MARKS}]*){b}" for a, b in ("「」", "『』", "｢｣")))  # the innermost


def quoted(tr) -> tuple[list[str], list[dict]]:
    """The terms a translation into written Chinese (Cues) marks as the film's own, in the order it first quotes
    them: what lines of it write between corner quotes (「」, 『』 or half-width ｢｣; the innermost, as 『人鬼』 in
    「他說『人鬼』來了」 "he said 'human-ghost' is coming"), without the punctuation at its ends (「人鬼！」), in QUOTED
    lines or more; and what fewer lines quote, {"name", "why"} each. An empty quote is nothing. Whether a term can be
    a name is accepted's to say."""
    lines = Counter()
    for c in tr:
        lines.update(list(dict.fromkeys(term for m in _QUOTE.finditer(c.text) if (
            term := re.sub(r"^[\W_]+|[\W_]+$", "", next(g for g in m.groups() if g is not None))))))
    return ([term for term, n in lines.items() if n >= QUOTED],
            [{"name": term, "why": "quoted once"} for term, n in lines.items() if n < QUOTED])


def _known_words(lang, text: str) -> list[tuple[int, int, str]]:
    """The words of 2 characters or more the splitter knows in `text` (Lang.lexical) as its tokenize cuts it, each
    (start, end, the word); [] for a language without lexical."""
    out, at = [], 0
    for w in lang.tokenize(text) if lang.lexical else ():
        k = text.find(w.core, at) if w.core else -1
        if k >= 0:
            at = k + len(w.core)
            if len(w.core) > 1 and lang.lexical(w.core):
                out.append((k, at, w.core))
    return out


def heard_as(lang, src, tr, names) -> tuple[list[dict], list[dict]]:
    """The places where a transcript writes, with other characters, what a name of its translation into written
    Chinese sounds like (`names`: the names and terms the translation writes) near a line of the translation that
    writes it: {"line", "start", "end", "from", "to", "as": the translation's line} each, as as_translated gives
    them; and the places left as they are, each with its "why". src, tr: the transcript's lines and the
    translation's (Cues), on one timeline.

    as_translated starts from the names the model listed from the transcript, and that list is poor: on the whole of
    Another World (2026-11-24) 62 of its 79 names were mishearings, and it left out 鬼之牙 "ghost's fang", the
    mishearing of the film's second commonest term 鬼之芽 "ghost's sprout", which it had listed from 30 minutes of the
    same transcript. This starts from the translation, which writes every name right: at each line of it that writes
    a name, the one stretch of the transcript within NEAR_MS that is as long, gives the same sounds (Lang.sounds) and
    could be a name (Lang.nameable) is written as the translation writes it, whether or not anyone listed it. Left:
    a stretch that is a dictionary word (堅持 "persist" heard for 健次 Kenji: it may be what was said); since no
    listed name's place limits it, as it limits as_translated, also any word the splitter knows (Lang.lexical: 零售
    "retail" beside a line writing 靈守, though HKCanCor lacks it) and a stretch whose edge falls inside such a word of
    the line's own cut (零收 of 零|收入 "zero | income"); every stretch where more than one could be a name, the name
    itself as written among them, and a word the splitter knows among them too, since a word heard where a name
    sounds the same may be the name (beside 零售 "retail" heard for 靈守, 零收 "zero takings" isn't taken for it); and a
    place that sounds like more than one name near it, or overlaps another's. A dictionary word of HKCanCor's
    (nameable) is not counted so: counting it too lost 見次 written 健次 (Kenji) beside 堅持 "persist", which was right,
    on the paid run's transcript (job.4, 2026-11-24: 47 lines rewritten for 48, 334 places right for 335).
    film also takes as_translated's rewrites wherever these make none over the place, so a place left here as
    written two ways may still be written where a name listed from the transcript stands, as as_translated finds it
    (離山 and 驪山, both listed, each written 彌山 on Another World: right).

    Measured on the whole of Another World (2026-11-24, offline, work/another-world-cc/fix2/t2: the audit's hand-made
    list of the 39 names the standard-Chinese file writes standing in for the model's, job.3's verdicts, judged
    against CantoCaptions' human Cantonese text): with as_translated, 53 places rewritten (29 by this alone: 鬼之牙 19
    times, 靈手 and 靈獸 for 靈守 5, 見次 for 健次 2, 姜生 for 姜山 2, 父王 1), 52 right and 1 the translation's own word
    (父王 "Father King" written 父皇 "Father Emperor", as its line there has it); the places of the answer key's names
    right 334 of 483, from 308 with as_translated alone. Left as dictionary words: 堅持 for 健次 3 times and 阿姨
    "auntie" for 雅兒 (Nga-yi) twice, all five the name by the human text: 4 of them are a line alone, a rule not
    built on one film's cases. The paid run with the model's own list (job.4, 9 of its names the lines write): 48 lines
    rewritten, every one a pair judged right above, and 335 of 483 places right; refusing words the splitter knows and
    stretches across one, added after a review's made-up lines, changed none of the 48 (nor of the 53 above)."""
    if getattr(lang, "sounds", None) is None or not tr or not names:
        return [], []
    heard = [lang.sounds(c.text) for c in src]
    words = [_known_words(lang, c.text) for c in src]
    forms = sorted({n for n in names if n}, key=lambda n: (-len(n), n))
    found: dict[tuple[int, int], list[dict]] = {}
    left = []

    def refused(s, i, k):
        """Why the stretch s, at k in line i, can't be written over, or None."""
        if not lang.nameable(s):
            return "a dictionary word"
        if lang.lexical and lang.lexical(s):
            return "a word the splitter knows"
        return next((f"cuts the word {w}" for a, b, w in words[i] if a < k < b or a < k + len(s) < b), None)

    for cue in tr:
        said, taken = lang.sounds(cue.text), set()
        near = [i for i, c in enumerate(src) if c.start < cue.end + NEAR_MS and c.end > cue.start - NEAR_MS]
        for name in forms:
            for m in re.finditer(re.escape(name), cue.text):
                a, b = m.start(), m.end()
                if taken.intersection(range(a, b)):
                    continue
                taken.update(range(a, b))
                key, n = said[a:b], b - a
                if not all(key):
                    continue
                offered: dict[str, list[tuple[int, int]]] = {}
                for i in near:
                    for k in range(len(src[i].text) - n + 1):
                        if heard[i][k:k + n] == key:
                            offered.setdefault(src[i].text[k:k + n], []).append((i, k))
                why = {(s, i, k): None if s == name else refused(s, i, k) for s, places in offered.items()
                       for i, k in places}
                # a word the splitter knows, heard where the name sounds the same, may be the name itself: a way it
                # may be written, though never written over
                ways = sorted({s for (s, _, _), no in why.items() if no is None or no != "a dictionary word"})
                for (s, i, k), no in why.items():
                    if s == name:
                        continue
                    no = no or (f"written {len(ways)} ways near it: {', '.join(ways)}" if len(ways) > 1 else None)
                    change = {"line": i, "start": k, "end": k + n, "from": s, "to": name, "as": cue.text}
                    (left.append({**change, "why": no}) if no else found.setdefault((i, k), []).append(change))
    made = []
    for (i, k), changes in sorted(found.items()):
        end = changes[0]["end"]
        over = [c for (j, s), others in found.items() if j == i and s != k and s < end and others[0]["end"] > k
                for c in others]
        if len({c["to"] for c in changes}) > 1 or over:
            heard_like = sorted({c["to"] for c in changes + over})
            left.append({**changes[0], "why": f"sounds like more than one name near it: {', '.join(heard_like)}"})
        else:
            made.append(changes[0])
    at = {(c["line"], c["start"]) for c in made}
    seen, unmade = set(), []
    for c in left:
        if (c["line"], c["start"]) not in at and (place := (c["line"], c["start"], c["from"], c["to"])) not in seen:
            seen.add(place)
            unmade.append(c)
    return made, sorted(unmade, key=lambda c: (c["line"], c["start"]))


def rewrite(d: Path, lang, src, changes: list[dict]) -> tuple[list[dict], list[dict]]:
    """Writes a transcript's names one way (`changes`: respellings'), in d/src.srt and, letter for letter, in the
    transcriber's words that the lines' words take their times from (transcript.json: source_timing.respell), before
    the words are timed. Returns the changes made, a line each: {"line", "t0", "t1", "text": as it was, "now",
    "names": [[from, to]]}, and those left, with why: a line the transcriber's words don't write once, as a line
    must be written to be timed, or that isn't one line of the file as it is."""
    import pysubs2

    from .source_timing import respell
    transcript = json.loads((d / "transcript.json").read_text())
    subs = pysubs2.load(str(d / "src.srt"))
    by_line: dict[int, list[dict]] = {}
    for change in changes:
        by_line.setdefault(change["line"], []).append(change)
    made, left = [], []
    for i, line in by_line.items():
        cue, now = src[i], src[i].text
        for c in line:  # as many characters: the places stay
            now = now[:c["start"]] + c["to"] + now[c["end"]:]
        about = {"line": i, "t0": cue.start, "t1": cue.end, "text": cue.text, "now": now,
                 "names": [[c["from"], c["to"]] for c in line]}
        events = [e for e in subs if e.start == cue.start and e.text == cue.text]
        if len(events) != 1:
            left.append({**about, "why": "not one line of the file as it is written"})
        elif not respell(transcript.get("words", []), cue.start, cue.end, cue.text, now):
            left.append({**about, "why": "the transcriber's words don't write the line once"})
        else:
            events[0].text = now
            made.append(about)
    if made:
        trace.keep(d / "src.srt", "src.before-names")
        subs.save(str(d / "src.srt"))
        (d / "transcript.json").write_text(json.dumps(transcript, ensure_ascii=False, indent=1))
    return made, left


def _n(n: int, what: str) -> str:
    return f"{n} {what}{'s' * (n != 1)}"


def latin(code: str) -> bool:
    """Whether a translation in language `code` is written in Latin letters, and so spells names in them."""
    return langs.REGISTRY.get(code, {}).get("script") == "Latn"


def written_as(lang, d: Path, tr_language: str) -> list:
    """The lines of the translation in d/tr.srt (Cues) that a transcript's names may be written as (as_translated):
    a translation into a language written in Chinese characters whose letters are mostly Chinese characters
    (langs.mostly: a track labelled zh can be in English), in the script `lang` reads (a traditional
    transcript doesn't take a simplified translation's characters: han.script_of, the lines' script where they don't
    tell), for a language whose sounds are known (Lang.sounds); [] otherwise."""
    entry = langs.REGISTRY.get(tr_language, {})
    if getattr(lang, "sounds", None) is None or entry.get("script") not in ("Hans", "Hant") \
            or not (d / "tr.srt").exists():
        return []
    from .langs.han import script_of
    tr = load_cues(d / "tr.srt", clean_tr)
    mine = lang.script or langs.REGISTRY[lang.code]["script"]
    lines = [c.text for c in tr]
    return tr if langs.mostly(lines, "CJK") and script_of(lines, mine) == mine else []




# ---------- the model's two questions ----------

async def _ask(client, sem, prompt: str, max_tokens: int, read, tally: Tally, seed: int = 0):
    """What `read` makes of the model's answer to `prompt` (None for an answer that can't be used: it is asked for
    again, twice, with the next seeds; None when none could). An answer that could be used is kept by its request,
    and not asked for again. seed: of the request, when not 0: a second asking of one prompt is another request."""
    body = {"model": MODEL, "messages": [{"role": "user", "content": prompt}],
            "response_format": {"type": "json_object"}, "temperature": 0, "max_tokens": max_tokens, **EXTRA,
            **({"seed": seed} if seed else {})}
    for attempt in range(3):
        path = CACHE / f"{hashlib.sha256(json.dumps(body, sort_keys=True).encode()).hexdigest()}.json"
        if path.exists():
            res = json.loads(path.read_text())
        elif is_offline() and attempt < 2:
            # An offline run (the debugger's): an answer that couldn't be used was never kept, so the run that paid
            # asked again, and kept that answer under the next seed's request (as readings._batch looks for it).
            body["seed"] = seed + attempt + 1
            continue
        else:
            sending("vocab")  # an offline run stops here: the request is counted, not asked
            res = await post(client, sem, body, "vocab")
            tally.add(res)
        try:
            answer = read(res["choices"][0]["message"]["content"] or "")
        except Exception:
            answer = None
        if answer is not None:
            path.write_text(json.dumps(res))
            return answer
        body["seed"] = seed + attempt + 1
    return None


def _listed(content: str) -> list[str] | None:
    """The names an answer lists, each once, in order. An answer cut off at its limit (the model once repeated one
    name until then) gives what it had listed; None for one that lists nothing readable."""
    try:
        names = json.loads(re.search(r"\{.*\}", content, re.S).group(0))["names"]
    except Exception:
        m = re.search(r'"names"\s*:\s*\[(.*?)(\]|$)', content, re.S)
        if not m:
            return None
        names = [json.loads(f'"{x}"') for x in re.findall(r'"((?:[^"\\]|\\.)*)"', m[1])]
    return list(dict.fromkeys(n for n in names if isinstance(n, str))) if isinstance(names, list) else None


def _judged(n: int):
    """Reads an answer about `n` words: {a word's place: (whether it is one word, its parts as given)} for each
    verdict that can be read ({"i", "one", "parts"}; also from an answer cut off), or None when under half have
    one."""
    def read(content: str) -> dict | None:
        out = {}
        for m in re.finditer(r"\{[^{}]*\}", content):
            try:
                v = json.loads(m.group(0))
            except ValueError:
                continue
            if type(v.get("i")) is int and 0 <= v["i"] < n and type(v.get("one")) is bool:
                out.setdefault(v["i"], (v["one"], v.get("parts")))
        return out if len(out) * 2 >= n else None
    return read


async def _together(requests) -> tuple[list, str | None]:
    """Each request's answer, None for one that failed, with why the first that failed did (None when none). A
    request an offline run didn't send is raised, once all of them have been counted."""
    answers = await asyncio.gather(*requests, return_exceptions=True)
    for a in answers:
        if isinstance(a, Offline) or (isinstance(a, BaseException) and not isinstance(a, Exception)):
            raise a
    failed = next((f"{type(a).__name__}: {a}" for a in answers if isinstance(a, Exception)), None)
    return [None if isinstance(a, Exception) else a for a in answers], failed


async def _asked(prompts: list[tuple], tally: Tally) -> tuple[list, str | None]:
    """The answers to `prompts` ((prompt, max_tokens, read) or (..., seed), as _ask takes them), asked together:
    _together's."""
    CACHE.mkdir(parents=True, exist_ok=True)
    sem = asyncio.Semaphore(8)
    base, token = provider()  # gloss.post asks at base
    async with httpx.AsyncClient(timeout=300, base_url=base, headers={"Authorization": f"Bearer {token}"}) as client:
        return await _together([_ask(client, sem, *prompt[:3], tally, *prompt[3:]) for prompt in prompts])


def ask(prompts, tally: Tally) -> tuple[list, str | None]:
    """_asked, for a job: a model that can't be asked at all (no key, no answer) is every request failed, with
    why. Only an offline run's unsent request is raised."""
    if not prompts:
        return [], None
    try:
        return asyncio.run(_asked(prompts, tally))
    except Offline:
        raise
    except Exception as e:
        return [None] * len(prompts), f"{type(e).__name__}: {e}"


def accepted(lang, listed: list[str], text: str, known, titles_only: bool = False) -> tuple[list[str], list[dict]]:
    """Of the names the model listed, those taken as names, shortest first, and those declined, each {"name",
    "why"}. Taken: written in the lines (`text`), able to be a name (Lang.nameable: 2 to 4 characters, no dictionary
    word), and holding no name already known: 乔苓姐 "sister Qiao Ling", 雀德游戏 "Quede Games" and 夏林面馆 "Xia Lin
    Noodles" are the names 乔苓, 雀德 and 夏林 and a word. Nothing is cut off a listed string to make it fit: taking
    the dictionary words off its ends made 女寝那 of 女寝那一碗 ("the girls' dorm bowl", a dish). titles_only (the
    names of a translation into written Chinese, which writes them right): a name that holds another is declined
    only where one character remains, a title or particle glued on (人鬼姐 "sister human-ghost"); 人鬼大神
    "Human-Ghost Great God" is a name of its own, as 小鬼大神 is. A limit: a title of two characters is taken with
    its name too (健次先生 "Mr Kenji" would be one word), and declining where what remains is a dictionary word would
    undo 人鬼大神: 大神 "great god" is one of jieba's."""
    names, declined = [], []
    for name in sorted(dict.fromkeys(listed), key=len):
        if name in known:
            continue
        inside = next((k for k in [*known, *names] if k in name and not (titles_only and len(name) - len(k) > 1)), None)
        why = ("not in the lines" if name not in text else
               "a dictionary word, or not 2 to 4 characters" if not lang.nameable(name) else
               f"holds the name {inside}" if inside else None)
        if why:
            declined.append({"name": name, "why": why})
        else:
            names.append(name)
    return names, declined


ASKINGS = 2  # how often each guessed word is asked about
SECOND = 10  # the seed of the second asking's request (the first has none, and 1 and 2 when it is asked again)


def _said(word: str, verdict) -> list[str] | None:
    """One asking's verdict on a guessed word ((whether it is one word, its parts as given), or None), as its parts:
    [word] for one word; [] for not one word with no parts at all; None for no verdict.

    Parts that spell the word are its parts (这|张; 因|财报; 想|傍个, a part that is no dictionary word kept as
    given). Parts that don't spell it but are as long cut it at their lengths: the model mends a character as it
    answers (该|干嘛 "should, do what" for the file's 该千嘛, which is cut 该|千嘛). Parts that fit neither way are of
    something else than the word, and no verdict on it: of 财报 "financial report", in 第三季度财报之前 "before the
    third quarter's report", it once answered 财报|数据 "report, data"."""
    one, parts = verdict or (None, None)
    if one:
        return [word]
    if one is not False:
        return None
    if not isinstance(parts, list):
        return []
    if len(parts) < 2 or not all(isinstance(p, str) and p for p in parts) or sum(map(len, parts)) != len(word):
        return None
    cut, at = [], 0
    for p in parts:
        cut.append(word[at:at + len(p)])
        at += len(p)
    return cut


def judged(lang, word: str, verdicts: list, names) -> dict:
    """What becomes of a guessed word by the model's verdicts on it, one from each asking (_said takes them):
    {"parts": itself when it stays one word, "by": "model" or "frequency", "said": what each asking said ("one",
    "split" or None), "edge": the free rule's number, where it had a say}.

    The model is asked twice because it doesn't answer the same request the same way: asked 5 times about the words
    guessed on Link Click S01E01 and S01E02, it kept 26, 28, 32, 31 and 32 of the 35 places of real words (财报
    "financial report" is one word in one answer and 财|报 in the next; so is 割袍 of 割袍断义, "to break off a
    friendship") and split 171, 166, 165, 162 and 168 of the 175 of glues. So a word is split when two of three say
    so: the two askings and the free rule (Lang.unglued: is a very common character at the word's edge). Where the
    askings agree, that is the verdict, and the free rule has no say; where they differ, or only one judged the word,
    the free rule decides. By any two of those five answers that kept 31 to 34 of the 35 and split 165 to 171 of the
    175. A word neither asking judged goes by the free rule alone, as every word does when the model can't be asked.
    A split is the first asking's that gave parts, and the dictionary's cut when none did."""
    said = [_said(word, v) for v in verdicts]
    about = {"said": [None if s is None else "one" if s == [word] else "split" for s in said]}
    heard = [s for s in said if s is not None]
    splits = [s for s in heard if s != [word]]
    agreed = len(heard) > 1 and len(splits) in (0, len(heard))
    free, edge = lang.unglued(word, names)
    split = len(splits) + (len(free) > 1) >= 2 if heard else len(free) > 1
    parts = [word]
    if split:
        parts = next((s for s in splits if s), None) or (free if len(free) > 1 else lang.unglued(word, names, sure=True)[0])
    return {"parts": parts, "by": "model" if agreed else "frequency", **about, **({} if agreed else {"edge": edge})}


def film(lang, d: Path, *, transcribed: bool = False, tr_language: str = "en", spend=lambda usd: None):
    """`lang` as it splits the lines of the film in `d` (src.srt, and the supplied translation's tr.srt when it was
    read, in `tr_language`): a Lang whose `tokenize` knows the film's own words (Lang.knowing). `lang` itself for a
    language with no such rules. With a translation in written Chinese (written_as), the names and terms it writes (the
    model's list of its names, and quoted) are words of the film where its lines write them. transcribed: the lines
    are a transcript's (with d/transcript.json), whose names are first written one way (respellings, rewrite), and,
    with a translation in written Chinese, once the model has answered, as the translation writes them (heard_as, and
    as_translated wherever heard_as rewrote nothing over the place, a place it left as written two ways among them;
    rewrite); supplied subtitles are never rewritten. spend: called with each request's cost as it is
    paid.

    Writes d/vocabulary.json, and notes the same for the debugger: {"offset": {"ms", "pile", "rest"} (offset's),
    "names": [{"name", "by": "translation" or "model", "spelt": as a Latin translation writes it, "how": how a Chinese
    one gave it ("model", "quotes"), "places": how many lines spell it, or write it, "read": its pinyin, where the
    spelling makes it another than usual, "written": as the Chinese translation writes it, where some line was
    rewritten so}], "declined": [{"name", "why"}] (accepted's; a Chinese translation's with its "by" and "how"),
    "respelt" and "left" (rewrite's; a line written as the Chinese translation writes it with "by": "translation" and
    "as": the translation's lines it follows, and a place heard_as left as heard so, with its "why"), "words":
    [{"word", "places", "line", "t0", "t1": the first line it is in, and judged's "parts", "by", "said" and
    "edge"}]}."""
    if getattr(lang, "knowing", None) is None:
        return lang
    src = load_cues(d / "src.srt", lang.clean)
    tr = load_cues(d / "tr.srt", clean_tr) if (d / "tr.srt").exists() and latin(tr_language) else []
    found = translation_names(lang, src, tr)
    names = {name: n["key"] for name, n in found["names"].items()}
    record = {"offset": {"ms": found["offset_ms"], "pile": found["pile"], "rest": found["rest"]},
              "names": [{"name": name, "by": "translation", "spelt": n["spelt"], "places": n["places"]}
                        for name, n in found["names"].items()]}
    tally, failed = Tally(spend), []

    # A transcript's names, written one way, before anything reads its lines for their words
    respelt, left = [], []
    if transcribed and (changes := respellings(lang, src, found["places"])):
        respelt, left = rewrite(d, lang, src, changes)
        src = load_cues(d / "src.srt", lang.clean)

    # The names the model lists, told how the translation writes those it spells
    texts = [c.text for c in src]
    spelt = list(dict.fromkeys(n["spelt"] for n in found["names"].values()))
    hint = HINT.format(T=langs.translation(tr_language, allow_und=True).name, names=", ".join(spelt)) if spelt else ""
    answers, why = ask([(NAMES.format(L=lang.name, hint=hint, lines="\n".join(texts[k:k + LINES])), 3000, _listed)
                        for k in range(0, len(texts), LINES)], tally)
    if why or None in answers:
        failed.append(f"its names ({why or 'no answer could be read'})")
    listed, declined = accepted(lang, [n for a in answers for n in a or ()], "\n".join(texts), names)
    for name in listed:
        names[name] = ""
        record["names"].append({"name": name, "by": "model", "places": sum(name in text for text in texts)})

    # The names and terms its translation into written Chinese writes: those the model lists from the translation's
    # lines, told nothing, and those it quotes (quoted), each taken as its reader takes a name (accepted); a word of
    # the film where its lines write it and it can be a name in their language
    written, from_tr, how = written_as(lang, d, tr_language), [], {}
    if written:
        reader = langs.in_script(langs.get(tr_language), lang.script or langs.REGISTRY[lang.code]["script"])
        lines = [c.text for c in written]
        answers, why = ask([(NAMES.format(L=reader.name, hint="", lines="\n".join(lines[k:k + LINES])), 3000, _listed)
                            for k in range(0, len(lines), LINES)], tally)
        if why or None in answers:
            failed.append(f"the names in its translation ({why or 'no answer could be read'})")
        by_model, (terms, once) = [n for a in answers for n in a or ()], quoted(written)
        from_tr, unfit = accepted(reader, by_model + terms, "\n".join(lines), {}, titles_only=True)
        marked = terms + [n["name"] for n in once]
        once = [n for n in once if n["name"] not in by_model]  # the model's list has it: declined, if at all, as listed
        how = {n["name"]: [h for h, of in (("model", by_model), ("quotes", marked)) if n["name"] in of]
               for n in [*once, *unfit, *({"name": name} for name in from_tr)]}
        declined += [{"name": n["name"], "by": "translation", "how": how[n["name"]], "why": n["why"]}
                     for n in [*once, *unfit]]
    waiting = list(from_tr)

    def take(texts):
        """Each name or term of the translation's still waiting that the lines write, taken as a word of the film."""
        for name in [n for n in waiting if any(n in text for text in texts)]:
            waiting.remove(name)
            if name in names:
                continue
            if not lang.nameable(name):
                declined.append({"name": name, "by": "translation", "how": how[name],
                                 "why": f"a dictionary word in {lang.name}"})
                continue
            names[name] = ""
            record["names"].append({"name": name, "by": "translation", "how": how[name],
                                    "places": sum(name in text for text in texts)})

    take(texts)
    record.update(declined=declined, respelt=respelt, left=left)

    # The model's verdict on each word the tokenizer still guesses, with the first line it is in
    guesses: dict[str, dict] = {}
    for c in src:
        for word in lang.guessed(c.text, names):
            guess = guesses.setdefault(word, {"word": word, "places": 0, "line": c.text, "t0": c.start, "t1": c.end})
            guess["places"] += 1
    asked = list(guesses.values())
    known = KNOWN.format(names=", ".join(names)) if names else ""
    batches = [asked[k:k + BATCH] for k in range(0, len(asked), BATCH)]
    prompts = [WORDS.format(L=lang.name, known=known, items="\n".join(
        f"{i}: {g['word']}   in: {g['line']}" for i, g in enumerate(batch))) for batch in batches]
    answers, why = ask([(prompt, 8000, _judged(len(batch)), k * SECOND)
                        for prompt, batch in zip(prompts, batches) for k in range(ASKINGS)], tally)
    if why or None in answers:
        failed.append(f"the words it guessed ({why or 'no answer could be read'})")
    words = {}
    for n, batch in enumerate(batches):
        askings = answers[n * ASKINGS:(n + 1) * ASKINGS]
        for i, guess in enumerate(batch):
            guess.update(judged(lang, guess["word"], [(a or {}).get(i) for a in askings], names))
            words[guess["word"]] = guess["parts"]
    record["words"] = asked

    # A transcript's names written as its translation into written Chinese writes them, once the model has answered
    # about the lines as they were heard
    translated = []
    if transcribed and written:
        # led by the translation's names (heard_as), and by the film's names where it led to no rewrite (as_translated)
        changes, unmade = heard_as(lang, src, written, from_tr)
        ours = {(c["line"], p) for c in changes for p in range(c["start"], c["end"])}
        changes += [c for c in as_translated(lang, src, written, names)
                    if not ours.intersection((c["line"], p) for p in range(c["start"], c["end"]))]
        unmade = [c for c in unmade if not any(c["line"] == x["line"] and c["start"] == x["start"] for x in changes)]
        made, not_made = rewrite(d, lang, src, changes) if changes else ([], [])
        for line in made + not_made:
            line.update(by="translation", **{"as": list(dict.fromkeys(c["as"] for c in changes
                                                                      if c["line"] == line["line"]))})
        for c in unmade:
            cue = src[c["line"]]
            left.append({"line": c["line"], "t0": cue.start, "t1": cue.end, "text": cue.text,
                         "now": cue.text[:c["start"]] + c["to"] + cue.text[c["end"]:], "names": [[c["from"], c["to"]]],
                         "by": "translation", "as": [c["as"]], "why": c["why"]})
        respelt, left, translated = respelt + made, left + not_made, made
        src = load_cues(d / "src.srt", lang.clean)
        texts = [c.text for c in src]
        take(texts)
        for name in record["names"]:
            if name.get("how"):  # a translation's name or term, in the lines as they are now
                name["places"] = sum(name["name"] in text for text in texts)
        now = {old: new for line in made for old, new in line["names"]}
        for name in record["names"]:
            if name["name"] in now:
                name["written"] = now[name["name"]]
        for old, new in now.items():
            if old in names:
                names.setdefault(new, names[old])
                if not any(old in text for text in texts):
                    del names[old]
        record.update(respelt=respelt, left=left)
    declined += [{"name": name, "by": "translation", "how": how[name], "why": "not in the film's lines"}
                 for name in waiting]

    # A name the translation spells is read as it spells it (单 as shàn in a name spelt "Shan"): said where that
    # isn't the name's usual reading
    tokenize, usual = lang.knowing(names, words), lang.knowing(dict.fromkeys(names, ""), words)
    for name in record["names"]:
        read = "".join(w.above for w in tokenize(name["name"]))
        if read != "".join(w.above for w in usual(name["name"])):
            name["read"] = read

    (d / "vocabulary.json").write_text(json.dumps(record, ensure_ascii=False, indent=1), encoding="utf-8")
    if tr:
        trace.note("vocab.offset", **record["offset"], names=len(found["names"]))
    trace.note("vocab.names", names=record["names"], declined=declined)
    if respelt or left:
        trace.note("vocab.respelt", lines=respelt, left=left)
    trace.note("vocab.words", words=record["words"])
    split = sum(len(parts) > 1 for parts in words.values())
    one_way = (f", written one way in {_n(len(respelt) - len(translated), 'line')}"
               if len(respelt) > len(translated) else "")
    as_written = f"; written as the translation writes them in {_n(len(translated), 'line')}" if translated else ""
    its = (f", {sum(n['by'] == 'translation' for n in record['names']) - len(found['names'])} more its "
           f"{reader.name} translation writes" if written else "")
    print(f"  the film's own words: {_n(len(found['names']), 'name')} the translation spells{one_way}, {len(listed)} "
          f"more the model lists{its}{as_written}; {_n(len(words), 'word')} guessed, {split} split; ${tally.cost:.5f}",
          flush=True)
    if failed:
        print(f"  the film's own words: the model wasn't asked about {' or '.join(failed)}: the free rules "
              "decided those", flush=True)
    return replace(lang, tokenize=tokenize)
