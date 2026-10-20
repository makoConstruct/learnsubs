"""Prepare independent prompts and import answers. No provider calls or keys."""
import hashlib
import json
from pathlib import Path

from .corpus import load_sample
from .schema import (JsonObject, envelope, fields, require, seal, string,
                     validate_annotation, validate_sample, write_artifact)

ANSWER_FIELDS = {"sample_revision", "translation", "native_expressions", "target_expressions",
                 "associations", "dispositions", "notes"}


def prepare_request(sample: JsonObject, *, translation: str, pass_id: str,
                    model: str, settings: JsonObject) -> JsonObject:
    validate_sample(sample)
    require(translation in ("english", "gloss") and translation in sample["tracks"], "request.translation")
    string(pass_id, "request.pass_id")
    string(model, "request.model")
    fields(settings, set(), {"temperature", "max_tokens", "seed", "reasoning"}, "request.settings")
    prompt = Path(__file__).with_name("prompts").joinpath("annotate-v1.txt").read_text(encoding="utf-8")
    contract = {
        "sample_revision": sample["revision"], "translation": translation,
        "native_expressions": [{"id": "n0", "kind": "dialogue|annotation",
                                "spans": [{"cue_id": "original cue ID", "start": 0, "end": 1}],
                                "reading": "optional", "romaji": "optional"}],
        "target_expressions": [{"id": "t0", "kind": "dialogue|annotation",
                                "spans": [{"cue_id": "original cue ID", "start": 0, "end": 1}]}],
        "associations": [{"id": "a0", "native": ["n0"], "target": ["t0"],
                          "relation": "meaning|grammar|idiom", "explanation": "concise evidence",
                          "certainty": "certain|uncertain"}],
        "dispositions": [{"side": "native|target", "expressions": ["expression ID"],
                          "reason": "omitted|added|non_dialogue|unresolved"}], "notes": ""}
    data = {"sample_revision": sample["revision"], "language": sample["language"],
            "translation": translation, "output_contract": contract}
    for side, kind in (("native", "native"), ("target", translation)):
        track = sample["tracks"][kind]
        selected, context = set(track["selected_cue_ids"]), set(track["context_cue_ids"])
        data[side] = [dict(id=c["id"], text=c["text"], role="selected" if c["id"] in selected else "context")
                      for c in track["cues"] if c["id"] in selected | context]
    return seal({"format": "learnsubs-quality-request", "version": 1,
                 "sample_revision": sample["revision"], "translation": translation,
                 "eligibility": sample["eligibility"]["status"], "pass_id": pass_id, "model": model,
                 "settings": settings, "prompt_version": 1,
                 "prompt_digest": hashlib.sha256(prompt.encode()).hexdigest(), "output_contract": contract,
                 "messages": [{"role": "system", "content": prompt},
                              {"role": "user", "content": json.dumps(data, ensure_ascii=False, sort_keys=True)}]})


def import_answer(root: Path, request: JsonObject, response: JsonObject, *, author: JsonObject) -> Path:
    envelope(request, "request")
    sample = load_sample(root, request["sample_revision"])
    write_artifact(root, "requests", request)
    try:
        fields(response, ANSWER_FIELDS, {"request_digest"}, "answer")
        require(response.get("request_digest", request["digest"]) == request["digest"], "answer.request_digest", "wrong request")
        require(response["translation"] == request["translation"], "answer.translation", "wrong translation")
        result = seal({**response, "format": "learnsubs-quality-annotation", "version": 1,
                       "request_digest": request["digest"], "author": author})
        validate_annotation(result, sample)
    except (ValueError, TypeError, KeyError) as exc:
        failure = {"format": "learnsubs-quality-failure", "version": 1,
                   "request_digest": request["digest"], "sample_revision": sample["revision"],
                   "translation": request["translation"], "author": author, "response": response,
                   "error": str(exc)}
        path = write_artifact(root, "failures", failure)
        raise ValueError(f"Answer rejected: {exc}. Failure retained at {path}") from exc
    return write_artifact(root, "annotations", result)
