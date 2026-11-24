"""Word glosses: for each spoken word of a translation's units, what it means in its line, in the translation's
language, as short as it can be.

Asked of the chat model the line gloss uses (gloss.MODEL, with its settings), BATCH units at a time, each with its
spoken text, its translation and its spoken words. The prompt asks for the word itself as it is used in its line,
not the phrase it stands in or the translation's wording; a word of grammar gets the role it plays in that line, in
square brackets, in the translation's language; and the prompt names the script to write in, as the line gloss's does.
A word that plays several roles (Chinese 的, Japanese の) is known to get its commonest one whatever its line, so a
spoken language may bring a note for each such word, the roles to choose between (Lang.noted): the prompt carries the
notes of the words among its own lines, and no others. The notes give their glosses in English (NOTED_IN), and told
so for a translation in another language they come back in the answers, English labels among German glosses. So a
translation in another language is told each note as its language has it written (langs/noted.py: the glosses and
when each role is played, in the language's own words). A note the language doesn't have, or has from English that
has since changed, falls back (_told): where its roles are all labels (Chinese 的 了 吧 呢), one request first asks
for the labels of such notes in the translation's language, and they are told with those; a note with a word among
its glosses ("to", "then") is not told, since a word for a role is not rightly put into another language without its
line. That request is asked again with seeds 1 and 2 where its answer is not one label a role, in the translation's
script; when none is, or it fails, those notes are not told either, and the lines are asked about as they were
before there were notes.

The translation's script is its TrLang's: its language's, its region's, or for supplied Chinese subtitles the one
their lines are in (langs.translation), so traditional subtitles get theirs in traditional.

An answer has a line for a unit when it has one list for each line and that unit's has one string for each of its
spoken words. Its lines are taken when they are in the translation's script (langs.wrong_script), and the units
whose lines aren't right are asked again, as a batch of their own. An answer with no list for each line, or none of
its lines right, is asked again with seeds 1 and 2, and then its batch is halved, the halves asked together, down to
one unit. An answer in another script is asked again with the seeds too; when the last of those is still, it is
taken without the lines that are in another script on their own, and without any when the lines left are, together
(as a batch of Serbian in Latin letters is). It is never halved: a smaller batch has fewer letters to judge.

A Cantonese film's lines glossed in Chinese have a fault of their own: the model answers a whole batch with its
Cantonese words copied as their own glosses (咗 "(done)" glossed 咗, 但係 "but" 但係), which no reader of Chinese can
use. Asked for "Chinese" in traditional characters it did so in 9 of 12 batches of Another World's subtitles, in
simplified in 8 of 112; asked for standard written Chinese with a rule against it (_prompt), in 1 of 12, and in
simplified in none of 11 (2026-11-24, work/another-world-cc/fix2/t1, scratch that may not last). An answer with 3 or
more words only Cantonese writes (but those standard Chinese writes too: 關係 "relation", 嘛, 咪) that glosses half
or more of them as themselves (_copying) is asked again as one in another script is. The last answer, rejected for
either, is taken without the lines in another script on their own and without those that copy 2 or more such words,
half or more of theirs (_kept), and without any when what is left fails either together. Each answer asked again for
either is traced (`wordgloss.again`, `why` "script" or "copies"), and each batch whose last answer is taken
(`wordgloss.dropped`, with `lines`: what it lost lines for, both where it lost them for both), with the translation's
directory (`dir`), as the log says.

Now and then the model answers a batch with its labels in English whatever it is told, for a language in Latin letters
too, which no script shows. Where a word's note was told in the translation's language, a gloss of that word that is
one of the note's labels in English, and not one the language writes the same, is such a label (_english): an answer
with any is asked again with the seeds, and when each has some, the one with the fewest is taken as it is. A label
on a word without a note, and a word in English, are not judged: nothing says what the language would have written.
A gloss in Latin script of Han characters alone, the word copied as its own gloss (_stray: Another World's particles
𡁜 and 𠸏), counts with those labels: asked again, its batch came back with both as labels.

A noted word's label is also written in other forms now and then, a batch at a time: in other brackets (［断定］),
without its brackets (断言), or with a word glued or spaced before or after it (的[修饰], 吧 [suggestion], 의 [소유]).
Each such gloss is mended to the label as the request was told it (_mended), when the answer is read, so the cache
keeps the answer as it came. Nothing else changes: a label the note doesn't list (喎 [question] on a question) is
often a fine gloss and stays as written, as does a plain word. On the saved answers of 2026-11-24 these forms were 7.0%
of the noted tokens into Chinese (Cantonese) and 11% into Korean (Japanese), and a check that asked again for any
label the note doesn't list would have fired on up to 57% of batches, most of them on fine glosses; so the forms are
mended, not asked about again.

Glosses are best effort: a unit that never gets a line that is taken, and the units of a request that fails (a
transport failure after gloss.post's retries, a refusal, or an offline run that lacks the answer), get none, and
nothing is raised for them. None are asked for a translation of unknown language or in the spoken language itself
(asked says which are).
"""
import asyncio
import dataclasses
import hashlib
import json
import re
from pathlib import Path

import httpx

from . import langs, trace
from .langs import han, noted
from .gloss import EXTRA, MODEL, Tally, post
from .credentials import is_offline, provider, sending

CACHE = Path("work/cache/wordgloss")
BATCH = 20  # units per request
ASKS = 3  # a batch's answers, with seeds none, 1 and 2, before it is halved or taken with what is wrong in it
COPIED = 0.5  # the share of an answer's Cantonese-only words glossed as themselves at which it is asked again (_copying)
JUDGED_COPIES = 3  # Cantonese-only words: with fewer, an answer's copies say nothing (_copying)
LINE_COPIES = 2  # a last answer's line copying fewer Cantonese-only words than this keeps its glosses (_uncopied)
# Words yue.marked counts that standard written Chinese writes too, and that may gloss as themselves: 係 in 關係
# "relation" and 係數 "coefficient", and 嘛 and 咪, Mandarin's as well (a particle; "meow"). The Mandarin guard
# (yue.heard) counts them still. A known blind spot: in Another World 咪 was Cantonese's every time ("don't", "isn't
# it": 34 places in one job and 32 in the other, every one glossed properly in the third run), and the first run
# copied it 3 times, which this check doesn't see.
_SHARED = re.compile(r"關係|係數|[嘛咪]")

PROMPT = """These are lines of a {L} film with their {T} translation, each split into its {L} words. For people learning {L}, write a gloss of every word: what that word means in this line, in {T}, as short as it can be (one to three words). Write the {T} in {S}{says}.
- A word of grammar with no meaning of its own (a particle, a marker, an auxiliary) gets the role it plays in this line, in square brackets, written in {T} like every other gloss and as short as it can be (in English such labels would be [topic], [object], [question], [completed], [possessive]). The same word can play different roles in different lines: say this line's, not its most common one.
- Gloss the word itself, as it is used here, not the whole phrase it stands in; where the translation words it loosely, give what the word means, not the translation's wording.
- A name is written as the translation writes it.
{rule}{notes}Answer in JSON: {{"lines": [[gloss, gloss, ...], ...]}}: {n} lists in order, each with exactly one gloss for each word of its line.

{lines}"""


# A Cantonese film's lines glossed in Chinese (_written): the target named as the written language, and a rule
WRITTEN = "standard written Chinese"
WRITTEN_SAYS = ": 書面語, Chinese as it is written for Mandarin, not written Cantonese"
WRITTEN_RULE = ("- The lines are spoken Cantonese and the glosses standard written Chinese: a word only Cantonese writes is "
                "glossed with the written-Chinese word for it, never with itself ({examples}); a word of grammar gets its "
                "role, as above.\n")
WRITTEN_EXAMPLES = {"Hant": "喺 → 在, 唔 → 不, 佢哋 → 他們, 冇 → 沒有", "Hans": "喺 → 在, 唔 → 不, 佢哋 → 他们, 冇 → 没有"}


NOTES = """- Some words of these lines play more than one role, and each of those is listed here with the roles to choose between. Read the word's line, decide which of its roles it plays there, and gloss it with that role, written in {T}. Each role is given as the gloss to write, then a dash, then when the word plays that role, with examples in round brackets. A gloss in square brackets is a label, and keeps its brackets. Where such a word is an ordinary word with a meaning of its own in its line, gloss that meaning instead.
{notes}
"""


NOTED_IN = "en"  # the language the notes give their glosses in

LABELS = """These are labels for the roles that {L} words of grammar play, written for people learning {L}, each with when the word plays that role. Write each label in {T}, in {S}, as short as it can be (one or two words), in square brackets. None stays in English, unless {T} writes the word the same way. Answer in JSON: {{"labels": [label, label, ...]}}: {n} strings in order.

{rows}"""


def _needed(lang, units) -> dict[str, str]:
    """The notes `lang` has for the words of `units` (Lang.noted), each with the first word it is for, as its line
    writes it; in the order the lines first have them."""
    needed = {}
    if lang.noted:
        for u in units:
            for word, note in lang.noted([w["core"] for w in u["src_words"]]).items():
                needed.setdefault(note, word)
    return needed


def _labelled(note: str, labels: list[str]) -> str:
    """A note of labels as it is told with `labels` for its roles' own, in order, wherever the note names them."""
    for (own, _), label in zip(noted.roles(note), labels, strict=True):
        note = note.replace(own, label)
    return noted.note(noted.roles(note))


def _taken(res, rows, tr) -> list[str] | None:
    """The labels an answer gives the notes' roles (`rows`, each (word, label, when)), each in square brackets
    whether or not the answer put it in them; None when it is not one a role, each of one line and without the marks
    a note is told with, or they are in another script (langs.wrong_script)."""
    try:
        content = res["choices"][0]["message"]["content"]
        labels = json.loads(re.search(r"\{.*\}", content, re.S).group(0))["labels"]
    except Exception:
        return None
    if not (isinstance(labels, list) and len(labels) == len(rows) and all(isinstance(g, str) for g in labels)):
        return None
    labels = [g[1:-1].strip() if g[:1] == "[" and g[-1:] == "]" else g for g in (g.strip() for g in labels)]
    if not all(re.fullmatch(r"[^\[\]\n;—]+", g) for g in labels):
        return None
    return None if langs.wrong_script(tr.code, [" ".join(labels)], tr.script) else [f"[{g}]" for g in labels]


def _rendered(note: str) -> str:
    """A note written in simplified characters in traditional (han.to_hant), but for its examples in round brackets,
    which are the spoken language's as written (東京の大学, 友達に会う: not 大學, 會う)."""
    return "".join(part if part.startswith("(") else han.to_hant(part) for part in re.split(r"(\([^()]*\))", note))


async def _told(client, sem, lang, tr, units, tally, failed) -> dict[str, str]:
    """The notes the requests for `units` are told, by the note as `lang` gives it: each as it is for a translation
    in the notes' language; otherwise as the translation's language has it written, and for a note it hasn't, as
    _labels gives it. failed: what stopped a request, when one failed. A translation in a region's script (tr.script:
    Taiwan's traditional, where zh's notes are written in simplified) is told its language's notes in that script
    (_rendered): they name grammar, whose words the mainland and Taiwan share."""
    needed = _needed(lang, units)
    if tr.code == NOTED_IN:
        return {note: noted.note(noted.roles(note)) for note in needed}
    written = noted.told_in(lang.code, tr.code)
    if tr.script != langs.REGISTRY[tr.code]["script"]:
        written = {own: _rendered(note) for own, note in written.items()}
    told = {note: written[note] for note in needed if note in written}
    rest = {note: word for note, word in needed.items() if note not in told}
    return told | await _labels(client, sem, lang, tr, rest, tally, failed)


async def _labels(client, sem, lang, tr, needed, tally, failed) -> dict[str, str]:
    """Those of the notes `needed` (each with a word it is for) whose roles are all labels, by the note, with their
    labels in the translation's language as one request gives them (the module's docstring); none when that request
    gives none. failed: what stopped the request, when it failed."""
    needed = {note: word for note, word in needed.items() if all(gloss.startswith("[") for gloss, _ in noted.roles(note))}
    if not needed:
        return {}
    rows = [(word, gloss, when) for note, word in needed.items() for gloss, when in noted.roles(note)]
    prompt = LABELS.format(L=lang.name, T=tr.name, S=langs.script_name(tr), n=len(rows),
                           rows="\n".join(f"{i}: {word}: {gloss} — {when}" for i, (word, gloss, when) in enumerate(rows)))
    body = {"model": MODEL, "messages": [{"role": "user", "content": prompt}],
            "response_format": {"type": "json_object"}, "temperature": 0, "max_tokens": 8000, **EXTRA}
    unkept = False  # in an offline run: a request wasn't in the cache (as in _batch)
    for attempt in range(ASKS):
        if attempt:
            body["seed"] = attempt
        path = CACHE / f"{hashlib.sha256(json.dumps(body, sort_keys=True).encode()).hexdigest()}.json"
        if path.exists():
            try:
                res = json.loads(path.read_text())
            except Exception:
                res = None
        elif is_offline():
            unkept = True
            continue
        else:
            try:
                sending("wordgloss")
                res = await post(client, sem, body, "wordgloss")
                tally.add(res)
            except Exception as e:
                failed.append(str(e))
                return {}
        if (labels := _taken(res, rows, tr)) is not None:
            path.write_text(json.dumps(res))
            told, at = {}, 0
            for note in needed:
                n = len(noted.roles(note))
                told[note] = _labelled(note, labels[at:at + n])
                at += n
            return told
    if unkept:
        try:
            sending("wordgloss")  # offline: the run that paid asked, with a request not in the cache (counted)
        except Exception as e:
            failed.append(str(e))
    else:
        print(f"  word glosses: asked without notes, their labels not given in {tr.name} {ASKS} times", flush=True)
    return {}


def _notes(lang, tr, units, told) -> str:
    """The prompt's part for the words of `units` that `lang` has notes for, each once, in the order the lines first
    have them, as `told` gives each note (_told); empty when there are none. A note the lines have under more than one
    spelling (Cantonese 啦 and 喇) is told once, under each of them."""
    spellings = {}
    for u in units:
        for word, note in lang.noted([w["core"] for w in u["src_words"]]).items() if lang.noted else ():
            if note in told and word not in spellings.setdefault(note, []):
                spellings[note].append(word)
    if not spellings:
        return ""
    return NOTES.format(L=lang.name, T=tr.name, notes="\n".join(f"  {', '.join(words)}: {told[note]}"
                                                                for note, words in spellings.items()))


def _written(lang, tr) -> bool:
    """Whether `lang`'s lines are glossed in standard written Chinese: a Cantonese film's glossed in Chinese, in
    either script, a region's or none."""
    return lang.code == "yue" and tr.code == "zh"


def _prompt(lang, tr, units, told) -> str:
    """The request for a batch of `units`. A Cantonese film's glossed in Chinese (_written) names the target as
    standard written Chinese (書面語) and says that a word only Cantonese writes is glossed with the written word for
    it, with examples in the asked script: asked for in traditional as "Chinese", the model copied the Cantonese words
    as their own glosses in 9 of 12 batches of Another World's subtitles, and in 1 of 12 asked so (variants V0 and V3,
    2026-11-24, in the scratch folder work/another-world-cc/fix2/t1, which may not last: try_prompt.py and its
    output). Every other pair's request is as it was."""
    written = _written(lang, tr)
    if written:
        tr = dataclasses.replace(tr, name=WRITTEN)  # named so in the notes' part too, as the requests measured were
    oneline = lambda text: text.replace("\n", " ")
    lines = "\n".join(f"{i}: {oneline(u['src_text'])}\n"
                      + f"   translation: {oneline(u['tr_text'])}".rstrip() + "\n"  # empty, without translated words
                      + f"   words: {json.dumps([w['core'] for w in u['src_words']], ensure_ascii=False)}"
                      for i, u in enumerate(units))
    return PROMPT.format(L=lang.name, T=tr.name, S=langs.script_name(tr), n=len(units), lines=lines,
                         notes=_notes(lang, tr, units, told), says=WRITTEN_SAYS if written else "",
                         rule=WRITTEN_RULE.format(examples=WRITTEN_EXAMPLES[tr.script]) if written else "")


def _lines(res, units) -> list[list[str] | None] | None:
    """An answer's glosses, one list a unit: each stripped and as long as its unit's spoken words, None for a unit
    whose list isn't that (too short or long, or not of strings); None when the answer has no list for each line."""
    try:
        content = res["choices"][0]["message"]["content"]
        lines = json.loads(re.search(r"\{.*\}", content, re.S).group(0))["lines"]
    except Exception:
        return None
    if not (isinstance(lines, list) and len(lines) == len(units)):
        return None
    return [[s.strip() for s in g] if isinstance(g, list) and len(g) == len(u["src_words"])
            and all(isinstance(s, str) for s in g) else None for g, u in zip(lines, units)]


def _english(lang, tr, units, told) -> dict[str, set[str]]:
    """For each word of `units` whose note is told in another language than the notes' own (NOTED_IN), the labels the
    note has in its own language that it isn't told with: a gloss of the word that is one of them is in English."""
    out = {}
    if tr.code != NOTED_IN and lang.noted:
        for u in units:
            for word, own in lang.noted([w["core"] for w in u["src_words"]]).items():
                if own in told and word not in out:
                    out[word] = ({g for g, _ in noted.roles(own) if g.startswith("[")}
                                 - {g for g, _ in noted.roles(told[own])})
    return out


def _lapses(english, units, lines) -> int:
    """How many glosses of `lines` are a noted word's label in English (_english)."""
    return sum(g in english.get(w["core"], ()) for u, glosses in zip(units, lines) if glosses is not None
               for w, g in zip(u["src_words"], glosses))


def _stray(lang, tr, units, lines, told) -> int:
    """How many glosses of `lines`, as _mended leaves them, hold a Han character and not a Latin letter, in a
    translation whose script writes no Han (langs.stray_han): nothing its reader can read, the word copied as its own
    gloss (Another World's particles 𡁜 and 𠸏, glossed as themselves: 2 of 9,133 saved Cantonese word glosses into
    English, 2026-11-24, work/another-world-cc/p2). A word written beside its label is not one: a noted word's is
    mended to the label (吧 [suggestion]), and another's (着 [continuous], 3 of Link Click's 1,092 Mandarin ones) has
    the label to read; asked again, that batch came back with 2 of the 3 as bare labels and the third as 着 alone."""
    return sum(langs.stray_han(tr.script, [g]) and not re.search(r"[A-Za-zÀ-ɏ]", g)
               for glosses in _mended(lang, units, lines, told) if glosses is not None for g in glosses)


def _faults(n: int, han: int) -> str:
    """What is wrong with an answer of `n` labels in English and `han` glosses of a Han character alone, for the log."""
    return " and ".join([f"{n} label{'s' if n != 1 else ''} in English"] * bool(n)
                        + [f"{han} gloss{'es' if han != 1 else ''} in Han characters alone"] * bool(han))


_OTHER_BRACKETS = str.maketrans("［］【】（）", "[][]()")


def _mend(gloss: str, told: set[str]) -> tuple[str, int]:
    """A noted word's gloss with a label the request was told (`told`, each in square brackets) mended to that label
    as told, and which way (_mended): 1, the label in other brackets (［断定］, (assertion)); 2, the label without
    brackets; 3, the label with other text glued or spaced before or after it (的[修饰], of [modifier]). Otherwise
    the gloss as it is, and 0: a label the note doesn't list, a plain word, a gloss holding two told labels."""
    if gloss in told:
        return gloss, 0
    plain = gloss.strip().translate(_OTHER_BRACKETS)
    if (m := re.fullmatch(r"[\[(]([^\[\]()]+)[\])]", plain)) and f"[{m.group(1).strip()}]" in told:
        return f"[{m.group(1).strip()}]", 1
    if f"[{plain}]" in told:
        return f"[{plain}]", 2
    inside = [label for label in told if label in plain.replace("(", "[").replace(")", "]")]
    if len(inside) == 1:
        return inside[0], 3
    return gloss, 0


def _mended(lang, units, lines, told, counts=None) -> list[list[str] | None]:
    """lines, a list a unit (None for one without glosses), with the gloss of each spoken word that is a noted word
    whose note the request was told (`told`, _told) mended as _mend says, with the labels as the request was told them
    (in the translation's language, a region's rendering included). A noted word is one `lang.noted` gives at its
    place, its neighbours beside it (Cantonese 呢 "this" before a measure word has no note); a word glued to a
    particle (得啦) is none. counts: incremented at each way of mending, when given."""
    out = []
    for u, glosses in zip(units, lines):
        cores = [w["core"] for w in u["src_words"]]
        if glosses is None or not lang.noted or not (notes := lang.noted(cores)):
            out.append(glosses)
            continue
        glosses = list(glosses)
        for k, core in enumerate(cores):
            own = notes.get(core)
            if own is None or own not in told or core not in lang.noted(cores[max(k - 1, 0):k + 2]):
                continue
            glosses[k], way = _mend(glosses[k], {g for g, _ in noted.roles(told[own]) if g.startswith("[")})
            if counts is not None and way:
                counts[way] = counts.get(way, 0) + 1
        out.append(glosses)
    return out


def _cantonese_only(word: str) -> bool:
    """Whether `word` is one only Cantonese writes (yue.marked) once the words standard Chinese shares (_SHARED) are
    taken out of it."""
    from .langs import yue
    return yue.marked(_SHARED.sub("", word))


def _copies(lang, tr, units, lines) -> tuple[int, int]:
    """How many spoken words of `lines`' units that only Cantonese writes (_cantonese_only) are glossed as themselves,
    in either Han script (但系 for 但係 "but"), and how many such words have glosses: both 0 but for a Cantonese film's
    lines glossed in Chinese. A word both write (我 "I", 國王 "king", 關係 "relation", a name) is not counted: it may
    rightly gloss as itself, as 57% of all the word glosses _copying's measure took did."""
    if lang.code != "yue" or tr.code != "zh":
        return 0, 0
    pairs = [(w["core"], g) for u, glosses in zip(units, lines) if glosses is not None
             for w, g in zip(u["src_words"], glosses) if _cantonese_only(w["core"])]
    return sum(han.to_hans(g) == han.to_hans(w) for w, g in pairs), len(pairs)


def _copying(lang, tr, units, lines) -> str | None:
    """Why `lines` gloss their Cantonese words as themselves (_copies: COPIED of them or more, of JUDGED_COPIES or
    more), or None. Measured on the saved full-batch answers for Another World's Chinese subtitles, both jobs of two
    runs (work/another-world-cc/fix2/t1, small.py, 2026-11-24, scratch that may not last): the 38 answers that copied
    copied 57.5 to 100% of such words (23 of 40 the least), and had 13 or more of them; the 104 answers of the first
    run, which no copy check chose, copied at most 32% (12 of 37), 42 of 3,038 such words in all (1.4%), most of them
    咗 "(done)", 唔 "not" and 嘅 "'s". The minimum is set by whole answers, each side of it: the second run's log shows
    small answers copying every such word they had, 3, 6, 7, 8 and 9 of them ("3 of 3", "6 of 6", and a batch of 6
    lines that got none after 3 asks), and wrongly judged ones with 1 and 2 (咗 in 我食咗飯 "I ate" copied, "1 of 1",
    cost three requests and its good glosses). So an answer with fewer than 3 is not judged; one with 3, 佢哋/冇/嘢
    "they have nothing to eat" glossed as themselves, is asked again. A wrong judgement costs a cheap request or two
    for a small batch; a last answer's line is lost only for 2 or more copies (_uncopied)."""
    copied, counted = _copies(lang, tr, units, lines)
    if counted >= JUDGED_COPIES and copied >= COPIED * counted:
        return f"{copied} of {counted} Cantonese words glossed as themselves"
    return None


def _uncopied(lang, tr, units, lines) -> list[list[str] | None] | None:
    """lines without the glosses of each unit whose line glosses LINE_COPIES or more of its Cantonese words as
    themselves, and half or more of them, a unit already without (None) staying so; None when the lines left still
    copy, together (_copying). One copied word is not enough to lose a line for: of the 2,486 lines with such words in
    the answers taken (both runs, small.py), 50 copied half or more of theirs, 37 of them one word (咗 alone, 1 of 1
    or 1 of 2), and 13 two or more; of the 549 such lines of the answers that copied, 530 and 325."""
    def copies(u, g):
        copied, counted = _copies(lang, tr, [u], [g])
        return copied >= LINE_COPIES and copied >= COPIED * counted

    kept = [g if g is not None and not copies(u, g) else None for u, g in zip(units, lines)]
    if _copying(lang, tr, units, kept):
        return None
    return kept


def _kept(lang, tr, units, lines) -> tuple[list[list[str] | None] | None, list[str]]:
    """A last answer's lines as they are taken, whichever check rejected it: without those in another script
    (_in_script) and without those that copy their Cantonese words (_uncopied), None when the lines left fail either
    together; and what lines were dropped for, "script" and "copies", in that order."""
    in_script = _in_script(tr, lines)
    if in_script is None:
        return None, ["script"]
    lost = lambda kept, was: any(k is None and w is not None for k, w in zip(kept, was))
    why = ["script"] * lost(in_script, lines)
    kept = _uncopied(lang, tr, units, in_script)
    return kept, why + ["copies"] * (kept is None or lost(kept, in_script))


def _in_script(tr, lines) -> list[list[str] | None] | None:
    """lines without the glosses of each unit whose line is in another script on its own (langs.wrong_script), a
    unit already without (None) staying so; None when the lines left are in another script together."""
    kept = [g if g is not None and not langs.wrong_script(tr.code, [" ".join(g)], tr.script) else None for g in lines]
    if langs.wrong_script(tr.code, [" ".join(g) for g in kept if g is not None], tr.script):
        return None
    return kept


async def _batch(client, sem, lang, tr, units, told, tally, failed, directory=None) -> list[list[str] | None]:
    """The glosses of each unit, None for one that got none, as the module's docstring says they are taken. told: the
    notes its requests are told (_told). failed: what stopped each request that failed. directory: the translation's
    directory's name, which its trace notes carry as `dir` (debug/query tells the translation by it)."""
    body = {"model": MODEL, "messages": [{"role": "user", "content": _prompt(lang, tr, units, told)}],
            "response_format": {"type": "json_object"}, "temperature": 0, "max_tokens": 16000, **EXTRA}
    # (where it would be kept, the answer, its glosses, "script" or "copies"): the last answer in another script or
    # glossing its Cantonese words as themselves (_copying)
    rejected = None
    english = _english(lang, tr, units, told)
    # (how many, where it would be kept, the answer, its glosses, what): the answer with the fewest labels in English
    # and glosses holding a Han character (_stray), together
    lapsed = None
    unkept = False  # in an offline run (the debugger's): a request of this batch's wasn't in the cache
    for attempt in range(ASKS):
        if attempt:
            body["seed"] = attempt  # vary the request so the next isn't the same
        path = CACHE / f"{hashlib.sha256(json.dumps(body, sort_keys=True).encode()).hexdigest()}.json"
        if path.exists():
            try:
                res = json.loads(path.read_text())
            except Exception:
                res = None
        elif is_offline():
            # Not asked. An answer that wasn't taken was never kept, so the run that paid asked again, and kept the
            # answer it took under that request (the next seed's), or under those of the halves: they are looked for
            # there, as that run went.
            unkept = True
            continue
        else:
            try:
                sending("wordgloss")
                res = await post(client, sem, body, "wordgloss")
                tally.add(res)
            except Exception as e:
                failed.append(str(e))
                return [None] * len(units)
        lines = _lines(res, units)
        if lines is None or all(g is None for g in lines):
            continue
        if off := langs.wrong_script(tr.code, [" ".join(g) for g in lines if g is not None], tr.script):
            why = "script"
        elif off := _copying(lang, tr, units, lines):
            why = "copies"
        if off:
            if attempt < ASKS - 1:
                trace.note("wordgloss.again", dir=directory, t0=units[0].get("start"), t1=units[-1].get("end"),
                           units=len(units), why=why, text=off, seed=body.get("seed"))
                print(f"  word glosses: asked again, {off}", flush=True)
            rejected = path, res, lines, why
            continue
        n, han = _lapses(english, units, lines), _stray(lang, tr, units, lines, told)
        if n or han:
            if attempt < ASKS - 1:
                print(f"  word glosses: asked again, {_faults(n, han)}", flush=True)
            if lapsed is None or n + han < lapsed[0]:
                lapsed = n + han, path, res, lines, _faults(n, han)
            continue
        path.write_text(json.dumps(res))
        return await _rest(client, sem, lang, tr, units, told, lines, [g is None for g in lines], tally, failed,
                           directory)
    if lapsed:
        _, path, res, lines, what = lapsed
        path.write_text(json.dumps(res))
        print(f"  word glosses: taken with {what}", flush=True)
        return await _rest(client, sem, lang, tr, units, told, lines, [g is None for g in lines], tally, failed,
                           directory)
    if rejected:
        path, res, lines, why = rejected
        path.write_text(json.dumps(res))
        kept, lost = _kept(lang, tr, units, lines)
        dropped = len(units) if kept is None else sum(k is None and g is not None for k, g in zip(kept, lines))
        trace.note("wordgloss.dropped", dir=directory, t0=units[0].get("start"), t1=units[-1].get("end"),
                   units=len(units), why=why, dropped=dropped, lines=lost)
        # what the log says the lines were dropped for: both, where the answer lost lines for both
        what = " and ".join({"script": "in another script", "copies": "glossing their Cantonese words as themselves"}[r]
                            for r in lost or [why])
        if kept is None:
            print(f"  word glosses: none for {len(units)} lines, {what} {ASKS} times", flush=True)
            return [None] * len(units)
        print(f"  word glosses: none for {dropped} of {len(units)} lines, {what} {ASKS} times", flush=True)
        return await _rest(client, sem, lang, tr, units, told, kept, [g is None for g in lines], tally, failed,
                           directory)
    if len(units) > 1:
        h = len(units) // 2
        first, second = await asyncio.gather(_batch(client, sem, lang, tr, units[:h], told, tally, failed, directory),
                                             _batch(client, sem, lang, tr, units[h:], told, tally, failed, directory))
        return first + second
    if unkept:
        try:
            sending("wordgloss")  # offline: the run that paid asked, with a request not in the cache (counted)
        except Exception as e:
            failed.append(str(e))
    return [None]


async def _rest(client, sem, lang, tr, units, told, lines, redo, tally, failed,
                directory=None) -> list[list[str] | None]:
    """lines, a list a unit, with those of the units `redo` marks asked again, as a batch of their own (_batch)."""
    redo = [k for k, r in enumerate(redo) if r]
    if not redo:
        return lines
    again = await _batch(client, sem, lang, tr, [units[k] for k in redo], told, tally, failed, directory)
    out = list(lines)
    for k, g in zip(redo, again, strict=True):
        out[k] = g
    return out


def asked(lang, tr) -> bool:
    """Whether word glosses are asked for a translation in `tr` (a langs.TrLang) of `lang`'s lines: not for one of
    unknown language, nor for one in the spoken language."""
    return tr.code not in (langs.UNDETERMINED, lang.code)


async def gloss_units(units, lang, tr, spend=lambda usd: None, directory=None) -> tuple[dict, float, int]:
    """Word glosses for merged units (units_merged.json) of a translation in `tr` (a langs.TrLang) of `lang`'s
    lines: ({unit id as str: [gloss a spoken word]} for the units that got glosses, what the requests cost, how many
    units with spoken words got none). spend: called with each request's cost as it is paid. directory: the
    translation's directory's name, which the trace notes of what is asked again or dropped carry (_batch)."""
    if not asked(lang, tr):
        return {}, 0.0, 0
    todo = [u for u in units if u["src_words"]]
    if not todo:
        return {}, 0.0, 0
    CACHE.mkdir(parents=True, exist_ok=True)
    tally, failed = Tally(spend), []
    sem = asyncio.Semaphore(8)
    base, token = provider()  # gloss.post asks at base
    async with httpx.AsyncClient(timeout=180, base_url=base, headers={"Authorization": f"Bearer {token}"}) as client:
        told = await _told(client, sem, lang, tr, todo, tally, failed)
        parts = await asyncio.gather(*(_batch(client, sem, lang, tr, todo[k:k + BATCH], told, tally, failed, directory)
                                       for k in range(0, len(todo), BATCH)))
    answers = _mended(lang, todo, [a for p in parts for a in p], told)  # the cache keeps each answer as it came
    # Traditional Chinese, Taiwan's or a film's traditional subtitles', mended as Taiwan's line gloss is (gloss.gloss_srt)
    if tr.code == "zh" and tr.script == "Hant":
        answers = [None if a is None else [han.mend_simplified(g) for g in a] for a in answers]
    if tr.code == "yue":
        # Cantonese as CantoCaptions spells it, as its line gloss is (gloss.gloss_srt): last, once the labels are as
        # told; no label the notes tell holds a character the spellings change (none in noted/yue.json or zh.json)
        answers = [None if a is None else [han.cantonese_spellings(g) for g in a] for a in answers]
    out = {str(u["id"]): a for u, a in zip(todo, answers, strict=True) if a is not None}
    if failed:
        print(f"  word glosses: {len(failed)} request{'s' if len(failed) != 1 else ''} failed, the first: {failed[0]}",
              flush=True)
    return out, tally.cost, len(todo) - len(out)
