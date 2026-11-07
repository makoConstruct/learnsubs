"""Mandarin Chinese, in simplified or traditional characters.

Words are jieba's (one word per character scored the same top-1 with Jev, but blurrier: docs/language-support.md).
Learners get pinyin with tone marks over each word (Word.kana); the aligner gets it without tones. Numbers in
digits are read as Chinese numerals (cn2an) first. jieba and pypinyin know simplified Chinese, so both run on a
same-length simplified copy of the text (_analysis) and words keep the characters as written.
"""
import logging
import re

import cn2an
import warnings

with warnings.catch_warnings():  # jieba 0.42 has invalid escapes in its regexes
    warnings.simplefilter("ignore", SyntaxWarning)
    import jieba
from opencc import OpenCC
from pypinyin import Style, load_phrases_dict, pinyin

from ..text import Word, _core
from . import Lang

jieba.setLogLevel(logging.WARNING)
load_phrases_dict({"没过多久": [["méi"], ["guò"], ["duō"], ["jiǔ"]]})  # pypinyin: mò guò

# Not tw2s: it turns simplified 么 into 幺.
_T2S = OpenCC("t2s")
# t2s leaves 著, which simplified writes for zhù; in traditional text it is also 着 (跟著 gēnzhe) outside these words.
# Not 著有 著書 著文 著譯 著作 合著 新著 知著 大著 論著 雜著 編著 譯著 著錄, which dialogue means as 聽著有道理, 看著書,
# 寫著作業, 合著眼睛, 重新著手, 討論著, 夾雜著, 聽著錄音: so the formal 他著有三本書, 他的著作, 三人合著 read zhe. 著名
# and 顯著 still catch the odd 叫著名字, 明顯著急.
_ZHU = ("著作权 著作權 著名 著称 著稱 著述 著者 显著 顯著 名著 原著 巨著 专著 專著 遗著 遺著 土著 卓著 昭著 拙著 撰著 "
        "见微知著 見微知著 著书立说 著書立說").split()
_WIDE = str.maketrans({c: chr(c - 0xFEE0) for c in [*range(0xFF10, 0xFF1A), *range(0xFF21, 0xFF3B), *range(0xFF41, 0xFF5B)]})


def _analysis(text: str) -> str:
    """Same length as `text`: full-width digits and Latin letters as ASCII (only those: full-width punctuation
    stays, so jieba splits at ，（） as before), traditional characters simplified, and in traditional text 著 as 着
    outside zhù words.

    Text is traditional when t2s changes it, so a cue whose only traditional character is 著 (跟著我) reads zhù.
    t2s also rewrites a few simplified characters, so some rare names read wrong: 乾清宫, 萧乾 (gàn), 沈默 (chén)."""
    folded = text.translate(_WIDE)
    a = _T2S.convert(folded)
    if len(a) != len(text) or a == folded:
        return folded
    if "著" not in a:
        return a
    zhu = {i for w in _ZHU for m in re.finditer(w, a) for i in range(m.start(), m.end())}
    return "".join("着" if c == "著" and i not in zhu else c for i, c in enumerate(a))


def _numerals(text: str, after: str = "") -> str:
    """'3点15分' -> '三点十五分', '10%' -> '百分之十%', '2023年' -> '二零二三年'; digits cn2an can't read are left (and get
    no pinyin). `after` is the text that follows, for a word read on its own.

    Years are 1000-2999 only: two digits before 年 are as often durations (过了20年, 这10年来) as years (98年), so
    '98年' and '80年代' (bāshí niándài) read as numbers. Known limit: four digits before 年 that count years are
    misread as a year too: '1000年前' (a thousand years ago), '他坐了1000年的牢', '1500年来', '2000年左右'."""
    def say(m):
        n, rest = m.group(0), text[m.end():] + after
        try:
            if re.match(r"\s*[%％]", rest):
                return "百分之" + cn2an.an2cn(n)
            if re.fullmatch(r"[12]\d{3}", n) and re.match(r"\s*年", rest):
                return "".join("零一二三四五六七八九"[int(d)] for d in n)
            return cn2an.an2cn(n)
        except (ValueError, KeyError):
            return n
    return re.sub(r"\d+(?:\.\d+)?", say, text)


def _pinyin(text: str, style, after: str = "") -> list[str]:
    return [p[0] for p in pinyin(_numerals(text, after), style=style, errors="ignore", v_to_u=True)]


def _roman(a: str, after: str = "") -> str:
    return re.sub(r"[^a-z]", "", "".join(_pinyin(a, Style.NORMAL, after)).lower().replace("ü", "u"))


def roman(text: str) -> str:
    """The aligner's a-z: toneless pinyin, ü as u."""
    return _roman(_analysis(text))


_START_DASH = r"^\s*[-–—－]\s*"


def _mid_dash(m: re.Match) -> str:
    return m[0] if m[1].isdigit() and m[2].isdigit() else " "  # 相差 2 - 3 天: a range, not a speaker


def clean(text: str) -> str:
    """Sound cues and speaker notes in brackets of either width, lyric lines (♪…♪: a song's, often the English
    original, also behind a speaker dash), music notes, dialogue dashes (at a line's start, or a single one after a
    space inside it: 女屍 - 陸光呢; Wi-Fi keeps its hyphen, 他說 ——我 its dash, 气温 -5度 and 2 - 3 their minus);
    lines joined."""
    text = re.sub(r"[\[【［][^\]】］]*[\]】］]|[(（][^)）]*[)）]|{[^}]*}", "", text).replace("\\N", "\n")
    lines = [l.strip() for l in text.split("\n")]
    lines = [l for l in lines if not re.fullmatch(r"[♪♫].*[♪♫]|[♪♫]", re.sub(_START_DASH, "", l))]
    lines = [re.sub(r"[♪♫]", "", l) for l in lines]
    lines = [re.sub(_START_DASH, "", l) for l in lines]
    lines = [re.sub(r"(?<=(\S))\s+[-–—－](?![-–—－\d])\s*(?=(\S))", _mid_dash, l).strip(" 　") for l in lines]
    return " ".join(l for l in lines if l)


def tokenize(text: str) -> list[Word]:
    a = _analysis(text)
    words: list[Word] = []
    lead = ""
    end = 0
    for tok in jieba.cut(a):
        start, end = end, end + len(tok)
        piece = text[start:end]
        core = _core(piece)
        if not core:
            if words:
                words[-1].surface += piece
            elif piece.strip():
                lead += piece
            continue
        k = start + piece.find(core)
        a_core, after = a[k:k + len(core)], a[k + len(core):]
        reading = "".join(_pinyin(a_core, Style.TONE, after))
        words.append(Word(lead + piece, core, "", _roman(a_core, after), "", kana=reading if reading != a_core else ""))
        lead = ""
    for w in words:
        w.surface = w.surface.strip()
    return words


LANG = Lang(
    code="zh", iso3="chi", quote=("“", "”"), joiner="", cue_sep="　", word_gap=" ",
    cased=False, clean=clean, tokenize=tokenize, compare_key=roman,
    hallucinations=re.compile(r"字幕|请不吝点赞|請不吝點贊|請不吝點讚|订阅|訂閱|明镜与点点|明鏡與點點|感谢观看|感謝觀看|amara\.org",
                              re.I),
)
