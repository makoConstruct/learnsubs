"""Run the whole pipeline:  uv run python -m learnsubs [SECTION ...] [--from=STAGE] [--only=STAGE] [--separate] [--local]
                           [--model=KEY]

Stages: extract separate align transcribe pair influence render
The align stage keeps ASR timestamps for generated transcripts; supplied native subtitles use the CTC aligner of the
section's language (learnsubs/ctc/models.py; MMS stays registered as "mms").
--model=KEY uses that registered aligner for every language (sets LEARNSUBS_ALIGNER).
--local runs the aligner on the CPU instead of a Modal GPU (~2x realtime vs seconds).
separate only runs with --separate (alignment on the raw mix is as good on our test clips, and separation is slow).
(llm_influence and evaluate are experiments, run them as modules.)
"""
import importlib
import os
import sys

from learnsubs.ctc import models

STAGES = ["extract", "separate", "align", "transcribe", "pair", "influence", "render"]


def main():
    args = sys.argv[1:]
    if "--model" in args:  # "--model KEY" would run KEY as a section name
        sys.exit("use --model=KEY")
    opt = dict(a[2:].split("=", 1) for a in args if a.startswith("--") and "=" in a)
    names = [a for a in args if not a.startswith("--")]
    stages = STAGES[STAGES.index(opt["from"]):] if "from" in opt else STAGES
    if "only" in opt:
        stages = [opt["only"]]
    elif "--separate" not in args:
        stages = [s for s in stages if s != "separate"]
    flags = [a for a in args if a in ("--separate", "--local")]
    if "model" in opt:
        os.environ[models.ENV] = opt["model"]
    for stage in stages:
        print(f"== {stage}", flush=True)
        mod = importlib.import_module(f"learnsubs.{'source_timing' if stage == 'align' else stage}")
        sys.argv = [stage, *names, *flags]
        mod.main()


if __name__ == "__main__":
    main()
