"""A film's own words, for a language whose tokenizer knows only a dictionary (Chinese: Lang.spelt, nameable, guessed,
unglued, knowing), found once, after the source's lines exist and before they are split into words (job.make_source).

jieba cuts 程小时 (Cheng Xiaoshi, Link Click's lead) as 程|小时 "Cheng, hours", and where no dictionary word fits it
guesses: that keeps 陆光 (Lu Guang) whole and finds 床戏 "bed scene", and it glues 问乔苓 ("ask" and the name Qiao
Ling) and 这新 ("this" and "new") into words that don't exist. What the film itself gives, each feeding the next:

1. The names its translation spells (translation_names; free). A supplied translation in Latin letters writes a name
   as capitalised words, "Cheng Xiaoshi", "Quede": a run of the source's characters near one in time that the words
   spell is that name. The two files needn't be lined up: the matches pile up at their offset (offset), which is
   traced, as a second opinion on the sync.
2. What becomes of each word the tokenizer still guesses, once the names are words: by Lang.unglued, the free rule.

film returns the Lang whose `tokenize` knows them, writes them to vocabulary.json in the job's directory, and notes
them for the debugger (vocab.offset, vocab.names, vocab.words: the rules names-offset, name and word of
`decisions`). The lines themselves (transcribe.sentence_cues' cuts) were made before, by the plain tokenizer.
"""
import json
import re
import statistics
from collections import Counter
from dataclasses import replace
from pathlib import Path

from . import langs, trace
from .text import clean_tr, load_cues

NEAR_MS = 3000  # how far from a line of the translation a line of the source may be, and still write the name it spells
# The files' offset is the densest 4 s of the differences between a spelt name's line and each line that spells it
# (two bins of BIN_MS): believed with PILE matches or more there, and CLEAR times the next densest 2 s elsewhere.
# Bilibili's own Chinese file against the English of the same film's MKV: 16 matches at +35.33 s on Link Click S01E01
# and 23 at +35.45 s on S01E02, against 2 and 3. Files already lined up pile at 0, where they are taken to be anyway.
BIN_MS, PILE, CLEAR = 2000, 5, 3
_CAPITALISED = re.compile(r"\b[A-Z][a-z]+\b")


def spellings(tr) -> list[dict[str, str]]:
    """For each line of the translation (a Cue), the names it may spell, {the letters in lower case: as it writes
    them}: each word it writes with a capital and nowhere in lower case ("Quede"; not "Hey", which it also writes
    "hey"), and two or three of them in a row, joined ("chengxiaoshi": "Cheng Xiaoshi")."""
    lower = set(re.findall(r"\b[a-z]+\b", " ".join(c.text for c in tr)))
    out = []
    for c in tr:
        keys, row = {}, []  # row: the capitalised words that stand in a row, up to here
        last = None
        for m in _CAPITALISED.finditer(c.text):
            if m.group().lower() in lower:
                row, last = [], None
                continue
            if last is None or c.text[last:m.start()].strip():
                row = []
            row.append(m.group())
            last = m.end()
            for n in (1, 2, 3):
                if n <= len(row):
                    keys["".join(row[-n:]).lower()] = " ".join(row[-n:])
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
    keys = spellings(tr)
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


def _n(n: int, what: str) -> str:
    return f"{n} {what}{'s' * (n != 1)}"


def latin(code: str) -> bool:
    """Whether a translation in language `code` is written in Latin letters, and so spells names in them."""
    return langs.REGISTRY.get(code, {}).get("script") == "Latn"


def film(lang, d: Path, *, tr_language: str = "en"):
    """`lang` as it splits the lines of the film in `d` (src.srt, and the supplied translation's tr.srt when it was
    read, in `tr_language`): a Lang whose `tokenize` knows the film's own words (Lang.knowing). `lang` itself for a
    language with no such rules. Writes d/vocabulary.json: {"offset": {"ms", "pile", "rest"}, "names": [{"name",
    "by", "spelt", "places"}], "words": [{"word", "parts", "by", "edge", "limit", "places", "line", "t0", "t1"}]},
    and notes the same for the debugger."""
    if getattr(lang, "knowing", None) is None:
        return lang
    src = load_cues(d / "src.srt", lang.clean)
    tr = load_cues(d / "tr.srt", clean_tr) if (d / "tr.srt").exists() and latin(tr_language) else []
    found = translation_names(lang, src, tr)
    names = {name: n["key"] for name, n in found["names"].items()}
    record = {"offset": {"ms": found["offset_ms"], "pile": found["pile"], "rest": found["rest"]},
              "names": [{"name": name, "by": "translation", "spelt": n["spelt"], "places": n["places"]}
                        for name, n in found["names"].items()]}

    guesses: dict[str, dict] = {}  # each word the tokenizer still guesses, with the first line it is in
    for i, c in enumerate(src):
        for word in lang.guessed(c.text, names):
            guess = guesses.setdefault(word, {"word": word, "places": 0, "line": c.text, "t0": c.start, "t1": c.end})
            guess["places"] += 1
    words = {}
    for word, guess in guesses.items():
        words[word], edge = lang.unglued(word, names)
        guess.update(parts=words[word], by="frequency", edge=edge)
    record["words"] = list(guesses.values())

    (d / "vocabulary.json").write_text(json.dumps(record, ensure_ascii=False, indent=1), encoding="utf-8")
    if tr:
        trace.note("vocab.offset", **record["offset"], names=len(names))
    trace.note("vocab.names", names=record["names"])
    trace.note("vocab.words", words=record["words"])
    split = sum(len(parts) > 1 for parts in words.values())
    print(f"  the film's own words: {_n(len(names), 'name')} the translation spells; {_n(len(words), 'word')} guessed, "
          f"{split} split", flush=True)
    return replace(lang, tokenize=lang.knowing(names, words))
