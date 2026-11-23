"""Simplified Chinese lines in traditional characters, with the gloss model choosing the form wherever a simplified
character has more than one (docs/superpowers/specs/2026-11-23-chinese-varieties-design.md, "Converting").

`s2tw` (han.to_hant) picks one traditional form for each simplified character, by its phrase tables, and is wrong at
0.88 characters per 1,000 of Mandarin subtitles, all at a character with several forms (han.MANY): 面 "face" for 麵
"noodles" in 怎么又是面 "noodles again?", 惡心 for 噁心 "nauseous". Measured on 150 such positions (work/
chinese-support, e4, Q9: the 38 where `s2tw` differed from the official traditional track and 112 where it agreed):
`s2tw` was right at 133 counting variant forms both are written with, the gloss model, choosing among the forms
only, at 145, and it fixed 16 of the 17 where `s2tw` was wrong. About 9% of a Mandarin film's simplified characters
are such positions, so a film's lines are a few requests of ITEMS positions each, asked together.

The model's answer stands only where it is one of that position's forms; every other position, and every line when
the model can't be asked or answers nothing usable, keeps `s2tw`'s character. A rendering is never a reason for a
job to fail: only an offline run's unsent request is raised (credentials.Offline), as vocab.ask raises it."""
import json
import re

from . import vocab
from .credentials import Offline
from .gloss import Tally
from .langs import han

ITEMS = 50  # positions a request: the experiment's batch, at which it measured the model
MAX_TOKENS = 2000  # an answer is about 6 tokens an item

# The experiment's prompt, word for word (Q9), and an item as it wrote one (_item).
PROMPT = """Each item below is a line of Mandarin film subtitles in simplified Chinese, with one character marked like 【这】. \
For each item, choose which traditional Chinese character (Taiwan standard forms) the marked character should be written \
as in that line, from that item's candidates only. Answer with JSON only: {{"answers": {{"1": "字", "2": "字", ...}}}}, one \
candidate for every item number.

{items}"""


def _item(n: int, line: str, pos: int, forms: str) -> str:
    """Item `n` of a prompt: `line` with the character at `pos` marked, and its forms. A cue's line break is shown as
    a space, so that an item stays one line of the prompt; positions are the line's either way."""
    line = line.replace("\n", " ")
    return f'{n}. {line[:pos]}【{line[pos]}】{line[pos + 1:]}  candidates: {" ".join(forms)}'


def _answers(content: str) -> dict | None:
    """The answers object of the model's reply ({"1": "字", ...}), None when the reply holds no JSON object that has
    one (vocab._ask then asks again, with the next seed)."""
    m = re.search(r"\{.*\}", content, re.S)
    if not m:
        return None
    try:
        answers = json.loads(m.group(0)).get("answers")
    except (ValueError, AttributeError):
        return None
    return answers if isinstance(answers, dict) else None


def chosen(lines: list[str], tally: Tally, ask=vocab.ask) -> list[str]:
    """`lines` (simplified) in traditional characters: han.to_hant of each, with the model's choice written at each
    position han.many gives where the model answered with one of that position's forms. As many lines, each as long
    as to_hant makes it. ask: vocab.ask, or a stand-in with its shape; what it spends is added to `tally`.

    A line whose length to_hant changes (never seen on 23,375 lines) is to_hant's alone: its positions would not be
    the simplified line's, and han.rendering drops it anyway."""
    out = [han.to_hant(line) for line in lines]
    places = [(i, pos, forms) for i, line in enumerate(lines) if len(out[i]) == len(line)
              for pos, forms in han.many(line)]
    if not places:
        return out
    batches = [places[k:k + ITEMS] for k in range(0, len(places), ITEMS)]
    prompts = [(PROMPT.format(items="\n".join(_item(n, lines[i], pos, forms)
                                              for n, (i, pos, forms) in enumerate(batch, 1))), MAX_TOKENS, _answers)
               for batch in batches]
    try:
        answers, why = ask(prompts, tally)
    except Offline:
        raise
    except Exception as e:  # ask is vocab.ask, which reports failures rather than raising them; a stand-in may not
        answers, why = [None] * len(prompts), f"{type(e).__name__}: {e}"
    written = [list(line) for line in out]
    unanswered = 0
    for k, batch in enumerate(batches):
        answer = (answers[k] if k < len(answers) else None) or {}
        for n, (i, pos, forms) in enumerate(batch, 1):
            pick = answer.get(str(n))
            if isinstance(pick, str) and len(pick) == 1 and pick in forms:
                written[i][pos] = pick
            else:
                unanswered += 1
    if why or unanswered:
        print(f"  traditional characters: the model chose at {len(places) - unanswered} of {len(places)} places with "
              f"several forms, and s2tw's characters stand at the rest{f' ({why})' if why else ''}")
    return ["".join(line) for line in written]
