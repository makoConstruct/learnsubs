"""The pipeline as a service, for the web site: a Modal web endpoint takes a job from Convex and runs it.

POST {job_id, lang, key, audioTrack?, generateGloss?, formatVersion?, inputs: {audio, src_subs?, en_subs?: signed URLs}, callback} with the shared secret
(PIPELINE_SECRET). The job runs align, pair and influence (and Whisper first when there are no subtitles in the
spoken language, then a gloss when there are no English ones: gloss.py), reporting stages, log lines and spend to <callback> (web/convex/http.ts). At the end it asks
<callback>/upload for a signed URL and uploads the learnsub, timings and text sealed with `key` (sealed.py), which
the browser derived from the video. Archive key retention permits later free format upgrades.

Deploy:  uv run modal deploy -m learnsubs.serve
Secrets: the Modal secret "learnsubs" holds OPENROUTER_API_KEY and PIPELINE_SECRET.
"""
import asyncio
import contextlib
import io
import json
import os
import subprocess
import sys
import tempfile
import threading
import time
import traceback
from pathlib import Path

import modal

APP_NAME = "learnsubs-pipeline"
T4_USD_PER_S = 0.59 / 3600  # Modal's T4 price, for the alignment's spend record

app = modal.App(APP_NAME)
image = (modal.Image.debian_slim(python_version="3.12")
         .apt_install("ffmpeg")
         .pip_install("torch==2.14.1", "torchaudio==2.11.0", index_url="https://download.pytorch.org/whl/cpu")
         .pip_install("transformers==5.18.0", "huggingface-hub==1.33.0", "fugashi[unidic-lite]==1.5.2", "pykakasi==2.3.0",
                      "pysubs2==1.9.0", "numpy==2.5.3", "soundfile==0.14.0", "httpx==0.28.1", "num2words==0.5.14",
                      "silero-vad==6.2.3", "cryptography==50.0.2", "fastapi[standard]")
         .add_local_python_source("learnsubs"))
secret = modal.Secret.from_name("learnsubs")


class Reporter:
    """Sends events to Convex in batches: stage changes at once, log lines at most every 2 s."""

    def __init__(self, callback: str, job_id: str):
        import httpx
        self.url, self.job = callback, job_id
        self.http = httpx.Client(timeout=30, headers={"Authorization": f"Bearer {os.environ['PIPELINE_SECRET']}"})
        self.buf, self.last, self.lock = [], 0.0, threading.Lock()

    def send(self, *events, now=False):
        with self.lock:
            self.buf += events
            if not (now or time.time() - self.last > 2):
                return
            batch, self.buf, self.last = self.buf, [], time.time()
        if batch:
            self.http.post(self.url, json={"job_id": self.job, "events": batch}).raise_for_status()

    def stage(self, id, state="active", **counts):
        self.send({"type": "stage", "id": id, "state": state, **counts}, now=True)

    def log(self, stage, text, kind=""):
        self.send({"type": "log", "stage": stage, "text": text, "kind": kind})

    def spend(self, kind, usd, generated=False):
        if usd:
            self.send({"type": "spend", "kind": kind, "usd": round(usd, 6), "generated": generated})

    def upload_urls(self, roles):
        r = self.http.post(self.url + "/upload", json={"job_id": self.job, "roles": roles})
        r.raise_for_status()
        return r.json()


class LogLines(io.TextIOBase):
    """stdout that also sends each printed line to the job's log."""

    def __init__(self, rep: Reporter, stage: list):
        self.rep, self.stage, self.part = rep, stage, ""

    def write(self, s):
        sys.__stdout__.write(s)
        self.part += s
        *lines, self.part = self.part.split("\n")
        for line in lines:
            if line.strip():
                self.rep.log(self.stage[0], line.strip())
        return len(s)


def fetch(url: str, path: Path):
    import httpx
    with httpx.stream("GET", url, timeout=600, follow_redirects=True) as r:
        r.raise_for_status()
        with path.open("wb") as f:
            for chunk in r.iter_bytes(1 << 20):
                f.write(chunk)


def as_srt(path: Path, out: Path):
    """The viewer's subtitles (SRT or ASS, as extracted in the browser) as the src.srt / en.srt the stages read."""
    import pysubs2
    subs = pysubs2.SSAFile.from_string(path.read_text(encoding="utf-8"))
    signs = sign_styles(subs)
    if signs:
        n = len(subs)
        subs.events = [e for e in subs if e.style not in signs]
        print(f"{out.stem}: dropped {n - len(subs)} sign/karaoke lines (styles: {', '.join(sorted(signs))})")
    subs.save(str(out), format_="srt")


def sign_styles(subs) -> set[str]:
    """ASS styles that are typeset signs or karaoke, not dialogue: most of their lines are placed with \\pos/\\move
    or timed with \\k. Dialogue styles have a few placed lines at most (moved off on-screen text), and keep them."""
    import re
    lines, typeset = {}, {}
    for e in subs:
        lines[e.style] = lines.get(e.style, 0) + 1
        if re.search(r"\\(?:pos|move)\(|\\[kK][fo]?\d", e.text):
            typeset[e.style] = typeset.get(e.style, 0) + 1
    return {s for s, n in lines.items() if typeset.get(s, 0) > n / 2}


def run(job: dict, rep: Reporter):
    output_version = job.get("formatVersion", 1)
    if type(output_version) is not int or output_version not in (1, 2):
        raise ValueError("unsupported learnsub output version")
    from . import langs
    from .align import Aligner, align_section
    from .influence import DEFAULT_MODE, run_section
    from .pair import pair_section
    from .sealed import seal
    from .timings import export, validate_v2, legacy_v1
    from .transcribe import whisper_srt
    from .gloss import gloss_srt

    lang = langs.get(job["lang"])
    if len(bytes.fromhex(job.get("key") or "")) != 32:
        raise ValueError("the job has no key to seal its learnsub with")
    d = Path(tempfile.mkdtemp())
    stage = ["fetch"]
    with contextlib.redirect_stdout(LogLines(rep, stage)):
        inputs = job["inputs"]
        fetch(inputs["audio"], d / "audio")
        for side in ("src", "en"):
            if inputs.get(f"{side}_subs"):
                fetch(inputs[f"{side}_subs"], d / f"{side}.subs")
                as_srt(d / f"{side}.subs", d / f"{side}.srt")
        subprocess.run(["ffmpeg", "-v", "error", "-y", "-i", str(d / "audio"), "-ac", "1", "-ar", "16000",
                        str(d / "src_full.wav")], check=True)
        (d / "src_mono16k.wav").hardlink_to(d / "src_full.wav")
        minutes = float(subprocess.run(["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0",
                                        str(d / "src_full.wav")], capture_output=True, text=True).stdout) / 60
        print(f"{minutes:.1f} min of audio, {lang.name}")

        stage[0] = "transcribe"
        generate_gloss = output_version == 2 or bool(job.get("generateGloss")) or not (d / "en.srt").exists()
        generated = ([] if (d / "src.srt").exists() else ["src"]) + (["gloss"] if generate_gloss else [])
        if output_version == 1:
            # Legacy files have one English slot; only label that selected slot as
            # generated when gloss is its content, never for discarded extra gloss.
            generated = [side for side in generated if side != "gloss"]
            if not (d / "en.srt").exists():
                generated.append("en")
        if generated:
            rep.send({"type": "generated", "sides": generated}, now=True)
        if not (d / "src.srt").exists():
            rep.stage("transcribe", total=round(minutes))
            whisper_srt(d, lang)
            rep.spend("transcribe", json.loads((d / "whisper.json").read_text())["cost"], generated=True)
            rep.stage("transcribe", "done", done=round(minutes), total=round(minutes))
        else:
            rep.stage("transcribe", "done", done=0, total=0)  # the viewer's subtitles have the text

        stage[0] = "gloss"
        if generate_gloss:
            rep.stage("gloss")
            cost = asyncio.run(gloss_srt(d, lang, lambda done, total: rep.stage("gloss", done=done, total=total)))
            rep.spend("gloss", cost, generated=True)
            rep.stage("gloss", "done")
        else:
            rep.stage("gloss", "done", done=0, total=0)

        stage[0] = "align"
        rep.stage("align")
        t = time.time()
        align_section(Aligner(remote=True), d, lang)
        aligned = json.loads((d / "src_aligned.json").read_text())["cues"]
        words = sum(len(c["words"]) for c in aligned)
        rep.spend("align", (time.time() - t) * T4_USD_PER_S)  # upper bound: includes the CTC alignment on the CPU
        rep.stage("align", "done", done=words, total=words)

        # Pairing and influence merging differ by translation. Each directory shares the
        # same immutable aligned source, but owns all translation-dependent artifacts.
        translations = [(kind, filename) for kind, filename in (("english", "en.srt"), ("gloss", "gloss.srt"))
                        if (d / filename).exists()]
        directories = []
        for kind, filename in translations:
            td = d / kind
            td.mkdir()
            for name in ("src.srt", "src_aligned.json"):
                (td / name).hardlink_to(d / name)
            (td / "en.srt").hardlink_to(d / filename)
            directories.append((kind, td))

        stage[0] = "pair"
        rep.stage("pair")
        for kind, td in directories:
            print(f"pairing {kind}")
            pair_section(td, lang)
        paired = len(aligned) * len(directories)
        rep.stage("pair", "done", done=paired, total=paired)

        stage[0] = "influence"
        rep.stage("influence")
        timings, questions = None, 0
        for kind, td in directories:
            print(f"influences for {kind}")
            asyncio.run(run_section(td, lang))
            cost = json.loads((td / f"influence_jev_{DEFAULT_MODE}.cost.json").read_text())["cost"]
            rep.spend("influence", cost)
            units = json.loads((td / "units_merged.json").read_text())
            infl = json.loads((td / f"influence_jev_{DEFAULT_MODE}.json").read_text())
            questions += sum(len(u["src_words"]) * len(u["en_words"]) for u in units if str(u["id"]) in infl)
            exported, misses = export(td, lang, units, infl, with_text=True,
                                      audio_track=job.get("audioTrack"), translation=kind)
            if timings is None:
                timings = exported
            else:
                timings["translations"].update(exported["translations"])
            if misses:
                rep.log("influence", f"{kind}: {len(misses)} words not found in their cue's text", "warn")
        rep.stage("influence", "done", done=questions, total=questions)

        validate_v2(timings)
        output = timings if output_version == 2 else legacy_v1(timings)
        urls = rep.upload_urls(["learnsub"])
        import httpx
        httpx.put(urls["learnsub"]["url"], content=seal(output, job["key"]),
                  headers={"content-type": "application/octet-stream"}, timeout=120).raise_for_status()
        primary = timings["translations"].get("english") or timings["translations"]["gloss"]
        n_en, n_units = len(primary["cues"]), len(primary["units"])
        rep.log("influence", f"{words} words timed in {n_units} units ({len(translations)} translations)", "ok")
        rep.send({"type": "done", "formatVersion": output_version, "timingsKey": urls["learnsub"]["key"],
                  "entry": {"edition": job.get("edition") or "", "srcCues": len(aligned), "enCues": n_en,
                            "words": words, "units": n_units}}, now=True)


@app.function(image=image, secrets=[secret], timeout=6 * 3600, cpu=4, memory=8192)
def run_job(job: dict):
    rep = Reporter(job["callback"], job["job_id"])
    try:
        run(job, rep)
    except Exception as e:
        traceback.print_exc()
        rep.send({"type": "failed", "error": f"{type(e).__name__}: {e}"}, now=True)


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
