"""A job, as the pipeline's endpoint (serve.py) and the local runner (local_runner.py) run it (run; serve.py's
docstring says what it is sent). It reports stages, log lines and spend (as it is paid) to its callback (Reporter,
report.py); `failed` carries the error, and a `code` when it's one the page explains (Refused).

Step 1 makes the source (make_source), in a job of kind `entry` or `source`: it reads the uploads, transcribes or
aligns, uploads the source layer (layers.py) sealed with `key` (sealed.py), which the browser derived from the video,
and reports it in a `source` event. The timed source is rebuilt from the layer first (rebuilt): a layer that step 2
couldn't start from fails the job before it is published. Generated transcripts retain ASR word timestamps; supplied
native subtitles use CTC acoustic alignment (ctc/). Supplied translation subtitles are only evidence here (their line
starts tell typeset dialogue from signs, their songs keep lyrics out of the transcription): step 1 never fails
because of them.

Step 2 makes the translations (add_translations), each from the source layer: the one step 1 just wrote or, in a job of
kind `gloss` or `subtitles`, the stored one at `base` (a signed URL, which `key` opens), which stays as it is (a `gloss`
job given subtitles in inputs.tr_subs adds them too, as a new job does). The timed
source is rebuilt from the layer (addition.py); the subtitles in inputs.tr_subs are read and put on the source's
timeline, and a gloss in `target` is written (gloss.py), unless the job says `gloss: false` (makes_gloss); each is
paired and scored, uploaded as its own layer and reported in a `translation` event with what made it (serve.ENGINES).
One that fails is reported as `skipped`, and the others go on. A job that made a translation ends with `done`, as does
a new job that asked for none and made its source.

Modal reruns a preempted job from the start, so a job first asks its callback what it has published
(Reporter.published). A rerun whose source is there skips step 1 and opens that layer (resume), and step 2 makes only
the translations still missing; a rerun of a `gloss` or `subtitles` job whose translation is there makes nothing.

Standard library and the light local modules only at module level: serve.py imports this, and `modal deploy` loads
serve.py without the pipeline's packages.
"""
import asyncio
import importlib
import contextlib
import json
import subprocess
import sys
import tempfile
import time
import traceback
from pathlib import Path

from . import artefact, trace
from .ingest import ENOUGH_LINES, as_srt, coarse_sync, lyrics_without_source, moved_windows, subtitle_overlap, sync_translation
from .credentials import Offline
from .report import LogLines, Refused, Reporter, error_text, retrying

FORMAT_VERSION = 5
# What a job makes, its `kind`: a new entry's source and translations, one more source in an entry's family and its
# translations, or one translation added to a stored source.
NEW, ADDED = ("entry", "source"), ("gloss", "subtitles")
# What can be processed at all, paid or not (web/convex/jobs.ts checks the same, before the job starts): bytes of the
# uploads, the minutes and dialogue (code points, per side); ingest.MAX_STYLES is the ASS styles'.
MAX_AUDIO_BYTES = 256 << 20
MAX_SUBS_BYTES = 64 << 20
MAX_MINUTES = 360
MAX_CHARS = 5_000_000
# Word pairs a job may ask about, per character of dialogue on both sides and at least: real jobs ask 1 to 5 (and one
# cue of thousands of words would ask millions), and a job's charge stops at its estimate, which goes by characters.
QUESTIONS_PER_CHAR, MIN_QUESTIONS = 10, 20_000
# A free job's limits: a paid one pays by its size. The site decides what is free by what a job is predicted to cost
# (web/convex/economy.ts FREE_MAX_USD, $5, and FREE_MAX_CHARS) from the sizes it was told; these hold what it finds.
# FREE_MAX_QUESTIONS is about $5 of word pairs for each translation, at the $8.1 to $8.3 a million two production jobs
# cost on 2026-11-10: a job predicted at $5 asks about 460,000. It was 2,000,000, about $16.
FREE_MAX_CHARS, FREE_MAX_CUES, FREE_MAX_QUESTIONS = 200_000, 50_000, 600_000
# How much of a source's dialogue supplied subtitles must cover, a new job's as those added to a stored source
# (web/src/lib/subs/own-subtitles.ts says the same to the viewer, first, of those). Signs-only and partial tracks and
# tracks for another cut fall below it.
MIN_SOURCE_OVERLAP = 0.5
# Whether a job's URLs may be file:// URLs (local_file): set only by the local debugger's runner.
LOCAL_FILES = False


@contextlib.contextmanager
def job_caches(d: Path, paid: Path | None = None):
    """The paid answer caches, the LLMs' (work/cache/... otherwise) and the transcriber's (otherwise none), in the job's
    directory, deleted with it: on a warm container they would otherwise keep every job's answers. Under `paid` instead
    when given (the local debugger's, kept across its runs)."""
    from . import gloss, idiom, jev, readings, transcribe, vocab, wordgloss
    root = d / "cache" if paid is None else paid
    saved = {name: (m, m.CACHE) for name, m in
             (("gloss", gloss), ("idiom", idiom), ("jev", jev), ("readings", readings), ("transcribe", transcribe),
              ("vocab", vocab), ("wordgloss", wordgloss))}
    try:
        for name, (m, _) in saved.items():
            m.CACHE = root / name
        yield
    finally:
        for m, cache in saved.values():
            m.CACHE = cache


def local_file(url: str) -> Path | None:
    """The file a file:// URL names (the local debugger's inputs and layers), or None for any other URL. ValueError
    for one on another host, or outside a local run (LOCAL_FILES): a job's URLs are signed https URLs."""
    from urllib.parse import unquote, urlsplit
    parts = urlsplit(url)
    if parts.scheme != "file":
        return None
    if not LOCAL_FILES:
        raise ValueError("file:// URLs are only read and written in a local run")
    if parts.netloc not in ("", "localhost"):
        raise ValueError("a file:// URL must name a file on this machine")
    return Path(unquote(parts.path))


def fetch(url: str, path: Path, limit: int | None = None):
    """The file at url (or a file:// URL's), or ValueError once it passes `limit` bytes: uploads are signed for their
    size, but this runs whatever is there."""
    def save(chunks):
        got = 0
        with path.open("wb") as f:
            for chunk in chunks:
                got += len(chunk)
                if limit is not None and got > limit:
                    raise ValueError(f"{path.stem} is larger than the {limit >> 20} MB that can be processed")
                f.write(chunk)

    if (source := local_file(url)) is not None:
        with source.open("rb") as f:
            save(iter(lambda: f.read(1 << 20), b""))
    else:
        import httpx
        with httpx.stream("GET", url, timeout=600, follow_redirects=True) as r:
            r.raise_for_status()
            save(r.iter_bytes(1 << 20))


def dialogue_chars(srt: Path) -> int:
    """Code points of the dialogue as_srt kept (src.srt / tr.srt), tags aside: what the browser counts for the estimate
    (web/src/lib/subs/analyse.ts, `chars`), give or take the line breaks of joined typeset pieces."""
    import pysubs2
    return sum(len(e.plaintext.strip()) for e in pysubs2.load(str(srt)))


def check_chars(name: str, srt: Path, claimed, free=False) -> None:
    """Raises for subtitles with much more dialogue than the estimate was made for, than can be processed, or, in a free
    job, more lines than it gets (its characters went by the claim). The source's fail the job; a translation's are
    skipped."""
    import pysubs2
    lines = [e.plaintext.strip() for e in pysubs2.load(str(srt))]
    n = sum(map(len, lines))
    claim = None if claimed is None else claimed * 1.1 + 200  # what the estimate was made for, with some slack
    side = "src" if name == "source" else "tr"
    for limit in [MAX_CHARS] + ([] if claim is None else [claim]):
        trace.note("check", name="chars", side=side, value=n, op="<=", threshold=limit, **{"pass": n <= limit})
    if n > MAX_CHARS:
        raise Refused("subsTooLong", f"the {name} subtitles have {n} characters of dialogue, more than the {MAX_CHARS} "
                      "that can be processed")
    if claim is not None and n > claim:
        raise ValueError(f"the {name} subtitles have {n} characters of dialogue, more than the {claimed} the job was "
                         "started for")
    if free and len(lines) > FREE_MAX_CUES:
        raise Refused("freeLimit", f"the {name} subtitles have {len(lines)} lines, more than the {FREE_MAX_CUES} of a free job")


def question_limit(td: Path, free=False) -> int:
    """The word pairs influence may ask about for a translation's directory, by its dialogue (QUESTIONS_PER_CHAR)."""
    limit = max(MIN_QUESTIONS, QUESTIONS_PER_CHAR * (dialogue_chars(td / "src.srt") + dialogue_chars(td / "tr.srt")))
    return min(limit, FREE_MAX_QUESTIONS) if free else limit


def check_coverage(srt: Path, source: dict) -> None:
    """Raises for supplied subtitles (tr.srt, on the source's timeline) that cover too little of the source's dialogue."""
    import pysubs2
    cues = [(e.start, e.end) for e in pysubs2.load(str(srt)) if e.plaintext.strip()]
    share = subtitle_overlap(cues, [(start, end) for start, end, _ in source["cues"]])
    trace.note("check", name="coverage", value=share, op=">=", threshold=MIN_SOURCE_OVERLAP,
               **{"pass": share >= MIN_SOURCE_OVERLAP})
    if share < MIN_SOURCE_OVERLAP:
        raise Refused("subsCoverage", f"these subtitles cover {share:.0%} of the source's dialogue, less than "
                      f"{MIN_SOURCE_OVERLAP:.0%}")


# A word aligned with a score under UNWRITTEN (ctc/engine.py's HEARD) is one the aligner's model didn't itself write
# where the word was put. Their share is noted and judges nothing. On 2026-11-16 Japanese was aligned by a model of
# its own, which wrote おとな for 大人 and nothing for cat-speech or a grunt: on four Japanese episodes their share
# was 22 to 41% in subtitles that fit, and those words were as near the transcriber's times as the ones scoring over
# 0.9.
UNWRITTEN = 0.1
# Whether parts of supplied subtitles are for another cut (a warning, never a failure), from twelve films that fit and
# the same made bad on purpose (2026-11-18: each film's cached emissions, its offsets estimated and lines aligned
# again; Hanamaru's 19 lines are too few to judge):
# - MIN_LOCAL_FIT: of LOCAL_CUES judged lines in a row, the least share that fit as their neighbours do
#   (estimate_offsets' within_0.3s_least). 55 to 93% in the films as they are (the least Underground Mossad's, music
#   and crowds; Replay's 63%); with a quarter of each put 5 s late 8 to 28%, half 5 s late or early 5 to 30%.
#   The whole file's share can't tell those apart: 77% in Underground Mossad, 70 to 82% with a quarter 5 s late.
# - MAX_BEFORE_CUE: the share of lines first found before their own cue (align_lines' before_cue). Half of a file put
#   4 s late is followed by shifts that stop at 3 s and agree with each other (35 of 40 in a row fit in Ghost in the
#   Shell S01E01), but 46 to 61% of its lines are first found before their cue; in the films as they are 0 to 36%,
#   most where the model wrote little of the words (Underground Mossad 36%, Sebasi 23%, Replay 20%, the Russian TEDx
#   talk 16%: their lines start within 0.1 s of the transcript's), and up to 47% with half 3 s late, which the shifts
#   follow. Measured against the transcript (more than 1 s from where it heard the word: 0 to 3% as they are, 48 to
#   53% with half 5 s late) they would part cleanly, but a job made from subtitles has no transcript.
# Both together warn on every film with half of it 4 or 5 s late or early, and on every one with a quarter 5 s late
# (a tenth: 6 of 12); on none as it is (15% before the cue warned on four of them), and with half 3 s late only on
# Underground Mossad (46% before their cue). Against other speech, fit and confidence fail the job.
MIN_LOCAL_FIT = 0.4
MAX_BEFORE_CUE = 0.4
# Whether supplied subtitles are for other speech (check_alignment fails the job when both are missed, with
# ENOUGH_LINES lines or more judged):
# - MIN_FIT: the share of judged lines whose own shift is within 0.3 s of their neighbours' (estimate_offsets'
#   within_0.3s).
# - MIN_CONFIDENCE: the mean score of the aligned words. Set on 14 films (2026-11-25, with the spec that renormalises):
#   as they are, 0.575 (Replay E01) to 0.929 (a TEDx talk in Russian); another film's or episode's subtitles on a film's
#   audio, 0.047 (Link Click S01E02's on S01E01), 0.094 (Korean), 0.208 (Alice and Steve S01E02's on S01E01), 0.308
#   (Hebrew) and 0.340 (Russian), all with under 22% of their lines fitting. 0.46 is midway between 0.575 and 0.340.
#   At 0.30, the floor before it, the Hebrew and Russian ones passed with only the local-fit warning.
MIN_FIT = 0.25
MIN_CONFIDENCE = 0.46


def check_alignment(result: dict) -> str | None:
    """Fail a job whose supplied subtitles don't fit the audio (align_section's result): few cues near where their
    speech was found, and its words poorly recognised. A dub against subtitles translated from the original passes.
    Returns a warning for the job's log when a stretch of the lines fits nowhere (MIN_LOCAL_FIT) or many of them were
    first found before their own cue (MAX_BEFORE_CUE), which never fails it."""
    stats = result.get("offset_stats") or {}
    scores = [w["score"] for c in result.get("cues", []) for w in c["words"] if w.get("score") is not None]
    if not scores or "within_0.3s" not in stats:
        return None
    fit, confidence = stats["within_0.3s"], sum(scores) / len(scores)
    applies = stats.get("cues_used", 0) >= ENOUGH_LINES
    # Each beside its own threshold; they apply with ENOUGH_LINES lines or more used, and fail the job when both fail.
    for check, value, threshold in (("alignment.fit", fit, MIN_FIT),
                                    ("alignment.confidence", confidence, MIN_CONFIDENCE)):
        trace.note("check", name=check, value=value, op=">=", threshold=threshold, applies=applies,
                   **{"pass": value >= threshold})
    trace.note("check", name="alignment.unwritten", value=sum(s < UNWRITTEN for s in scores) / len(scores), op="",
               threshold=None, applies=False, **{"pass": True})
    local = stats.get("within_0.3s_least", fit)  # a result from before the stretches were measured: the whole file's
    trace.note("check", name="alignment.local_fit", value=local, op=">=", threshold=MIN_LOCAL_FIT, applies=applies,
               **{"pass": local >= MIN_LOCAL_FIT})
    guard = result.get("guard") or {}
    before, judged = 0.0, guard.get("lines", 0) >= ENOUGH_LINES
    if guard.get("lines"):
        before = guard["before_cue"] / guard["lines"]
        trace.note("check", name="alignment.before_cue", value=before, op="<=", threshold=MAX_BEFORE_CUE,
                   applies=judged, **{"pass": before <= MAX_BEFORE_CUE})
    if applies and fit < MIN_FIT and confidence < MIN_CONFIDENCE:
        raise Refused("subsMismatch", f"these subtitles don't match the audio: only {fit:.0%} of their lines fit their "
                      f"speech and its words were recognised with {confidence:.2f} confidence; they may be for another "
                      "cut or episode")
    if applies and local < MIN_LOCAL_FIT:
        from .ctc.engine import LOCAL_CUES
        return (f"in one stretch of the subtitles only {local:.0%} of {min(LOCAL_CUES, stats['cues_used'])} lines in a "
                "row fit their speech "
                "where the lines around them do (half or more in subtitles that fit): parts of them may be for another "
                "cut")
    if judged and before > MAX_BEFORE_CUE:
        return (f"{before:.0%} of the subtitles' lines were first found before their own time in the file (at most "
                "about a third in subtitles that fit): parts of them may be for another cut")
    return None


def alignment_check(aligned: dict) -> dict | None:
    """How well supplied subtitles fit the audio, as check_alignment judges it (align_section's result): `fit`, the
    share of cues near where their speech was found, and `confidence`, the mean score of their recognised words. None
    where check_alignment's rule wouldn't apply: under ENOUGH_LINES lines used, no scores, or a transcript (which has no
    offset_stats)."""
    stats = aligned.get("offset_stats") or {}
    scores = [w["score"] for c in aligned.get("cues", []) for w in c["words"] if w.get("score") is not None]
    if not scores or "within_0.3s" not in stats or stats.get("cues_used", 0) < ENOUGH_LINES:
        return None
    return {"fit": stats["within_0.3s"], "confidence": round(sum(scores) / len(scores), 3)}


def job_languages(job: dict) -> tuple[str, str]:
    """(target, trLanguage) of a job, checked: both default to "en", but added subtitles' language to `target`."""
    from . import langs
    target = job.get("target", "en")
    tr_language = job.get("trLanguage", target if job.get("kind") == "subtitles" else "en")
    langs.translation(target)
    langs.translation(tr_language, allow_und=True)
    return target, tr_language


def makes_gloss(job: dict) -> bool:
    """Whether a new job glosses its source, checked: it does unless it says `gloss: false`, when it has no `target` or
    `targetRegion` (the gloss's) and makes only its source and any subtitles it was given. Only a new job may say so."""
    if "gloss" not in job:
        return True
    if job["gloss"] is not False:
        raise ValueError(f"the job's gloss is {job['gloss']!r}, not false")
    if job.get("kind") not in NEW:
        raise ValueError("only a new job can be without a gloss")
    if "target" in job or "targetRegion" in job:
        raise ValueError("a job without a gloss has no gloss language")
    return False


def target_region(job: dict) -> str | None:
    """The job's `targetRegion`, checked: one of its `target`'s regions (languages.json `regions`: Taiwan, of Chinese),
    in whose words its gloss is written; None for a job without the field, whose gloss is in the language's own. Only
    a gloss has a region: a job adding subtitles with one is refused, as is a region the target doesn't have."""
    from . import langs
    if "targetRegion" not in job:
        return None
    region = job["targetRegion"]
    if job.get("kind") == "subtitles":
        raise ValueError("the job adds subtitles, which have no region")
    if region is None:
        raise ValueError("the job's targetRegion is null")
    langs.translation(job.get("target", "en"), region=region)
    return region


def check_format(job: dict):
    if type(job.get("formatVersion")) is not int or job["formatVersion"] != FORMAT_VERSION:
        raise ValueError("unsupported learnsub output version")


def upload_layers(rep: Reporter, key: str, layers: dict) -> dict:
    """Seals each of {role: layer} and uploads it, retrying as callbacks do (or writes it, at a file:// URL). Returns
    their stored keys, by role. Each asks for its URL as it starts: retries over three uploads could outlast one asked
    for at the start (15 minutes)."""
    import httpx
    from .sealed import seal
    keys = {}
    for role, layer in layers.items():
        target, body = rep.upload_urls([role])[role], seal(layer, key)
        if (file := local_file(target["url"])) is not None:
            file.parent.mkdir(parents=True, exist_ok=True)
            file.write_bytes(body)
        else:
            retrying(lambda: httpx.put(target["url"], content=body, headers={"content-type": "application/octet-stream"},
                                       timeout=120))
        keys[role] = target["key"]
        if (kept := trace.directory()) is not None:  # as the debugger reads it: layers/<role>.json, unsealed
            with contextlib.suppress(Exception):
                (kept / "layers").mkdir(exist_ok=True)
                (kept / "layers" / f"{role}.json").write_text(json.dumps(layer, ensure_ascii=False), encoding="utf-8")
    return keys


@contextlib.contextmanager
def recorded(job: dict, rep: Reporter, d: Path):
    """The job in `d`, recorded as the local debugger records its own (debug/run.py): the stages' notes (trace.py), each
    event the job reports (events.jsonl) and when it started (started.json). As it ends, done or failed with an
    Exception, what `d` then holds is stored as the job's debug artefact (store_debug); not when it is preempted or
    cancelled, which leaves no time. Nothing here raises into the job."""
    epoch_ns, started = time.time_ns(), time.monotonic()
    with trace.recording(d):
        with contextlib.suppress(Exception):
            (d / "started.json").write_text(json.dumps({
                "at": time.strftime("%Y-%m-%dT%H:%M:%S", time.gmtime(epoch_ns // 10**9)) + f".{epoch_ns // 10**6 % 1000:03d}+00:00",
                "epoch_ms": epoch_ns // 10**6}))
            rep.record = (d / "events.jsonl", started)
        try:
            yield
        except Exception as e:
            store_debug(job, rep, d, {"type": "failed", "error": error_text(e),
                                      **({"code": e.code} if isinstance(e, Refused) else {})})
            raise
        else:
            store_debug(job, rep, d, {"type": "done"})
        finally:
            rep.record = None


def store_debug(job: dict, rep: Reporter, d: Path, end: dict) -> None:
    """Seals the job's debug artefact (artefact.py) with its key and uploads it under the role "debug", once: `end`,
    the event the job is about to end with, closes its recorded events first. Never raises; what went wrong is printed
    to the container's log, not the job's."""
    try:
        import httpx
        from .sealed import seal
        if rep.record is not None:
            path, started = rep.record
            with path.open("a", encoding="utf-8") as f:
                f.write(json.dumps({**end, "at": round((time.monotonic() - started) * 1000)}, ensure_ascii=False) + "\n")
        try:
            from .serve import ENGINES as engines
        except Exception:  # serve needs modal
            engines = {}
        body = seal(artefact.pack(d, job, dict(engines)), job["key"])
        target = rep.upload_urls([artefact.ROLE])[artefact.ROLE]
        if (file := local_file(target["url"])) is not None:
            file.parent.mkdir(parents=True, exist_ok=True)
            file.write_bytes(body)
        else:
            httpx.put(target["url"], content=body, headers={"content-type": "application/octet-stream"},
                      timeout=60).raise_for_status()
        sys.__stdout__.write(f"debug artefact stored: {len(body)} bytes\n")
    except Exception as e:
        sys.__stdout__.write(f"the debug artefact was not stored: {error_text(e)}\n")


def open_source(url: str, key: str, lang, path: Path) -> dict:
    """The source layer at url (signed), fetched to path, which `key` must open."""
    from .sealed import unseal
    fetch(url, path)
    try:
        source = unseal(path.read_bytes(), key)
    except Exception:
        raise Refused("keyMismatch", "this video's key doesn't open the learnsub") from None
    if source.get("format") != "learnsub-source":
        raise ValueError("this isn't a source layer")
    if source["lang"] != lang.code:
        raise ValueError(f"the learnsub's spoken language is {source['lang']}, not {lang.code}")
    return source


def open_base(job: dict, lang, d: Path) -> dict:
    """The source layer at `base`, before anything is paid for: the one a `gloss` or `subtitles` job adds to, or a
    family's first, which proves the key of a `source` job is the family's."""
    return open_source(job["base"], job["key"], lang, d / "base.lse")


def resume(job: dict, lang, d: Path, url: str) -> dict:
    """The source a rerun's job published (at url), which a rerun builds on: transcription isn't repeatable, and
    translations refer to a source's words by index. A `source` job's key is proven the family's first, as on its
    first run (open_base)."""
    if job["kind"] == "source":
        open_base(job, lang, d)
    return open_source(url, job["key"], lang, d / "published.lse")


def rebuilt(source: dict, lang, d: Path) -> Path:
    """d/translations, with the timed source rebuilt in it from `source`, a source layer (addition.rebuild_source):
    what every translation is made from. Rebuilt once in a job's directory `d`: by step 1 from the layer it wrote,
    before it uploads it, or else by step 2 from the stored layer. Raises ValueError for a layer the source can't be
    rebuilt from exactly, which no translation could be made from. The speakers' turns step 1 read from the source's
    file (ingest.given_turns, which the layer doesn't keep) go with it, for the gloss: a translation added to a stored
    layer later has none, and its gloss is given a Chinese line of two speakers as one."""
    from .addition import rebuild_source
    root = d / "translations"
    if not (root / "src_aligned.json").exists():  # the last file a rebuild writes
        root.mkdir(exist_ok=True)
        if (turns := d / "src.turns.json").exists():
            (root / turns.name).unlink(missing_ok=True)
            (root / turns.name).hardlink_to(turns)
        rebuild_source(source, lang, root)
    return root


def job_signs(job: dict, rep: Reporter, d: Path) -> dict[str, tuple[str, list]]:
    """The job's signs input (inputs.signs, signs.read_signs), {language: (from, signs)}, fetched to d/signs.json
    unless a step before has; none without one. One that can't be fetched or read is left out with a warning, and so is
    each language's set that can't be read, the others kept; each warned of once: what is left on disk is what was kept."""
    from .signs import MAX_SIGNS_BYTES, read_signs  # pysubs2, by timings: not at module level
    if not (url := job["inputs"].get("signs")):
        return {}
    path = d / "signs.json"
    try:
        if not path.exists():
            fetch(url, path, MAX_SIGNS_BYTES)
        sets, left_out = read_signs(path)
    except Exception as e:
        path.write_text("{}")
        rep.log("fetch", f"signs left out: {error_text(e)[:200]}", "warn")
        return {}
    if left_out:
        path.write_text(json.dumps({language: {"from": origin, "signs": signs} for language, (origin, signs) in sets.items()}))
        for why in left_out:
            rep.log("fetch", f"signs left out: {why[:200]}", "warn")
    return sets


def placed_signs(rep: Reporter, stage: str, sets: dict[str, tuple[str, list]], maps: dict) -> dict[str, list]:
    """The sets of `sets` (job_signs) whose origin `maps` has, each put on its layer's timeline by that origin's time
    map (None: as it is), by language (layers.with_signs). A set from any other origin, or one that can't be placed, is
    left out with a warning."""
    from .signs import placed
    from .timings import signs_fit
    out = {}
    for language, (origin, cues) in sets.items():
        try:
            if origin not in maps:
                raise ValueError(f"{language} signs from {origin} have no layer in this job")
            kept, dropped = placed(cues, maps[origin])
            if not signs_fit({language: kept}):
                raise ValueError(f"{language} signs don't fit once placed")
        except Exception as e:
            rep.log(stage, f"signs left out: {error_text(e)[:200]}", "warn")
            continue
        trace.note("signs", language=language, origin=origin, received=len(cues), stored=len(kept), dropped=dropped)
        out[language] = kept
    return out


def source_script(lang, d: Path) -> str | None:
    """The script the source's lines in d/src.srt are in (as lang.clean leaves them), for a language whose text may be
    in more than one (its entry's `scripts`): han.script_of, with the language's own `script` where they don't tell.
    None for any other language, whose file isn't read. Decided once for the whole film, before its lines are split
    into words (make_source); a job that reopens a stored source takes its layer's instead (add_translations)."""
    from . import langs
    entry = langs.info(lang.code)
    if not entry.get("scripts"):
        return None
    from .langs.han import script_of
    from .text import load_cues
    return script_of([c.text for c in load_cues(d / "src.srt", lang.clean)], entry["script"])


def source_table(lang, d: Path, transcribed: bool) -> bool:
    """Whether a supplied source's lines in d/src.srt (as lang.clean leaves them) write their sentence-final particles
    as CantoCaptions' table does, so that each closing a clause is read as the table reads it (langs.in_script's
    `table`): for a language whose module tells such text (Cantonese: yue.follows_table). Never for a transcript,
    whose recogniser writes no tone, whose file isn't read. Decided once for the film, as its script is (make_source)."""
    import importlib.util
    name = f"learnsubs.langs.{lang.code}"
    if transcribed or importlib.util.find_spec(name) is None:
        return False
    module = importlib.import_module(name)
    if not hasattr(module, "follows_table"):
        return False
    from .text import load_cues
    return module.follows_table([c.text for c in load_cues(d / "src.srt", lang.clean)])


def closing(audio: Path):
    """Whether a song (its window, [start, end] ms, on the timeline of the subtitles it is read from) closes the film
    whose audio this is: ends within transcribe.CLOSING_S of its end (ffprobe's duration). A song anywhere else is
    kept (ingest.as_srt, transcribe.closing_songs). Subtitles made for another release are read on their own
    timeline, before they are put on the audio's (coarse_sync): Link Click's, made for one with a 35 s promo the
    film lacks, end their closing songs 9 s before the end on it. Without a duration, every song closes it."""
    from .transcribe import CLOSING_S
    try:
        length = float(subprocess.run(["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0",
                                       str(audio)], capture_output=True, text=True, check=True).stdout)
    except (subprocess.CalledProcessError, ValueError, OSError):
        return None
    return lambda window: length - window[1] / 1000 <= CLOSING_S


def make_source(job: dict, rep: Reporter, d: Path, lang, *, aligner=None) -> dict:
    """Step 1: the job's source layer, from its inputs fetched into `d` (in a `source` job, once `key` has opened the
    family's first source at `base`, before anything is paid for). It is uploaded under role "source" and reported,
    alone, in a `source` event, before any translation is made, and only once the timed source has been rebuilt from
    it (rebuilt), as step 2 needs: a layer that can't be fails the job here, with nothing published. Leaves d/tr.subs
    when the supplied translation subtitles could be fetched, and the rebuilt source in d/translations. Supplied source
    subtitles are aligned by `aligner`, when given (the local debugger's), or else by the CTC app's (remote), and checked
    against the audio (check_alignment). The words of a transcript with no word times of its own (Lang.times
    "aligner") are aligned by the same aligner as it is transcribed, and not checked against the audio: the transcript
    is then timed as any transcript is. The layer has the signs of the film's tracks and of the source subtitles' file
    (job_signs), on its timeline."""
    from .serve import source_engine
    from .transcribe import marked_songs, merged, transcript_srt

    claimed, inputs = job.get("minutes"), job["inputs"]
    stage = ["fetch"]
    trace.note("stage", id="fetch", state="active")
    with contextlib.redirect_stdout(LogLines(rep, stage)):
        if job["kind"] == "source":
            open_base(job, lang, d)
        fetch(inputs["audio"], d / "audio", MAX_AUDIO_BYTES)
        src, tr = d / "src.subs", d / "tr.subs"
        if inputs.get("src_subs"):
            fetch(inputs["src_subs"], src, MAX_SUBS_BYTES)
        closes = closing(d / "audio")

        # The supplied translation is only evidence for the source. Its line starts tell typeset dialogue from signs
        # (tr.subs, as the source's `other`); when the source is transcribed, its lines (tr.srt, put on the audio's
        # timeline) say where speech may be, and its songs keep lyrics out. What it can't give, the source goes without.
        def evidence():
            """d/tr.srt, and where its songs play."""
            try:
                fetch(inputs["tr_subs"], tr, MAX_SUBS_BYTES)
            except Exception:
                tr.unlink(missing_ok=True)  # step 2 fetches them again, and says why it can't
                raise
            with contextlib.redirect_stdout(sys.__stdout__):  # the job's log has their reading from step 2
                songs = as_srt(tr, d / "tr.srt", other=src if src.exists() else None, closes=closes)
            if not src.exists():  # a transcript also leaves out what the file's lines mark as sung (♪), in any style
                songs = merged([*songs, *marked_songs(tr)])
            check_chars("translation", d / "tr.srt", job.get("trChars"), free=job.get("free"))
            return songs

        def without(e):
            (d / "tr.srt").unlink(missing_ok=True)
            rep.log("fetch", f"the translation subtitles were left out of making the source: {error_text(e)}", "warn")

        tr_songs = left_out = None
        if inputs.get("tr_subs"):
            try:
                tr_songs = evidence()
            except Exception as e:
                left_out = e
        if src.exists():
            as_srt(src, d / "src.srt", lang=lang, other=tr if tr_songs is not None else None, closes=closes)
            check_chars("source", d / "src.srt", job.get("srcChars"), free=job.get("free"))
        if left_out:  # said once the source's own file is read: one that can't be fails the reading of both, and the job
            without(left_out)
        # Decoded no further than the check below needs: a small file can hold days of silence.
        longest = ((MAX_MINUTES if claimed is None else claimed) * 1.1 + 3) * 60
        subprocess.run(["ffmpeg", "-v", "error", "-y", "-i", str(d / "audio"), "-ac", "1", "-ar", "16000", "-t", str(longest),
                        str(d / "src_full.wav")], check=True)
        (d / "src_mono16k.wav").hardlink_to(d / "src_full.wav")
        minutes = float(subprocess.run(["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0",
                                        str(d / "src_full.wav")], capture_output=True, text=True).stdout) / 60
        print(f"{minutes:.1f} min of audio, {lang.name}")
        paid_for = None if claimed is None else claimed * 1.1 + 2  # what was paid for, with some slack
        if paid_for is not None:
            trace.note("check", name="minutes", value=minutes, op="<=", threshold=paid_for,
                       **{"pass": minutes <= paid_for})
        if paid_for is not None and minutes > paid_for:
            raise Refused("audioLonger", f"the audio is {minutes:.1f} min long, more than the {claimed:g} min the job "
                          "was started for")
        # Subtitles made for another release can be far off this audio: the source's are put on it before anything reads
        # them, and so are a transcribed source's evidence and its songs. (A translation of supplied source subtitles
        # is put on the source's timeline in step 2.)
        songs = []  # where the lyrics taken out of the evidence are sung (ms): not transcribed (transcribe.sound_chunks)
        # The source layer's signs: a track of the film's as they are, and the source subtitles' file's moved as its
        # lines are. The translation's go with it, in step 2.
        on_source = {"audio": None}
        if src.exists():
            trace.keep(d / "src.srt", "src.before-sync")
            on_source["src_subs"] = coarse_sync(d, {"src": []}).get("src")
        elif tr_songs is not None:
            try:
                coarse_sync(d, sides := {"tr": tr_songs})
                songs = sides["tr"]
            except Exception as e:
                without(e)
        signs = placed_signs(rep, stage[0], {language: entry for language, entry in job_signs(job, rep, d).items()
                                             if entry[0] != "tr_subs"}, on_source)

        stage[0] = "transcribe"
        trace.note("stage", id="transcribe", state="active")
        transcribed = not src.exists()
        # What the job generates, before the paid work: the gloss, unless it is without one (makes_gloss).
        rep.send({"type": "generated", "sides": (["src"] if transcribed else []) + (["gloss"] if makes_gloss(job) else [])},
                 now=True)
        if transcribed:
            rep.stage("transcribe", total=round(minutes))
            # A transcript with no word times of its own has its words aligned as its chunks' answers are read, before
            # its lines are cut (align.chunk_words): its GPU is alignment's.
            timed = {}
            if getattr(lang, "times", None) == "aligner":
                from .align import make_aligner
                timed["aligner"] = aligner = aligner if aligner is not None else make_aligner(lang, remote=True)
            try:
                # the translation's captions put on the speech they translate by a gloss of the transcript's own
                # sentences in its language (retime.py), whose cost is the gloss's
                transcript_srt(d, lang, songs=songs, spend=lambda usd: rep.spend("transcribe", usd, generated=True),
                               tr_language=job_languages(job)[1] if tr_songs is not None else None,
                               gloss_spend=lambda usd: rep.spend("gloss", usd, generated=True), **timed)
            finally:
                if timed:
                    rep.spend("align", aligner.gpu_seconds * aligner.usd_per_s)  # the CTC app's GPU, for the remote calls
            rep.stage("transcribe", "done", done=round(minutes), total=round(minutes))
        else:
            rep.stage("transcribe", "done", done=0, total=0)  # the viewer's subtitles have the text
        trace.note("stage", id="transcribe", state="done")

        stage[0] = "align"
        rep.stage("align")
        trace.note("stage", id="align", state="active")
        def readings_spend(usd):  # what an LLM is asked during alignment: reading aids (readings.py), and about a
            rep.spend("readings", usd)  # film's own words (vocab.py), which the site counts with them

        # The script its lines are in, decided once for the film now that they exist (a transcript's or the supplied
        # file's), for a language written in more than one: every word is split and read by it, not cue by cue
        # (Chinese: 默念著 "reciting silently" holds no character only traditional writes, and its 著 would read zhù).
        # And with it, for a supplied Cantonese file that writes its particles as CantoCaptions' table does, whether each
        # is read by the table (source_table).
        from . import langs, vocab
        # A transcript's lines are read as the pipeline spelt them (Cantonese: its 畀 "give" as Qwen's 俾).
        lang = langs.in_script(lang, source_script(lang, d), table=source_table(lang, d, transcribed),
                               transcribed=transcribed)
        # The film's own words (names, slang), found once from its lines, for a language whose tokenizer knows only a
        # dictionary: every word of this source is split knowing them. Step 2 never splits the source again: it makes
        # each translation from the layer's stored words (addition.rebuild_source).
        lang = vocab.film(lang, d, transcribed=transcribed, tr_language=job_languages(job)[1], spend=readings_spend)
        if transcribed:
            from .source_timing import asr_section
            asr_section(d, lang, spend=readings_spend)
        else:
            from .align import align_section, make_aligner
            if aligner is None:
                aligner = make_aligner(lang, remote=True)
            try:
                align_section(aligner, d, lang, spend=readings_spend)
            finally:
                rep.spend("align", aligner.gpu_seconds * aligner.usd_per_s)  # the CTC app's GPU, for the remote calls
        result = json.loads((d / "src_aligned.json").read_text())
        if not transcribed and (warning := check_alignment(result)):  # before the translations: pairing and
            rep.log(stage[0], warning, "warn")  # influence are most of the cost
        source = publish_source(job, rep, d, lang, result, "transcript" if transcribed else "subtitles",
                                source_engine(lang, transcribed), signs=signs)
    return source


def publish_source(job: dict, rep: Reporter, d: Path, lang, aligned: dict, kind: str, engine: dict,
                   signs: dict | None = None) -> dict:
    """The end of step 1, from an aligned source (src_aligned.json's value, of the lines in d/src.srt) to a published
    source layer: the layer (layers.source_layer) with `signs` on it (placed_signs), rebuilt as step 2 will (rebuilt),
    the align stage done, the layer uploaded under role "source" and reported, alone, in a `source` event of `kind` with
    what made it (`engine`, and the deployed commit: serve.built) and, for subtitles, how well they fit the audio
    (`check`: alignment_check) where that can be judged. A Chinese source records the script `lang` reads (as
    make_source decided it) and carries its lines in the other (layers.source_layer).
    Raises ValueError, with nothing published, for an aligned source that isn't the file's or a layer that can't be
    rebuilt. Returns the layer. (The debugger's runner publishes a hybrid source it made with this.)"""
    from .layers import source_layer, with_signs
    # All the job's translations refer to this one source's words.
    source = with_signs(source_layer(d, lang, aligned), signs or {})
    # Step 2 makes every translation from this layer, now and whenever one is added. A layer it couldn't start from
    # would be a published source that can never have a translation, so the job fails here instead.
    rebuilt(source, lang, d)
    rep.stage("align", "done", done=len(source["words"]), total=len(source["words"]))
    trace.note("stage", id="align", state="done")

    keys = upload_layers(rep, job["key"], {"source": source})
    rep.log("align", f"{len(source['words'])} words timed in {len(source['cues'])} lines", "ok")
    from .serve import built
    event = {"type": "source", "formatVersion": FORMAT_VERSION, "key": keys["source"], "kind": kind, "engine": engine,
             **built(), "cues": len(source["cues"]), "words": len(source["words"])}
    if kind == "subtitles" and (check := alignment_check(aligned)) is not None:
        event["check"] = check
    if not rep.send(event, alone=True):
        raise RuntimeError("the source could not be reported")
    return source


def add_translations(job: dict, rep: Reporter, d: Path, lang, source: dict, wanted: list[str],
                     published_before=False) -> None:
    """Step 2: the `wanted` translations of `source`, a source layer ("subtitles": those in inputs.tr_subs, in
    `trLanguage`; "gloss": ours, in `target`, in the words of `targetRegion` where the job has one (target_region); in
    that order), each made from the layer alone, uploaded under its kind as role and reported, alone, in a
    `translation` event. A gloss in a region's words is that region's everywhere it is made (its TrLang: the gloss, its
    pairing, scoring and word glosses), and its layer and events say so (`region`); a gloss without one, and supplied
    subtitles, have no such field.

    The timed source is rebuilt from the layer in d/translations (rebuilt; in a job whose step 1 just wrote the layer,
    that is the rebuild step 1 made before uploading it). Then, a stage at a time for all of them, subtitles first: the
    subtitles (d/tr.subs, fetched if step 1 didn't) are read (Chinese ones in the script their lines are in, which
    their word glosses are asked for in: langs.translation), put on the audio piece by piece by the words they share
    with the source where they are off it in pieces (anchors.retime_translation), a transcript's caption by caption on
    the speech they translate by the gloss step 1 made of its sentences (retime.retime_translation), synced to the
    source's line starts (ingest.sync_translation), less their lines after the audio's end (sync.drop_after), and
    checked against the source, and the gloss is written; each is paired with the source, in a directory of its own
    (the subtitles moved with the source's shifts or left as they are, whichever fits its spoken lines:
    pair.choose_placement); their influences are scored together, and once a translation's are, its word glosses are
    made (word_glosses); each layer is written, the subtitles' with the signs of their file moved as their lines were and a Chinese one with its
    script and its lines in the other (layers.translation_layer), then uploaded and reported.

    A translation that fails at any point is reported, alone, in a `skipped` event (with the `code` of a Refused), and
    the others go on. When the job published none, in this run or (published_before) an earlier one, the last one's
    exception is raised, and the job fails with it.

    `lang` is the language's own (langs.get). The source's text is read in the script its layer records (Lang.script:
    the rules that read a line's words, Lang.host and Lang.noted, see them as the layer's words were read), never one
    found from its lines again; a layer that records none, made before scripts were, is read as it always was."""
    import pysubs2

    from . import idiom, langs, retime, wordgloss
    from .anchors import audio_seconds, retime_translation, then
    from .gloss import gloss_srt
    from .influence import DEFAULT_MODE, run_section, together
    from .layers import translation_layer, with_signs
    from .pair import pair_section
    from .serve import built, translation_engine
    from .sync import drop_after
    from .timings import export

    assert lang.script is None, f"add_translations takes the language's own Lang, not one reading {lang.script}"
    lang = langs.in_script(lang, source.get("script"))
    target, tr_language = job_languages(job)
    region = target_region(job)
    language, regions = {"subtitles": tr_language, "gloss": target}, {"subtitles": None, "gloss": region}
    # The subtitles' TrLang is made again from their lines once they are read (text)
    trs = {"subtitles": langs.translation(tr_language, allow_und=True),
           "gloss": langs.translation(target, region=region)}
    name = lambda kind: f"{kind} ({language[kind]}{'' if regions[kind] is None else '-' + regions[kind]})"
    # What the job's events say a translation is in: its language, and the gloss's region where it has one.
    said = lambda kind: {"language": language[kind], **({} if regions[kind] is None else {"region": regions[kind]})}
    free, stage = job.get("free"), ["fetch"]
    trace.note("stage", id="fetch", state="active")
    going, errors = list(wanted), []  # the translations still on their way, and what stopped the others

    def each(step) -> bool:
        """step(kind) for each translation still going, in order. One it raises for is skipped; when that leaves none,
        the job fails with the last one's error, or, published_before, is done. False when none is left."""
        for kind in list(going):
            try:
                step(kind)
            except Exception as e:
                going.remove(kind)
                errors.append(e)
                # Where it failed goes to the container's log, as a failed job's does (report_job): the job's own log
                # gets the line below. Not for a Refused, which says all there is to say, nor for the last of a job
                # left with none, which is raised.
                if (going or published_before) and not isinstance(e, Refused):
                    traceback.print_exception(e)
                rep.log(stage[0], f"{name(kind)} skipped: {error_text(e)}", "warn")
                rep.send({"type": "skipped", "kind": kind, **said(kind), "error": error_text(e),
                          **({"code": e.code} if isinstance(e, Refused) else {})}, alone=True)
        if errors and not going and not published_before:
            raise errors[-1]
        return bool(going)

    with contextlib.redirect_stdout(LogLines(rep, stage)):
        root = rebuilt(source, lang, d)
        # A free translation added to an entry goes by the entry's minutes, not its text, which a paid job may have
        # made long.
        if free and job["kind"] in ADDED and (n := dialogue_chars(root / "src.srt")) > FREE_MAX_CHARS:
            raise Refused("freeLimit", f"this source has {n} characters of dialogue, more than the {FREE_MAX_CHARS} of a "
                          "free job")

        # the subtitles' signs (job_signs), and the map their lines were moved by (retime_translation, then
        # sync_translation)
        tr_signs = {}

        def text(kind):
            """The translation's text beside the rebuilt source: tr.srt, the supplied subtitles, or gloss.srt."""
            if kind == "subtitles":
                if not (d / "tr.subs").exists():
                    fetch(job["inputs"]["tr_subs"], d / "tr.subs", MAX_SUBS_BYTES)
                # every song's lyrics as lines, those the source has no line under then taken out: the source
                # left out what closes the film, and supplied subtitles can leave a song out
                as_srt(d / "tr.subs", root / "tr.srt", other=root / "src.srt", closes=lambda window: False,
                       kept_songs=(sung := []))
                # In the script its lines are in (Chinese's two), for its word glosses and their check as for its layer
                trs[kind] = langs.translation(tr_language, allow_und=True,
                                              lines=[e.plaintext for e in pysubs2.load(str(root / "tr.srt"))])
                check_chars("translation", root / "tr.srt", job.get("trChars"), free=free)
                trace.keep(root / "tr.srt", "tr.before-sync")
                # Off the audio in pieces (a broadcast's, its ad breaks in its timing): put on it by the words it
                # shares with the source, before its line starts are compared with the source's
                anchored = retime_translation(root / "tr.srt", root / "src_aligned.json", d / "src_full.wav")
                # A transcript's: each caption on the speech it translates, as step 1 put the evidence's (retime.py,
                # by the gloss step 1 left in d), before its starts are compared with the lines cut at them
                cued = retime.retime_translation(root / "tr.srt", d)
                synced = sync_translation(root / "tr.srt", root / "src.srt")
                time_map = then(then(anchored, cued), synced)
                # What is still after the audio's end once on its timeline is shown over nothing
                drop_after(root / "tr.srt", audio_seconds(d / "src_full.wav"))
                windows = sung  # the song windows follow the translation through each move
                for moved in (anchored, cued, synced):
                    if moved:
                        windows = moved_windows(moved, windows)
                lyrics_without_source(root / "tr.srt", root / "src.srt", windows)
                check_coverage(root / "tr.srt", source)
                # The signs read from its file. In a new job step 1 put the others on the source; an addition takes
                # only these (placed_signs refuses the others).
                sets = {language: entry for language, entry in job_signs(job, rep, d).items()
                        if job["kind"] in ADDED or entry[0] == "tr_subs"}
                tr_signs.update(sets=sets, map=time_map)
            else:
                if job["kind"] == "gloss":  # a new job said what it generates before its source (make_source)
                    rep.send({"type": "generated", "sides": ["gloss"]}, now=True)
                stage[0] = "gloss"
                rep.stage("gloss")
                trace.note("stage", id="gloss", state="active")
                # The film's names, where step 1 found them in this run (vocab.film): a job resumed after preemption,
                # or a gloss added to a stored source, has none, and its gloss is asked as it was
                asyncio.run(gloss_srt(root, lang, lambda done, total: rep.stage("gloss", done=done, total=total),
                                      target=target, spend=lambda usd: rep.spend("gloss", usd, generated=True),
                                      region=region, vocabulary=d / "vocabulary.json", spelt_in=tr_language))
                rep.stage("gloss", "done")
                trace.note("stage", id="gloss", state="done")

        if not each(text):  # none left, of a job that had published one before: no further stage runs
            return

        stage[0] = "pair"
        rep.stage("pair")
        trace.note("stage", id="pair", state="active")
        dirs = {}

        def pair(kind):
            """The translation's own directory, for what differs by translation (pairing, the units influence merges):
            the rebuilt source, which they share, and its text as tr.srt."""
            dirs[kind] = td = root / f"{kind}-{language[kind]}"
            td.mkdir()
            for file in ("src.srt", "src_aligned.json"):
                (td / file).hardlink_to(root / file)
            (td / "tr.srt").hardlink_to(root / ("tr.srt" if kind == "subtitles" else "gloss.srt"))
            print(f"pairing {name(kind)}")
            pair_section(td, lang, tr=trs[kind], choose=kind == "subtitles", gloss=kind == "gloss")

        if not each(pair):
            return
        paired = len(source["cues"]) * len(going)
        rep.stage("pair", "done", done=paired, total=paired)
        trace.note("stage", id="pair", state="done")

        stage[0] = "influence"
        rep.stage("influence")
        trace.note("stage", id="influence", state="active")
        # Word pairs scored and of how many, by translation. Their sums are reported once every translation has said
        # its total (or failed), so the total stays put, and at most once a percent: a film has thousands of units.
        progress, shown = {}, [-1]

        def report(kind, done, total):
            progress[kind] = (done, total)
            if len(progress) < len(going):
                return
            done, total = map(sum, zip(*progress.values()))
            if (percent := 100 * done // total if total else 100) > shown[0]:
                shown[0] = percent
                rep.stage("influence", done=done, total=total)

        async def word_glosses(kind, tr):
            """glosses.json in the translation's directory: its merged units' word glosses (wordgloss.gloss_units),
            paid for as influence, {} when none were made. Best effort: units left without are a warning, and so is
            anything raised here, with {} written; never raised, but for the job being stopped."""
            td = dirs[kind]
            try:
                units = json.loads((td / "units_merged.json").read_text())
                made, usd, missed = await wordgloss.gloss_units(units, lang, tr,
                                                                spend=lambda usd: rep.spend("influence", usd),
                                                                directory=td.name)
                (td / "glosses.json").write_text(json.dumps(made, ensure_ascii=False))
                asked = [u for u in units if u["src_words"]] if wordgloss.asked(lang, tr) else []
                trace.note("wordgloss.written", dir=td.name, units=len(asked),
                           words=sum(len(u["src_words"]) for u in asked),
                           glossed=sum(bool(g) for gs in made.values() for g in gs), cost=usd)
                if missed:
                    rep.log("influence", f"{name(kind)}: {missed} of {len(asked)} lines without word glosses", "warn")
            except Exception as e:
                traceback.print_exception(e)
                rep.log("influence", f"{name(kind)}: no word glosses: {error_text(e)}", "warn")
                with contextlib.suppress(Exception):
                    (td / "glosses.json").write_text("{}")

        async def score(kind):
            """None, or the Exception that skips it. Any other error (the job was stopped) is raised, and stops the
            others' scoring (influence.together). Once scored, its word glosses are made, which never skip it."""
            try:
                tr = trs[kind]
                await run_section(dirs[kind], lang, tr=tr, spend=lambda usd: rep.spend("influence", usd),
                                  max_questions=question_limit(dirs[kind], free),
                                  progress=lambda done, total: report(kind, done, total))
            except Exception as e:
                progress.setdefault(kind, (0, 0))  # the sums stop waiting for its total; what it scored stays counted
                return e
            await word_glosses(kind, tr)

        print(f"influences for {' and '.join(map(name, going))}")
        scored = dict(zip(going, asyncio.run(together(map(score, going)))))

        def idioms():
            """idioms.json in the gloss's directory (idiom.run): its idiomatic lines' natural translations, taken from
            the supplied subtitles where they are in its language and fit, paid for as influence. Best effort: a
            failure is a warning, and the gloss is published without them."""
            if "gloss" not in going or scored["gloss"] is not None:
                return
            subtitles = (dirs["subtitles"] if "subtitles" in going and scored["subtitles"] is None
                         and language["subtitles"] == language["gloss"] else None)
            try:
                asyncio.run(idiom.run(dirs["gloss"], lang, trs["gloss"], subtitles=subtitles,
                                      spend=lambda usd: rep.spend("influence", usd)))
            except Offline:
                raise
            except Exception as e:
                traceback.print_exception(e)
                rep.log("influence", f"{name('gloss')}: no idiom lines: {error_text(e)}", "warn")
                with contextlib.suppress(Exception):
                    (dirs["gloss"] / "idioms.json").unlink()

        idioms()
        layers, questions = {}, 0

        def write(kind):
            nonlocal questions
            if (e := scored[kind]) is not None:
                raise e  # skipped
            td = dirs[kind]
            units = json.loads((td / "units_merged.json").read_text())
            infl = json.loads((td / f"influence_jev_{DEFAULT_MODE}.json").read_text())
            grouped = td / f"groups_jev_{DEFAULT_MODE}.json"  # only a claims mode writes it
            groups = json.loads(grouped.read_text()) if grouped.exists() else None
            glossed = td / "glosses.json"
            glosses = json.loads(glossed.read_text()) if glossed.exists() else None
            idiomatic = td / "idioms.json"  # a gloss's (idioms)
            idiom_lines = json.loads(idiomatic.read_text()) if kind == "gloss" and idiomatic.exists() else None
            questions += sum(len(u["src_words"]) * len(u["tr_words"]) for u in units if str(u["id"]) in infl)
            exported, misses = export(td, lang, units, infl, with_text=True, kind=kind, language=language[kind],
                                      region=regions[kind], groups=groups, glosses=glosses, idioms=idiom_lines)
            if misses:
                rep.log("influence", f"{name(kind)}: {len(misses)} words not found in their cue's text", "warn")
            layers[kind] = translation_layer(source, exported, asked=trs[kind].script)
            if kind == "subtitles":
                layers[kind] = with_signs(layers[kind], placed_signs(rep, stage[0], tr_signs["sets"],
                                                                     {"tr_subs": tr_signs["map"]}))

        each(write)
        rep.stage("influence", "done", done=questions, total=questions)
        trace.note("stage", id="influence", state="done")

        def publish(kind):
            layer = layers[kind]
            key = upload_layers(rep, job["key"], {kind: layer})[kind]
            if not rep.send({"type": "translation", "key": key, "kind": kind, **said(kind),
                             "engine": translation_engine(kind), **built(), "cues": len(layer["cues"]),
                             "units": len(layer["units"])},
                            alone=True):
                raise RuntimeError(f"the {kind} could not be reported")
            rep.log("influence", f"{name(kind)}: {len(layer['units'])} units made", "ok")

        each(publish)


def run(job: dict, rep: Reporter) -> None:
    """A job, by its `kind`. `entry` (a new entry) and `source` (one more source in an entry's family, which `base` is
    the first of) make a source (make_source) and then its translations: the subtitles in inputs.tr_subs when there are
    any, and a gloss unless the job is without one (makes_gloss); on a rerun, from the source the job published, only
    those it hasn't (resume). `gloss` and `subtitles` add that translation to the stored source at `base` (open_base),
    and a `gloss` job given subtitles in inputs.tr_subs adds them too, unless an earlier run published them. It ends with `done`, alone: add_translations raises when the job,
    in this run or an earlier one, published none of the translations it was making. A new job asking for none is done
    once its source is published."""
    check_format(job)
    from . import langs

    kind, inputs = job.get("kind"), job.get("inputs") or {}
    if kind not in NEW + ADDED:
        raise ValueError(f"the job's kind is {kind!r}, not one of {', '.join(NEW + ADDED)}")
    lang = langs.get(job["lang"])
    gloss = makes_gloss(job)
    job_languages(job)
    target_region(job)
    if len(bytes.fromhex(job.get("key") or "")) != 32:
        raise ValueError("the job has no key for its learnsub")
    if kind != "entry" and not job.get("base"):
        raise ValueError("the job has no source to build on")
    if kind in NEW and not inputs.get("audio"):
        raise ValueError("the job has no audio")
    if kind == "subtitles" and not inputs.get("tr_subs"):
        raise ValueError("the job has no subtitles to add")
    for field, what in (("minutes", "duration"), ("srcChars", "count"), ("trChars", "count")):
        if (claim := job.get(field)) is not None and (type(claim) not in (int, float) or not claim >= 0):
            raise ValueError(f"the job's {field} is not a {what}")
    published = rep.published()  # a rerun (Modal's, after preemption) builds on what its job published
    with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as tmp, job_caches(Path(tmp)), \
            recorded(job, rep, Path(tmp)):
        d = Path(tmp)
        if kind not in NEW:
            # What it adds, unless an earlier run published it: making it again would be paid for and refused.
            making = ["subtitles"] if kind == "subtitles" else (["subtitles"] if inputs.get("tr_subs") else []) + ["gloss"]
            if wanted := [k for k in making if k not in published["translations"]]:
                source = open_base(job, lang, d)
        else:
            wanted = making = (["subtitles"] if inputs.get("tr_subs") else []) + (["gloss"] if gloss else [])
            if not published["source"]:
                source = make_source(job, rep, d, lang)
            elif wanted := [k for k in wanted if k not in published["translations"]]:
                source = resume(job, lang, d, published["source"])
        if wanted:  # none, for a rerun whose job had published them all
            # A job that published a translation, in this run or an earlier one, is done: a rerun's last one is skipped.
            # Only its own count: an addition's base may have others, published by other jobs.
            add_translations(job, rep, d, lang, source, wanted,
                             published_before=any(k in published["translations"] for k in making))
    if not rep.send({"type": "done"}, alone=True):
        raise RuntimeError("the finished job could not be reported")


def report_job(job: dict):
    """Runs a job, reporting how it went to its callback (also on this machine: local_runner.py)."""
    rep = Reporter(job["callback"], job["job_id"])
    try:
        run(job, rep)
    except KeyboardInterrupt:
        # Preemption: Modal sends SIGINT, kills the container 30 s later and reruns the job on another, which
        # reports under its own run id. What this run had queued (spend) is still sent, below.
        raise
    except BaseException as e:  # also Modal's InputCancellation, on a timeout or a cancel
        traceback.print_exc()
        rep.send({"type": "failed", "error": error_text(e), **({"code": e.code} if isinstance(e, Refused) else {})},
                 alone=True)
        if not isinstance(e, Exception):
            raise
    finally:
        rep.flush()
        rep.http.close()
