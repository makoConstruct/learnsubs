"""Japanese for reazon-research/japanese-wav2vec2-large-rs35kh: each word as written, longest match over the vocab.

The greedy longest match equals the model's own Wav2Vec2CTCTokenizer on every word of the spike, so no tokenizer is
needed at runtime. Its blank is the vocab's <unk>, so a character the vocab lacks has no target. The rules are
written.targets_ja's, with no token for what the vocab lacks.
"""
from learnsubs.ctc.streams import Targets
from learnsubs.ctc.streams.written import encode, inline_readings, targets_ja  # encode and inline_readings: re-exported
from learnsubs.text import Word


def targets(words: list[Word], vocab: dict[str, int], blank: int) -> Targets:
    return targets_ja(words, vocab, blank, unknown=None)
