"""A model that writes each language in its own script: a word is the characters it would write.

`targets`: every language but Japanese, a token for each character of Word.written (langs/ fills it: numbers spelled
out as said, a Cantonese word as it is said, NFC and lower case). A word with nothing written has no target: the words
of a Cantonese number span after the first, which says it all (2、3月15日).
A Han character the vocabulary lacks is tried in the other script (学 for 學). A character still without
a token is ANY, and so is every digit: the model writes a number in words, so a digit still in a word (Hindi's 15, which
no speller wrote out) stands for letters nobody named, one ANY a digit. Spaces and punctuation are never targets.

`targets_ja`: Japanese by the longest match over the vocabulary, NFKC and lower case; the word as its file says it is
said (Word.said), else its core; where a character has no token, the whole word from its kana (Word.above), and a
character missing even from that is ANY. Readings written inline, 水仙(すいせん), lend their span to the words they read
(inline_readings).
"""
import functools
import re
import unicodedata

from learnsubs.ctc.streams import ANY, Targets
from learnsubs.text import Word

DROP = {"。", "、", "?", "!", "▁"}  # marks a vocabulary may have (▁ at utterance starts); blank or star absorbs them
KANA = re.compile(r"[ぁ-ゟァ-ヿ]+")  # hiragana, katakana, ー


def _written(c: str) -> bool:
    """A character a word is written with: a letter, a mark, a digit or an apostrophe."""
    return c == "'" or unicodedata.category(c)[0] in "LM" or unicodedata.category(c) == "Nd"


@functools.cache
def _other_script(c: str) -> tuple[str, ...]:
    """Han character `c` in the other script, as the layers convert it (langs/han.py: to_hans, to_hant)."""
    if not unicodedata.name(c, "").startswith("CJK UNIFIED IDEOGRAPH"):
        return ()
    from learnsubs.langs import han  # OpenCC: loaded the first time a Han character is missing
    return tuple(dict.fromkeys(o for o in (han.to_hans(c), han.to_hant(c)) if o != c))


def _id(c: str, vocab: dict[str, int], blank: int) -> int:
    if unicodedata.category(c) == "Nd":
        return ANY
    for form in (c, *_other_script(c)):
        if vocab.get(form, blank) != blank:
            return vocab[form]
    return ANY


def targets(words: list[Word], vocab: dict[str, int], blank: int) -> Targets:
    return Targets([[_id(c, vocab, blank) for c in w.written if _written(c)] for w in words])


_longest: tuple[dict | None, int] = (None, 0)


def _max_len(vocab: dict[str, int]) -> int:
    global _longest
    if _longest[0] is not vocab:
        _longest = (vocab, max(map(len, vocab), default=0))
    return _longest[1]


def encode(text: str, vocab: dict[str, int], blank: int) -> tuple[list[int], bool]:
    """Token ids of `text`, and whether some character had no token. Such a character is ANY where it is a letter, a
    mark or a digit, and is left out where it is not."""
    # A digit keeps its own token where the vocabulary has one, as Japanese gives it (`targets` makes every digit ANY).
    # Measured on three films (2026-11-25; 28 words with a digit that have a reference): starts within 100 ms of the
    # transcriber's 82.1% as written, 85.7% from the kana reading, 28.6% as any-letter tokens, where other words are
    # 96.1%; the median offset was 59 ms early either way, so they are left as written.
    text = unicodedata.normalize("NFKC", text).lower()  # full-width digits and Latin
    longest = _max_len(vocab)
    ids, missed, i = [], False, 0
    while i < len(text):
        for n in range(min(longest, len(text) - i), 0, -1):
            tok = text[i:i + n]
            if vocab.get(tok, blank) != blank:
                if tok not in DROP:
                    ids.append(vocab[tok])
                i += n
                break
        else:
            missed = True
            if unicodedata.category(text[i])[0] in "LMN":
                ids.append(ANY)
            i += 1
    return ids, missed


def _groups(words: list[Word]) -> list[tuple[list[int], range]]:
    """Each inline reading as (the words that take its span, the reading's words)."""
    groups, reading = [], set()
    for i, w in enumerate(words):
        opens = w.surface.rfind("(")  # a word can close one group and open the next: `とうきょう)(`
        if opens < 0:
            continue
        # tokenize hangs a `(` on the word before it, except at the start of a cue, where it leads the reading
        leads = not w.core or opens < w.surface.index(w.core)
        first = i if leads else i + 1
        close = next((k for k in range(first, len(words)) if ")" in words[k].surface), None)
        if close is None or any("(" in words[k].surface for k in range(i + 1, close)) or (
                close > i and "(" in words[close].surface[:words[close].surface.index(")")]):
            continue
        borrowers, k = [], first - 1
        while k >= 0 and k not in reading and (k == i or not KANA.fullmatch(words[k].core)):
            borrowers.append(k)
            k -= 1
        groups.append((borrowers, range(first, close + 1)))
        reading.update(range(first, close + 1))
    return groups


def inline_readings(words: list[Word]) -> tuple[set[int], dict[int, int]]:
    """Readings written inline, `水仙(すいせん)`: the words from the `(` to the `)` are the reading and the only part
    spoken. The word holding the `(`, and the words just before it that are not all kana, take the reading's span
    (they would otherwise pack into a frame or two before it)."""
    reading, borrow = set(), {}
    for borrowers, rd in _groups(words):
        reading.update(rd)
        borrow.update(dict.fromkeys(borrowers, rd[0]))
    return reading, borrow


def _word_ids(w: Word, vocab: dict[str, int], blank: int) -> list[int]:
    # as its file says it is said, where it gave a reading (切れもん for 切れ者(もん)): the reading is what is heard
    ids, missed = encode(w.said or w.core, vocab, blank)
    if missed and w.above:  # a rare kanji: the whole word as kana times it, where dropping the kanji may not
        ids, _ = encode(w.above, vocab, blank)
    return ids


def targets_ja(words: list[Word], vocab: dict[str, int], blank: int) -> Targets:
    """Japanese's targets."""
    groups = _groups(words)
    untargeted = {k for borrowers, _ in groups for k in borrowers}
    ids = [[] if i in untargeted else _word_ids(w, vocab, blank) for i, w in enumerate(words)]
    borrow = {}
    for borrowers, rd in groups:
        to = next((r for r in rd if ids[r]), None)
        for k in borrowers:
            if to is None:  # nothing in the reading aligns, so the words are aligned as written
                ids[k] = _word_ids(words[k], vocab, blank)
            else:
                borrow[k] = to
    return Targets(ids, borrow)
