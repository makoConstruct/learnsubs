"""Language-neutral subtitle handling: cues, words, cleaning and tokenisation of the translation ("tr").

Everything specific to the spoken language (cleaning its subtitles, splitting it into words, romanising
it for the aligner) lives in learnsubs/langs/.
"""
import re
import unicodedata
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
    # The two reading aids for learners (languages.json `aids`), "" where the word has none:
    above: str = ""         # over the word, or in its place: hiragana as written (は, not わ), pinyin, the word with its vowel or stress marks
    below: str = ""         # in the romanised line under: Hepburn as usually written (kansei, particle は as wa), a transliteration
    # The word as its subtitle file says it is said, where the file gave a reading for it (Lang.said: 切れもん for
    # 切れ者(もん)): what the aligner matches in place of the word as written. "" otherwise.
    said: str = ""


@dataclass
class TrWord:
    """A word of the translation."""
    surface: str            # displayed text incl. punctuation
    core: str               # the word asked about; "" when it isn't spoken (a dialogue dash, "[door slams]")
    br: bool = False        # starts a line of its cue (the first word of each line)


_TAG = re.compile(r"<[^>]*>|{[^}]*}")
_STRIP = " \t\u00a0\u3000\ufeff"
# The direction marks: format characters that are no text, only how a line of mixed direction is drawn (the left-to-right,
# right-to-left and Arabic letter marks, the embeddings and overrides, the isolates). A file may start every row with
# one (Netflix's Japanese: U+200E). ingest.as_srt takes them out of text that isn't written right to left; where it is,
# they are shown, and left out of what is matched and split into words (spaced.clean).
DIRECTIONAL = re.compile("[\u200e\u200f\u061c\u202a-\u202e\u2066-\u2069]")


def canon(plain: str) -> str:
    """A cue's text with tags removed and each line stripped; the browser computes the same from any format."""
    lines = (l.strip(_STRIP) for l in _TAG.sub("", plain.replace("\r", "")).split("\n"))
    return "\n".join(l for l in lines if l)


def clean_tr(text: str) -> str:
    """The translation's cue as the viewer sees it: nothing is removed but tags. What isn't spoken (dialogue
    dashes, sound cues) is kept on screen and only left out of the questions, see tokenize_tr."""
    return canon(text.replace("\\N", "\n").replace("\\n", "\n").replace("\\h", "\u00a0"))


def load_cues(path, cleaner, every_line=False) -> list[Cue]:
    """The file's lines, cleaned. A line without a letter or digit is left out, and consecutive overlapping lines that
    read the same are one; every_line: each line with any text is a cue of its own (a gloss, written a line for each
    source line: a line of only punctuation is shown, and never asked about, tokenize_tr)."""
    cues = []
    for e in pysubs2.load(str(path)):
        t = cleaner(e.text)
        if every_line:
            if t:
                cues.append(Cue(e.start, e.end, t, e.plaintext))
            continue
        if not re.search(r"\w", t):
            continue
        # Merge identical overlapping displays, preserving adjacent speech and
        # equal dialogue explicitly attributed to different speakers.
        if (cues and cues[-1].text == t and canon(cues[-1].raw) == canon(e.plaintext)
                and e.start < cues[-1].end):
            cues[-1].end = max(cues[-1].end, e.end)
            continue
        cues.append(Cue(e.start, e.end, t, e.plaintext))
    return cues


def tokenize_tr(text: str, code: str = "en") -> list[TrWord]:
    """The words of a translation cue in language `code`, the first of each line marked `br`. Words inside
    [...] or (...) (sound cues, SDH speaker notes) and words without letters or digits get an empty core.

    The language's `segmenter` (langs/languages.json) splits it: "spaces" (most languages), every
    whitespace-separated token is a word; "mecab" (Japanese) and "jieba" (Chinese), the spoken-language tokenizer's
    words (langs/ja.py, langs/zh.py); "han" (Cantonese), one word per Han character; "icu" (Thai, Lao, Khmer,
    Burmese), ICU's dictionary word breaks. Punctuation sticks to the word before it."""
    from . import langs
    segmenter = langs.REGISTRY.get(code, {}).get("segmenter", "spaces")
    if segmenter != "spaces":
        return _tokenize_unspaced(text, segmenter, code)
    out, depth = [], 0
    for k, line in enumerate(text.split("\n")):
        for n, t in enumerate(line.split()):
            opens = t.count("[") + t.count("(")
            core = "" if depth or opens else _core(t)
            depth = max(0, depth + opens - t.count("]") - t.count(")"))
            out.append(TrWord(t, core, n == 0))
    return out


def _core(token: str) -> str:
    """The token without leading/trailing punctuation. Combining marks are kept: they end words in Thai and
    Indic scripts (Hindi नमस्ते ends with a vowel sign)."""
    keep = lambda c: c.isalnum() or c == "_" or unicodedata.category(c).startswith("M")
    a, b = 0, len(token)
    while a < b and not keep(token[a]):
        a += 1
    while b > a and not keep(token[b - 1]):
        b -= 1
    return token[a:b]


_OPEN, _CLOSE = "[(（［【", "])）］】"
_HAN = re.compile(r"[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\U00020000-\U0003134f〇々]")


def _han_words(piece: str) -> list[tuple[str, str]]:
    """(surface, core) per Han character; runs of other letters/digits (names in Latin, numbers) are one word."""
    words: list[list[str]] = []
    lead = ""
    for m in re.finditer(r"\s+|[^\W_]+|.", piece):
        t = m.group(0)
        if t.isspace():
            if words:
                words[-1][0] += t
            continue
        if not re.match(r"[^\W_]", t):  # punctuation
            if words:
                words[-1][0] += t
            else:
                lead += t
            continue
        for part in ([c for c in t] if _HAN.search(t) else [t]):
            # a mixed run ("A夢") splits at Han characters
            # joined when nothing came after the word before; what leads the line's first word (“) is before it
            if words and not _HAN.match(part) and not _HAN.match(words[-1][1]) and words[-1][0].endswith(words[-1][1]):
                words[-1][0] += part
                words[-1][1] += part
            else:
                words.append([lead + part, part])
                lead = ""
    if lead:
        words.append([lead, ""])
    return [(a.rstrip(), b) for a, b in words]


def _icu_words(piece: str, code: str) -> list[tuple[str, str]]:
    """(surface, core) per ICU word; whitespace and punctuation stick to the word before (or lead the first). These
    languages write no spaces between words but one between clauses (Thai): a word keeps the space it ends with."""
    from icu4py.breakers import WordBreaker
    words: list[list[str]] = []
    lead = ""
    for seg in WordBreaker(piece, code):
        if seg.isspace() or not _core(seg):
            if words:
                words[-1][0] += seg
            elif not seg.isspace():
                lead += seg
            continue
        words.append([lead + seg, _core(seg)])
        lead = ""
    if lead:
        words.append([lead, ""])
    if words:
        words[-1][0] = words[-1][0].rstrip()
    return [(a, b) for a, b in words]


def _tokenize_unspaced(text: str, segmenter: str, code: str) -> list[TrWord]:
    if segmenter in ("mecab", "jieba"):
        from .langs import ja, zh
        tokenize = ja.tokenize if segmenter == "mecab" else zh.tokenize

        def split(piece):
            ws = tokenize(piece)
            return [(w.surface.rstrip(), w.core) for w in ws] or ([(piece.strip(), "")] if piece.strip() else [])
    elif segmenter == "icu":
        split = lambda piece: _icu_words(piece, code)
    else:
        split = _han_words
    out, depth = [], 0
    for line in text.split("\n"):
        first = len(out)
        # Bracketed sound cues and notes are one unspoken word each; what's between them is segmented.
        pieces, cur = [], ""
        for ch in line:
            if ch in _OPEN:
                if depth == 0 and cur:
                    pieces.append((cur, True))
                    cur = ""
                depth += 1
                cur += ch
            elif ch in _CLOSE and depth:
                cur += ch
                depth -= 1
                if depth == 0:
                    pieces.append((cur, False))
                    cur = ""
            else:
                cur += ch
        if cur:
            pieces.append((cur, depth == 0))
        for piece, spoken in pieces:
            if spoken:
                out += [TrWord(s, c) for s, c in split(piece) if s]
            elif piece.strip():
                out.append(TrWord(piece.strip(), ""))
        if len(out) > first:
            out[first].br = True
    return out


def spoken_tr(text: str, code: str = "en") -> bool:
    return any(w.core for w in tokenize_tr(text, code))


ON_SCREEN_SHARE = 0.5  # with more of a file's lines than this all in capitals, it writes its dialogue so


def on_screen(text: str) -> bool:
    """A translation line that is text on the screen (a sign, a caption, a message, a credit) by how subtitles write
    one: all in capitals. "REMAINING FUNDS: 10 YEN", "THE PREVIOUS DAY", "APRIL 10, 2029".

    Every letter that has a case is upper case, in two or more different words (as spaces part them), one of them
    with two such letters or more: a single word is as often a shout or a name ("NO!", "OK.", "HA-3?", and "NO! NO!",
    "I... I..." likewise), and so may a longer line be ("LOOK OUT!" reads the same as a sign: it is taken for one,
    which costs a line of dialogue only its cut and its support, never its place in the translation). A line with a
    row in lower case too (a sign over a row of dialogue) is not one. Nothing is told of a script without case
    (Japanese, Arabic). One line's test: a whole file in capitals is on_screen_lines' to tell."""
    cased = [c for c in text if c.isupper() or c.islower()]
    words = {_core(t) for t in text.split()} - {""}
    return (bool(cased) and all(c.isupper() for c in cased) and len(words) >= 2
            and any(sum(c.isupper() for c in w) >= 2 for w in words))


# A note in brackets of any kind (a pair from _OPEN and _CLOSE), with nothing in it that opens or closes another.
_NOTE = r"[\[(（［【][^\[\]()（）［］【】]*[\])）］】]"
_NOTES = re.compile(rf"(?:\s*{_NOTE})+\s*")


def bracketed(text: str) -> bool:
    """A translation line that is nothing but notes in brackets, one or more, on any of its rows: text on the screen
    (Alice and Steve's Chinese track writes a caller, a message or a sign so: （史帝夫來電）, Steve calling; （瑪格儂雪糕）,
    Magnum ice cream; and none of them is in the English), a sound ((Laughter), [applause]), or a voice heard over a
    scene (Replay's English: [I got it], a narrator's [Everyone has an unforgettable name]). A row of dialogue beside a
    note ("[2 years ago] / I'm on my way to school now") is not one."""
    return bool(_NOTES.fullmatch(text))


def on_screen_lines(texts) -> list[bool]:
    """Which of a translation's lines (their texts, in order) are on-screen text: all in capitals (on_screen), unless
    more than ON_SCREEN_SHARE of them read so (the file is written in capitals throughout, and they say nothing); or
    nothing but notes in brackets (bracketed), whatever the rest of the file is. Neither is a line of dialogue starting.
    A voice heard over a scene, bracketed, costs its line only the cut made at it (pair.build_units still pairs it with
    what is said under it)."""
    texts = list(texts)
    found = [on_screen(t) for t in texts]
    if sum(found) > ON_SCREEN_SHARE * len(texts):
        found = [False] * len(texts)
    return [sign or bracketed(t) for sign, t in zip(found, texts)]
