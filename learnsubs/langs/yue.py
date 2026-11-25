"""Cantonese, as Hong Kong writes it (traditional characters; a supplied source may be simplified: in_script).

Each part rests on an experiment in work/chinese-support/experiments:
- Words (E8): PyCantonese 5.0.0's `segment` on each stretch of Han characters, after number expressions and Latin words
  are cut out whole. F1 82.8 on UD Cantonese-HK; 87 of 199 film-like lines had a split wrong for study.
- Jyutping over each word (E7): ToJyutping 3.2.0 on the whole line, with a reviewed override list (返 faan1 "back", 咪
  mai6 "isn't it", 唧 zek1, 坐 co5 "sit", and 下 haa5 "a bit" after 23 verbs: 睇下 "have a look") and 呀 read aa3.
  About 1.3 wrong readings per 100 characters on film (medium confidence; about 2 without the overrides). And words
  real runs read wrong (_WORDS): the particle 咯 lo3, 行 hong4 "trade" in 行外人 "outsider" and 行內人 "insider", and
  下 haa5 after 逗 "tease" (逗下 "tease a bit"). And four particles closing a clause as CantoCaptions' table reads
  them, where ToJyutping reads another syllable (_PARTICLES: 嚕 lu3, not lou1). A supplied file that writes its
  particles as that table does (follows_table: CantoCaptions' own) has every particle of the table closing a clause
  read by it (_TABLE_READ; 2026-11-24: 253 of 253 particles of their Another World clip as the table, from 246).
- Numbers (E10): digits are read as Hong Kong speech says them (yue_numbers.spans): 2個 "two (of them)" is 兩個 loeng5
  go3, $20 is 二十蚊 "twenty dollars". The text keeps its digits; the reading and the aligner get the spoken form.
- A word's letters (E2), Word.roman: toneless Mandarin pinyin of what it says (zh.roman), as for Mandarin. MMS, the
  aligner until 2026-11-25, was given them: 94.2% of words within 100 ms of a reference on 2,732 words of 9 clips. A
  character pypinyin has no reading for gets letters in pinyin's (_unread: 嗰 "that" ge, 㗎 gaa3 ga, 𠸏 ge2 as 嘅 kai):
  on Another World 10:00-40:00 (2026-11-24, docs/language-support.md) that left 0 of 2,587 subtitle words and 1 of
  2,418 transcript words untimed by MMS, from 58 and 36. The aligner is now given the word as written (Word.written);
  the line-length floor and the comparisons read the letters.
- A transcript (E1b): Qwen3-ASR's text for each chunk, through three guards (a loop cut to two, a run of another
  script removed, a chunk too dense to be speech dropped), in traditional characters with the Cantonese rules (heard),
  and a fourth (2026-11-24): a chunk with a word only Mandarin writes and none only Cantonese does dropped (Qwen
  drifts into Mandarin over crying and shouting).
- Names a Latin translation spells (spelt, for vocab.translation_names): a run of 2 to 4 characters whose syllables a
  capitalised word or words of the translation spell, by Jyutping without tones or as Hong Kong spells names (陳 Chan,
  志 Chi: yue_names, written for plan 4b from Claude's knowledge, no experiment). Hong Kong joins a given name's
  syllables with a hyphen (Chi-bun, Au-Yeung), and the translation's hyphenated words are read as one (HYPHENS).
- Names a Chinese translation writes (sounds, for vocab.as_translated and heard_as): a transcript's name and a stretch
  of a line of the film's standard-Chinese subtitles near it sound alike by toneless Jyutping, with n and l, ng and no
  initial, and codas by manner each one (鬼之牙 heard for 鬼之芽, 劍翅 for 健次; measured on Another World,
  2026-11-24, see sounds).
- A film's own words (nameable, guessed, unglued, knowing, for vocab.film; E8's simulation of that step, none of whose
  four changes it measured): the film's names are words wherever they stand, unless one would cut inside a word of the
  lexicon (PyCantonese's: rime-cantonese's table and HKCanCor's words); each word PyCantonese guessed is asked about
  alone, as Mandarin's are, since showing it between its neighbours was no better beyond noise on E8's film-like lines
  (36 and 31 lines wrong, against 38 and 33 alone; two askings of one way differ by 5) and left 132 to 146 of 324
  answers unreadable (5 of 312 alone); a guess nobody judged is cut where its edge is a common word (GLUED, measured
  on E8's film-like lines); the last part of one guess cut in parts and the first of the next beside it are one word
  where together they are a lexicon word, the rarer character at the join is seldom a word alone and the first is no
  measure word (正|仆 and 街|嚟|㗎: 仆街 "bastard"; _across; measured 2026-11-24, work/cantonese-followups/cuts, on
  two askings' cached answers: lines wrong unchanged at 38 and 33, lenient 22 and 19, UD F1 88.8 and 89.0 from 88.7
  and 88.9; joins at 5 places in 4 lines of the measured texts, 3 right and 2 unsure, none wrong. Both conditions
  were chosen after seeing two wrong joins, 間房 "a room" and 下人 "servant", on these same texts); and a surname
  standing alone before a 2-character name joins it (陳|大文 to 陳大文 "Chan Tai-man").
- The debugger's comparison of two sources (compare_words, same_word; measured on aw30, Another World 10:00-40:00 made
  from both sources, against its audit, 2026-11-24: docs/language-support.md): interjections are sounds, one word's
  spellings and scripts are one word, sentence-final particles are told apart from words, and words alike only
  without tone are homophones. It changes only the debugger's measures, never a layer.
Cleaning is Mandarin's (zh.clean, zh.shown, zh.turns): a rebuilt source layer depends on `clean` staying exactly zh's.
"""
import functools
import re
from collections import Counter

from . import han, spaced, yue_names, zh
from .yue_numbers import spans
from ..text import Word, _core

clean = zh.clean
shown = zh.shown
turns = zh.turns
HYPHENS = True  # a name in a Latin translation may join its syllables with hyphens: Chi-bun (vocab.spellings)

# The overrides (E7, engines.py), and the verbs 下 "a bit" follows as haa5 (揾 is another form of 搵 "find"): E7's 23,
# and 逗 "tease", read haa6 twice in real runs of The Last Dance (幫手逗下人 "help tease someone a bit")
_OVERRIDES = {"返": "faan1", "咪": "mai6", "唧": "zek1", "坐": "co5"}
# Words read wrong in real runs (The Last Dance, two paid excerpts, 2026-11-24): the particle 咯 lo3, read gok1 each
# time (6 of 6), but in 咯血 "cough blood" and 咯痰 "cough phlegm", left as ToJyutping reads them; 行 hong4 "trade" in
# 行外人 "outsider to the trade" (read haang4 "walk") and 行內人 "insider", read hang4 after 同 "and" (同行內人: ToJyutping
# took 同行 tung4 hang4 "travel together" as a word before it reached 行內人: so 同 before those four is an entry of its
# own). 同行 alone is left as ToJyutping reads it: a bare entry made 同行李 "with the luggage", 同行政長官 "with the Chief
# Executive" hong4. 行業 "industry", 行情 "market", 銀行 "bank", 一行 and 行家 "people in the trade" were right.
_WORDS = {"咯": "lo3", "咯血": "gok1 hyut3", "咯痰": "gok1 taam4", "行內": "hong4 noi6", "行外": "hong4 ngoi6",
          "行內人": "hong4 noi6 jan4", "行外人": "hong4 ngoi6 jan4", "同行內": "tung4 hong4 noi6",
          "同行外": "tung4 hong4 ngoi6", "同行內人": "tung4 hong4 noi6 jan4", "同行外人": "tung4 hong4 ngoi6 jan4"}
_VERBS_A_BIT = "睇試諗搵唱等傾行坐問食玩聽講飲休息瞓洗執學望揾逗"
# Words that start with 下 haa6, which stay so after those verbs: "afternoon", "below", "next time", "afternoon"
# (飲下午茶 "have afternoon tea"). Not 下一 or 下個: 睇下一個 is as often "take a look at one" as "see the next". Not 下邊
# "underneath": 下 "a bit" before 邊個 "who", 邊度 "where" is commoner (睇下邊個先到 "let's see who arrives first").
_DOWN_WORDS = ("下午", "下面", "下次", "下晝")
# The sentence-final particles of CantoCaptions' table (github.com/notHulK11/CantoCaptions, README "Simple
# Sentence-final Particles", read 2026-11-24; its readings followed, none of its text used), one character for each
# syllable and tone. ToJyutping disagrees with it at 26 of its 52 characters closing a line. 22 are left: 19 differ by
# tone alone or by n and l (嗎 maa1 for maa5, 呀 aa3 for aa4, 呢 ne1 for le1), 𡅅 by tone and ng (ngaak6 for aak3),
# 嘞 laa3 for laak3, which dictionaries give too, and 哩 (below); a transcript's characters come from a recogniser
# that writes no tone, so the table's tone is not known to be what was said. These four ToJyutping reads as another
# syllable, another word's (嚕 lou1 of 嚕囌 "nagging", 嚛 huk1), and closing a clause they are read as the table has
# them (_house). (A supplied file whose characters do tell the tone, as the table's own files do, has them read by
# the table, all but 下 and 罷: _TABLE_READ, follows_table.) None occurs in E7's references (HKCanCor, CantoMap, 500
# film lines) or the three transcripts
# measured (2026-11-24, work/cantonese-followups/conventions). The fifth, 哩 le5 for li1, was tried and withdrawn:
# HKCanCor writes 哩 for 呢 "this" (921 of 923 read ni1), which closes a clause too (最後哩， "the last... this,",
# 哩吓點算？ "what now?"); on HKCanCor it changed 4 readings, 2 made right and 2 made wrong (with n and l taken as one;
# exactly, those 2 were wrong before too), so it gained nothing.
_PARTICLES = {"㗇": "gaa5", "嚱": "he2", "嚛": "lok3", "嚕": "lu3"}
# The table itself, every cell: the reading a character gives the particle. A supplied file that follows the table
# (follows_table) tells the tone by the character, and each of these closing a clause is read so (_house, `table`),
# but 下 and 罷, which are words too (睇下 "have a look" haa5), and where the table and ToJyutping differ only in n
# and l (呢 ne1, 嗱 naa4, as said). 嘅 before 呢 is ga3, as the table of pairs reads 嘅呢.
_TABLE_READ = {"吖": "aa1", "嗄": "aa2", "啊": "aa3", "呀": "aa4", "咓": "aa5", "𠻺": "aa6", "𡅅": "aak3", "罷": "baa2",
               "噃": "bo3", "𠺢": "gaa1", "𠿪": "gaa2", "㗎": "gaa3", "嘎": "gaa4", "㗇": "gaa5", "噶": "gaa6",
               "𠺝": "gaak3", "𠸏": "ge2", "嘅": "ge3", "啩": "gwaa3", "吓": "haa2", "下": "haa6", "嚱": "he2", "嗬": "ho2",
               "啦": "laa1", "𠸎": "laa2", "喇": "laa3", "嗱": "laa4", "嚹": "laa6", "嘞": "laak3", "呢": "le1", "咧": "le4",
               "哩": "le5", "囖": "lo1", "咯": "lo3", "囉": "lo4", "嚛": "lok3", "嚕": "lu3", "嘛": "maa3", "嗎": "maa5",
               "咩": "me1", "𠻹": "tim1", "哇": "waa5", "喎": "wo3", "啝": "wo4", "𡁜": "wo5", "吒": "zaa1", "咋": "zaa3",
               "喳": "zaa4", "𠾵": "zaa5", "咤": "zaa6", "啫": "ze1", "唧": "zek1"}
_TABLE = frozenset(_TABLE_READ)
# What tells a file that follows the table (follows_table): the table's particles outside the Basic Multilingual Plane,
# which no other use of the characters writes
_TABLE_ONLY = frozenset(c for c in _TABLE if ord(c) > 0xFFFF)
_CLAUSE_END = frozenset(" ,.?!…~，。？！、～；;：:」』\"”")

# What a line is cut into before PyCantonese: a number expression, a Latin word, a stretch of Han characters
_NUMBER = r"(?:(?:US|HK)?\$)?\d+(?:,\d{3})*(?:[.:：/-]\d+)?%?"  # ： a full-width colon, in a time (3：15)
_LATIN = r"[A-Za-z]+(?:['’][A-Za-z]+)*"
_HAN = r"[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\U00020000-\U0003134f〇々]+"
_TOKEN = re.compile(f"(?P<number>{_NUMBER})|(?P<latin>{_LATIN})|(?P<han>{_HAN})")


@functools.cache
def _converter():
    """ToJyutping with the overrides: `customize` gives a converter of its own and leaves the module's as it was (its
    entries are kept on the shared trie's nodes under this converter, weakly: hence the cache). ToJyutping takes the
    longest entry that matches where it stands, so <verb>下 would read the 下 of a word starting there haa5 too (飲下午茶):
    each such word gets a longer entry after each verb, the word read as ToJyutping reads it."""
    import ToJyutping
    read = lambda text: " ".join(r for _, r in ToJyutping.get_jyutping_list(text))
    entries = {**_OVERRIDES, **_WORDS}
    for verb in _VERBS_A_BIT:
        said = _OVERRIDES.get(verb) or read(verb)
        entries[verb + "下"] = f"{said} haa5"
        for word in _DOWN_WORDS:
            entries[verb + word] = f"{said} {read(word)}"
    return ToJyutping.customize(entries)


def _house(text: str, i: int, reading: str | None, table: bool = False) -> str | None:
    """The house rules, on a character as it stands: 呀 aa3 (ToJyutping reads 呀嘛 aa6 maa5); 吓 haa2 "huh?" where it is
    an utterance of its own (the line's first character, or the first after a mark or a space: 吓？, 吓，我冇 "huh, I
    didn't"), else haa5 "a bit" after a word (睇吓我 "take a look at me", 高少少吓 "a bit higher"), whatever the verb;
    a particle of _PARTICLES closing a clause (_closes) as CantoCaptions' table reads it (準備好嚕 "it's ready": lu3).
    With `table` (text that follows the table: follows_table), first every particle of the table closing a clause as
    the table reads it (_TABLE_READ: 你去邊度呀？ "where are you going?" aa4, 係嗎？ maa5)."""
    c = text[i]
    if table and c in _TABLE_READ and c not in "下罷" and _closes(text, i):
        said = "ga3" if c == "嘅" and text[i + 1:i + 2] == "呢" else _TABLE_READ[c]
        return reading if reading and reading[:1] == "n" and "l" + reading[1:] == said else said
    if c == "呀":
        return "aa3"
    if c == "吓":
        return "haa5" if i and text[i - 1].isalnum() else "haa2"
    if c in _PARTICLES and _closes(text, i):
        return _PARTICLES[c]
    return reading


def _closes(text: str, i: int) -> bool:
    """Whether text[i] closes a clause as a particle: the line's last character, or before a mark or another particle
    of the table (but 下 or 罷), and inside no word of the lexicon (咕嚕 "gurgle")."""
    after = text[i + 1:i + 2]
    if after and not (after in _CLAUSE_END or after in _TABLE - {"下", "罷"}):
        return False
    return not any(text[s:e] in _lexicon() for s in range(max(0, i - 3), i + 1)
                   for e in range(max(i + 1, s + 2), min(len(text), s + 4) + 1))


def jyutping(text: str, table: bool = False) -> list[str | None]:
    """One reading per character of `text`, None where it has none (a mark, a Latin letter, a digit): ToJyutping with
    the overrides, on the whole line, then the house rules for 呀, 吓 and four particles (_house), and with `table`
    (text that follows CantoCaptions' particle table) every particle of the table closing a clause by it."""
    return [_house(text, i, r, table) for i, (_, r) in enumerate(_converter().get_jyutping_list(text))]


def follows_table(lines: list[str]) -> bool:
    """Whether `lines` write their sentence-final particles as CantoCaptions' table does, so that the character tells
    the tone: they write a particle only the table has (_TABLE_ONLY: 𠸏 ge2, 𠻺 aa6, 𡁜 wo5...), both 喇 laa3 and 啦
    laa1 with the rarer at least a tenth of the two, and 啊 aa3 more often than 呀, the table's aa4. Measured 2026-11-24
    (work/another-world-cc/p3/c2): CantoCaptions' Another World (the film: 𠸏 14, 喇 71 and 啦 58, 啊 278 and 呀 11) does, and so does its
    30-minute clip; none of four Qwen transcripts (no 喇, nor any of those characters); nor HKCanCor (𠸏 383, but 喇
    1,669 and 啦 7: its 喇 is both), UD Cantonese-HK (𠿪 2 and 喇 and 啦, but 呀 282 and 啊 none), Tatoeba, HKEval,
    WSYue-eval or rime-cantonese's lists, each failing one or more."""
    text = "".join(lines)
    la, laa = text.count("喇"), text.count("啦")
    return (any(c in _TABLE_ONLY for c in text) and min(la, laa) * 10 >= la + laa > 0
            and text.count("啊") > text.count("呀"))


# How _unread spells a syllable, from re-aligning Another World 10:00-40:00's subtitle lines with each spelling
# (2026-11-24; the mean of the letter scores of MMS, the aligner then in use): aa as a (at 52 㗎, ga 0.31 and gaa 0.24,
# jia 0.30; at 15 啦, la 0.50 and laa 0.37), and ge, as in 𠸏 ge2, the rarer form of the particle 嘅 ge3, as 嘅 is
# spelt: kai (at 62 嘅, 0.54 against ge 0.17 and gai 0.43; at 4 𠸏, 0.46 against 0.22). j as y is pinyin's spelling of
# the sound, unmeasured.
_SPELT_AS = {"ge": "嘅"}


@functools.cache
def _unread(c: str) -> str:
    """Word.roman's letters for a character pypinyin has no reading for (zh.roman's `unread`; `c` as pypinyin is
    given it, simplified), in pinyin's letters as MMS, the aligner then in use, heard Cantonese in them (E2):
    pypinyin's for the character in traditional form (嗰 "that" ge: t2s writes 𠮶, which pypinyin lacks), else its
    Jyutping as pinyin would spell the syllable, without its tone, aa as a and j as y (㗎 gaa3 ga, 𠻺 aa6 a, 𡁜 wo5
    wo), or as _SPELT_AS spells it; "" for a character with no reading, a Latin letter or a mark."""
    if not re.fullmatch(_HAN, c):
        return ""
    hant = han.to_hant(c)
    if letters := zh._roman(hant):
        return letters
    reading = jyutping(hant)[0] or jyutping(c)[0]
    if not reading:
        return ""
    syllable = re.sub(r"\d", "", reading)
    if syllable in _SPELT_AS:
        return zh.roman(_SPELT_AS[syllable])
    return re.sub(r"^j", "y", re.sub(r"^jyu", "yu", syllable)).replace("aa", "a")


# A transcript's lines, read in traditional characters (in_script's `transcribed`): their 畀 "give" is ours, written for
# Qwen's 俾 (han.SPELLINGS), and the splitter and the reader see 俾 there, as they did before it was written
_TRANSCRIPT = "Hant transcript"
_GIVE = str.maketrans("畀", "俾")


def _analysis(text: str, script: str | None) -> str:
    """Same length as `text`: full-width digits and Latin letters as ASCII; a simplified line ("Hans") in traditional
    characters with the Cantonese rules (han.to_hant), where that keeps its length, but with 俾 where the line writes
    it, not the 畀 the rules make of it; and 畀 as 俾 in a transcript's line (_TRANSCRIPT) and in text no script was
    decided for (None: a transcript as it is transcribed, a Cantonese translation or gloss), which han's spellings
    wrote 畀 for 俾. PyCantonese glues 畀 to its neighbours (畀張紙巾 "give a tissue" one word): 2 more film-like lines
    cut wrong in each of two askings with 畀 seen as written. A supplied file's own 畀 is read as written."""
    folded = text.translate(zh._WIDE)
    if script == "Hans":
        hant = han.to_hant(folded, cantonese=True)
        if len(hant) != len(folded):
            return folded
        return "".join("俾" if c == "俾" else h for c, h in zip(folded, hant))
    if script is None or script == _TRANSCRIPT:
        return folded.translate(_GIVE)
    return folded


def _pieces(a: str, cut):
    """`a` cut into pieces that cover it, each (start, end, kind): "number", "latin", a word of a stretch of Han
    characters ("han": `cut(start, end)` gives the stretch a[start:end]'s words, PyCantonese's or a film's), or what is
    between them ("other"), a run of letters or digits of another script on its own."""
    at = 0
    for m in _TOKEN.finditer(a):
        for g in re.finditer(r"[^\W_]+|[\W_]+", a[at:m.start()]):
            yield at + g.start(), at + g.end(), "other"
        if m.lastgroup == "han":
            k = m.start()
            for word in cut(m.start(), m.end()):
                yield k, k + len(word), "han"
                k += len(word)
        else:
            yield m.start(), m.end(), m.lastgroup
        at = m.end()
    for g in re.finditer(r"[^\W_]+|[\W_]+", a[at:]):
        yield at + g.start(), at + g.end(), "other"


def _segment(text: str, a: str, start: int, end: int) -> list[str]:
    """PyCantonese's words of the stretch of Han characters a[start:end] (`a`: `text`'s analysis copy)."""
    import pycantonese
    return pycantonese.segment(a[start:end])


def _words(text: str, script: str | None, cut=_segment, table: bool = False) -> tuple[list[Word], list[str]]:
    """The words of `text`, and the letters each gives compare_key. Each stretch of Han characters is cut by `cut`
    (text, its analysis copy, the stretch's start and end -> its words): PyCantonese's (_segment), or a film's
    (knowing). Cut as zh._words cuts: a piece with no letter or
    digit sticks to the word before it, or leads the first. A word says its core, but where a number span
    (yue_numbers.spans) overlaps it, the span's spoken form: the whole form goes to the first word the span overlaps,
    and the characters of other words inside it say nothing (a span may take in marks, Han characters and Latin words
    that are context for its digits: 2、3月15日 "the 15th of the 2nd or 3rd month" is one span). Jyutping is read once,
    on the line as said, and each syllable goes to the word that says the character it was read from."""
    a = _analysis(text, script)
    words: list[Word] = []
    latin: list[bool] = []  # which words are Latin words
    places = []  # each word's surface and core in `text`: (start, end, core start, core end)
    lead, lead_at = "", None
    for start, end, kind in _pieces(a, lambda start, end: cut(text, a, start, end)):
        piece = text[start:end]
        core = _core(piece)
        if not core:
            if words:
                words[-1].surface += piece
                places[-1][1] = end
            elif piece.strip():
                lead, lead_at = lead + piece, start if lead_at is None else lead_at
            continue
        k = start + piece.find(core)
        words.append(Word(lead + piece, core, "", "", ""))
        latin.append(kind == "latin")
        places.append([start if lead_at is None else lead_at, end, k, k + len(core)])
        lead, lead_at = "", None
    owner = [None] * len(text)  # which word says each character of the text, as written
    for n, (_, _, k, e) in enumerate(places):
        owner[k:e] = [n] * (e - k)
    said, says = [], []  # the line as said, and which word says each of its characters
    at = 0
    for start, end, form in spans(a) if re.search(r"\d", a) else ():  # spans costs about the square of the length
        said.append(a[at:start])
        says += owner[at:start]
        first = next((n for n, (s, e, _, _) in enumerate(places) if s < end and start < e), None)
        said.append(form)
        says += [first] * len(form)
        at = end
    said.append(a[at:])
    says += owner[at:]
    line = "".join(said)
    readings = jyutping(line, table)
    keys = []
    for n, w in enumerate(words):
        mine = [i for i, o in enumerate(says) if o == n]
        what = "".join(line[i] for i in mine)
        w.above = " ".join(readings[i] for i in mine if readings[i])
        w.roman = zh.roman(what, _unread)
        w.written = spaced.as_written(what)
        w.surface = w.surface.strip()
        keys.append(re.sub(r"[^a-z]", "", what.lower() if latin[n] else w.above))
    return words, keys


def _key(text: str, script: str | None, table: bool = False) -> str:
    return "".join(_words(text, script, table=table)[1])


def tokenize(text: str) -> list[Word]:
    return _words(text, None)[0]


def compare_key(text: str) -> str:
    """The toneless Jyutping of `text` as tokenize reads it, a to z only; a Latin word as written, in lower case (as
    said, where a number span takes it in: No.1 "number one")."""
    return _key(text, None)


# ---------- the source bench: two sources' words compared (debug/compare.py) ----------

# CantoCaptions' character variants (README "Character Variants", read 2026-11-24): each other form as the one Hong Kong
# selects (搵 as 揾, 說 as 説, 裡 as 裏), one character for one, of one sound: one written form.
_VARIANTS = str.maketrans("爲搵㨂說床羣裡麵敎祕巿衆溼鷄吿汙洩駡銹鉤衛蔥艷葯滙啟奬",
                          "為揾揀説牀群裏麪教秘市眾濕雞告污泄罵鏽鈎衞葱豔藥匯啓獎")
# One word spelt two ways, as the spelling the bench names it by: the conventions' own pairs (README "Other Required
# CantoCaptions Conventions": 俾 for 畀 "give", 宜家 for 而家 "now", 唔駛 for 唔使 "no need", 剩係 for 淨係 "only",
# 姐係 for 即係 "that is"), and those the transcripts write for the selected spelling (aw30's audit, 2026-11-24:
# 翻 for 返 "back" 26 times, 咁 "so" for 噉 "like this" 19, as the recogniser writes both; 野 for 嘢 "thing", 黎 for 嚟
# "come"). Words first, then characters. Equal only when they sound alike too (compare.py): 只 and 隻 stay apart.
_SPELT_WORDS = {"宜家": "而家", "唔駛": "唔使", "姐係": "即係", "啫係": "即係", "唧係": "即係", "剩係": "淨係",
                "傾計": "傾偈", "爹地": "爹哋", "爹啲": "爹哋", "唔只": "唔止", "唔單只": "唔單止", "惟有": "唯有",
                "衹係": "只係"}
_SPELT = str.maketrans("俾攪癐喐証㩒翻咁野黎", "畀搞攰郁證撳返噉嘢嚟")
# Sounds a voice makes: the conventions' interjections (README "Interjections": 哎 唉 吔 喲 唓 欸 誒 嘿 唏 哼 耶 咦 呣 嗯 喔
# 哦 噯 噢 𭉝 嗚 嘩), but 喂 "hey", which the conventions always write, and 呢, 嗱 and 哇, which are particles too. In
# four transcripts (Another World 600-2400 s and 760-1060 s, The Last Dance 550-850 s and 2153-2453 s), the words of
# these: 嗯 37, 誒 8, 唉 6, 哦 5, 咦 4, 哎 3; no other.
_CRIES = frozenset("哎唉吔喲唓欸誒嘿唏哼耶咦呣嗯喔哦噯噢𭉝嗚嘩")
# Sounds at a clause's start, or after a sound, and particles where they close one (啊！快啲走 "ah! go quickly", 哎|呀
# "ouch", 啊！啊啊啊！ a scream; 係啊 "yes"; 吓？ "huh?"; 嗱，"look,"). In those transcripts 啊 alone or opening a
# clause 32 times (27 of them in Another World 600-2400 s, screams, gasps or a questioning "ah?" as read), 哇 4,
# 嗱 2.
_CRIES_OR_PARTICLES = frozenset("啊呀吖哇嗱吓")
# A transcript's line of these alone, its marks aside, is sounds a voice makes (cry): _CRIES, 啊 呀 哇 (cries where
# nothing else is said), 呃 "uh" and 哈 "ha", which Qwen writes for a stammer and a laugh. Not 嗱 "here, look", 吓
# "huh?" nor 吖, particles more than cries, nor 喂 "hey", a call the human subtitles write as a line of its own (3 of
# their 12 lines of sounds in Another World). In that film's transcript (2026-11-24), 132 of its 1,251 lines are of
# these alone, 115 with no line of the translation over them: 嗯 alone 58, 啊 alone 35, the rest repeated or mixed
# (嗯。啊。呃。嗯, 哎哎哎！哈！, 啊哦啊). _CRIES alone would take 65 of the 115, without 啊 哇 哈. A wider set takes no
# more there: no line is 喂, 吓 or 唔 "not" alone, and the one of 嗱 alone has a line of the translation over it.
_CRIED = _CRIES | frozenset("啊呀哇呃哈")
# A line of these, one to a clause, is a call, kept as 喂 is (嘿！ "hey!", 嘿，嘿。 "hey, hey.", 哎！ "hey!", "yes?",
# 誒？ "eh?"): of Another World's 115, 2 (哎！, 嘿。). Doubled in a clause they are laughter or sighs (嘿嘿 "heh heh",
# 哎哎哎), and with other sounds (哎哎哎！哈！) sounds.
_CALLS = frozenset("嘿欸诶誒哎")
_LATIN_CRY = re.compile(r"o+h+|a+h+|u+h+|u+m+|h+m+|m{2,}|e+h+|h+u+h+|(?:ha){2,}")  # Oh (a transcript's), hmm, haha
# The sentence-final particles of CantoCaptions' table (_TABLE) by their syllable without its tone: a recogniser
# writes no tone, so 喇 laa3 and 啦 laa1 are one particle written for another tone.
_PARTICLE_SYLLABLES = {
    "aa": "吖嗄啊呀咓𠻺", "aak": "𡅅", "baa": "罷", "bo": "噃", "gaa": "𠺢𠿪㗎嘎㗇噶", "gaak": "𠺝", "ge": "𠸏嘅",
    "gwaa": "啩", "haa": "吓下", "he": "嚱", "ho": "嗬", "laa": "啦𠸎喇嗱嚹", "laak": "嘞", "le": "呢咧哩",
    "lo": "囖咯囉", "lok": "嚛", "lu": "嚕", "maa": "嘛嗎", "me": "咩", "tim": "𠻹", "waa": "哇", "wo": "喎啝𡁜",
    "zaa": "吒咋喳𠾵咤", "ze": "啫", "zek": "唧"}
_SYLLABLE = {c: s for s, chars in _PARTICLE_SYLLABLES.items() for c in chars}
if set(_SYLLABLE) != _TABLE:
    raise ValueError("_PARTICLE_SYLLABLES must name each character of _TABLE once")

# A sentence particle written in an English gloss as a romanised syllable ("We made a promise, gaa maa": gloss.py's
# particle check, `romanised`): spellings that are no English word or interjection, from the tokens of every saved
# English gloss of Cantonese lines (2026-11-24, 4,046 distinct lines; work/another-world-cc/fix2/t3/unamb.out, scratch
# that may not last), each at a clause's end where its line had that particle / another particle / none: aa 45/2/0,
# ga 21/3/0, gaa 18/0/0, laa 12/0/0, wo 4/0/0, ge 3/0/0, zaa 2/0/0, maa 2/0/0, zek 2/0/0, je 2/0/0, lok 0/2/0, gwa and
# gwaa 0/1/0, wor 1/0/0 (and ze, gaak and laak, the table's other such syllables, unseen); in 26,838 English glosses
# of Japanese, Mandarin, Korean, Russian, Hebrew and other lines, none of them anywhere. English words or sounds a
# good gloss may end a clause with are counted only for their own particle, set off (_SET_OFF: ah, ha, la, lo, wa,
# ja, meh), or left to the prompt: a, aah, heh, me, ne, na, naa, nah, waa, wah, gah, haa, ho, hoh, le, ba, bo, tim.
# Spelt with a tone digit, as the model did a whole batch once ("zaa3 maa3"), any syllable of the table is one.
_ROMANISED = frozenset({"aa", "ga", "gaa", "laa", "zaa", "maa", "wo", "wor", "ge", "gwa", "gwaa", "lok", "zek", "je",
                        "ze", "gaak", "laak"})
_TONED = re.compile(f"(?:{'|'.join(sorted(_PARTICLE_SYLLABLES, key=len, reverse=True))})[1-6]")
_TOKEN_IN_GLOSS = re.compile(r"[A-Za-z]+[0-9]?")


def _particles(text: str) -> tuple[set[str], set[str]]:
    """The characters of the table a line has as sentence particles, each closing a clause (the line's end, a mark or
    another particle after it) after a word, and those it has as cries, after nothing but marks and cries (啊！啊啊！ a
    scream, 嗱，"look,", 吓？ "huh?" alone)."""
    said, cried = set(), set()
    for i, c in enumerate(text):
        if c not in _TABLE:
            continue
        after = text[i + 1:i + 2]
        if after and not (after in _CLAUSE_END or after in _TABLE - {"下", "罷"}):
            continue
        if after == c and text[i + 2:i + 3] and not (text[i + 2] in _CLAUSE_END or text[i + 2] in _TABLE):
            continue  # doubled inside a word: 啦啦隊 "cheerleaders"
        j = i - 1
        while j >= 0 and text[j] in _TABLE:
            j -= 1
        (said if j >= 0 and text[j].isalnum() and text[j] not in _CRIES else cried).add(c)
    return said, cried


def _romanisations(syllable: str) -> set[str]:
    """How a romanised particle of this toneless syllable is written in an English gloss: as it is, aa as a (laa la),
    z as j (zaa ja), and a final vowel with h or r after it (me meh, lo lor, a ah)."""
    out = {syllable, syllable.replace("aa", "a")}
    out |= {"j" + s[1:] for s in out if s.startswith("z")}
    return out | {s + end for s in out if s[-1] in "aeiou" for end in "hr"}


# The spellings English has as words or sounds, counted only for their own particle (romanised, the second tier): each
# with the particles of the table it spells (_romanisations), but 下 and 罷, which are words too (等一下 "wait a moment").
_SET_OFF = {w: frozenset(c for c in _TABLE - {"下", "罷"} if w in _romanisations(_SYLLABLE[c]))
            for w in ("ah", "ha", "hah", "la", "lo", "lor", "wa", "ja", "meh")}
# Sounds a gloss writes for a cry, drawn out or not, after which one of those is the cry repeated ("Oh, ah, ah.",
# "Ahh, ah, ah...", "Nn ah!")
_SOUNDS = frozenset({"er", "wow", "whoa", "hey", "oi", "aiya", "aiyah", "aiyo"})
_SOUND = re.compile(r"a+h*|o+h*|u+h+|u+m+|e+h+|h*m+|n+|ny+a+h*|(?:h+[aeo]+)+h*|w+a+h*|a+i+|h+u+h+")


def romanised(source: str, gloss: str) -> list[str]:
    """The tokens of an English gloss line that write a Cantonese sentence particle as a romanised syllable, where its
    source line has a particle (_particles), in two tiers:
    - a syllable of the table with a tone digit (gaa3), anywhere; or one of _ROMANISED in lower case at a clause's
      end (before a mark, a turn's dash or the line's end), never the first word of the line, a turn or a sentence,
      for any particle of the line, as the model also wrote 𠸏 as "gwa" and 咯 as "lok". So "Gaa, ..." and a name
      (Ah Gaa) are not.
    - a spelling English has as a word or sound (_SET_OFF: ah, ha, la, lo, wa, ja...) only where the line has that
      same particle after a word and none of its sound as a cry (走啊！啊！), the token in lower case, closing a clause
      of the gloss, set off by a comma ("Wait for me, ah") or right after a name called, closing the line or its turn
      ("Kenji ah"), never first, nor after a sound ("Oh, ah, ah."). "Mm, Kenji la. Ai," (a name, mid-line) is not."""
    said, cried = _particles(source)
    if not said:
        return []
    out = []
    tokens = list(_TOKEN_IN_GLOSS.finditer(gloss))
    for k, m in enumerate(tokens):
        word = m.group()
        last = tokens[k - 1].group().lower() if k else None
        following = tokens[k + 1].group() if k + 1 < len(tokens) else None
        before, after = gloss[:m.start()].rstrip(), gloss[m.end():].lstrip()
        # a mark or the line's end after it; an apostrophe only with no letter after it (the aa’s sound)
        end = (not after or after[0] in ",.?!…;:)\"”~" or (after[0] in "’'" and not after[1:2].isalpha())
               or (after[0] in "-–—" and not after[1:2].isalnum()))
        if _TONED.fullmatch(word):  # in lower case, closing a clause or before another ("gaa3 laa3"): not LO3, Bo3
            if end or following is not None and _TONED.fullmatch(following) and gloss[m.end():tokens[k + 1].start()].isspace():
                out.append(word)
            continue
        if word not in _ROMANISED and word not in _SET_OFF:
            continue
        first = not re.search(r"[A-Za-z0-9]", before) or before[-1] in "-–—!?" or (before[-1] == "." and before[-2:] != "..")
        if not end or first:
            continue
        if word in _ROMANISED:
            out.append(word)
            continue
        own = _SET_OFF[word]
        if not own & said or own & cried or last in _SOUNDS or _SOUND.fullmatch(last or ""):
            continue
        if word in (last, (following or "").lower()):  # a sound repeated: singing, laughing ("la, la, la", "ha, ha")
            continue
        rest = after.lstrip(",.?!…;:)\"”’'~ ")
        called = (before[-1:].isalpha() and last is not None and last != "i" and gloss[:m.start()].endswith(" ")
                  and re.search(r"(?:^|[^A-Za-z])[A-Z][a-z]*\s*$", before) and (not rest or rest[0] in "-–—"))
        if before.endswith(",") or called:
            out.append(word)
    return out


def _bench_written(core: str) -> str:
    """A word's written form as the bench compares it: full width as half, Latin in lower case, its marks taken out,
    the conventions' character variants as the selected form (_VARIANTS)."""
    return re.sub(r"[\W_]", "", core.translate(zh._WIDE).lower()).translate(_VARIANTS)


def _one_spelling(written: str) -> str:
    """A written form with each word spelt two ways as the one spelling (_SPELT_WORDS, _SPELT)."""
    return _SPELT_WORDS.get(written, written).translate(_SPELT)


def compare_words(text: str, words: list[dict]) -> list[dict]:
    """A line's words (src_aligned.json's, in order) as the source bench compares them (debug/compare.py), each
    {"sound", "written", "loose", "lemma", "vocal", "stem"}:

    - written: _bench_written of its core (説 and 說 one form).
    - vocal: a sound a voice makes: a word of _CRIES alone (嗯, 唉, 哎呀), a word of _CRIES_OR_PARTICLES where it opens a
      clause or follows a sound (啊！ a scream), or a Latin cry (Oh). Its sound, loose and lemma are its own characters,
      so 嗯 and 唉 are two sounds, not one written two ways.
    - Otherwise a word that closes a clause (before a mark, the line's end or a word of particles alone) is told
      apart from the sentence-final particles at its end (_TABLE: 走啦 "go, then" is 走 and 啦): its sound is the
      toneless Jyutping of the rest (its `above`, the reading its line gave it; read alone, compare_key, where it has
      none or is spelt otherwise: 剩係 as 淨係 zing hai) and the particles' characters, so 喇 and 啦 are two sounds;
      loose has the particles' syllables without tone (laa for both); lemma names the rest's characters in simplified
      form (隻 and 只 alike, 返 for 翻, 畀 for 俾: _one_spelling) and the particles' syllables; stem is (sound, lemma)
      of the rest alone, empty for a particle alone.

    So two words alike in sound are the same word in another script or spelling only where their lemmas agree (返 and
    翻, 畀 and 俾, 飯 and 饭), else a homophone (牙 "tooth" and 芽 "sprout"); a particle written for another tone is a
    spelling (喇 啦, 吖 啊); and a pair that differs only in its particles is noted so (compare.py's "particle")."""
    out, at, cuts = [], 0, []
    cores = [w.get("core") or w.get("surface") or "" for w in words]
    for core in cores:
        found = text.find(core, at) if core else -1
        cuts.append(found)
        if found >= 0:
            at = found + len(core)
    written = [_bench_written(c) for c in cores]
    closes = [False] * len(words)  # before a mark or the line's end, or before particles alone that close it
    for k in range(len(words) - 1, -1, -1):
        end = cuts[k] + len(cores[k])
        after = text[end:end + 1] if cuts[k] >= 0 else ""
        closes[k] = cuts[k] >= 0 and not re.match(r"\w", after) or k + 1 < len(words) and closes[k + 1] and \
            cuts[k + 1] == end and bool(written[k + 1]) and all(c in _SYLLABLE for c in written[k + 1])
    for k, (w, core, x) in enumerate(zip(words, cores, written)):
        found = cuts[k]
        opens = (found < 0 and not out) or found == 0 or (found > 0 and not re.match(r"\w", text[found - 1]))
        cry = bool(x) and (all(c in _CRIES or c in _CRIES_OR_PARTICLES for c in x) and any(c in _CRIES for c in x)
                           or bool(_LATIN_CRY.fullmatch(x)))
        if bool(x) and not cry and all(c in _CRIES_OR_PARTICLES for c in x):
            cry = opens or bool(out) and out[-1]["vocal"] and found == cuts[k - 1] + len(cores[k - 1])
        if cry:
            out.append({"sound": x, "written": x, "loose": x, "lemma": tuple(x), "vocal": True, "stem": (x, tuple(x))})
            continue
        n = len(x)
        while closes[k] and n and x[n - 1] in _SYLLABLE:
            n -= 1
        head, tail = x[:n], x[n:]
        spelt = _one_spelling(head)
        said = (w.get("above") or "").split()
        if spelt != head or not said:
            sound = compare_key(spelt)
        elif tail and len(said) == len(x):
            sound = re.sub(r"[^a-z]", "", "".join(said[:n]))
        elif tail:
            sound = compare_key(head)
        else:
            sound = re.sub(r"[^a-z]", "", "".join(said))
        lemma = tuple(han.to_hans(spelt)) if head else ()
        syllables = tuple(_SYLLABLE[c] for c in tail)
        out.append({"sound": sound + tail, "written": x, "loose": sound + "".join(syllables),
                    "lemma": lemma + syllables, "vocal": False, "stem": (sound, lemma)})
    return out


def same_word(a: dict, b: dict) -> bool:
    """Whether two words (or runs of words) of compare_words alike in sound but written differently are one word: the
    same lemma (another script, another spelling of the conventions', or a particle written for another tone). Other
    characters for the same toneless sound are a homophone (牙 and 芽, both ngaa)."""
    return a["lemma"] is not None and a["lemma"] == b["lemma"]


# ---------- names a translation spells (vocab.translation_names) ----------

_RUN = re.compile(_HAN)
_PAIRS = {s for s in yue_names.SURNAMES if len(s) == 2}  # surnames of two characters, matched as one unit (歐陽)


def _units(chars: str) -> list[tuple[int, frozenset[str]]]:
    """The ways `chars` may start: its first character, and a surname of two that starts it, each (length, forms)."""
    units = [(1, yue_names.spellings(chars[0]))]
    if chars[:2] in _PAIRS:
        units.append((2, yue_names.spellings(chars[:2])))
    return units


def _spells(chars: str, key: str) -> bool:
    """Whether `key` (a-z) spells `chars`, each character, or a surname of two, by one of its forms (yue_names)."""
    if not chars:
        return not key
    return any(key.startswith(form) and _spells(chars[n:], key[len(form):])
               for n, forms in _units(chars) for form in forms)


def _spelt(texts: list[str], keys, script: str | None) -> list[tuple[int, int, int, str]]:
    """spelt, of lines written in `script`, each read through its analysis copy (_analysis) as tokenize reads it."""
    heads: dict[str, list[str]] = {}  # a first syllable's form: the keys that start with it
    for key in keys:
        for n in range(1, len(key) + 1):
            heads.setdefault(key[:n], []).append(key)
    found = set()
    for i, text in enumerate(texts):
        for run in _RUN.finditer(_analysis(text, script)):
            chars, at = run.group(), run.start()
            for k in range(len(chars) - 1):
                for m, forms in _units(chars[k:]):
                    for form in forms:
                        for key in heads.get(form, ()):
                            for n in (2, 3, 4):
                                if m <= n and k + n <= len(chars) and _spells(chars[k + m:k + n], key[len(form):]):
                                    found.add((i, at + k, at + k + n, key))
    return sorted(found)


def spelt(texts: list[str], keys) -> list[tuple[int, int, int, str]]:
    """Where lines of a film write what its translation spells: (line, start, end, key) for each run of 2 to 4 Han
    characters in a line of `texts` that a key spells, each character by one of its forms (yue_names.spellings: its
    usual Jyutping reading without its tone, or as Hong Kong spells it in a name), and a surname of two (歐陽 Au-Yeung, 司徒
    Szeto) by its own spelling. keys: a-z, each a word the translation writes with a capital, or two or three of them
    in a row joined, hyphens dropped ("kwokchibun": "Kwok Chi-bun"; vocab.spellings). As zh.spelt, with Hong Kong's
    spellings for pinyin's. The places are the line's own."""
    return _spelt(texts, keys, None)


# ---------- names a Chinese translation writes (vocab.as_translated, heard_as) ----------
# What a recogniser may hear as one sound, measured on Another World 10:00-40:00 (2026-11-24, work/another-world-cc/p5 in that round:
# our transcript against CantoCaptions' human Cantonese text and their standard-Chinese subtitles): of the 67 places the
# film's 24 names and terms were written otherwise, 18 were the name's syllables without tones (鬼之牙 for 鬼之芽, 11
# times), 1 more with n and l one (獵耳國 for 涅爾國, lip6 and nip6), and 4 more with codas by manner (劍翅 for 健次,
# gim3 and gin6, twice; 列爾國, lit6 and nip6; 姜生 for 姜山, saang1 and saan1); the codas were chosen after seeing them.
_ONSETS = ("gw", "kw", "ng", "b", "p", "m", "f", "d", "t", "n", "l", "g", "k", "h", "w", "z", "c", "s", "j")
_ONSET_HEARD = {"n": "l", "ng": ""}
_NASAL_ALONE = frozenset({"m", "ng", "hm", "hng"})


def _heard(reading: str) -> str:
    """A Jyutping syllable as sounds hears it: no tone, n as l, ng as no initial, -m and -ng as -n, -p and -k as -t."""
    s = re.sub(r"[^a-z]", "", reading)
    if s in _NASAL_ALONE:
        return s
    onset = next((o for o in _ONSETS if s.startswith(o) and len(s) > len(o)), "")
    rime = re.sub(r"[pk]$", "t", re.sub(r"(?:ng|m)$", "n", s[len(onset):]))
    return _ONSET_HEARD.get(onset, onset) + rime


def _sounds(text: str, script: str | None) -> list[str]:
    a = _analysis(text, script)
    return [_heard(r) if r and " " not in r else "" for r in jyutping(a)]


def sounds(text: str) -> list[str]:
    """One sound for each character of `text`, as a recogniser may hear it, read in its line as tokenize reads it
    (jyutping): its Jyutping without the tone, n and l one, ng and no initial one, and the coda by its manner alone (-m,
    -n and -ng one; -p, -t and -k one); "" for a character with no reading (a mark, a Latin letter, a digit). Two
    stretches that give the same sounds may be one name heard two ways: 鬼之牙 "ghost's fang" and 鬼之芽 "ghost's
    sprout" (gwai2 zi1 ngaa4 both), 獵耳國 and 涅爾國 (lip6, nip6), 劍翅 and 健次 (gim3, gin6). The vowel stays: 生 saang1
    and 山 saan1 are one, 新 san1 another."""
    return _sounds(text, None)


# ---------- a film's own words (vocab.py) ----------
# PyCantonese cuts each stretch of Han characters by its words, and glues what it can't match into words that don't
# exist: on E8's film-like lines it guessed 162 places, mostly a particle or function word glued to its neighbour
# (機嚟, 走啦, 收個), and it cuts a confident word beside a guess wrongly (佢係咪的士司|機嚟|㗎 "is he a taxi driver?",
# 司機 "driver" broken). Names it doesn't know it cuts or glues (李|嘉誠, 同梁振英都). vocab.film asks the model about
# each guess alone, and the film's words are then: names wherever they stand, each guess as its verdict says, and a
# surname standing alone before its given name. A confident cut beside a guess stays (司|機|嚟 with 機嚟 cut); a cut
# between two guesses each cut in parts may not (正仆|街嚟㗎 "real bastards": 正|仆街|嚟|㗎, _across).

_PROPER = ("nr", "ns", "nt", "nz", "xnr", "xnt", "xnz")  # HKCanCor's tags for people, places, groups and other names


@functools.cache
def _hkcancor() -> tuple[frozenset[str], frozenset[str], Counter]:
    """HKCanCor's words, those of them it tags as a name (_PROPER), and how often each character is a word alone."""
    import pycantonese
    tokens = pycantonese.hkcancor().tokens()
    return (frozenset(t.word for t in tokens if t.word), frozenset(t.word for t in tokens if t.pos in _PROPER),
            Counter(t.word for t in tokens if len(t.word) == 1))


@functools.cache
def _measure_words() -> frozenset[str]:
    """The characters HKCanCor, as a word alone, tags most often a measure word (its tag q; a tie goes to the tag that
    sorts first, so the set is the same in every process): 間, 個 "(measure word)", 啲 "some" (806 of 1,344), not 下 "a
    bit" (u, 362 of 393)."""
    import pycantonese
    tags: dict[str, Counter] = {}
    for t in pycantonese.hkcancor().tokens():
        if t.word and len(t.word) == 1:
            tags.setdefault(t.word, Counter())[t.pos] += 1
    return frozenset(w for w, c in tags.items() if min(c.items(), key=lambda kv: (-kv[1], kv[0]))[0] == "q")


@functools.cache
def _lexicon() -> frozenset[str]:
    """What PyCantonese knows as words: the keys of its characters-to-Jyutping table (rime-cantonese's) and HKCanCor's
    words, as E8 counted them (scripts/lexicon.py: 123,834)."""
    from pycantonese.data.rime_cantonese import CHARS_TO_JYUTPING
    return frozenset(CHARS_TO_JYUTPING) | _hkcancor()[0]


def _proper() -> frozenset[str]:
    """HKCanCor's words tagged as names (_PROPER): 香港 "Hong Kong", 中環 "Central"."""
    return _hkcancor()[1]


def _nameable(word: str, script: str | None) -> bool:
    a = _analysis(word, script)
    return 2 <= len(a) <= 4 and _RUN.fullmatch(a) is not None and (a not in _hkcancor()[0] or a in _proper())


def nameable(word: str) -> bool:
    """Whether a string a film's lines write can be a name the splitter must be told: 2 to 4 Han characters and no word
    of HKCanCor's unless it is a name there (李嘉誠 "Li Ka-shing", a key of the characters' table; 香港 "Hong Kong";
    not 大家 "everyone"). Not E8's rule, no word of the lexicon at all: the table has many real names (李嘉誠, 梁振英),
    which PyCantonese still cuts (李|嘉誠)."""
    return _nameable(word, None)


def _lexical(word: str, script: str | None) -> bool:
    return _analysis(word, script) in _lexicon()


def lexical(word: str) -> bool:
    """Whether a string is a word the splitter knows (_lexicon), names among them: 零售 "retail", a key of
    rime-cantonese's table though no word of HKCanCor's (so nameable), and 驪山 "Mount Li"."""
    return _lexical(word, None)


def _forms(names, script: str | None) -> list[tuple[str, str]]:
    """Each name as the lines write it and as their analysis copy has it, longest first, then by the string: an order
    fixed by the names alone (a set's order changes from one process to the next)."""
    return sorted({(n, _analysis(n, script)) for n in names if n}, key=lambda f: (-len(f[0]), f))


def _named(text: str, a: str, start: int, end: int, forms) -> list[list]:
    """The words of the stretch a[start:end] of `a` (`text`'s analysis copy): PyCantonese's, with each of the film's
    names (forms: _forms) a word wherever a line writes it, [start, end, whether it is a name] each.

    The longest name first, then, among names as long, the leftmost (志斌|哥 "Chi-bun, brother" with 志斌 and 斌哥
    "Brother Bun" both names: a reader meets 志斌 first); never over a name already placed, and never where it would
    cut inside a word of PyCantonese's that is a lexicon word of 2 characters or more (大家|明白 "everyone understands"
    keeps the name 家明 out). Fixed by the line and the names, whatever order they come in. A word PyCantonese guessed
    is cut at the name's edges (郭文|玥嗎 with 郭文玥: 郭文玥|嗎). Positions, not a search for each word in the line:
    E8's `with_names` searched, and gave the words back unchanged where one wasn't found.

    A blind spot, known and left (2026-11-24, a review's made-up lines with Another World's terms 人鬼 "human-ghost"
    and 靈守 "spirit guardian", which a Chinese translation's quotes now make names): only PyCantonese's own cut guards
    a word, so a name is forced where its characters stand as other words. 呢個人鬼咁衰 "this person is damn nasty",
    which PyCantonese cuts 呢|個|人|鬼|咁|衰, gives 人鬼|咁 where 人 "person" and 鬼咁 "damn" are meant; 心靈守護
    "guardian of the soul", one guess, gives 心|靈守|護. Guarding every lexicon word across a name's edge would also
    keep out 變成|人鬼 "become a human-ghost" (成人 "adult" is a lexicon word), so there is no cheap general fix."""
    bounds, k = [start], start
    for word in _segment(text, a, start, end):
        k += len(word)
        bounds.append(k)
    lexical = [(s, e) for s, e in zip(bounds, bounds[1:]) if e - s > 1 and a[s:e] in _lexicon()]
    taken, places = set(), []
    for n in sorted({len(form[0]) for form in forms}, reverse=True):
        found = sorted((s, form) for form in forms if len(form[0]) == n for s in range(start, end - n + 1)
                       if text[s:s + n] in form or a[s:s + n] in form)
        for s, _ in found:
            if (not taken.intersection(range(s, s + n))
                    and not any(ws < s < we or ws < s + n < we for ws, we in lexical)):
                taken.update(range(s, s + n))
                places.append((s, s + n))
    cuts = set(bounds)
    for s, e in places:
        cuts = (cuts - set(range(s + 1, e))) | {s, e}
    cuts = sorted(cuts)
    return [[s, e, (s, e) in places] for s, e in zip(cuts, cuts[1:])]


def _is_guess(a: str, word: list) -> bool:
    """Whether a word of _named's is one PyCantonese guessed: 2 characters or more, no name, no lexicon word."""
    s, e, name = word
    return e - s > 1 and not name and a[s:e] not in _lexicon()


def _guessed(text: str, names, script: str | None) -> list[str]:
    a, forms, out = _analysis(text, script), _forms(names, script), []
    for m in _TOKEN.finditer(a):
        if m.lastgroup == "han":
            out += [text[w[0]:w[1]] for w in _named(text, a, m.start(), m.end(), forms) if _is_guess(a, w)]
    return out


def guessed(text: str, names=()) -> list[str]:
    """The words of `text` PyCantonese guessed (in no lexicon: _lexicon), as the line writes them, once the film's
    `names` are words: what vocab.py asks the model about, as zh.guessed. 佢係咪的士司機嚟㗎 "is he a taxi driver?"
    gives 機嚟."""
    return _guessed(text, names, None)


# A guessed word nobody judged is cut when the commoner of its first and last characters is a word alone in HKCanCor
# more often than this. Tuned on the set it is reported on, E8's 199 settled film-like lines (Tatoeba: written lines,
# not transcripts; work/chinese-varieties-4b/glued): of the 179 places guessed there, 102 glue words together (a firm
# boundary of the reference inside) and 64 are words. At 28, 89 glues are cut and 25 words kept (114 of 166 right, the
# best, as at 16: 92 and 22, which cuts 2 more words where the reference keeps them whole). It is a weak sign: 13 to 30
# all give 112 to 114. On UD's 80 lines, which did not choose it, 32 of 42 glues are cut and 3 of 7 words kept (35 of
# 49; 16 to 28 the same), and cutting every guess would do better there: 42 of 49 (UD's guesses are nearly all glues).
# HKCanCor writes some particles otherwise than films do (來 for 嚟, 喇 for 啦, 𡃉 for 㗎), so those are rare there:
# 機嚟 is cut by 機 (65), 走啦 by 走 (70), 無辜㗎 by 㗎 (56). In the real step, with each guess asked about alone, the
# rule decided 7 to 13 of the 156 guesses on the film-like lines (two askings): the model's verdict decides the rest.
GLUED = 28


def _cut(a: str, own) -> list[int]:
    """`a` by forward maximum matching over the lexicon and the film's names (`own`): the longest word of up to 4
    characters at each place, one character where none is."""
    lengths, at = [], 0
    while at < len(a):
        n = next((n for n in (4, 3, 2) if at + n <= len(a) and (a[at:at + n] in _lexicon() or a[at:at + n] in own)), 1)
        lengths.append(n)
        at += n
    return lengths


def _unglue(a: str, own, sure: bool = False) -> tuple[list[int], int]:
    """unglued, of a word in analysis form: the lengths of its parts, and the number."""
    alone = _hkcancor()[2]
    edge = max(alone[a[0]], alone[a[-1]])
    return (_cut(a, own) if sure or edge > GLUED else [len(a)]), edge


def _at(word: str, lengths) -> list[str]:
    parts, at = [], 0
    for n in lengths:
        parts.append(word[at:at + n])
        at += n
    return parts


def _unglued(word: str, names, sure: bool, script: str | None) -> tuple[list[str], int]:
    lengths, edge = _unglue(_analysis(word, script), {f for form in _forms(names, script) for f in form}, sure)
    return _at(word, lengths), edge


def unglued(word: str, names=(), sure: bool = False) -> tuple[list[str], int]:
    """What becomes of a guessed word nobody judged, and the number it was decided on: how often HKCanCor has the
    commoner of its first and last characters as a word alone. Over GLUED, the word is taken for neighbours glued
    together and cut by forward maximum matching over the lexicon and the film's `names` (機嚟 as 機|嚟, 無辜㗎 as
    無辜|㗎); otherwise it stays whole. sure: it is known not to be one word, and is cut whatever the number."""
    return _unglued(word, names, sure, None)


def _across(a: str, lo: int, at: int, hi: int) -> bool:
    """Whether a[lo:at], the last part of one guess known not to be a word, and a[at:hi], the first part of the next,
    are one word: together exactly a word of the lexicon, the rarer of the two characters either side of `at` a word
    alone in HKCanCor at most GLUED times (仆 of 仆街 "bastard": once; not 下 of 下人 "servant", 393, where 逗下|人 is
    "tease someone a bit"), and its first character no measure word (_measure_words: 間|房 "a room" stays apart).
    Whole parts only, one each side, and no part is cut again: 圓|規畫 "circle | plan" stays so, and 候|選 and 人
    can give 候選|人 but never 候選人 "candidate". HKCanCor tags 日 "day", 年 "year", 家 "home", 樓 "floor" and 部
    "part" alone mostly as measure words too, so no word starting with one is joined: the rule errs toward leaving
    parts apart. Both conditions were chosen after seeing the two wrong joins (間房, 下人) on the texts measured."""
    alone = _hkcancor()[2]
    return (a[lo:hi] in _lexicon() and min(alone[a[at - 1]], alone[a[at]]) <= GLUED
            and a[lo] not in _measure_words())


def _film_cut(text: str, a: str, start: int, end: int, forms, own, verdicts: dict) -> list[str]:
    """A film's words of the stretch a[start:end] (knowing): _named's, each guess as its verdict says, a word across
    two guesses side by side that are each known not to be one word (_across), then a surname joined to its given
    name."""
    words = _named(text, a, start, end, forms)
    cuts = {s for s, _, _ in words} | {end}
    whole = set()  # the places of 2-character guesses kept whole by a verdict
    split = []  # the guesses cut in parts, by a verdict or the free rule: (start, end, where each part starts)
    for word in words:
        if not _is_guess(a, word):
            continue
        s, e, _ = word
        parts = verdicts.get(text[s:e])  # a verdict only if its parts spell the guess as written, as zh.knowing's
        lengths = [len(p) for p in parts] if isinstance(parts, list) and parts and all(
            isinstance(p, str) and p for p in parts) and "".join(parts) == text[s:e] else None
        if not lengths:
            lengths = _unglue(a[s:e], own)[0]
        elif lengths == [2]:
            whole.add((s, e))
        parts = [s + sum(lengths[:k]) for k in range(len(lengths))]
        cuts |= set(parts)
        if len(parts) > 1:
            split.append((s, e, parts))
    for (_, at, before), (s, _, after) in zip(split, split[1:]):
        if at == s and _across(a, before[-1], at, after[1]):
            cuts.discard(at)
    cuts = sorted(cuts)
    names = {(s, e) for s, e, name in words if name}
    out = []
    for s, e in zip(cuts, cuts[1:]):
        if (out and e - s == 2 and ((s, e) in names or (s, e) in whole) and (out[-1][0], s) not in names
                and (a[out[-1][0]:s] in yue_names.SURNAMES or text[out[-1][0]:s] in yue_names.SURNAMES)
                and e - out[-1][0] <= 4):
            out[-1][1] = e  # 陳|大文 "Chan Tai-man" as one word
        else:
            out.append([s, e])
    return [a[s:e] for s, e in out]


def _knowing(names: dict, words: dict | None, script: str | None, table: bool = False):
    forms = _forms(names, script)
    own = {f for form in forms for f in form}
    verdicts = dict(words or {})
    return lambda text: _words(text, script, lambda text, a, start, end: _film_cut(
        text, a, start, end, forms, own, verdicts), table)[0]


def knowing(names: dict, words: dict | None = None):
    """`tokenize` for a film whose own words are known (vocab.py), with its readings and letters (Word.roman) as
    tokenize gives them. Each stretch of Han characters is PyCantonese's words, with, in order:

    names: each a word wherever it stands, the longest first, except where it would cut inside a lexicon word of
    PyCantonese's (_named). Their spellings are not read: a name's reading is its characters' (Mandarin follows the
    spelling, zh.knowing).
    words: the words guessed (guessed), each with its parts: itself when it is one word, else what it is cut into,
    at every place it stands (機嚟 as 機|嚟). No verdict changes a word beside its guess: 司 of 司|機嚟 "driver" and a
    particle stays as PyCantonese cut it. A guess not in `words`, or whose parts don't spell it, goes by unglued.
    Where two guesses stand side by side and each is cut in parts (by its verdict or unglued), the last part of the
    one and the first of the next are one word where together they are a lexicon word (_across: 正|仆 and 街|嚟|㗎 as
    正|仆街|嚟|㗎 "real bastards"); no part is cut again, and a guess kept whole is a wall.
    Then a surname (yue_names.SURNAMES) standing alone just before a name of 2 characters, or a guess of 2 its verdict
    kept whole, is one word with it (陳|大文 "Chan Tai-man" to 陳大文), never over 4 characters. Numbers and Latin
    words are cut as tokenize cuts them."""
    return _knowing(names, words, None)


# The words of grammar that play several roles, each with the roles a gloss of it chooses between (Lang.noted): the
# sentence-final particles the word glosses' model labelled only "mood" or "particle" whichever they were, 嘅, which it
# labelled five ways in one clip, and 嚟 closing "it is a ...", which it glossed "come" (measured 2026-11-24 on two
# clips of The Last Dance: docs/language-support.md; 畀 "give, let, by" had a note tried and dropped, its glosses as
# right without). Each role is the gloss to write, a dash, and when the word plays it; a gloss in square brackets is a
# label. A role is one use of the word, written from the model's own knowledge of how the reference grammars of
# Cantonese account for the particles and from CantoCaptions' guide to how they differ (github.com/notHulK11/
# CantoCaptions, standards/particle-usage, read 2026-11-24; no text of it is used); no printed grammar was consulted
# and no fluent speaker checked them. Every role is a label, so a translation language without the notes written is
# told them too (wordgloss._labels). A particle that has a meaning of its own in its line (嚟 "come") is glossed with
# it, as the notes' preamble tells the model; 呢 "this" and a particle's character inside an ordinary word the
# tokenizer splits (喇|叭 "horn") have no note at all (_plain). Keyed as Hong Kong writes the words.
# A transcript's particles come from a recogniser that writes no tone: 啊 for aa1, aa3 and aa4, 啦 for laa1 and laa3.
# So each role is told by the line around it, not by the tone, and a particle's note covers the uses of the spellings
# written for it (_SPELLINGS: 啦 has 喇's, and 喇 is told the same note).
# docs/word-gloss-notes.md says how a note is written, and what must be done in the other languages when one changes.
_NOTES = {
    "嘅": "[possessive] — with a noun straight after it, after a noun or pronoun that owns that noun (我嘅書, "
          "佢嘅車); [modifier] — with a noun straight after it, after an adjective, an amount, a phrase or a "
          "clause that describes that noun (好靚嘅衫, 我買嘅嘢, 落雨嘅時候); [nominalizer] — with no noun after it, standing "
          "for the thing or person meant, which could be named after it (呢本係我嘅, 紅色嘅好睇); [assertion] — with no "
          "noun after it, closing a statement or clause or before a particle, after a verb, an adjective or a "
          "pronoun, for how things are (佢唔會走嘅, 係我揀嘅喎, 好難搵嘅啫)",
    "㗎": "[assertion] — closing a statement of a fact the speaker stresses or explains, alone or before 啦, 喎 "
          "or 嘛 (呢度好貴㗎, 佢唔食辣㗎); [question] — closing a question (點解㗎, 你係咪老師㗎, 邊個講㗎)",
    "啊": "[question] — closing a question, with a question word or without (你去邊啊, 幾時返啊, 你唔記得啊); [exclamation] "
          "— closing an exclamation, a protest or an urgent command (好痛啊, 唔好啊, 快啲走啊); [softening] — closing a "
          "calm statement, answer or request, making it less blunt (我今日好忙啊, 係啊, 食多啲啊); [pause] — after a topic, "
          "a name called or a first clause, before the rest of the sentence, which may be in the next line "
          "(阿明啊, 呢件事啊, 如果你唔去啊); [interjection] — alone at the start of a line, a sound of surprise or of "
          "remembering (啊，係你); [obviousness] — before 嘛, as 吖嘛 or 啊嘛, appealing to what the listener should see "
          "(佢係老闆吖嘛, 冇錢啊嘛)",
    "啦": "[new situation] — closing a statement of a change, of something now done or decided, or of a time "
          "come, often with 咗, 而家 or 已經 (我返嚟喇, 食咗飯啦, 夠鐘喇); [suggestion] — closing a request, a suggestion or a "
          "command (一齊去啦, 坐低啦, 唔好嘈啦); [agreement] — after 好 or 得, giving in or saying yes (好啦, 得啦); "
          "[obviousness] — closing a statement the speaker takes as plain or as known, often after 㗎 or with 梗係 "
          "(梗係佢啦, 你知㗎啦)",
    "咯": "[obviousness] — closing a statement of what plainly follows, or of a way out the speaker finds "
          "obvious, often with 咪 or 就 (咪得囉, 噉就算咯, 搭的士囉); [agreement] — after 係 or 好, agreeing (係囉, 好囉); [new "
          "situation] — closing a statement of a change or of something now done (夠鐘咯, 我走咯); [suggestion] — "
          "closing a friendly request or proposal (一齊去食飯咯)",
    "喎": "[reminder] — closing a point the speaker wants the listener to take note of, a warning, an objection "
          "or a correction of what the listener said (小心啲喎, 噉唔得喎, 記得帶遮噃); [surprise] — closing something just "
          "noticed or just remembered that the speaker did not expect (原來係你喎, 好好食喎, 係喎); [hearsay] — only "
          "closing words the line gives as someone else's, often after 話 or 聽講, not the speaker's own view "
          "(佢話唔嚟喎, 聽講好貴喎)",
    "啫": "[only] — closing a statement, not a question, that plays something down, as no more than that (講笑啫, "
          "一陣啫, 少少錢啫); [challenge] — closing a question, often one with 點解 or 咩, that challenges the listener "
          "or makes light of the matter (點解唔早啲講啫, 驚咩啫); [glee] — closing an exclamation of relief or delight "
          "(好彩唧)",
    "嘛": "[obviousness] — closing a statement as plainly so, often a reason the listener should see (佢係老闆嘛, "
          "我講咗㗎嘛); [confirmation] — after 係 or 啱 closing a question, asking the listener to agree (係嘛, 啱嘛)",
    "呢": "[question] — closing a question, often with a question word, or after a person or thing asked about "
          "(點算呢, 你呢, 邊個呢); [pause] — after a topic or a first clause in mid-sentence, before the rest (我呢, 其實呢, "
          "你肯幫手呢)",
    "嚟": "[classifying] — after a noun, before 嘅 or 㗎 closing the sentence, saying what kind of thing or "
          "person something is (佢係醫生嚟嘅, 呢啲係乜嘢嚟㗎)",
}
# The other spellings of a noted word, each with the word whose note it is told: written for the same syllable in
# another tone (喇 laa3 for 啦 laa1, 囉 and 囖 lo1 for 咯 lo3, 呀 aa4 and 吖 aa1 for 啊 aa3, 唧 zek1 for 啫 ze1, 嘎 gaa4
# for 㗎 gaa3), or a particle of the same uses (噃 bo3, 喎 wo3 said with more weight).
_SPELLINGS = {"喇": "啦", "囉": "咯", "囖": "咯", "呀": "啊", "吖": "啊", "唧": "啫", "嘎": "㗎", "噃": "喎"}


# 呢 is "this" (ni1), not the particle (ne1), before a measure word, a number, 呢 itself again (呢呢幾副 "these few")
# or the second half of 呢度 "here", 呢邊 "this side", 呢排 "lately", 呢樣 "this thing", 呢陣 "now", 呢處 "here", which
# the tokenizer may cut off. Read from every 呢 of the two Last Dance excerpts' units and from what HKCanCor's 哩 "this"
# (its spelling of ni1) stands before. Wrong still: 呢 before a noun used as a measure (呢盒嘢 "this box of stuff",
# 呢壇嘢 "this job") gets the note; a particle 呢 before 啲, 一 or 個 (HKCanCor: 18 of its 2,731) gets none.
_NUMERALS = frozenset("一二兩三四五六七八九十百千萬幾半0123456789")
_NEAR = frozenset("度邊排樣陣處")
# Ordinary words with a noted character that the tokenizer splits (PyCantonese 3.x: 喇|叭), found among the lexicon's
# words of two characters holding one: 喇叭 "horn", 喇嘛 "lama", 升呢 "level up", 騎呢 "weird", 咕唧 "squelch", 啫哩
# "jelly", 呢喃 "murmur".
_IN_WORDS = frozenset({"喇叭", "喇嘛", "升呢", "騎呢", "咕唧", "啫哩", "呢喃"})


def _plain(words: list[str], k: int) -> bool:
    """Whether words[k], a noted character, is part of an ordinary word here, and no particle (the comments above)."""
    word = words[k]
    before = words[k - 1][-1:] if k else ""
    after = words[k + 1][:1] if k + 1 < len(words) else ""
    if before + word in _IN_WORDS or word + after in _IN_WORDS:
        return True
    return word == "呢" and after != "" and (after in _measure_words() or after in _NUMERALS or after in "呢哩"
                                             or after in _NEAR)


def _noted(cores: list[str], script: str | None) -> dict[str, str]:
    """noted, of a line written in `script`, each word looked up as its analysis copy has it (_analysis). A 呢 that
    ends the line is the particle."""
    a, words, start = _analysis("".join(cores), script), [], 0
    for core in cores:
        words.append(a[start:start + len(core)])
        start += len(core)
    out = {}
    for k, (core, word) in enumerate(zip(cores, words)):
        if (note := _NOTES.get(_SPELLINGS.get(word, word))) is not None and not _plain(words, k):
            out.setdefault(core, note)
    return out


def noted(cores: list[str]) -> dict[str, str]:
    """The words of a line that have a note (Lang.noted), each as the line writes it with its note: a word's other
    spellings (_SPELLINGS) with the word's own."""
    return _noted(cores, None)


def in_script(script: str, table: bool = False, transcribed: bool = False) -> dict:
    """The module's functions that read text, for text written in `script` (langs.in_script): tokenize, compare_key
    and the film's rules (spelt, sounds, nameable, lexical, guessed, unglued, knowing) and noted, each reading the
    line's analysis copy (_analysis): "Hant" as it is written; "Hans", a supplied simplified source, through a
    same-length traditional copy, the words keeping the characters as written. With `table` (a supplied file that follows
    CantoCaptions' particle table: follows_table, decided once for the film by job.source_table), the words' readings
    give each particle of the table closing a clause the table's reading (jyutping). With `transcribed` (a
    transcript's lines, always traditional), the analysis copy reads 畀 as 俾 (_TRANSCRIPT). ValueError for a
    simplified transcript."""
    if transcribed:
        if script != "Hant":
            raise ValueError(f"a Cantonese transcript is written in Hant, not {script}")
        script = _TRANSCRIPT
    return {"tokenize": lambda text: _words(text, script, table=table)[0],
            "compare_key": lambda text: _key(text, script, table),
            "spelt": lambda texts, keys: _spelt(texts, keys, script),
            "sounds": lambda text: _sounds(text, script),
            "nameable": lambda word: _nameable(word, script),
            "lexical": lambda word: _lexical(word, script),
            "guessed": lambda text, names=(): _guessed(text, names, script),
            "unglued": lambda word, names=(), sure=False: _unglued(word, names, sure, script),
            "knowing": lambda names, words=None: _knowing(names, words, script, table),
            "noted": lambda cores: _noted(cores, script)}


# What a transcript keeps of Qwen3-ASR's answer for a chunk (E1b, scripts/qwen_usable.py `guard`): Qwen sometimes loops
# on a short unit, writes a run in another script, or answers with more than the chunk could hold.
_LOOP = re.compile(r"(.{1,6}?)\1{3,}", re.S)  # G1: a unit of 1 to 6 characters, marks too, 4 or more times in a row
# G2: a run of Thai, Cyrillic, kana, Hangul, Arabic or Devanagari letters and the marks after it (Latin stays: Hong Kong
# speech mixes in English)
_OTHER = re.compile(r"[\u0e00-\u0e7f\u0400-\u04ff\u3040-\u30ff\uac00-\ud7af\u0600-\u06ff\u0900-\u097f]+[\s,.!?，。！？]*")
# G3's tokens: a Latin word, a digit, a Han character
_SAID = re.compile(r"[A-Za-z][A-Za-z']*|\d|[\u3400-\u9fff\U00020000-\U0003ffff々〇]")
MAX_SAID_PER_S = 9.0  # G3: Cantonese dialogue runs at about 4 to 7 syllables a second
# G4 (2026-11-24, work/another-world-cc/p3/c3): a chunk in Mandarin, which Qwen wrote over crying and shouting in Another World where
# Cantonese of other words was said (太恐怖了！奶奶，你別過來！ "so scary! Grandma, don't come here!"): a word only Mandarin
# writes (_MANDARIN) and none only Cantonese writes (_CANTONESE). Mandarin's: 了 closing a clause, 別 "don't", 不
# negating as Mandarin does (不！, 不要, 不是, 離不開), 的, 是, 在, 這, 那, 沒, 們, each outside the words Cantonese writes
# it in too (特別, 不過 "but", 的士 "taxi", 是非, 現在 "now", 沒收), and 來 after a verb of direction (過來 "come over",
# where Cantonese writes 嚟; added after the rest missed 打過來 in the runs measured). Checked on the traditional text;
# the simplified forms are left in as measured.
_MANDARIN = re.compile("|".join((
    r"了(?=[，。？！、；：…,.?!~～\s]|$)",
    r"(?<![特分個告區差識離派性類級鑑辨道送惜永臨判甄有])[別别](?![人墅名處处針緻离離])",
    r"不(?=[，。？！、；：…,.?!~～\s]|$|[要是能行用會会開开了起到知想去來来])|(?<=[離离對对])不",
    r"(?<!目)的(?![士確确式])",
    r"(?<![於于凡求和])是(?![非否但])",
    r"(?<![現现實实存自所內内外潛潜健好])在(?![乎意場场於于職职世])",
    r"[這这那]",
    r"(?<![淹沉埋出])[沒没](?![收落])",
    r"(?<!人)[們们]",
    r"(?<=[過过出回進进起上下])[來来]")))
_CANTONESE = re.compile(r"[嘅唔佢哋咗喺嘢啲冇係嚟㗎咁噉乜嗰啱咩喎囉嘛咪揾搵俾畀睇晒啫唧咋嗱]|而家|點解")


def marked(word: str) -> bool:
    """Whether `word` holds a character or word only Cantonese writes (_CANTONESE: 咗 "(done)", 喺 "at", 但係 "but"),
    so that standard written Chinese has no use for it, as the Mandarin guard has it (heard). Its limit: 係 is also the
    written language's in a few words (關係 "relation", 係數 "coefficient"), which count too."""
    return bool(_CANTONESE.search(word))


def heard(text: str, seconds: float) -> tuple[str, list[str]]:
    """A transcriber's answer for a chunk of `seconds` as the transcript keeps it, and the guards that changed it, by
    name, in the order they apply: "repeat", a unit 4 or more times in a row cut to two copies (哈哈哈哈哈 "hahaha" to
    哈哈); "script", a run of another script's letters removed (_OTHER); "dense", more than MAX_SAID_PER_S tokens a
    second left, and the chunk dropped whole (""); "mandarin", a word only Mandarin writes and none only Cantonese
    does (_MANDARIN, _CANTONESE: 你別過來！ "don't come here!"), and the chunk dropped whole. What is kept is in
    traditional characters with the Cantonese rules (han.to_hant): Qwen often writes simplified ones."""
    guards = []
    for name, pattern, by in (("repeat", _LOOP, lambda m: m.group(1) * 2), ("script", _OTHER, "")):
        guarded = pattern.sub(by, text)
        if guarded != text:
            guards.append(name)
        text = guarded
    if len(_SAID.findall(text)) > MAX_SAID_PER_S * seconds:
        return "", [*guards, "dense"]
    kept = han.to_hant(text, cantonese=True)
    if _MANDARIN.search(kept) and not marked(kept):
        return "", [*guards, "mandarin"]
    return kept, guards


def cry(text: str) -> bool:
    """Whether a transcript's line is only sounds a voice makes (_CRIED), its marks aside, and no call (_CALLS):
    嗯。, 啊！啊！, 嗯。啊。呃。嗯; not 啊，走啊！ "ah, go!", 喂！ or 哎！ "hey!" or 係。 "yes."."""
    said = re.sub(r"[\W_]", "", text)
    clauses = [c for c in re.split(r"[\W_]+", text) if c]
    return bool(said) and all(c in _CRIED for c in said) and not all(len(c) == 1 and c in _CALLS for c in clauses)
