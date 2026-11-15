"""Which CTC model aligns which language: the registry of model specs and the routing over it.

Standard library only: serve.py imports this to name the engine, and `modal deploy` loads serve.py without torch.
"""
import os
from dataclasses import dataclass

ENV = "LEARNSUBS_ALIGNER"  # a registry key that forces one spec for every language; "mms" is the safety switch back


@dataclass(frozen=True)
class ModelSpec:
    key: str  # the name recorded in layers
    hf_id: str
    revision: str  # a full commit SHA; weights load from safetensors only
    license: str
    commercial: bool
    blank: int
    stream: str  # the target stream that turns a cue's words into token ids
    min_tokens: int
    low_conf: float
    # The model's outputs, its config.json vocab_size at `revision` (Wav2Vec2ForCTC's logits are that wide): the column
    # ids a call may ask for are below it (relay.py refuses others). tests/test_ctc_models.py checks it against a cached
    # copy of the config when there is one.
    outputs: int
    star_lp: float = -2.0
    chunk_s: float = 30.0
    context_s: float = 2.0
    gpu: str = "T4"
    usd_per_s: float = 0.59 / 3600
    # The Modal class's containers: at most this many at once, each billed for this long idle before it scales down.
    # web/convex/estimator.ts's ALIGN_CONTAINERS is max_containers (tests/test_ctc_models.py).
    max_containers: int = 4
    scaledown_s: int = 10


# Revisions resolved from the Hub (HfApi().model_info(hf_id).sha) on 2026-11-07.
REGISTRY: dict[str, ModelSpec] = {s.key: s for s in (
    ModelSpec("mms", "MahmoudAshraf/mms-300m-1130-forced-aligner", "49402e9577b1158620820667c218cd494cc44486",
              "cc-by-nc-4.0", commercial=False, blank=0, stream="mms_roman", min_tokens=8, low_conf=0.15, outputs=31),
    # low_conf: held out, 0.01 retries 6.4% of cues (MMS 4.5% at 0.15); 0.003 would match but is in a fragile cluster
    ModelSpec("reazon-ja", "reazon-research/japanese-wav2vec2-large-rs35kh", "2162c9edb97f362f7623d6b3a2e417458e879bca",
              "apache-2.0", commercial=True, blank=0, stream="ja_reazon", min_tokens=8, low_conf=0.01, outputs=3003),
)}

def default_key(code: str) -> str:
    """The spec that aligns language `code` when nothing forces another: its record's `align` (langs/languages.json
    `spoken`), "mms" where it names none."""
    from .. import langs  # here, not at import: the aligner's container has the specs without the language registry
    return langs.REGISTRY.get(code, {}).get("spoken", {}).get("align", "mms")


def for_language(code: str, force: str | None = None) -> ModelSpec:
    key = force or os.environ.get(ENV) or default_key(code)
    if key not in REGISTRY:
        raise ValueError(f"unknown aligner {key!r}; known: {', '.join(REGISTRY)}")
    return REGISTRY[key]


def non_commercial_languages(spoken: list[str]) -> list[str]:
    """The spoken languages whose default spec is not for commercial use, whatever the caller's environment says."""
    return [code for code in spoken if not REGISTRY[default_key(code)].commercial]
