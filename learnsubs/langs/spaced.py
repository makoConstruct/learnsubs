"""Shared support for languages written in Latin script with spaces between words.

A word is a whitespace-separated token (so French "l'homme" stays one word, as it is spoken);
punctuation-only tokens ("?" in French "Quoi ?") stick to the previous word. The aligner gets the
spelling with accents removed and numbers spelled out.
"""
import re
import unicodedata

from num2words import num2words

from ..text import Word

_LIGATURES = str.maketrans({"œ": "oe", "æ": "ae", "ß": "ss", "ø": "o", "ł": "l", "đ": "d", "’": "'", "ʼ": "'"})


def spell_numbers(text: str, num_lang: str) -> str:
    """'15h30' -> 'quinze h trente' (num2words language code)."""
    def say(m):
        s = m.group(0).replace(",", ".")
        try:
            return f" {num2words(float(s) if '.' in s else int(s), lang=num_lang)} "
        except (NotImplementedError, ValueError, OverflowError):
            return " "
    return re.sub(r"\d+(?:[.,]\d+)?", say, text)


def romanize(text: str, num_lang: str) -> str:
    """Lowercase a-z and apostrophe, the MMS aligner's alphabet."""
    s = spell_numbers(text.lower().translate(_LIGATURES), num_lang)
    s = "".join(c for c in unicodedata.normalize("NFKD", s) if not unicodedata.combining(c))
    return re.sub(r"[^a-z']", "", s)


def clean(text: str) -> str:
    """Sound cues [rires] (musique) *cris*, ASS tags, music notes, dialogue dashes and line breaks."""
    text = re.sub(r"\[[^\]]*\]|\([^)]*\)|\*[^*]*\*|{[^}]*}|[♪♫]", "", text).replace("\\N", "\n")
    lines = [re.sub(r"^\s*[-–—]\s*", "", l).strip() for l in text.split("\n")]
    return " ".join(l for l in lines if l)


def tokenize(text: str, num_lang: str) -> list[Word]:
    words: list[Word] = []
    lead = ""  # punctuation before the first word
    for tok in text.split():
        core = re.sub(r"^[^\w]+|[^\w]+$", "", tok)
        if not core:
            if words:
                words[-1].surface += " " + tok
            else:
                lead += tok + " "
            continue
        words.append(Word(lead + tok, core, "", romanize(core, num_lang), ""))
        lead = ""
    return words
