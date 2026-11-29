"""What the source bench (compare.py) knows of the words of a language written with spaces (langs/spaced.py), whose Lang
gives it no compare_words of its own: each word's facts as compare_words gives them (sound, written, loose, lemma,
vocal), and for a word written in digits, `numeral`.

From the comparisons the round of 2026-11-18 audited (Russian, Korean, Hebrew; and English, Alice and Steve's SDH
captions against the transcript, where British spellings, interjections and stutters written with hyphens were some
35 of each episode's disagreements), whose own errors were these:

- written: the language's compare_key of the word without the marks inside it: a quotation mark closed on its
  particle (Korean 누구지?’라고 against 누구지? 라고, "'who am I?' — [quote marker]"), dots or a hyphen inside a word
  (아..아니야, "n-no"). Digits grouped by commas are one number (5,000), and Russian ё is е (ещё, еще "still").
- sound: as written, but the numbers a language says otherwise than it writes said its way (Korean native numbers:
  열 "ten" for 10, 서른여섯 시간 "36 hours", 세 시 "3 o'clock", 유월 "June" for 6월) and an abbreviation as said
  (Hebrew ד"ר, דוקטור "doctor"): the same word in another script.
- loose: the sound without how it was delivered: a stutter on the word's front, each piece that begins the next
  (아..아니야, 미-미안한데 "s-sorry", H-Ho-Hold, I'm-I'm-I'm), a word cut off as only what it starts with (го... and
  г-, a false start of говорит "says"); and the language's own: Korean without its case particle (비밀번호를 and
  비밀번호 "the password"; 인생에 and 인생의, "in life" and "of life", one sound), Hebrew without the letters that only
  spell a vowel inside a word (הכול and הכל "everything", 'תה and אתה "you"), English as America spells it (realise
  realize, favourite, humour, pyjamas, paedo; mum and mom, Ms and Miss, one word in two dialects) with a short form
  said in full (gonna and going to, 'cause and because, OK and okay).
- vocal: the language's sounds a voice makes (Korean 아 어 음 응, Hebrew אוי אה, Russian э-э мм угу, English uh um oh
  ooh aw mm hmm mm-hmm ugh), and a stutter cut off before the word it starts (Лю- Людмила).
- numeral: for a word written in digits, what its number spelled out starts with in consonants, cardinal and ordinal,
  and what the word adds after the digits (4-м: "chtvrt" of четвёртый "fourth", "m"), so that the same number in
  words, in any case, is its spelling (четвёртом, пятидесятилетие "fiftieth anniversary" for 50-летие).

A language without rules of its own here gets only what holds for every spaced language: the marks, the numbers'
commas, stutters and false starts."""
import re
import unicodedata

from num2words import num2words

from ..langs.spaced import _NUM2WORDS

# Marks that cut a word off or join a stutter to it: a hyphen or dash, two dots or more, an ellipsis
_CUT = r"(?:-|–|\.{2,}|…)"
_PIECES = re.compile(rf"(?<=[\w']){_CUT}(?=\w)")  # where a word's pieces meet: 아..아니야, H-Ho-Hold, I'm-I'm-I'm
_CUT_OFF = re.compile(rf"\w{_CUT}[\W_]*$")  # го..., г-, Лю-: a word cut off
_THOUSANDS = re.compile(r"\d{1,3}(?:,\d{3})+(?!\d)")  # 5,000: commas group thousands, in any language
_VOWELS = re.compile(r"[aeiouy']")


def _bare(text: str) -> str:
    """A word without the marks inside it or at its ends (letters, digits and combining marks kept), its digits
    grouped by commas as one number."""
    text = _THOUSANDS.sub(lambda m: m.group().replace(",", ""), text)
    return "".join(c for c in text if c.isalnum() or unicodedata.category(c).startswith("M"))


def _key(lang, text: str) -> str:
    """compare_key of a word's bare text (an apostrophe in it is a letter's: Hebrew ע is 'l in על "on")."""
    return lang.compare_key(_bare(text)) if text else ""


def _stuttered(lang, core: str) -> str | None:
    """The word a stutter is written onto: what is left of `core` once each piece that begins the next (by its key) is
    taken off its front (아..아니야 아니야, 미-미안한데 미안한데, H-Ho-Hold Hold, I'm-I'm-I'm I'm, what-what what); None
    for a word that isn't one (가-깜빡했다, well-being)."""
    cuts = list(_PIECES.finditer(core))
    starts = [0, *(m.end() for m in cuts)]
    ends = [*(m.start() for m in cuts), len(core)]
    k = 0
    while k + 1 < len(starts) and (head := _key(lang, core[starts[k]:ends[k]])) and \
            _key(lang, core[starts[k + 1]:ends[k + 1]]).startswith(head):
        k += 1
    return core[starts[k]:] if k else None


# ---------- Korean ----------

_KO_UNITS = {"하나": 1, "한": 1, "둘": 2, "두": 2, "셋": 3, "세": 3, "넷": 4, "네": 4, "다섯": 5, "여섯": 6, "일곱": 7,
             "여덟": 8, "아홉": 9}
_KO_TENS = {"열": 10, "스물": 20, "스무": 20, "서른": 30, "마흔": 40, "쉰": 50, "예순": 60, "일흔": 70, "여든": 80,
            "아흔": 90}
# Native numbers' short forms before a counter only (네 alone is "yes", 세 "three" or a counter itself)
_KO_SHORT = ("한", "두", "세", "네", "스무")
# Counters a native number is said before (세 시 "3 o'clock", 두 시간 "2 hours", 열 번 "10 times", 서른 살 "30 years old")
_KO_COUNTERS = ("시간", "시", "살", "명", "개", "번", "마리", "달", "잔", "병", "대", "권", "장", "가지", "군데", "사람", "분")
_KO_MONTHS = {"유월": "6월", "시월": "10월"}  # 6월 and 10월 as said
_KO_VOCAL = re.compile(r"(?:[아어오으음응흠허헉휴엥앗엇윽억에]|하하|허허|어우|어후|으이|에이|어머|우와|아야|아이고)+")
# Case particles, the longer first: a word with one or without it is the same word, compared loosely
_KO_PARTICLES = sorted(("은", "는", "이", "가", "을", "를", "에", "의", "도", "만", "로", "으로", "와", "과", "랑", "이랑",
                        "께", "께서", "에서", "에게", "한테", "까지", "부터", "처럼", "보다", "마다", "조차", "밖에", "에다",
                        "에다가", "엔", "에는", "에서는", "에게는", "한테는", "으로는", "로는", "까지는", "부터는", "에도"),
                       key=len, reverse=True)
# A pronoun or demonstrative whose topic or object particle is its last syllable's ㄴ or ㄹ (넌 너는, 날 나를, 그땐 그때는)
_KO_PRONOUNS = {"나", "너", "저", "우리", "저희", "너희", "이거", "그거", "저거", "뭐", "여기", "거기", "저기", "그때",
                "이때", "이번에"}


def _ko_number(word: str, before_counter: bool) -> str | None:
    """A native Korean number (서른여섯 36, 열 10; 세 3 before a counter) as digits, the counter it carries kept
    (세시 3시); None for no number."""
    for counter in ("", *_KO_COUNTERS):
        if counter and not word.endswith(counter):
            continue
        head = word[:len(word) - len(counter)] if counter else word
        tens = next((t for t in _KO_TENS if head.startswith(t)), None)
        rest = head[len(tens):] if tens else head
        if rest and rest not in _KO_UNITS:
            continue
        if not tens and not rest:
            continue
        if not tens and rest in _KO_SHORT and not (counter or before_counter):
            continue  # 네 alone is "yes"
        return str(_KO_TENS.get(tens, 0) + _KO_UNITS.get(rest, 0)) + counter
    return None


def _ko_said(words: list[str]) -> list[str]:
    """Each word as said where it holds a number said in native Korean or a month said irregularly: as digits."""
    out = []
    for k, w in enumerate(words):
        nxt = words[k + 1] if k + 1 < len(words) else ""
        w = _KO_MONTHS.get(w, w)
        out.append(_ko_number(w, any(nxt.startswith(c) for c in _KO_COUNTERS)) or w)
    return out


def _ko_drop_coda(syllable: str) -> str | None:
    """A hangul syllable without its last consonant when that is ㄴ or ㄹ (넌 너, 날 나); None otherwise."""
    code = ord(syllable) - 0xAC00
    if not 0 <= code < 11172 or code % 28 not in (4, 8):
        return None
    return chr(0xAC00 + code - code % 28)


def _ko_loose(word: str) -> str:
    """A Korean word without its case particle (비밀번호를 비밀번호), or a pronoun's that is its last ㄴ or ㄹ (넌 너)."""
    for p in _KO_PARTICLES:
        if word.endswith(p) and len(word) > len(p):
            return word[:-len(p)]
    if word and (open_ := _ko_drop_coda(word[-1])) and word[:-1] + open_ in _KO_PRONOUNS:
        return word[:-1] + open_
    return word


# ---------- Hebrew ----------

_HE_FINALS = str.maketrans("ךםןףץ", "כמנפצ")
_HE_VOCAL = re.compile(r"אוי+|אה+|איי+|אמ+|המ+|אוף|וואו")
_HE_SAID = {"דר": "דוקטור"}  # ד"ר, written with gershayim


def _he_loose(surface: str, bare: str) -> str:
    """A Hebrew word's letters without those that only spell a vowel inside it (א, ו, י between its first letter and
    its last), its final forms as the others, a leading apostrophe as the א it stands for ('תה אתה)."""
    letters = "".join(c for c in bare if "א" <= c <= "ת").translate(_HE_FINALS)
    if re.match(r"^[\"“”„«]*['’׳]", surface) and letters:
        letters = "א" + letters
    if len(letters) <= 2:
        return letters
    return letters[0] + re.sub("[אוי]", "", letters[1:-1]) + letters[-1]


# ---------- Russian ----------

# (of a word's bare text, its hyphens out: э-э ээ, м-м мм; а alone is "and", not a sound)
_RU_VOCAL = re.compile(r"э+|[эа]*э[эа]*|аа+|э+м+|м+|хм+|угу|ага|ой|ай|ах|ох|эх|ух|(?:ха)+|(?:хи)+")

# ---------- English ----------

# Sounds a voice makes, of a word's bare text in small letters, its hyphens out (mm-hmm mmhmm, uh-huh uhhuh, uh-oh
# uhoh): uh um er erm, ah oh ooh aw, mm hmm mhm um-hmm, ugh ew eh huh hmph, a laugh (ha haha heh), oof ow phew shh
# whoo. A word that is also one of the language's (of, off, he, yeah, hey, wow, whoa, okay) isn't.
_EN_VOCAL = re.compile(r"u+h+|u+h*m+|e+r+m*|e+h+|a+h+|a+w+|o+h+|o{2,}h*|m{2,}|h+m+|u*m+h+m+|u+h+u+h+|u+h+o+h+|u+g+h+"
                       r"|e+w+|h+u+h+|h+m+p+h+|(?:h+a+)+h*|he+h|(?:he){2,}|o{2,}f+|o+w+|p+h+e+w+|s+h+|p+s+t+|t+s+k+"
                       r"|p+f+t+|a+r+g+h+|g+r{2,}|w+h+o{2,}")
# One word spelt in Britain and in America (and the Commonwealth's with Britain), by the British key: the American.
# Said alike but for mum and Ms (/mɪz/), which the transcriber writes as mom and Miss: the same word in another dialect.
_EN_WORDS = {"pyjama": "pajama", "pyjamas": "pajamas", "grey": "gray", "aluminium": "aluminum", "programme": "program",
             "catalogue": "catalog", "dialogue": "dialog", "analogue": "analog", "cheque": "check", "tyre": "tire",
             "kerb": "curb", "plough": "plow", "mould": "mold", "moustache": "mustache", "sceptic": "skeptic",
             "sceptical": "skeptical", "defence": "defense", "offence": "offense", "pretence": "pretense",
             "licence": "license", "practise": "practice", "practised": "practiced", "practising": "practicing",
             "jewellery": "jewelry", "storey": "story", "whisky": "whiskey", "maths": "math", "mum": "mom",
             "mummy": "mommy", "ms": "miss", "arse": "ass"}
# The same in rules, each a British ending or stem and the American: realise, recognised, normalisation, analyse;
# favourite, humour, colourful (three letters before it at least: four, your, hour, flour aren't); centre, fibre;
# travelled, cancelling (four letters before them: smaller, filled, spelled aren't); paedo, anaesthetic, oestrogen.
_EN_RULES = [(re.compile(r"(?<=\w{3})is(e|es|ed|ing|er|ers|ation|ations)$"), r"iz\1"),
             (re.compile(r"(?<=\w{2})ys(e|es|ed|ing)$"), r"yz\1"),
             (re.compile(r"(?<=\w{3})our(s|ed|ing|ite|ites|able|ably|ful|less|hood|er|ers)?$"), r"or\1"),
             (re.compile(r"(?<=\w{2})([tb])re(s?)$"), r"\1er\2"),
             (re.compile(r"(?<=\w{3}[aeiou])ll(ed|ing|er|ers|or|ors|ous)$"), r"l\1"),
             (re.compile(r"paed|haem|(?<=an)ae|(?<=leuk)ae|gynaec|faec|^oe(?=st|soph)|^foet|diarrhoe"),
              lambda m: m[0].replace("ae", "e").replace("oe", "e"))]
# Words said in speech as a few (gonna, going to), by their key: the key of the few, which the sequences join to
# compare; and, after an apostrophe, a short form ('cause, because).
_EN_SAID = {"gonna": "goingto", "wanna": "wantto", "gotta": "gotto", "kinda": "kindof", "sorta": "sortof",
            "outta": "outof", "lotta": "lotof", "dunno": "dontknow", "lemme": "letme", "gimme": "giveme",
            "cmon": "comeon", "ok": "okay", "alright": "allright", "till": "until", "ya": "you", "yknow": "youknow"}
_EN_CLIPPED = {"cause": "because", "cos": "because", "til": "until", "em": "them"}


def _en_loose(surface: str, key: str) -> str:
    """An English word's key as American spelling has it (realise realize, favourite favorite, mum mom, mum's mom's)
    and a short form as said in full (gonna goingto, 'cause because)."""
    if re.match(r"^\W*['’]", surface) and key in _EN_CLIPPED:
        return _EN_CLIPPED[key]
    key = _EN_SAID.get(key, key)
    for k in (key, key[:-1] if key.endswith("s") else None):  # a plural or a possessive (mum's: mums) too
        if k in _EN_WORDS:
            return _EN_WORDS[k] + key[len(k):]
    for rule, to in _EN_RULES:
        key = rule.sub(to, key)
    return key


VOCAL = {"ko": _KO_VOCAL, "he": _HE_VOCAL, "ru": _RU_VOCAL, "en": _EN_VOCAL}


def _numeral(lang, core: str) -> tuple | None:
    """For a word written with digits (4-м, 50-летие, 3시), the consonants its number spelled out begins with, cardinal
    and ordinal (by num2words, in the language), and the consonants of what the word adds after the digits; None for a
    word without digits, or a language num2words doesn't spell."""
    m = re.fullmatch(r"(\d+)[-‐]?(\D*)", _THOUSANDS.sub(lambda x: x.group().replace(",", ""), core))
    if not m:
        return None
    heads = set()
    for to in ("cardinal", "ordinal"):
        try:
            key = _key(lang, num2words(int(m[1]), lang=_NUM2WORDS.get(lang.code, lang.code), to=to))
        except Exception:  # num2words raises what it will for a number or language it can't spell (ko 0: KeyError)
            continue
        if to == "ordinal":
            key = re.sub(r"[aeiouy]+$", "", key)  # its ending (-ый, -ой), which the word's own (-м, -го) stands for
        if len(skeleton := _VOWELS.sub("", key)) >= 2:
            heads.add(skeleton)
    if not heads:
        return None
    tail = _VOWELS.sub("", _key(lang, m[2])) if m[2] else ""
    return tuple(sorted(heads)), tail


def numeral_alike(numeral: tuple, sound: str) -> bool:
    """Whether a word's sound (compare_key) is the number of a word in digits (`numeral`) spelled out: its consonants
    begin with the number's, cardinal or ordinal, and end with what the digits' word adds."""
    heads, tail = numeral
    skeleton = _VOWELS.sub("", sound)
    return any(skeleton.startswith(h) and skeleton.endswith(tail) and len(skeleton) >= len(h) + len(tail)
               for h in heads)


def _said(code: str, bares: list[str], cores: list[str]) -> list[str]:
    """Each word's bare text as it is said, where the language says it otherwise than it writes it."""
    if code == "ko":
        return _ko_said(bares)
    if code == "he":
        return [_HE_SAID.get(b, b) if re.search(r"[\"“”״]", c) else b for b, c in zip(bares, cores)]
    return bares


def compare_words(lang, text: str, words: list[dict]) -> list[dict]:
    """A line's words (src_aligned.json's, in order) as the source bench compares them: see the module's docstring.
    `text` is unused (the words are spaced); the next word is what a stutter or a Korean number is told by."""
    code = lang.code
    vocal = VOCAL.get(code)
    cores = [w.get("core") or w.get("surface") or "" for w in words]
    surfaces = [(w.get("surface") or core).rstrip() for w, core in zip(words, cores)]
    bares = [_bare(c) for c in cores]
    if code == "ru":
        bares = [b.replace("ё", "е").replace("Ё", "Е") for b in bares]
    said = _said(code, bares, cores)
    out = []
    for k, (core, surface, bare, as_said) in enumerate(zip(cores, surfaces, bares, said)):
        written, sound = _key(lang, bare), _key(lang, as_said)
        if stutter := _stuttered(lang, core):  # 아..아니야: 아니야; H-Ho-Hold: Hold
            as_said = _said(code, [_bare(stutter)], [stutter])[0]
        loose = _key(lang, _ko_loose(as_said)) if code == "ko" else \
            _he_loose(surface, as_said) if code == "he" else \
            _en_loose(surface, _key(lang, as_said)) if code == "en" else _key(lang, as_said)
        sounded = bool(bare) and bool(vocal and vocal.fullmatch(bare.lower()))
        # cut off: by a hyphen, or by dots when no longer than two letters (го...; קודם כול... "first of all..." only
        # trails off; a sound, Aw…, only fades)
        cut = bool(_CUT_OFF.search(surface)) and not stutter and not sounded and \
            (surface.endswith(("-", "–")) or len(bare) <= 2)
        if cut and loose:
            loose = loose[0]  # a false start: only what it starts with (го... and г-)
        nxt = _key(lang, bares[k + 1]) if k + 1 < len(bares) else ""
        # a stutter: cut off, before the word it begins (Лю- Людмила)
        stammer = cut and surface.endswith(("-", "–")) and len(sound) < len(nxt) and nxt.startswith(sound)
        out.append({"sound": sound, "written": written, "loose": loose, "lemma": None,
                    "vocal": bool(bare) and (sounded or stammer or (lang.noise is not None and lang.noise(core))),
                    "numeral": _numeral(lang, bare) if any(c.isdigit() for c in bare) else None})
    return out
