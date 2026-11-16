"""Builds langs/zh_neutral.json, the neutral tones langs/zh.py shows learners, from CC-CEDICT (CC BY-SA 4.0,
ATTRIBUTIONS.md):

    uv run python -m learnsubs.zh_neutral path/to/cedict_ts.u8

cedict_ts.u8 is in https://www.mdbg.net/chinese/export/cedict/cedict_1_0_ts_utf-8_mdbg.zip. Kept: words of two or
more Han characters (simplified) that CC-CEDICT reads one way only and that have a neutral syllable (朋友 péng you,
时候 shí hou). Words it reads more than one way are left out, as they tell senses apart: 东西 dōngxī "east and west",
dōngxi "thing"; 不是 búshì "is not", búshi "fault"; 地方, 多少, 人家, 起来. Proper nouns (capitalised) are kept
only as "names", those holding a kept word, which zh.py leaves as pypinyin reads them: 乌拉特前旗 Wūlātè Qiánqí, a
place, holds 乌拉 wùla, a kind of shoe.
"""
import json
import re
import sys
from collections import defaultdict
from pathlib import Path

from pypinyin.contrib.tone_convert import to_tone

OUT = Path(__file__).parent / "langs" / "zh_neutral.json"


def build(cedict: Path) -> dict:
    text = cedict.read_text(encoding="utf-8")
    date = re.search(r"^#! date=(\S+)", text, re.M)
    read, names = defaultdict(set), set()
    for m in re.finditer(r"^\S+ (\S+) \[([^\]]+)\]", text, re.M):
        word, py = m.groups()
        syllables = py.lower().replace("u:", "ü").split()
        if len(word) < 2 or len(syllables) != len(word) or not re.fullmatch(r"[㐀-鿿]+", word):
            continue
        if py[:1].isupper():
            names.add(word)
            continue
        read[word].add(tuple(s[:-1] if s.endswith("5") else to_tone(s) for s in syllables))
    neutral = lambda s: s != "r" and not re.search(r"[āáǎàēéěèīíǐìōóǒòūúǔùǖǘǚǜ]", s)  # r: erhua, zh.py's own
    words = {w: " ".join(next(iter(r))) for w, r in sorted(read.items())
             if len(r) == 1 and any(map(neutral, next(iter(r))))}
    longest = max(map(len, words))
    names = sorted(n for n in names - words.keys() if any(
        n[i:j] in words for i in range(len(n)) for j in range(i + 2, min(len(n), i + longest) + 1)))
    return {"source": "CC-CEDICT, https://www.mdbg.net/chinese/dictionary?page=cc-cedict",
            "licence": "CC BY-SA 4.0, https://creativecommons.org/licenses/by-sa/4.0/",
            "date": date[1] if date else "", "words": words, "names": names}


if __name__ == "__main__":
    data = build(Path(sys.argv[1]))
    OUT.write_text(json.dumps(data, ensure_ascii=False, indent=0) + "\n")
    print(f"{len(data['words'])} words to {OUT}")
