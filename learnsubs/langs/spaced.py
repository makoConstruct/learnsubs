"""Shared support for languages written with spaces between words, in any script.

A word is a whitespace-separated token (so French "l'homme" stays one word, as it is spoken; Persian words keep
their zero-width non-joiners); punctuation-only tokens ("?" in French "Quoi ?") stick to the previous word, and
combining marks (Hindi vowel signs, Arabic and Hebrew vowel points) stay part of the word. Each word has its a-z
spelling as said (Word.roman, read by the line-length floor and the comparisons): Latin spelling with accents removed
(romanize), or uroman for other scripts (uromanize), with numbers spelled out in the language first. The aligner's
model, which writes each language in its own script, gets the word as written (as_written), its numbers spelled out
the same way.
"""
import re
import unicodedata
from typing import Callable

from num2words import num2words

from ..text import DIRECTIONAL, Word, _core
from . import Lang, from_record

_LIGATURES = str.maketrans({"œ": "oe", "æ": "ae", "ß": "ss", "ø": "o", "ł": "l", "đ": "d", "ð": "d", "þ": "th", "ı": "i", "’": "'", "ʼ": "'"})

_SW_ONES = "sifuri moja mbili tatu nne tano sita saba nane tisa".split()
_SW_TENS = [None, "kumi", "ishirini", "thelathini", "arobaini", "hamsini", "sitini", "sabini", "themanini", "tisini"]


def swahili_number(n: int) -> str:
    """Swahili cardinal (num2words has none): 1984 -> 'elfu moja mia tisa themanini na nne'."""
    if n < 10:
        return _SW_ONES[n]
    if n < 100:
        t, o = divmod(n, 10)
        return _SW_TENS[t] + (f" na {_SW_ONES[o]}" if o else "")
    for unit, name in ((10 ** 9, "bilioni"), (10 ** 6, "milioni"), (1000, "elfu"), (100, "mia")):
        if n >= unit:
            q, r = divmod(n, unit)
            head = f"{name} {swahili_number(q)}"
            return head + ((" na" if r < 10 else "") + f" {swahili_number(r)}" if r else "")
    raise AssertionError(n)


_MI_ONES = "kore tahi rua toru whā rima ono whitu waru iwa".split()


def maori_number(n: int) -> str:
    """Māori cardinal (num2words has none): 1984 -> 'kotahi mano iwa rau waru tekau mā whā'. A multiplier of one is
    kotahi (kotahi rau); units after tens or a larger unit join with mā."""
    if n < 10:
        return _MI_ONES[n]
    if n < 100:
        t, o = divmod(n, 10)
        return ("tekau" if t == 1 else f"{_MI_ONES[t]} tekau") + (f" mā {_MI_ONES[o]}" if o else "")
    for unit, name in ((10 ** 9, "piriona"), (10 ** 6, "miriona"), (1000, "mano"), (100, "rau")):
        if n >= unit:
            q, r = divmod(n, unit)
            head = f"{'kotahi' if q == 1 else maori_number(q)} {name}"
            return head + ((" mā" if r < 10 else "") + f" {maori_number(r)}" if r else "")
    raise AssertionError(n)


_EL_ONES = "μηδέν ένα δύο τρία τέσσερα πέντε έξι επτά οκτώ εννέα δέκα έντεκα δώδεκα".split()
_EL_TENS = [None, "δέκα", "είκοσι", "τριάντα", "σαράντα", "πενήντα", "εξήντα", "εβδομήντα", "ογδόντα", "ενενήντα"]
_EL_HUNDREDS = [None, "εκατό", "διακόσια", "τριακόσια", "τετρακόσια", "πεντακόσια", "εξακόσια", "επτακόσια", "οκτακόσια",
                "εννιακόσια"]
# before χιλιάδες "thousands", a feminine noun: 3, 4 and the hundreds take its gender (τρεις χιλιάδες, διακόσιες χιλιάδες)
_EL_FEMININE = {"τρία": "τρεις", "τέσσερα": "τέσσερις", **{h: h[:-1] + "ες" for h in _EL_HUNDREDS[2:]}}


def greek_number(n: int) -> str:
    """Greek cardinal (num2words has none), as counted, in the neuter: 1984 -> 'χίλια εννιακόσια ογδόντα τέσσερα',
    25 -> 'είκοσι πέντε', 13 -> 'δεκατρία', 101 -> 'εκατόν ένα' (εκατό alone), 3000 -> 'τρεις χιλιάδες'. What is said
    may be another gender or form (τρεις, εφτά, οχτώ, εννιά): the aligner is given the neuter."""
    if n < 13:
        return _EL_ONES[n]
    if n < 20:
        return "δεκα" + _EL_ONES[n - 10]
    if n < 100:
        t, o = divmod(n, 10)
        return _EL_TENS[t] + (f" {_EL_ONES[o]}" if o else "")
    if n < 1000:
        h, r = divmod(n, 100)
        return ("εκατόν" if h == 1 and r else _EL_HUNDREDS[h]) + (f" {greek_number(r)}" if r else "")
    if n < 10 ** 6:
        q, r = divmod(n, 1000)
        head = "χίλια" if q == 1 else " ".join(_EL_FEMININE.get(w, w) for w in greek_number(q).split()) + " χιλιάδες"
        return head + (f" {greek_number(r)}" if r else "")
    for unit, one, many in ((10 ** 9, "δισεκατομμύριο", "δισεκατομμύρια"), (10 ** 6, "εκατομμύριο", "εκατομμύρια")):
        if n >= unit:
            q, r = divmod(n, unit)
            return f"{greek_number(q)} {one if q == 1 else many}" + (f" {greek_number(r)}" if r else "")
    raise AssertionError(n)


_VI_ONES = "không một hai ba bốn năm sáu bảy tám chín".split()


def _vi_group(g: int, full: bool) -> str:
    """A group of three digits; `full`, after a larger unit, where its hundreds are said though there are none."""
    h, r = divmod(g, 100)
    t, u = divmod(r, 10)
    parts = [f"{_VI_ONES[h]} trăm"] if h or full else []
    if t == 0 and u:
        parts.append(("lẻ " if parts else "") + _VI_ONES[u])
    elif t == 1:
        parts.append("mười" + (" lăm" if u == 5 else f" {_VI_ONES[u]}" if u else ""))
    elif t:
        parts.append(f"{_VI_ONES[t]} mươi" + (" mốt" if u == 1 else " lăm" if u == 5 else f" {_VI_ONES[u]}" if u else ""))
    return " ".join(parts)


def vietnamese_number(n: int) -> str:
    """Vietnamese cardinal: 2011 -> 'hai nghìn không trăm mười một', 105 -> 'một trăm lẻ năm', 21 -> 'hai mươi mốt',
    15 -> 'mười lăm'. Ours though num2words has Vietnamese: it writes lẻ before any group under a hundred (2011 as
    "hai nghìn lẻ mười một", 2024 "hai nghìn lẻ hai mươi bốn"; lẻ is said only before a lone unit, 105, 2005), and the
    three years of the first Vietnamese talk aligned at 0.58 to 0.73 where its words' median is 0.90."""
    if n == 0:
        return _VI_ONES[0]
    groups = []
    while n:
        n, g = divmod(n, 1000)
        groups.append(g)
    if len(groups) > 4:
        raise OverflowError
    out = []
    for k in range(len(groups) - 1, -1, -1):
        if groups[k]:
            out.append((_vi_group(groups[k], full=bool(out)) + " " + ("", "nghìn", "triệu", "tỷ")[k]).strip())
    return " ".join(out)


# ours, where num2words has none (or, for Vietnamese, miswrites)
_SPELLERS = {"sw": swahili_number, "mi": maori_number, "el": greek_number, "vi": vietnamese_number}
# the word for the decimal mark, in the languages of ours that have one here: the fraction is spelled after it, as a
# number, or digit by digit where it starts with 0 (3,5 "ba phẩy năm", "τρία κόμμα πέντε")
_DECIMAL_WORD = {"vi": "phẩy", "el": "κόμμα"}
_NUM2WORDS = {"nb": "no"}  # num2words' code for a language, where it isn't ours: it spells Norwegian as "no"


def spell_numbers(text: str, num_lang: str | None, decimal: str = ".", kept: bool = False) -> str:
    """'15h30' -> 'quinze h trente' (num2words language code; "sw", "mi", "el" and "vi" are ours). Numbers in a language without a
    speller are dropped: the aligner places them between their neighbours; `kept`, they stay as written (Hindi's 15
    in Word.written, a letter the stream doesn't name for each digit). decimal: the mark the language writes before
    a number's fraction, "." or ","; the other one groups thousands (three digits after it, and no more): Hebrew
    "5,000" is five thousand, German "1.160" one thousand one hundred and sixty and "3,5" three point five. Any other
    mark between digits parts two numbers (6.00, a clock time in Polish, is 6 and 00)."""
    group = "," if decimal == "." else "."
    g, d = re.escape(group), re.escape(decimal)

    def say(m):
        s = unicodedata.normalize("NFKC", m.group(0)).replace(group, "").replace(decimal, ".")
        try:
            n = float(s) if "." in s else int(s)
            if num_lang in _SPELLERS:
                spell = _SPELLERS[num_lang]
                if "." in s and num_lang in _DECIMAL_WORD:
                    whole, fraction = s.split(".")
                    said = spell(int(fraction)) if fraction[0] != "0" else " ".join(spell(int(c)) for c in fraction)
                    return f" {spell(int(whole))} {_DECIMAL_WORD[num_lang]} {said} "
                return f" {spell(int(n))} "
            if num_lang:
                return f" {num2words(n, lang=num_lang)} "
        except (NotImplementedError, ValueError, OverflowError):
            pass
        return m.group(0) if kept else " "
    return re.sub(rf"\d{{1,3}}(?:{g}\d{{3}}(?!\d))+(?:{d}\d+)?|\d+(?:{d}\d+)?", say, text)


def romanize(text: str, num_lang: str | None, decimal: str = ".") -> str:
    """Lowercase a-z and apostrophe from Latin script: a word's spelling as said (Word.roman)."""
    s = spell_numbers(text.lower(), num_lang, decimal).translate(_LIGATURES)  # a number's letters too: dreißig, førti
    s = "".join(c for c in unicodedata.normalize("NFKD", s) if not unicodedata.combining(c))
    return re.sub(r"[^a-z']", "", s)


# Hebrew's points and cantillation marks, and Arabic's harakat and superscript alef: subtitles mostly leave them out,
# and so does the aligner's model. And the Arabic tatweel, which only stretches a line between letters (الـكتاب).
_POINTS = re.compile("[\u0591-\u05c7\u064b-\u065f\u0670\u0640]")
# ’ and ʼ as the apostrophe; Turkish İ as i, which lower() would leave a combining dot on (i̇stanbul)
_FOLD = str.maketrans({"’": "'", "ʼ": "'", "İ": "i"})
# Turkish I, the capital of ı (Işık ışık), which lower() makes i
_DOTLESS = str.maketrans({"I": "ı"})


def as_written(text: str, dotless: bool = False) -> str:
    """`text` as the aligner's model writes it (Word.written): NFC, lower case, its letters, marks and digits and an
    apostrophe inside the word, without Hebrew or Arabic points. "Don't" is don't, "well-known" wellknown, שָׁלוֹם
    שלום, İstanbul istanbul; Hindi's पता keeps its vowel sign. Numbers are spelled out before, where the language has
    a speller. `dotless`: I is the capital of ı, as in Turkish (Işık ışık)."""
    s = unicodedata.normalize("NFC", text)
    s = (s.translate(_DOTLESS) if dotless else s).translate(_FOLD).lower()
    s = "".join(c for c in _POINTS.sub("", s) if c == "'" or unicodedata.category(c)[0] in "LM"
                or unicodedata.category(c) == "Nd")
    return s.strip("'")


_uroman = None


def uromanize(text: str, lcode: str, num_lang: str | None = None, decimal: str = ".") -> str:
    """A word's a-z spelling as said (Word.roman) from any script, by uroman (lcode: ISO 639-3, e.g. "rus")."""
    global _uroman
    if _uroman is None:
        import uroman
        _uroman = uroman.Uroman()
    s = _uroman.romanize_string(spell_numbers(text, num_lang, decimal), lcode=lcode)
    return romanize(s, None)


def clean(text: str) -> str:
    """Sound cues [rires] (musique) *cris*, ASS tags, music notes, dialogue dashes and line breaks; and the direction
    marks a language written right to left keeps on screen (text.DIRECTIONAL), which are no part of a word."""
    text = DIRECTIONAL.sub("", text)
    text = re.sub(r"\[[^\]]*\]|\([^)]*\)|\*[^*]*\*|{[^}]*}|[♪♫]", "", text).replace("\\N", "\n")
    lines = [re.sub(r"^\s*[-–—]\s*", "", l).strip() for l in text.split("\n")]
    return " ".join(l for l in lines if l)


# What a supplied source line shows that isn't said (shown), of what clean keeps from the aligner. A note in square
# brackets: "[голос] Интересная!" ([voice] Interesting!), "[음악] Some where over the rainbow" ([music], then a lyric
# sung, which stays said as one between ♪ does) - the only two inside a row in the round 2026-11-18 films, and no
# square bracket in the 120 spaced-language tracks of the test media holds words said. A note in parentheses after the
# row's sentence has ended: Kan's "שייגעץ! (שקץ)" (Shaygetz! with its Hebrew form, Sheketz), the one parenthesis inside
# a row of either Hebrew film. Other parentheses inside a row are shown: Arabic subtitles put names in them ("في مدينة
# (هاريما) العلمية", in Harima Science City; "(دايسكي أراماكي) في اليوم نفسه", Daisuke Aramaki on the same day: 22 rows
# of Ghost in the Shell's Arabic track), and signs a year ("76 MILLONES (EN 2029)").
_SQUARE = re.compile(r"\[[^\]\n]*\]")
# A correction of what was said, written after it in parentheses with an asterisk, anywhere in a row: a learner of
# Icelandic subtitling his own talk writes "En eins og við sjáum frá þessa (*þessari) könnun..." (But as we see from
# this (*this, in the case the preposition takes) survey...: Why Learn Icelandic? 1:41.6, the one parenthesis of its 91
# rows). He said þessa; clean left the correction out of the words while the line's text kept it.
_CORRECTION = re.compile(r"\s*\(\*[^)\n]*\)")
_AFTER_SAID = re.compile(r"(?<=[.!?…])\s*\([^)\n]*\)\s*$")
# What is left around a note once it is out, as a file writes its rows (Alice and Steve's English SDH): a row's dialogue
# dash, which keeps the spacing the file gives it ("-[patrons] To Mike!" is "-To Mike!"; "- [x] Hi" is "- Hi"); and an
# ellipsis either side of a sound the speaker broke off for ("Oh, no… [chuckles] …no, no don't"), one of them enough.
_DASH = re.compile(rf"(?:{DIRECTIONAL.pattern})*\s*[-–—]\s*")
_LEAD_DASH = re.compile(rf"^((?:{DIRECTIONAL.pattern})*)\s*[-–—]\s*")
_ELLIPSIS = r"(?:…|\.\.\.)"


def shown(text: str) -> tuple[str, list[str]]:
    """A source line's text (rows split by "\\n") as it is shown, and what was taken out of it, one name a piece:
    "label" (a note in square brackets at a row's start, a dash or direction mark aside), "bracket" (one elsewhere in
    the row, a note in parentheses after its sentence, or a correction in parentheses that opens with *). A row of nothing else goes with it, and when that leaves one
    row of a line of dash rows, its dash goes too: one speaker is left ("-[dog whimpers] / -Goodbye, Mike." is "Goodbye,
    Mike."). A line of nothing but them is left as it is: clean leaves nothing of it, and load_cues leaves it out."""
    rows, names, dashed = [], [], False  # dashed: a row of a dash and notes alone went
    for row in text.split("\n"):
        was = row
        for m in reversed(list(_SQUARE.finditer(row))):
            before, after = row[:m.start()], row[m.end():]
            names.append("bracket" if re.search(r"\w", DIRECTIONAL.sub("", before)) else "label")
            if _DASH.fullmatch(before):
                row = before + after.lstrip()
                continue
            if re.search(rf"{_ELLIPSIS}\s*$", before) and re.match(rf"\s*{_ELLIPSIS}", after):
                after = re.sub(rf"^\s*{_ELLIPSIS}", "", after)
            row = before.rstrip() + (" " if before.strip() and after.strip() else "") + after.lstrip()
        row, n = _AFTER_SAID.subn("", row)
        names += ["bracket"] * n
        row, n = _CORRECTION.subn("", row)
        names += ["bracket"] * n
        if re.search(r"\w", row):
            rows.append(row if row == was else row.strip(" \t"))
        elif _LEAD_DASH.match(was):
            dashed = True
    if rows and names and dashed and len(rows) == 1:
        rows[0] = _LEAD_DASH.sub(r"\1", rows[0])
    return ("\n".join(rows), names) if rows and names else (text, [])


# Where an ellipsis (… or three dots or more) stands between two letters with no space, two words meet: a speaker's
# restart or pause, written "Og...fyrir stuttu síðan" (And...a short while ago), "sem...sem hafa ekki" (who...who don't
# have: 9 such in Why Learn Icelandic?'s 91 rows), "-Han...är inte här." (He...isn't here: Grannar, Städdag), 뭐...그
# (what...that: Replay EP01). Read as one word they were written for the aligner as one (ogfyrir, hanär), lit across
# the pause between them (2.7 s) and glossed as one ("and...for"). Two dots inside a word are left: Replay's Korean
# writes a stutter and a word broken off with them (아..아니야 "n..no", 괜찮..으면 "if it's o..kay").
_LINKED = re.compile(r"(?<=[^\W\d_])(\.{3,}|…)(?=[^\W\d_])")


def unlinked(text: str) -> str:
    """`text` with a space after each ellipsis that links two words (_LINKED), so that they split as words."""
    return _LINKED.sub(r"\1 ", text)


def tokenize(text: str, roman: Callable[[str], str], written: Callable[[str], str]) -> list[Word]:
    """roman: a word's core -> its a-z spelling as said (Word.roman: romanize or uromanize, with the language bound);
    written: a word's core -> Word.written (as_written, its numbers spelled first). Two words an ellipsis links are
    two (_LINKED), the ellipsis with the first."""
    words: list[Word] = []
    lead = ""  # punctuation before the first word
    for tok in unlinked(text).split():
        core = _core(tok)
        if not core:
            if words:
                words[-1].surface += " " + tok
            else:
                lead += tok + " "
            continue
        words.append(Word(lead + tok, core, "", roman(core), "", written=written(core)))
        lead = ""
    return words


def make(code: str, record: dict) -> Lang:
    """A spaced language, from its record (languages.json `spoken`). `uroman`: its ISO 639-3 code when it isn't written
    in Latin script. `numbers`: "num2words" spells its numbers out, "own" one of _SPELLERS; without it they are left
    to the aligner. `decimal`: "," where the language writes a decimal comma and groups thousands with a dot ("." without
    it: spell_numbers). `fold`: letters replaced before cleaning. A `below` aid "by": "aligner": learners get the word's
    a-z spelling as said (Word.roman) as Word.below."""
    uroman, numbers = record.get("uroman"), record.get("numbers")
    if numbers not in (None, "num2words", "own") or (numbers == "own") != (code in _SPELLERS):
        raise ValueError(f"{code}: numbers {numbers!r} (\"own\" is for {', '.join(_SPELLERS)})")
    num, decimal = _NUM2WORDS.get(code, code) if numbers else None, record.get("decimal", ".")
    if decimal not in (".", ","):
        raise ValueError(f"{code}: decimal {decimal!r} (\".\" or \",\")")
    roman = (lambda s: uromanize(s, uroman, num, decimal)) if uroman else (lambda s: romanize(s, num, decimal))
    written = lambda s: as_written(spell_numbers(s, num, decimal, kept=True), dotless=code == "tr")
    fold = str.maketrans(record.get("fold", {}))
    below = record.get("aids", {}).get("below", {}).get("by") == "aligner"

    def tok(text):
        words = tokenize(text, roman, written)
        for w in words if below else ():
            w.below = w.roman
        return words
    return Lang(**from_record(code, record), joiner=" ", cue_sep=" ", word_gap=" ", cased=True,
                clean=(lambda text: clean(text.translate(fold))) if fold else clean, tokenize=tok, compare_key=roman, shown=shown,
                hallucinations=re.compile(record["hallucinations"] + r"|amara\.org", re.I))
