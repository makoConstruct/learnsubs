"""What a variant's job directory holds, as the bundle's two shapes (see bundle.py): tracks on the audio's timeline and
word matchings, by the stage that made them, and the roles the supplied translation played (relations).

Each stage's contents are made from the files the job wrote and the trace (trace.py's kinds), as they are when it is
called: a job still running has some of them, or half of one, and what can't be read yet is left out. Times are
integer ms on the audio's timeline; a subtitle file's own times, before its sync, are said to be ("timeline": "file").

Standard library at module level; the pipeline's readers (pysubs2, through text.py) only when a file is read."""
import json
import math
from collections import Counter
from pathlib import Path

SIDES = ("src", "tr", "subtitles", "gloss")  # a track id's second part, when it names a side
OWN_MS = 1  # how far a transcript line's own start is from its boundary note's time: one rounded, the other cut


def load_json(path: Path):
    """The file's JSON, or None while it is missing or half written."""
    try:
        return json.loads(Path(path).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None


def ms(seconds) -> int | None:
    return None if seconds is None else round(seconds * 1000)


def word_span(w: dict, line: dict) -> tuple[int, int, bool]:
    """An aligned source word's span (ms) as <variant>.src.words has it, and whether it is its own: its times, or its
    line's when it hasn't both."""
    timed = w.get("start") is not None and w.get("end") is not None
    return (ms(w["start"]), ms(w["end"]), True) if timed else (ms(line["start"]), ms(line["end"]), False)


NOTES = "♪♫"  # music notes, which mark a song's lyrics in a subtitle line
_ROW_START = "-‐‑–—―－ \t‎‏"  # a speaker's dash, spaces and direction marks before a row's words


def sung(text: str) -> bool:
    """Whether a source line, as shown (rows split by "\\n"), is a song's lyric: each of its rows with a letter or
    digit in it begins or ends with a music note, its speaker dash and italics aside, or lies between a row that opens
    a note and the one that closes it ("♪ Sailin' away on the crest of a wave\\nIt's like magic ♪", "-♪ War, huh
    ♪\\n-♪ Yeah ♪"). A line with a row said ("-♪ It's time to… ♪\\n-Okay.") is dialogue, as is one without a note."""
    if not any(n in text for n in NOTES):
        return False
    rows = [r.replace("<i>", "").replace("</i>", "").strip(_ROW_START) for r in text.split("\n")]
    rows = [r for r in rows if any(c.isalnum() for c in r)]
    inside = False
    for row in rows:
        starts, ends, count = row[0] in NOTES, row[-1] in NOTES, sum(c in NOTES for c in row)
        if not (starts or ends or inside):
            return False
        if count % 2:  # a note that opens a row and goes on, or one that closes it
            inside = starts and not ends
    return bool(rows)


def item(id, t0, t1, text="", attrs=None, came_from=()) -> dict:
    return {"id": str(id), "t0": int(t0), "t1": int(t1), "text": text or "", "attrs": attrs or {},
            "from": list(came_from)}


def track(id: str, kind: str, items: list) -> dict:
    """A track; its name is its id without the variant and side ("transcript.gloss.units": "units")."""
    rest = id.split(".")[1:]
    if len(rest) > 1 and rest[0] in SIDES:
        rest = rest[1:]
    return {"id": id, "name": ".".join(rest), "kind": kind, "items": items}


def level(wav: Path, step_ms: int = 20) -> dict | None:
    """audio.level: the RMS of each step of a 16-bit WAV, from 0 to 1; None without one."""
    import wave

    import numpy as np
    try:
        with wave.open(str(wav)) as w:
            rate, width, channels = w.getframerate(), w.getsampwidth(), w.getnchannels()
            frames = w.readframes(w.getnframes())
    except (OSError, EOFError, wave.Error):
        return None
    if width != 2:
        return None
    x = np.frombuffer(frames, dtype="<i2").reshape(-1, channels).mean(axis=1) / 32768.0
    step = rate * step_ms // 1000
    x = np.pad(x, (0, -len(x) % step)).reshape(-1, step)
    values = np.sqrt((x ** 2).mean(axis=1)) if len(x) else np.zeros(0)
    return {"id": "audio.level", "name": "level", "kind": "level", "step_ms": step_ms,
            "values": [round(float(v), 4) for v in values]}


def read_srt(path: Path) -> list[tuple[int, int, str]]:
    """Every line of an SRT as (start, end, its text as layers keep it); [] while it can't be read."""
    import pysubs2
    from pysubs2.exceptions import Pysubs2Error

    from ..text import canon
    try:
        return [(e.start, e.end, canon(e.plaintext)) for e in pysubs2.load(str(path)) if not e.is_comment]
    except (OSError, ValueError, Pysubs2Error):  # missing, or half written
        return []


def translation_lines(path: Path, gloss=False) -> list[tuple[int, int, str]]:
    """A translation's lines as its layer has them (timings.export: text.load_cues with clean_tr, a gloss's a line for
    each source line), with their text."""
    from pysubs2.exceptions import Pysubs2Error

    from ..text import canon, clean_tr, load_cues
    try:
        return [(c.start, c.end, canon(c.raw)) for c in load_cues(path, clean_tr, every_line=gloss)]
    except (OSError, ValueError, Pysubs2Error):  # missing, or half written
        return []


def matched(texts: list[str], raw: list[tuple[int, int, str]]) -> list[int | None]:
    """For each of `texts` in order, the line of `raw` with that text, taken in order (a sync or the reader may have
    dropped some of raw's)."""
    out, at = [], 0
    for text in texts:
        k = next((k for k in range(at, len(raw)) if raw[k][2] == text), None)
        out.append(k)
        if k is not None:
            at = k + 1
    return out


def text_join(texts: list[str], lines: list[str]) -> list[tuple[int | None, bool]]:
    """For each of `texts` in order, the line of `lines` it is, taken in order (as matched does), and whether that is
    inferred: a text found once among the lines is not; one found more than once, or only once its case and spaces are
    set aside, is. (None, False) for a text found neither way."""
    squeeze = lambda x: "".join(x.split()).casefold()
    out, at = [], 0
    for text in texts:
        k = next((k for k in range(at, len(lines)) if lines[k] == text), None)
        inferred = k is None or lines.count(text) > 1
        if k is None:
            k = next((k for k in range(at, len(lines)) if squeeze(lines[k]) == squeeze(text)), None)
        out.append((k, inferred) if k is not None else (None, False))
        if k is not None:
            at = k + 1
    return out


def segment_at(segments: list[dict], t: int) -> dict | None:
    """The sync.map segment holding subtitle time t (ms), if one does."""
    for s in segments:
        if (-math.inf if s.get("t0") is None else s["t0"]) <= t < (math.inf if s.get("t1") is None else s["t1"]):
            return s
    return None


def bare(record: dict, *also) -> dict:
    """A trace note without what every one has (its kind and time), and `also`."""
    return {k: v for k, v in record.items() if k not in ("kind", "at", *also)}


def told(event: dict) -> dict:
    """An event without what every one has (its type and time)."""
    return {k: v for k, v in event.items() if k not in ("type", "at")}


def places(words: list[dict]) -> list[int]:
    """Each word's place among the words of its line (its `cue`) in this list."""
    seen, out = {}, []
    for w in words:
        seen[w["cue"]] = seen.get(w["cue"], -1) + 1
        out.append(seen[w["cue"]])
    return out


def syncs(records) -> list[dict]:
    """The sync.map records, each with the sync.fit noted just before it (its global fit) as `fit`."""
    out, fit = [], None
    for r in records:
        if r.get("kind") == "sync.fit":
            fit = bare(r)
        elif r.get("kind") == "sync.map":
            out.append({**bare(r), "fit": fit})
            fit = None
    return out


class Variant:
    """The tracks, matchings and data of one variant's job (bundle.Job), by stage (id, translation)."""

    def __init__(self, job):
        self.job, self.v, self.d = job, job.variant, job.d
        self.src_layer = load_json(self.d / "layers" / "source.json")
        self.aligned = load_json(self.d / "src_aligned.json")
        self.tr_word_ids = {}  # translation: {(its line, the word's place in it): word id}
        self.made = {}  # track id: its track, as stages are made

    def records(self, *phases, kind=None):
        return [r for p, r in self.job.records
                if (not phases or p in phases) and (kind is None or r.get("kind") == kind)]

    def maps(self, *phases) -> dict:
        """The sync.maps noted in these phases that moved their file, by side."""
        return {m["side"]: m["segments"] for m in syncs(self.records(*phases)) if m.get("moved")}

    def on_audio(self, side: str, t0: int, t1: int, maps: dict) -> tuple[int, int, dict]:
        """A span of a side's file on the audio, through that side's sync (sync.Segment.to_audio, by the segment
        holding its start, as TimeMap.apply moves a line); on the file's timeline where no sync puts it."""
        if (s := segment_at(maps.get(side, []), t0)) is None:
            return t0, t1, {"timeline": "file"}
        a, b = (round(t / s["rate"] - s["lag_s"] * 1000) for t in (t0, t1))
        return a, b, {}

    # The variant's stages.

    def stages(self) -> dict:
        """{(stage id, translation): {"tracks", "matchings", "data"}}. A stage whose contents can't be made yet holds
        what could, and says what stopped the rest in data.problems."""
        out = {}

        def put(key, make, *args):
            c = {"tracks": [], "matchings": [], "data": {}}
            try:
                make(c, *args)
            except Exception as e:  # a file half written, or a shape not foreseen: the bundle is still made
                c["data"]["problems"] = [f"{type(e).__name__}: {e}"]
            for t in c["tracks"]:
                self.made[t["id"]] = t
            out[key] = c

        for stage in ("read", "sync", "transcribe", "align", "source"):
            put((stage, None), getattr(self, stage))
        for t in ("subtitles", "gloss"):
            for stage in ("text", "pair", "influence", "layer"):
                put((stage, t), getattr(self, stage), t)
        return out

    def add(self, c: dict, id: str, kind: str, items: list) -> None:
        if items:
            c["tracks"].append(track(id, kind, items))

    def raw(self, c: dict, side: str, kept: str, changed=()) -> list:
        """The side's file as it was read, before its sync (kept by trace.keep), on its own timeline. A line whose text
        the reader changed (ingest.read's `changed`: a label or reading taken out, rows shown on split off) has the
        text the supplied file had (`was`) and why it changed."""
        from ..text import canon
        lines = read_srt(self.d / "kept" / kept)
        was = {(x["t0"], x["t1"], canon(x["now"])): {"was": x["text"], "why": x.get("why")} for x in changed}
        self.add(c, f"{self.v}.{side}.raw", "interval",
                 [item(k, a, b, text, {"timeline": "file", **was.get((a, b, text), {})})
                  for k, (a, b, text) in enumerate(lines)])
        return lines

    def dropped(self, c: dict, reads: list[dict], maps: dict, id: str) -> None:
        items = []
        for r in reads:
            for x in r.get("dropped") or []:
                t0, t1, attrs = self.on_audio(r["side"], x["t0"], x["t1"], maps)
                items.append(item(len(items), t0, t1, x.get("text", ""), {"side": r["side"], "why": x.get("why"),
                                                                          **attrs}))
        self.add(c, id, "interval", items)

    def read(self, c: dict) -> None:
        """The supplied subtitles as the source's making read them: the source's before its sync, what was taken out
        of each side (signs, songs, furigana) and where songs play."""
        reads = self.records("read", "sync", kind="ingest.read")
        maps = {**self.maps("text.subtitles"), **self.maps("read", "sync")}  # the translation's own sync, if it had one
        if src := [r for r in reads if r.get("side") == "src"]:
            self.raw(c, "src", "src.before-sync.srt", [x for r in src for x in r.get("changed") or []])
        for side in ("src", "tr"):
            self.dropped(c, [r for r in reads if r.get("side") == side], maps, f"{self.v}.{side}.dropped")
        songs = []
        for r in reads:
            for a, b in r.get("songs") or []:
                t0, t1, attrs = self.on_audio(r["side"], a, b, maps)
                songs.append(item(len(songs), t0, t1, "", {"side": r["side"], **attrs}))
        for r in self.records("read", "sync", kind="transcribe.marked"):  # by its lines' notes (♪), not their styles
            for a, b in r.get("songs") or []:
                t0, t1, attrs = self.on_audio(r["side"], a, b, maps)
                songs.append(item(len(songs), t0, t1, "", {"side": r["side"], "why": "♪", **attrs}))
        self.add(c, f"{self.v}.songs", "interval", songs)
        if reads:
            c["data"]["read"] = [bare(r, "dropped", "changed") for r in reads]

    def sync(self, c: dict) -> None:
        """Each file put on the audio before the source was made: the map, and the global fit it was held to."""
        if maps := syncs(self.records("read", "sync")):
            c["data"]["maps"] = maps

    def transcribe(self, c: dict) -> None:
        """What was heard: the sound, the chunks sent, the supplied translation's dialogue windows and what was left
        out of the transcript, and why."""
        sound = (self.records("transcribe", kind="transcribe.sound") or [None])[-1]
        if sound:
            for what, key in (("sound", "sound"), ("chunks", "chunks"), ("support", "subtitle_support")):
                self.add(c, f"{self.v}.{what}", "interval",
                         [item(k, a, b) for k, (a, b) in enumerate(sound.get(key) or [])])
            c["data"]["songs"] = sound.get("songs")
        # The stretches left out as songs the translation doesn't translate (their lines are in `dropped`, with why),
        # the fragments joined to the line they ran into, and the translation's cuts that weren't made (where, the
        # text either side, why, and the cut: its place among transcribe.cuts' and its time)
        if found := [w for r in self.records(kind="transcribe.untranslated") for w in r.get("songs") or []]:
            c["data"]["untranslated"] = found
        if joined := self.records(kind="transcribe.joined"):
            c["data"]["joined"] = [bare(r) for r in joined]
        if declined := self.records(kind="transcribe.declined"):
            c["data"]["declined"] = [bare(r) for r in declined]
        # The translation's lines taken for text on the screen (all in capitals): no cut was made at one, and it
        # supported nothing heard
        if signs := [s for r in self.records(kind="transcribe.cuts") for s in r.get("on_screen") or []]:
            c["data"]["on_screen"] = signs
        self.add(c, f"{self.v}.dropped", "interval",
                 [item(k, r["t0"], r["t1"], r.get("text", ""), {"why": r.get("why")})
                  for k, r in enumerate(self.records(kind="transcribe.dropped"))])

    def line_words(self) -> list[list[int]]:
        """The source's word ids by line: their places in the source layer, which lists every aligned word in order."""
        out, k = [], 0
        for cue in (self.aligned or {}).get("cues", []):
            out.append(list(range(k, k + len(cue["words"]))))
            k += len(cue["words"])
        return out

    def align(self, c: dict) -> None:
        """Every word of the source where alignment put it, with its score and reading, and how its file says it is
        said when alignment matched that in place of the word as written (`said`: 切れもん for 切れ者(もん))."""
        items = []
        for i, cue in enumerate((self.aligned or {}).get("cues", [])):
            for w in cue["words"]:
                t0, t1, timed = word_span(w, cue)
                read = [w.get("above", ""), w.get("below", "")]
                items.append(item(len(items), t0, t1, w.get("surface", ""),
                                  {"line": i, "score": w.get("score"), **({"read": read} if any(read) else {}),
                                   **({"said": w["said"]} if w.get("said") else {}), **({} if timed else {"timed": False})}))
        self.add(c, f"{self.v}.src.words", "interval", items)
        if offsets := (self.records(kind="align.offsets") or [None])[-1]:
            c["data"]["offsets"] = bare(offsets)

    def source(self, c: dict) -> None:
        """The source layer's lines, where it shows them (the layer's times and alignment's shift), each from the line
        it was read as, and why each starts where it does. attrs.own is the line's cue: its time in its file (on the
        audio's timeline, before its shift), which its words framed it away from (frames.by_words' note; attrs.framed
        says how: "words", or "cue" and why it kept its cue). Without that note (a hybrid's lines, a run from before
        lines were framed) own is the layer's time for the line. attrs.held says why alignment looked for a supplied
        line's words again (ctc/engine.py align_lines' note: "earlier-line", "before-cue", "next-line"), attrs.found
        where they were first found."""
        if not self.src_layer:
            return
        texts, shifts = self.src_layer["texts"], self.src_layer.get("shifts") or []
        raw = self.made.get(f"{self.v}.src.raw")
        froms = matched(texts, [(i["t0"], i["t1"], i["text"]) for i in raw["items"]]) if raw else [None] * len(texts)
        lines, points = [], []
        boundary = self.boundaries()
        joins = self.cut_lines() if self.job.transcribed else None
        framed = ((self.records(kind="source.frames") or [{}])[-1]).get("lines") or []
        if len(framed) != len(texts):
            framed = [None] * len(texts)
        held = {m["line"]: m for m in ((self.records(kind="align.guard") or [{}])[-1]).get("moved") or []}
        for i, ((a, b, _), text, k, was) in enumerate(zip(self.src_layer["cues"], texts, froms, framed)):
            shift = ms(shifts[i]) if i < len(shifts) else 0
            lines.append(item(i, a + shift, b + shift, text,
                              {"own": was["own"] if was else [a, b], "shift_ms": shift,
                               **({"framed": was["by"]} if was else {}),
                               **({"held": held[i]["why"], "found": [ms(t) for t in held[i]["was"]]} if i in held else {}),
                               **({"unlinked": True} if raw and k is None else {})},
                              [f"{self.v}.src.raw/{k}"] if k is not None else []))
            if self.job.transcribed:  # the note made at the line's own cue, which its words may have framed it away from
                near = boundary(was["own"][0] if was else a)
                reason = near["why"] if near else "unknown"
            else:  # a supplied line starts where its file has it, a hybrid's where its function put it
                reason = "hybrid" if self.job.hybrid else "subtitle"
            attrs, came = {"reason": reason, "line": i}, [f"{self.v}.src.lines/{i}"]
            if reason == "translation" and joins is not None and isinstance(cut := near.get("cut"), dict):
                # The translation's line the transcriber cut before, as it noted it (transcribe.cuts).
                at = cut.get("index")
                line, inferred = joins[at] if isinstance(at, int) and 0 <= at < len(joins) else (None, False)
                attrs["cut_ms"] = cut.get("t")
                if line is None:
                    attrs["unlinked"] = True
                else:
                    came = came + [f"{self.v}.subtitles.lines/{line}"]
                    attrs.update({"inferred": True} if inferred else {})
            points.append(item(i, a + shift, a + shift, "", attrs, came))
        self.add(c, f"{self.v}.src.lines", "interval", lines)
        self.add(c, f"{self.v}.boundaries.lines", "point", points)
        if event := next((e for e in self.job.events if e.get("type") == "source"), None):
            c["data"]["source"] = told(event)

    def boundaries(self):
        """A function of a transcript line's own start (ms: its cue's, before its words framed it) giving the
        transcriber's note of why it starts there (the trace's transcribe.boundary), or None. A line is known by
        its cue, not looked for by time: its note is the one made at that start, within OWN_MS (the note's time is
        rounded to the millisecond, and the cue's, read back from the transcript's file, cut to it), each note
        given once, in the order they were made (two lines of one start take its notes in turn). A note whose line
        was left out of the source (a song's) or joined to the line before it is no line's, however near one starts."""
        notes = self.records(kind="transcribe.boundary")
        at, used = {}, set()
        for k, r in enumerate(notes):
            if isinstance(r.get("t"), (int, float)):
                at.setdefault(round(r["t"]), []).append(k)

        def boundary(own: int) -> dict | None:
            for t in (own, *(own + d for n in range(1, OWN_MS + 1) for d in (n, -n))):
                for k in at.get(t, ()):
                    if k not in used:
                        used.add(k)
                        return notes[k]
            return None
        return boundary

    def cut_lines(self) -> list[tuple[int | None, bool]] | None:
        """For each cut the transcriber took from the supplied translation (its transcribe.cuts note, step 1's tr.srt),
        the V.subtitles.lines item of the cue the cut starts (translations/tr.srt, synced again in step 2: found by text
        in order, never by time) and whether that is inferred (text_join); None when the job noted no cuts (a run
        recorded before they were)."""
        noted = self.records(kind="transcribe.cuts")
        if not noted:
            return None
        lines = [text for _, _, text in translation_lines(self.d / "translations" / "tr.srt")]
        return text_join([c.get("text", "") for c in noted[-1].get("cuts") or []], lines)

    # A translation's stages.

    def text(self, c: dict, t: str) -> None:
        """The translation's lines, as its layer has them: the supplied subtitles synced to the source's line starts
        (from their lines as read), or the gloss, written on the source's lines."""
        root = self.d / "translations"
        if t == "subtitles":
            raw = self.raw(c, t, "tr.before-sync.srt")
            lines = translation_lines(root / "tr.srt")
            linkable = bool(raw)
            froms = [[f"{self.v}.{t}.raw/{k}"] if k is not None else [] for k in matched([x[2] for x in lines], raw)]
            reads = self.records("text.subtitles", kind="ingest.read")
            self.dropped(c, reads, self.maps("text.subtitles"), f"{self.v}.{t}.dropped")
            c["data"]["read"] = [bare(r, "dropped") for r in reads]
            if maps := syncs(self.records("text.subtitles")):
                c["data"]["maps"] = maps
        else:
            lines = translation_lines(root / "gloss.srt", gloss=True)
            linkable = bool(self.src_layer)
            own = {}  # the source's lines by their own times: the gloss is written on them
            for i, (a, b, _) in enumerate((self.src_layer or {}).get("cues", [])):
                own.setdefault((a, b), []).append(i)
            froms = [[f"{self.v}.src.lines/{own[a, b].pop(0)}"] if own.get((a, b)) else [] for a, b, _ in lines]
        self.add(c, f"{self.v}.{t}.lines", "interval",
                 [item(k, a, b, text, {"unlinked": True} if linkable and not came else {}, came)
                  for k, ((a, b, text), came) in enumerate(zip(lines, froms))])

    def pair(self, c: dict, t: str) -> None:
        """The translation's words, and its units: which source and translated lines overlap, as pairing joined them."""
        td = self.job.dir(t)
        units = load_json(td / "units.json") if td else None
        if not units:
            return
        lines = {int(i["id"]): i for i in self.place(c, t, td)["items"]}
        placed = {(w["cue"], k): (w, u) for u in units for w, k in zip(u["tr_words"], places(u["tr_words"]))}
        ids = self.tr_word_ids[t] = {key: str(n) for n, key in enumerate(sorted(placed))}
        count = Counter(line for line, _ in placed)
        words = []
        for (line, k), n in ids.items():  # each spread over its placed line (its unit's span where that isn't known)
            (w, u), span = placed[line, k], lines.get(line)
            a, b = (span["t0"], span["t1"]) if span else (ms(u["start"]), ms(u["end"]))
            step = (b - a) / count[line]
            words.append(item(n, round(a + k * step), round(a + (k + 1) * step), w.get("surface", ""),
                              {"line": line, "core": w.get("core", ""), "timed": False}))
        self.add(c, f"{self.v}.{t}.words", "interval", words)
        members = {u["id"]: (u["src_cues"], u["tr_cues"])
                   for r in self.records(kind="pair.units") if r.get("dir") == td.name for u in r["units"]}
        items, points = [], []
        for u in units:
            src, tr = members.get(u["id"]) or (sorted({w["cue"] for w in u["src_words"]}),
                                                sorted({w["cue"] for w in u["tr_words"]}))
            t0, t1 = ms(u["start"]), ms(u["end"])
            items.append(item(u["id"], t0, t1, u.get("tr_text", ""),
                              {"src_text": u.get("src_text", ""), "src_lines": src, "tr_lines": tr},
                              [f"{self.v}.src.lines/{i}" for i in src] + [f"{self.v}.{t}.placed/{j}" for j in tr]))
            points.append(item(u["id"], t0, t0, "", {"reason": "no-overlap", "unit": u["id"]},
                               [f"{self.v}.{t}.units/{u['id']}"]))
        self.add(c, f"{self.v}.{t}.units", "interval", items)
        self.add(c, f"{self.v}.{t}.boundaries.units", "point", points)
        if placement := self.placement(td):
            c["data"]["placement"] = bare(placement, "dir")

    def placement(self, td: Path) -> dict | None:
        return next((r for r in self.records(kind="pair.placement") if r.get("dir") == td.name), None)

    def place(self, c: dict, t: str, td: Path) -> dict:
        """V.T.placed: the translation's lines where pairing put them (pair.place, on the aligned source's timeline):
        moved with the nearest source line's shift, or as they are when its placement kept them (the supplied
        subtitles' choice, pair.placement; a gloss always moves). Each comes from its line."""
        from pysubs2.exceptions import Pysubs2Error

        from ..pair import place
        from ..text import canon, clean_tr, load_cues
        aligned = load_json(td / "src_aligned.json")
        try:
            cues = load_cues(td / "tr.srt", clean_tr, every_line=t == "gloss")  # as pair_section reads them
        except (OSError, ValueError, Pysubs2Error):
            return {"items": []}
        if not aligned or not cues:
            return {"items": []}
        moved = (self.placement(td) or {}).get("moved", True)
        spans = place(aligned["cues"], [{"start": x.start / 1000, "end": x.end / 1000, "text": x.text} for x in cues],
                      moved)
        items = [item(k, ms(p["start"]), ms(p["end"]), canon(x.raw), {"shift_ms": ms(p["start"]) - x.start,
                                                                      "moved": moved}, [f"{self.v}.{t}.lines/{k}"])
                 for k, (p, x) in enumerate(zip(spans, cues))]
        self.add(c, f"{self.v}.{t}.placed", "interval", items)
        return {"items": items}

    def influence(self, c: dict, t: str) -> None:
        """The units after merging those whose translations cross, each from the units it was made of, why each starts
        where it does, and each unit's word matching: which pairs may be scored (allowed), the raw scores, and in the
        claims mode the two sides' answers they were kept from (tr answers, src answers) and the unit's groups (its
        attrs' groups), where the run noted them."""
        td = self.job.dir(t)
        merged = load_json(td / "units_merged.json") if td else None
        units = load_json(td / "units.json") if td else None
        if not merged or not units:
            return
        records = [r for r in self.records(kind="influence.merge") if r.get("dir") == td.name]
        stopped = {r["b"]: r["why"] for r in records if "b" in r}
        # The answers a merge was made on (one pair of likelihoods for each unit joined on), and those a pair was
        # kept apart on with one answer likely (reason "one-sided"), where the run noted them
        answers = {**{("b", r["b"]): r["answers"] for r in records if "b" in r and "answers" in r},
                   **{("into", r["into"]): r["answers"] for r in records if "into" in r and "answers" in r}}
        raw = {r["unit"]: r["scores"] for r in self.records(kind="influence.raw") if r.get("dir") == td.name}
        said = {r["unit"]: r for r in self.records(kind="influence.directions") if r.get("dir") == td.name}
        hosted = {r["unit"]: r for r in self.records(kind="influence.hosts") if r.get("dir") == td.name}
        line_words, ids = self.line_words(), self.tr_word_ids.get(t, {})
        items, points, at = [], [], 0
        for u in merged:
            # A merged unit names the units it was made of; another is the next of them (merge_crossed keeps order).
            parts = list(u["merged"]) if u.get("merged") else [units[at]["id"]] if at < len(units) else []
            at += max(1, len(parts))
            t0, t1 = ms(u["start"]), ms(u["end"])
            items.append(item(u["id"], t0, t1, u.get("tr_text", ""),
                              {"src_text": u.get("src_text", ""), "why": "crossed" if "merged" in u else None,
                               "units": parts, **({"answers": a} if (a := answers.get(("into", u["id"]))) else {})},
                              [f"{self.v}.{t}.units/{p}" for p in parts]))
            first = parts[0] if parts else None
            points.append(item(u["id"], t0, t0, "", {"reason": stopped.get(first, "uncrossed"), "unit": u["id"],
                                                     **({"answers": a} if (a := answers.get(("b", first))) else {})},
                               [f"{self.v}.{t}.merged/{u['id']}"]))
            rows = [{"ref": f"{self.v}.src.words/{line_words[w['cue']][k]}", "text": w.get("surface", "")}
                    for w, k in zip(u["src_words"], places(u["src_words"]))]
            cols = [{"ref": f"{self.v}.{t}.words/{ids.get((w['cue'], k))}", "text": w.get("surface", "")}
                    for w, k in zip(u["tr_words"], places(u["tr_words"]))]
            matrices = {}
            if u.get("allowed") is not None:
                matrices["allowed"] = u["allowed"]
            if u["id"] in raw:
                matrices["raw"] = raw[u["id"]]
            if u["id"] in said:
                matrices["tr answers"], matrices["src answers"] = said[u["id"]]["a"], said[u["id"]]["b"]
            c["matchings"].append({"id": f"{self.v}.{t}.unit.{u['id']}", "kind": "unit", "t0": t0, "t1": t1,
                                   "rows": rows, "cols": cols, "matrices": matrices,
                                   "attrs": {"units": parts, **({"groups": hosted[u["id"]]["groups"]}
                                                                if u["id"] in hosted else {})}})
        self.add(c, f"{self.v}.{t}.merged", "interval", items)
        self.add(c, f"{self.v}.{t}.boundaries.merged", "point", points)
        if records:
            c["data"]["merges"] = [bare(r, "dir") for r in records]

    def layer(self, c: dict, t: str) -> None:
        """The translation's layer as it was reported (its engine, lines and units)."""
        if event := next((e for e in self.job.events if e.get("type") == "translation" and e.get("kind") == t), None):
            c["data"]["translation"] = told(event)

    # The supplied translation's roles.

    def items(self, id: str, keep=lambda i: True) -> list[str]:
        return [f"{id}/{i['id']}" for i in (self.made.get(id) or {"items": []})["items"] if keep(i)]

    def relations(self) -> list[dict]:
        """The roles the supplied translation played in this variant, and the gloss's lines, each pointing at the
        items it made (relations in the manifest)."""
        v, out = self.v, []

        def say(by, role, detail, items):
            out.append({"by": by, "role": role, "detail": detail, "items": items})

        reads = self.records("read", "sync", kind="ingest.read")
        src_read = next((r for r in reads if r.get("side") == "src"), None)
        if src_read and any(r.get("side") == "tr" for r in reads):
            signs = self.items(f"{v}.src.dropped", lambda i: i["attrs"].get("why") == "sign")
            if signs or src_read.get("sign_styles"):
                say("tr_subs", "signs", "sign styles told from typeset dialogue by the translation's line starts: "
                    + (", ".join(src_read.get("sign_styles") or []) or "none"), signs)
        if songs := self.items(f"{v}.songs", lambda i: i["attrs"].get("side") == "tr"):
            say("tr_subs", "songs", "song windows left untranscribed", songs)
        if speech := self.items(f"{v}.support"):
            say("tr_subs", "speech", "dialogue windows that let the transcript's chunks and lines through", speech)
        cut = self.items(f"{v}.boundaries.lines", lambda i: i["attrs"].get("reason") == "translation")
        if cut:
            say("tr_subs", "cuts", "transcript lines that start at a line of the translation", cut)
        td = self.job.dir("subtitles")
        placement = next((r for r in self.records(kind="pair.placement") if td and r.get("dir") == td.name), None)
        if placement:
            zs = [placement.get("z_moved"), placement.get("z_kept")]
            scores = (f"z moved {zs[0]:.2f}, z kept {zs[1]:.2f}" if None not in zs
                      else "not scored: no source line has a shift, so both placements are the same")
            say("tr_subs", "layer-moved" if placement.get("moved") else "layer-kept",
                f"its layer, placed {'with the source lines' if placement.get('moved') else 'as it was'}: {scores}",
                self.items(f"{v}.subtitles.placed"))
        if skipped := next((e for e in self.job.events if e.get("type") == "skipped" and e.get("kind") == "subtitles"),
                           None):
            code = f"{skipped['code']}: " if skipped.get("code") else ""
            say("tr_subs", "skipped", code + skipped.get("error", ""), [])
        gloss = (self.made.get(f"{v}.gloss.lines") or {"items": []})["items"]
        written = sorted({ref for i in gloss for ref in i["from"]}, key=lambda ref: int(ref.rsplit("/", 1)[1]))
        if written:
            say("gloss", "gloss-lines", "the source lines the gloss was written on", written)
            cut_lines = {f"{v}.src.lines/{i['attrs']['line']}"
                         for i in (self.made.get(f"{v}.boundaries.lines") or {"items": []})["items"]
                         if i["attrs"].get("reason") == "translation"}
            if because := [ref for ref in written if ref in cut_lines]:
                say("tr_subs", "gloss-lines", "the source lines the gloss was written on that start at a line of the "
                    "supplied translation", because)
        return out
