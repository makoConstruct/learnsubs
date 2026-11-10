"""A language's second script (languages.json: a language's `second`, and `conversions`): text in its stored script
written in the other, letter for letter. Serbian Cyrillic to Latin is the one there is. The site has the same rule
(web/src/lib/scripts.ts), and tests/scripts.json holds both to the same cases."""
from . import _JSON

TABLES: dict[str, dict[str, str]] = _JSON["conversions"]  # per converter: each lower-case letter and what it becomes


def convert(by: str, text: str) -> tuple[str, list[int]]:
    """`text` converted by the table `by`, and where each of its code points is in the result, with one more for the
    end: a span [a, b) of `text` is [at[a], at[b]) of the result.

    A lower-case letter in the table becomes its entry; a letter not in it, and anything that isn't a letter, stays.
    A capital becomes its entry's capital form: where that is two letters (Љ), both are capitals (LJ) when the letter
    beside it is a capital, and otherwise the first only (Lj). The letter beside it is the character right after it
    if that is a letter, and if not, the one right before."""
    table = TABLES[by]
    out, at, n = [], [], 0
    for i, c in enumerate(text):
        at.append(n)
        becomes = table.get(c.lower())
        if becomes is None:
            piece = c
        elif c in table:
            piece = becomes
        else:
            after = text[i + 1] if i + 1 < len(text) else ""
            beside = after if after.isalpha() else text[i - 1] if i else ""
            piece = becomes.upper() if len(becomes) == 1 or beside.isupper() else becomes.capitalize()
        out.append(piece)
        n += len(piece)
    return "".join(out), at + [n]
