"""Language-neutral subtitle handling: cues, words, English cleaning and tokenisation.

Everything specific to the spoken language (cleaning its subtitles, splitting it into words, romanising
it for the aligner) lives in learnsubs/langs/.
"""
import re
from dataclasses import dataclass

import pysubs2


@dataclass
class Cue:
    start: int  # ms
    end: int
    text: str       # cleaned
    raw: str = ""   # the event's plain text as in the subtitle file, before cleaning


@dataclass
class Word:
    """A word of the spoken language."""
    surface: str            # text as displayed (may include trailing punctuation)
    core: str               # surface without punctuation
    reading: str            # pronunciation in the language's own script, if it differs (Japanese kana), else ""
    roman: str              # a-z pronunciation for the CTC aligner
    pos: str
    start: float | None = None  # seconds, filled by the aligner
    end: float | None = None
    score: float | None = None
    kana: str = ""          # for learners, in the simpler script as written (Japanese hiragana: は, not わ), else ""
    romaji: str = ""        # for learners, Hepburn as usually written (kansei, particle は as wa), else ""


@dataclass
class EnWord:
    surface: str            # displayed text incl. punctuation
    core: str               # the word asked about; "" when it isn't spoken (a dialogue dash, "[door slams]")
    br: bool = False        # starts a line of its cue (the first word of each line)


_TAG = re.compile(r"<[^>]*>|{[^}]*}")
_STRIP = " \t\u00a0\u3000\ufeff"


def canon(plain: str) -> str:
    """A cue's text with tags removed and each line stripped; the browser computes the same from any format."""
    lines = (l.strip(_STRIP) for l in _TAG.sub("", plain.replace("\r", "")).split("\n"))
    return "\n".join(l for l in lines if l)


def clean_en(text: str) -> str:
    """The EN cue as the viewer sees it: nothing is removed but tags. What isn't spoken (dialogue dashes,
    sound cues) is kept on screen and only left out of the questions, see tokenize_en."""
    return canon(text.replace("\\N", "\n").replace("\\n", "\n").replace("\\h", "\u00a0"))


def load_cues(path, cleaner) -> list[Cue]:
    cues = []
    for e in pysubs2.load(str(path)):
        t = cleaner(e.text)
        if not re.search(r"\w", t):
            continue
        # SDH tracks repeat a cue once per screen position: merge identical overlapping/adjacent text.
        if cues and cues[-1].text == t and e.start <= cues[-1].end + 300:
            cues[-1].end = max(cues[-1].end, e.end)
            continue
        cues.append(Cue(e.start, e.end, t, e.plaintext))
    return cues


def tokenize_en(text: str) -> list[EnWord]:
    """Every whitespace-separated token of the cue, the first of each line marked `br`. Tokens inside [...] or (...)
    (sound cues, SDH speaker notes) and tokens without letters or digits get an empty core."""
    out, depth = [], 0
    for k, line in enumerate(text.split("\n")):
        for n, t in enumerate(line.split()):
            opens = t.count("[") + t.count("(")
            core = "" if depth or opens else re.sub(r"^[^\w]+|[^\w]+$", "", t)
            depth = max(0, depth + opens - t.count("]") - t.count(")"))
            out.append(EnWord(t, core, n == 0))
    return out


def spoken_en(text: str) -> bool:
    return any(w.core for w in tokenize_en(text))
