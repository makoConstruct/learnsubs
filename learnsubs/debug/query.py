"""What an audit looks up in a run (see docs/superpowers/specs/2026-11-16-pipeline-rounds-design.md), each read from
the job's bundle and trace as they are (reading.py), with the translation's English beside every source line:

    python -m learnsubs.debug decisions RUN [--rule=NAME] [--variant=V]       every decision the stages traced
    python -m learnsubs.debug decisions RUN --against=prev|N [--rule] [--variant]
                                                                              those the job makes that another job of
                                                                              the run didn't, and no longer makes (diff)
    python -m learnsubs.debug disagreements RUN [--kind=K] [--note=N]         the two sources' pairs that aren't equal
    python -m learnsubs.debug show RUN --at=M:SS[.s] [--span=S] [--variant=V]  everything at a moment, in time order

each with --job=N (default: the run's newest), --runs=DIR and --json.

A decision is one thing a rule did to one line, as the stage noted it (trace.note): {"rule", "reason", "variant",
"translation", "t0", "t1" (ms on the audio's timeline; "timeline": "file" when it is the subtitle file's own, before
its sync), "text", "next", "why" (the stage's own words, with the values it decided on), "values", "english"}. The
rules (RULES) are named for what was done, not for the note that says so. A job recorded before a rule was traced has
no decisions of it.

Standard library only."""
import argparse
import json
import sys

from . import reading
from .reading import Reading, clock, span
from .tracks import OWN_MS, segment_at

TRANSLATIONS = ("subtitles", "gloss")

# Every rule a decision can be of, in the order they are listed: what it did, and where it is decided.
RULES = {
    "sync": "a subtitle file put on the audio (or on the source's lines), or left where it was, and each line the move "
            "dropped, where it would have gone (sync.py)",
    "styles": "the styles of a subtitle file taken for signs, songs or furigana, and the signs shown as a lyric is "
              "(caption_styles: rows and those in capitals) (ingest.as_srt)",
    "sign": "a line of a sign style taken out (ingest.as_srt)",
    "song-style": "a line of a song style taken out (ingest.as_srt)",
    "furigana": "a line of a furigana style taken out (ingest.as_srt)",
    "typeset": "typeset pieces joined into lines (ingest.join_fragments)",
    "direction-marks": "invisible direction marks taken out of a file's text (ingest.as_srt)",
    "references": "a WebVTT file's character references (&nbsp;, &amp;, &#8212;) read as the characters they name "
                  "(ingest.read_subtitles)",
    "repeat": "a line whose rows are shown on from the line before, joined to it (ingest.shown_on)",
    "sound-line": "a supplied line of sounds alone, with no translation of its own, taken out (ingest.sounds_alone)",
    "sound-kept": "a supplied line of sounds alone that was kept: a translation line is its own, or the translation "
                  "covers too little to tell (ingest.sounds_alone)",
    "no-words": "a supplied line with no words, only notes of sounds or music ([phone buzzing], [♪ \"Livin' Thing\" "
                "playing]), taken out (ingest)",
    "credit": "a line of credits (translator, editor, an uploader's name or link) at a file's start or end taken out "
              "(ingest.credits)",
    "label": "a note at a row's start taken out of a supplied line: in brackets, a speaker or a sound; in Chinese, a "
             "speaker's dash (Lang.shown)",
    "bracket": "a note in brackets taken out of a supplied line's shown text: unsaid (Lang.shown)",
    "reading": "a reading the file gave for a word, taken out of the shown text (Lang.shown)",
    "split": "a supplied line's rows above the ones shown on, made a line of their own (ingest.shown_on)",
    "song-window": "where a song plays: by a song style, by lines marked with a note, or untranslated (transcribe.py)",
    "on-screen": "a translation line taken for text on the screen, in capitals or only notes in brackets: no cut is "
                 "made at it (text.on_screen_lines)",
    "song": "a transcript line left out as the film's closing song, which the translation doesn't translate "
            "(transcribe.judged_songs)",
    "cry": "a transcript line of sounds alone (嗯 \"mm\", 啊 \"ah\") that no line of the translation overlaps, left out "
           "(transcribe.stray_lines)",
    "latin": "a transcript line all in Latin letters, in a language not written in them, that no line of the "
             "translation overlaps, left out: the transcriber's invention (transcribe.stray_lines)",
    "silence": "a transcript segment left out: nothing sounds there (transcribe.filter_silence)",
    "unsupported": "a transcript segment or line left out: neither sound nor a dialogue line supports it",
    "hallucination": "a transcript segment left out as one of the transcriber's stock inventions",
    "join": "a fragment of the transcript joined to the line it runs into (transcribe.join_fragments)",
    "translation-cut": "a transcript segment cut where a line of the translation starts (transcribe.sentence_cues)",
    "declined": "a translation's cut not made: an opener, or a phrase running on (transcribe.sentence_cues)",
    "pause": "a transcript segment cut where the speech stops for a while (transcribe.sentence_cues)",
    "punctuation": "a long transcript segment cut at a sentence's or clause's end (transcribe.sentence_cues)",
    "names-offset": "how far the translation's lines are from the source's, by the names both write: where the "
                    "matches pile up, against the next densest 2 s elsewhere (vocab.offset)",
    "name": "a name of the film's, made a word: spelt by the translation, or listed by the model; and a name the "
            "model listed that was declined (vocab.py)",
    "respelt": "a transcript line whose name is written as the transcript writes it most often, or as a line of its "
               "Chinese translation near it writes it (translation: vocab.as_translated), or left (vocab.rewrite)",
    "word": "a word the tokenizer guessed, kept as one word or split into its parts: by the model's verdict where its "
            "two askings agree (said), else by how common the characters at its edges are (vocab.judged, langs/zh.py "
            "GLUED)",
    "gloss-name": "a name of the film's given the form a gloss in Latin letters writes it in: as the translation spells "
                  "it, or as two or three of three askings of the names' table agree, else as the first one did "
                  "(gloss.names_table)",
    "said": "a word aligned as the file's reading says it is said (ingest.source_words)",
    "written": "a word with a reading matched as written after all (align.align_said)",
    "guard": "a supplied line whose words were looked for again, held to its cue or off a neighbour (ctc/engine.py)",
    "frame": "a line that kept its cue's time, not its words' (frames.by_words)",
    "placement": "the supplied translation moved with the source's shifts, or kept as it was (pair.choose_placement)",
    "pair.bracketed": "a translation line only of notes in brackets (a caller's name, a text, a sign) joined to the "
                      "source line under it when more than half of that line lies under it, else kept alone, with the "
                      "share (pair.py)",
    "merge": "two units merged: their translations cross (influence.merge_crossed)",
    "merge-refused": "two units kept apart with one answer likely (influence.merge_crossed)",
    "merge-echo": "two units not asked about: the second opens by repeating the first, so each translates its own "
                  "copy (influence.merge_crossed)",
    "merge-gloss": "a gloss's units not asked about: a gloss is written a line for each line, so none cross "
                   "(influence.merge_crossed)",
    "merge-length": "two units not asked about: together they would be too long (influence.merge_crossed)",
    "merge-gap": "two units not asked about: too far apart (influence.merge_crossed)",
    "check": "a check the job noted, its value beside its threshold (job.py)",
}
# Listed as a count unless asked for by name: not a judgement, and a hundred a translation.
QUIET = ("merge-gap",)
READER_RULES = {"sounds": "sound-line", "repeat": "repeat", "sign": "sign", "song": "song-style", "furigana": "furigana",
                "no-words": "no-words"}


def flat(text) -> str:
    """A text on one line: its rows joined by " / "."""
    return " / ".join(row.strip() for row in (text or "").split("\n") if row.strip())


def overlap(a0, a1, b0, b1) -> int:
    return min(a1, b1) - max(a0, b0)


def variants_of(r: Reading, wanted=None) -> list[str]:
    return [v for v in r.variants if wanted in (None, v)]


# The English beside a source line.

def translation_lines(r: Reading, v: str, t: str) -> list[dict]:
    """A translation's lines where they are shown with variant v's source: as pairing placed them, else as its layer
    has them."""
    return r.items(f"{v}.{t}.placed") or r.items(f"{v}.{t}.lines")


def english_at(r: Reading, v: str | None, t0, t1) -> list[str]:
    """The translation over a span of the audio: the supplied translation's lines that overlap it (variant v's, else
    any variant's), else the gloss's; [] where nothing is."""
    if t0 is None:
        return []
    t1 = t0 if t1 is None else t1
    for t in TRANSLATIONS:
        for variant in [v] * bool(v) + [x for x in r.variants if x != v]:
            lines = translation_lines(r, variant, t)
            found = [flat(i["text"]) for i in lines if overlap(i["t0"], i["t1"], t0, t1) > 0 or i["t0"] <= t0 <= i["t1"]]
            if found:
                return found
            if lines:
                break  # this translation is there, and has nothing here: the gloss may
    return []


def line_english(r: Reading, v: str, line: int) -> dict:
    """The English of source line `line` of variant v, by translation: the text of the unit it is in (the supplied
    subtitles: a unit can hold more lines than this one) and the gloss written on it. A translation without it is
    left out."""
    ref, out = f"{v}.src.lines/{line}", {}
    for t in TRANSLATIONS:
        if t == "gloss":
            texts = [i["text"] for i in r.items(f"{v}.gloss.lines") if ref in i["from"]]
        else:
            texts = [i["text"] for i in r.items(f"{v}.{t}.units") if ref in i["from"]]
        if any(texts):
            out[t] = " | ".join(flat(x) for x in texts if x)
    return out


def english_of(r: Reading, v: str, line: int | None, t0=None, t1=None) -> list[str]:
    """One English for a decision: its source line's (the supplied translation's, else the gloss's), else what the
    translation says over its span."""
    if line is not None:
        found = line_english(r, v, line)
        if found:
            return [found.get("subtitles") or found["gloss"]]
    return english_at(r, v, t0, t1)


# Decisions.

def decisions(r: Reading, variant: str | None = None) -> list[dict]:
    """Every decision the job's stages traced, by RULES' order, then variant and time."""
    out = []
    for v in variants_of(r, variant):
        out += _reader(r, v) + _transcript(r, v) + _vocabulary(r, v) + _alignment(r, v) + _translations(r, v) \
            + _checks(r, v) + _other(r, v)
    if variant is None:
        out += _checks(r, None)
    order = {rule: k for k, rule in enumerate(RULES)}
    return sorted(out, key=lambda d: (order.get(d["rule"], len(order)), r.variants.index(d["variant"])
                                      if d["variant"] in r.variants else -1, d["translation"] or "",
                                      d["t0"] is None, d["t0"] or 0))


def decision(rule, v, *, reason=None, t0=None, t1=None, text="", why=None, values=None, translation=None, **more):
    return {"rule": rule, "reason": reason, "variant": v, "translation": translation, "t0": t0,
            "t1": t0 if t1 is None else t1, "text": flat(text), "why": why, "values": values or {}, "english": [],
            **{k: x for k, x in more.items() if x is not None}}


def _reader(r: Reading, v: str) -> list[dict]:
    """What the reader did to the subtitle files (the read, sync and text stages)."""
    out, seen = [], set()
    for stage, key in (("sync", (v, None)), ("text", (v, "subtitles"))):
        for m in r.data(stage, *key).get("maps") or []:
            fit = m.get("fit") or {}
            out.append(decision("sync", v, reason="moved" if m.get("moved") else "kept",
                                text=f"the {m.get('side')} file against the {m.get('reference')}",
                                values={k: fit.get(k) for k in ("rate", "lag_s", "z", "z0", "shift_s") if k in fit}
                                | {"segments": len(m.get("segments") or [])}, threshold=fit.get("thresholds"),
                                side=m.get("side")))
            for x in m.get("dropped") or []:
                # A line the map dropped, where it would have gone on the audio (the file's time when in no segment)
                at = x.get("at")
                d = decision("sync", v, reason="dropped", t0=at[0] if at else x.get("t0"),
                             t1=at[1] if at else x.get("t1"), text=x.get("text", ""), why=x.get("why"),
                             values={"file": [x.get("t0"), x.get("t1")]}, side=m.get("side"),
                             timeline=None if at else "file")
                d["english"] = [d["text"]] if m.get("side") == "tr" else english_at(r, v, d["t0"], d["t1"])
                out.append(d)
    reads = {}  # side: its last reading (the translation is read for the source, and again as a translation)
    for stage, key in (("read", (v, None)), ("text", (v, "subtitles"))):
        for read in r.data(stage, *key).get("read") or []:
            reads[read.get("side")] = read
    for side, read in reads.items():
        # caption_styles: of sign_styles, those shown only with another style, as a lyric is, but in capitals
        styles = {k: read[k] for k in ("sign_styles", "song_styles", "ruby_styles", "caption_styles") if read.get(k)}
        if styles:
            out.append(decision("styles", v, text=f"the {side} file", values=styles, side=side))
        if read.get("joined"):
            out.append(decision("typeset", v, text=f"the {side} file", values={"pieces": read["joined"]}, side=side))
        if read.get("marks"):
            out.append(decision("direction-marks", v, text=f"the {side} file", values={"marks": read["marks"]},
                                side=side))
        if read.get("references"):
            out.append(decision("references", v, text=f"the {side} file", values={"references": read["references"]},
                                side=side))
    for id in (f"{v}.src.dropped", f"{v}.tr.dropped", f"{v}.subtitles.dropped"):
        for i in r.items(id):
            side, why = i["attrs"].get("side") or ("tr" if ".src." not in id else "src"), i["attrs"].get("why") or ""
            if (key := (side, i["t0"], i["t1"], i["text"], why)) in seen:
                continue
            seen.add(key)
            d = decision(READER_RULES.get(why, why or "dropped"), v, t0=i["t0"], t1=i["t1"], text=i["text"],
                         side=side, timeline=i["attrs"].get("timeline"))
            d["english"] = [d["text"]] if side == "tr" else english_at(r, v, i["t0"], i["t1"])
            out.append(d)
    shown = {ref: i for i in r.items(f"{v}.src.lines") for ref in i["from"]}
    raw = {}  # the file's lines by their own times, as the reader's notes name them
    for i in r.items(f"{v}.src.raw"):
        raw.setdefault((i["t0"], i["t1"]), []).append(i)
    for k in (reads.get("src") or {}).get("kept") or []:
        # A line of sounds that stayed, with the translation line that is its own (and by which condition), or with
        # how little of the source the translation covers. It is the source's line that the file's line was read as.
        cue = next((i for i in raw.get((k.get("t0"), k.get("t1")), []) if flat(i["text"]) == flat(k.get("text"))), None)
        line = shown.get(f"{v}.src.raw/{cue['id']}") if cue else None
        tr = k.get("tr") or {}
        d = decision("sound-kept", v, reason=k.get("by"), t0=line["t0"] if line else k.get("t0"),
                     t1=line["t1"] if line else k.get("t1"), text=k.get("text", ""),
                     values={"share": k.get("share"), **({"translation_at": [tr.get("t0"), tr.get("t1")]} if tr else {})},
                     threshold=k.get("limit"), line=int(line["id"]) if line else None,
                     timeline=None if line else "file")
        d["english"] = [flat(tr["text"])] if tr.get("text") else english_of(r, v, d.get("line"), d["t0"], d["t1"])
        out.append(d)
    for i in r.items(f"{v}.src.raw"):
        for what in [w.strip() for w in (i["attrs"].get("why") or "").split(",") if w.strip()]:
            line = shown.get(f"{v}.src.raw/{i['id']}")
            d = decision(what, v, t0=line["t0"] if line else i["t0"], t1=line["t1"] if line else i["t1"],
                         text=i["attrs"].get("was") or "", why=f"shown as: {flat(i['text'])}",
                         line=int(line["id"]) if line else None, timeline=None if line else "file")
            d["english"] = english_of(r, v, d.get("line"), d["t0"], d["t1"])
            out.append(d)
    for i in r.items(f"{v}.songs"):
        out.append(decision("song-window", v, reason="marked ♪" if i["attrs"].get("why") else "style", t0=i["t0"],
                            t1=i["t1"], text=f"in the {i['attrs'].get('side')} file", side=i["attrs"].get("side"),
                            values={"seconds": round((i["t1"] - i["t0"]) / 1000, 1)},
                            timeline=i["attrs"].get("timeline")))
    return out


def _transcript(r: Reading, v: str) -> list[dict]:
    """What the transcript's making decided (the transcribe stage's data and the trace's boundaries)."""
    out, data = [], r.data("transcribe", v)
    lines = r.items(f"{v}.src.lines")
    for a, b in data.get("untranslated") or []:
        out.append(decision("song-window", v, reason="untranslated", t0=a, t1=b,
                            text="lines no line of the translation overlaps",
                            values={"seconds": round((b - a) / 1000, 1),
                                    "lines": sum(i["t0"] >= a and i["t1"] <= b and (i["attrs"].get("why") or "")
                                                 .startswith("song") for i in r.items(f"{v}.dropped"))}))
    for s in data.get("on_screen") or []:
        out.append(decision("on-screen", v, t0=s.get("start"), t1=s.get("end"), text=s.get("text", ""),
                            why="on-screen text, in capitals or only notes in brackets: no cut is made at it, and it "
                                "supports nothing heard",
                            english=[flat(s.get("text", ""))]))
    for i in r.items(f"{v}.dropped"):
        why = i["attrs"].get("why") or ""
        d = decision(why.split(":")[0] or "dropped", v, t0=i["t0"], t1=i["t1"], text=i["text"], why=why)
        d["english"] = english_at(r, v, i["t0"], i["t1"])
        out.append(d)
    for j in data.get("joined") or []:
        d = decision("join", v, t0=j.get("to"), t1=j.get("t"), text=j.get("text", ""), next=flat(j.get("next")),
                     why=j.get("why"))
        d["english"] = english_at(r, v, j.get("to"), j.get("t"))
        out.append(d)
    cues = next((n.get("cuts") or [] for n in reversed(r.notes(v, "transcribe.cuts"))), [])

    def cut_of(note) -> dict:
        """The translation's cut a note names (its place among transcribe.cuts' and its time), with the cue it starts."""
        cut = note.get("cut")
        if not isinstance(cut, dict):
            return {}
        at = cut.get("index")
        cue = cues[at] if isinstance(at, int) and 0 <= at < len(cues) else {}
        return {"cut_ms": cut.get("t"), **({"cue": flat(cue.get("text")), "cue_start_ms": cue.get("start")} if cue else {})}

    for j in data.get("declined") or []:
        why, cut = j.get("why") or "", cut_of(j)
        d = decision("declined", v, reason=why.split(":")[0], t0=j.get("t"), text=j.get("text", ""),
                     next=flat(j.get("next")), why=why, values={**cut, **(j.get("measured") or {})},
                     threshold=j.get("limits"))
        d["english"] = [cut["cue"]] if cut.get("cue") else english_at(r, v, j.get("t"), j.get("t"))
        out.append(d)
    # Each line's boundary note is the one made at its own start (its cue's, before its words framed it), as
    # tracks.Variant.boundaries joins them: a note whose line isn't in the source is no line's.
    notes, noted, line_of = r.notes(v, "transcribe.boundary"), {}, {}
    for n, note in enumerate(notes):
        if isinstance(note.get("t"), (int, float)):
            noted.setdefault(round(note["t"]), []).append(n)
    for k, i in enumerate(lines):
        own = i["attrs"].get("own", [i["t0"]])[0]
        mine = next((n for t in (own, *(own + d for m in range(1, OWN_MS + 1) for d in (m, -m)))
                     for n in noted.get(t, ()) if n not in line_of), None)
        if mine is not None:
            line_of[mine] = k
    said = {}  # line: when its first word starts and its last ends
    for w in r.items(f"{v}.src.words"):
        k, was = w["attrs"].get("line"), said.get(w["attrs"].get("line"))
        said[k] = (min(was[0], w["t0"]), max(was[1], w["t1"])) if was else (w["t0"], w["t1"])
    for n, note in enumerate(notes):
        why = note.get("why")
        if why not in ("translation", "pause", "punctuation"):
            continue  # "segment": the transcriber's own
        t, k = note.get("t"), line_of.get(n)
        values, paused = {"boundary_ms": t, **cut_of(note)}, note.get("pause") or {}
        if paused:  # the rule's own measure, and the limit it met
            values |= {"pause_s": paused.get("s"), "after": paused.get("after")}
        if k is not None:
            text, after, gone = (lines[k - 1]["text"] if k else ""), lines[k]["text"], None
            if not paused and k and k in said and k - 1 in said:  # a job from before the pause was noted: by the
                # words' times in the source, which is not the rule's own measure
                values["silence_before_s"] = round((said[k][0] - said[k - 1][1]) / 1000, 2)
        else:  # the line it started isn't in the source: left out after it was cut (a song's), or joined
            was = next((i for i in r.items(f"{v}.dropped") if abs(i["t0"] - t) <= OWN_MS), None)
            text, after = "", was["text"] if was else None
            gone = "the line it started was left out of the source" + \
                (f" ({(was['attrs'].get('why') or '').split(':')[0]})" if was else " or joined to the line before")
        d = decision("translation-cut" if why == "translation" else why, v, t0=lines[k]["t0"] if k is not None else t,
                     text=text, next=flat(after) if after else None, why=gone, values=values, line=k,
                     threshold={"pause_s": paused["limit"]} if paused.get("limit") is not None else None)
        d["english"] = english_of(r, v, k, t, t)
        out.append(d)
    return out


def _vocabulary(r: Reading, v: str) -> list[dict]:
    """What was found of the film's own words before its lines were split (the trace's vocab.offset, vocab.names,
    vocab.respelt and vocab.words), and the form its gloss gave each name (gloss.names)."""
    out = []
    for note in r.notes(v, "vocab.offset"):
        out.append(decision("names-offset", v, text="the source's lines against the translation's",
                            values={"offset_s": (note.get("ms") or 0) / 1000, "pile": note.get("pile"),
                                    "rest": note.get("rest"), "names": note.get("names")}))
    for note in r.notes(v, "vocab.names"):
        for n in note.get("names") or []:
            # a name of a translation into written Chinese says how it gave it: the model's list of its names, or
            # its corner quotes
            out.append(decision("name", v, reason=n.get("by"), text=n.get("name", ""),
                                values={k: n.get(k) for k in ("spelt", "places", "read")}
                                | ({"how": n["how"]} if n.get("how") else {}),
                                english=[n["spelt"]] if n.get("spelt") else None))
        for n in note.get("declined") or []:
            out.append(decision("name", v, reason="declined", text=n.get("name", ""), why=n.get("why"),
                                values={k: n[k] for k in ("by", "how") if n.get(k)}))
    for note in r.notes(v, "vocab.respelt"):
        for reason, lines in ((None, note.get("lines")), ("left", note.get("left"))):
            for x in lines or []:
                d = decision("respelt", v, reason=reason or x.get("by"), t0=x.get("t0"), t1=x.get("t1"),
                             text=x.get("text", ""), next=flat(x.get("now")), why=x.get("why"),
                             values={"names": x.get("names"), **({"as": x["as"]} if x.get("as") else {})})
                d["english"] = english_at(r, v, d["t0"], d["t1"])
                out.append(d)
    for note in r.notes(v, "vocab.words"):
        for w in note.get("words") or []:
            parts, by = w.get("parts") or [], w.get("by")
            split = len(parts) > 1
            d = decision("word", v, reason=("split" if split else "one word") + (", by frequency" if by == "frequency" else ""),
                         t0=w.get("t0"), t1=w.get("t1"), text=w.get("word", ""), next="|".join(parts) if split else None,
                         why=f"in: {flat(w.get('line'))}", values={k: w.get(k) for k in ("places", "said", "edge")})
            d["english"] = english_at(r, v, d["t0"], d["t1"])
            out.append(d)
    for note in r.notes(v, "gloss.names"):
        for n in note.get("names") or []:
            out.append(decision("gloss-name", v, reason=n.get("how"), text=n.get("name", ""), translation="gloss",
                                values={"form": n.get("form")}, english=[n["form"]] if n.get("form") else None))
    return out


def _alignment(r: Reading, v: str) -> list[dict]:
    """What alignment and the framing of lines decided (the trace's align.said, align.written and align.guard, and the
    lines' own attributes)."""
    out, lines = [], r.items(f"{v}.src.lines")

    def of_line(k):
        return lines[k] if isinstance(k, int) and 0 <= k < len(lines) else None

    for kind, rule in (("align.said", "said"), ("align.written", "written")):
        for note in r.notes(v, kind):
            for w in note.get("words") or []:
                line = of_line(w.get("cue"))
                d = decision(rule, v, t0=line and line["t0"], t1=line and line["t1"], text=line["text"] if line else "",
                             values={k: w[k] for k in ("word", "said") if k in w}, line=w.get("cue"))
                d["english"] = english_of(r, v, w.get("cue") if line else None, d["t0"], d["t1"])
                out.append(d)
    for k, i in enumerate(lines):
        attrs = i["attrs"]
        if attrs.get("held"):
            d = decision("guard", v, reason=attrs["held"], t0=i["t0"], t1=i["t1"], text=i["text"], line=k,
                         values={"first_found": attrs.get("found"), "own": attrs.get("own"),
                                 "shift_ms": attrs.get("shift_ms")})
            d["english"] = english_of(r, v, k)
            out.append(d)
        if attrs.get("framed") not in (None, "words"):
            d = decision("frame", v, reason=attrs["framed"], t0=i["t0"], t1=i["t1"], text=i["text"], line=k,
                         values={"own": attrs.get("own")})
            d["english"] = english_of(r, v, k)
            out.append(d)
    return out


def _translations(r: Reading, v: str) -> list[dict]:
    """What pairing and merging decided, for each translation."""
    out = []
    for t in TRANSLATIONS:
        if p := r.data("pair", v, t).get("placement"):
            out.append(decision("placement", v, translation=t, reason="moved" if p.get("moved") else "kept",
                                text="the supplied translation's lines",
                                values={k: p.get(k) for k in ("z_moved", "z_kept")}))
        units = {str(i["id"]): i for i in r.items(f"{v}.{t}.units")}
        merged = {str(i["id"]): i for i in r.items(f"{v}.{t}.merged")}
        for m in r.data("influence", v, t).get("merges") or []:
            why = m.get("why")
            if "into" in m:
                u = merged.get(str(m["into"]))
                parts = [units.get(str(p)) for p in m.get("from") or []]
                d = decision("merge", v, translation=t, reason=why, t0=u and u["t0"], t1=u and u["t1"],
                             text=" | ".join(flat(p["attrs"].get("src_text")) for p in parts if p),
                             values={"units": m.get("from"), "into": m["into"], "answers": m.get("answers")})
                d["english"] = [" | ".join(flat(p["text"]) for p in parts if p)]
            else:
                a, b = units.get(str(m.get("a"))), units.get(str(m.get("b")))
                rule = {"one-sided": "merge-refused", "gap": "merge-gap", "length": "merge-length", "echo": "merge-echo",
                        "gloss": "merge-gloss"}.get(why, "merge-refused")
                values = {"units": [m.get("a"), m.get("b")], **({"answers": m["answers"]} if "answers" in m else {})}
                if a and b:
                    values |= {"gap_s": round((b["t0"] - a["t1"]) / 1000, 2),
                               "together_s": round((b["t1"] - a["t0"]) / 1000, 2)}
                d = decision(rule, v, translation=t, reason=why, t0=a and a["t0"], t1=b and b["t1"],
                             text=" | ".join(flat(u["attrs"].get("src_text")) for u in (a, b) if u), values=values)
                d["english"] = [" | ".join(flat(u["text"]) for u in (a, b) if u)]
            out.append(d)
    return out


def _checks(r: Reading, v: str | None) -> list[dict]:
    out = []
    for s in r.stages:
        if s["variant"] != v:
            continue
        for c in s.get("checks") or []:
            more = {k: x for k, x in c.items() if k not in ("name", "value", "op", "threshold", "pass")}
            out.append(decision("check", v, translation=s["translation"], reason="pass" if c.get("pass") else "FAIL",
                                text=c.get("name", ""), values={"value": c.get("value"), "op": c.get("op"), **more},
                                threshold=c.get("threshold"), stage=s["id"]))
    return out


# The trace's kinds the rules above are read from (or that decide nothing: a stage's state, raw scores).
KNOWN = {"stage", "check", "ingest.read", "sync.fit", "sync.map", "transcribe.marked", "transcribe.dropped",
         "transcribe.sound", "transcribe.boundary", "transcribe.declined", "transcribe.cuts", "transcribe.untranslated",
         "transcribe.joined", "align.said", "align.offsets", "align.guard", "align.written", "align.estimate",
         "source.frames", "pair.units", "pair.placement", "influence.merge", "influence.directions", "influence.raw",
         "influence.hosts", "wordgloss.written", "hybrid.code", "vocab.offset", "vocab.names", "vocab.respelt",
         "vocab.words", "gloss.names"}


def _other(r: Reading, v: str) -> list[dict]:
    """A note of a kind no rule above reads (a stage that traces something new) is a decision of a rule named by its
    kind, so that it is listed before this module knows it: its `t0` and `t1` (or `t`), `text`, `next` and `why`
    where it has them, its other fields as its values (a list as its length)."""
    out = []
    for note in r.trace(v):
        kind = note.get("kind")
        if not isinstance(kind, str) or kind in KNOWN:
            continue
        t0 = note.get("t0", note.get("t"))
        t0, t1 = (t0 if isinstance(t0, (int, float)) else None), note.get("t1")
        values = {k: (f"{len(x)} items" if isinstance(x, list) and len(x) > 6 else x) for k, x in note.items()
                  if k not in ("kind", "at", "t", "t0", "t1", "text", "next", "why", "dir")}
        d = decision(kind, v, t0=t0, t1=t1 if isinstance(t1, (int, float)) else None, text=str(note.get("text") or ""),
                     next=flat(str(note["next"])) if note.get("next") else None,
                     why=note["why"] if isinstance(note.get("why"), str) else None, values=values,
                     translation=str(note["dir"]).split("-")[0] if note.get("dir") else None)
        d["english"] = english_at(r, v, t0, d["t1"])
        out.append(d)
    return out


# What one job decides that another didn't.

SAME_PLACE_MS = 1000  # how far apart two decisions on different texts may start and still be one, on a text that changed


def squeezed(text) -> str:
    return "".join((text or "").split())


def diff(now: list[dict], before: list[dict]) -> dict:
    """The decisions of one job (`now`) against another's (`before`), both as decisions() gives them:

    {"made": those only `now` has, "unmade": those only `before` has, "changed": [{"was", "now"}], the same decision
    on a text that changed, "same": how many are in both, "counts": [{"rule", "variant", "translation", "made",
    "unmade", "changed", "same"}], a row for each rule of each source (and translation) either job has, in the
    rules' order}.

    A decision is known by what was decided on what, never by when: its rule, source, translation and reason, the
    text it concerns and what follows it (`next`), spaces aside. So one whose line moved, or whose values changed,
    is the same; one whose reason changed (a line held for another reason, a check that fails now) is unmade and
    made. Where both jobs decide on one text more than once (うっ taken out five times), those nearest in time are
    the same ones, and what is left over is made or unmade.

    A text can change between two jobs without the decision changing: the reader takes a label out of a line it
    didn't before, and every later rule's decision on that line has another text. What is left over is therefore
    paired once more, by place: a decision made and one unmade, of one rule, source, translation and reason, that
    overlap in time or start within SAME_PLACE_MS of each other, are one decision on a text that changed
    ("changed": both are given, so nothing is hidden by it), nearest first."""
    def by(key, found):
        groups = {}
        for d in found:
            groups.setdefault(key(d), []).append(d)
        return groups

    def nearest(old: list, new: list, near=lambda a, b: True) -> list[tuple]:
        """Pairs (one of old, one of new), nearest in time first (in order, for those with no time); each once."""
        apart = lambda a, b: abs(a["t0"] - b["t0"]) if None not in (a["t0"], b["t0"]) else 0
        pairs, taken_old, taken_new = [], set(), set()
        for _, i, j in sorted((apart(a, b), i, j) for i, a in enumerate(old) for j, b in enumerate(new) if near(a, b)):
            if i not in taken_old and j not in taken_new:
                pairs.append((old[i], new[j]))
                taken_old.add(i)
                taken_new.add(j)
        return pairs

    what = lambda d: (d["rule"], d["variant"], d["translation"], d["reason"])
    exact = lambda d: (*what(d), squeezed(d["text"]), squeezed(d.get("next")))
    same, matched = 0, set()
    old_by = by(exact, before)
    for key, new in by(exact, now).items():
        for a, b in nearest(old_by.get(key, []), new):
            matched |= {id(a), id(b)}
            same += 1
    unmade, made = ([d for d in found if id(d) not in matched] for found in (before, now))

    def near(a, b):
        if None in (a["t0"], b["t0"]):
            return False
        return overlap(a["t0"], a["t1"], b["t0"], b["t1"]) > 0 or abs(a["t0"] - b["t0"]) <= SAME_PLACE_MS

    changed, old_by = [], by(what, unmade)
    for key, new in by(what, made).items():
        for a, b in nearest(old_by.get(key, []), new, near):
            matched |= {id(a), id(b)}
            changed.append({"was": a, "now": b})
    unmade, made = ([d for d in found if id(d) not in matched] for found in (unmade, made))
    place = {id(d): k for k, d in enumerate(now)}
    changed.sort(key=lambda c: place[id(c["now"])])

    rows = {}
    scope = lambda d: (d["rule"], d["variant"], d["translation"])
    for d in [*now, *before]:  # in the rules' order, as decisions() lists them
        rows.setdefault(scope(d), {"rule": d["rule"], "variant": d["variant"], "translation": d["translation"],
                                   "made": 0, "unmade": 0, "changed": 0, "same": 0})
    for group, found in (("made", made), ("unmade", unmade), ("changed", [c["now"] for c in changed])):
        for d in found:
            rows[scope(d)][group] += 1
    left = {id(d) for d in made} | {id(c["now"]) for c in changed}
    for d in now:
        if id(d) not in left:
            rows[scope(d)]["same"] += 1
    order = list(RULES)
    counts = sorted(rows.values(), key=lambda c: order.index(c["rule"]) if c["rule"] in order else len(order))
    return {"made": made, "unmade": unmade, "changed": changed, "same": same, "counts": counts}


# Disagreements.

def disagreements(r: Reading, kinds=None, note: str | None = None) -> list[dict] | None:
    """The two sources' pairs of the kinds asked for (default: compare.DISAGREEMENTS; with `note` and no kinds, of
    any kind) that have `note` (if given), in time order: {"kind", "notes", "group", "t0", "t1", "written", "heard",
    "dt_ms", "score" (the written word's), "line" (the subtitle line it is counted with), "sung" (whether that line is
    a lyric, which the summary counts apart), "subtitles_line",
    "transcript_line" (the texts; None where there is none), "english"}. From the comparison's pairs
    (job.<n>/compare.json), else from the bundle's compare tracks, which have no equal pairs. None for a job whose
    sources weren't compared."""
    from .compare import DISAGREEMENTS
    if kinds is None and note is None:
        kinds = DISAGREEMENTS
    words = {side: r.items(f"{v}.src.words") for side, v in (("sub", "subtitles"), ("heard", "transcript"))}
    lines = {side: r.items(f"{v}.src.lines") for side, v in (("sub", "subtitles"), ("heard", "transcript"))}
    comparison = r.comparison()
    lyrics = {x["line"] for x in (comparison or r.data("compare")).get("lines") or [] if x.get("sung")}
    if comparison and comparison.get("pairs") is not None:
        pairs = comparison["pairs"]
    elif r.stage("compare") and r.stage("compare")["state"] == "done":
        ref = lambda refs, track: next((int(x.rsplit("/", 1)[1]) for x in refs if x.startswith(track)), None)
        pairs = [{"sub": ref(i["from"], "subtitles.src.words/"), "heard": ref(i["from"], "transcript.src.words/"),
                  **{k: i["attrs"].get(k) for k in ("kind", "line", "dt_ms")},
                  **{k: i["attrs"][k] for k in ("notes", "group") if k in i["attrs"]}}
                 for id in ("compare.disagreements", "compare.minor") for i in r.items(id)]
    else:
        return None
    out = []
    for p in pairs:
        if kinds is not None and p.get("kind") not in kinds or note and note not in (p.get("notes") or ()):
            continue
        w = {side: words[side][p[side]] if p.get(side) is not None and p[side] < len(words[side]) else None
             for side in ("sub", "heard")}
        ends = [x for x in w.values() if x]
        t0, t1 = (min(x["t0"] for x in ends), max(x["t1"] for x in ends)) if ends else (None, None)
        k = p.get("line")
        sub_line = lines["sub"][k] if isinstance(k, int) and k < len(lines["sub"]) else None
        if w["heard"]:
            at = w["heard"]["attrs"].get("line")
            heard_line = lines["heard"][at] if isinstance(at, int) and at < len(lines["heard"]) else None
        else:  # nothing heard for it: what the transcript has over the word
            over = [i for i in lines["heard"] if t0 is not None and overlap(i["t0"], i["t1"], t0, t1) > 0]
            heard_line = max(over, key=lambda i: overlap(i["t0"], i["t1"], t0, t1), default=None)
        out.append({"kind": p.get("kind"), "notes": list(p.get("notes") or []), "group": p.get("group"),
                    "t0": t0, "t1": t1, "written": w["sub"] and w["sub"]["text"].strip(),
                    "heard": w["heard"] and w["heard"]["text"].strip(), "dt_ms": p.get("dt_ms"),
                    "score": w["sub"] and w["sub"]["attrs"].get("score"), "line": k, "sung": k in lyrics,
                    "subtitles_line": sub_line and flat(sub_line["text"]),
                    "transcript_line": heard_line and flat(heard_line["text"]),
                    "english": english_of(r, "subtitles", k if sub_line else None, t0, t1)})
    return sorted(out, key=lambda d: (d["t0"] is None, d["t0"] or 0))


# Everything at a moment.

def source_sync(r: Reading, v: str) -> tuple[list[dict], dict]:
    """How variant v's source file was moved onto the audio, as its trace has it (sync.map): the segments (none when
    it wasn't moved), and the lines the move dropped by (t0, t1, text) in the file's time."""
    for m in r.data("sync", v, None).get("maps") or []:
        if m.get("side") == "src" and m.get("moved"):
            return m.get("segments") or [], {(x.get("t0"), x.get("t1"), flat(x.get("text"))): x
                                             for x in m.get("dropped") or []}
    return [], {}


def on_audio(t0: int, t1: int, segments: list[dict], dropped: dict | None = None) -> tuple[int, int] | None:
    """A span of a moved file on the audio, through the segment holding its start (sync.TimeMap.apply, unclamped);
    for a line the move dropped, where it would have gone. None when the file wasn't moved or no segment holds it."""
    if dropped is not None:
        return tuple(dropped["at"]) if dropped.get("at") else None
    if (s := segment_at(segments, t0)) is None:
        return None
    return tuple(round(t / s["rate"] - s["lag_s"] * 1000) for t in (t0, t1))


def moment(r: Reading, at: int, around: int = 6000, variant: str | None = None) -> list[dict]:
    """Everything within `around` ms either side of `at`, in time order: rows {"t0", "t1", "what", "variant", "id",
    "text", "detail": [lines said under it]}. what: "cue" (a line of the spoken-language file as it was read, with
    what the reader did to it; where the file's sync put it, with its time in the file, when the file was moved: a
    line the sync dropped where it would have gone, and why), "dropped" (a line the reader or the transcript's making took out), "line" (a source
    line, with its words and its English), "translation" (a line of a translation), "unit" (a merged unit), "page",
    "compare" (a pair of the two sources that isn't equal) and "decision"."""
    lo, hi = at - around, at + around
    within = lambda i: i["t0"] <= hi and i["t1"] >= lo
    rows = []

    def row(what, v, i, text=None, detail=(), id=None):
        rows.append({"t0": i["t0"], "t1": i["t1"], "what": what, "variant": v, "id": id, "text": flat(i["text"]
                     if text is None else text), "detail": [x for x in detail if x]})

    for v in variants_of(r, variant):
        shown = {ref: i for i in r.items(f"{v}.src.lines") for ref in i["from"]}
        segments, synced_out = source_sync(r, v)
        for i in r.items(f"{v}.src.raw"):
            a, line = i["attrs"], shown.get(f"{v}.src.raw/{i['id']}")
            out = synced_out.get((i["t0"], i["t1"], flat(i["text"])))
            file_at, on = (i["t0"], i["t1"]), on_audio(i["t0"], i["t1"], segments, out)
            if on is not None:  # the file's cue where its sync put it, beside the line it became
                i = {**i, "t0": on[0], "t1": on[1]}
            if not within(i):
                continue
            did = (f"changed ({a['why']}): the file has {flat(a.get('was'))}" if a.get("why") else None)
            where = f"read as line {line['id']}" if line else \
                f"dropped by the sync: {out.get('why')}" if out else \
                "not a line of the source (dropped, or joined to another)"
            row("cue", v, i, detail=[did, where, f"in the file at {span(*file_at)}" if on is not None else None],
                id=f"{v}.src.raw/{i['id']}")
        for id in (f"{v}.src.dropped", f"{v}.dropped"):
            for i in filter(within, r.items(id)):
                row("dropped", v, i, detail=[f"why: {i['attrs'].get('why')}"], id=f"{id}/{i['id']}")
        words = {}
        for w in r.items(f"{v}.src.words"):
            words.setdefault(w["attrs"].get("line"), []).append(w)
        for k, i in enumerate(r.items(f"{v}.src.lines")):
            if not within(i):
                continue
            a, english = i["attrs"], line_english(r, v, k)
            own = a.get("own")
            placed = [f"own cue {span(*own)}" if own and own != [i["t0"], i["t1"]] else None,
                      f"shift {a['shift_ms']:+d} ms" if a.get("shift_ms") else None,
                      f"framed by {a['framed']}" if a.get("framed") not in (None, "words") else None,
                      f"held ({a['held']}), first found {span(*a['found'])}" if a.get("held") and a.get("found") else None]
            row("line", v, i, id=f"{v}.src.lines/{i['id']}", detail=[
                "; ".join(p for p in placed if p),
                "words: " + "  ".join(word_text(w) for w in words.get(k, [])) if words.get(k) else None,
                *(f"en ({t}): {english[t]}" for t in TRANSLATIONS if t in english),
                None if english else "en: none (no translation line is paired with it)"])
        for t in TRANSLATIONS:
            placed = {ref: p for p in r.items(f"{v}.{t}.placed") for ref in p["from"]}
            for i in filter(within, r.items(f"{v}.{t}.lines")):
                p = placed.get(f"{v}.{t}.lines/{i['id']}")
                moved = p and (p["t0"], p["t1"]) != (i["t0"], i["t1"])
                row("translation", v, i, id=f"{v}.{t}.lines/{i['id']}",
                    detail=[f"placed at {span(p['t0'], p['t1'])}" if moved else None])
            starts = {str(p["attrs"].get("unit")): p["attrs"] for p in r.items(f"{v}.{t}.boundaries.merged")}
            for i in filter(within, r.items(f"{v}.{t}.merged")):
                a, why = i["attrs"], starts.get(str(i["id"]), {})
                row("unit", v, i, id=f"{v}.{t}.merged/{i['id']}", text=f"{flat(a.get('src_text'))}  =  {flat(i['text'])}",
                    detail=[f"merged from units {a['units']} (crossed), answers {a.get('answers')}"
                            if a.get("why") else None,
                            f"starts apart from the unit before: {why['reason']}"
                            + (f", answers {why['answers']}" if why.get("answers") else "")
                            if why.get("reason") not in (None, "uncrossed") else None])
            for i in filter(within, r.items(f"{v}.{t}.pages")):
                a = i["attrs"]
                row("page", v, i, id=f"{v}.{t}.pages/{i['id']}",
                    detail=[f"unit {a.get('unit')} part {a.get('part')}, ends: {a.get('ending')}"
                            + (f", warnings: {', '.join(a['warnings'])}" if a.get("warnings") else "")])
    if variant is None:
        for d in disagreements(r, kinds=("different", "only-written", "only-heard", "spelling", "sound")) or []:
            if d["t0"] is not None and d["t0"] <= hi and d["t1"] >= lo:
                rows.append({"t0": d["t0"], "t1": d["t1"], "what": "compare", "variant": None, "id": None,
                             "text": f"{d['kind']}: written {d['written'] or '-'} / heard {d['heard'] or '-'}",
                             "detail": [", ".join(filter(None, [
                                 f"dt {d['dt_ms']:+d} ms" if d["dt_ms"] is not None else None,
                                 f"score {d['score']}" if d["score"] is not None else None,
                                 f"notes {', '.join(d['notes'])}" if d["notes"] else None]))]})
    # What a row above already says: a line taken out (but of the translation's file, which has no row), a cue changed
    # or dropped by the sync.
    said_above = (*READER_RULES.values(), "song", "cry", "latin", "silence", "unsupported", "hallucination", "label",
                  "reading", "split", "sync")
    for d in decisions(r, variant):
        if d["rule"] in ("check", "merge-gap") or d["t0"] is None or not (d["t0"] <= hi and d["t1"] >= lo) \
                or d["rule"] in said_above and d.get("side") != "tr":
            continue
        rows.append({"t0": d["t0"], "t1": d["t1"], "what": "decision", "variant": d["variant"], "id": None,
                     "text": f"{d['rule']}{' [' + d['reason'] + ']' if d['reason'] else ''}"
                             f"{' (' + d['translation'] + ')' if d['translation'] else ''}: {d['text']}"
                             + (f"  ->  {d['next']}" if d.get("next") else ""),
                     "detail": [x for x in (d["why"], values_text(d)) if x]})
    kinds = ("cue", "dropped", "line", "translation", "unit", "page", "compare", "decision")
    return sorted(rows, key=lambda x: (x["t0"], kinds.index(x["what"]), x["variant"] or "", x["t1"]))


def word_text(w: dict) -> str:
    """A word as `show` lists it: its text, when it is said (s past the minute of its start), its score and its
    reading."""
    a = w["attrs"]
    read = a.get("said") or (a.get("read") or [""])[0]
    score = "" if a.get("score") is None else f" {a['score']:.2f}"
    timed = "" if a.get("timed") is False else f" {w['t0'] % 60000 / 1000:.2f}-{w['t1'] % 60000 / 1000:.2f}"
    return f"{w['text'].strip()}[{timed.strip()}{score}{' ' + read if read and read != w['text'].strip() else ''}]"


# The command line.

def arguments(prog: str, description: str) -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(prog=f"python -m learnsubs.debug {prog}", description=description)
    p.add_argument("run", help="a run's name (in --runs), or its directory")
    p.add_argument("--job", type=int, metavar="N", help="the job read (default: the run's newest)")
    p.add_argument("--runs", metavar="DIR", help="where runs are kept (default: work/debug)")
    p.add_argument("--json", action="store_true", help="print JSON")
    return p


def opened(args) -> Reading | None:
    """The job the arguments name; None, with why on stderr, when it isn't there."""
    try:
        return Reading(reading.find(args.run, args.runs), args.job)
    except reading.NoRun as e:
        print(e, file=sys.stderr)
        return None


def heading(r: Reading) -> str:
    return f"{r.name} job {r.n}"


def decision_lines(d: dict) -> list[str]:
    when = "" if d["t0"] is None else clock(d["t0"]) if d["t1"] == d["t0"] else span(d["t0"], d["t1"])
    if d.get("timeline") == "file":
        when += " (file)"
    head = f"  {when:<19} " + (f"[{d['reason']}] " if d["reason"] else "") + d["text"]
    out = [head + (f"  ->  {d['next']}" if d.get("next") else "")]
    out += [f"      en: {' | '.join(d['english'])}"] if d["english"] and d["english"] != [d["text"]] else []
    out += [f"      {d['why']}"] if d.get("why") else []
    return out + ([f"      on: {said}"] if (said := values_text(d)) else [])


def values_text(d: dict) -> str:
    """The values a decision was made on, and its threshold where the trace has one, on one line."""
    values = [f"{k.removesuffix('_ms') if k in TIMES else k} {value_text(k, x)}" for k, x in d["values"].items()
              if x is not None]
    if d.get("threshold") is not None:
        values.append(f"threshold {value_text('', d['threshold'])}")
    return "; ".join(values)


TIMES = ("boundary_ms", "cut_ms", "cue_start_ms")  # values that are times on the audio's timeline (ms)
# And those that are spans of it ([start, end], ms), or ("file") of a subtitle file's own timeline, before its sync.
SPANS = ("first_found", "own", "translation_at", "file")


def value_text(key: str, x) -> str:
    """A decision's value for a reader: a time as a clock, a span as two, a number to three places."""
    if key in TIMES and isinstance(x, (int, float)):
        return clock(x, 2)
    if key in SPANS and isinstance(x, list) and len(x) == 2 and None not in x:
        return f"{clock(x[0], 2)}-{clock(x[1], 2)}"
    rounded = lambda v: round(v, 3) if isinstance(v, float) else [rounded(i) for i in v] if isinstance(v, list) else \
        {k: rounded(i) for k, i in v.items()} if isinstance(v, dict) else v
    return json.dumps(rounded(x), ensure_ascii=False)


def scope_text(variant, translation) -> str:
    return "/".join(x for x in (variant, translation) if x) or "run"


def rules_of(found: list[dict]) -> list[str]:
    """The rules these decisions are of, in RULES' order, those it doesn't name after them."""
    return [rule for rule in RULES if any(d["rule"] == rule for d in found)] + \
        sorted({d["rule"] for d in found} - set(RULES))


def listed(found: list[dict], quiet=True) -> list[str]:
    """Decisions as `decisions` lists them: grouped by rule, source and translation, each group under its count and
    what the rule is. quiet: a rule of QUIET is only counted."""
    out, groups = [], {}
    for d in found:
        groups.setdefault((d["rule"], d["variant"], d["translation"]), []).append(d)
    for (rule, v, t), ds in groups.items():
        by = {}
        for d in ds:
            if d["reason"] is not None:
                by[d["reason"]] = by.get(d["reason"], 0) + 1
        reasons = f" ({', '.join(f'{k} {n}' for k, n in by.items())})" if by else ""
        out += ["", f"== {rule}, {scope_text(v, t)}: {len(ds)}{reasons}", f"   {RULES.get(rule, '')}"]
        if rule in QUIET and quiet:
            out.append(f"   (--rule={rule} lists them)")
            continue
        out += [line for d in ds for line in decision_lines(d)]
    return out


def earlier(r: Reading, versus: str) -> Reading:
    """The job a job is compared with: "prev", the last before it that has a bundle, or a job's number. Raises
    reading.NoRun."""
    if versus == "prev":
        before = [k for k in reading.jobs(r.run_dir) if k < r.n]
        if not before:
            raise reading.NoRun(f"{heading(r)} has no job before it to compare with")
        return Reading(r.run_dir, before[-1])
    return Reading(r.run_dir, int(versus))


def against(r: Reading, before: Reading, variant=None, rule=None) -> dict:
    """What job `r` decides that job `before` of the same run didn't, and what it no longer does (diff), of one
    source's and one rule's decisions when given: diff's value, with "run", "job" and "against" (the two jobs'
    numbers) and "differs": why the two aren't compared, when they were made from different inputs (score.same_inputs;
    then nothing else is filled in)."""
    from . import score  # which reads its rules from this module
    out = {"run": r.name, "job": r.n, "against": before.n, "differs": score.same_inputs(score.inputs(r), score.inputs(before)),
           "made": [], "unmade": [], "changed": [], "same": 0, "counts": []}
    if not out["differs"]:
        both = [[d for d in decisions(x, variant) if rule in (None, d["rule"])] for x in (r, before)]
        out.update(diff(*both))
    return out


def against_lines(delta: dict, rule=None) -> list[str]:
    """A diff for a reader: the counts first (in all, then a row for each rule that changed and a line of those that
    didn't), then under each rule the decisions made, those unmade and those that are the same on a text that
    changed."""
    title = f"{delta['run']} job {delta['job']} against job {delta['against']}"
    if delta["differs"]:
        return [f"{title}: made from different inputs, not compared", *(f"  {why}" for why in delta["differs"])]
    out = [f"{title}: {len(delta['made'])} decisions made, {len(delta['unmade'])} unmade, {len(delta['changed'])} the "
           f"same on a text that changed, {delta['same']} the same" + (f" (rule {rule})" if rule else "")]
    moved = [c for c in delta["counts"] if c["made"] or c["unmade"] or c["changed"]]
    if moved:
        out += ["", f"{'rule':<17} {'of':<22} {'made':>5}  {'unmade':>6}  {'text changed':>12}  {'same':>5}"]
        out += [f"{c['rule']:<17} {scope_text(c['variant'], c['translation']):<22} {c['made']:>5}  {c['unmade']:>6}  "
                f"{c['changed']:>12}  {c['same']:>5}" for c in moved]
    still = {}
    for c in delta["counts"]:
        if c not in moved:
            still[c["rule"]] = still.get(c["rule"], 0) + c["same"]
    if still:
        out += wrapped("the same in both: ", [f"{k} {n}" for k, n in still.items()])
    groups = {}
    for name, found in (("made", delta["made"]), ("unmade", delta["unmade"]), ("changed", delta["changed"])):
        for d in found:
            key = d["now"] if name == "changed" else d
            groups.setdefault((key["rule"], key["variant"], key["translation"]), {}).setdefault(name, []).append(d)
    for c in moved:  # in the rules' order
        rule_, v, t = c["rule"], c["variant"], c["translation"]
        found = groups.get((rule_, v, t), {})
        counted = ([f"{c['made']} made, {c['unmade']} unmade"] if c["made"] or c["unmade"] else []) + \
            ([f"{c['changed']} the same on a text that changed"] if c["changed"] else [])
        out += ["", f"== {rule_}, {scope_text(v, t)}: {', '.join(counted)}", f"   {RULES.get(rule_, '')}"]
        for name in ("made", "unmade"):
            if found.get(name):
                out += [f" {name}:"] + [line for d in found[name] for line in decision_lines(d)]
        if found.get("changed"):
            out.append(" the same, on a text that changed:")
            for pair in found["changed"]:
                now, was = pair["now"], decision_lines(pair["was"])
                out += [was[0], f"      now: {now['text']}" + (f"  ->  {now['next']}" if now.get("next") else ""),
                        *was[1:]]
    return out


def wrapped(label: str, parts: list[str], width: int = 118, sep: str = ", ") -> list[str]:
    """`parts` joined after `label`, on as many lines as it takes at `width`, each continued under the first."""
    lines, line = [], label
    for k, p in enumerate(parts):
        piece = p + (sep if k < len(parts) - 1 else "")
        if len(line) + len(piece) > width and line.strip() and line != label:
            lines.append(line.rstrip())
            line = " " * len(label)
        line += piece
    return lines + [line.rstrip()]


def main_decisions(argv) -> int:
    p = arguments("decisions", "Every decision the stages traced, grouped by rule; with --against, those the job makes "
                  "that an earlier job of the run didn't (made) and those it no longer makes (unmade).")
    p.add_argument("--rule", help="only this rule's decisions (a name that matches none lists the rules there are)")
    p.add_argument("--variant", help="only this source's: subtitles, transcript or hybrid")
    p.add_argument("--against", metavar="prev|N",
                   help="list what changed against another job of the run: the one before it (prev), or job N")
    args = p.parse_args(argv)
    if args.against is not None and args.against != "prev" and not args.against.isdigit():
        p.error("--against is prev or a job's number")
    if (r := opened(args)) is None:
        return 1
    found = decisions(r, args.variant)
    before, title = None, heading(r)
    if args.against is not None:
        try:
            before = earlier(r, args.against)
        except reading.NoRun as e:
            print(e, file=sys.stderr)
            return 1
        found, title = found + decisions(before, args.variant), f"neither {heading(r)} nor job {before.n}"
    there = rules_of(found)
    if args.rule is not None and args.rule not in there:
        print(f"{title} has {'a' if before else 'no'} decision of a rule {args.rule!r}. The rules "
              f"{'they have' if before else 'it has'}:", file=sys.stderr)
        for rule in there:
            print(f"  {rule:<16} {sum(d['rule'] == rule for d in found):>5}  {RULES.get(rule, '')}", file=sys.stderr)
        return 1
    if before is not None:
        delta = against(r, before, args.variant, args.rule)
        if delta["differs"]:
            print(f"{heading(r)} and job {before.n} were made from different inputs, and are not compared:",
                  *(f"  {why}" for why in delta["differs"]), sep="\n", file=sys.stderr)
            return 1
        print(json.dumps(delta, ensure_ascii=False, indent=1) if args.json else "\n".join(against_lines(delta, args.rule)))
        return 0
    if args.rule is not None:
        found = [d for d in found if d["rule"] == args.rule]
    if args.json:
        print(json.dumps({"run": r.name, "job": r.n, "decisions": found}, ensure_ascii=False, indent=1))
        return 0
    print(f"{heading(r)}: {len(found)} decisions of {len({d['rule'] for d in found})} rules")
    print("\n".join(listed(found, quiet=args.rule is None)))
    return 0


def main_disagreements(argv) -> int:
    from .compare import KINDS, NOTES, PARTICLE
    p = arguments("disagreements", "The two sources' pairs that aren't equal, with both texts and the English.")
    p.add_argument("--kind", action="append", choices=[k for k in KINDS if k != "equal"],
                   help="only pairs of this kind (may be given again; default: different, only-written, only-heard)")
    p.add_argument("--note", choices=(*NOTES, PARTICLE), help="only pairs with this note (of any kind, unless --kind)")
    args = p.parse_args(argv)
    if (r := opened(args)) is None:
        return 1
    found = disagreements(r, args.kind, args.note)
    if found is None:
        print(f"{heading(r)}: its two sources weren't compared (not a run of both, or a job failed)", file=sys.stderr)
        return 1
    if args.json:
        print(json.dumps({"run": r.name, "job": r.n, "disagreements": found}, ensure_ascii=False, indent=1))
        return 0
    by = {}
    for d in found:
        by[d["kind"]] = by.get(d["kind"], 0) + 1
    sung = sum(d["sung"] for d in found)
    print(f"{heading(r)}: {len(found)} pairs ({', '.join(f'{k} {n}' for k, n in by.items()) or 'none'})"
          + (f", {sung} of them on lyric lines (sung)" if sung else ""))
    for d in found:
        more = [f"dt {d['dt_ms']:+d} ms" if d["dt_ms"] is not None else None,
                f"score {d['score']}" if d["score"] is not None else None, *d["notes"], "sung" if d["sung"] else None]
        print(f"\n  {span(d['t0'], d['t1']):<19} {d['kind']:<12} written {d['written'] or '-'}  /  heard "
              f"{d['heard'] or '-'}   {', '.join(m for m in more if m)}")
        print(f"      subtitles : {d['subtitles_line'] or '(no subtitle line there)'}")
        print(f"      transcript: {d['transcript_line'] or '(no transcript line there)'}")
        print(f"      en        : {' | '.join(d['english']) or '(none)'}")
    return 0


def main_show(argv) -> int:
    p = arguments("show", "Everything at a moment of a run, in time order.")
    p.add_argument("--at", required=True, metavar="M:SS[.s]", help="the moment, on the audio's timeline")
    p.add_argument("--span", type=float, default=6.0, metavar="S", help="seconds either side of it (default 6)")
    p.add_argument("--variant", help="only this source's: subtitles, transcript or hybrid")
    args = p.parse_args(argv)
    try:
        at = reading.parse_clock(args.at)
    except ValueError as e:
        p.error(str(e))
    if (r := opened(args)) is None:
        return 1
    rows = moment(r, at, round(args.span * 1000), args.variant)
    if args.json:
        print(json.dumps({"run": r.name, "job": r.n, "at": at, "span_ms": round(args.span * 1000), "rows": rows},
                         ensure_ascii=False, indent=1))
        return 0
    print(f"{heading(r)}, {clock(at - round(args.span * 1000))} to {clock(at + round(args.span * 1000))}: {len(rows)} rows")
    for x in rows:
        who = {"cue": "file", "compare": "both"}.get(x["what"], x["variant"] or "")
        if x["what"] in ("translation", "unit", "page") and x["id"]:
            who = "/".join(x["id"].split(".")[:2])
        print(f"{span(x['t0'], x['t1']):<19} {x['what']:<11} {who:<21} {x['text']}")
        for line in x["detail"]:
            print(f"{'':<20}{line}")
    return 0
