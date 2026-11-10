"""The pipeline as a service, for the web site: a Modal web endpoint takes a job from Convex and runs it.

POST {job_id, lang, key, audioTrack?, formatVersion, target?, trLanguage?, minutes?,
      inputs: {audio, src_subs?, tr_subs?: signed URLs}, callback}
with the shared secret (PIPELINE_SECRET). `lang` is the spoken language (langs/), `target` the viewer's language
(a langs.TRANSLATION_NAMES code, default "en"), `trLanguage` that of tr_subs (default "en"; "und" if unknown),
`minutes` the audio's duration as the browser claimed it: audio much longer fails the job before any paid work.
The job prepares word timing, then pair and influence for each translation (and a transcription first when there are no subtitles in the
spoken language; always a gloss in `target`, gloss.py), reporting stages, log lines and spend (as it is paid) to <callback> (web/convex/http.ts) in
batches {job_id, run, seq, events} (Reporter); `failed` carries the error, and a `code` when it's one the page explains
(Refused). At the end it asks <callback>/upload for signed URLs and uploads a source
layer and its translation layers (layers.py), each sealed with `key` (sealed.py), which the browser derived from the video.
Generated transcripts retain ASR word timestamps. Supplied native subtitles use CTC acoustic alignment (ctc/).

formatVersion 5 is the only one made: the layers, which `done` names with what made them (ENGINES).

A job with `base` (a signed URL of a stored source layer, and no audio) adds a translation in `target` to that source
instead (run_addition): a gloss, or the subtitles in inputs.tr_subs. `key` opens the layer, the timed source is rebuilt
from it (addition.py), and only the new translation's layer is uploaded: the source is immutable.

Deploy:  by CI, or ./deploy pipeline, with the CTC app (ctc/remote.py) the alignment calls
Secrets: the Modal secret "learnsubs" holds OPENROUTER_API_KEY and PIPELINE_SECRET.
"""
import asyncio
import contextlib
import json
import os
import subprocess
import sys
import tempfile
import time
import traceback
from pathlib import Path

import modal

from .ctc import models
from .ingest import (MAX_STYLES, as_srt, coarse_sync, join_fragments, line_height, moved_note, moved_windows,
                     ruby_styles, sign_styles, song_styles, song_windows, subtitle_overlap)
from .report import ATTEMPTS, URL, LogLines, Refused, Reporter, error_text, retrying

APP_NAME = "learnsubs-pipeline"
MAX_JOBS = 4  # run_job containers at once, which bounds what a burst of jobs spends at a time; more wait their turn
FORMAT_VERSION = 5
# What can be processed at all, paid or not (web/convex/jobs.ts checks the same, before the job starts): bytes of the
# uploads, the minutes and dialogue (code points, per side), and ASS styles, which the sign detection goes over in turn.
MAX_AUDIO_BYTES = 256 << 20
MAX_SUBS_BYTES = 64 << 20
MAX_MINUTES = 360
MAX_CHARS = 5_000_000
# Word pairs a job may ask about, per character of dialogue on both sides and at least: real jobs ask 1 to 5 (and one
# cue of thousands of words would ask millions), and a job's charge stops at its estimate, which goes by characters.
QUESTIONS_PER_CHAR, MIN_QUESTIONS = 10, 20_000
# A free job's limits (web/convex/economy.ts FREE_MAX_CHARS is how much dialogue is free): a paid one pays by its size.
FREE_MAX_CHARS, FREE_MAX_CUES, FREE_MAX_QUESTIONS = 200_000, 50_000, 2_000_000
# How much of a source's dialogue subtitles added to it must cover (web/src/lib/subs/own-subtitles.ts says the same to
# the viewer, first). Signs-only and partial tracks and tracks for another cut fall below it.
MIN_SOURCE_OVERLAP = 0.5
# What made each stage's output, written to its layer once. Update by hand when a stage's model, prompt or parameters
# change; nothing regenerates because of it. The language's transcriber, gloss.MODEL and the aligner's model key join
# these as a job reports (source_engine, translation_engine): `modal deploy` loads this file without the packages
# gloss.py imports.
ENGINES = {
    "transcribe": "speech-filter-2",  # after the language's transcriber
    "align-transcript": "transcriber-timestamps",  # a transcript keeps the times its words came with
    "readings": "prompt-1",  # after gloss.MODEL: langs.Aids, written during alignment
    "gloss": "prompt-1",  # after gloss.MODEL
    "pair": "overlap-1",
    "influence": "jev-latest ctx_srconly_aligned",
}

# uv.lock's versions (tests/test_pins.py); fastapi isn't in the lock: only the endpoint uses it. certifi is pinned so
# the image is rebuilt when its CA bundle changes.
TORCH = ("torch==2.14.1", "torchaudio==2.11.0")
PACKAGES = ("transformers==5.18.0", "huggingface-hub==1.33.0", "fugashi==1.5.2", "unidic-lite==1.0.8", "pykakasi==2.3.0",
            "pysubs2==1.9.0", "numpy==2.5.3", "soundfile==0.14.0", "httpx==0.28.1", "certifi==2026.10.19",
            "num2words==0.5.14", "uroman==1.3.1.1", "jieba==0.42.1", "icu4py==1.1.0", "pypinyin==0.55.0", "cn2an==0.5.24",
            "opencc-python-reimplemented==0.1.7", "cryptography==50.0.2", "fastapi[standard]==0.142.2")

app = modal.App(APP_NAME)


def skip_source(path: Path) -> bool:
    """Files of the learnsubs package the images leave out: all but the Python and the language registry
    (langs/languages.json). Modal's default keeps only .py files."""
    return path.suffix not in (".py", ".json") or "__pycache__" in path.parts


image = (modal.Image.debian_slim(python_version="3.12")
         .apt_install("ffmpeg")
         .pip_install(*TORCH, index_url="https://download.pytorch.org/whl/cpu")
         .pip_install(*PACKAGES)
         .add_local_python_source("learnsubs", ignore=skip_source))
secret = modal.Secret.from_name("learnsubs")


@contextlib.contextmanager
def job_caches(d: Path):
    """The LLM answer caches (work/cache/... when run locally) in the job's directory, deleted with it: on a warm
    container they would otherwise keep every job's answers."""
    from . import gloss, jev, readings
    saved = [(m, m.CACHE) for m in (gloss, jev, readings)]
    try:
        for m, cache in saved:
            m.CACHE = d / "cache" / cache.name
        yield
    finally:
        for m, cache in saved:
            m.CACHE = cache


def fetch(url: str, path: Path, limit: int | None = None):
    """The file at url, or ValueError once it passes `limit` bytes: uploads are signed for their size, but this runs
    whatever is there."""
    import httpx
    with httpx.stream("GET", url, timeout=600, follow_redirects=True) as r:
        r.raise_for_status()
        got = 0
        with path.open("wb") as f:
            for chunk in r.iter_bytes(1 << 20):
                got += len(chunk)
                if limit is not None and got > limit:
                    raise ValueError(f"{path.stem} is larger than the {limit >> 20} MB that can be processed")
                f.write(chunk)


def dialogue_chars(srt: Path) -> int:
    """Code points of the dialogue as_srt kept (src.srt / tr.srt), tags aside: what the browser counts for the estimate
    (web/src/lib/subs/analyse.ts, `chars`), give or take the line breaks of joined typeset pieces."""
    import pysubs2
    return sum(len(e.plaintext.strip()) for e in pysubs2.load(str(srt)))


def check_chars(name: str, srt: Path, claimed, free=False) -> None:
    """Fail a job whose subtitles have much more dialogue than the estimate was made for, than can be processed, or, if
    it's free, more lines than a free job gets (its characters went by the claim)."""
    import pysubs2
    lines = [e.plaintext.strip() for e in pysubs2.load(str(srt))]
    n = sum(map(len, lines))
    if n > MAX_CHARS:
        raise Refused("subsTooLong", f"the {name} subtitles have {n} characters of dialogue, more than the {MAX_CHARS} "
                      "that can be processed")
    if claimed is not None and n > claimed * 1.1 + 200:
        raise ValueError(f"the {name} subtitles have {n} characters of dialogue, more than the {claimed} the job was "
                         "started for")
    if free and len(lines) > FREE_MAX_CUES:
        raise Refused("freeLimit", f"the {name} subtitles have {len(lines)} lines, more than the {FREE_MAX_CUES} of a free job")


def question_limit(td: Path, free=False) -> int:
    """The word pairs influence may ask about for a translation's directory, by its dialogue (QUESTIONS_PER_CHAR)."""
    limit = max(MIN_QUESTIONS, QUESTIONS_PER_CHAR * (dialogue_chars(td / "src.srt") + dialogue_chars(td / "tr.srt")))
    return min(limit, FREE_MAX_QUESTIONS) if free else limit


def check_coverage(srt: Path, source: dict) -> None:
    """Fail a job whose supplied subtitles (tr.srt, on the source's timeline) cover too little of the source's dialogue."""
    import pysubs2
    cues = [(e.start, e.end) for e in pysubs2.load(str(srt)) if e.plaintext.strip()]
    if (share := subtitle_overlap(cues, [(start, end) for start, end, _ in source["cues"]])) < MIN_SOURCE_OVERLAP:
        raise Refused("subsCoverage", f"these subtitles cover {share:.0%} of the source's dialogue, less than "
                      f"{MIN_SOURCE_OVERLAP:.0%}")


def check_alignment(result: dict) -> None:
    """Fail a job whose supplied subtitles don't fit the audio (align_section's result): few cues near where their
    speech was found, and its words poorly recognised. A dub against subtitles translated from the original passes."""
    stats = result.get("offset_stats") or {}
    scores = [w["score"] for c in result.get("cues", []) for w in c["words"] if w.get("score") is not None]
    if not scores or "within_0.3s" not in stats:
        return
    fit, confidence = stats["within_0.3s"], sum(scores) / len(scores)
    if stats.get("cues_used", 0) >= 20 and fit < 0.25 and confidence < 0.30:
        raise Refused("subsMismatch", f"these subtitles don't match the audio: only {fit:.0%} of their lines fit their "
                      f"speech and its words were recognised with {confidence:.2f} confidence; they may be for another "
                      "cut or episode")


def job_languages(job: dict) -> tuple[str, str]:
    """(target, trLanguage) of a job, checked: both default to "en"."""
    from . import langs
    target, tr_language = job.get("target", "en"), job.get("trLanguage", "en")
    langs.translation(target)
    langs.translation(tr_language, allow_und=True)
    return target, tr_language


def check_format(job: dict):
    if type(job.get("formatVersion")) is not int or job["formatVersion"] != FORMAT_VERSION:
        raise ValueError("unsupported learnsub output version")


def align_engine(lang) -> str:
    """The aligner of subtitles the viewer supplied: the routed model spec's key."""
    return models.for_language(lang.code).key


def source_engine(lang, transcribed: bool) -> dict:
    """What made a source layer, by stage."""
    from .gloss import MODEL
    align = ENGINES["align-transcript"] if transcribed else align_engine(lang)
    return {**({"transcribe": f"{lang.transcriber} {ENGINES['transcribe']}"} if transcribed else {}),
            "align": f"{align}; {MODEL} {ENGINES['readings']}" if lang.aids else align}


def translation_engine(kind: str) -> dict:
    """What made a translation layer, by stage: supplied subtitles have no gloss stage."""
    from .gloss import MODEL
    return {**({"gloss": f"{MODEL} {ENGINES['gloss']}"} if kind == "gloss" else {}),
            "pair": ENGINES["pair"], "influence": ENGINES["influence"]}


def upload_layers(rep: Reporter, key: str, layers: dict) -> dict:
    """Seals each of {role: layer} and uploads it, retrying as callbacks do. Returns their stored keys, by role. Each asks
    for its URL as it starts: retries over three uploads could outlast one asked for at the start (15 minutes)."""
    import httpx
    from .sealed import seal
    keys = {}
    for role, layer in layers.items():
        target, body = rep.upload_urls([role])[role], seal(layer, key)
        retrying(lambda: httpx.put(target["url"], content=body, headers={"content-type": "application/octet-stream"},
                                   timeout=120))
        keys[role] = target["key"]
    return keys


def translations_done(layers: list[dict], keys: dict) -> list[dict]:
    """`done`'s translations, for layers uploaded as translation-0, translation-1, ... A layer has no `provenance`:
    the event says what it did, by the layer's kind."""
    return [{"key": keys[f"translation-{n}"], "kind": t["kind"], "language": t["language"],
             "provenance": "generated" if t["kind"] == "gloss" else "provided",
             "engine": translation_engine(t["kind"]), "cues": len(t["cues"]), "units": len(t["units"])}
            for n, t in enumerate(layers)]


def report_done(rep: Reporter, translations: list[dict], source: dict | None = None):
    done = {"type": "done", "formatVersion": FORMAT_VERSION, **({"source": source} if source else {}),
            "translations": translations}
    if not rep.send(done, alone=True):
        raise RuntimeError("the finished learnsub could not be reported")


def open_base(job: dict, lang, d: Path) -> dict:
    """The source layer at `base` (a signed URL), which `key` must open, before anything is paid for: the one an addition
    builds on, or a family's first, which proves a new source's key is the family's."""
    from .sealed import unseal
    fetch(job["base"], d / "base.lse")
    try:
        source = unseal((d / "base.lse").read_bytes(), job["key"])
    except Exception:
        raise Refused("keyMismatch", "this video's key doesn't open the learnsub") from None
    if source.get("format") != "learnsub-source":
        raise ValueError("this isn't a source layer")
    if source["lang"] != lang.code:
        raise ValueError(f"the learnsub's spoken language is {source['lang']}, not {lang.code}")
    return source


def run_addition(job: dict, rep: Reporter):
    """A translation in `target` added to the source layer at `base` (a signed URL), which `key` opens: the source is
    rebuilt from it (addition.py), a gloss (none with subtitles in inputs.tr_subs, which `trChars` was the count of),
    pairing and influences run (and are paid for), and only the new translation's layer is uploaded, referring to the
    stored source's words."""
    from . import langs
    from .addition import rebuild_source
    from .gloss import gloss_srt
    from .influence import DEFAULT_MODE, run_section
    from .layers import translation_layer
    from .pair import pair_section
    from .timings import export

    check_format(job)
    lang, target = langs.get(job["lang"]), job.get("target")
    tr = langs.translation(target)
    if len(bytes.fromhex(job.get("key") or "")) != 32:
        raise ValueError("the job has no key to open its learnsub with")
    if (claim := job.get("trChars")) is not None and (type(claim) not in (int, float) or not claim >= 0):
        raise ValueError("the job's trChars is not a count")
    tr_subs = job.get("inputs", {}).get("tr_subs")
    kind = "subtitles" if tr_subs else "gloss"
    stage = ["fetch"]
    with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as tmp, job_caches(Path(tmp)), \
            contextlib.redirect_stdout(LogLines(rep, stage)):
        d = Path(tmp)
        source = open_base(job, lang, d)
        rebuild_source(source, lang, d)
        # A free gloss goes by the entry's minutes, not its text, which a paid job may have made long.
        if job.get("free") and (n := dialogue_chars(d / "src.srt")) > FREE_MAX_CHARS:
            raise Refused("freeLimit", f"this source has {n} characters of dialogue, more than the {FREE_MAX_CHARS} of a "
                          "free job")
        if tr_subs:
            fetch(tr_subs, d / "tr.subs", MAX_SUBS_BYTES)
            as_srt(d / "tr.subs", d / "tr.srt", other=d / "src.srt")
            check_chars("translation", d / "tr.srt", claim, free=job.get("free"))
            check_coverage(d / "tr.srt", source)
        else:
            rep.send({"type": "generated", "sides": ["gloss"]}, now=True)

            stage[0] = "gloss"
            rep.stage("gloss")
            asyncio.run(gloss_srt(d, lang, lambda done, total: rep.stage("gloss", done=done, total=total),
                                  target=target, spend=lambda usd: rep.spend("gloss", usd, generated=True)))
            rep.stage("gloss", "done")
        td = d / f"{kind}-{target}"
        td.mkdir()
        for name in ("src.srt", "src_aligned.json"):
            (td / name).hardlink_to(d / name)
        (td / "tr.srt").hardlink_to(d / ("tr.srt" if tr_subs else "gloss.srt"))

        stage[0] = "pair"
        rep.stage("pair")
        pair_section(td, lang, tr=tr)
        rep.stage("pair", "done", done=len(source["cues"]), total=len(source["cues"]))

        stage[0] = "influence"
        rep.stage("influence")
        asyncio.run(run_section(td, lang, tr=tr, spend=lambda usd: rep.spend("influence", usd),
                                max_questions=question_limit(td, job.get("free"))))
        units = json.loads((td / "units_merged.json").read_text())
        infl = json.loads((td / f"influence_jev_{DEFAULT_MODE}.json").read_text())
        exported, misses = export(td, lang, units, infl, with_text=True, kind=kind, language=target)
        if misses:
            rep.log("influence", f"{kind} ({target}): {len(misses)} words not found in their cue's text", "warn")
        layer = translation_layer(source, exported)
        questions = sum(len(u["src_words"]) * len(u["tr_words"]) for u in units if str(u["id"]) in infl)
        rep.stage("influence", "done", done=questions, total=questions)

        keys = upload_layers(rep, job["key"], {"translation-0": layer})
        rep.log("influence", f"{tr.name} {'subtitles' if tr_subs else 'gloss'} added", "ok")
        report_done(rep, translations_done([layer], keys))


def run(job: dict, rep: Reporter):
    """A job with audio makes a source, a new family's or, with `base`, one more in a family. Without, it's an addition."""
    if job.get("base") and not job.get("inputs", {}).get("audio"):
        return run_addition(job, rep)
    check_format(job)
    from . import langs
    from .influence import DEFAULT_MODE, run_section
    from .layers import source_layer, translation_layer
    from .pair import pair_section
    from .timings import export
    from .transcribe import transcript_srt
    from .gloss import gloss_srt

    lang = langs.get(job["lang"])
    target, tr_language = job_languages(job)
    if len(bytes.fromhex(job.get("key") or "")) != 32:
        raise ValueError("the job has no key to seal its learnsub with")
    claimed = job.get("minutes")
    if claimed is not None and (type(claimed) not in (int, float) or not claimed >= 0):
        raise ValueError("the job's minutes is not a duration")
    for field in ("srcChars", "trChars"):
        if (claim := job.get(field)) is not None and (type(claim) not in (int, float) or not claim >= 0):
            raise ValueError(f"the job's {field} is not a count")
    stage = ["fetch"]
    with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as tmp, job_caches(Path(tmp)), \
            contextlib.redirect_stdout(LogLines(rep, stage)):
        d = Path(tmp)
        if job.get("base"):
            open_base(job, lang, d)
        inputs = job["inputs"]
        fetch(inputs["audio"], d / "audio", MAX_AUDIO_BYTES)
        src, tr = d / "src.subs", d / "tr.subs"
        if inputs.get("src_subs"):
            fetch(inputs["src_subs"], src, MAX_SUBS_BYTES)
        if tr_subs := inputs.get("tr_subs"):
            # tr.srt: the supplied translation in any language (internal name, as in the local work dirs)
            fetch(tr_subs, tr, MAX_SUBS_BYTES)
        sides = {}  # by side, where the lyrics taken out of it are sung: not transcribed (transcribe.sound_chunks)
        if src.exists():
            sides["src"] = as_srt(src, d / "src.srt", lang=lang, other=tr if tr.exists() else None)
            check_chars("source", d / "src.srt", job.get("srcChars"), free=job.get("free"))
        if tr.exists():
            sides["tr"] = as_srt(tr, d / "tr.srt", other=src if src.exists() else None)
            check_chars("translation", d / "tr.srt", job.get("trChars"), free=job.get("free"))
        # Decoded no further than the check below needs: a small file can hold days of silence.
        longest = ((MAX_MINUTES if claimed is None else claimed) * 1.1 + 3) * 60
        subprocess.run(["ffmpeg", "-v", "error", "-y", "-i", str(d / "audio"), "-ac", "1", "-ar", "16000", "-t", str(longest),
                        str(d / "src_full.wav")], check=True)
        (d / "src_mono16k.wav").hardlink_to(d / "src_full.wav")
        minutes = float(subprocess.run(["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0",
                                        str(d / "src_full.wav")], capture_output=True, text=True).stdout) / 60
        print(f"{minutes:.1f} min of audio, {lang.name}")
        if claimed is not None and minutes > claimed * 1.1 + 2:  # what was paid for, with some slack
            raise Refused("audioLonger", f"the audio is {minutes:.1f} min long, more than the {claimed:g} min the job "
                          "was started for")
        if sides:
            coarse_sync(d, sides)
        songs = [window for windows in sides.values() for window in windows]

        stage[0] = "transcribe"
        transcribed = not (d / "src.srt").exists()
        rep.send({"type": "generated", "sides": (["src"] if transcribed else []) + ["gloss"]}, now=True)
        if transcribed:
            rep.stage("transcribe", total=round(minutes))
            transcript_srt(d, lang, songs=songs, spend=lambda usd: rep.spend("transcribe", usd, generated=True))
            rep.stage("transcribe", "done", done=round(minutes), total=round(minutes))
        else:
            rep.stage("transcribe", "done", done=0, total=0)  # the viewer's subtitles have the text

        stage[0] = "gloss"
        rep.stage("gloss")
        asyncio.run(gloss_srt(d, lang, lambda done, total: rep.stage("gloss", done=done, total=total),
                              target=target, spend=lambda usd: rep.spend("gloss", usd, generated=True)))
        rep.stage("gloss", "done")

        stage[0] = "align"
        rep.stage("align")
        def readings_spend(usd):  # reading aids by an LLM (readings.py)
            rep.spend("readings", usd)

        if inputs.get("src_subs"):
            from .align import align_section, make_aligner
            aligner = make_aligner(lang, remote=True)
            try:
                align_section(aligner, d, lang, spend=readings_spend)
            finally:
                rep.spend("align", aligner.gpu_seconds * aligner.usd_per_s)  # the CTC app's GPU, for the remote calls
        else:
            from .source_timing import asr_section
            asr_section(d, lang, spend=readings_spend)
        result = json.loads((d / "src_aligned.json").read_text())
        if inputs.get("src_subs"):
            check_alignment(result)  # before pairing and influence, most of the cost
        aligned = result["cues"]
        words = sum(len(c["words"]) for c in aligned)
        source = source_layer(d, lang, result)  # all the job's translations refer to this one source's words
        rep.stage("align", "done", done=words, total=words)

        # Pairing and influence merging differ by translation. Each directory shares the
        # same immutable aligned source, but owns all translation-dependent artifacts.
        # Subtitles come before the gloss, as a source's translations list.
        translations = [(kind, language, filename) for kind, language, filename in
                        (("subtitles", tr_language, "tr.srt"), ("gloss", target, "gloss.srt"))
                        if (d / filename).exists()]
        directories = []
        for kind, language, filename in translations:
            td = d / f"{kind}-{language}"
            td.mkdir()
            for name in ("src.srt", "src_aligned.json"):
                (td / name).hardlink_to(d / name)
            (td / "tr.srt").hardlink_to(d / filename)
            directories.append((kind, language, td))

        stage[0] = "pair"
        rep.stage("pair")
        for kind, language, td in directories:
            print(f"pairing {kind} ({language})")
            pair_section(td, lang, tr=langs.translation(language, allow_und=True))
        paired = len(aligned) * len(directories)
        rep.stage("pair", "done", done=paired, total=paired)

        stage[0] = "influence"
        rep.stage("influence")
        layers, questions = [], 0
        for kind, language, td in directories:
            print(f"influences for {kind} ({language})")
            asyncio.run(run_section(td, lang, tr=langs.translation(language, allow_und=True),
                                    spend=lambda usd: rep.spend("influence", usd),
                                    max_questions=question_limit(td, job.get("free"))))
            units = json.loads((td / "units_merged.json").read_text())
            infl = json.loads((td / f"influence_jev_{DEFAULT_MODE}.json").read_text())
            questions += sum(len(u["src_words"]) * len(u["tr_words"]) for u in units if str(u["id"]) in infl)
            exported, misses = export(td, lang, units, infl, with_text=True, kind=kind, language=language)
            layers.append(translation_layer(source, exported))
            if misses:
                rep.log("influence", f"{kind} ({language}): {len(misses)} words not found in their cue's text", "warn")
        rep.stage("influence", "done", done=questions, total=questions)

        keys = upload_layers(rep, job["key"], {"source": source, **{f"translation-{n}": t for n, t in enumerate(layers)}})
        rep.log("influence", f"{words} words timed in {len(layers[0]['units'])} units ({len(layers)} translations)", "ok")
        report_done(rep, translations_done(layers, keys), source={
            "key": keys["source"], "kind": "transcript" if transcribed else "subtitles",
            "engine": source_engine(lang, transcribed), "cues": len(source["cues"]), "words": len(source["words"])})


@app.function(image=image, secrets=[secret], timeout=6 * 3600, cpu=4, memory=8192, max_containers=MAX_JOBS)
def run_job(job: dict):
    report_job(job)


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


@app.function(image=image, secrets=[secret])
@modal.asgi_app()
def web():
    from fastapi import FastAPI, Header, HTTPException
    api = FastAPI()

    @api.post("/")
    def submit(job: dict, authorization: str = Header("")):
        if authorization != f"Bearer {os.environ['PIPELINE_SECRET']}":
            raise HTTPException(status_code=401)
        run_job.spawn(job)
        return {"accepted": job["job_id"]}

    return api
