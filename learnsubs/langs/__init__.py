"""Languages. The pipeline calls the language of the audio "src" and its translation "tr".

Spoken languages: each module here (named by its code, as in sections.json "lang") defines LANG. To add a
language written with spaces between words, see es.py: most of it is shared in spaced.py (spaced.make). The web
app's SPOKEN list (web/src/lib/languages.ts) and Convex's `lang` validator name the same languages.

Translation languages (the viewer's subtitles, our gloss) need much less: a name for prompts and how the
text splits into words (text.tokenize_tr). They are TrLang, from translation(code).
"""
import importlib
import re
from dataclasses import dataclass
from typing import Callable

from ..text import Word


MAI = "microsoft/mai-transcribe-2"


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
    hallucinations: re.Pattern                  # an ASR model's stock phrases over music and silence (Whisper's)
    transcriber: str = MAI                      # OpenRouter transcription model (docs/language-support.md)
    rtl: bool = False                           # written right to left
    aids: Aids | None = None                    # reading aids from an LLM (readings.py); else tokenize makes any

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
TRANSLATION_NAMES = {
    "af": "Afrikaans", "am": "Amharic", "ar": "Arabic", "az": "Azerbaijani", "be": "Belarusian",
    "bg": "Bulgarian", "bn": "Bengali", "bs": "Bosnian", "ca": "Catalan", "cs": "Czech", "cy": "Welsh",
    "da": "Danish", "de": "German", "el": "Greek", "en": "English", "eo": "Esperanto", "es": "Spanish",
    "et": "Estonian", "eu": "Basque", "fa": "Persian", "fi": "Finnish", "fil": "Filipino", "fr": "French",
    "ga": "Irish", "gl": "Galician", "gu": "Gujarati", "he": "Hebrew", "hi": "Hindi", "hr": "Croatian",
    "hu": "Hungarian", "hy": "Armenian", "id": "Indonesian", "is": "Icelandic", "it": "Italian",
    "ja": "Japanese", "ka": "Georgian", "kk": "Kazakh", "km": "Khmer", "kn": "Kannada", "ko": "Korean",
    "ky": "Kyrgyz", "lo": "Lao", "lt": "Lithuanian", "lv": "Latvian", "mk": "Macedonian", "ml": "Malayalam",
    "mn": "Mongolian", "mr": "Marathi", "ms": "Malay", "my": "Burmese", "nb": "Norwegian Bokmål",
    "ne": "Nepali", "nl": "Dutch", "pa": "Punjabi", "pl": "Polish", "ps": "Pashto", "pt": "Portuguese",
    "ro": "Romanian", "ru": "Russian", "si": "Sinhala", "sk": "Slovak", "sl": "Slovenian", "sq": "Albanian",
    "sr": "Serbian", "sv": "Swedish", "sw": "Swahili", "ta": "Tamil", "te": "Telugu", "th": "Thai",
    "tr": "Turkish", "uk": "Ukrainian", "ur": "Urdu", "uz": "Uzbek", "vi": "Vietnamese", "yue": "Cantonese",
    "zh": "Chinese", "zu": "Zulu",
}
# Written without spaces between words: a translation word is a MeCab word (ja) or a Han character (zh, yue),
# and quoted phrases join words with "". (Thai, Lao, Khmer and Burmese also lack word spaces, but there is no
# segmenter for them here: their words are the space-separated phrases, see text.tokenize_tr.)
UNSPACED = {"ja", "zh", "yue"}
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
