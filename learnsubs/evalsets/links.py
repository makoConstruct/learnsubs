"""The links format annotators write, its checks, the differences between two passes and their settling.

A pass (eval/<set>/passes/a.json, b.json) and the settled links (eval/<set>/links.json) share one format:

    {"annotator": "a" | "b" | "settled",
     "units": {"<id>": {"unsure": null | "<reason>",
                        "src_gloss": ["<gloss>", ...],       one a source word
                        "tr_gloss": null | ["<gloss>", ...],  null when the translation is English, else one a word
                        "links": [{"sure": [<src index>, ...], "possible": [...]}, ...]}}}   one a translated word

A translated word that isn't spoken (no core) has both lists empty, and an empty gloss where it has one.

Hosts. A word that `needs` a host (in no sure link of the settled links) attaches to words of its own line, or is
alone. A pass of hosts (eval/<set>/passes/a.hosts.json, b.hosts.json) answers for each such word:

    {"annotator": "a" | "b",
     "units": {"<id>": {"src_host": {"<j>": [<src index>, ...]}, "tr_host": {"<i>": [<tr index>, ...]}}}}

an empty list meaning alone. settle_hosts adds to a unit of links.json "src_host" and "tr_host", {"<word index>":
{"host": [...], "host_alt": [...], "alone_ok": bool}} for exactly the words that need a host. See
docs/superpowers/specs/2026-11-21-alignment-eval-hosts-design.md.
"""
from . import spoken
from .draw import numbered

ANNOTATORS = ("a", "b", "settled")


def _indices(value) -> bool:
    return isinstance(value, list) and all(isinstance(i, int) and not isinstance(i, bool) for i in value)


def _gloss(name: str, glosses, words: int, blank: set[int] = frozenset()) -> list[str]:
    """Problems with one list of glosses: one string a word, none empty but those of the words in `blank`."""
    if not isinstance(glosses, list) or len(glosses) != words:
        count = len(glosses) if isinstance(glosses, list) else "no"
        return [f"{name}: {count} glosses for {words} words"]
    return [f"{name} {i}: {g!r} is not a gloss" for i, g in enumerate(glosses)
            if not isinstance(g, str) or not (g.strip() or i in blank)]


def _entry(entry) -> bool:
    """Whether `entry` is one translated word's links: {"sure": [...], "possible": [...]} of source indices."""
    return isinstance(entry, dict) and set(entry) == {"sure", "possible"} and all(map(_indices, entry.values()))


def _unit(unit: dict, annotation: dict, tr: str) -> list[str]:
    """Problems with one unit's annotation, each without the unit's name."""
    if not isinstance(annotation, dict):
        return [f"{annotation!r} is not an annotation"]
    problems = []
    unsure = annotation.get("unsure")
    if unsure is not None and not (isinstance(unsure, str) and unsure.strip()):
        problems.append(f"unsure must be null or a reason, not {unsure!r}")
    said = set(spoken(unit))
    problems += _gloss("src_gloss", annotation.get("src_gloss"), len(unit["src_words"]))
    if tr == "en":
        if annotation.get("tr_gloss") is not None:
            problems.append("tr_gloss must be null when the translation is English")
    else:
        unspoken = set(range(len(unit["tr_words"]))) - said
        problems += _gloss("tr_gloss", annotation.get("tr_gloss"), len(unit["tr_words"]), unspoken)
    links, sources = annotation.get("links"), len(unit["src_words"])
    if not isinstance(links, list) or len(links) != len(unit["tr_words"]):
        count = len(links) if isinstance(links, list) else "no"
        return problems + [f"{count} links for {len(unit['tr_words'])} translated words"]
    for i, entry in enumerate(links):
        if not _entry(entry):
            problems.append(f"word {i}: {entry!r} is not {{\"sure\": [...], \"possible\": [...]}}")
            continue
        out = sorted({s for s in entry["sure"] + entry["possible"] if not 0 <= s < sources})
        both = sorted(set(entry["sure"]) & set(entry["possible"]))
        if out:
            problems.append(f"word {i}: source {', '.join(map(str, out))} out of range ({sources} source words)")
        if both:
            problems.append(f"word {i}: source {', '.join(map(str, both))} both sure and possible")
        if i not in said and (entry["sure"] or entry["possible"]):
            problems.append(f"word {i}: not spoken, so it can't be linked")
    if unsure is None and not any(isinstance(e, dict) and (e.get("sure") or e.get("possible")) for e in links):
        problems.append("no links at all: link it or flag it unsure with a reason")
    return problems


def check(units: dict, links: dict, tr: str, ids: set[int] | None = None) -> list[str]:
    """Problems with a pass or settled links against the set's units.json, empty when it is sound. `ids` are the units
    that must be present (default: all of the set's); a unit the set doesn't have is a problem wherever it is."""
    by_id = {u["id"]: u["unit"] for u in units["units"]}
    present = links.get("units", {})
    problems = [] if links.get("annotator") in ANNOTATORS else [f"annotator must be one of {ANNOTATORS}"]
    for key in sorted(present):
        if not key.isdigit() or int(key) not in by_id:
            problems.append(f"unit {key}: not one of the set's units")
    for i in sorted(by_id if ids is None else ids):
        if str(i) not in present:
            problems.append(f"unit {i}: missing")
        elif i in by_id:
            problems += [f"unit {i} {p}" if p.startswith("word ") else f"unit {i}: {p}"
                         for p in _unit(by_id[i], present[str(i)], tr)]
    return problems


def _as_sets(entry: dict) -> tuple[frozenset, frozenset]:
    return frozenset(entry["sure"]), frozenset(entry["possible"])


def _sorted(entry: dict) -> dict:
    return {"sure": sorted(set(entry["sure"])), "possible": sorted(set(entry["possible"]))}


def shared(a: dict, b: dict) -> list[str]:
    """The ids of the units both passes hold, in order (some of the set's while annotation goes part by part);
    refused, naming them, if either holds a unit the other doesn't."""
    if set(a["units"]) != set(b["units"]):
        only = sorted(set(a["units"]) ^ set(b["units"]), key=int)
        units = ", ".join(f"unit {k}" for k in only)
        raise ValueError(f"the passes don't hold the same units: {units} in one pass only")
    return sorted(a["units"], key=int)


def differences(a: dict, b: dict) -> list[dict]:
    """Where two passes over the same units differ, by unit: {"id", "unsure": {"a", "b"}} for a unit either flags
    unsure (once, even when both flag it alike), then {"id", "word", "a", "b"} for each translated word whose sure or
    possible links differ as sets (order and repeats are no difference)."""
    out = []
    for key in shared(a, b):
        ua, ub = a["units"][key], b["units"][key]
        if ua["unsure"] is not None or ub["unsure"] is not None:
            out.append({"id": int(key), "unsure": {"a": ua["unsure"], "b": ub["unsure"]}})
        pairs = enumerate(zip(ua["links"], ub["links"], strict=True))
        out += [{"id": int(key), "word": i, "a": _sorted(ea), "b": _sorted(eb)}
                for i, (ea, eb) in pairs if _as_sets(ea) != _as_sets(eb)]
    return out


def settle(a: dict, b: dict, decisions: dict) -> dict:
    """links.json from two passes: each translated word's links and each unit's unsure where the passes agree, else
    the decision for it (decisions[id]["links"][word] as {"sure", "possible"}, decisions[id]["unsure"] as null or a
    reason); glosses from pass a. Raises ValueError naming every difference with no decision and every decision that
    answers no difference, or naming the first decision that is not of that shape."""
    if not isinstance(decisions, dict):
        raise ValueError(f"decisions must be {{\"<unit id>\": {{...}}}}, not {decisions!r}")
    for key, decided in decisions.items():
        if not isinstance(decided, dict) or not isinstance(decided.get("links", {}), dict):
            raise ValueError(f"unit {key}: decision {decided!r} is not {{\"links\": {{...}}, \"unsure\": ...}}")
        for word, entry in decided.get("links", {}).items():
            if not _entry(entry):
                raise ValueError(f"unit {key} word {word}: decision {entry!r} is not {{\"sure\": [...], "
                                 f"\"possible\": [...]}} of source indices")
    settled, missing, answered = {}, [], set()
    for key in shared(a, b):
        ua, ub, decided = a["units"][key], b["units"][key], decisions.get(key, {})
        unsure = ua["unsure"]
        if ua["unsure"] != ub["unsure"]:
            if "unsure" in decided:
                unsure = decided["unsure"]
                answered.add(f"unit {key} unsure")
            else:
                missing.append(f"unit {key} unsure")
        links = []
        for i, (ea, eb) in enumerate(zip(ua["links"], ub["links"], strict=True)):
            if _as_sets(ea) == _as_sets(eb):
                links.append(_sorted(ea))
            elif str(i) in decided.get("links", {}):
                links.append(_sorted(decided["links"][str(i)]))
                answered.add(f"unit {key} word {i}")
            else:
                missing.append(f"unit {key} word {i}")
        settled[key] = {"unsure": unsure, "src_gloss": ua["src_gloss"], "tr_gloss": ua["tr_gloss"], "links": links}
    given = {f"unit {k} unsure" for k, d in decisions.items() if "unsure" in d}
    given |= {f"unit {k} word {w}" for k, d in decisions.items() for w in d.get("links", {})}
    unasked = sorted(given - answered)
    if missing or unasked:
        raise ValueError("; ".join(filter(None, [missing and "no decision for " + ", ".join(missing),
                                                 unasked and "decided but not a difference: " + ", ".join(unasked)])))
    return {"annotator": "settled", "units": settled}


SIDES = (("src_host", "source", "src_words"), ("tr_host", "translated", "tr_words"))


def needs(unit: dict, settled: dict) -> tuple[list[int], list[int]]:
    """The words of a unit that need a host, by its settled links: (its spoken words in no translated word's sure
    list, its spoken translated words whose own sure list is empty). An unsure unit needs none."""
    if settled["unsure"] is not None:
        return [], []
    linked = {j for entry in settled["links"] for j in entry["sure"]}
    return ([j for j in range(len(unit["src_words"])) if j not in linked],
            [i for i in spoken(unit) if not settled["links"][i]["sure"]])


def _host_answers(unit: dict, needed: list[int], answers, side: str, words: str) -> list[str]:
    """Problems with one side's answers of a unit, each without the unit's name."""
    if not isinstance(answers, dict):
        return [f"{answers!r} is not {{\"<word>\": [<indices>]}}"]
    problems = []
    size, said = len(unit[words]), set(range(len(unit[words]))) if words == "src_words" else set(spoken(unit))
    problems += [f"{side} word {k}: no host given (an empty list for alone)" for k in needed if str(k) not in answers]
    for key, hosts in sorted(answers.items(), key=lambda kv: int(kv[0]) if kv[0].isdigit() else -1):
        if not key.isdigit() or int(key) not in needed:
            problems.append(f"{side} word {key}: needs none (it is linked, or no word of the unit)")
        elif not _indices(hosts):
            problems.append(f"{side} word {key}: {hosts!r} is not a list of word indices")
        else:
            for h in hosts:
                if not 0 <= h < size:
                    problems.append(f"{side} word {key}: host {h} out of range ({size} {side} words)")
                elif h == int(key):
                    problems.append(f"{side} word {key}: host {h} is the word itself")
                elif h not in said:
                    problems.append(f"{side} word {key}: host {h} is not spoken")
    return problems


def check_hosts(units: dict, links: dict, hosts: dict, ids: set[int] | None = None) -> list[str]:
    """Problems with a pass of hosts against the set's units.json and settled links, empty when it is sound. `ids` are
    the units that must be present (default: every unit the settled links hold and don't flag unsure); a unit the
    settled links don't hold is a problem wherever it is. Each unit must answer exactly the words that `needs` a
    host, with indices of other words of the same side, spoken ones on the translated side."""
    by_id = {str(u["id"]): u["unit"] for u in units["units"]}
    settled, present = links["units"], hosts.get("units", {})
    problems = [] if hosts.get("annotator") in ("a", "b") else ["annotator must be a or b"]
    if ids is None:
        ids = {int(k) for k, v in settled.items() if v["unsure"] is None}
    problems += [f"unit {key}: not one of the set's settled units" for key in sorted(present)
                 if key not in settled or key not in by_id]
    for i in sorted(ids | {int(k) for k in present if k in settled and k in by_id}):
        key = str(i)
        if key not in present:
            problems.append(f"unit {i}: missing")
            continue
        answer = present[key]
        if not isinstance(answer, dict):
            problems.append(f"unit {i}: {answer!r} is not {{\"src_host\": {{...}}, \"tr_host\": {{...}}}}")
            continue
        for (field, side, words), needed in zip(SIDES, needs(by_id[key], settled[key])):
            problems += [f"unit {i} {p}" for p in _host_answers(by_id[key], needed, answer.get(field), side, words)]
    return problems


def host_sheet(units: dict, links: dict, part: str | None = None) -> list[dict]:
    """What a host annotator sees of a set's units the settled links hold (of one part, or all), unsure ones left
    out: the two texts, the numbered words, each spoken word with its settled gloss and each translated word with its
    gloss where it has one, and the words that need a host. Nothing of the links themselves or of any method."""
    sheet = []
    for drawn in units["units"]:
        key, unit = str(drawn["id"]), drawn["unit"]
        settled = links["units"].get(key)
        if settled is None or settled["unsure"] is not None or part not in (None, drawn["part"]):
            continue
        src = [f"{line} ({g})" for line, g in zip(numbered(unit["src_words"]), settled["src_gloss"])]
        tr_gloss = settled["tr_gloss"] or [""] * len(unit["tr_words"])
        tr = [f"{line} ({g})" if g and w.get("core") else line
              for line, g, w in zip(numbered(unit["tr_words"]), tr_gloss, unit["tr_words"])]
        need_src, need_tr = needs(unit, settled)
        sheet.append({"id": drawn["id"], "src_text": unit["src_text"], "tr_text": unit["tr_text"], "src": src,
                      "tr": tr, "need_src": need_src, "need_tr": need_tr})
    return sheet


def settle_hosts(a: dict, b: dict, units: dict, links: dict) -> dict:
    """The settled links with host fields for each unit both passes of hosts hold, for each word that `needs` one:
    `host` the indices both passes named, `host_alt` those only one named, `alone_ok` whether either answered alone
    (an empty list). The link fields are kept as they are; a unit the two passes don't both hold has no host fields."""
    by_id = {str(u["id"]): u["unit"] for u in units["units"]}
    out = {}
    for key, settled in links["units"].items():
        out[key] = dict(settled)
        if key not in a["units"] or key not in b["units"]:
            continue
        for (field, _, _), needed in zip(SIDES, needs(by_id[key], settled)):
            fields = {}
            for k in needed:
                one, other = set(a["units"][key][field][str(k)]), set(b["units"][key][field][str(k)])
                fields[str(k)] = {"host": sorted(one & other), "host_alt": sorted(one ^ other),
                                  "alone_ok": not one or not other}
            out[key][field] = fields
    return links | {"units": out}
