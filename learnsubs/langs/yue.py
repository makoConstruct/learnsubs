"""Cantonese, as Hong Kong writes it (traditional characters; a supplied source may be simplified: in_script).

Each part rests on an experiment in work/chinese-support/experiments:
- Words (E8): PyCantonese 5.0.0's `segment` on each stretch of Han characters, after number expressions and Latin words
  are cut out whole. F1 82.8 on UD Cantonese-HK; 87 of 199 film-like lines had a split wrong for study.
- Jyutping over each word (E7): ToJyutping 3.2.0 on the whole line, with a reviewed override list (返 faan1 "back", 咪
  mai6 "isn't it", 唧 zek1, 坐 co5 "sit", and 下 haa5 "a bit" after 23 verbs: 睇下 "have a look") and 呀 read aa3.
  About 1.3 wrong readings per 100 characters on film (medium confidence; about 2 without the overrides).
- Numbers (E10): digits are read as Hong Kong speech says them (yue_numbers.spans): 2個 "two (of them)" is 兩個 loeng5
  go3, $20 is 二十蚊 "twenty dollars". The text keeps its digits; the reading and the aligner get the spoken form.
- The aligner's letters (E2): MMS is given toneless Mandarin pinyin of what a word says (zh.roman), as for Mandarin:
  94.2% of words within 100 ms of a reference on 2,732 words of 9 clips. A word with no letters (Latin, the particle
  㗎, 嗰 "that") is timed between its neighbours.
- A transcript (E1b): Qwen3-ASR's text for each chunk, through three guards (a loop cut to two, a run of another
  script removed, a chunk too dense to be speech dropped), in traditional characters with the Cantonese rules (heard).
- Names a Latin translation spells (spelt, for vocab.translation_names): a run of 2 to 4 characters whose syllables a
  capitalised word or words of the translation spell, by Jyutping without tones or as Hong Kong spells names (陳 Chan,
  志 Chi: yue_names, written for plan 4b from Claude's knowledge, no experiment). Hong Kong joins a given name's
  syllables with a hyphen (Chi-bun, Au-Yeung), and the translation's hyphenated words are read as one (HYPHENS).
Cleaning is Mandarin's (zh.clean, zh.shown): a rebuilt source layer depends on `clean` staying exactly zh's.
"""
import functools
import re

from . import han, yue_names, zh
from .yue_numbers import spans
from ..text import Word, _core

clean = zh.clean
shown = zh.shown
HYPHENS = True  # a name in a Latin translation may join its syllables with hyphens: Chi-bun (vocab.spellings)

# The overrides (E7, engines.py), and the verbs 下 "a bit" follows as haa5 (揾 is another form of 搵 "find")
_OVERRIDES = {"返": "faan1", "咪": "mai6", "唧": "zek1", "坐": "co5"}
_VERBS_A_BIT = "睇試諗搵唱等傾行坐問食玩聽講飲休息瞓洗執學望揾"
# Words that start with 下 haa6, which stay so after those verbs: "afternoon", "below", "next time", "afternoon"
# (飲下午茶 "have afternoon tea"). Not 下一 or 下個: 睇下一個 is as often "take a look at one" as "see the next". Not 下邊
# "underneath": 下 "a bit" before 邊個 "who", 邊度 "where" is commoner (睇下邊個先到 "let's see who arrives first").
_DOWN_WORDS = ("下午", "下面", "下次", "下晝")

# What a line is cut into before PyCantonese: a number expression, a Latin word, a stretch of Han characters
_NUMBER = r"(?:(?:US|HK)?\$)?\d+(?:,\d{3})*(?:[.:：/-]\d+)?%?"  # ： a full-width colon, in a time (3：15)
_LATIN = r"[A-Za-z]+(?:['’][A-Za-z]+)*"
_HAN = r"[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\U00020000-\U0003134f〇々]+"
_TOKEN = re.compile(f"(?P<number>{_NUMBER})|(?P<latin>{_LATIN})|(?P<han>{_HAN})")


@functools.cache
def _converter():
    """ToJyutping with the overrides: `customize` gives a converter of its own and leaves the module's as it was (its
    entries are kept on the shared trie's nodes under this converter, weakly: hence the cache). ToJyutping takes the
    longest entry that matches where it stands, so <verb>下 would read the 下 of a word starting there haa5 too (飲下午茶):
    each such word gets a longer entry after each verb, the word read as ToJyutping reads it."""
    import ToJyutping
    read = lambda text: " ".join(r for _, r in ToJyutping.get_jyutping_list(text))
    entries = dict(_OVERRIDES)
    for verb in _VERBS_A_BIT:
        said = _OVERRIDES.get(verb) or read(verb)
        entries[verb + "下"] = f"{said} haa5"
        for word in _DOWN_WORDS:
            entries[verb + word] = f"{said} {read(word)}"
    return ToJyutping.customize(entries)


def _house(text: str, i: int, reading: str | None) -> str | None:
    """The house rules, on a character as it stands: 呀 aa3 (ToJyutping reads 呀嘛 aa6 maa5); 吓 haa2 "huh?" where it is
    an utterance of its own (the line's first character, or the first after a mark or a space: 吓？, 吓，我冇 "huh, I
    didn't"), else haa5 "a bit" after a word (睇吓我 "take a look at me", 高少少吓 "a bit higher"), whatever the verb."""
    c = text[i]
    if c == "呀":
        return "aa3"
    if c == "吓":
        return "haa5" if i and text[i - 1].isalnum() else "haa2"
    return reading


def jyutping(text: str) -> list[str | None]:
    """One reading per character of `text`, None where it has none (a mark, a Latin letter, a digit): ToJyutping with
    the overrides, on the whole line, then the house rules for 呀 and 吓 (_house)."""
    return [_house(text, i, r) for i, (_, r) in enumerate(_converter().get_jyutping_list(text))]


def _analysis(text: str, script: str | None) -> str:
    """Same length as `text`: full-width digits and Latin letters as ASCII, and a simplified line ("Hans") in
    traditional characters with the Cantonese rules (han.to_hant), where that keeps its length."""
    folded = text.translate(zh._WIDE)
    if script == "Hans":
        hant = han.to_hant(folded, cantonese=True)
        return hant if len(hant) == len(folded) else folded
    return folded


def _pieces(a: str):
    """`a` cut into pieces that cover it, each (start, end, kind): "number", "latin", a word of PyCantonese's ("han"),
    or what is between them ("other"), a run of letters or digits of another script on its own."""
    import pycantonese
    at = 0
    for m in _TOKEN.finditer(a):
        for g in re.finditer(r"[^\W_]+|[\W_]+", a[at:m.start()]):
            yield at + g.start(), at + g.end(), "other"
        if m.lastgroup == "han":
            k = m.start()
            for word in pycantonese.segment(m.group()):
                yield k, k + len(word), "han"
                k += len(word)
        else:
            yield m.start(), m.end(), m.lastgroup
        at = m.end()
    for g in re.finditer(r"[^\W_]+|[\W_]+", a[at:]):
        yield at + g.start(), at + g.end(), "other"


def _words(text: str, script: str | None) -> tuple[list[Word], list[str]]:
    """The words of `text`, and the letters each gives compare_key. Cut as zh._words cuts: a piece with no letter or
    digit sticks to the word before it, or leads the first. A word says its core, but where a number span
    (yue_numbers.spans) overlaps it, the span's spoken form: the whole form goes to the first word the span overlaps,
    and the characters of other words inside it say nothing (a span may take in marks, Han characters and Latin words
    that are context for its digits: 2、3月15日 "the 15th of the 2nd or 3rd month" is one span). Jyutping is read once,
    on the line as said, and each syllable goes to the word that says the character it was read from."""
    a = _analysis(text, script)
    words: list[Word] = []
    latin: list[bool] = []  # which words are Latin words
    places = []  # each word's surface and core in `text`: (start, end, core start, core end)
    lead, lead_at = "", None
    for start, end, kind in _pieces(a):
        piece = text[start:end]
        core = _core(piece)
        if not core:
            if words:
                words[-1].surface += piece
                places[-1][1] = end
            elif piece.strip():
                lead, lead_at = lead + piece, start if lead_at is None else lead_at
            continue
        k = start + piece.find(core)
        words.append(Word(lead + piece, core, "", "", ""))
        latin.append(kind == "latin")
        places.append([start if lead_at is None else lead_at, end, k, k + len(core)])
        lead, lead_at = "", None
    owner = [None] * len(text)  # which word says each character of the text, as written
    for n, (_, _, k, e) in enumerate(places):
        owner[k:e] = [n] * (e - k)
    said, says = [], []  # the line as said, and which word says each of its characters
    at = 0
    for start, end, form in spans(a) if re.search(r"\d", a) else ():  # spans costs about the square of the length
        said.append(a[at:start])
        says += owner[at:start]
        first = next((n for n, (s, e, _, _) in enumerate(places) if s < end and start < e), None)
        said.append(form)
        says += [first] * len(form)
        at = end
    said.append(a[at:])
    says += owner[at:]
    line = "".join(said)
    readings = jyutping(line)
    keys = []
    for n, w in enumerate(words):
        mine = [i for i, o in enumerate(says) if o == n]
        what = "".join(line[i] for i in mine)
        w.above = " ".join(readings[i] for i in mine if readings[i])
        w.roman = zh.roman(what)
        w.surface = w.surface.strip()
        keys.append(re.sub(r"[^a-z]", "", what.lower() if latin[n] else w.above))
    return words, keys


def _key(text: str, script: str | None) -> str:
    return "".join(_words(text, script)[1])


def tokenize(text: str) -> list[Word]:
    return _words(text, None)[0]


def compare_key(text: str) -> str:
    """The toneless Jyutping of `text` as tokenize reads it, a to z only; a Latin word as written, in lower case (as
    said, where a number span takes it in: No.1 "number one")."""
    return _key(text, None)


# ---------- names a translation spells (vocab.translation_names) ----------

_RUN = re.compile(_HAN)
_PAIRS = {s for s in yue_names.SURNAMES if len(s) == 2}  # surnames of two characters, matched as one unit (歐陽)


def _units(chars: str) -> list[tuple[int, frozenset[str]]]:
    """The ways `chars` may start: its first character, and a surname of two that starts it, each (length, forms)."""
    units = [(1, yue_names.spellings(chars[0]))]
    if chars[:2] in _PAIRS:
        units.append((2, yue_names.spellings(chars[:2])))
    return units


def _spells(chars: str, key: str) -> bool:
    """Whether `key` (a-z) spells `chars`, each character, or a surname of two, by one of its forms (yue_names)."""
    if not chars:
        return not key
    return any(key.startswith(form) and _spells(chars[n:], key[len(form):])
               for n, forms in _units(chars) for form in forms)


def _spelt(texts: list[str], keys, script: str | None) -> list[tuple[int, int, int, str]]:
    """spelt, of lines written in `script`, each read through its analysis copy (_analysis) as tokenize reads it."""
    heads: dict[str, list[str]] = {}  # a first syllable's form: the keys that start with it
    for key in keys:
        for n in range(1, len(key) + 1):
            heads.setdefault(key[:n], []).append(key)
    found = set()
    for i, text in enumerate(texts):
        for run in _RUN.finditer(_analysis(text, script)):
            chars, at = run.group(), run.start()
            for k in range(len(chars) - 1):
                for m, forms in _units(chars[k:]):
                    for form in forms:
                        for key in heads.get(form, ()):
                            for n in (2, 3, 4):
                                if m <= n and k + n <= len(chars) and _spells(chars[k + m:k + n], key[len(form):]):
                                    found.add((i, at + k, at + k + n, key))
    return sorted(found)


def spelt(texts: list[str], keys) -> list[tuple[int, int, int, str]]:
    """Where lines of a film write what its translation spells: (line, start, end, key) for each run of 2 to 4 Han
    characters in a line of `texts` that a key spells, each character by one of its forms (yue_names.spellings: its
    usual Jyutping reading without its tone, or as Hong Kong spells it in a name), and a surname of two (歐陽 Au-Yeung, 司徒
    Szeto) by its own spelling. keys: a-z, each a word the translation writes with a capital, or two or three of them
    in a row joined, hyphens dropped ("kwokchibun": "Kwok Chi-bun"; vocab.spellings). As zh.spelt, with Hong Kong's
    spellings for pinyin's. The places are the line's own."""
    return _spelt(texts, keys, None)


def in_script(script: str) -> dict:
    """tokenize and compare_key for text written in `script` (langs.in_script): "Hant" as they are; "Hans", a supplied
    simplified source, read through a same-length traditional copy, the words keeping the characters as written."""
    if script != "Hans":
        return {"tokenize": tokenize, "compare_key": compare_key}
    return {"tokenize": lambda text: _words(text, script)[0], "compare_key": lambda text: _key(text, script)}


# What a transcript keeps of Qwen3-ASR's answer for a chunk (E1b, scripts/qwen_usable.py `guard`): Qwen sometimes loops
# on a short unit, writes a run in another script, or answers with more than the chunk could hold.
_LOOP = re.compile(r"(.{1,6}?)\1{3,}", re.S)  # G1: a unit of 1 to 6 characters, marks too, 4 or more times in a row
# G2: a run of Thai, Cyrillic, kana, Hangul, Arabic or Devanagari letters and the marks after it (Latin stays: Hong Kong
# speech mixes in English)
_OTHER = re.compile(r"[\u0e00-\u0e7f\u0400-\u04ff\u3040-\u30ff\uac00-\ud7af\u0600-\u06ff\u0900-\u097f]+[\s,.!?，。！？]*")
# G3's tokens: a Latin word, a digit, a Han character
_SAID = re.compile(r"[A-Za-z][A-Za-z']*|\d|[\u3400-\u9fff\U00020000-\U0003ffff々〇]")
MAX_SAID_PER_S = 9.0  # G3: Cantonese dialogue runs at about 4 to 7 syllables a second


def heard(text: str, seconds: float) -> tuple[str, list[str]]:
    """A transcriber's answer for a chunk of `seconds` as the transcript keeps it, and the guards that changed it, by
    name, in the order they apply: "repeat", a unit 4 or more times in a row cut to two copies (哈哈哈哈哈 "hahaha" to
    哈哈); "script", a run of another script's letters removed (_OTHER); "dense", more than MAX_SAID_PER_S tokens a
    second left, and the chunk dropped whole (""). What is kept is in traditional characters with the Cantonese rules
    (han.to_hant): Qwen often writes simplified ones."""
    guards = []
    for name, pattern, by in (("repeat", _LOOP, lambda m: m.group(1) * 2), ("script", _OTHER, "")):
        guarded = pattern.sub(by, text)
        if guarded != text:
            guards.append(name)
        text = guarded
    if len(_SAID.findall(text)) > MAX_SAID_PER_S * seconds:
        return "", [*guards, "dense"]
    return han.to_hant(text, cantonese=True), guards
