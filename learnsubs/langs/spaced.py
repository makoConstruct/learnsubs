"""Shared support for languages written with spaces between words, in any script.

A word is a whitespace-separated token (so French "l'homme" stays one word, as it is spoken; Persian words keep
their zero-width non-joiners); punctuation-only tokens ("?" in French "Quoi ?") stick to the previous word, and
combining marks (Hindi vowel signs, Arabic and Hebrew vowel points) stay part of the word. The aligner gets the
pronunciation in its a-z alphabet: Latin spelling with accents removed (romanize), or uroman for other scripts
(uromanize, the romaniser the MMS aligner was trained with), with numbers spelled out in the language first.
"""
import re
import unicodedata
from typing import Callable

from num2words import num2words

from ..text import DIRECTIONAL, Word, _core
from . import Lang, from_record

_LIGATURES = str.maketrans({"œ": "oe", "æ": "ae", "ß": "ss", "ø": "o", "ł": "l", "đ": "d", "ı": "i", "’": "'", "ʼ": "'"})

_SW_ONES = "sifuri moja mbili tatu nne tano sita saba nane tisa".split()
_SW_TENS = [None, "kumi", "ishirini", "thelathini", "arobaini", "hamsini", "sitini", "sabini", "themanini", "tisini"]


def swahili_number(n: int) -> str:
    """Swahili cardinal (num2words has none): 1984 -> 'elfu moja mia tisa themanini na nne'."""
    if n < 10:
        return _SW_ONES[n]
    if n < 100:
        t, o = divmod(n, 10)
        return _SW_TENS[t] + (f" na {_SW_ONES[o]}" if o else "")
    for unit, name in ((10 ** 9, "bilioni"), (10 ** 6, "milioni"), (1000, "elfu"), (100, "mia")):
        if n >= unit:
            q, r = divmod(n, unit)
            head = f"{name} {swahili_number(q)}"
            return head + ((" na" if r < 10 else "") + f" {swahili_number(r)}" if r else "")
    raise AssertionError(n)


_MI_ONES = "kore tahi rua toru whā rima ono whitu waru iwa".split()


def maori_number(n: int) -> str:
    """Māori cardinal (num2words has none): 1984 -> 'kotahi mano iwa rau waru tekau mā whā'. A multiplier of one is
    kotahi (kotahi rau); units after tens or a larger unit join with mā."""
    if n < 10:
        return _MI_ONES[n]
    if n < 100:
        t, o = divmod(n, 10)
        return ("tekau" if t == 1 else f"{_MI_ONES[t]} tekau") + (f" mā {_MI_ONES[o]}" if o else "")
    for unit, name in ((10 ** 9, "piriona"), (10 ** 6, "miriona"), (1000, "mano"), (100, "rau")):
        if n >= unit:
            q, r = divmod(n, unit)
            head = f"{'kotahi' if q == 1 else maori_number(q)} {name}"
            return head + ((" mā" if r < 10 else "") + f" {maori_number(r)}" if r else "")
    raise AssertionError(n)


_SPELLERS = {"sw": swahili_number, "mi": maori_number}  # ours, where num2words has none


def spell_numbers(text: str, num_lang: str | None) -> str:
    """'15h30' -> 'quinze h trente' (num2words language code; "sw" and "mi" are ours). Numbers in a language without a
    speller are dropped: the aligner places them between their neighbours."""
    def say(m):
        s = unicodedata.normalize("NFKC", m.group(0)).replace(",", ".")
        try:
            n = float(s) if "." in s else int(s)
            if num_lang in _SPELLERS:
                return f" {_SPELLERS[num_lang](int(n))} "
            return f" {num2words(n, lang=num_lang)} " if num_lang else " "
        except (NotImplementedError, ValueError, OverflowError):
            return " "
    return re.sub(r"\d+(?:[.,]\d+)?", say, text)


def romanize(text: str, num_lang: str | None) -> str:
    """Lowercase a-z and apostrophe, the MMS aligner's alphabet, from Latin script."""
    s = spell_numbers(text.lower().translate(_LIGATURES), num_lang)
    s = "".join(c for c in unicodedata.normalize("NFKD", s) if not unicodedata.combining(c))
    return re.sub(r"[^a-z']", "", s)


_uroman = None


def uromanize(text: str, lcode: str, num_lang: str | None = None) -> str:
    """The aligner's a-z from any script, by uroman (lcode: ISO 639-3, e.g. "rus")."""
    global _uroman
    if _uroman is None:
        import uroman
        _uroman = uroman.Uroman()
    s = _uroman.romanize_string(spell_numbers(text, num_lang), lcode=lcode)
    return romanize(s, None)


def clean(text: str) -> str:
    """Sound cues [rires] (musique) *cris*, ASS tags, music notes, dialogue dashes and line breaks; and the direction
    marks a language written right to left keeps on screen (text.DIRECTIONAL), which are no part of a word."""
    text = DIRECTIONAL.sub("", text)
    text = re.sub(r"\[[^\]]*\]|\([^)]*\)|\*[^*]*\*|{[^}]*}|[♪♫]", "", text).replace("\\N", "\n")
    lines = [re.sub(r"^\s*[-–—]\s*", "", l).strip() for l in text.split("\n")]
    return " ".join(l for l in lines if l)


def tokenize(text: str, roman: Callable[[str], str]) -> list[Word]:
    """roman: a word's core -> the aligner's letters (romanize or uromanize, with the language bound)."""
    words: list[Word] = []
    lead = ""  # punctuation before the first word
    for tok in text.split():
        core = _core(tok)
        if not core:
            if words:
                words[-1].surface += " " + tok
            else:
                lead += tok + " "
            continue
        words.append(Word(lead + tok, core, "", roman(core), ""))
        lead = ""
    return words


def make(code: str, record: dict) -> Lang:
    """A spaced language, from its record (languages.json `spoken`). `uroman`: its ISO 639-3 code when it isn't written
    in Latin script. `numbers`: "num2words" spells its numbers out, "own" one of _SPELLERS; without it they are left
    to the aligner. `fold`: letters replaced before cleaning. A `below` aid "by": "aligner": learners get the aligner's
    romanisation as Word.below."""
    uroman, numbers = record.get("uroman"), record.get("numbers")
    if numbers not in (None, "num2words", "own") or (numbers == "own") != (code in _SPELLERS):
        raise ValueError(f"{code}: numbers {numbers!r} (\"own\" is for {', '.join(_SPELLERS)})")
    num = code if numbers else None
    roman = (lambda s: uromanize(s, uroman, num)) if uroman else (lambda s: romanize(s, num))
    fold = str.maketrans(record.get("fold", {}))
    below = record.get("aids", {}).get("below", {}).get("by") == "aligner"

    def tok(text):
        words = tokenize(text, roman)
        for w in words if below else ():
            w.below = w.roman
        return words
    return Lang(**from_record(code, record), joiner=" ", cue_sep=" ", word_gap=" ", cased=True,
                clean=(lambda text: clean(text.translate(fold))) if fold else clean, tokenize=tok, compare_key=roman,
                hallucinations=re.compile(record["hallucinations"] + r"|amara\.org", re.I))
