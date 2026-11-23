"""Prototype (E10): written digits in a Hong Kong Cantonese line -> the string as spoken, in traditional characters.

spoken(text) rewrites only number expressions; everything else is left as written. Rules apply in this order
(each consumes its match, so later rules never see it):

  1. full-width digits/letters to ASCII
  2. fixed tokens: G/F 地下, N/F N樓, 7-11 seven eleven (also beside a Han character, but not before 點 號 日 月 時
     歲: 7-11點 "7 to 11 o'clock"), No.N number N (also after a Han character)
  3. digit strings read digit by digit (2 as 二, 0 as 零): 8-digit phone numbers (with or without a space), 999 /
     any run with a leading 0 (not beside an ASCII colon, nor beside a full-width one between digits: 10：00), 3+
     digits glued to Latin letters (CX888), 3+ digits before 號巴士/號車/號線 or after 搭
  4. clock h:mm or h：mm (two-digit minutes; 10：00 as 10:00, also after a label's ：): hour 2 is 兩點, 13-23 as
     the 12-hour hour; :00 點, :30 點半, a multiple of five from :10 to :50 點 + minutes/5 (3:15 三點三), else 點 +
     minutes + 分 (3:05 三點零五分, 3:17 三點十七分)
  5. scores: n:m or n：m with one-digit m (also after a label's ：), a whole-line n-m, 比 already written -> 比
  6. ranges: n-m / n、m with m = n+1 before a non-digit (2-3個 兩三個)
  7. money: [HK]$ / US$ amounts (蚊 or 美金, a 蚊 written after it said once; N.50 N蚊半, N.D0 N蚊D, 0.D0 D毫),
     amounts before 萬/億
  8. N.D萬 / N.D億 short forms (3.5萬 三萬五)
  9. N% 百分之N; a/b b分之a; -N度 零下N度; °C 度
 10. years: 1000-2999 before 年 digit by digit unless 前/來/左右/間 follows; N月N日 -> 號 (speech says 號)
 11. N.5 before 日 or 年 -> N日半 / N年半 (2.5日 兩日半), not before 日元/日圓 "yen" or 日本; before another time
     noun -> N個半, a 個 written after it said before 半 (1.5小時 一個半小時, 2.5個鐘 兩個半鐘);
     other decimals N點DDD
 12. a number after a space and an English word -> English words (Level 3 Level three); glued -> Cantonese (5G 五G)
 13. cardinals: 10-19 without 一; 21-29 as 廿X (also 21-29萬); a leading 2 before 百/千/萬/億 as 兩; a bare 2
     before a measure word as 兩, but 二 after 第, before 樓/號/月/比/%/., in dates and digit strings

Left alone because the text cannot decide (see results.md): which spoken clock form was used (三點三 or 三點十五分),
24-hour times, 97年 (1997 or 97 years), 2000年, a bare 2 with no measure word (answers 二), room numbers, English or
Cantonese numerals after an English word, 日 or 號 (we say 號), 卅/卌 and the spoken aa6 contraction, short forms
(千二, 兩萬五) when digits are written in full, 兩 or 二 before a non-leading 百. Known miss: 2.5日元 "2.5 yen" reads
兩個半日元, taken for a time noun (as before rule 11 read 日).

Copied from work/chinese-support/experiments/e10-numbers/yue_numbers.py, where it gave the preferred spoken form of 34
of the 36 held-out forms on its first run (results.md there); spans(text) is added below it. Changed since, where a
defect put a wrong reading on a common line, each of the 221 measured forms reading as before: 7-11, N/F and G/F
beside a Han character (去7-11買嘢 "go to 7-Eleven to buy things"), 2.5個鐘 ("two and a half hours", was 兩半個鐘),
$3.50蚊 ("three dollars fifty", was 三蚊半蚊), a time with a full-width colon (３：１５); then 10：00 and 3：05 (were
read digit by digit), 7-11點 "7 to 11 o'clock" and 7-11號 "the 7th to the 11th" (were read as the shop), 佢係No.1
"he's number one" (No. after a Han character), 贏咗2：1 "won 2-1" (a score with a full-width colon), 2.5日 "two and
a half days" and 1.5年 "a year and a half" (were 兩個半日 and 一個半年).
"""
import re

_D = "零一二三四五六七八九"
_WIDE = str.maketrans({c: chr(c - 0xFEE0) for c in [*range(0xFF10, 0xFF1A), *range(0xFF21, 0xFF3B), *range(0xFF41, 0xFF5B)]})
_NOT_MEASURE = set("樓号號月比期屆%.點") | set("十百千萬億")  # 2 before these is 二 (點, 分 handled by the clock/score rules)
_TIME_NOUN = ("小時", "個鐘", "鐘", "日", "年", "個月", "星期", "個星期")
_EN = "zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen " \
      "seventeen eighteen nineteen".split()
_EN_TENS = "_ _ twenty thirty forty fifty sixty seventy eighty ninety".split()


def digits(s: str) -> str:
    return "".join(_D[int(c)] for c in s if c.isdigit())


def _four(n: int, leading: bool) -> str:
    """0 < n < 10000 in characters; `leading`: this group starts the number (10-19 drop 一, 2 before 百/千 is 兩)."""
    out, zero = [], False
    for i, (unit, v) in enumerate(zip(("千", "百", "十", ""), (n // 1000, n // 100 % 10, n // 10 % 10, n % 10))):
        if v == 0:
            zero = bool(out)
            continue
        if zero:
            out.append("零")
            zero = False
        if unit == "十" and v == 1 and not out and leading:
            out.append("十")
        elif v == 2 and unit in ("千", "百") and not out and leading:
            out.append("兩" + unit)
        else:
            out.append(_D[v] + unit)
    return "".join(out)


def cardinal(n: int, two: str = "二", nian: bool = True) -> str:
    """n as a Cantonese numeral. `two`: what a bare 2 is (兩 before a measure word). `nian`: 21-29 as 廿X."""
    if n == 0:
        return "零"
    if n == 2:
        return two
    if nian and 21 <= n <= 29:
        return "廿" + _D[n - 20]
    parts, gap = [], False
    for unit, g in (("億", n // 10 ** 8), ("萬", n // 10 ** 4 % 10 ** 4), ("", n % 10 ** 4)):
        if g == 0:
            gap = bool(parts)
            continue
        if parts and (gap or g < 1000):
            parts.append("零")
        lead = not parts
        parts.append((cardinal(g, "兩", nian) if unit and lead else _four(g, lead)) + unit)
        gap = False
    return "".join(parts)


def _en(n: int) -> str:
    if n < 20:
        return _EN[n]
    if n < 100:
        return _EN_TENS[n // 10] + ("" if n % 10 == 0 else " " + _EN[n % 10])
    return str(n)


def _bare(n: int, before: str, after: str) -> str:
    """A whole number with its neighbours: the 兩/二 choice for a bare 2."""
    nxt = after[:1]
    if n == 2:
        two = "兩" if (nxt and re.match(r"[㐀-鿿]", nxt) and nxt not in _NOT_MEASURE
                      and not before.endswith("第")) else "二"
        if after.startswith("點") and not re.match(r"點\d", after):
            two = "兩"  # 2點 two o'clock
        if nxt and nxt in "百千萬億" and not re.search(r"[\d零一二三四五六七八九十百千萬億]$", before):
            two = "兩"  # 2萬5 兩萬五; but 1萬2千 一萬二千
        return two
    if n == 20 and after.startswith("幾"):
        return "廿"  # 20幾 廿幾
    return cardinal(n)


def _clock(h: int, m: int) -> str:
    if h > 12:
        h -= 12
    hour = "兩" if h == 2 else cardinal(h)
    if m == 0:
        return hour + "點"
    if m == 30:
        return hour + "點半"
    if m % 5 == 0 and 10 <= m <= 50:
        return hour + "點" + cardinal(m // 5, nian=False)
    return hour + "點" + ("零" if m < 10 else "") + cardinal(m, nian=False) + "分"


def _money(amount: str, unit: str) -> str:
    amount = amount.replace(",", "")
    whole, _, cents = amount.partition(".")
    w = int(whole or 0)
    cents = (cents + "00")[:2] if cents else "00"
    if unit == "美金":
        return (cardinal(w, "兩") + ("點" + digits(cents.rstrip("0")) if cents != "00" else "")) + "美金"
    if cents == "00":
        return cardinal(w, "兩") + "蚊"
    if cents[1] != "0":
        return cardinal(w, "兩") + "蚊" + digits(cents[0]) + "毫" + digits(cents[1]) + "仙"
    d = int(cents[0])
    if w == 0:
        return ("兩" if d == 2 else _D[d]) + "毫"
    return cardinal(w, "兩") + "蚊" + ("半" if d == 5 else _D[d])  # 三蚊半, 四蚊七 (個 forms: 三個半, 四個七)


_NUM = r"\d{1,3}(?:,\d{3})+|\d+"


def spoken(text: str) -> str:
    t = text.translate(_WIDE)
    subs = []  # (regex, function(match) -> str), applied in order

    def rule(pattern, fn):
        subs.append((re.compile(pattern), fn))

    # 2. fixed tokens
    # (?<![A-Za-z\d]), not \b: a Han character is a word character, so \b fails between it and a digit or letter
    rule(r"(?<![A-Za-z\d])G/F(?![A-Za-z\d])", lambda m: "地下")
    rule(r"(\d+)/F(?![A-Za-z\d])", lambda m: cardinal(int(m[1]), nian=True) + "樓")
    rule(r"(?<![A-Za-z\d])7-11(?![A-Za-z\d點號日月時歲])", lambda m: "seven eleven")  # 7-11點 "7 to 11 o'clock"
    rule(r"(?<![A-Za-z\d])No\.\s?(\d+)", lambda m: "number " + _en(int(m[1])))
    # 3. digit strings
    rule(r"(?<!\d)\d{4} ?\d{4}(?!\d)", lambda m: digits(m[0]))
    # not the hour or minutes of a time with a full-width colon (10：00); a ： not between digits is a label's (請打：999
    # "please call: 999")
    rule(r"(?<![\d.,:])(?<!\d：)(?:999|0\d+)(?![\d.,:%])(?!：\d)", lambda m: digits(m[0]))
    rule(r"(?<=[A-Za-z])\d{3,}", lambda m: digits(m[0]))
    rule(r"\d{3,}(?=號(?:巴士|車|線))|(?<=搭)\d{3,}", lambda m: digits(m[0]))
    # 4. clock
    # as in rule 3, a ： not between digits is a label's (時間：10：00 "time: 10:00")
    rule(r"(?<![\d:])(?<!\d：)([01]?\d|2[0-3])[:：]([0-5]\d)(?![\d:])(?!：\d)",
         lambda m: _clock(int(m[1]), int(m[2])))
    # 5. scores
    rule(r"(?<![\d:])(?<!\d：)(\d+)[:：](\d)(?![\d:])(?!：\d)", lambda m: cardinal(int(m[1])) + "比" + cardinal(int(m[2])))
    rule(r"^(\d+)-(\d+)$", lambda m: cardinal(int(m[1])) + "比" + cardinal(int(m[2])))
    # 6. ranges
    rule(r"(?<![\d.])(\d)[-、,，](\d)(?=[^\d\s])",
         lambda m: (_bare(int(m[1]), "", "個") + cardinal(int(m[2]))) if int(m[2]) == int(m[1]) + 1 else m[0])
    # 7. money
    rule(r"(?:HK)?\$(\d+(?:\.\d+)?)(?=[萬億])", lambda m: m[1])  # $1.2億: no 蚊, rule 8 reads it
    rule(r"US\$(" + _NUM + r"(?:\.\d+)?)", lambda m: _money(m[1], "美金"))
    rule(r"(?:HK)?\$(" + _NUM + r"(?:\.\d+)?)蚊?", lambda m: _money(m[1], "蚊"))  # $3.50蚊 三蚊半: 蚊 said once
    # 8. N.D萬
    rule(r"(\d+)\.(\d)([萬億])", lambda m: cardinal(int(m[1]), "兩") + m[3] + _D[int(m[2])])
    # 9. percent, fractions, below zero, degrees
    rule(r"(\d+(?:\.\d+)?)\s*[%％]", lambda m: "百分之" + _dec(m[1]))
    rule(r"(?<![\d/])(\d+)/(\d+)(?![\d/])", lambda m: cardinal(int(m[2])) + "分之" + cardinal(int(m[1])))
    rule(r"(?:^|(?<=\s))-(\d+(?:\.\d+)?)(?=度|°)", lambda m: "零下" + _dec(m[1]))
    rule(r"°C", lambda m: "度")
    # 10. years and dates
    rule(r"(?<!\d)([12]\d{3})(?=年(?!前|來|来|左右|間|间))", lambda m: digits(m[1]))
    rule(r"(?<=月)(\d{1,2})日", lambda m: _bare(int(m[1]), "月", "號") + "號")
    # 11. decimals
    # 2.5日 兩日半, 1.5年 一年半; not 日元 日圓 "yen" or 日本 "Japan"
    rule(r"(\d+)\.5(日(?![元圓本])|年)", lambda m: cardinal(int(m[1]), "兩") + m[2] + "半")
    rule(r"(\d+)\.5(?=" + "|".join(_TIME_NOUN) + ")個?",  # 2.5個鐘 兩個半鐘: the 個 written after it said before 半
         lambda m: cardinal(int(m[1]), "兩") + "個半")
    rule(r"(\d+)\.(\d+)", lambda m: _dec(m[0]))
    # 12. English word, space, number
    rule(r"(?<=[A-Za-z] )(\d+)\b", lambda m: _en(int(m[1])))
    # 13. cardinals with context
    rule(_NUM, lambda m: _bare(int(m[0].replace(",", "")), m.string[:m.start()], m.string[m.end():]))

    for rx, fn in subs:
        t = rx.sub(fn, t)
    return t


def _dec(s: str) -> str:
    whole, _, frac = s.partition(".")
    return cardinal(int(whole), nian=True) + ("點" + digits(frac) if frac else "")


def _spoken_or_none(text: str) -> str | None:
    try:
        return spoken(text)
    except Exception:  # a piece cut mid-expression that spoken() cannot read is not a safe cut (none of the 221 forms)
        return None


def _splits_a_word(s: str, k: int) -> bool:
    """A cut at k falls inside a Latin word or a run of digits (2024 stays whole, not 2 and 024)."""
    pair = s[k - 1:k + 1]
    return 0 < k < len(s) and pair.isascii() and (pair.isalpha() or pair.isdigit())


def spans(text: str) -> list[tuple[int, int, str]]:
    """Each place in `text` that spoken() rewrites, as (start, end, said) in code points, in order, not overlapping and
    never empty on the text's side: replacing each text[start:end] by its `said` gives spoken(text).

    spoken() is its own judge of where an expression ends: a position k is a safe cut when spoken(text[:k]) +
    spoken(text[k:]) == spoken(text), and the text between two consecutive safe cuts is a piece said as the matching
    stretch of spoken(text). A piece said differently is a span, less the start and end it shares with what it is said
    as (2個 said 兩個 is the span 2 -> 兩). No cut or trim falls inside a Latin word or a run of digits of the text
    (2024 is not 2 and 024), and no trim leaves a span without text. What the text is said as may be cut anywhere: No.1
    is one span (no shorter piece is said as part of "number one"), and in No.1Alpha "Alpha" is a span's neighbour,
    not part of it."""
    said = spoken(text)
    if said == text:
        return []
    cuts = [(0, 0)]  # (k in text, length of spoken(text[:k]) in said)
    for k in range(1, len(text)):
        head, tail = _spoken_or_none(text[:k]), _spoken_or_none(text[k:])
        if head is not None and tail is not None and head + tail == said and not _splits_a_word(text, k):
            cuts.append((k, len(head)))
    cuts.append((len(text), len(said)))
    out = []
    for (a, x), (b, y) in zip(cuts, cuts[1:]):
        src, dst = text[a:b], said[x:y]
        if src == dst:
            continue
        p = 0
        while p < min(len(src), len(dst)) and src[p] == dst[p]:
            p += 1
        while _splits_a_word(src, p):
            p -= 1
        q = 0
        while q < min(len(src), len(dst)) - p and src[-1 - q] == dst[-1 - q]:
            q += 1
        while _splits_a_word(src, len(src) - q):
            q -= 1
        if p + q == len(src):  # nothing of the text left: keep a neighbouring character in the span
            p, q = (p - 1, q) if p else (p, q - 1)
        out.append((a + p, b - q, dst[p:len(dst) - q]))
    return out


if __name__ == "__main__":
    import sys
    for line in sys.argv[1:]:
        print(line, "->", spoken(line))
