"""Chinese's two scripts: which one a text is written in, and the text in the other, keeping every line's length in
code points so that words' positions, runs and readings apply to both (docs/superpowers/specs/
2026-11-23-chinese-varieties-design.md, "Converting").

The converter is OpenCC 1.4.2 (PyPI `OpenCC`). Measured on 23,375 film and corpus lines (work/chinese-support, e4):
`t2s` and `s2tw` changed no line's length in code points, though `t2s` changed 1,790 lines' length in UTF-16 (嗰 to
𠮶, outside the Basic Multilingual Plane). `t2s` is right on Mandarin but for 著, which it leaves: 27 of its 29
differences from Link Click's official simplified track in 7,041 characters. `s2tw` writes a wrong character 0.88
times per 1,000 characters of Mandarin subtitles, all at a simplified character with more than one traditional form
(MANY): 面 "face" for 麵 "noodles", 惡心 for 噁心 "nauseous"."""
import json
import re
import unicodedata
from pathlib import Path
from typing import Callable, Iterable

from opencc import OpenCC

from . import HAN_ONLY
from ..han_scripts import NEITHER

# Not tw2s: it turns simplified 么 into 幺.
_T2S = OpenCC("t2s")
# Taiwan's forms of characters (裡, 為, 臺), not its words (s2twp would make 软件 軟體).
_S2TW = OpenCC("s2tw")
# Each simplified character with more than one traditional form as Taiwan writes them, to those forms in
# STCharacters' order: 发 to 發髮 ("emit", "hair"), 面 to 面麵 ("face", "noodles"; the table's 麪 is Taiwan's 麵), 干 to
# 幹乾干榦. These are the forms s2tw can write, so to_hant's choice is always one of them. 266 characters (276 before
# Taiwan's variants: 吃 "eat" drops out, its 喫 being Taiwan's 吃, as do 才, 针, 唇 and six more); about 9% of a Mandarin
# film's simplified characters are one of them (8.9% of 18,373 on four official tracks, 6.6% without 了).
MANY: dict[str, str] = json.loads((Path(__file__).parent / "han_scripts.json").read_text())["many"]
JUDGED = 20  # characters only one script writes: with fewer, a text's script is its language's default

# t2s leaves 著, which simplified writes for zhù; in traditional text it is also 着 (跟著 gēnzhe) outside these words.
# Not 著有 著書 著文 著譯 著作 合著 新著 知著 大著 論著 雜著 編著 譯著 著錄, which dialogue means as 聽著有道理, 看著書,
# 寫著作業, 合著眼睛, 重新著手, 討論著, 夾雜著, 聽著錄音: so the formal 他著有三本書, 他的著作, 三人合著 read zhe. 著名
# and 顯著 still catch the odd 叫著名字, 明顯著急.
_ZHU = ("著作权 著作權 著名 著称 著稱 著述 著者 显著 顯著 名著 原著 巨著 专著 專著 遗著 遺著 土著 卓著 昭著 拙著 撰著 "
        "见微知著 見微知著 著书立说 著書立說").split()
# Simplified text quotes with curly marks, traditional with corner brackets. Converting to traditional changes the
# double marks only, and only in a line with a Han character: ’ is also the apostrophe of English words in these
# subtitles (Link Click's songs, ♪stop thinkin’ bout it♪), and a line all in English keeps its own quotation marks.
_CURLY = str.maketrans("「」『』", "“”‘’")
_CORNER = str.maketrans("“”", "「」")


def particle_zhe(text: str) -> str:
    """`text` with 著 as 着 (the aspect particle, 跟著 "following") outside the words that read it zhù (著名 "famous",
    顯著 "marked"), in simplified or traditional characters; the same length."""
    if "著" not in text:
        return text
    zhu = {i for w in _ZHU for m in re.finditer(w, text) for i in range(m.start(), m.end())}
    return "".join("着" if c == "著" and i not in zhu else c for i, c in enumerate(text))


def script_of(lines: Iterable[str], default: str) -> str:
    """"Hans" or "Hant": the script more of `lines`' characters only it writes are in (HAN_ONLY), when there are at
    least JUDGED such characters and the two counts differ; otherwise `default`. A name in the other script (a film's
    title as Taiwan writes it, 樂來越愛你 "La La Land") is outweighed by the lines around it."""
    text = "".join(lines)
    hans, hant = (sum(c in HAN_ONLY[s] for c in text) for s in ("Hans", "Hant"))
    if hans + hant < JUDGED or hans == hant:
        return default
    return "Hans" if hans > hant else "Hant"


def to_hans(text: str) -> str:
    """Traditional `text` in simplified characters: `t2s`, 著 as the particle 着 (particle_zhe), corner brackets as
    curly quotation marks, and at a position where `t2s` gives a character outside the Basic Multilingual Plane, the
    character as written: 嗰 ("that", Cantonese) stays, where `t2s` gives 𠮶, which the Noto CJK fonts lack."""
    out = particle_zhe(_T2S.convert(text)).translate(_CURLY)
    if len(out) != len(text):
        return out
    return "".join(c if ord(o) > 0xFFFF else o for c, o in zip(text, out))


def to_hant(text: str) -> str:
    """Simplified `text` in traditional characters as Taiwan writes them (`s2tw`), and in a line with a Han character
    double curly quotation marks as corner brackets (“” to 「」; ‘’ stay, see _CORNER)."""
    out = _S2TW.convert(text)
    if any(unicodedata.name(c, "").startswith("CJK UNIFIED") for c in out):
        out = out.translate(_CORNER)
    return out


def many(text: str) -> list[tuple[int, str]]:
    """Each position (in code points) of `text` holding a simplified character with more than one traditional form,
    and its forms (MANY): where `s2tw` may have chosen wrong."""
    return [(i, MANY[c]) for i, c in enumerate(text) if c in MANY]


def rendering(lines: list[str], script: str,
              hant: Callable[[list[str]], list[str]] | None = None) -> tuple[str, list[str]] | None:
    """The other script's code and `lines` in it: from "Hant" by to_hans, from "Hans" by `hant` (a caller's
    converter, given all the lines at once) or to_hant. None when no line changes, or when any line's length in code
    points changes: a rendering's words sit at the stored text's positions, so it is used only where those hold."""
    if script == "Hant":
        other, out = "Hans", [to_hans(line) for line in lines]
    elif script == "Hans":
        other, out = "Hant", hant(lines) if hant else [to_hant(line) for line in lines]
    else:
        raise ValueError(f"not a Han script: {script!r}")
    if out == lines or len(out) != len(lines) or any(len(a) != len(b) for a, b in zip(lines, out)):
        return None
    return other, out
