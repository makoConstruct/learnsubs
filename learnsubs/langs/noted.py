"""The notes on the words that play several roles (Lang.noted, wordgloss.py), in the languages of translations.

A spoken language's module writes its notes in English (`_NOTES`: for each word, its roles, each the gloss to write, a
dash and when the word plays it). Told so for a translation in another language, the English glosses come back in the
answers, so each translation language has the notes in its own words: noted/<code>.json,

    {"zh": {"的": {"en": the English note it was written from,
                   "roles": [[the gloss to write, when the word plays the role], ...]}, ...}, "ja": {...}}

with a role for each of the English note's, in its order. A role is one use of the word, so a language may give two
roles the same gloss, as English gives に "to" for a place and for a receiver, and the roles of one gloss are told as
one (note). A label in square brackets stays a label, a word stays a word, and the examples in the
spoken language are kept as they are. A note is told from here only while its `en` is
the English note as the module has it now (told_in): a note reworded in English, or not written yet, is behind, and
wordgloss.py falls back for it.

docs/word-gloss-notes.md says how notes are written for another word or spoken language, in English and then in
the other languages, and the brief a translator is given.

    python -m learnsubs.langs.noted CODE...    what is wrong with each language's file, and what it is behind in
    python -m learnsubs.langs.noted --stamp CODE...   sets every `en` to the English note as it is now: run after
                                                      writing or revising a file from the current English
    python -m learnsubs.langs.noted --english   the English notes, as roles, for a translator
"""
import functools
import importlib
import json
import re
import sys
import unicodedata
from pathlib import Path

from . import REGISTRY, SPOKEN, wrong_script

DIR = Path(__file__).parent / "noted"
ENGLISH = "en"  # the language the modules write their notes in


def roles(note: str) -> list[tuple[str, str]]:
    """A note's roles, each (the gloss to write, when the word plays it)."""
    return [tuple(role.split(" — ", 1)) for role in note.split("; ")]


def note(told: list) -> str:
    """Roles as a note is told: each gloss, a dash and when, the roles of one gloss as one, where the first of them
    is (に is "to" for a place and for a receiver in English, which a request is told once, with both). Told one
    gloss twice, for two roles, the model took to telling them apart in its glosses (German "zu [Ziel]")."""
    joined = {}
    for gloss, when in told:
        joined.setdefault(gloss, []).append(when)
    return "; ".join(f"{gloss} — {', '.join(whens)}" for gloss, whens in joined.items())


@functools.cache
def english() -> dict[str, dict[str, str]]:
    """The notes the spoken languages' modules have, in English: {spoken language: {word: note}}."""
    out = {}
    for code in SPOKEN:
        try:
            notes = getattr(importlib.import_module(f"{__package__}.{code}"), "_NOTES", None)
        except ImportError:
            notes = None
        if notes:
            out[code] = dict(notes)
    return out


def stored(code: str) -> dict:
    """noted/<code>.json as it is written, {} when the language has none."""
    path = DIR / f"{code}.json"
    return json.loads(path.read_text()) if path.exists() else {}


def _label(gloss: str) -> bool:
    return len(gloss) > 2 and gloss[0] == "[" and gloss[-1] == "]"


def _examples(when: str) -> list[str]:
    """The examples a role gives in round brackets, each as written."""
    return [e.strip() for group in re.findall(r"\(([^()]*)\)", when) for e in group.split(",") if e.strip()]


def _own(code: str, text: str) -> str:
    """`text` without what it quotes of a spoken language (the examples in round brackets, and Chinese or Japanese
    words named outside them), for a language not written in those characters: what is left is the translator's."""
    if REGISTRY[code]["script"] in ("Hans", "Hant", "Jpan"):
        return text
    text = re.sub(r"\([^()]*\)", " ", text)
    return "".join(c for c in text if not unicodedata.name(c, "").startswith(("CJK", "HIRAGANA", "KATAKANA", "IDEOGRAPHIC")))


def entry_problems(code: str, own: str, entry) -> list[str]:
    """What is wrong with one word's entry of language `code`'s file, against `own`, the English note for the word."""
    if not (isinstance(entry, dict) and isinstance(entry.get("roles"), list)):
        return ["no list of roles"]
    told, base = entry["roles"], roles(own)
    if not all(isinstance(r, list) and len(r) == 2 and all(isinstance(x, str) for x in r) for r in told):
        return ["a role is not [gloss, when]"]
    if len(told) != len(base):
        return [f"{len(told)} roles, the English note has {len(base)}"]
    out = []
    labels = {g: t for (g, _), (t, _) in zip(base, told) if _label(g)}  # the English labels, each with this language's
    for k, ((gloss, when), (g, w)) in enumerate(zip(base, told)):
        g, w = g.strip(), w.strip()
        if not g or not w:
            out.append(f"role {k}: empty")
            continue
        if _label(gloss) != _label(g) or (not _label(g) and re.search(r"[\[\]]", g)):
            out.append(f"role {k}: {g!r} is {'not ' if _label(gloss) else ''}a label in square brackets, unlike {gloss!r}")
        if re.search(r"[\n;]| — ", g) or re.search(r"\n|; | — ", w):
            out.append(f"role {k}: a line break, a semicolon or a dash between spaces, which a note is told with")
        missing = [e for e in _examples(when) if e not in w]
        if missing:
            out.append(f"role {k}: without the example{'s' if len(missing) > 1 else ''} {', '.join(missing)}")
        for label, mine in labels.items():
            if label in when and mine not in w:
                out.append(f"role {k}: names {label} in English, where the English names it, and not {mine}")
    if not out:
        off = wrong_script(code, [_own(code, f"{g} {w}") for g, w in told])
        if off:
            out.append(off)
    return out


def problems(code: str, data: dict | None = None) -> list[str]:
    """What is wrong with language `code`'s file (or `data` in its place): each as "zh 的: ...". A note written from
    English that has since changed is behind, not wrong: it is not looked at until it is written again."""
    data = stored(code) if data is None else data
    if code not in REGISTRY or code == ENGLISH:
        return [f"{code}: not a language a translation's notes are written in"]
    out = []
    for spoken, words in data.items():
        if spoken not in english() or spoken == code or not isinstance(words, dict):
            out.append(f"{spoken}: not a spoken language whose notes {code} is told")
            continue
        for word, entry in words.items():
            if word not in english()[spoken]:
                out.append(f"{spoken} {word}: the language has no note for it")
                continue
            own = english()[spoken][word]
            if isinstance(entry, dict) and entry.get("en", own) != own:
                continue  # written from other English: behind, and not told, whatever is in it
            out += [f"{spoken} {word}: {p}" for p in entry_problems(code, own, entry)]
    return out


def behind(code: str, data: dict | None = None) -> list[str]:
    """The notes language `code`'s file doesn't have as the English is now: each as "zh 的", one not written and one
    written from other English alike."""
    data = stored(code) if data is None else data
    return [f"{spoken} {word}" for spoken, notes in english().items() if spoken != code for word, own in notes.items()
            if data.get(spoken, {}).get(word, {}).get("en") != own]


@functools.cache
def told_in(spoken: str, code: str) -> dict[str, str]:
    """The notes of spoken language `spoken` as language `code` tells them, by the English note: those its file has
    that were written from the English as it is now and have nothing wrong with them."""
    out = {}
    try:
        words = stored(code).get(spoken, {})
    except Exception:
        return out
    for word, own in english().get(spoken, {}).items():
        entry = words.get(word) if isinstance(words, dict) else None
        if isinstance(entry, dict) and entry.get("en") == own and not entry_problems(code, own, entry):
            out[own] = note([(g.strip(), w.strip()) for g, w in entry["roles"]])
    return out


def main(argv: list[str]) -> int:
    if argv == ["--english"]:
        print(json.dumps({spoken: {word: roles(own) for word, own in notes.items()} for spoken, notes in english().items()},
                         ensure_ascii=False, indent=1))
        return 0
    stamp, codes = "--stamp" in argv, [a for a in argv if not a.startswith("--")]
    bad = 0
    for code in codes:
        if stamp:
            data = stored(code)
            for spoken, words in data.items():
                for word, entry in words.items():
                    if spoken in english() and word in english()[spoken] and isinstance(entry, dict):
                        entry["en"] = english()[spoken][word]
            (DIR / f"{code}.json").write_text(json.dumps(data, ensure_ascii=False, indent=1) + "\n")
        found, late = problems(code), behind(code)
        bad += len(found)
        print(f"{code}: {len(found)} problem{'s' if len(found) != 1 else ''}; {len(late)} behind"
              + (f" ({', '.join(late)})" if late else ""))
        for p in found:
            print(f"  {p}")
    return 1 if bad else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
