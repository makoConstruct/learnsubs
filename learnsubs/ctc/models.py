"""Which CTC model aligns which language: the registry of model specs and the routing over it.

Standard library only: serve.py imports this to name the engine, and `modal deploy` loads serve.py without torch.
"""
import os
from dataclasses import dataclass, replace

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
    # The audio is run in pieces of chunk_s with context_s of the film either side and pad_s of silence outside that
    # (ctc/pieces.py), each trimmed back to its chunk.
    chunk_s: float = 30.0
    context_s: float = 2.0
    pad_s: float = 0.0
    # What a layer says after `key` of how this spec's emissions were made, when that has changed since its first
    # (serve.align_engine). Update by hand, as serve.ENGINES.
    marker: str = ""
    gpu: str = "T4"
    usd_per_s: float = 0.59 / 3600
    # The Modal class's containers: at most this many at once, each billed for this long idle before it scales down.
    # web/convex/estimator.ts's ALIGN_CONTAINERS is max_containers (tests/test_ctc_models.py).
    max_containers: int = 4
    scaledown_s: int = 10
    # How the repository names its tensors: "wav2vec2", Wav2Vec2ForCTC's own (from_pretrained loads them); "omniasr",
    # Omnilingual ASR's, renamed into Wav2Vec2ForCTC (ctc/omniasr.py).
    layout: str = "wav2vec2"
    # A word's score is taken from each letter's probability among the film's kept columns with the blank left out
    # (engine.renormalised), not as the model gives it. The Omnilingual model writes nothing or stray letters in noisy
    # scenes: raw, 59% of an English episode's words scored under 0.1; renormalised, 8%.
    renorm: bool = False
    # Seconds added to a word's path end, no later than the next word's start: a CTC spike sits where a letter starts,
    # so the path ends a word at its last letter's start (the Omnilingual model's ends a median 22 to 70 ms early).
    tail_s: float = 0.0
    # What a token for a character beyond U+2E7F (Han, kana, Hangul) weighs against min_tokens when a line is judged:
    # one such character says as much as several letters.
    wide: float = 1.0


# Revisions resolved from the Hub (HfApi().model_info(hf_id).sha) on 2026-11-07.
REGISTRY: dict[str, ModelSpec] = {s.key: s for s in (
    ModelSpec("mms", "MahmoudAshraf/mms-300m-1130-forced-aligner", "49402e9577b1158620820667c218cd494cc44486",
              "cc-by-nc-4.0", commercial=False, blank=0, stream="mms_roman", min_tokens=8, low_conf=0.15, outputs=31),
    # low_conf: held out, 0.01 retries 6.4% of cues (MMS 4.5% at 0.15); 0.003 would match but is in a fragile cluster
    ModelSpec("reazon-ja", "reazon-research/japanese-wav2vec2-large-rs35kh", "2162c9edb97f362f7623d6b3a2e417458e879bca",
              "apache-2.0", commercial=True, blank=0, stream="ja_reazon", min_tokens=8, low_conf=0.01, outputs=3003,
              # It writes less the longer its input. Hanamaru Morning Radio E01 starts with 30 s of plain speech: given
              # the first 5 s alone its best output was a character in 14 of their 249 frames (the show's name, right);
              # given the 30 s, in 9 of all 1,499; given the 32 s the pipeline cut, in 1. Its card says to put 0.5 s
              # of silence either side of what it hears.
              chunk_s=5.0, context_s=2.0, pad_s=0.5, marker="pieces-2"),
    # Meta's Omnilingual ASR CTC 300M (v2), from its official safetensors. Reached by force only until its gates pass.
    # Pieces as the spike ran it. On 14 films (2026-11-25):
    # - low_conf: 0 to 12.2% of a film's lines have a mean word score under it, 5.2% on average (the separation retry
    #   is off unless asked for).
    # - wide: with it a line of two Han, kana or Hangul characters is judged, and each film has at least as many judged
    #   lines as with the aligner before it (Link Click S01E01 436 against 409, Ghost in the Shell S01E01 262 against
    #   200, Replay E01 243 against 241); with 1.0 the Japanese film has 217.
    # - tail_s: the last words of lines end within 100 ms of the transcriber's ends 73 to 98% of the time on 13 of the
    #   films, where the aligner before it had 38 to 91%; stored word ends are within 100 ms as often as before, or
    #   more, on 11 films, and no more than 1.2 points less on the rest.
    ModelSpec("omniasr-300m-v2", "hf-audio/omniasr-ctc-300m-v2", "fb9c4942543c9f3dbfa09df7d448618dd47cd1b5",
              "apache-2.0", commercial=True, blank=0, stream="written", min_tokens=8, low_conf=0.15, outputs=10288,
              layout="omniasr", renorm=True, tail_s=0.08, wide=3.0),
)}

def default_key(code: str) -> str:
    """The spec that aligns language `code` when nothing forces another: its record's `align` (langs/languages.json
    `spoken`), "mms" where it names none."""
    from .. import langs  # here, not at import: the aligner's container has the specs without the language registry
    return langs.REGISTRY.get(code, {}).get("spoken", {}).get("align", "mms")


def for_language(code: str, force: str | None = None) -> ModelSpec:
    """The spec that aligns language `code`; Japanese, given a spec whose stream is "written", its own ("written_ja":
    the longest match, the kana where a character is missing, inline readings)."""
    key = force or os.environ.get(ENV) or default_key(code)
    if key not in REGISTRY:
        raise ValueError(f"unknown aligner {key!r}; known: {', '.join(REGISTRY)}")
    spec = REGISTRY[key]
    return replace(spec, stream="written_ja") if code == "ja" and spec.stream == "written" else spec


def non_commercial_languages(spoken: list[str]) -> list[str]:
    """The spoken languages whose default spec is not for commercial use, whatever the caller's environment says."""
    return [code for code in spoken if not REGISTRY[default_key(code)].commercial]
