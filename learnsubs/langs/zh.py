"""Mandarin Chinese, in simplified or traditional characters.

Words are jieba's (one word per character scored the same top-1 with Jev, but blurrier: docs/language-support.md).
Learners get pinyin with tone marks over each word (Word.kana); the aligner gets it without tones. Numbers in
digits are read as Chinese numerals (cn2an) first.
"""
import logging
import re

import cn2an
import warnings

with warnings.catch_warnings():  # jieba 0.42 has invalid escapes in its regexes
    warnings.simplefilter("ignore", SyntaxWarning)
    import jieba
from pypinyin import Style, pinyin

from ..text import Word, _core
from . import Lang

jieba.setLogLevel(logging.WARNING)


def _numerals(text: str) -> str:
    """'3点15分' -> '三点十五分'; digits cn2an can't read are left (and get no pinyin)."""
    def say(m):
        try:
            return cn2an.an2cn(m.group(0))
        except (ValueError, KeyError):
            return m.group(0)
    return re.sub(r"\d+(?:\.\d+)?", say, text)


def _pinyin(text: str, style) -> list[str]:
    return [p[0] for p in pinyin(_numerals(text), style=style, errors="ignore", v_to_u=True)]


def roman(text: str) -> str:
    """The aligner's a-z: toneless pinyin, ü as u."""
    return re.sub(r"[^a-z]", "", "".join(_pinyin(text, Style.NORMAL)).lower().replace("ü", "u"))


def clean(text: str) -> str:
    """Sound cues and speaker notes in brackets of either width, music notes, dialogue dashes; lines joined."""
    text = re.sub(r"[\[【［][^\]】］]*[\]】］]|[(（][^)）]*[)）]|{[^}]*}|[♪♫]", "", text).replace("\\N", "\n")
    lines = [re.sub(r"^\s*[-–—－]\s*", "", l).strip(" 　") for l in text.split("\n")]
    return " ".join(l for l in lines if l)


def tokenize(text: str) -> list[Word]:
    words: list[Word] = []
    lead = ""
    for tok in jieba.cut(text):
        core = _core(tok)
        if not core:
            if words:
                words[-1].surface += tok
            elif tok.strip():
                lead += tok
            continue
        reading = "".join(_pinyin(core, Style.TONE))
        words.append(Word(lead + tok, core, "", roman(core), "", kana=reading if reading != core else ""))
        lead = ""
    for w in words:
        w.surface = w.surface.strip()
    return words


LANG = Lang(
    code="zh", name="Chinese", iso3="chi", quote=("“", "”"), joiner="", cue_sep="　", word_gap=" ",
    cased=False, clean=clean, tokenize=tokenize, compare_key=roman,
    hallucinations=re.compile(r"字幕|请不吝点赞|订阅|明镜与点点|感谢观看|amara\.org", re.I),
)
