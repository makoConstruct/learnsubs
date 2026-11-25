"""Languages. The pipeline calls the language of the audio "src" and its translation "tr".

Every language is in languages.json, which the web app (web/src/lib/languages.ts) and Convex read too: its English
name (for prompts and Jev questions), other codes for it, its script, whether it is written right to left
(`rtl`) and how its text splits into words (`segmenter`); and which languages are spoken languages (`spoken`).

Spoken languages: each has a `spoken` record in languages.json (its tags, quotes, transcriber, what times its
transcript, aligner, how its numbers are spelled, its reading aids and the prompts for them), and get(code) makes its
Lang from that. A language written with spaces between words needs nothing else: spaced.py splits, cleans and
romanises it. One that isn't (Japanese, Chinese, Cantonese) brings a module named by its code with `clean`,
`tokenize` and `compare_key`, and may bring rules for subtitles written for the deaf and hard of hearing (`shown`,
`noise`: see Lang), for the debugger's comparison of two sources (`compare_words`, `same_word`) and for a film's own
words, the names and slang no dictionary has (`spelt`, `nameable`, `guessed`, `unglued`, `knowing`, `HYPHENS`: see
Lang, and vocab.py) and for the word a word serves (`host`: see Lang, and influence.hosts) and for the words of grammar
that play several roles (`noted`: see Lang, and wordgloss.py), and, for a language whose text may be in either of two
scripts (its entry's `scripts`), its functions reading text in one of them (`in_script`: see in_script, and
Lang.script). To add a spoken language: its record, its code in `spoken` (the order the site lists them), and a
fixture (tests/langs/<code>.json).

Translation languages (the viewer's subtitles, our gloss) need much less: a name for prompts and how the
text splits into words (text.tokenize_tr). They are TrLang, from translation(code), and a gloss may be asked for in a
region's own words (its entry's `regions`: Chinese in Taiwan's), from translation(code, region=...).
"""
import functools
import importlib
import inspect
import importlib.util
import json
import re
import unicodedata
from pathlib import Path
from dataclasses import dataclass, field, replace
from types import MappingProxyType
from typing import Callable, Iterable, Mapping

from ..text import Word


MAI = "microsoft/mai-transcribe-2"
ASK = "ask"  # what a language's host rule gives for a word it leaves to a question (Lang.host)

_JSON = json.loads((Path(__file__).parent / "languages.json").read_text())
REGISTRY: dict[str, dict] = _JSON["languages"]
SPOKEN: list[str] = _JSON["spoken"]  # in the order the site lists them
if sorted(SPOKEN) != sorted(code for code, e in REGISTRY.items() if "spoken" in e):
    raise ValueError("languages.json: `spoken` must list each language that has a `spoken` record, once")
WIDE: list[tuple[int, int]] = [tuple(r) for r in _JSON["wide"]]  # code points drawn two columns wide (width.py)
# The marks that end a sentence and a clause, in every script (transcribe.sentence_cues; the site's pagination.ts)
SENTENCE_MARKS: str = _JSON["punctuation"]["sentence"]
CLAUSE_MARKS: str = _JSON["punctuation"]["clause"]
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


def script_name(tr: "TrLang") -> str:
    """What a prompt asks a translation in `tr` to be written in: its region's `ask` ("traditional Chinese characters,
    with the words used in Taiwan, and every person's name written in Chinese characters as Taiwan transliterates it,
    never in Latin letters"), else its script's name ("Cyrillic script", "simplified Chinese characters")."""
    if tr.region is not None:
        return REGISTRY[tr.code]["regions"][tr.region]["ask"]
    return SCRIPTS[tr.script]["name"]


# A letter's script is read from the start of its Unicode name ("CYRILLIC SMALL LETTER A"), which is the script's
# name in capitals but for Han ("CJK UNIFIED IDEOGRAPH-4E00", and "IDEOGRAPHIC ITERATION MARK" for 々).
_NAMED = {"Han": ("CJK", "IDEOGRAPHIC")}
JUDGED = 20  # letters: with fewer, a batch that is a name or two in Latin letters says nothing about its script
# Chinese's two scripts are one Unicode script: for each, the characters only it writes (han_scripts.json, from
# OpenCC's tables by learnsubs/han_scripts.py). Most characters are written alike in both and count for neither.
HAN_ONLY: dict[str, frozenset[str]] = {script: frozenset(chars) for script, chars in json.loads(
    (Path(__file__).parent / "han_scripts.json").read_text())["only"].items()}


def _letters(line: str) -> list[str]:
    """The Unicode name of each letter of `line`, fullwidth and halfwidth forms as the letters they stand for."""
    return [unicodedata.name(c, "") for c in unicodedata.normalize("NFKC", line) if unicodedata.category(c)[0] == "L"]


def mostly(lines: Iterable[str], letters: str) -> bool:
    """Whether most of the letters of `lines` (fullwidth ones as the letters they stand for) are `letters`, the start
    of their Unicode names: "LATIN", or "CJK" for Chinese characters. A track labelled Chinese can be in English."""
    names = [n for line in lines for n in _letters(line)]
    return sum(n.startswith(letters) for n in names) * 2 > len(names)


def wrong_script(code: str, lines: list[str], script: str | None = None) -> str | None:
    """Why `lines`, a batch written in language `code`, are not in its script (`script` where given: a TrLang's,
    which a region may make another than the language's), or None. Counts and script names only, never the text.
    Latin letters are allowed in any language (names, NASA), so two things fail: a line with
    most of its letters in another script that isn't Latin (a Georgian gloss in Russian), and, for a language with
    its own script, a batch of JUDGED letters or more that is mostly Latin (Serbian in Latin letters). And for Chinese
    in simplified or traditional characters, a batch of JUDGED characters or more with more of those only the other
    script writes than of those only its own does (HAN_ONLY): a simplified gloss came back a whole batch at a time
    in traditional, 3 of the 141 batches cached for alicesteve-s01e01-en and s01e02-en (round 2026-11-18), each with
    44 to 104 traditional-only characters and no simplified-only one, where every other batch had 19 or more
    simplified-only characters and no traditional-only one. A name the other script writes, as Taiwan titles a film
    (樂來越愛你 La La Land, 3 such characters), doesn't make a batch of its own script's lines the other's."""
    mine = REGISTRY[code]["script"] if script is None else script
    script = SCRIPTS[mine]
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
    if mine in HAN_ONLY and sum(n.startswith("CJK UNIFIED") for n in everything) >= JUDGED:
        text = "".join(lines)
        ours = sum(c in HAN_ONLY[mine] for c in text)
        for other, only in HAN_ONLY.items():
            theirs = sum(c in only for c in text)
            if other != mine and theirs > ours:
                short = lambda s: SCRIPTS[s]["name"].split()[0]  # "traditional"
                return (f"the lines are mostly in {SCRIPTS[other]['name']}, not {script['name']} ({theirs} characters "
                        f"written only in {short(other)}, {ours} only in {short(mine)})")
    return None


def stray_han(script: str, lines: list[str]) -> int:
    """How many of `lines`, written in `script` (a TrLang's), hold a Han character, where that script writes none: in
    Latin script, the source's characters copied into a gloss, which wrong_script lets through as the rest of the
    line is Latin. Measured 2026-11-24 on every saved gloss into Latin script (work/another-world-cc/p2): 10 of 7,921
    line glosses of Japanese, Mandarin and Cantonese held one, every one a fault (the Cantonese particles 𡁜 and 𠸏
    copied, 2; Japanese and Mandarin words left untranslated, 8: 腐海 "sea of decay", 默契 "tacit understanding");
    none of 5,096 of Korean, Russian and Hebrew held a letter of its source's script but one rightly naming a letter
    (Ш). 0 for any other script: never a Chinese, Japanese or Korean gloss of anything, nor measured in the others."""
    if script != "Latn":
        return 0
    return sum(any(n.startswith(_NAMED["Han"]) for n in _letters(line)) for line in lines)


@functools.cache
def _cantonese_detector():
    from cantonesedetect import CantoneseDetector  # only a Cantonese gloss needs it
    return CantoneseDetector()


def cantonese_label(lines: list[str]) -> str:
    """cantonesedetect's label for `lines` read as one text, joined with "，" (cantonese, swc for standard written
    Chinese, mixed or neutral), with its defaults, as gloss experiment E6 measured it."""
    return str(_cantonese_detector().judge("，".join(lines)))


# The labels a Cantonese batch passes with. neutral, a batch with no marker of either variety (好。 "OK.", 多謝。
# "thanks."), as well as cantonese: on E6's 30-line batches no batch was neutral, so it changes nothing there (47 of 48
# good batches pass, as with cantonese alone, and every batch with 6 or more written-Chinese lines in 30 is caught);
# on The Last Dance 550-850 s, one line a batch, cantonese alone fails 41 of Qwen's 109 Cantonese lines and neutral as
# well 1, and still catches 82 of the film's 123 written-Chinese subtitles (123 with cantonese alone), and 20 of 20
# batches of 6 (Qwen's src.srt and the film's tr.srt in work/chinese-varieties-4a/runs/ld1/job.4/transcript).
CANTONESE_PASSES = frozenset({"cantonese", "neutral"})


def checks_variety(code: str) -> bool:
    """Whether a batch written in language `code` is checked to be its variety (judge_variety): only Cantonese."""
    return code == "yue"


def judge_variety(code: str, lines: list[str]) -> tuple[str | None, str | None]:
    """(the detector's label, why the batch isn't in its variety or None) for `lines`, a batch written in language
    `code`; (None, None) for a language not checked. Labels only, never the text. Only Cantonese is checked: written
    in traditional characters as written Chinese is, the gloss model often answers in written Chinese, whose script
    passes (wrong_script)."""
    if not checks_variety(code):
        return None, None
    label = cantonese_label(lines)
    return label, None if label in CANTONESE_PASSES else f"cantonesedetect labels the lines {label}, not cantonese"


def info(code: str) -> dict:
    """languages.json's entry for `code`: name, aliases, script, and rtl and segmenter where they apply."""
    return REGISTRY[code]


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
    # What times a transcript's words, as the record's `times` says: None, the transcriber's own word times; "aligner",
    # the aligner, each chunk's words inside it before any line is cut (Cantonese: Qwen's times are not used).
    times: str | None = None
    # What a transcript keeps of the transcriber's answer for a chunk where `times` is "aligner" (transcribe_section),
    # where its module has a rule: None until it does, and the answer's text is kept as it came. heard: the text and the
    # chunk's length in s -> the text kept ("" for none) and the names of the guards that changed it (yue.heard).
    heard: Callable[[str, float], tuple[str, list[str]]] | None = None
    # Whether a transcript's line is only sounds a voice makes, no word (嗯 "mm", 啊！啊！ "ah! ah!"), where its module
    # has the rule: None until it does. Such a line no line of the translation overlaps is left out of the transcript
    # (transcribe.stray_lines). Supplied subtitles have `noise` for theirs.
    cry: Callable[[str], bool] | None = None
    # Reading aids for learners, as in the record: `above` (over each word, or in its place) and `below` (the words
    # romanised, in a line under), each {"id", "by": who writes it, ...}. Read-only, and no part of what makes two
    # Langs equal: the code says which language it is.
    aids: Mapping[str, Mapping] = field(default_factory=lambda: MappingProxyType({}), hash=False, compare=False)
    name: str = ""                              # in Jev questions: "the French word «chef»"; languages.json's
    # The words that start a credit row of supplied subtitles in the language ("Субтитры: Юрий Белов"), lower case,
    # each the start of the row's label: the record's `credits` (ingest.credits).
    credits: tuple[str, ...] = ()
    # The language's rules for supplied subtitles of it as the source (ingest.as_srt), where its module has them: None
    # until it does. shown: a line's text without what SDH adds that isn't said (speaker labels, readings), and the
    # names of what was taken out. noise: a cleaned line is only sounds a voice makes, no words.
    shown: Callable[[str], tuple[str, list[str]]] | None = None
    noise: Callable[[str], bool] | None = None
    # Where `shown` takes out the speaker dashes that mark a line's turns (Chinese's do; a language written with spaces
    # keeps them in src.srt): turns, the turns of a line as the file has it, each as shown shows it, [] for one turn
    # (ingest.as_srt keeps them beside src.srt, ingest.given_turns, for the gloss: gloss.turns). None without.
    turns: Callable[[str], list[str]] | None = None
    # The readings a supplied source's file gives for its words, which `shown` takes out of the line: given, those of a
    # line as the file has it (ingest.as_srt keeps them beside src.srt, ingest.given_readings); said, a line's words
    # with them (align.align_section): the words' aids and what the aligner matches. None with `shown`.
    given: Callable[[str], list[list]] | None = None
    said: Callable[[list[Word], list[list]], tuple[list[Word], list[Word]]] | None = None
    # What the debugger's source bench (debug/compare.py) knows of the language's words, where its module has it: None
    # until it does, and words are compared by compare_key alone. compare_words: a line's text and its words
    # (src_aligned.json's dicts) -> for each, {"sound": as said, from the reading its tokenisation gave it; "written":
    # its written form, width and numerals as one; "loose": its sound without how its end was delivered; "lemma": a
    # tuple naming the word, or None; "vocal": whether it is a sound a voice makes; and, for a language whose words end
    # in sentence-final particles the comparison counts apart (Cantonese), "stem": the (sound, lemma) of the word
    # without them}. same_word: two of those (or runs of them, joined) alike in sound but written differently are one
    # word in another script, not a homophone.
    compare_words: Callable[[str, list[dict]], list[dict]] | None = None
    same_word: Callable[[dict, dict], bool] | None = None
    # What the language knows of a film's own words, where its tokenizer knows only a dictionary and its module has
    # these (vocab.py, which finds a film's names and asks about the words the tokenizer guessed, once, before its
    # lines are split): None until it does, and every film is split by `tokenize` alone. spelt: a film's lines and
    # the names its translation may spell in Latin letters (lower case) -> each place a line writes one, (line, start,
    # end, the spelling). nameable: a string of a line can be a name the tokenizer must be told (no dictionary word).
    # guessed: a line, and the names known -> the words in it the tokenizer guessed, in no dictionary. unglued: such a
    # word, and the names -> its parts when nobody judged it (itself when it stays one word) and the number that was
    # decided on. knowing: {name: the spelling its translation gives it, or ""} and {guessed word: its parts} ->
    # `tokenize` for that film, a name's reading following its spelling.
    # hyphens: a name its Latin translation spells may join its syllables with hyphens, as Hong Kong writes Tai-man
    # (the module's HYPHENS; vocab.spellings). sounds: a line -> one sound for each of its characters, as a recogniser
    # may hear it ("" for one with none), so that a name a transcript heard can be found in its Chinese translation
    # written with other characters of the same sounds (vocab.as_translated, heard_as).
    spelt: Callable[[list[str], set[str]], list[tuple[int, int, int, str]]] | None = None
    sounds: Callable[[str], list[str]] | None = None
    nameable: Callable[[str], bool] | None = None
    # lexical: a string is a word the tokenizer knows, names it knows among them (vocab.heard_as: a stretch a
    # translation's name may be written over is none, nor cuts into one)
    lexical: Callable[[str], bool] | None = None
    guessed: Callable[..., list[str]] | None = None
    unglued: Callable[..., tuple[list[str], int]] | None = None
    knowing: Callable[[dict, dict], Callable[[str], list[Word]]] | None = None
    hyphens: bool = False
    # The word a word of a line serves, the head of its phrase, where its module has a rule (influence.hosts, for the
    # spoken words that show no cell of the claims mode's matrix): None until it does, and each such word is asked
    # about. host: the line's words' cores and a word's index -> the index of the word it serves, None for none, or
    # ASK for a word the rule leaves to a question.
    host: Callable[[list[str], int], int | None | str] | None = None
    # The words of a line that play several roles (的, の), each with the roles a gloss of it chooses between, where
    # its module has such notes (wordgloss.py, which tells the model a note only where its word is among the lines
    # asked about): None until it does. noted: a line's words' cores -> {such a word, as the line writes it: its
    # note}, in the line's order. The notes are in English; langs/noted.py has them in the languages of translations.
    # A role of a note is one use of the word, not one English word: docs/word-gloss-notes.md, before adding any.
    noted: Callable[[list[str]], dict[str, str]] | None = None
    # The script of the text this Lang reads ("Hans", "Hant"), for a language written in more than one (its entry's
    # `scripts`), where it is known: a source layer's, decided once for the film (job.source_script) or as the layer
    # records it. None, as for a layer made before scripts were recorded: the module reads each line as it always has
    # (Chinese: a cue is traditional when converting it changes it). in_script sets it, and the module's rules with it.
    script: str | None = None

    def __post_init__(self):
        if not self.name:
            object.__setattr__(self, "name", REGISTRY[self.code]["name"])

    @property
    def rtl(self) -> bool:
        """Written right to left."""
        return REGISTRY[self.code].get("rtl", False)

    @property
    def asks(self) -> tuple[str | None, str | None]:
        """What a chat LLM is asked for (readings.py), in the prompt's words: the `above` aid ("full harakat …": the
        word with those marks added goes to Word.above) and the `below` aid (a romanisation, to Word.below). None for
        an aid no LLM writes: the language's tokenizer or the word's a-z spelling as said (Word.roman) gives it, or it
        has none."""
        return tuple(self.aids.get(where, {}).get("ask") for where in ("above", "below"))

    def q(self, s: str) -> str:
        return self.quote[0] + s + self.quote[1]


def from_record(code: str, record: dict) -> dict:
    """The Lang fields a `spoken` record gives whatever the language's words are split by."""
    return {"code": code, "iso3": record["iso3"], "quote": tuple(record.get("quote", ('"', '"'))),
            "transcriber": record.get("transcriber", MAI), "times": record.get("times"),
            "credits": tuple(w.casefold() for w in record.get("credits", ())),
            "aids": MappingProxyType({where: MappingProxyType(aid) for where, aid in record.get("aids", {}).items()})}


@functools.cache
def get(code: str) -> Lang:
    """The spoken language `code`, from its `spoken` record. Words split by spaces: spaced.make. Otherwise the
    module named by the code gives `clean`, `tokenize` and `compare_key`."""
    record = REGISTRY.get(code, {}).get("spoken")
    if record is None:
        raise ValueError(f"no language support for {code!r} (add its \"spoken\" record to learnsubs/langs/languages.json)")
    if code not in UNSPACED:
        from . import spaced
        return spaced.make(code, record)
    module = importlib.import_module(f"{__name__}.{code}")
    return Lang(**from_record(code, record), joiner="", cue_sep="　", word_gap=record.get("word_gap", " "), cased=False,
                clean=module.clean, tokenize=module.tokenize, compare_key=module.compare_key,
                hallucinations=re.compile(record["hallucinations"], re.I),
                shown=getattr(module, "shown", None), noise=getattr(module, "noise", None),
                turns=getattr(module, "turns", None),
                given=getattr(module, "given", None), said=getattr(module, "said", None),
                compare_words=getattr(module, "compare_words", None), same_word=getattr(module, "same_word", None),
                hyphens=getattr(module, "HYPHENS", False),
                **{rule: getattr(module, rule, None)
                   for rule in ("spelt", "sounds", "nameable", "lexical", "guessed", "unglued", "knowing", "host",
                                "noted", "heard", "cry")})


def in_script(lang: Lang, script: str | None, table: bool = False, transcribed: bool = False) -> Lang:
    """`lang` reading text written in `script`, one of its entry's `scripts` (Lang.script): with `script` set and,
    where its module has `in_script(script)`, the functions that gives in place of its own (Chinese: zh.in_script).
    `lang` itself for script None (a layer that records none), for a language with one script, and for a Lang already
    in `script`. Made from the Lang `get` gives, before vocab.film gives it a film's own tokenize: the module's
    functions replace the Lang's. ValueError for a script the language isn't written in, or a Lang in another script.
    table: the text writes its sentence-final particles as CantoCaptions' table does, so its readings give them the
    table's (job.source_table; Cantonese: yue.in_script); ValueError for a language without the table, or where no
    functions are made. transcribed: the text is a transcript's, which the pipeline spelt, for a module whose
    in_script reads such text otherwise (Cantonese: its 畀 "give" read as the 俾 Qwen wrote); ignored for others."""
    scripts = REGISTRY.get(lang.code, {}).get("scripts")
    name = f"{__name__}.{lang.code}"  # a language split by spaces has none
    module = importlib.import_module(name) if importlib.util.find_spec(name) is not None else None
    if table and not hasattr(module, "follows_table"):
        raise ValueError(f"{lang.code} has no particle table")
    if script is None or not scripts or lang.script == script:
        if table:
            raise ValueError(f"a {lang.code} Lang reads by the particle table only as it takes a script")
        return lang
    if script not in scripts:
        raise ValueError(f"{lang.code} is written in {', '.join(scripts)}, not {script}")
    if lang.script is not None:
        raise ValueError(f"this {lang.code} Lang reads {lang.script} already, not {script}")
    if hasattr(module, "in_script"):
        own = inspect.signature(module.in_script).parameters
        how = {**({"table": True} if table else {}), **({"transcribed": True} if transcribed and "transcribed" in own else {})}
        return replace(lang, script=script, **module.in_script(script, **how))
    return replace(lang, script=script)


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
    region: str | None = None    # a gloss in a region's own words ("TW"): one of its language's `regions`
    script: str | None = None    # what a gloss in it is asked for and checked in: its region's, else its language's

    def q(self, s: str) -> str:
        return self.quote[0] + s + self.quote[1]


def translation(code: str, *, region: str | None = None, allow_und: bool = False,
                lines: list[str] | None = None) -> TrLang:
    """The TrLang for a code from TRANSLATION_NAMES, in one of its `regions` where `region` is given. "und"
    (allow_und: supplied subtitles of unknown language) is named "translated", as in "the translated word", and has
    no script or region. Anything else, and a region the language doesn't have, is a ValueError.

    lines: a supplied translation's own lines. In Chinese, the TrLang is in the script they are in (han.script_of),
    its region's or the language's where they don't tell: a film's traditional Chinese subtitles get their word glosses
    asked for and judged in traditional, and their layer is told so (layers.translation_layer, `asked`). Ignored for
    any other language: a supplied Cantonese track keeps Cantonese's traditional, in which its notes are told and its
    glosses spelt (wordgloss.py), and its layer stores them converted to the script it finds."""
    if allow_und and code == UNDETERMINED and region is None:
        return TrLang(code, "translated")
    if not isinstance(code, str) or code not in TRANSLATION_NAMES:
        raise ValueError(f"unsupported translation language {code!r} (see langs.TRANSLATION_NAMES)")
    regions = REGISTRY[code].get("regions", {})
    if region is not None and (not isinstance(region, str) or region not in regions):
        raise ValueError(f"unsupported region {region!r} of translation language {code!r} (see languages.json)")
    script = regions[region]["script"] if region is not None else REGISTRY[code]["script"]
    if lines is not None and code == "zh":
        from . import han  # which imports this module
        script = han.script_of(lines, script)
    return TrLang(code, TRANSLATION_NAMES[code], joiner="" if code in UNSPACED else " ", region=region, script=script)
