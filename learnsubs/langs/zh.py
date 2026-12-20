"""Mandarin Chinese, in simplified or traditional characters.

Words are jieba's (one word per character scored the same top-1 with Jev, but blurrier: docs/language-support.md).
Learners get pinyin with tone marks over each word (Word.above), and Word.roman is it without tones. Numbers in
digits are read as Chinese numerals (cn2an) first. jieba and pypinyin know simplified Chinese, so both run on a
same-length simplified copy of the text (_analysis, by the script its layer records: in_script) and words keep the
characters as written. Learners' neutral tones
are CC-CEDICT's (zh_neutral.json, built by learnsubs/zh_neutral.py; CC BY-SA 4.0, ATTRIBUTIONS.md).
"""
import contextvars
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

from . import ASK
from .han import particle_zhe
from .spaced import as_written
from ..text import Word, _core

jieba.setLogLevel(logging.WARNING)
load_phrases_dict({"没过多久": [["méi"], ["guò"], ["duō"], ["jiǔ"]]})  # pypinyin: mò guò

# Not tw2s: it turns simplified 么 into 幺.
_T2S = OpenCC("t2s")
_WIDE = str.maketrans({c: chr(c - 0xFEE0) for c in [*range(0xFF10, 0xFF1A), *range(0xFF21, 0xFF3B), *range(0xFF41, 0xFF5B)]})


# The script of the text being read, where its layer records one (Lang.script): set by in_script's functions while
# they run, and read by _analysis. A ContextVar rather than a parameter through the eleven functions that reach
# _analysis, and set only for the length of a call: zh.tokenize and the rest, called directly (text.tokenize_tr, for a
# gloss in Chinese) or through a Lang with no script (a layer made before scripts were recorded), read as they always
# have. A function that hands back another (knowing's tokenize) has it wrapped too (in_script).
_SCRIPT: contextvars.ContextVar[str | None] = contextvars.ContextVar("zh_script", default=None)


def _analysis(text: str, script: str | None = None) -> str:
    """Same length as `text`: full-width digits and Latin letters as ASCII (only those: full-width punctuation
    stays, so jieba splits at ，（） as before), traditional characters simplified, and in traditional text 著 as 着
    outside zhù words (han.particle_zhe).

    `script` is the script the text's layer is in (or, when None, that of the in_script function running: _SCRIPT).
    "Hant": 著 is the particle 着 on every line. "Hans": never, since simplified writes 著 for zhù alone (著名 "famous"),
    and a simplified line that holds 後 ("after", which t2s rewrites) keeps its 著急 as written. None, for a layer made
    before its script was recorded: text is traditional when t2s changes it, so a cue whose only traditional character
    is 著 (跟著我, 默念著 "reciting silently") reads zhù; kept as it was, for the words of those layers are stored as
    it read them. t2s also rewrites a few simplified characters, so some rare names read wrong: 乾清宫, 萧乾 (gàn),
    沈默 (chén)."""
    script = script or _SCRIPT.get()
    folded = text.translate(_WIDE)
    a = _T2S.convert(folded)
    if len(a) != len(text):
        a = folded
    if script == "Hans":
        return a
    if script == "Hant":
        return particle_zhe(a)
    if a == folded:
        return folded
    return particle_zhe(a)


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


def _pinyin(text: str, style, after: str = "", errors="ignore") -> list[str]:
    return [p[0] for p in pinyin(_numerals(text, after), style=style, errors=errors, v_to_u=True)]


_HAN = re.compile(r"[㐀-鿿]+")
# Words pypinyin reads wrong, for the learner only (the aligner keeps pypinyin's letters): 冲着 aimed at (他们都是冲着你来的
# "It's because of you!"), 自见 shows itself (书读百遍 其义自见 "a book read a hundred times reveals its meaning").
_SAID_AS = {"冲着": ["chòng", "zhe"], "自见": ["zì", "xiàn"], "倒楣": ["dǎo", "méi"], "还款": ["huán", "kuǎn"],
            "三行": ["sān", "háng"], "第三行": ["dì", "sān", "háng"]}
# What comes before 得 "must" (děi): an adverb (就得等一等 "you must wait", 一定得问 "must ask") or who must (这得看情况
# "that depends", 钱得省着花 "money must be spent sparingly")
_MODAL = set("就 还 也 都 总 非 可 又 先 才 更 全 一定 必须 肯定 还是 总是 迟早 早晚 务必 真的 可能 应该 看来 估计 恐怕 大概 "
             "也许 当然 马上 至少 起码 现在 今天 明天 今晚 以后 今后 之后 下次 这次 到时候".split())
_SUBJECT = set("我 你 他 她 它 您 咱 俺 谁 人 钱 事 话 我们 你们 他们 她们 它们 咱们 大家 人家 自己 这 那".split())
# jieba's tags of a longer word that must, when a verb, an adverb or a preposition follows 得: a time, a noun, a
# pronoun, a place (现在得走 "must go now", 老师得去开会 "the teacher has to go to a meeting"). Not an adverb's:
# subtitles write 得 for 地 after one (慢慢得走), and not a name's (nr), which jieba also gives adjectives (安静得可怕
# "frighteningly quiet")
_MUST = ("t", "n", "r", "f", "s")
# What 还 gives back (huán): 还书 return a book, 还钱 pay the money back; and adverbs 还 "still" (hái) doesn't follow:
# 赶紧还回去 give it back quickly
_GIVEN_BACK = set("书 钱 账 贷 贷款 债务 人情".split())
_PROMPTLY = set("赶紧 赶快 尽快 按时 准时 及时 立刻 立即 快点".split())
# Whom it is given back to (还你钱 pay you back; not 还他妈的 "still, damn it" or 还他一个人 "and him alone"), and what
# follows 还 once 把 has named the thing (把钱还了, 把我小孩还来 "give my child back")
_PEOPLE = set("我 你 他 她 它 您 我们 你们 他们 她们 咱们 人家 大家".split())
_NOT_GIVEN = ("妈", "娘", "一个人", "是")
_BACK = set("给 了 回 来 上 清 掉 完 回来 回去".split())
# How long: 长 cháng after a degree word (很长 very long, 多长 how long), not zhǎng grow
_DEGREE = set("很 太 真 好 挺 更 最 多 老 蛮 够 这么 那么 非常 特别 比较 有点 有点儿 越来越".split())
# What is long: 时间长了 "after a while", 一样长 "as long"; and a measured length before it (三米长 "three metres long";
# not 玉米长得很好 "the corn is growing well")
_LASTING = {"时间", "日子", "一样"}
_LENGTH = re.compile(r"[\d一二两三四五六七八九十百千万几半多]+(?:厘米|毫米|公里|英里|英尺|英寸|米|尺|寸|丈)$")
_GROWN = set("着得出成大")
# A count before 行 háng "line, row" (两行代码 "two lines of code", 第二行): not 一行 yīxíng "a party of", nor 五行 the
# five elements; and what follows 行 xíng "all right" when it is a word of its own (星期三行吗 "is Wednesday all right?")
_LINES = set("二两三四五六七八九十百千万几半每数0123456789")
_ALL_RIGHT = set("吗吧不了啊呢嘛呀的")
_WHICH = set("这那哪")  # before 只 zhī, the measure word of an animal or one of a pair: 这只猫, 那只手
# Verbs done again after 重 chóng (重做 redo, 重说 say again), and what 重 zhòng "heavy" follows (太重, 这么重)
_AGAIN = set("做来写拍考画发开入看说讲算排录走试测签练念唱跳填印洗换播数抽选")
_HEAVY = set("很太好更最真挺么点常较别多")
# 弹 tán play, flick, bounce: what follows it (弹着吉他 playing the guitar, 弹得真好, 弹奏, 弹跳) and what it follows
# (不会弹 can't play); the bullet or bomb (dàn) ends a word or starts another (子弹, 弹道 trajectory, 弹着点 point of impact)
_PLAYED = ("着", "了", "过", "得", "起", "出", "开", "回", "奏", "唱", "跳", "拨", "压", "指", "一", "个", "首", "曲", "吉他", "钢琴",
           "琴")
_PLAYS = set("会别能想爱学再乱")
# 系 jì tie, fasten: what is tied, somewhere in its clause (系上安全带 "fasten your seat belt")
_TIED = re.compile("鞋带|领带|腰带|皮带|安全带|丝带|带子|扣|绳|鞋|围裙|围巾|蝴蝶结")
# Verbs 干 gān dry follows: 晒干 dry in the sun, 擦干 wipe dry (干 'do' is gàn)
_DRY = set("晒擦吹拧吸烤榨喝抽弄晾烘")
# jieba's tags of a word 地 makes an adverb of (偷偷地 secretly, 慌地, 黑灯瞎火地 in the dark): adjective, adverb, state
# word, idiom
_ADVERBIAL = ("a", "ad", "d", "z", "i")
_READ = set("得地着为挨缝喽还长干行只重弹系觉")  # the polyphones _in_context has a rule for
_AS = set("列立视称选评定改分誉封奉拜引化变转沦认结推尊传合划任命占")  # verbs 为 wéi "as" follows: 列为, 占为己有
# Words after 还 that make it still (hái), not pay back (huán): 还清楚 still clear, 还完全 still completely
_STILL = set("清楚 清醒 清白 清净 清晰 清新 清淡 清闲 清静 清凉 清爽 清早 清晨 完全 完美 完整 完成 完善 完蛋 完毕".split())
# Words ending in 儿 where it is a syllable of its own (child, person), not erhua: 女儿 nǚ'ér, 婴儿, 混血儿
_ER = ("女儿", "婴儿", "孤儿", "幼儿", "胎儿", "健儿", "宠儿", "男儿", "孩儿", "患儿", "弃儿", "少儿", "育儿", "混血儿",
       "新生儿")


@functools.cache
def _tags() -> dict:
    import jieba.posseg  # its dictionary's tags: loaded the first time a rule asks for one
    return jieba.posseg.dt.word_tag_tab


def _tag(word: str) -> str:
    """jieba's tag of `word`, "x" for a word it doesn't have."""
    return _tags().get(word) or "x"


def _listed(word: str) -> bool:
    """Whether `word` is a word of jieba's dictionary, not a character alone or a word its HMM guessed."""
    return len(word) > 1 and bool(_dictionary().get(word))


def _alone(word: str) -> list[bool]:
    """Whether pypinyin reads each character of `word` (Han characters only) on its own: no phrase of its dictionary
    covers it, so it gets the character's commonest reading whatever the sense."""
    return [len(piece) == 1 for piece in _seg.cut(word) for _ in piece]


def _in_context(word: str, i: int, before: str, after: str, line_before: str, line_after: str) -> str | None:
    """The reading of the polyphone at `i` of `word`, which pypinyin read alone, from its neighbours: the part of its
    own word before and after it or, at the word's edge, the word `before` and `after` the word ("" across a mark or a
    space); `line_before` and `line_after`, all of the line before and after the character. None where the
    neighbours don't tell: pypinyin's commonest reading stays. The first rules are from lines of Link Click S01E01
    and S01E02; those marked "written" from sentences written to try them, after the rules of hanzi-tools' pinyinify
    (tests/test_zh.py)."""
    c, first, last = word[i], not i, i == len(word) - 1
    if c not in _READ:
        return None
    before, after = word[:i] or before, word[i + 1:] or after
    clause_before = re.search(r"\w*$", line_before)[0]
    if c == "得":  # 做得可好了 de; 就得等一等 děi; 嫁了得了 and 得到 dé
        # written: a word of the dictionary's that starts with it (得奖 win a prize, 得分 score) or is a name (彼得)
        if not after or after[0] in "了到" or _listed(word) and (first or _tag(word)[0] == "n"):
            return None
        if not before:  # written: 得走了 "have to go", 得快点 "must hurry"; 得冠军 "win the title" stays
            return "děi" if len(word) == 1 and (_tag(after)[0] in "vdp" or after[0] == "等") else None
        if before in _MODAL or before in _SUBJECT:
            return "děi"
        # written: 你现在得把门打开 "you have to open the door now", 老师得去开会; 会见得着 "will get to see" stays
        if len(word) == 1 and len(before) > 1 and _tag(before) in _MUST and (
                _tag(after)[0] in "vdp" or after[0] in "把等"):
            return "děi"
        return "de"
    if c == "地" and before and after and after[0] != "儿":  # 偷偷地给你送过来 de; 地儿 dìr, 原地 (a phrase)
        if _tags().get(before) in _ADVERBIAL or (len(before) > 1 and before[-1] == before[-2]):
            return "de"
        # written: before a verb, after a verb or one of the adjectives jieba calls a noun or a name (拼命地跑 "run for
        # your life", 小心地走 "walk carefully", 安静地坐着 "sitting quietly"), and as jieba's guess glues it to the verb
        # (高兴 地说 "said happily"); 这块地是我的 "this land is mine" stays
        if first and not _listed(word) and len(before) > 1 and _tag(after)[0] in "vpd" and (
                _tag(before)[0] in "avbl" or _tag(before) == "nr" or before[-1] == "心" or before == "一样"):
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
    if c == "还":
        if (after[:1] in ("清", "完") and after not in _STILL  # 还清欠的债, 没还完 pay off
                or after in _GIVEN_BACK or before in _PROMPTLY):
            return "huán"
        # written: 我明天还你钱 "I'll pay you back tomorrow", 把钱还律师 "give the money back to the lawyer"
        if after in _PEOPLE and not line_after[len(after):].startswith(_NOT_GIVEN):
            return "huán"
        if "把" in clause_before and (after in _BACK or last and _tag(after)[0] == "n"):
            return "huán"
    # written, but for the degree words: 时间长了, 有三米长
    if c == "长" and (before in _DEGREE or before in _LASTING
                      or _LENGTH.search(line_before) and after[:1] not in _GROWN):
        return "cháng"
    if c == "干" and before[-1:] in _DRY and after[:1] not in ("什", "嘛", "吗", "啥"):  # not 喝 干什么 drink, why
        return "gān"
    if c == "行":
        if re.search(r"[干做入进转][这那哪]$", line_before):  # 干这行 do this line of work; 这行 alone is "this works"
            return "háng"
        # written: 几行代码 "how many lines of code", 第二行; 星期三行吗 and 五十行不行 "will fifty do" stay
        if before[-1:] in _LINES and word != "五行" and (
                not first or len(word) == 1 and after and after[0] not in _ALL_RIGHT):
            return "háng"
    # written: 两只老虎 "two tigers", 这只猫, 3只猫, and 那 只手 "that hand" as jieba cuts it; 这只是开始 "this is only the
    # beginning" is a phrase
    if c == "只" and (before[-1:] in _COUNT and not first
                      or (before[-1:] in _COUNT or before[-1:] in _WHICH) and (
                          last and _tag(after)[0] in "na" or first and len(word) == 2 and _tag(after) == "n")):
        return "zhī"
    if c == "重" and first and after[:1] in _AGAIN and before[-1:] not in _HEAVY:  # written: 重做一次 "do it again"
        return "chóng"
    # written: 弹着吉他, 不会弹
    if c == "弹" and word != "弹着点" and (first and after.startswith(_PLAYED) or last and before[-1:] in _PLAYS):
        return "tán"
    # written: 系着领带 "wearing a tie", 把衣服从后面系上 "tie it at the back"; 中文系 the Chinese department stays
    if c == "系" and first and not _listed(word) and (
            after in ("着", "紧", "住", "牢") or _TIED.search(clause_before + re.match(r"\w*", line_after)[0])
            or "把" in clause_before and after in ("上", "好", "了")):
        return "jì"
    # written: 睡了一个好觉 "slept well", 补个觉 "catch up on sleep"
    if c == "觉" and last and not _listed(word) and re.search("[睡补]", clause_before):
        return "jiào"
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
    after a number (一个 yí ge, 两个 liǎng ge). A syllable only loses its tone, so Word.roman's letters stay; 一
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


def _above(word: str, after: str, before: str, next_word: str, line_before: str, said: list[str] | None = None) -> str:
    """The pinyin learners see over `word` (its analysis form; `after`: the line after it, for numbers): pypinyin's,
    with polyphones it read alone read from their neighbours (_in_context: `before`, the word before it, "" across a
    mark; `next_word`, likewise after it; `line_before`, the line before it), erhua as an r on the syllable before
    (哪儿 nǎr, 事儿 shìr; 女儿 nǚ'ér keeps its syllable), and an apostrophe before a syllable starting with a, o or e
    inside a word (12 shí'èr, 方案 fāng'àn). Neutral tones are CC-CEDICT's where pypinyin gives a full tone (_neutral).
    `said`: its syllables, for a name of the film's that its translation spells otherwise than pypinyin reads it
    (_as_spelt): they are shown as given, with no rule over them."""
    said = said or _SAID_AS.get(word)
    syllables = said or _pinyin(word, Style.TONE, after)
    if not said and _HAN.fullmatch(word) and len(syllables) == len(word):
        for i, alone in enumerate(_alone(word)):
            if alone and (r := _in_context(word, i, before, next_word, line_before + word[:i], word[i + 1:] + after)):
                syllables[i] = r
        syllables = _neutral(word, syllables, before, after)
    if (len(syllables) > 1 and word.endswith("儿") and syllables[-1] in ("ér", "er")
            and not word.endswith(_ER)):
        syllables = [*syllables[:-2], syllables[-2] + "r"]
    return "".join(("'" + s if i and s[:1] in _VOWEL_START else s) for i, s in enumerate(syllables))


def _letters(syllables: str) -> str:
    """Pinyin as a-z letters (Word.roman's): no tones, ü as u."""
    return re.sub(r"[^a-z]", "", to_normal(syllables, v_to_u=True).lower().replace("ü", "u"))


def _roman(a: str, after: str = "", unread=None) -> str:
    errors = "ignore" if unread is None else lambda chars: "".join(map(unread, chars))
    return re.sub(r"[^a-z]", "", "".join(_pinyin(a, Style.NORMAL, after, errors)).lower().replace("ü", "u"))


def roman(text: str, unread=None) -> str:
    """A word's a-z spelling as said (Word.roman): toneless pinyin, ü as u. A character pypinyin has no reading for has
    none, unless `unread` gives it some (Cantonese's: yue._unread), from the character as pypinyin is given it
    (simplified: 嗰 as 𠮶); the letters of every other character are pypinyin's either way."""
    return _roman(_analysis(text), unread=unread)


_START_DASH = r"^\s*[-–—－]\s*"
_BRACKETS = re.compile(r"[\[【［][^\]】］]*[\]】］]|[(（][^)）]*[)）]")
_MID_DASH = re.compile(r"(?<=(\S))\s+[-–—－](?![-–—－\d])\s*(?=(\S))")


def _rows(text: str) -> tuple[list[str], list[str], list[list[str]]]:
    """The rows of `text` (split by "\\n") that are said, and what was taken out, one name a piece: "bracket" (a note in
    brackets of either width: a sign's translation, a sound, a speaker), "lyric" (a row ♪…♪, also behind a speaker
    dash), "note" (a music note left in a row), "label" (a speaker's dash, at a row's start or a single one after a
    space inside it: 女屍 - 陸光呢; Wi-Fi keeps its hyphen, 他說 ——我 its dash, 气温 -5度 and 2 - 3 their minus).
    And the turns those dashes mark: each a list of the pieces of rows said in it (a row's pieces, joined by spaces,
    are the row)."""
    text, n = _BRACKETS.subn("", text)  # a note may go on over the next row
    rows, names, turns = [], ["bracket"] * n, []
    for row in text.split("\n"):
        row = row.strip()
        if re.fullmatch(r"[♪♫].*[♪♫]|[♪♫]", re.sub(_START_DASH, "", row)):
            names.append("lyric")
            continue
        row, n = re.subn(r"[♪♫]", "", row)
        names += ["note"] * n
        row, dashed = re.subn(_START_DASH, "", row)
        names += ["label"] * dashed
        mid = [m for m in _MID_DASH.finditer(row) if not (m[1].isdigit() and m[2].isdigit())]  # 相差 2 - 3 天: a range
        names += ["label"] * len(mid)
        pieces = [row[a:b].strip(" 　") for a, b in zip([0] + [m.end() for m in mid], [m.start() for m in mid] + [None])]
        for k, piece in enumerate(pieces):
            if piece:
                if not turns or k or (dashed and turns[-1]):
                    turns.append([])
                turns[-1].append(piece)
        for m in reversed(mid):
            row = row[:m.start()] + " " + row[m.end():]
        if row := row.strip(" 　"):
            rows.append(row)
    return rows, names, turns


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
    rows, names, _ = _rows(text)
    return ("\n".join(rows), names) if rows else (text, [])


def turns(text: str) -> list[str]:
    """The speakers' turns of a source line (rows split by "\\n") that shown's speaker dashes mark, each as shown shows
    it, its rows split by "\\n": [] for a line of one turn. A turn starts at a dash at a row's start, unless nothing is
    said before it, and at each dash inside a row (-我 -聽我的: 我 / 聽我的; -健次，等埋\\n我呀\\n-快啲啦 "Kenji, wait / for
    me" "Hurry up": 健次，等埋\\n我呀 / 快啲啦). shown takes the dashes out of the line a learner sees and reads, and
    with them the turns, which the gloss is told (gloss.turns): ingest.spoken_source keeps them beside src.srt."""
    found = _rows(text)[2]
    return ["\n".join(turn) for turn in found] if len(found) > 1 else []


def _words(text: str, cut, said: dict | None = None) -> list[Word]:
    """The words of `text` as `cut` splits its analysis form (jieba.cut, or a film's own: knowing), each with its
    readings. said: the syllables of the film's names that aren't read as pypinyin reads them (_as_spelt), by name."""
    a = _analysis(text)
    folded = text.translate(_WIDE)  # Word.written: the characters as written, numbers read (3点 三点)
    words: list[Word] = []
    lead = ""
    end = 0
    cores = []  # where each word's core is in `a`: (start, end)
    for tok in cut(a):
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
        name = said and said.get(a[k:k + len(core)])
        words.append(Word(lead + piece, core, "", _letters("".join(name)) if name else
                          _roman(a[k:k + len(core)], a[k + len(core):]), "",
                          written=as_written(_numerals(folded[k:k + len(core)], folded[k + len(core):]))))
        lead = ""
    for n, (w, (k, e)) in enumerate(zip(words, cores)):
        w.surface = w.surface.strip()
        before = a[cores[n - 1][0]:k] if n and cores[n - 1][1] == k else ""  # the word just before, with nothing between
        after = a[e:cores[n + 1][1]] if n + 1 < len(cores) and cores[n + 1][0] == e else ""
        reading = _above(a[k:e], a[e:], before, after, a[:k], said and said.get(a[k:e]))
        w.above = reading if reading != a[k:e] else ""
    return words


def tokenize(text: str) -> list[Word]:
    return _words(text, jieba.cut)


# ---------- a film's own words (vocab.py) ----------

# jieba knows its dictionary. A run of characters it can't match it hands to an HMM, which guesses where the words are:
# that keeps an unknown name whole (陆光 Lu Guang, 林贞 Lin Zhen, 襄庄 Xiang Zhuang) and finds slang (床戏 bed scene, 剧透
# spoiler, 爆红 go viral), and it glues neighbours into words that don't exist (问乔苓 "ask" + Qiao Ling, 这新 "this" +
# "new", 本台会 "this station" + "will"). And a name made of a dictionary word is cut at it: 程小时 (Cheng Xiaoshi) as
# 程|小时 "hours". On Link Click S01E01 and S01E02 it guessed 147 words: 65 places of names kept whole, 2 of 8 names
# glued to a neighbour right, 35 of 35 real words, 0 of 175 glues split. With a film's names and a verdict on each
# guess (vocab.py): 65, 8, 31 to 34 and 165 to 171, by which two answers of the model's they are.
_RUN = re.compile(r"[一-鿿]+")
# A guessed word nobody judged is split when the commoner of its first and last characters is in the dictionary more
# often than this: 这新 (261791), 我土, 找个 are split, 床戏, 剧透 and 林真 stay. Glues from 2351 (粉洒 "powder
# sprinkled") up are below it and stay glued; names and words up to 19988 (林真 Lin Zhen), 南琴 at 24296 and 女寝 "girls'
# dorm" at 27951 are kept, and 等会 "in a while" and 两人 "the two" (195934, 313209) are wrongly split.
GLUED = 30000


def _dictionary() -> dict:
    """jieba's own dictionary, word: how often (0 for the start of a word that isn't one). Never written to: every
    job in the process splits with it."""
    jieba.dt.check_initialized()
    return jieba.dt.FREQ


def _is_guess(tok: str, known: dict) -> bool:
    """Whether jieba guessed this token: more than one character, all Han, and no word of `known` (a dictionary)."""
    return len(tok) > 1 and not known.get(tok) and _RUN.fullmatch(tok) is not None


@functools.lru_cache(maxsize=2)
def _film(names: frozenset) -> "jieba.Tokenizer":
    """A tokenizer of its own for a film, with its names (in analysis form) as words. Not jieba's shared one with
    words added: jobs share a process, and one film's 小时 isn't another's."""
    mine = jieba.Tokenizer()
    mine.initialize()
    total = mine.total
    for name in sorted(names):
        mine.add_word(name, 10 ** 6)  # as common as 是: the name wins wherever its characters stand together
    # The words' count as it was: counting the names in makes every other word rarer, and a cut with fewer words win
    # where no name is (with six names, 做得可好了 "it's made really well" went from 可好|了 to 可好了)
    mine.total = total
    return mine


@functools.cache
def _readings(ch: str) -> tuple[tuple[str, str], ...]:
    """Every reading pypinyin has for a character, the usual one first, each (toneless a-z, with its tone): 单 dan
    dān, chan chán, shan shàn. Not a sound without a vowel (嗯 n, ng; 呣 m): no name is spelt with one, and "Han"
    would be 哈嗯 "ha, mm"."""
    out = []
    for toned in pinyin(ch, style=Style.TONE, heteronym=True, v_to_u=True)[0]:
        plain = _letters(toned)
        if re.search("[aeiou]", plain) and plain not in (p for p, _ in out):
            out.append((plain, toned))
    return tuple(out)


def _spells(chars: str, key: str) -> bool:
    """Whether `key` (a-z) is the toneless pinyin of `chars`, by any reading of each."""
    if not chars:
        return not key
    return any(key.startswith(plain) and _spells(chars[1:], key[len(plain):]) for plain, _ in _readings(chars[0]))


def spelt(texts: list[str], keys) -> list[tuple[int, int, int, str]]:
    """Where lines of a film write what its translation spells in pinyin: (line, start, end, key) for each run of 2 to
    4 Han characters in a line of `texts` that a key is the toneless pinyin of. keys: a-z, each a word the translation
    writes with a capital, or two or three of them in a row joined ("chengxiaoshi", "quede"). By any reading of each
    character: a name's 乐 may be Yue, 曾 Zeng, 解 Xie, 单 Shan. The places are the line's own; the characters are
    compared simplified (_analysis), so 陸光 is Lu Guang too."""
    heads: dict[str, list[str]] = {}  # a first syllable: the keys that start with it
    for key in keys:
        for n in range(1, min(len(key), 6) + 1):
            heads.setdefault(key[:n], []).append(key)
    found = set()
    for i, text in enumerate(texts):
        a = _analysis(text)
        for run in _RUN.finditer(a):
            chars, at = run.group(), run.start()
            for k in range(len(chars) - 1):
                for first, _ in _readings(chars[k]):
                    for key in heads.get(first, ()):
                        for n in (2, 3, 4):
                            if k + n <= len(chars) and _spells(chars[k + 1:k + n], key[len(first):]):
                                found.add((i, at + k, at + k + n, key))
    return sorted(found)


def nameable(word: str) -> bool:
    """Whether a string a film's lines write can be a name the tokenizer must be told: 2 to 4 Han characters that are
    no word of the dictionary (朱总 Boss Zhu, 香花草; not 缺德 "wicked", nor 女寝那一碗, a dish's five)."""
    a = _analysis(word)
    return 2 <= len(a) <= 4 and _RUN.fullmatch(a) is not None and not _dictionary().get(a)


def _own(names) -> frozenset:
    return frozenset(_analysis(n) for n in names)


def guessed(text: str, names=()) -> list[str]:
    """The words of `text` jieba guessed (the HMM's, in no dictionary), as the line writes them, once the film's
    `names` are words: what vocab.py asks the model about. With 乔苓 known, 问乔苓 is no guess any more."""
    mine, a, out, end = _film(_own(names)), _analysis(text), [], 0
    for tok in mine.cut(a):
        start, end = end, end + len(tok)
        if _is_guess(tok, mine.FREQ):
            out.append(text[start:end])
    return out


def _unglue(a: str, mine, sure: bool = False) -> tuple[list[str], int]:
    """unglued, of a word in analysis form, by a film's tokenizer."""
    known = _dictionary()
    edge = max(known.get(a[0], 0), known.get(a[-1], 0))
    return (list(mine.cut(a, HMM=False)) if sure or edge > GLUED else [a]), edge


def unglued(word: str, names=(), sure: bool = False) -> tuple[list[str], int]:
    """What becomes of a guessed word nobody judged, and the number it was decided on: how often the dictionary has
    the commoner of its first and last characters. Over GLUED, the word is taken for neighbours glued together and
    cut into the dictionary's words and the film's `names` (这新 as 这|新, 我土, 找个); otherwise it stays (床戏, 剧透,
    林真). sure: it is known not to be one word (the model said so, and gave no parts that spell it), and is cut
    whatever the number."""
    cut, edge = _unglue(_analysis(word), _film(_own(names)), sure)
    parts, at = [], 0
    for part in cut:
        parts.append(word[at:at + len(part)])
        at += len(part)
    return parts, edge


def _as_spelt(name: str, key: str) -> list[str] | None:
    """The syllables of a name as its translation spells it (`key`, a-z), where that isn't how pypinyin reads it: a
    character whose usual reading the spelling doesn't have is read by the one it has (单 as shàn for "Shan", not dān;
    仇 as qiú for "Qiu"). The spelling picks the reading; its tone is pypinyin's for that reading. None where the
    name is read as usual, or the key doesn't spell it."""
    usual = _pinyin(name, Style.TONE)
    if len(usual) != len(name) or _letters("".join(usual)) == key:
        return None

    def read(i: int, rest: str) -> list[str] | None:
        if i == len(name):
            return [] if not rest else None
        mine = (_letters(usual[i]), usual[i])  # as it is read in this name, before the character's other readings
        for plain, toned in (mine, *_readings(name[i])):
            if plain and rest.startswith(plain) and (after := read(i + 1, rest[len(plain):])) is not None:
                return [toned, *after]
        return None

    return read(0, key)


def knowing(names: dict, words: dict | None = None):
    """`tokenize` for a film whose own words are known (vocab.py), as its lines write them.

    names: each a word wherever it stands, whatever the dictionary says (程小时 Cheng Xiaoshi, not 程|小时 "Cheng,
    hours"; 问|乔苓 "ask Qiao Ling", not 问乔苓), with the key its translation spells it by (a-z; "" for a name the
    translation doesn't spell), which its reading follows where pypinyin reads a character of it another way
    (_as_spelt): the pinyin over the name, and its letters (Word.roman), since the spelling is how it is said.
    words: the words jieba guessed in the film (guessed), each with its parts in order: itself when it is one word
    (床戏), else what it is cut into (这|张; a part that is no dictionary word is kept as given). One that isn't
    listed, or whose parts don't spell it, goes by unglued.

    Everything else is tokenize's: the same simplified copy, numerals, readings, polyphones and erhua (_words).
    Names and guesses are matched on the simplified copy, and the words keep the characters as written."""
    own = {_analysis(name): key for name, key in names.items()}
    mine = _film(frozenset(own))
    said = {name: syllables for name, key in own.items() if key and (syllables := _as_spelt(name, key))}
    cuts = {}  # a guessed word, in analysis form: the lengths of its parts
    for word, parts in (words or {}).items():
        if parts and all(isinstance(p, str) and p for p in parts) and "".join(parts) == word:
            cuts[_analysis(word)] = [len(p) for p in parts]

    def cut(a: str):
        for tok in mine.cut(a):
            if not _is_guess(tok, mine.FREQ):
                yield tok
                continue
            at = 0
            for n in cuts.get(tok) or map(len, _unglue(tok, mine)[0]):
                yield tok[at:at + n]
                at += n

    return lambda text: _words(text, cut, said)


compare_key = roman  # a transcript and subtitles are compared as toneless pinyin


# ---------- the source bench: two sources' words compared (debug/compare.py) ----------

# Sentence-final particles written two ways for one word, as the one the bench counts them as: 机会么 and 机会吗 (any
# chance?), 好啦 and 好了, 来嘞 and 来了, 好呀 and 好啊, 嘿呦 and 嘿哟. A word of one of them alone.
_PARTICLE = {"么": "吗", "啦": "了", "嘞": "了", "呀": "啊", "哇": "啊", "呦": "哟"}
# Sounds a voice makes: interjections only (嗯 hm, 呃 uh, 哼 hmph, 唉 sigh, 欸 hey), and ones that are also a
# sentence-final particle (还有啊 "and also"), sounds only at the start of a clause (啊，爸 "ah, Dad")
_SOUNDS = set("嗯呃哼唉欸诶嘿嗷哎噢喔咦唔嘶呜呸")
_SOUNDS_OR_PARTICLES = set("啊呀哇哦嘞呦哟哈呵喽")
# A transcript's line of these alone, its marks aside, is sounds a voice makes (cry): each at a clause's start there,
# so a sound by the bench's measure too, and in traditional characters (誒 嗚 喲 嘍). Not 喂 "hey", a call. In Link
# Click S01E01 to S01E03's transcripts (2026-11-24), 27 lines with no line of the English over them (哈哈 "haha", 哎呦
# "aiyo", 呃，呃 "uh, uh", 啊？ "ah?"); none is where the episodes' Chinese subtitles have words heard nowhere else in
# the transcript, and two are under a line of theirs of a sound alone.
_CRIED = _SOUNDS | _SOUNDS_OR_PARTICLES | set("誒嗚喲嘍")
# A line of these, one to a clause, is a call, kept as 喂 is (嘿！ "hey!", 欸？ "eh?"): Link Click's 哎。; doubled
# (嘿嘿 "heh heh", 哎哎哎) they are sounds.
_CALLS = set("嘿欸诶誒哎")


def cry(text: str) -> bool:
    """Whether a transcript's line is only sounds a voice makes (_CRIED), its marks aside, and no call (_CALLS): 哎呦。,
    哈哈哈。, 呃，呃。; not 喂。 or 嘿！ "hey!", nor 好了，走吧。 "right, let's go."."""
    said = re.sub(r"[\W_]", "", text)
    clauses = [c for c in re.split(r"[\W_]+", text) if c]
    return bool(said) and all(c in _CRIED for c in said) and not all(len(c) == 1 and c in _CALLS for c in clauses)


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


# The words that serve the word before them (particles, aspect and structural marks) and those that serve the word after
# them (prepositions, the passive and disposal marks, adverbs and negations), as the evaluation sets were measured with
# (docs/superpowers/specs/2026-11-22-influence-groups-design.md).
_SERVE_BEFORE = set("的 了 着 过 吧 吗 呢 啊 得 地 啦 嘛 呀 哦 哈 呗 的话 而已".split())
_SERVE_AFTER = set("把 被 在 给 从 对 跟 向 让 都 也 就 还 才 又 再 很 太 不 没 别".split())


def host(cores: list[str], k: int) -> int | None | str:
    """Which word of a line word k serves (Lang.host): for one of _SERVE_BEFORE the word before it, none for the first
    word; for one of _SERVE_AFTER the word after it, none for the last; any other word is left to a question (ASK).
    A word is looked up as _analysis reads its line: in simplified characters, and in traditional text 著 as 着
    outside zhù words."""
    start = sum(map(len, cores[:k]))
    core = _analysis("".join(cores))[start:start + len(cores[k])]
    if core in _SERVE_BEFORE:
        return k - 1 if k else None
    if core in _SERVE_AFTER:
        return k + 1 if k + 1 < len(cores) else None
    return ASK


# The words of grammar that play several roles, each with the roles a gloss of it chooses between (Lang.noted): the
# ones the word glosses' model gave their commonest role whatever the line (README, Evaluation). Each role is the
# gloss to write, a dash, and when the word plays it; a gloss in square brackets is a label. Keyed in simplified
# characters.
# docs/word-gloss-notes.md says how a note is written, and what must be done in the other languages when one changes.
_NOTES = {
    "的": "[modifier] — after an adjective, an amount, a phrase or a clause that describes the noun after it "
          "(最大的梦想, 更多的钱, 我拍的照片, 吃饭的时候); [possessive] — only after a noun or pronoun that owns the noun after "
          "it (他的杯子, 面的味道); [nominalizer] — with no noun after it, standing for the thing or person meant (我的, "
          "她缝的最暖和, 加的是盐); [assertion] — closing a statement, often after 是 or 会 (是昨天拍的, 会好的, 挺好的)",
    "了": "[completed] — between a verb and what follows it in its clause, for an action carried out (哭了一晚, "
          "做了什么); [new situation] — as the last word of a sentence or clause, for how things now stand: a change, "
          "something just understood or decided, time that has passed, with 别 or 不 no longer, with 太 too much "
          "(知道了, 懂了, 好多年了, 别吃了, 太贵了), unless the line only reports that an action was done, which is "
          "[completed] (终于找到了)",
    "吧": "[suggestion] — closing a proposal, a request or a mild command (走吧, 快吃吧); [supposition] — closing a "
          "guess the speaker expects to be right (是你吧, 好多年了吧); [concession] — closing a reluctant yes (好吧)",
    "呢": "[question] — closing a question, or asking the same of someone else (怎么办呢, 你呢); [ongoing] — closing a "
          "statement of what is going on, often with 在, 正 or 着 (他睡觉呢, 等着呢); [emphasis] — closing a statement "
          "that sets someone right (还早呢); [pause] — after a topic in mid-sentence",
    "就": "then — for what follows from a condition or a reason (你去我就去, 那就走吧); right away — for something done "
          "at once, or straight after something else (这就来, 吃完就走); just — limiting (就这些, 就一个); exactly — "
          "pinning down a place, a time or a thing (就在这儿, 就是他); already — for sooner than expected (三岁就会); "
          "[emphasis] — for a stance stressed, where none of the others fits (我就不去)",
    "才": "only then — for later than expected or only on a condition (到家才发); only — for a small amount (才三岁); "
          "just — for a short time ago (才来); [emphasis] — in a retort or a denial (我才不去, 我才没有)",
    "都": "all — summing up the people or things named before it (我们都去, 这些都是); all — after a question word, "
          "for every one there could be (什么都吃, 谁都知道); any — after a question word before a negative, for none "
          "at all (什么都没有, 谁都不信); even — with 连 or an extreme case (连他都知道); not even — with 一 and a "
          "measure before a negative (一点都没有, 一个都不要); already — with 了 closing the clause (都十点了, "
          "都忙一天了)",
    "还": "still — for what goes on (还在, 还是); yet — with 没 or 不, for what has not happened so far (还没, 还不知道); "
          "also — adding (还有, 还要); even more — in a comparison (比他还高); [emphasis] — for surprise or reproach "
          "(你还真去)",
}


def noted(cores: list[str]) -> dict[str, str]:
    """The words of a line that have a note (Lang.noted), each as the line writes it with its note. A word is looked up
    as _analysis reads its line, in simplified characters, as `host` looks its words up."""
    a, out, start = _analysis("".join(cores)), {}, 0
    for core in cores:
        if (note := _NOTES.get(a[start:start + len(core)])) is not None:
            out.setdefault(core, note)
        start += len(core)
    return out


# ---------- a layer's script (langs.in_script) ----------

def _reading_in(script: str, f):
    """`f`, run with _SCRIPT set to `script` while it runs."""
    @functools.wraps(f)
    def run(*args, **kwargs):
        token = _SCRIPT.set(script)
        try:
            return f(*args, **kwargs)
        finally:
            _SCRIPT.reset(token)
    return run


def in_script(script: str) -> dict:
    """The module's functions a Lang carries that read text (all that reach _analysis), each reading it as written in
    `script` ("Hans" or "Hant"): langs.in_script puts them in a Lang. `knowing`'s tokenize too, which vocab.film calls
    long after `knowing` has returned it."""
    def knows(*args, **kwargs):
        return _reading_in(script, knowing(*args, **kwargs))
    functions = {"tokenize": tokenize, "compare_key": compare_key, "spelt": spelt, "nameable": nameable,
                 "guessed": guessed, "unglued": unglued, "knowing": functools.wraps(knowing)(knows),
                 "compare_words": compare_words, "host": host, "noted": noted}
    return {name: _reading_in(script, f) for name, f in functions.items()}
