"""Korean words in the Revised Romanization, as they are pronounced: the reading aid under a Korean line (languages.json
ko `aids.below`, "by": "library").

ko_pron (a port of Wiktionary's ko-pron module) applies the sound changes the RR spells within a word: liaison (많아
mana), nasalisation (없는 eomneun, 합니다 hamnida), the lateral (신라 silla, 들릴 deullil), aspiration (좋다 jota),
palatalisation (같이 gachi), and writes 의 ui, 왜 wae, ㄲ kk, finals k/t/p. Until round 2026-11-18 learners got the
aligner's uroman letters, letter by letter (wai for 왜, coinjong for 초인종 "doorbell", gg for ㄲ): 35% or more of the
words of that round's two Korean films differed from the RR, and in a sample of 100 of their words this had one wrong
(5대5 "5 to 5", whose digits it dropped: now only the Hangul is romanised, the rest kept as written).
"""
import re

from ko_pron import romanise as _romanise

HANGUL = re.compile(r"[가-힣]+")


def romanise(word: str) -> str:
    """The word's Hangul in the RR as pronounced, anything else in it as written; "" where it has no Hangul or the
    library can't read it (a lone jamo, ㅋㅋ)."""
    if not HANGUL.search(word):
        return ""
    try:
        return " ".join(HANGUL.sub(lambda m: _romanise(m[0], "rr").strip(), word).split())
    except Exception:  # ko_pron raises ValueError on what it has no rule for
        return ""
