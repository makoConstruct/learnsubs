"""How wide text is drawn, in columns: line wrapping counts these (web/src/lib/render/width.ts does the same).

A character is one column, two in the registry's `wide` ranges (CJK, Hangul, fullwidth forms: langs/languages.json),
and none if it is a combining mark (vowel signs, accents written as marks)."""
import unicodedata

from .langs import WIDE


def cols(text: str) -> int:
    n = 0
    for ch in text:
        if unicodedata.category(ch).startswith("M"):
            continue
        c = ord(ch)
        n += 2 if any(a <= c <= b for a, b in WIDE) else 1
    return n
