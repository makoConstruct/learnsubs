"""MMS: each word's a-z romanisation, one character per token."""
from learnsubs.ctc.streams import Targets
from learnsubs.text import Word


def targets(words: list[Word], vocab: dict[str, int], blank: int) -> Targets:
    return Targets([[vocab[ch] for ch in w.roman if ch in vocab and vocab[ch] != blank] for w in words])
