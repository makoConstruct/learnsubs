"""Authored synthetic dialogue; not linguistic benchmark evidence."""
from copy import deepcopy


def sample():
    from learnsubs.quality.schema import seal
    def track(texts):
        return {"sha256": "0" * 64, "provenance": "provided", "offset_seconds": 0,
                "parser": "synthetic", "selected_cue_ids": [str(i) for i in range(len(texts))],
                "context_cue_ids": [], "cues": [
                    {"id": str(i), "start_ms": i * 1000, "end_ms": (i + 1) * 1000,
                     "raw": t, "text": t} for i, t in enumerate(texts)]}
    return seal({"format": "learnsubs-quality-sample", "version": 1, "sample_id": "synthetic",
                 "media": {"sha256": "1" * 64, "audio_stream": 0, "clip_origin_seconds": 0},
                 "scene": {"start": 0, "end": 2, "context_start": 0, "context_end": 2, "family": "water"},
                 "split": "development", "language": "ja",
                 "tracks": {"native": track(["水", "水"]), "english": track(["water", "water"])},
                 "eligibility": {"status": "accepted", "reviewer": "synthetic author", "note": "authored"}})


def annotation(s=None):
    from learnsubs.quality.schema import seal
    s = s or sample()
    def expressions(prefix, length):
        return [{"id": f"{prefix}{i}", "kind": "dialogue", "spans": [
            {"cue_id": str(i), "start": 0, "end": length}]} for i in range(2)]
    return seal({"format": "learnsubs-quality-annotation", "version": 1,
                 "sample_revision": s["revision"], "translation": "english", "request_digest": "2" * 64,
                 "author": {"type": "manual", "identity": "synthetic"},
                 "native_expressions": expressions("n", 1), "target_expressions": expressions("t", 5),
                 "associations": [{"id": f"a{i}", "native": [f"n{i}"], "target": [f"t{i}"],
                                   "relation": "meaning", "explanation": "water", "certainty": "certain"}
                                  for i in range(2)], "dispositions": [], "notes": "synthetic"})


def changed(value, fn):
    from learnsubs.quality.schema import seal
    result = deepcopy(value)
    fn(result)
    return seal(result)
