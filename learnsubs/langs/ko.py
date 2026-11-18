"""Korean helpers. The language is spaced.py's (its words are split by spaces, its particles attached); this module
only knows what its punctuation doesn't say, by Kiwi's part-of-speech tags (kiwipiepy, loaded when first asked).

A transcript of Korean speech marks a sentence's end but seldom a clause's: "우연히 어떤 책을 만나서 그 책의 어떤 한
구절이…" ("by chance you meet a book, and a passage of that book…") has no comma after 만나서 (meet, and…), where the
speaker's subtitles start a line. Its clauses end in a verb's connective ending (-고, -서, -는데, -니까, -지만: Kiwi's EC)
or its final one (EF), which the grammar tells and a list of word endings can't: 지도 (a map) and 너도 (you too) end as
-도 (even if…) does.
"""
import functools

ENDINGS = {"EC": "a connective ending", "EF": "a final ending"}  # Kiwi's tags: what ends a clause


@functools.cache
def _kiwi():
    from kiwipiepy import Kiwi
    return Kiwi()


def ends_clause(before: str, after: str = "") -> str:
    """The tag of the ending `before` (a line's text up to a cut) ends with when that ends a clause (ENDINGS), else
    "": its last word's last morpheme (punctuation aside) is a verb's connective or final ending, and the next word
    (`after`'s first) is no auxiliary verb the ending binds its verb to (사귀고 싶어서, "wanting to make friends", is one
    verb: Kiwi's VX). Read with the two words before it and the next, for context."""
    words = before.split()
    if not words:
        return ""
    head = " ".join(words[-3:])
    following = after.split()[:1]
    morphemes = _kiwi().tokenize(" ".join([head, *following]))
    last = len(head) - len(words[-1])
    own = [m for m in morphemes if last <= m.start < len(head) and not m.tag.startswith("S")]
    if not own or own[-1].tag not in ENDINGS:
        return ""
    then = [m for m in morphemes if m.start > len(head)]
    return "" if then and then[0].tag == "VX" else own[-1].tag
