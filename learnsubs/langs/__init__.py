"""Spoken languages. The pipeline calls the language of the audio "src" and its translation "en".

Each module here (named by its code, as in sections.json "lang") defines LANG. To add a language written
with spaces between words, see fr.py: most of it is shared in spaced.py.
"""
import importlib
import re
from dataclasses import dataclass
from typing import Callable

from ..text import Word


@dataclass(frozen=True)
class Lang:
    code: str                    # sections.json "lang"; also Whisper's language code
    name: str                    # in Jev questions: "the French word «chef»"
    iso3: str                    # ISO 639-2 tag for mkv tracks
    quote: tuple[str, str]       # how Jev questions quote a word
    joiner: str                  # between words when quoting a phrase ("" for Japanese)
    cue_sep: str                 # between cues joined into one unit
    word_gap: str                # between words on screen
    cased: bool                  # repeated words are found case-insensitively
    clean: Callable[[str], str]                  # subtitle/transcript text -> plain dialogue
    tokenize: Callable[[str], list[Word]]
    compare_key: Callable[[str], str]           # normalised text for comparing a transcript with subtitles
    hallucinations: re.Pattern                  # Whisper's stock phrases over music and silence

    def q(self, s: str) -> str:
        return self.quote[0] + s + self.quote[1]


def get(code: str) -> Lang:
    name = f"{__name__}.{code}"
    try:
        return importlib.import_module(name).LANG
    except ModuleNotFoundError as e:
        if e.name != name:
            raise
        raise ValueError(f"no language support for {code!r} (add learnsubs/langs/{code}.py)") from None
