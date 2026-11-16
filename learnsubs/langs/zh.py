"""Mandarin Chinese, in simplified or traditional characters.

Words are jieba's (one word per character scored the same top-1 with Jev, but blurrier: docs/language-support.md).
Learners get pinyin with tone marks over each word (Word.above); the aligner gets it without tones. Numbers in
digits are read as Chinese numerals (cn2an) first. jieba and pypinyin know simplified Chinese, so both run on a
same-length simplified copy of the text (_analysis) and words keep the characters as written. Learners' neutral tones
are CC-CEDICT's (zh_neutral.json, built by learnsubs/zh_neutral.py; CC BY-SA 4.0, ATTRIBUTIONS.md).
"""
import functools
import json
import logging
import re
from pathlib import Path

import cn2an
import warnings

with warnings.catch_warnings():  # jieba 0.42 has invalid escapes in its regexes
    warnings.simplefilter("ignore", SyntaxWarning)
    import jieba
from opencc import OpenCC
from pypinyin import Style, load_phrases_dict, pinyin
from pypinyin.contrib.tone_convert import to_normal
from pypinyin.seg.mmseg import seg as _seg

from ..text import Word, _core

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


_HAN = re.compile(r"[㐀-鿿]+")
# Words pypinyin reads wrong, for the learner only (the aligner keeps pypinyin's letters): 冲着 aimed at (他们都是冲着你来的
# "It's because of you!"), 自见 shows itself (书读百遍 其义自见 "a book read a hundred times reveals its meaning").
_SAID_AS = {"冲着": ["chòng", "zhe"], "自见": ["zì", "xiàn"], "倒楣": ["dǎo", "méi"], "还款": ["huán", "kuǎn"]}
# What comes before 得 "must" (děi): an adverb (就得等一等 "you must wait", 一定得问 "must ask") or who must (这得看情况
# "that depends")
_MODAL = set("就 还 也 都 总 非 可 又 先 一定 必须 肯定 还是 总是 迟早 早晚 务必".split())
_SUBJECT = set("我 你 他 她 它 您 咱 俺 我们 你们 他们 她们 它们 咱们 大家 人家 自己 这 那".split())
# What 还 gives back (huán): 还书 return a book, 还钱 pay the money back; and adverbs 还 "still" (hái) doesn't follow:
# 赶紧还回去 give it back quickly
_GIVEN_BACK = set("书 钱 账 贷 贷款 债务 人情".split())
_PROMPTLY = set("赶紧 赶快 尽快 按时 准时 及时 立刻 立即 快点".split())
# How long: 长 cháng after a degree word (很长 very long, 多长 how long), not zhǎng grow
_DEGREE = set("很 太 真 好 挺 更 最 多 老 蛮 够 这么 那么 非常 特别 比较 有点 有点儿 越来越".split())
# Verbs 干 gān dry follows: 晒干 dry in the sun, 擦干 wipe dry (干 'do' is gàn)
_DRY = set("晒擦吹拧吸烤榨喝抽弄晾烘")
# jieba's tags of a word 地 makes an adverb of (偷偷地 secretly, 慌地, 黑灯瞎火地 in the dark): adjective, adverb, state
# word, idiom
_ADVERBIAL = ("a", "ad", "d", "z", "i")
_AS = set("列立视称选评定改分誉封奉拜引化变转沦认结推尊传合划任命占")  # verbs 为 wéi "as" follows: 列为, 占为己有
# Words after 还 that make it still (hái), not pay back (huán): 还清楚 still clear, 还完全 still completely
_STILL = set("清楚 清醒 清白 清净 清晰 清新 清淡 清闲 清静 清凉 清爽 清早 清晨 完全 完美 完整 完成 完善 完蛋 完毕".split())
# Words ending in 儿 where it is a syllable of its own (child, person), not erhua: 女儿 nǚ'ér, 婴儿, 混血儿
_ER = ("女儿", "婴儿", "孤儿", "幼儿", "胎儿", "健儿", "宠儿", "男儿", "孩儿", "患儿", "弃儿", "少儿", "育儿", "混血儿",
       "新生儿")


@functools.cache
def _tags() -> dict:
    import jieba.posseg  # its dictionary's tags: loaded the first time a lone 地 is read
    return jieba.posseg.dt.word_tag_tab


def _alone(word: str) -> list[bool]:
    """Whether pypinyin reads each character of `word` (Han characters only) on its own: no phrase of its dictionary
    covers it, so it gets the character's commonest reading whatever the sense."""
    return [len(piece) == 1 for piece in _seg.cut(word) for _ in piece]


def _in_context(c: str, before: str, after: str, line_before: str) -> str | None:
    """The reading of a polyphone `c` that pypinyin read alone, from its neighbours: `before` and `after`, the word
    (or the part of its own word) just before and after it, "" across a mark or a space; `line_before`, all of the
    line before it. None where the neighbours don't tell: pypinyin's commonest reading stays. Each from lines of
    Link Click S01E01 and S01E02 (tests/test_zh.py)."""
    if c == "得":  # 做得可好了 de; 就得等一等 děi; 嫁了得了 and 得到 dé
        if not before or not after or after[0] in "了到":
            return None
        return "děi" if before in _MODAL or before in _SUBJECT else "de"
    if c == "地":  # 偷偷地给你送过来 de; 地儿 dìr, 原地 (a phrase)
        if before and after and after[0] != "儿" and (
                _tags().get(before) in _ADVERBIAL or (len(before) > 1 and before[-1] == before[-2])):
            return "de"
    if c == "着" and (after.startswith("急") or line_before.endswith("个正")):  # 着急 anxious, 抓个正着 red-handed
        return "zháo"
    if c == "为" and before and before[-1] in _AS:
        return "wéi"
    # 挨领导批评 ái told off; 挨着, 挨个, 紧挨 āi beside, in turn, right next to
    if c == "挨" and after and after[0] not in "着个近家边在" and before[-1:] != "紧":
        return "ái"
    if c == "缝" and not (before and before[-1] in "条道个丝点的"):  # 自己缝的 féng sewn; 一条缝 fèng a crack
        return "féng"
    if c == "喽":  # 又来吸血喽 lou, the particle (喽啰 lóu is a phrase)
        return "lou"
    if c == "还" and (after[:1] in ("清", "完") and after not in _STILL  # 还清欠的债, 没还完 pay off
                      or after in _GIVEN_BACK or before in _PROMPTLY):
        return "huán"
    if c == "长" and before in _DEGREE:
        return "cháng"
    if c == "干" and before[-1:] in _DRY and after[:1] not in ("什", "嘛", "吗", "啥"):  # not 喝 干什么 drink, why
        return "gān"
    if c == "行" and re.search(r"[干做入进转][这那哪]$", line_before):  # 干这行 do this line of work; 这行 alone is "this works"
        return "háng"
    return None


@functools.cache
def _neutral_words() -> tuple[dict[str, list[str] | None], int]:
    """CC-CEDICT's words with a neutral syllable that it reads one way only (zh_neutral.json), names holding one of
    them as None (left as pypinyin reads them), and the longest's length."""
    data = json.loads(Path(__file__).with_name("zh_neutral.json").read_text())
    words = {**{w: p.split() for w, p in data["words"].items()}, **dict.fromkeys(data["names"])}
    return words, max(map(len, words))


# What 个 is neutral after (yí ge, liǎng ge, jǐ ge, měi ge, as learners' textbooks write it); 这个 那个 哪个 already are
_COUNT = set("一二两三四五六七八九十百千万零〇几半每") | set("0123456789")


def _neutral(word: str, syllables: list[str], before: str, after: str) -> list[str]:
    """`syllables` with the neutral tones a learner should see: CC-CEDICT's, for the longest stretch of `word` it has
    (朋友 péngyou, 时候 shíhou, 麻烦 máfan), 东西 "thing" (dōngxi; not 东西南北, 东西方, 东西走向 "east-west"), and 个
    after a number (一个 yí ge, 两个 liǎng ge). A syllable only loses its tone, so the letters the aligner gets stay; 一
    and 不 keep pypinyin's tones."""
    words, longest = _neutral_words()
    out, i = list(syllables), 0
    while i < len(word):
        for j in range(min(len(word), i + longest), i + 1, -1):
            if word[i:j] in words:
                for k in range(i, j) if (r := words[word[i:j]]) else ():
                    n = r[k - i]
                    if word[k] not in "一不" and n != out[k] and to_normal(out[k], v_to_u=True) == n:
                        out[k] = n
                i = j
                break
        else:
            i += 1
    if word.endswith("东西") and out[-1] == "xī" and after[:1] not in tuple("南北方向部走两长宽"):
        out[-1] = "xi"
    for k, c in enumerate(word):
        if c == "个" and out[k] == "gè" and (word[k - 1] if k else before[-1:]) in _COUNT:
            out[k] = "ge"
    return out


_VOWEL_START = "aoeāáǎàōóǒòēéěè"


def _above(word: str, after: str, before: str, next_word: str, line_before: str) -> str:
    """The pinyin learners see over `word` (its analysis form; `after`: the line after it, for numbers): pypinyin's,
    with polyphones it read alone read from their neighbours (_in_context: `before`, the word before it, "" across a
    mark; `next_word`, likewise after it; `line_before`, the line before it), erhua as an r on the syllable before
    (哪儿 nǎr, 事儿 shìr; 女儿 nǚ'ér keeps its syllable), and an apostrophe before a syllable starting with a, o or e
    inside a word (12 shí'èr, 方案 fāng'àn). Neutral tones are CC-CEDICT's where pypinyin gives a full tone (_neutral)."""
    syllables = _SAID_AS.get(word) or _pinyin(word, Style.TONE, after)
    if word not in _SAID_AS and _HAN.fullmatch(word) and len(syllables) == len(word):
        for i, alone in enumerate(_alone(word)):
            if alone and (r := _in_context(word[i], word[:i] or before, word[i + 1:] or next_word,
                                           line_before + word[:i])):
                syllables[i] = r
        syllables = _neutral(word, syllables, before, after)
    if (len(syllables) > 1 and word.endswith("儿") and syllables[-1] in ("ér", "er")
            and not word.endswith(_ER)):
        syllables = [*syllables[:-2], syllables[-2] + "r"]
    return "".join(("'" + s if i and s[:1] in _VOWEL_START else s) for i, s in enumerate(syllables))


def _roman(a: str, after: str = "") -> str:
    return re.sub(r"[^a-z]", "", "".join(_pinyin(a, Style.NORMAL, after)).lower().replace("ü", "u"))


def roman(text: str) -> str:
    """The aligner's a-z: toneless pinyin, ü as u."""
    return _roman(_analysis(text))


_START_DASH = r"^\s*[-–—－]\s*"
_BRACKETS = re.compile(r"[\[【［][^\]】］]*[\]】］]|[(（][^)）]*[)）]")
_MID_DASH = re.compile(r"(?<=(\S))\s+[-–—－](?![-–—－\d])\s*(?=(\S))")


def _rows(text: str) -> tuple[list[str], list[str]]:
    """The rows of `text` (split by "\\n") that are said, and what was taken out, one name a piece: "bracket" (a note in
    brackets of either width: a sign's translation, a sound, a speaker), "lyric" (a row ♪…♪, also behind a speaker
    dash), "note" (a music note left in a row), "label" (a speaker's dash, at a row's start or a single one after a
    space inside it: 女屍 - 陸光呢; Wi-Fi keeps its hyphen, 他說 ——我 its dash, 气温 -5度 and 2 - 3 their minus)."""
    text, n = _BRACKETS.subn("", text)  # a note may go on over the next row
    rows, names = [], ["bracket"] * n
    for row in text.split("\n"):
        row = row.strip()
        if re.fullmatch(r"[♪♫].*[♪♫]|[♪♫]", re.sub(_START_DASH, "", row)):
            names.append("lyric")
            continue
        row, n = re.subn(r"[♪♫]", "", row)
        names += ["note"] * n
        row, n = re.subn(_START_DASH, "", row)
        names += ["label"] * n
        mid = [m for m in _MID_DASH.finditer(row) if not (m[1].isdigit() and m[2].isdigit())]  # 相差 2 - 3 天: a range
        names += ["label"] * len(mid)
        for m in reversed(mid):
            row = row[:m.start()] + " " + row[m.end():]
        if row := row.strip(" 　"):
            rows.append(row)
    return rows, names


def clean(text: str) -> str:
    """What is said in a line: its rows without tags and what _rows takes out (sound cues and speaker notes in
    brackets, lyric rows, music notes, dialogue dashes), joined by spaces."""
    return " ".join(_rows(re.sub(r"{[^}]*}", "", text).replace("\\N", "\n"))[0])


def shown(text: str) -> tuple[str, list[str]]:
    """A source line's text (rows split by "\\n") as it is shown, and what was taken out of it, one name a piece
    (_rows: "bracket", "lyric", "note", "label"): Bilibili's traditional Chinese files put a sign's translation in
    brackets above the line said under it ((連續3季全球遊戲線上人數第一)\\n提早拿到他們的核心財務數據) and two speakers on
    one row behind dashes (- 接下來是社會時事 - 就你廢話多), which a learner would read as said. A line of nothing but
    those is left as it is: clean leaves nothing of it, and load_cues leaves it out."""
    rows, names = _rows(text)
    return ("\n".join(rows), names) if rows else (text, [])


def tokenize(text: str) -> list[Word]:
    a = _analysis(text)
    words: list[Word] = []
    lead = ""
    end = 0
    cores = []  # where each word's core is in `a`: (start, end)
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
        cores.append((k, k + len(core)))
        words.append(Word(lead + piece, core, "", _roman(a[k:k + len(core)], a[k + len(core):]), ""))
        lead = ""
    for n, (w, (k, e)) in enumerate(zip(words, cores)):
        w.surface = w.surface.strip()
        before = a[cores[n - 1][0]:k] if n and cores[n - 1][1] == k else ""  # the word just before, with nothing between
        after = a[e:cores[n + 1][1]] if n + 1 < len(cores) and cores[n + 1][0] == e else ""
        reading = _above(a[k:e], a[e:], before, after, a[:k])
        w.above = reading if reading != a[k:e] else ""
    return words


compare_key = roman  # a transcript and subtitles are compared as toneless pinyin


# ---------- the source bench: two sources' words compared (debug/compare.py) ----------

# Sentence-final particles written two ways for one word, as the one the bench counts them as: 机会么 and 机会吗 (any
# chance?), 好啦 and 好了, 来嘞 and 来了, 好呀 and 好啊, 嘿呦 and 嘿哟. A word of one of them alone.
_PARTICLE = {"么": "吗", "啦": "了", "嘞": "了", "呀": "啊", "哇": "啊", "呦": "哟"}
# Sounds a voice makes: interjections only (嗯 hm, 呃 uh, 哼 hmph, 唉 sigh, 欸 hey), and ones that are also a
# sentence-final particle (还有啊 "and also"), sounds only at the start of a clause (啊，爸 "ah, Dad")
_SOUNDS = set("嗯呃哼唉欸诶嘿嗷哎噢喔咦唔嘶呜呸")
_SOUNDS_OR_PARTICLES = set("啊呀哇哦嘞呦哟哈呵喽")


def _written(core: str) -> str:
    """A word's written form as the bench compares it: simplified (乾淨 干净), full width as half, Latin in lower case,
    digits as numerals (12 and 十二), its marks taken out."""
    return re.sub(r"[\W_]", "", _numerals(_analysis(core).lower()).replace("〇", "零"))


def _plain(written: str) -> str:
    """A written form without how its end was delivered: erhua's 儿 (哪儿 哪, 事儿 事; not 女儿) and a particle's other
    spelling (么 吗, and 干吗 干嘛 "what for")."""
    if len(written) > 1 and written.endswith("儿") and not written.endswith(_ER):
        return written[:-1]
    return "干嘛" if written == "干吗" else _PARTICLE.get(written, written)


def compare_words(text: str, words: list[dict]) -> list[dict]:
    """A line's words (src_aligned.json's, in order) as the source bench compares them (debug/compare.py), each
    {"sound": its toneless pinyin (roman of its core; an interjection's own characters, so 欸 and 哎 are two sounds, not
    a homophone), "written": _written, "loose": the toneless pinyin of _plain of it (哪儿 and 哪 are na, 么 and 吗 ma),
    "lemma": _plain's characters, one each (so a run cut differently names the same word), "vocal": whether it is a
    sound a voice makes (_SOUNDS, or _SOUNDS_OR_PARTICLES at a clause's start)}. Their characters tell 她 and 他 (she,
    he), 一碗 and 一晚 (a bowl, a night) apart, where pinyin alone made them one."""
    out, at = [], 0
    for w in words:
        core = w.get("core") or w.get("surface") or ""
        found = text.find(core, at) if core else -1
        start = (found < 0 and not out) or found == 0 or (found > 0 and not re.match(r"\w", text[found - 1]))
        if found >= 0:
            at = found + len(core)
        written = _written(core)
        plain = _plain(written)
        cry = bool(written) and all(c in _SOUNDS for c in written)
        out.append({"sound": written if cry else roman(core), "written": written,
                    "loose": written if cry else roman(plain) or plain, "lemma": tuple(plain) or None,
                    "vocal": cry or bool(written) and start and all(
                        c in _SOUNDS or c in _SOUNDS_OR_PARTICLES for c in written)})
    return out


def same_word(a: dict, b: dict) -> bool:
    """Whether two words (or runs of words) of compare_words that differ in how they are written are one word: the
    same characters once erhua and a particle's spelling are set aside (哪儿 哪, 么 吗; traditional and simplified are
    already one written form). Other characters for the same sound are a homophone (她 他, 程笑时 程小时)."""
    return a["lemma"] is not None and a["lemma"] == b["lemma"]
