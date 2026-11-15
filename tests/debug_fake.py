"""A job of a debugger run written straight to disk, with nothing run (no test framework here): what the tests of the
round's commands (learnsubs/debug/score.py, query.py, corpus.py) read. FakeJob writes a bundle that bundle.validate
finds sound and, in the job directory beside it, each variant's trace and the comparison's pairs, as
learnsubs/debug/reading.py reads them."""
import json
from pathlib import Path

from learnsubs.debug import bundle, tracks
from learnsubs.debug.tracks import item


class FakeJob:
    """A test says what the job holds (source, translation, note, compared; put and set for anything else) and then
    writes it (write). Times are ms on the audio's timeline."""

    def __init__(self, run_dir: Path, n: int = 1, *, variants=("subtitles", "transcript"), film="/films/a.mkv",
                 state="done", duration_ms=60000, chosen=None, files=None, options=None, engines=None):
        self.run_dir, self.n, self.variants, self.state = Path(run_dir), n, list(variants), state
        self.film = {"path": film, "duration_ms": duration_ms, "clip": None}
        self.options = {"lang": "ja", "target": "en", "trLanguage": "en", "relay": False, "align": "local",
                        "source": "both" if len(self.variants) > 1 else self.variants[0], **(options or {})}
        self.engines = engines or {}
        self.content, self.entries, self.traces, self.comparison = {}, {}, {}, None
        self.put("select")["data"]["chosen"] = chosen or {"lang": "ja", "audioTrack": 0, "srcSubs": 1, "trSubs": 0}
        self.put("inputs")["data"]["files"] = files or {"audio.wav": 1000, "src.subs": 200, "tr.subs": 100}
        self.words = {}  # variant: {line: [its words' ids]}

    def put(self, stage: str, variant=None, translation=None) -> dict:
        """The stage's file: {"tracks", "matchings", "data"}, to add to."""
        return self.content.setdefault((stage, variant, translation), {"tracks": [], "matchings": [], "data": {}})

    def set(self, stage: str, variant=None, translation=None, **fields) -> None:
        """Fields of the stage's manifest entry (state, error, usd, checks), over a done stage's."""
        self.entries.setdefault((stage, variant, translation), {}).update(fields)

    def add(self, stage: tuple, id: str, items: list, kind="interval") -> None:
        """A track of a stage ((id, variant, translation), as put takes them)."""
        self.put(*stage)["tracks"].append(tracks.track(id, kind, items))

    def source(self, v: str, lines: list) -> None:
        """Variant v's source: lines (t0, t1, text) or (t0, t1, text, attrs); attrs["words"], [(text, t0, t1, score)],
        are the line's words (else one word, the line), attrs["reason"] why it starts where it does (its boundary's:
        else "subtitle" for the supplied subtitles' and "segment" for a transcript's), the rest the line's own (own,
        shift_ms, held, ...)."""
        words, found, starts, self.words[v] = [], [], [], {}
        for k, (t0, t1, text, *more) in enumerate(lines):
            attrs = dict(more[0]) if more else {}
            for w, a, b, score in attrs.pop("words", None) or [(text, t0, t1, 0.9)]:
                self.words[v].setdefault(k, []).append(len(words))
                words.append(item(len(words), a, b, w, {"line": k, "score": score}))
            reason = attrs.pop("reason", "subtitle" if v == "subtitles" else "segment")
            found.append(item(k, t0, t1, text, {"own": [t0, t1], "shift_ms": 0, **attrs}))
            starts.append(item(k, t0, t0, "", {"reason": reason, "line": k}, [f"{v}.src.lines/{k}"]))
        self.add(("align", v), f"{v}.src.words", words)
        self.add(("source", v), f"{v}.src.lines", found)
        self.add(("source", v), f"{v}.boundaries.lines", starts, kind="point")

    def translation(self, v: str, t: str, units: list, pages=None) -> None:
        """Translation t of variant v: units (t0, t1, [its source lines], text), each a line of the translation when
        it has a text, a unit, a merged unit with its matching, and a page as long as it is (or `pages`: (t0, t1,
        unit))."""
        lines, placed, words, made, merged, matchings = [], [], [], [], [], []
        for u, (t0, t1, src, text) in enumerate(units):
            k, cols = (len(lines) if text else None), []
            if text:
                lines.append(item(k, t0, t1, text, {}, [f"{v}.src.lines/{src[0]}"] if t == "gloss" and src else []))
                placed.append(item(k, t0, t1, text, {"shift_ms": 0, "moved": False}, [f"{v}.{t}.lines/{k}"]))
                for w in text.split():
                    cols.append({"ref": f"{v}.{t}.words/{len(words)}", "text": w})
                    words.append(item(len(words), t0, t1, w, {"line": k, "core": w, "timed": False}))
            src_text = " ".join(self.line_text(v, i) for i in src)
            made.append(item(u, t0, t1, text, {"src_text": src_text, "src_lines": list(src),
                                               "tr_lines": [k] if text else []},
                             [f"{v}.src.lines/{i}" for i in src] + ([f"{v}.{t}.placed/{k}"] if text else [])))
            merged.append(item(u, t0, t1, text, {"src_text": src_text, "why": None, "units": [u]},
                               [f"{v}.{t}.units/{u}"]))
            rows = [{"ref": f"{v}.src.words/{w}", "text": ""} for i in src for w in self.words[v].get(i, [])]
            matchings.append({"id": f"{v}.{t}.unit.{u}", "kind": "unit", "t0": t0, "t1": t1, "rows": rows,
                              "cols": cols, "matrices": {}, "attrs": {"units": [u]}})
        self.add(("text", v, t), f"{v}.{t}.lines", lines)
        for id, items in ((f"{v}.{t}.placed", placed), (f"{v}.{t}.words", words), (f"{v}.{t}.units", made)):
            self.add(("pair", v, t), id, items)
        self.add(("influence", v, t), f"{v}.{t}.merged", merged)
        self.put("influence", v, t)["matchings"] += matchings
        shown = pages if pages is not None else [(t0, t1, u) for u, (t0, t1, _, _) in enumerate(units)]
        self.add(("pages", v, t), f"{v}.{t}.pages", [
            item(p, t0, t1, "", {"unit": str(u), "part": 0, "ending": "Group end", "warnings": []},
                 [f"{v}.{t}.merged/{u}"]) for p, (t0, t1, u) in enumerate(shown)])

    def line_text(self, v: str, k: int) -> str:
        lines = next(t for t in self.put("source", v)["tracks"] if t["id"] == f"{v}.src.lines")["items"]
        return lines[k]["text"]

    def note(self, v: str, kind: str, **data) -> None:
        """A trace note of variant v's job."""
        self.traces.setdefault(v, []).append({"kind": kind, "at": len(self.traces.get(v, [])), **data})

    def compared(self, pairs: list, **summary) -> None:
        """The two sources compared: the comparison's pairs and summary (compare.compare's) in the job directory,
        the summary in the bundle's compare stage too."""
        self.comparison = {"pairs": pairs, "lines": [], "summary": summary}
        self.put("compare")["data"]["summary"] = summary

    def write(self) -> Path:
        """The bundle and the job directory, written; `bundle` points at it. Returns the bundle."""
        out, job_dir = self.run_dir / f"bundle.{self.n}", self.run_dir / f"job.{self.n}"
        (out / "stages").mkdir(parents=True, exist_ok=True)
        stages = []
        for id, v, t in bundle.stage_ids(self.variants):
            # done, but for the two stages of a run of both that this job has nothing of
            state = "done" if id not in ("compare", "hybrid") or (id, v, t) in self.content else "skipped"
            e = bundle.entry(id, v, t, **{"state": state, **self.entries.get((id, v, t), {})})
            if c := self.content.get((id, v, t)):
                e["file"] = bundle.stage_file(id, v, t)
                bundle.write_json(out / e["file"], {"stage": id, "variant": v, "translation": t, **c})
            stages.append(e)
        bundle.write_json(out / "manifest.json", {
            "schema": bundle.SCHEMA, "run": self.run_dir.name, "n": self.n,
            "created": f"2026-11-16T10:0{self.n}:00.000+00:00", "state": self.state, "film": self.film,
            "git": {"commit": "0" * 40, "dirty": False}, "options": self.options, "engines": self.engines,
            "audio": None, "variants": self.variants, "stages": stages,
            "relations": {v: [] for v in self.variants}, "launch": None})
        for v in self.variants:
            (job_dir / v).mkdir(parents=True, exist_ok=True)
            (job_dir / v / "trace.jsonl").write_text(
                "".join(json.dumps(r, ensure_ascii=False) + "\n" for r in self.traces.get(v, [])), encoding="utf-8")
        if self.comparison is not None:
            (job_dir / "compare.json").write_text(json.dumps({"comparison": self.comparison}, ensure_ascii=False),
                                                  encoding="utf-8")
        bundle.newest(self.run_dir, self.n)
        return out


FIT = {"name": "alignment.fit", "value": 0.9, "op": ">=", "threshold": 0.25, "applies": True, "pass": True}
SUMMARY = {"equal": 2, "spelling": 0, "sound": 0, "different": 1, "only-written": 1, "only-heard": 0,
           "disagreements": 2, "only_heard_outside": 0, "written": 4, "heard": 3,
           "notes": {"split": 0, "script": 0, "homophone": 1}, "heard_frac": 0.8, "dt_abs_median_ms": 250,
           "dt_abs_p90_ms": 400, "strict": {"equal": 2, "different": 1, "only-written": 1, "only-heard": 0}}
PAIRS = [{"sub": 0, "heard": 0, "kind": "equal", "line": 0, "dt_ms": 100},
         {"sub": 1, "heard": 1, "kind": "equal", "line": 1, "dt_ms": 400},
         {"sub": 2, "heard": None, "kind": "only-written", "line": 2, "dt_ms": None},
         {"sub": 3, "heard": 2, "kind": "different", "line": 3, "dt_ms": 50, "notes": ["homophone"]}]
# The supplied subtitles' lines: the third too short to read, the last two overlapping as their own cues do.
SUBTITLES = [(1000, 3000, "今日はいい天気ですね"), (3500, 5000, "どこへ行きますか"), (6000, 6300, "はい"),
             (7000, 9000, "駅まで歩きます", {"own": [7000, 9500]}), (8800, 10000, "ありがとう")]
TRANSCRIPT = [(1100, 3000, "今日はいい天気ですね。"), (3600, 5000, "どこへ行きますか？"), (7050, 9000, "駅まで歩きます。")]


def film(run_dir: Path, n: int = 1, *, subtitles=SUBTITLES, transcript=TRANSCRIPT, pairs=PAIRS, summary=SUMMARY,
         rules=True, **made) -> FakeJob:
    """A job of both sources of a short film, not yet written: five supplied lines and three heard, each with its
    two translations, the comparison, a check, some spend, and (rules) what a few rules decided."""
    job = FakeJob(run_dir, n, **made)
    job.source("subtitles", subtitles)
    job.source("transcript", transcript)
    # A line with no English, one English line over two source lines, a sign with nothing said; a page flashed and
    # a page held 8 s.
    job.translation("subtitles", "subtitles", [(1000, 3000, [0], "Nice weather today."),
                                               (3500, 5000, [1], "Where are you going?"), (6000, 6300, [2], ""),
                                               (7000, 10000, [3, 4], "I walk there. Thank you."),
                                               (12000, 13000, [], "STATION")],
                    pages=[(1000, 3000, 0), (3500, 5000, 1), (6000, 6300, 2), (7000, 15000, 3), (12000, 13000, 4)])
    for v, lines in (("subtitles", subtitles), ("transcript", transcript)):
        job.translation(v, "gloss", [(t0, t1, [k], f"gloss {k}") for k, (t0, t1, *_) in enumerate(lines)])
    job.translation("transcript", "subtitles", [(t0, t1, [k], f"line {k}") for k, (t0, t1, *_) in enumerate(transcript)])
    job.set("align", "subtitles", checks=[FIT])
    job.set("transcribe", "transcript", usd=0.01)
    job.set("influence", "subtitles", "gloss", usd=0.02)
    if pairs is not None:
        job.compared(pairs, **summary)
    if rules:
        job.add(("read", "subtitles"), "subtitles.src.dropped", [
            item(0, 500, 900, "（笑い声）", {"side": "src", "why": "sounds", "timeline": "file"}),
            item(1, 5200, 5600, "うっ", {"side": "src", "why": "sounds", "timeline": "file"}),
            item(2, 5600, 5900, "はい", {"side": "src", "why": "repeat", "timeline": "file"})])
        job.add(("transcribe", "transcript"), "transcript.dropped", [
            item(k, t0, t0 + 2000, "ラララ", {"why": "song: one of 5 lines over 50 s that no line of the translation overlaps"})
            for k, t0 in enumerate((20000, 22000))])
        job.put("transcribe", "transcript")["data"].update(
            untranslated=[[20000, 24000]],
            joined=[{"t": 3800, "to": 3600, "text": "どこ", "next": "へ行きますか？", "why": "fragment: 0.20 s"}],
            declined=[{"t": 7500, "text": "駅まで、", "next": "歩きます。", "why": "opener: 3 letters", "cut": {"index": 0, "t": 7400}},
                      {"t": 8000, "text": "歩き", "next": "ます。", "why": "runs on: at no mark", "cut": {"index": 1, "t": 8000}}])
        job.note("transcript", "transcribe.boundary", t=1100, why="segment")
        job.note("transcript", "transcribe.boundary", t=3600, why="pause")
        job.note("subtitles", "align.guard", lines=5, before_cue=2, moved=[])
        job.put("influence", "subtitles", "subtitles")["data"]["merges"] = [
            {"into": 3, "from": [3, 4], "why": "crossed", "answers": [[0.6, 0.9]]},
            {"a": 0, "b": 1, "why": "one-sided", "answers": [0.1, 0.6]}, {"a": 1, "b": 2, "why": "gap"}]
    return job
