"""Target streams: per language and model, a cue's words become the model's token ids.

Needs pysubs2 at top level (through learnsubs.text's Word); nothing that is loaded with only modal installed
imports it (remote.py and serve.py do not).
"""
import json
from collections.abc import Callable
from dataclasses import dataclass, field
from pathlib import Path

from learnsubs.text import Word


ANY = -1  # in Targets.ids: a character with no token in the vocabulary, which any letter the model writes may stand for


@dataclass
class Targets:
    # Per word; empty when the word is not targeted. Never the blank id; ANY for a character the vocabulary lacks.
    ids: list[list[int]]
    borrow: dict[int, int] = field(default_factory=dict)  # word index -> the word whose aligned span it takes


from learnsubs.ctc.streams import ja_reazon, mms_roman, written  # after Targets and ANY, which they import

STREAMS: dict[str, Callable[[list[Word], dict[str, int], int], Targets]] = {
    "mms_roman": mms_roman.targets,
    "ja_reazon": ja_reazon.targets,
    "written": written.targets,
    "written_ja": written.targets_ja,
}


def load_vocab(spec) -> dict[str, int]:
    from huggingface_hub import hf_hub_download
    return json.loads(Path(hf_hub_download(spec.hf_id, "vocab.json", revision=spec.revision)).read_text("utf-8"))
