"""Languages. The pipeline calls the language of the audio "src" and its translation "tr".

Every language is in languages.json, which the web app (web/src/lib/languages.ts) and Convex read too: its English
name (for prompts and Jev questions), other codes for it, its script, whether it is written right to left
(`rtl`) and how its text splits into words (`segmenter`); and which languages are spoken languages (`spoken`).

Spoken languages: each module here (named by its code, as in sections.json "lang") defines LANG. To add a
language written with spaces between words, see es.py: most of it is shared in spaced.py (spaced.make); then mark
it in languages.json's `spoken`.

Translation languages (the viewer's subtitles, our gloss) need much less: a name for prompts and how the
text splits into words (text.tokenize_tr). They are TrLang, from translation(code).
"""
import importlib
import json
import re
import unicodedata
from pathlib import Path
from dataclasses import dataclass
from typing import Callable

from ..text import Word


MAI = "microsoft/mai-transcribe-2"

_JSON = json.loads((Path(__file__).parent / "languages.json").read_text())
REGISTRY: dict[str, dict] = _JSON["languages"]
SPOKEN: list[str] = _JSON["spoken"]  # in the order the site lists them
WIDE: list[tuple[int, int]] = [tuple(r) for r in _JSON["wide"]]  # code points drawn two columns wide (width.py)
CJK_FONT = r"Noto Sans CJK (JP|SC|TC|KR)"
# Each script a language is written in: its name in prompts and the Unicode scripts its letters are in.
SCRIPTS: dict[str, dict] = _JSON["scripts"]


def font(theme_font: str, code: str) -> str:
    """The font to draw `code` in: the theme's, or where that is a Noto Sans CJK family (which has only Latin,
    Greek, Cyrillic and CJK), the language's own or its script's Noto family (CJK variants: Chinese in the
    Japanese variant would get Japanese glyph shapes)."""
    e = REGISTRY.get(code)
    if not e or not re.fullmatch(CJK_FONT, theme_font):
        return theme_font
    return e.get("font") or _JSON["fonts"].get(e["script"], theme_font)


def second(code: str) -> dict | None:
    """The second script language `code` is written in, and the converter that makes it from its stored script
    (langs/scripts.py): {"script": "Latn", "by": "sr-Cyrl-Latn"}. None for a language with one script, or not known."""
    return REGISTRY.get(code, {}).get("second")


def script_name(code: str) -> str:
    """What a prompt calls the script `code` is written in: "Cyrillic script", "simplified Chinese characters"."""
    return SCRIPTS[REGISTRY[code]["script"]]["name"]


# A letter's script is read from the start of its Unicode name ("CYRILLIC SMALL LETTER A"), which is the script's
# name in capitals but for Han ("CJK UNIFIED IDEOGRAPH-4E00", and "IDEOGRAPHIC ITERATION MARK" for 々).
_NAMED = {"Han": ("CJK", "IDEOGRAPHIC")}
JUDGED = 20  # letters: with fewer, a batch that is a name or two in Latin letters says nothing about its script


def _letters(line: str) -> list[str]:
    """The Unicode name of each letter of `line`, fullwidth and halfwidth forms as the letters they stand for."""
    return [unicodedata.name(c, "") for c in unicodedata.normalize("NFKC", line) if unicodedata.category(c)[0] == "L"]


def wrong_script(code: str, lines: list[str]) -> str | None:
    """Why `lines`, a batch written in language `code`, are not in its script, or None. Counts and script names
    only, never the text. Latin letters are allowed in any language (names, NASA), so two things fail: a line with
    most of its letters in another script that isn't Latin (a Georgian gloss in Russian), and, for a language with
    its own script, a batch of JUDGED letters or more that is mostly Latin (Serbian in Latin letters). Simplified
    and traditional Chinese characters are one Unicode script and aren't told apart."""
    script = SCRIPTS[REGISTRY[code]["script"]]
    own = tuple(p for u in script["unicode"] for p in _NAMED.get(u, (u.upper(),)))
    named = [_letters(line) for line in lines]
    other: dict[str, int] = {}
    for names in named:
        strange = [n.split(" ")[0] for n in names if not n.startswith(own) and not n.startswith("LATIN")]
        if len(strange) * 2 > len(names):
            top = max(set(strange), key=strange.count)
            other[top] = other.get(top, 0) + 1
    if other:
        top = max(other, key=other.get)
        return f"{sum(other.values())} of {len(lines)} lines are mostly in {top.capitalize()} letters, not {script['name']}"
    everything = [n for names in named for n in names]
    if own != ("LATIN",) and len(everything) >= JUDGED and sum(n.startswith(own) for n in everything) * 2 < len(everything):
        return f"the lines are mostly in Latin letters, not {script['name']}"
    return None


def info(code: str) -> dict:
    """languages.json's entry for `code`: name, aliases, script, and rtl and segmenter where they apply."""
    return REGISTRY[code]


@dataclass(frozen=True)
class Aids:
    """Reading aids for learners that a chat LLM writes for each word (readings.py), for scripts where no library
    gives them: what to ask for, in the prompt's words. `form` goes to Word.kana (the word with marks added: vowel
    points, stress), `roman` to Word.romaji (a romanisation shown under the line)."""
    form: str | None = None      # the marks to add: "full harakat (fatha, kasra, …)"
    roman: str | None = None     # "the word in the romanisation learners use"
    # Not given to the aligner: on FLEURS, uroman of the bare text timed abjads as well or better than the LLM's vowelled
    # forms and romanisations (work/langeval/align/).


@dataclass(frozen=True)
class Lang:
    code: str                    # sections.json "lang"; also the transcriber's language code
    iso3: str                    # ISO 639-2 tag for mkv tracks
    quote: tuple[str, str]       # how Jev questions quote a word
    joiner: str                  # between words when quoting a phrase ("" for Japanese)
    cue_sep: str                 # between cues joined into one unit
    word_gap: str                # between words on screen
    cased: bool                  # repeated words are found case-insensitively
    clean: Callable[[str], str]                  # subtitle/transcript text -> plain dialogue
    tokenize: Callable[[str], list[Word]]
    compare_key: Callable[[str], str]           # normalised text for comparing a transcript with subtitles
    hallucinations: re.Pattern                  # an ASR model's stock phrases over music and silence (Whisper's)
    transcriber: str = MAI                      # OpenRouter transcription model (docs/language-support.md)
    aids: Aids | None = None                    # reading aids from an LLM (readings.py); else tokenize makes any
    name: str = ""                              # in Jev questions: "the French word «chef»"; languages.json's

    def __post_init__(self):
        if not self.name:
            object.__setattr__(self, "name", REGISTRY[self.code]["name"])

    @property
    def rtl(self) -> bool:
        """Written right to left."""
        return REGISTRY[self.code].get("rtl", False)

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


# Languages a translation may be in (the web app offers the same list), by ISO 639-1/-3 code: English names
# for prompts and Jev questions ("the German word").
TRANSLATION_NAMES = {code: e["name"] for code, e in REGISTRY.items()}
# Written without spaces between words (a segmenter splits them, text.tokenize_tr): quoted phrases join words with "".
UNSPACED = {code for code, e in REGISTRY.items() if e.get("segmenter", "spaces") != "spaces"}
UNDETERMINED = "und"  # supplied subtitles whose language the viewer didn't know


@dataclass(frozen=True)
class TrLang:
    """The language of a translation, for prompts, Jev questions and tokenisation."""
    code: str
    name: str                    # "German": "the German word \"Hund\""
    quote: tuple[str, str] = ('"', '"')
    joiner: str = " "            # between words when quoting a phrase
    cased: bool = True           # repeats are found case-insensitively (lower() is a no-op for uncased scripts)

    def q(self, s: str) -> str:
        return self.quote[0] + s + self.quote[1]


def translation(code: str, *, allow_und: bool = False) -> TrLang:
    """The TrLang for a code from TRANSLATION_NAMES. "und" (allow_und: supplied subtitles of unknown language)
    is named "translated", as in "the translated word". Anything else is a ValueError."""
    if allow_und and code == UNDETERMINED:
        return TrLang(code, "translated")
    if not isinstance(code, str) or code not in TRANSLATION_NAMES:
        raise ValueError(f"unsupported translation language {code!r} (see langs.TRANSLATION_NAMES)")
    return TrLang(code, TRANSLATION_NAMES[code], joiner="" if code in UNSPACED else " ")
