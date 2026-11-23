"""A run of the debugger on a local film, as the command line (__main__.py) and the server (server.py) start one.

plan: the site's choice of the film's tracks (inputs.choose) with what the user changed, the run's options, and a
refusal (Refused) before anything is extracted when the job couldn't take them. Launch: run.json (what the bundle says
of the run: film, options, the selection, git and engines read once as it starts), the inputs extracted (or kept from
the run's last job when they would be the same), the job run (run.run) in a thread, and the bundle rebuilt while it
grows, at most once a second, and once at the end with the run's state.

What a run is asked (the command line's flags, the fields of the server's POST /runs) is a dict of these, each only when
given: lang, native, learning, originals, stated and madeIn (lists of codes; madeIn's are Wikidata ids), audioTrack,
srcSubs and trSubs (a track's number among the film's subtitles, a file's path, or None for none), trLanguage, target,
targetRegion (one of target's regions, in whose words the gloss is written), source, from and to (seconds), run (its
name), localAlign, hybrid ("module:function"), relay, and cap (dollars) and minutes, the relay's grant's, and offline
(nothing is paid for: run.run's offline; never with relay).

With relay, Launch mints the grant as it starts (relay_client.grant) and the run's paid calls go through the relay
(relay_client.relayed), its alignment too unless localAlign; the options record the grant's cap and expiry, never its
token."""
import contextlib
import re
import shutil
import subprocess
import threading
import time
import traceback
from datetime import datetime, timezone
from pathlib import Path

from .. import langs
from . import bundle, hybrids, inputs, run
from .relay_client import DEFAULT_CAP_USD, DEFAULT_MINUTES, MAX_CAP_USD, MAX_MINUTES

REPO = Path(__file__).resolve().parents[2]
SOURCES = ("subtitles", "transcript", "both")
DECISIONS = ("lang", "audioTrack", "srcSubs", "trSubs", "source")  # what selection decides and the user may change
NUMBER, SUBS = (int, float), (int, str, type(None))
TYPES = {"lang": str, "native": str, "learning": str, "originals": list, "stated": list, "madeIn": list,
         "audioTrack": int, "srcSubs": SUBS, "trSubs": SUBS, "trLanguage": str, "target": str, "targetRegion": str,
         "source": str, "from": NUMBER, "to": NUMBER, "run": str, "localAlign": bool, "hybrid": str, "relay": bool,
         "cap": NUMBER, "minutes": NUMBER, "offline": bool}
LISTS = ("originals", "stated", "madeIn")  # what the work is known by: the Get page's originals, stated and madeIn
NAME = re.compile(r"[A-Za-z0-9][A-Za-z0-9._-]{0,99}")  # a run's name: a directory of the runs root
BUILD_EVERY_S = 1.0


class Refused(ValueError):
    """A run that can't be made as it was asked; the message says why, to the user. `select`: the selection, when it
    was made."""

    def __init__(self, message: str, select: dict | None = None):
        super().__init__(message)
        self.select = select


def main_checkout() -> Path:
    """The repository's main checkout, which a worktree shares (this one when git can't say)."""
    try:
        common = subprocess.run(["git", "-C", str(REPO), "rev-parse", "--path-format=absolute", "--git-common-dir"],
                                capture_output=True, text=True, timeout=10, check=True).stdout.strip()
        return Path(common).parent
    except (OSError, subprocess.SubprocessError):
        return REPO


def default_runs() -> Path:
    """work/debug of the repository's main checkout (a worktree's runs go there too) when it has a work/, else of this
    one."""
    main = main_checkout()
    return (main if (main / "work").is_dir() else REPO) / "work" / "debug"


def slug(stem: str) -> str:
    """A film's name as a run's: lower case, its runs of other characters as one '-'."""
    return re.sub(r"[^a-z0-9]+", "-", stem.lower()).strip("-")[:80] or "film"


def select(film: Path, asked: dict) -> dict:
    """The `select` stage's data: the film's tracks (inputs.probe), the site's decisions for them (inputs.choose, for a
    viewer of `native`, default "en", learning `learning`, default `lang`, of a work known by `originals`, `stated` and
    `madeIn`, with the text subtitle tracks' text read first, inputs.texts, as the Get page reads them; with a `lang`
    other than its own, the rest decided for that language), the decisions the user changed to another value than the
    decision's own (`overrides`) and what the run uses (`chosen`: lang, audioTrack, srcSubs, trSubs, and source, by
    default "subtitles" when spoken-language subtitles are chosen, else "transcript")."""
    tracks = inputs.probe(film)
    texts = inputs.texts(film, tracks)
    ask = lambda lang: inputs.choose(tracks, native=asked.get("native") or "en",
                                     learning=asked.get("learning") or asked.get("lang"), lang=lang,
                                     originals=asked.get("originals"), stated=asked.get("stated"),
                                     made_in=asked.get("madeIn"), texts=texts)
    decisions = ask(None)
    overrides = {}
    if asked.get("lang") is not None and asked["lang"] != decisions["lang"]["value"]:
        decisions, overrides["lang"] = ask(asked["lang"]), asked["lang"]
    overrides |= {k: asked[k] for k in DECISIONS[1:4] if k in asked and asked[k] != decisions[k]["value"]}
    chosen = {k: overrides[k] if k in overrides else decisions[k]["value"] for k in DECISIONS[:4]}
    chosen["source"] = "subtitles" if chosen["srcSubs"] is not None else "transcript"
    if asked.get("source") is not None and asked["source"] != chosen["source"]:
        chosen["source"] = overrides["source"] = asked["source"]
    return {"tracks": tracks, "decisions": decisions, "overrides": overrides, "chosen": chosen}


def track_language(tag: str) -> str | None:
    """A track's language tag ('eng', 'en-US', 'pt_BR') as a translation language's code, if it is one."""
    primary = tag.strip().lower().replace("_", "-").split("-")[0]
    code = next((c for c, e in langs.REGISTRY.items() if primary == c or primary in e.get("aliases", ())), None)
    return code if code in langs.TRANSLATION_NAMES else None


def plan(film, asked: dict, runs: Path) -> dict:
    """A run of `film` as `asked`: {"name", "run_dir", "film", "select", "options", "clip"} (clip: (from, to) seconds,
    or None). Raises Refused, saying why, when the job couldn't take it: a spoken language the pipeline doesn't support
    (or none), no audio, a subtitles source without spoken-language subtitles, a track or file that isn't there, a
    translation language it can't name or a region its gloss's language doesn't have, a clip that isn't one, a grant's
    cap or minutes past Convex's maxima or without relay, an offline run that is relayed, and a hybrid that names no
    function (hybrids.check, in a process of its own) or isn't of both sources."""
    if unknown := sorted(set(asked) - set(TYPES)):
        raise Refused(f"unknown options: {', '.join(unknown)}")
    for k, v in asked.items():
        if not isinstance(v, TYPES[k]) or isinstance(v, bool) and TYPES[k] is not bool or \
                k in LISTS and not all(isinstance(c, str) for c in v):
            raise Refused(f"{k} can't be {v!r}")
    asked = {**asked, **{k: str(Path(v).expanduser().resolve()) for k, v in asked.items()
                         if k in ("srcSubs", "trSubs") and isinstance(v, str)}}
    if asked.get("hybrid") is not None:
        try:
            hybrids.check(asked["hybrid"])
        except hybrids.Unavailable as e:
            raise Refused(str(e)) from None
    if asked.get("offline") and asked.get("relay"):
        raise Refused("--offline pays for nothing and --relay pays with the site's key: give one of them")
    if not asked.get("relay") and any(asked.get(k) is not None for k in ("cap", "minutes")):
        raise Refused("--cap and --minutes are the relay's grant's: give --relay too")
    if asked.get("cap") is not None and not 0 < asked["cap"] <= MAX_CAP_USD:
        raise Refused(f"--cap is more than $0 and at most ${MAX_CAP_USD}, not {asked['cap']}")
    if asked.get("minutes") is not None and not 0 < asked["minutes"] <= MAX_MINUTES:
        raise Refused(f"--minutes is more than 0 and at most {MAX_MINUTES}, not {asked['minutes']}")
    film = Path(film).expanduser().resolve()
    if not film.is_file():
        raise Refused(f"no film at {film}")
    name = asked.get("run") or slug(film.stem)
    if not isinstance(name, str) or not NAME.fullmatch(name):
        raise Refused(f"a run's name is letters, digits, '.', '_' and '-', not {name!r}")
    try:
        sel = select(film, asked)
    except subprocess.CalledProcessError as e:
        raise Refused(f"ffprobe can't read {film}: {(e.stderr or b'').decode(errors='replace').strip()}") from e
    try:
        return checked(name, film, sel, asked, runs)
    except Refused as e:
        e.select = sel
        raise


def checked(name: str, film: Path, sel: dict, asked: dict, runs: Path) -> dict:
    """plan's, once the selection is made."""
    chosen, tracks = sel["chosen"], sel["tracks"]
    lang, source, supported = chosen["lang"], chosen["source"], ", ".join(langs.SPOKEN)
    if lang is None:
        raise Refused(f"no spoken language was chosen (its audio says none): give --lang, one of {supported}")
    try:
        langs.get(lang)
    except ValueError:
        raise Refused(f"{lang!r} isn't a language the pipeline supports; it supports {supported}") from None
    if chosen["audioTrack"] is None:
        raise Refused("the film has no audio track")
    if source not in SOURCES:
        raise Refused(f"source is {source!r}, not {', '.join(SOURCES)}")
    if asked.get("hybrid") is not None and source != "both":
        raise Refused(f"--hybrid makes a third source from both, and the source is {source!r}: give --source=both")
    if source != "transcript" and chosen["srcSubs"] is None:
        raise Refused(f"the source {source!r} needs spoken-language subtitles, and none were chosen: give --src-subs")
    subs = {k: Path(v) if isinstance(v, str) else v for k, v in chosen.items() if k in ("srcSubs", "trSubs")}
    try:
        inputs.check(tracks, audio_track=chosen["audioTrack"], src_subs=subs["srcSubs"], tr_subs=subs["trSubs"])
    except ValueError as e:
        raise Refused(str(e)) from None
    native = asked.get("native") or "en"
    tr = chosen["trSubs"]
    target, region = asked.get("target") or native, asked.get("targetRegion")
    tr_language = asked.get("trLanguage") or (isinstance(tr, int) and track_language(tracks["text"][tr]["language"])
                                              or native)
    try:
        langs.translation(target, region=region)
        langs.translation(tr_language, allow_und=True)
    except ValueError as e:
        raise Refused(str(e)) from None
    clip = None
    if asked.get("from") is not None or asked.get("to") is not None:
        clip = (float(asked.get("from") or 0), float(asked.get("to") or tracks["duration_ms"] / 1000))
        if not 0 <= clip[0] < clip[1]:
            raise Refused(f"the clip from {clip[0]} s to {clip[1]} s is empty")
        if clip[0] * 1000 >= tracks["duration_ms"]:
            raise Refused(f"the clip starts at {clip[0]} s, after the film's end ({tracks['duration_ms'] / 1000} s)")
    relay = bool(asked.get("relay"))
    # Alignment is relayed with the rest, or else on this machine's CPU: there is no Modal token here.
    options = {"lang": lang, "target": target, **({} if region is None else {"targetRegion": region}),
               "trLanguage": tr_language, "source": source,
               "hybrid": asked.get("hybrid"), "relay": relay, "native": native,
               "learning": asked.get("learning") or asked.get("lang"),
               **{k: asked.get(k) for k in LISTS},
               "align": "relay" if relay and not asked.get("localAlign") else "local",
               **({"offline": True} if asked.get("offline") else {})}
    grant = {"cap_usd": asked.get("cap", DEFAULT_CAP_USD), "minutes": asked.get("minutes", DEFAULT_MINUTES)} \
        if relay else None
    return {"name": name, "run_dir": Path(runs) / name, "film": film, "select": sel, "options": options, "clip": clip,
            "grant": grant}


def run_json(planned: dict) -> dict:
    """run.json: what bundle.build says of the run beside its job directory: its film (path, the whole film's length,
    the clip), options, selection, git and engines, and how its launch is going (`launch`, see Launch.say); `stat`, the
    film file's size and time, says whether inputs extracted before are still the film's."""
    clip, st = planned["clip"], planned["film"].stat()
    return {"film": {"path": str(planned["film"]), "length_ms": planned["select"]["tracks"]["duration_ms"],
                     "clip": [round(clip[0] * 1000), round(clip[1] * 1000)] if clip else None},
            "stat": {"size": st.st_size, "mtime_ns": st.st_mtime_ns},
            "options": planned["options"], "select": planned["select"], "git": bundle.git_state(),
            "engines": bundle.engines(), "launch": {"phase": "extracting", "error": None, "failed_at": None}}


def same_inputs(run_dir: Path, about: dict) -> bool:
    """Whether the run's inputs are already what `about` (its new run.json) would extract: from the same film file
    (path, size and time), clip and tracks (subtitle files are copied again: they may have changed), and whole
    (inputs/tracks.json is written last)."""
    before = bundle.load_json(run_dir / "run.json") or {}
    picked = lambda a: {k: (a.get("select") or {}).get("chosen", {}).get(k) for k in ("audioTrack", "srcSubs", "trSubs")}
    now = picked(about)
    return ((run_dir / "inputs" / "tracks.json").is_file() and before.get("film") == about["film"]
            and before.get("stat") == about["stat"] and picked(before) == now and not any(isinstance(now[k], str) for k in ("srcSubs", "trSubs")))


def run_state(job_dir: Path) -> str:
    """"done" when every variant's job ended done, else "failed"."""
    ends = [next((e["type"] for e in reversed(bundle.read_jsonl(d / "events.jsonl"))
                  if e.get("type") in ("done", "failed")), None) for d in sorted(job_dir.glob("*")) if d.is_dir()]
    return "done" if ends and all(e == "done" for e in ends) else "failed"


class Launch:
    """A run going: start() mints the relay's grant if the run is relayed (Refused, saying why, if it can't), writes
    run.json and the first bundle and starts the job; watch() rebuilds the bundle while the job's files grow and once
    when it ends, calling on_build with each manifest. After watch: `state` is the run's ("done" or "failed"), `error`
    what stopped it before or outside its jobs, or the relay's refusal of its grant (None if nothing did), and `bundle`
    the bundle's directory."""

    def __init__(self, planned: dict, *, aligner=None, on_build=None):
        self.planned, self.aligner, self.on_build = planned, aligner, on_build
        self.run_dir: Path = planned["run_dir"]
        self.name, self.n = planned["name"], None
        self.state, self.error, self.failed_at, self.bundle, self.reuse = None, None, None, None, False
        self.grant = None  # the relay's grant, with its token: kept here only
        self.job = threading.Thread(target=self.work, name=f"debug-run-{self.name}", daemon=True)

    def start(self) -> "Launch":
        if self.planned.get("grant"):
            from . import relay_client
            try:
                self.grant = relay_client.grant(**self.planned["grant"])
            except relay_client.GrantError as e:
                raise Refused(str(e)) from None
            expires = datetime.fromtimestamp(self.grant["expires"] / 1000, timezone.utc)
            self.planned["options"] |= {"capUsd": self.grant["capUsd"],
                                        "expires": expires.isoformat(timespec="seconds")}
        self.run_dir.mkdir(parents=True, exist_ok=True)
        self.about = run_json(self.planned)
        self.reuse = same_inputs(self.run_dir, self.about)
        self.n = run.next_job(self.run_dir)
        self.say("running" if self.reuse else "extracting")
        self.build("running")
        self.job.start()
        return self

    def say(self, phase: str, error: str | None = None, failed_at: str | None = None) -> None:
        """run.json's `launch`, which the bundle reads: the phase ("extracting" the inputs, "running" the jobs or
        "ended"), what stopped the run before or outside its jobs (`error`), and the stage that was ("inputs", "hybrid"
        or None)."""
        self.about["launch"] = {"phase": phase, "error": error, "failed_at": failed_at}
        bundle.write_json(self.run_dir / "run.json", self.about)

    def work(self) -> None:
        p, chosen = self.planned, self.planned["select"]["chosen"]
        try:
            if not self.reuse:
                ins = self.run_dir / "inputs"
                shutil.rmtree(ins, ignore_errors=True)
                subs = {k: Path(chosen[k]) if isinstance(chosen[k], str) else chosen[k] for k in ("srcSubs", "trSubs")}
                inputs.extract(p["film"], ins, audio_track=chosen["audioTrack"], src_subs=subs["srcSubs"],
                               tr_subs=subs["trSubs"], clip=p["clip"])
                bundle.write_json(ins / "tracks.json", p["select"]["tracks"])
                self.say("running")
        except Exception as e:
            traceback.print_exc()
            self.error, self.failed_at = f"{type(e).__name__}: {e}", "inputs"
            return
        relay = None
        try:
            with self.relayed() as relay:
                run.run(self.run_dir, p["options"], aligner=self.aligner, hybrid=p["options"]["hybrid"],
                        local_align=p["options"]["align"] == "local", n=self.n,
                        offline=bool(p["options"].get("offline")))
        except Exception as e:
            traceback.print_exc()
            self.error = f"{type(e).__name__}: {e}"
            self.failed_at = "hybrid" if isinstance(e, hybrids.Unavailable) else None
        if relay is not None and relay.refused and not self.error:
            self.error = relay.refused

    def relayed(self):
        """The run's paid calls through the relay under its grant while it lasts (relay_client.relayed), if it has one."""
        if self.grant is None:
            return contextlib.nullcontext()
        from . import relay_client
        return relay_client.relayed(self.grant)

    def going(self) -> bool:
        return self.state is None

    def sizes(self) -> dict:
        """How long each variant's events.jsonl and trace.jsonl are now."""
        out = {}
        for pattern in ("*/events.jsonl", "*/trace.jsonl"):
            for p in (self.run_dir / f"job.{self.n}").glob(pattern):
                try:
                    out[p.parent.name, p.name] = p.stat().st_size
                except OSError:
                    pass
        return out

    def watch(self) -> "Launch":
        """Rebuilds the bundle until the job's thread ends, then once more with the run's state. Whatever happens
        here, the run is over (`state` set) when it returns or raises."""
        try:
            seen, built = self.sizes(), time.monotonic()
            while self.job.is_alive():
                self.job.join(0.2)
                if (now := self.sizes()) != seen and time.monotonic() - built >= BUILD_EVERY_S:
                    self.build("running")
                    seen, built = now, time.monotonic()
        except BaseException as e:
            self.error = self.error or f"the run's watch stopped: {type(e).__name__}: {e}"
            raise
        finally:
            state = "failed" if self.error else run_state(self.run_dir / f"job.{self.n}")
            try:
                self.say("ended", self.error, self.failed_at)
                self.build(state)
            finally:
                self.state = state
        return self

    def build(self, state: str) -> None:
        try:
            self.bundle = bundle.build(self.run_dir, self.n, state=state)
            if self.on_build:
                self.on_build(bundle.load_json(self.bundle / "manifest.json"))
        except Exception as e:  # a bundle that can't be made now is made again as the job goes on
            traceback.print_exc()
            if state != "running":
                self.error = self.error or f"the bundle could not be made: {type(e).__name__}: {e}"
