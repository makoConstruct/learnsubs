"""Target streams: per language and model, a cue's words become the model's token ids.

Needs pysubs2 at top level (through learnsubs.text's Word); nothing that is loaded with only modal installed
imports it (remote.py and serve.py do not).
"""
import json
from collections.abc import Callable
from dataclasses import dataclass, field
from pathlib import Path

from learnsubs.text import Word


@dataclass
class Targets:
    ids: list[list[int]]  # per word; empty when the word is not targeted. Never the blank id.
    borrow: dict[int, int] = field(default_factory=dict)  # word index -> the word whose aligned span it takes


from learnsubs.ctc.streams import ja_reazon, mms_roman  # after Targets, which they import

STREAMS: dict[str, Callable[[list[Word], dict[str, int], int], Targets]] = {
    "mms_roman": mms_roman.targets,
    "ja_reazon": ja_reazon.targets,
}


def load_vocab(spec) -> dict[str, int]:
    from huggingface_hub import hf_hub_download
    return json.loads(Path(hf_hub_download(spec.hf_id, "vocab.json", revision=spec.revision)).read_text("utf-8"))
