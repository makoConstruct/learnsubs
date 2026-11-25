"""Japanese: cleaning, MeCab/UniDic tokenisation into learner-sized words, kana readings and romaji.

Japanese SDH tracks carry speaker labels （青葉）, sound cues （衝撃音）, music marks ～♪,
duplicated cues (one per screen position), furigana flattened inline (鈴原すずはら) or in brackets
(佐川(さがわ)), and sighs and grunts written out (ハア… うっ).
"""
import re
import unicodedata
from dataclasses import dataclass

import fugashi
import pykakasi

from ..text import Word, _core

_tagger = fugashi.Tagger()
_kakasi = pykakasi.kakasi()

KANJI = r"[㐀-鿿々〆ヶ]"
HIRA = r"[ぁ-ゟ]"


def kata2hira(s: str) -> str:
    return "".join(chr(ord(c) - 0x60) if "ァ" <= c <= "ヶ" else c for c in s)


def _unvoice(s: str) -> str:
    # rendaku: 吹(ふき) is written ぶき in 伊吹
    return unicodedata.normalize("NFC", "".join(
        c for c in unicodedata.normalize("NFD", s) if c not in "゙゚"))


def _readings(kanji: str) -> set[str]:
    out = {kata2hira("".join(w.feature.kana or "" for w in _tagger(kanji)))}
    out.add("".join(x["hira"] for x in _kakasi.convert(kanji)))
    return {r for r in out if r}


# Kanji routinely followed by their own reading as real text (何なんですか).
NOT_RUBY = {"何"}


def strip_ruby(text: str) -> str:
    """Remove inline furigana: a kanji run immediately followed by its own reading in hiragana.

    Only where MeCab ends a word right after the kanji, so okurigana/inflections (行こう) survive.
    """
    bounds, pos = set(), 0
    for t in _tagger(text):
        pos = text.find(t.surface, pos) + len(t.surface)
        bounds.add(pos)

    chain = set()  # positions right after a kanji whose ruby we stripped (頸けい部ぶ…)

    def fix(m):
        kanji, hira, after = m.group(1), m.group(2), m.group(3) or ""
        if m.end(1) not in bounds or kanji in NOT_RUBY:
            return m.group(0)
        for r in _readings(kanji):
            # Multi-mora readings are distinctive; single-mora ones only count when the
            # hiragana is exactly the reading and is followed by more kanji (伊い吹ぶき),
            # or continue a chain of ruby'd kanji (頸けい部ぶへ).
            if len(r) >= 2 and _unvoice(hira).startswith(_unvoice(r)) or \
                    len(r) == 1 and m.start() in chain and _unvoice(hira).startswith(_unvoice(r)):
                chain.add(m.end())
                return kanji + hira[len(r):]
            if len(r) == 1 and hira == r and re.match(KANJI, after):
                chain.add(m.end())
                return kanji
        return m.group(0)
    return re.sub(f"({KANJI}+)({HIRA}+)(?=({KANJI})|)", fix, text)


def clean(text: str) -> str:
    text = re.sub(r"（[^）]*）", "", text)        # speaker labels / sound cues
    text = re.sub(r"[～〜]?♪[～〜]?", "", text)
    text = text.replace("―", "").replace("\\N", "\n")
    text = strip_ruby(text)
    lines = [l.strip(" 　") for l in text.split("\n")]
    return "　".join(l for l in lines if l)


def normalize_sdh(subs):
    """Separate labelled display continuations before flattening an SDH track.

    Only a matching labelled block that survives a change in frame composition
    is a display continuation. Identical successive utterances alone are not
    evidence of a display repeat. Uncorroborated parentheticals are not assumed
    to be speakers. Original downloaded subtitles are untouched.
    """
    from copy import copy
    frames, continuations, last = [], set(), {}
    for event in sorted(subs.events, key=lambda e: e.start):
        text = event.plaintext.replace('\r', '')
        labels = list(re.finditer(r'(?:^|\n)[ \t　]*（([^）\n]+)）', text))
        labelled = labels and not text[:labels[0].start()].strip()
        split = len(labels) > 1 and labelled
        blocks = [(m.group(1), text[m.start():labels[i+1].start() if i+1 < len(labels) else len(text)].strip())
                  for i, m in enumerate(labels)] if split else [
                      (labels[0].group(1) if labelled else None, text)]
        index = len(frames)
        frames.append((event, text, split, blocks))
        for speaker, block in blocks:
            spoken = clean(block)
            if not speaker or not spoken:
                continue
            key = (speaker, spoken)
            if key in last:
                old_index = last[key]
                old_event, old_text, old_split, _ = frames[old_index]
                if (0 <= event.start - old_event.end <= 20 and old_text != text
                        and (split or old_split)):
                    continuations.update((old_index, index))
            last[key] = index
    output, previous = [], {}
    for index, (event, text, split, blocks) in enumerate(frames):
        if split and index not in continuations:
            # Multiple parentheses alone do not distinguish speakers from SDH
            # actions such as a line-start cough in the middle of a sentence.
            blocks, split = [(None, text)], False
        for speaker, block in blocks:
            fragment = copy(event)
            fragment.text = block.replace('\n', '\\N')
            spoken = clean(block)
            key = (speaker, spoken)
            old = previous.get(key) if speaker and spoken else None
            if (index in continuations and old and 0 <= event.start - old[0].end <= 20
                    and old[1] != text and (split or old[2])):
                old[0].end = max(old[0].end, event.end)
                previous[key] = (old[0], text, split)
            else:
                output.append(fragment)
                if speaker and spoken:
                    previous[key] = (fragment, text, split)
    subs.events = sorted(output, key=lambda e: e.start)


# ---------- supplied source subtitles: what SDH adds that isn't said ----------

# Full-width brackets at the start of a row: who speaks (（荒巻）, （伊東(いとう)）) or a sound (（ため息）), which may
# go on over the next row (（オペレーターの\nうめき声）). A dash before them goes with them: the rows of two speakers shown
# as one line (-（妹子）え～ やだ / -（ヤニねこ）はにゃっ!?). A dash before anything else is the file's text.
_LABEL = re.compile(r"^(?:[ \t　]*[-‐‑–—―－])?(?:[ \t　]*（[^）]*）)+[ \t　]*", re.M)
# A reading in half-width brackets right after what it reads, in kana alone: 佐川(さがわ), 2033(にまるさんさん),
# 切れ者(もん), 洗脳装置(ゴーストコントローラー). Anything else in half-width brackets is text: (laughs), トム(Tom), and a
# bracket after a space or a mark.
_READING = re.compile(r"(?<=[^\W_])\([ぁ-ゖァ-ヺー・ゝゞヽヾ]+\)")


# What a reading reads: the letters and digits just before it that aren't kana (者 of 切れ者(もん), 2033, 洗脳装置, ４ of
# ライン４(フォー), ３ of ＨＡ-３(スリー)), a fraction or mixed number whole (３ １/２(スリーアンドハーフ)). Every reading of
# the three SDH files it was written from reads that much; one that reads kana too (隠れ蓑(かくれみの)) isn't known.
_READ = re.compile(r"(?:(?:[0-9０-９]+[ 　]+)?[0-9０-９]+[/／][0-9０-９]+|[^\W_ぁ-ゖァ-ヺー・ゝゞヽヾ]+)$")


def _shown(text: str) -> tuple[list[str], list[str], list[tuple[int, int, str, str]]]:
    """shown's rows and names, and each reading taken out of a row that is shown: (the row, where what it reads
    starts in the row, what it reads, the reading)."""
    out, given = [], []

    def label(m):
        out.extend(["label"] * m.group().count("（"))
        return ""

    rows = []
    for row in _LABEL.sub(label, text).split("\n"):
        kept, found, last = "", [], 0
        for m in _READING.finditer(row):
            kept, last = kept + row[last:m.start()], m.end()
            out.append("reading")
            if read := _READ.search(kept):
                found.append((len(kept) - len(read.group()), read.group(), m.group()[1:-1]))
        kept += row[last:]
        if kept.strip(" \t　"):
            given += [(len(rows), *f) for f in found]
            rows.append(kept)
    return rows, out, given


def shown(text: str) -> tuple[str, list[str]]:
    """A source line's text (rows split by "\\n") as it is shown, and what was taken out of it, one name a piece:
    "label", a full-width bracket at a row's start (a row of nothing else goes with it), and "reading". A line of
    nothing but brackets is left as it is: a sound, which load_cues leaves out. A bracket inside a row is kept."""
    rows, out, _ = _shown(text)
    return ("\n".join(rows), out) if rows else (text, [])


def _letters(s: str) -> str:
    return re.sub(r"[\W_]", "", s)


def given(text: str) -> list[list]:
    """The readings shown takes out of a source line, each [the letters and digits of the cleaned shown line before
    what it reads, what it reads, the reading]: 切れ者(もん) is [.., "者", "もん"]. The subtitles' author wrote one where
    the word isn't said as its dictionary reading (2007(トゥエンティオーセブン), 妹(いも)ちゃん); said puts it on the
    line's words. A label's reading goes with the label."""
    rows, _, found = _shown(text)
    line, starts = "\n".join(rows), [0]
    for row in rows:
        starts.append(starts[-1] + len(row) + 1)
    return [[len(_letters(clean(line[:starts[r] + at]))), read, kana] for r, at, read, kana in found]


def said(words: list[Word], readings: list[list]) -> tuple[list[Word], list[Word]]:
    """A line's words (tokenize of its cleaned text) with the readings its file gave (given) on the words they read,
    and those words. What a reading reads is one word, so the words it spans become one (洗脳|装置, said
    ゴーストコントローラー); the rest of the word keeps its own reading (切れ of 切れ者(もん), 式 of 2033(にまるさんさん)式).
    The word's aids are written from it (`above` きれもん, `below` kiremon) and `said` is the word with the reading in
    place of what it reads (切れもん), which the aligner matches. A reading whose word isn't where it was, or anywhere
    in the line, is left out."""
    words, used = list(words), []
    for before, read, kana in readings:
        read = _letters(read)
        spans, at = [], 0
        for w in words:
            spans.append((at, at := at + len(_letters(w.core))))
        line = "".join(_letters(w.core) for w in words)
        if not read or not line.startswith(read, before):
            found = [m.start() for m in re.finditer(re.escape(read), line)] if read else []
            if not found:
                continue
            before = min(found, key=lambda k: abs(k - before))
        over = [i for i, (a, b) in enumerate(spans) if a < before + len(read) and before < b]
        first, last = over[0], over[-1]
        word = words[first]
        if len(over) > 1:
            surface = "".join(w.surface for w in words[first:last + 1])
            word = Word(surface, _core(surface) or surface.strip(), "", "", word.pos)
        # where what is read starts and ends in the word's core, by its letters
        index = [i for i, c in enumerate(word.core) if _letters(c)]
        a = before - spans[first][0]
        head, tail = word.core[:index[a]], word.core[index[a + len(read) - 1] + 1:]
        hira = kata2hira(kana)
        parts = [[t for t in _morphs(piece) if t.reading] for piece in (head, tail)]
        word.said = head + kana + tail
        word.reading = "".join(t.reading for t in parts[0]) + hira + "".join(t.reading for t in parts[1])
        word.above = "".join(t.kana for t in parts[0]) + hira + "".join(t.kana for t in parts[1])
        word.below = _learner_romaji("".join(t.say for t in parts[0]) + hira + "".join(t.say for t in parts[1]))
        word.roman = _romaji(word.reading)
        word.written = unicodedata.normalize("NFKC", word.core)
        words[first:last + 1] = [word]
        used.append(word)
    return words, used


# Sounds a voice makes, as SDH writes them out (a word of hiragana or katakana, its marks aside):
# vowels, ん, the h row and わ, stretched or cut off: ハア, うっ, ううんっ, ハアハア, フン, はわわ, うわーっ, えっ
_VOICED = re.compile(r"[あいうえおぁぃぅぇぉんはひふへほわっー]+")
# a grunt cut off on one consonant: くっ, ぐっ, うぐっ, むぐっ, がはっ, ちっ
_GRUNT = re.compile(r"[あいうえおむ]*[かきくけこがぎぐげごちぴ][はひふへほ]?っ")
# words of those sounds' shape, as often said as sounds made: yes, no, good, hey, above, fool
_SAID = ("はい", "いいえ", "いえ", "いい", "おい", "うえ", "あほ", "へい", "ほい", "あい")


def _sound(chunk: str) -> bool:
    c = kata2hira(chunk)
    if _GRUNT.fullmatch(c):
        return True
    if _VOICED.fullmatch(c):
        core = c.rstrip("っー")
        return not any(re.fullmatch(f"(?:{w})+", core) for w in _SAID)
    # a cry ending on a held vowel, in pieces of at most two kana that MeCab takes for interjections, adverbs (its
    # onomatopoeia) or marks: ぴぎゅわああ
    return bool(re.search(r"([あいうえお])\1$|ー$", c)) and all(
        t.feature.pos1 in ("感動詞", "副詞", "記号") and len(t.surface) <= 2 for t in _tagger(chunk))


def noise(text: str) -> bool:
    """Whether a cleaned source line is only sounds a voice makes (sighs, grunts, gasps, cries), no words: the
    supplied source's lines like that which no translated words cover aren't shown (ingest.as_srt). うん？ and ああ are
    sounds; with a translation over them ("Yeah.") they are kept."""
    chunks = [c for c in re.split(r"[\W_]+", text) if c]
    return bool(chunks) and all(map(_sound, chunks))


# ---------- tokenisation ----------

_DIG = "れい いち に さん よん ご ろく なな はち きゅう".split()


def read_number(s: str) -> str:
    """Rough kana reading for digit strings (unidic gives none)."""
    s = unicodedata.normalize("NFKC", s)
    if "." in s:
        a, b = s.split(".", 1)
        return read_number(a) + "てん" + "".join(_DIG[int(c)] for c in b if c.isdigit())
    if not s.isdigit():
        return ""
    n = int(s)
    if n == 0:
        return "ぜろ"
    if n >= 10 ** 16:  # serial numbers and the like: read digit by digit
        return "".join(_DIG[int(c)] for c in s)
    out = ""
    for unit, name in ((10 ** 12, "ちょう"), (10 ** 8, "おく"), (10 ** 4, "まん")):
        q, n = divmod(n, unit)
        if q:
            out += _below_10000(q) + name
    return out + _below_10000(n)


def _below_10000(n: int) -> str:
    out = ""
    for unit, name in ((1000, "せん"), (100, "ひゃく"), (10, "じゅう")):
        q, n = divmod(n, unit)
        if q:
            out += ("" if q == 1 else _DIG[q]) + name
    return out + (_DIG[n] if n else "")


_LETTERS = dict(zip("ABCDEFGHIJKLMNOPQRSTUVWXYZ", (
    "えー びー しー でぃー いー えふ じー えいち あい じぇー けー える えむ えぬ おー ぴー きゅー あーる えす "
    "てぃー ゆー ぶい だぶりゅー えっくす わい ぜっと").split()))


def read_letters(s: str) -> str:
    """Japanese letter names for acronyms (ＤＳＳ -> でぃーえすえす); unidic gives no reading."""
    s = unicodedata.normalize("NFKC", s).upper()
    return "".join(_LETTERS[c] for c in s if c in _LETTERS) if s.isascii() and s.isalpha() else ""


def _romaji(hira: str) -> str:
    hira = re.sub("[っッ]+$", "", hira)  # trailing glottal stop is silent
    r = "".join(x["hepburn"] for x in _kakasi.convert(hira)).lower()
    return re.sub(r"[^a-z]", "", r)


def _learner_romaji(kana: str) -> str:
    """Hepburn for display, from the word's kana (particles already as said, see _Tok.say)."""
    r = "".join(x["hepburn"] for x in _kakasi.convert(re.sub("っ+$", "", kana))).lower()
    return re.sub(r"[^a-z'-]", "", r)


def _attaches(tok, prev) -> bool:
    """Glue inflections and auxiliaries onto the preceding word, so 'words' are learner-sized."""
    f = tok
    if prev is None:
        return False
    if f.pos1 in ("助動詞", "接尾辞"):
        return True
    if f.pos1 == "助詞" and f.pos2 == "接続助詞" and tok.surface in ("て", "で", "ば", "ちゃ", "じゃ"):
        return True
    if f.pos1 in ("動詞", "形容詞") and f.pos2 == "非自立可能" and prev.surface.endswith(("て", "で")):
        return True
    return False


@dataclass
class _Tok:
    surface: str
    white_space: str
    pos1: str
    pos2: str
    reading: str        # pronunciation (かんせー), which Word.roman's romaji is made from
    kana: str = ""      # as written (かんせい)
    say: str = ""       # kana for romaji: as written, except particles as said (は -> わ)


def _morphs(text: str):
    """fugashi morphemes, except digit runs (incl. decimals) become single number tokens."""
    for chunk in re.split(r"([0-9０-９]+(?:[.．][0-9０-９]+)?)", text):
        if not chunk:
            continue
        if re.fullmatch(r"[0-9０-９.．]+", chunk):
            r = read_number(chunk)
            yield _Tok(chunk, "", "名詞", "数詞", r, r, r)
            continue
        for t in _tagger(chunk):
            f = t.feature
            letters = read_letters(t.surface)
            kana = kata2hira(f.kana or f.pron or "") or letters
            yield _Tok(t.surface, t.white_space, f.pos1, f.pos2,
                       kata2hira(f.pron or f.kana or "") or letters, kana,
                       kata2hira(f.pron or "") if f.pos1 == "助詞" else kana)


def tokenize(text: str) -> list[Word]:
    words: list[Word] = []
    prev = None
    pending_lead = ""  # leading punctuation before the first word
    for tok in _morphs(text):
        # a wave dash is a held sound's mark, whatever the dictionary reads it as (から, "from", in お～ 妹ちゃん)
        punct = (tok.pos1 in ("補助記号", "空白") or not (re.search(r"\w", tok.surface) or tok.reading)
                 or re.fullmatch(r"[～〜]+", tok.surface) is not None)
        if punct:
            if words:
                words[-1].surface += tok.white_space + tok.surface
            else:
                pending_lead += tok.surface
            continue
        # glued when nothing (a mark, a space) is between them; what leads a line's first word (「, “, -) is before it
        if words and _attaches(tok, prev) and words[-1].surface.endswith(words[-1].core):
            w = words[-1]
            w.surface += tok.surface
            w.core += tok.surface
            w.reading += tok.reading
            w.above += tok.kana
            w.below += tok.say
        else:
            if tok.white_space and words:
                words[-1].surface += tok.white_space
            words.append(Word(pending_lead + tok.surface, tok.surface, tok.reading, "", tok.pos1,
                              above=tok.kana, below=tok.say))
            pending_lead = ""
        prev = tok
    for w in words:
        w.roman = _romaji(w.reading) if w.reading else ""
        w.written = unicodedata.normalize("NFKC", w.core)
        w.below = _learner_romaji(w.below)  # held the kana to romanise until now
    return words


def compare_key(s: str) -> str:
    """Hiragana reading with punctuation removed, so 碇シンジ and 怒り慎二 compare equal."""
    return re.sub(r"[\W_ー]", "", "".join(x["hira"] for x in _kakasi.convert(s)))


# ---------- the source bench: two sources' words compared (debug/compare.py) ----------

_DIGITS = dict(zip("〇一二三四五六七八九", "0123456789"))
# The characters of a written form (_written) that say which word it is, not only how it sounds: kanji, digits, letters
_WORDY = r"[㐀-鿿々〆0-9a-z]"
_POWERS = {"十": 10, "百": 100, "千": 1000}
# A word's pos that makes it no vocal sound, whatever its kana: お (a prefix), ん, は, へ (particles), ん (an ending)
_GRAMMAR = ("助詞", "助動詞", "接頭辞", "接尾辞", "動詞", "形容詞")
_VOWELS = {c: v for v, row in zip("aiueo", ("あかさたなはまやらわがざだばぱぁゃゎ", "いきしちにひみりぎじぢびぴぃ",
                                             "うくすつぬふむゆるぐずづぶぷぅゅ", "えけせてねへめれげぜでべぺぇ",
                                             "おこそとのほもよろをごぞどぼぽぉょ")) for c in row}


def _numeral(run: str) -> str:
    """A run of kanji numerals as the digits a subtitle file writes for it (一 1, 二十 20, 百 100, 三千五百 3500, 一万
    10000, 二〇二六 2026); the run as it is when it reads as no number."""
    if all(c in _DIGITS for c in run):
        return "".join(_DIGITS[c] for c in run)
    total = section = 0
    digit = None
    for c in run:
        if c in _DIGITS:
            if digit is not None:
                return run
            digit = int(_DIGITS[c])
        elif c in _POWERS:
            section += (1 if digit is None else digit) * _POWERS[c]
            digit = None
        else:  # 万
            total += (section + (digit or 0) or 1) * 10_000
            section, digit = 0, None
    return str(total + section + (digit or 0))


def _written(core: str) -> str:
    """A word's written form as the bench compares it: full and half width as one (ＨＡ, HA), katakana as hiragana,
    kanji numerals as digits (一杯 and １杯), a counter's ヶ, ケ and 箇 as か (2ヶ月, ２か月), its marks taken out."""
    s = kata2hira(re.sub(r"[\W_]", "", unicodedata.normalize("NFKC", core).lower()))
    s = re.sub(r"[〇一二三四五六七八九十百千万]+", lambda m: _numeral(m.group()), s)
    return re.sub(r"(?<=\d)[けか箇ゖゕ]|[ゖゕ]", "か", s)


def _kana(text: str) -> str:
    """Text as the bench keys a sound: NFKC, hiragana, its marks taken out (ー kept)."""
    return re.sub(r"[\W_]", "", kata2hira(unicodedata.normalize("NFKC", text)))


def _sounded(word: dict, morphs: list[tuple[str, str]] | None = None) -> str:
    """A word's sound: the reading its line's tokenisation gave it (its pronunciation, ー where a vowel is held: 後 in
    後で is あと, 臭い in 臭いがする におい), in hiragana. Where the dictionary had no reading for a piece of it (セブロ,
    a name it doesn't know), the word's pieces in its line, `morphs` ((surface, pronunciation or ""), MeCab's), each
    read as its pronunciation, its kana or compare_key of it; without those, its kana or compare_key of its core."""
    reading = word.get("reading") or ""
    core = word.get("core") or word.get("surface") or ""
    if morphs and not all(said for _, said in morphs):
        return "".join(_kana(said) if said else _kana(s) if re.fullmatch(r"[ぁ-ゖー]*", _kana(s)) else compare_key(s)
                       for s, said in morphs)
    if not reading:
        kana = _kana(core)
        return kana if re.fullmatch(r"[ぁ-ゖー]+", kana) else compare_key(core)
    return _kana(reading)


def delivered(sound: str, inside: bool = True) -> str:
    """A sound without how it was delivered: small vowels as large ones (ちぇ ちえ), no vowel held, ー or small っ at its
    end (なあ な, だろう だろ, ええっ え, ほんとー ほんと) and, `inside`, none of those two anywhere (あっちゃー あちゃ,
    しっかし しかし): for a word written in kana, whose spelling says how it was said, not for one whose reading is the
    dictionary's (少佐 しょーさ stays so)."""
    small = str.maketrans("ぁぃぅぇぉ", "あいうえお")
    sound = (re.sub("[っー]", "", sound) if inside else re.sub("[っー]+$", "", sound)).translate(small) or sound
    while len(sound) > 1:
        last, before = sound[-1], _VOWELS.get(sound[-2])
        vowel = _VOWELS.get(last) if last in "あいうえお" else None
        if vowel and before and (vowel == before or (vowel, before) in (("u", "o"), ("i", "e"))):
            sound = sound[:-1]
        else:
            break
    return sound


def compare_words(text: str, words: list[dict]) -> list[dict]:
    """A line's words (src_aligned.json's, in order) as the source bench compares them (debug/compare.py), each
    {"sound": _sounded, "written": _written, "loose": its sound delivered(), "lemma": the dictionary forms (UniDic's
    lemma) of its morphemes in the line, so 臭い read におい is 匂い (None for a word not found in the text), "vocal":
    whether it is a sound a voice makes (noise) and not a particle, prefix or ending (お, ん, は)}."""
    morphs, at = [], 0
    for m in _tagger(text):
        found = text.find(m.surface, at)
        if found >= 0 and m.feature.pos1 not in ("補助記号", "空白"):
            morphs.append((found, m.surface, m.feature.lemma or m.surface, m.feature.pos1,
                           m.feature.pron or m.feature.kana or read_number(m.surface) or read_letters(m.surface)))
            at = found + len(m.surface)
    out, at = [], 0
    for w in words:
        core = w.get("core") or w.get("surface") or ""
        found = text.find(core, at) if core else -1
        mine = [x for x in morphs if found <= x[0] < found + len(core)] if found >= 0 else []
        if found >= 0:
            at = found + len(core)
        sound, written = _sounded(w, [(s, said or "") for _, s, _, _, said in mine]), _written(core)
        out.append({"sound": sound, "written": written, "loose": delivered(sound, not re.search(_WORDY, written)),
                    "lemma": tuple(lemma for _, _, lemma, _, _ in mine) or None,
                    "vocal": bool(core) and noise(core) and not (mine and mine[0][3] in _GRAMMAR)})
    return out


def same_word(a: dict, b: dict) -> bool:
    """Whether two words (or runs of words) of compare_words that sound alike but are written differently are one word
    in another script, not a homophone: of one lemma (臭い, 匂い); kana for kanji (あと, 後; ホント, 本当), or one's
    kanji among the other's (ムダ遣い, 無駄遣い); in kana both, only when they differ in how they were delivered (なあ,
    な; にゃあ, にゃー), not in the kana for one sound (わ, は: two particles). Other kanji for the same sound are a
    homophone (要度, 洋度; 子グモ, 小蜘蛛), and digits and letters count as kanji do (20連, 二重連: 2, 0, 連; 2, 重, 連)."""
    if a["lemma"] is not None and a["lemma"] == b["lemma"]:
        return True
    ka, kb = set(re.findall(_WORDY, a["written"])), set(re.findall(_WORDY, b["written"]))
    if not ka and not kb:  # にゃあ and にゃー are one word, わ and は two
        return a["sound"] != b["sound"] or delivered(a["written"]) == delivered(b["written"])
    return not ka or not kb or ka <= kb or kb <= ka


def host(cores: list[str], k: int) -> int | None:
    """Which word of a line word k serves (Lang.host): the word before it, as a particle, an auxiliary or an ending
    follows the word it attaches to; none for the first word."""
    return k - 1 if k else None


# The particles that play several roles, each with the roles a gloss of it chooses between (Lang.noted). Each role is
# the gloss to write, a dash, and when the word plays it. A role is one use of the word as a grammar of Japanese
# gives its uses, and a particle that marks a case (に, で, の, the と of a partner, the が of a subject) is glossed
# with a label for the use, in square brackets, not with a word of the translation's language: the line's translation
# says what the line means, and the gloss of a particle says what the particle does there, which no preposition of
# another language says the same way twice (に is "to", "at", "on", "in" or nothing in English alone). A role that is a
# word of its own in any language (and, but, or, if, also) keeps a word.
# docs/word-gloss-notes.md says how a note is written, and what must be done in the other languages when one changes.
_NOTES = {
    "の": "[possessive] — between two nouns, the first owning the second (私の本, 彼女の声); [modifier] — between two "
          "nouns, the first saying what kind the second is, of what, where or when (鉄の扉, 東京の大学, 今日の新聞); "
          "[subject] — inside a clause that describes a noun, for who does or is what the clause says (私の好きな人, "
          "背の高い人); [nominalizer] — after a verb or an adjective and before は, が, を, に, で or も, making its clause "
          "a thing (行くのは, 作るのに, ないのに); [pronoun] — standing for a noun (赤いの, そんなの); [explanatory] — as "
          "the last word of a statement, or before だ, です, よ and ね (好きなの, 行くのだ); [question] — as the last word "
          "of a question, or before か (行くの, 行くのか)",
    "に": "[destination] — for a place something goes to (学校に行く); [recipient] — for who is given, told or shown "
          "something (彼に言う); [source] — for who something is got from, with もらう, 借りる or 習う (彼にもらう); "
          "[result] — for what something becomes or is made, with なる and する (医者になる, 気分になる); [target] — for "
          "what a verb is directed at, with 会う, 乗る, 似る, 気をつける and the like (友達に会う, 電車に乗る); [location] "
          "— for where "
          "something is (東京にいる); [time] — for when (三時に); [agent] — for the doer with a passive or a causative "
          "(犬に噛まれた); [deadline] — after まで, for a time limit (までに); [purpose] — for what something is done for "
          "(見に行く, 作るのに, ために); [adverb] — after the stem of an adjective, making an adverb of it (本当に, "
          "静かに); although — after の closing a clause (ないのに); [regret] — after の as the last word of a sentence, "
          "for what should have been (来ればよかったのに)",
    "が": "[subject] — for who or what does or is; [object] — of liking, wanting, being able or understanding "
          "(水が欲しい, 英語が分かる); but — after a clause, for a contrast with what follows (行くが); [lead-in] — after "
          "a clause that only leads into what comes next, or trailing at the end of a sentence (すみませんが, ですが)",
    "と": "and — joining nouns (犬と猫); [partner] — for who something is done with (友達と行く, 彼と結婚する); [compared] "
          "— for what something is the same as or different from (彼と同じ, 前と違う); [quote] — before saying, "
          "thinking or naming (と言う, と思う, という); if — after a verb or だ in its plain form, for a condition "
          "(行くと, だと); when — after a verb in its plain form, for what happens once something else does (開けると); "
          "[must] — after ない as the last word of a sentence, for what has to be done (行かないと); [manner] — after a "
          "word for a sound or a manner (ゆっくりと)",
    "で": "[place of action] — for where something is done (公園で遊ぶ); [means] — for a vehicle, a tool, a language or "
          "what is used (車で, ペンで書く, 日本語で); [material] — for what something is made from (木で作る); [amount] — "
          "for the time, the price or the number of people it takes (5秒で, 千円で, 一人で); [cause] — for a cause "
          "(病気で); and — as the joining form of だ (子供で, 静かで); so — alone as the first word of a sentence; then — "
          "in では as the first words of a sentence; but — in でも as the first words of a sentence",
    "も": "also — adding (私も, 犬も猫も); even — with an extreme case (子供でも); not even — with a number or amount "
          "and a negative (一つも); any — after a question word, with a negative (誰も来ない, 何もない); even if — after "
          "a verb's て (行っても); [emphasis] — in a set word (どうも, よくも)",
    "か": "[question] — closing a question (行くか); or — between alternatives (犬か猫, とか); some- — after a question "
          "word (誰か, 何か); whether — closing a question inside a sentence (行くか分からない); maybe — before も (かも)",
}


def noted(cores: list[str]) -> dict[str, str]:
    """The words of a line that have a note (Lang.noted), each with its note."""
    return {core: _NOTES[core] for core in cores if core in _NOTES}
