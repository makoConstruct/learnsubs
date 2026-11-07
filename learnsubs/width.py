"""How wide text is drawn, in columns: line wrapping counts these (web/src/lib/render/width.ts does the same).

A character is one column, two in the registry's `wide` ranges (CJK, Hangul, fullwidth forms: langs/languages.json),
and none if it is a combining mark (vowel signs, accents written as marks) or an invisible format character (_ZERO).
Only those: other format characters, such as the Arabic number signs U+0600-0605 and U+06DD, are drawn."""
import re
import unicodedata

from .langs import WIDE

# Zero-width spaces and joiners, direction marks, word joiner, invisible math operators, BOM (width.ts: ZERO).
_ZERO = re.compile("[\u200b-\u200f\u2060-\u2064\ufeff]")


def cols(text: str) -> int:
    n = 0
    for ch in text:
        if unicodedata.category(ch).startswith("M") or _ZERO.match(ch):
            continue
        c = ord(ch)
        n += 2 if any(a <= c <= b for a, b in WIDE) else 1
    return n
