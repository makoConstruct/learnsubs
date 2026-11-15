"""Japanese for reazon-research/japanese-wav2vec2-large-rs35kh: each word as written, longest match over the vocab.

The greedy longest match equals the model's own Wav2Vec2CTCTokenizer on every word of the spike, so no tokenizer is
needed at runtime. Its blank is the vocab's <unk>, so a character the vocab lacks has no target.
"""
import re
import unicodedata

from learnsubs.ctc.streams import Targets
from learnsubs.text import Word

DROP = {"。", "、", "?", "!", "▁"}  # the model writes these (▁ at utterance starts); blank or star absorbs them
KANA = re.compile(r"[ぁ-ゟァ-ヿ]+")  # hiragana, katakana, ー

_longest: tuple[dict | None, int] = (None, 0)


def _max_len(vocab: dict[str, int]) -> int:
    global _longest
    if _longest[0] is not vocab:
        _longest = (vocab, max(map(len, vocab), default=0))
    return _longest[1]


def encode(text: str, vocab: dict[str, int], blank: int) -> tuple[list[int], bool]:
    """Token ids of `text`, and whether some character had no token."""
    text = unicodedata.normalize("NFKC", text).lower()  # full-width digits and Latin; the vocab has only a-z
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


def targets(words: list[Word], vocab: dict[str, int], blank: int) -> Targets:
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
