"""Auditable adjudication and portable frozen reference releases."""
from pathlib import Path

from .corpus import load_sample
from .schema import (JsonObject, envelope, fields, require, seal, span_points, string,
                     validate_annotation, validate_sample, write_artifact)


def expression_points(annotation, sample, side):
    track = sample["tracks"]["native" if side == "native" else annotation["translation"]]
    text = {c["id"]: c["text"] for c in track["cues"]}
    return {expr["id"]: frozenset((c, i) for c, i in span_points(track, expr["spans"]) if not text[c][i].isspace())
            for expr in annotation[side + "_expressions"]}


def semantic_sets(annotation, sample):
    points = {side: expression_points(annotation, sample, side) for side in ("native", "target")}
    relations = set()
    for link in annotation["associations"]:
        ends = [tuple(sorted(set().union(*(points[side][i] for i in link[side])))) for side in points]
        relations.add((link["relation"], *ends))
    dispositions = {(d["side"], c, i, d["reason"]) for d in annotation["dispositions"]
                    for expr in d["expressions"] for c, i in points[d["side"]][expr]}
    return relations, dispositions


def _readings(annotation, sample):
    points = expression_points(annotation, sample, "native")
    return {(tuple(sorted(points[e["id"]])), e.get("reading", ""), e.get("romaji", ""))
            for e in annotation["native_expressions"] if e.get("reading") or e.get("romaji")}


def compare_annotations(left: JsonObject, right: JsonObject, sample: JsonObject) -> JsonObject:
    for candidate in (left, right):
        validate_annotation(candidate, sample)
    require(left["translation"] == right["translation"], "comparison.translation")
    lr, ld = semantic_sets(left, sample)
    rr, rd = semantic_sets(right, sample)
    left_read, right_read = _readings(left, sample), _readings(right, sample)
    return seal({"format": "learnsubs-quality-comparison", "version": 1,
                 "sample_revision": sample["revision"], "translation": left["translation"],
                 "left": left["digest"], "right": right["digest"],
                 "equal": lr == rr and ld == rd and left_read == right_read,
                 "relations_left_only": sorted(lr - rr), "relations_right_only": sorted(rr - lr),
                 "dispositions_left_only": sorted(ld - rd), "dispositions_right_only": sorted(rd - ld),
                 "readings_left_only": sorted(left_read - right_read), "readings_right_only": sorted(right_read - left_read)})


def unresolved_points(decision, sample, translation):
    result = {"native": set(), "target": set()}
    require(isinstance(decision["unresolved"], list), "decision.unresolved")
    for region in decision["unresolved"]:
        fields(region, {"side", "spans", "note"}, path="decision.unresolved.region")
        require(region["side"] in result, "decision.unresolved.side")
        string(region["note"], "decision.unresolved.note")
        track = sample["tracks"]["native" if region["side"] == "native" else translation]
        points = span_points(track, region["spans"])
        require(all(c in track["selected_cue_ids"] for c, _ in points), "decision.unresolved.spans")
        result[region["side"]].update(points)
    return result


def _review(sample, candidates, decision):
    validate_sample(sample)
    require(isinstance(candidates, list) and candidates, "review.candidates", "at least one candidate required")
    fields(decision, {"reviewer", "mode", "annotation", "alternatives", "unresolved", "note"}, path="decision")
    fields(decision["reviewer"], {"type", "identity"}, path="decision.reviewer")
    require(decision["reviewer"]["type"] in ("human", "model"), "decision.reviewer.type")
    string(decision["reviewer"]["identity"], "decision.reviewer.identity")
    string(decision["note"], "decision.note")
    require(decision["mode"] in ("agreement", "adjudication"), "decision.mode")
    require(isinstance(decision["alternatives"], list), "decision.alternatives")
    final = decision["annotation"]
    for a in candidates + [final] + decision["alternatives"]:
        validate_annotation(a, sample)
        require(a["translation"] == final["translation"], "review.translation")
    require(len({c["digest"] for c in candidates}) == len(candidates), "review.candidates", "duplicate candidates")
    unresolved = unresolved_points(decision, sample, final["translation"])
    for a in [final] + decision["alternatives"]:
        points = {side: expression_points(a, sample, side) for side in ("native", "target")}
        needed = {side: set() for side in points}
        for link in a["associations"]:
            if link["certainty"] == "uncertain":
                for side in points:
                    needed[side].update(set().union(*(points[side][i] for i in link[side])))
        for d in a["dispositions"]:
            if d["reason"] == "unresolved":
                needed[d["side"]].update(set().union(*(points[d["side"]][i] for i in d["expressions"])))
        for side in points:
            require(needed[side] <= unresolved[side], "decision.unresolved", "must account for all remaining uncertainty")
    if decision["mode"] == "agreement":
        require(len({c["request_digest"] for c in candidates}) >= 2, "review.agreement", "needs independent request identities")
        require(all(compare_annotations(final, c, sample)["equal"] for c in candidates), "review.agreement", "maps differ; adjudication required")
    tier = "human_reviewed" if decision["reviewer"]["type"] == "human" else (
        "model_agreement" if decision["mode"] == "agreement" else "model_adjudicated")
    return seal({"format": "learnsubs-quality-review", "version": 1, "sample_revision": sample["revision"],
                 "translation": final["translation"], "candidates": candidates, "decision": decision,
                 "tier": tier, "status": "partial" if any(unresolved.values()) else "accepted"})


def validate_review(review, sample):
    envelope(review, "review")
    require(_review(sample, review["candidates"], review["decision"])["digest"] == review["digest"],
            "review", "stale or forged review metadata")


def record_review(root: Path, sample: JsonObject, candidates: list[JsonObject], decision: JsonObject) -> Path:
    review = _review(sample, candidates, decision)
    write_artifact(root, "samples", sample)
    for a in candidates + [decision["annotation"]] + decision["alternatives"]:
        write_artifact(root, "annotations", a)
    return write_artifact(root, "reviews", review)


def validate_reference(reference):
    envelope(reference, "reference")
    fields(reference, {"format", "version", "digest", "label", "entries"}, path="reference")
    string(reference["label"], "reference.label")
    require(isinstance(reference["entries"], list) and reference["entries"], "reference.entries")
    seen, families = set(), {}
    for entry in reference["entries"]:
        fields(entry, {"sample", "review"}, path="reference.entry")
        sample, review = entry["sample"], entry["review"]
        validate_sample(sample)
        validate_review(review, sample)
        require(sample["eligibility"]["status"] == "accepted", "reference.eligibility", "sample must be checked first")
        key = sample["revision"], review["translation"]
        require(key not in seen, "reference.entries", "duplicate sample/translation")
        seen.add(key)
        family = sample["scene"]["family"]
        require(families.get(family, sample["split"]) == sample["split"], "reference.split", "scene-family leakage")
        families[family] = sample["split"]


def freeze_reference(root: Path, reviews: list[JsonObject], *, label: str) -> Path:
    entries = [{"sample": load_sample(root, review["sample_revision"]), "review": review} for review in reviews]
    entries.sort(key=lambda e: (e["sample"]["revision"], e["review"]["translation"]))
    reference = seal({"format": "learnsubs-quality-reference", "version": 1, "label": label, "entries": entries})
    validate_reference(reference)
    return write_artifact(root, "references", reference)
