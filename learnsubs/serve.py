"""The pipeline as a service, for the web site: a Modal web endpoint takes a job from Convex and runs it (job.py).

POST {job_id, kind, lang, key, audioTrack?, formatVersion, target?, trLanguage?, minutes?, base?,
      inputs: {audio?, src_subs?, tr_subs?: signed URLs}, callback}
with the shared secret (PIPELINE_SECRET). `kind` is what the job makes: "entry" (a source from `audio`, and its
translations), "source" (the same, in the family of the source at `base`), or "gloss" or "subtitles" (that translation
of the stored source at `base`, with no audio). `lang` is the spoken language (langs/), `target` the viewer's language,
which the gloss is in (a langs.TRANSLATION_NAMES code, default "en"), `trLanguage` that of tr_subs (default "en", or
`target` in a "subtitles" job; "und" if unknown), `minutes` the audio's duration as the browser claimed it: audio much
longer fails the job before any paid work. Reports go to <callback> (web/convex/http.ts) in batches {job_id, run, seq, events} (report.Reporter); layers
are uploaded to the signed URLs <callback>/upload gives, by role ("source", "subtitles", "gloss"). A job first asks
<callback>/resume what it has published, which a rerun after preemption builds on; a job that has ended (or not
started) is answered 409, and its late rerun stops there.

formatVersion 5 is the only one made: the layers, each named by an event of its own with what made it (ENGINES),
`source` and then a `translation` for each (`skipped` for one that failed), before `done`.

The same endpoint is the debugger's relay (relay.py): /relay/... forwards a local run's provider and CTC calls with the
key in the secret, against a grant's token from Convex.

Deploy:  by CI, or ./deploy pipeline, with the CTC app (ctc/remote.py) the alignment calls
Secrets: the Modal secret "learnsubs" holds OPENROUTER_API_KEY and PIPELINE_SECRET.
"""
import os
from pathlib import Path

import modal

from .ctc import models
from .job import report_job

APP_NAME = "learnsubs-pipeline"
MAX_JOBS = 4  # run_job containers at once, which bounds what a burst of jobs spends at a time; more wait their turn
# What made each stage's output, written to its layer once. Update by hand when a stage's model, prompt or parameters
# change; nothing regenerates because of it. The language's transcriber, gloss.MODEL and the aligner's model key join
# these as a job reports (source_engine, translation_engine): `modal deploy` loads this file without the packages
# gloss.py imports.
ENGINES = {
    "transcribe": "speech-filter-2",  # after the language's transcriber
    "align-transcript": "transcriber-timestamps",  # a transcript keeps the times its words came with
    "readings": "prompt-1",  # after gloss.MODEL: the aids an LLM writes (Lang.asks), during alignment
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


def align_engine(lang) -> str:
    """The aligner of subtitles the viewer supplied: the routed model spec's key."""
    return models.for_language(lang.code).key


def source_engine(lang, transcribed: bool) -> dict:
    """What made a source layer, by stage."""
    from .gloss import MODEL
    align = ENGINES["align-transcript"] if transcribed else align_engine(lang)
    return {**({"transcribe": f"{lang.transcriber} {ENGINES['transcribe']}"} if transcribed else {}),
            "align": f"{align}; {MODEL} {ENGINES['readings']}" if any(lang.asks) else align}


def translation_engine(kind: str) -> dict:
    """What made a translation layer, by stage: supplied subtitles have no gloss stage."""
    from .gloss import MODEL
    return {**({"gloss": f"{MODEL} {ENGINES['gloss']}"} if kind == "gloss" else {}),
            "pair": ENGINES["pair"], "influence": ENGINES["influence"]}


@app.function(image=image, secrets=[secret], timeout=6 * 3600, cpu=4, memory=8192, max_containers=MAX_JOBS)
def run_job(job: dict):
    report_job(job)


# The relay (relay.py) holds a provider call for up to its PROVIDER_TIMEOUT_S, with its spend reports around it: past
# Modal's default 300 s. Calls run at once: a gloss asks 8 at a time, readings 16. Memory for 32 at relay.CAPS: a CTC
# request at its 64 MB holds about 230 MB at its peak (the body, its JSON's strings, the decoded FLAC and Modal's copy
# of them for the call), a transcription about 200 MB (the body, the clip read back from its parsed form, and the body
# rebuilt from that), a text request a few: 32 x 230 MB and the process's own half a GB. At most 2 containers, which
# bounds what a relay token can have in flight (64 calls): one container's 32 inputs hold a debugging run's 20 or so
# calls at once beside the site's job submissions (each a quick spawn); the second keeps submissions from waiting while
# a container starts or one is full.
@app.function(image=image, secrets=[secret], timeout=600, memory=8192, max_containers=2)
@modal.concurrent(max_inputs=32)
@modal.asgi_app()
def web():
    from fastapi import FastAPI, Header, HTTPException

    from . import relay
    api = FastAPI()
    pipeline_secret = os.environ["PIPELINE_SECRET"]
    api.include_router(relay.router(pipeline_secret, os.environ["OPENROUTER_API_KEY"], post=relay.http_post,
                                    report=relay.convex_report(pipeline_secret), spawn=relay.spawn_ctc,
                                    poll=relay.poll_ctc, site=os.environ.get("CONVEX_SITE_URL")))

    @api.post("/")
    def submit(job: dict, authorization: str = Header("")):
        if authorization != f"Bearer {os.environ['PIPELINE_SECRET']}":
            raise HTTPException(status_code=401)
        run_job.spawn(job)
        return {"accepted": job["job_id"]}

    return api
