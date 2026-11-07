"""Qwen3-ForcedAligner-0.6B for supplied subtitles in the languages it covers; MMS (mms.py) times the rest.

Cues are grouped into windows of at most MAX_WINDOW_S of audio, each aligned on its own. The top level imports only
`modal` and the standard library: `modal deploy -m` and the offline tests run without numpy, torch or qwen_asr.
"""
import os

MODEL_ID = "Qwen/Qwen3-ForcedAligner-0.6B"
APP_NAME = "learnsubs-qwen-aligner"
GPU = "L4"
USD_PER_S = 0.80 / 3600  # Modal's L4 price, per second, for the spend record; unverified
SR = 16000
MAX_WINDOW_S = 240.0  # the model takes at most 5 minutes of speech per call
MARGIN_S = 4.0  # covers the subtitle shifts seen so far (up to 1.5 s)
BATCH = 3  # windows per remote call (up to 12 min of audio)

QWEN_LANGUAGES = {"zh": "Chinese", "ru": "Russian", "en": "English", "es": "Spanish", "ko": "Korean",
                  "pt": "Portuguese", "ja": "Japanese", "fr": "French", "de": "German"}


def backend(lang):
    """"qwen" or "mms"; LEARNSUBS_ALIGNER=mms forces MMS for every language."""
    if os.environ.get("LEARNSUBS_ALIGNER") == "mms":
        return "mms"
    return "qwen" if lang.code in QWEN_LANGUAGES else "mms"


def windows(spans, audio_s, margin_s=MARGIN_S, max_s=MAX_WINDOW_S):
    """(a, b, cue indices) in seconds for consecutive cues, each window at most max_s with margins and within the
    audio. Cues starting after the audio get none; one cue longer than max_s gets a window of its own."""
    out = []
    for i, (start, end) in enumerate(spans):
        if start >= audio_s:
            continue
        b = min(audio_s, end + margin_s)
        if out:
            a, last_b, idx = out[-1]
            if max(last_b, b) - a <= max_s:
                out[-1] = (a, max(last_b, b), idx + [i])
                continue
        out.append((max(0.0, start - margin_s), b, [i]))
    return [(float(a), float(b), idx) for a, b, idx in out]
