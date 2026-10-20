"""Versioned records, codepoint spans and immutable artifact storage."""
import hashlib
import json
import math
import os
import re
import tempfile
from copy import deepcopy
from pathlib import Path
from typing import Any

JsonObject = dict[str, Any]
PREFIX = "learnsubs-quality-"


def require(condition, path, message="invalid value"):
    if not condition:
        raise ValueError(f"{path}: {message}")


def fields(value, required, optional=(), path="record"):
    require(isinstance(value, dict), path, "expected object")
    require(set(required) <= value.keys(), path, f"missing fields: {sorted(set(required) - value.keys())}")
    require(value.keys() <= set(required) | set(optional), path, "unexpected fields")


def string(value, path, *, empty=False):
    require(isinstance(value, str) and (empty or bool(value.strip())), path, "expected string")


def number(value, path):
    require(type(value) in (int, float) and math.isfinite(value), path, "expected finite number")


def integer(value, path):
    require(type(value) is int and value >= 0, path, "expected nonnegative integer")


def hash_string(value, path):
    require(isinstance(value, str) and re.fullmatch(r"[a-f0-9]{64}", value), path, "expected SHA-256")


def _finite(value):
    if isinstance(value, float):
        require(math.isfinite(value), "JSON", "non-finite number")
    elif isinstance(value, dict):
        for v in value.values():
            _finite(v)
    elif isinstance(value, list):
        for v in value:
            _finite(v)


def load_json(path: Path) -> JsonObject:
    def pairs(items):
        result = {}
        for key, value in items:
            require(key not in result, "JSON", f"duplicate key: {key}")
            result[key] = value
        return result
    value = json.loads(Path(path).read_text(encoding="utf-8"), object_pairs_hook=pairs)
    require(isinstance(value, dict), "JSON", "expected object")
    _finite(value)
    return value


def digest(value: JsonObject) -> str:
    content = {k: v for k, v in value.items() if k != "digest" and not (
        k == "revision" and value.get("format") == PREFIX + "sample")}
    return hashlib.sha256(json.dumps(content, ensure_ascii=False, sort_keys=True,
                                    separators=(",", ":"), allow_nan=False).encode()).hexdigest()


def seal(value: JsonObject) -> JsonObject:
    value = deepcopy(value)
    value["digest"] = digest(value)
    if value.get("format") == PREFIX + "sample":
        value["revision"] = value["digest"]
    return value


def envelope(value, kind):
    require(isinstance(value, dict), kind, "expected object")
    require(value.get("format") == PREFIX + kind and type(value.get("version")) is int
            and value["version"] == 1, kind, "unsupported format/version")
    require(value.get("digest") == digest(value), kind + ".digest", "content mismatch")


def artifact_path(root: Path, kind: str, identity: str) -> Path:
    require(kind in {"samples", "requests", "annotations", "failures", "reviews", "references", "reports", "comparisons"},
            "storage.kind")
    hash_string(identity, "storage.digest")
    root = Path(root).resolve()
    path = root / kind / f"{identity}.json"
    require(path.resolve().is_relative_to(root) and not path.is_symlink(), "storage.path", "unsafe destination")
    return path


def write_bytes(path: Path, content: bytes):
    """Publish complete bytes atomically; never replace an existing record."""
    path.parent.mkdir(parents=True, exist_ok=True)
    require(not path.is_symlink(), "storage.path", "symlink destination")
    fd, name = tempfile.mkstemp(prefix=".pending-", dir=path.parent)
    try:
        with os.fdopen(fd, "wb") as stream:
            stream.write(content)
            stream.flush()
            os.fsync(stream.fileno())
        try:
            os.link(name, path)
        except FileExistsError:
            require(path.read_bytes() == content, "storage", "existing artifact differs or is corrupt")
    finally:
        os.unlink(name)


def write_artifact(root: Path, kind: str, value: JsonObject) -> Path:
    value = seal(value)
    path = artifact_path(root, kind, value["digest"])
    write_bytes(path, (json.dumps(value, ensure_ascii=False, sort_keys=True, indent=2,
                                 allow_nan=False) + "\n").encode())
    return path


def validate_sample(sample: JsonObject) -> None:
    envelope(sample, "sample")
    fields(sample, {"format", "version", "digest", "revision", "sample_id", "media", "scene", "split",
                    "language", "tracks", "eligibility"}, {"parent_revision"}, "sample")
    require(sample["revision"] == sample["digest"], "sample.revision")
    if "parent_revision" in sample:
        hash_string(sample["parent_revision"], "sample.parent_revision")
    for key in ("sample_id", "language"):
        string(sample[key], f"sample.{key}")
    require(sample["split"] in ("development", "heldout"), "sample.split")
    media = sample["media"]
    fields(media, {"sha256", "audio_stream", "clip_origin_seconds"}, {"identity", "cut"}, "sample.media")
    hash_string(media["sha256"], "sample.media.sha256")
    integer(media["audio_stream"], "sample.media.audio_stream")
    number(media["clip_origin_seconds"], "sample.media.clip_origin_seconds")
    require(media["clip_origin_seconds"] >= 0, "sample.media.clip_origin_seconds")
    scene = sample["scene"]
    fields(scene, {"start", "end", "context_start", "context_end", "family"}, path="sample.scene")
    string(scene["family"], "sample.scene.family")
    for key in ("start", "end", "context_start", "context_end"):
        number(scene[key], f"sample.scene.{key}")
    require(0 <= scene["context_start"] <= scene["start"] < scene["end"] <= scene["context_end"], "sample.scene")
    eligibility = sample["eligibility"]
    fields(eligibility, {"status", "reviewer", "note"}, path="sample.eligibility")
    require(eligibility["status"] in ("unreviewed", "accepted", "rejected"), "sample.eligibility.status")
    string(eligibility["reviewer"], "sample.eligibility.reviewer", empty=eligibility["status"] == "unreviewed")
    string(eligibility["note"], "sample.eligibility.note", empty=True)
    tracks = sample["tracks"]
    fields(tracks, {"native"}, {"english", "gloss"}, "sample.tracks")
    for kind, track in tracks.items():
        p = f"sample.tracks.{kind}"
        fields(track, {"sha256", "provenance", "offset_seconds", "parser", "selected_cue_ids", "context_cue_ids", "cues"},
               {"stream", "generation"}, p)
        hash_string(track["sha256"], p + ".sha256")
        require(track["provenance"] in ("provided", "generated", "unknown"), p + ".provenance")
        number(track["offset_seconds"], p + ".offset_seconds")
        string(track["parser"], p + ".parser")
        require(isinstance(track["cues"], list), p + ".cues")
        ids = set()
        for cue in track["cues"]:
            fields(cue, {"id", "start_ms", "end_ms", "raw", "text"}, path=p + ".cue")
            string(cue["id"], p + ".cue.id")
            require(cue["id"] not in ids, p + ".cue.id", "duplicate ID")
            ids.add(cue["id"])
            for key in ("start_ms", "end_ms"):
                number(cue[key], p + ".cue." + key)
            require(cue["end_ms"] >= cue["start_ms"], p + ".cue.times")
            for key in ("text", "raw"):
                string(cue[key], p + ".cue." + key, empty=True)
        for key in ("selected_cue_ids", "context_cue_ids"):
            values = track[key]
            require(isinstance(values, list) and all(isinstance(v, str) for v in values), p + "." + key)
            require(len(values) == len(set(values)) and set(values) <= ids, p + "." + key)
        require(not set(track["selected_cue_ids"]) & set(track["context_cue_ids"]), p, "scene/context overlap")


def span_points(track: JsonObject, spans: list[JsonObject]) -> tuple:
    require(isinstance(spans, list) and bool(spans), "spans", "expected nonempty list")
    cues = {c["id"]: c for c in track["cues"]}
    order = {key: i for i, key in enumerate(cues)}
    previous = (-1, -1)
    points = []
    for span in spans:
        fields(span, {"cue_id", "start", "end"}, path="span")
        string(span["cue_id"], "span.cue_id")
        require(span["cue_id"] in cues, "span.cue_id", "unknown cue")
        a, b = span["start"], span["end"]
        integer(a, "span.start")
        integer(b, "span.end")
        key = span["cue_id"]
        require(a < b <= len(cues[key]["text"]), "span", "out of range")
        require((order[key], a) >= previous, "span", "unordered or overlapping spans")
        previous = (order[key], b)
        points.extend((key, i) for i in range(a, b))
    return tuple(points)


def span_text(track: JsonObject, spans: list[JsonObject]) -> str:
    cues = {c["id"]: c["text"] for c in track["cues"]}
    return "".join(cues[c][i] for c, i in span_points(track, spans))


def validate_annotation(annotation: JsonObject, sample: JsonObject) -> None:
    validate_sample(sample)
    envelope(annotation, "annotation")
    fields(annotation, {"format", "version", "digest", "sample_revision", "translation", "request_digest", "author",
                        "native_expressions", "target_expressions", "associations", "dispositions", "notes"}, path="annotation")
    require(annotation["sample_revision"] == sample["revision"], "annotation.sample_revision", "wrong sample")
    translation = annotation["translation"]
    require(translation in ("english", "gloss") and translation in sample["tracks"], "annotation.translation")
    hash_string(annotation["request_digest"], "annotation.request_digest")
    author = annotation["author"]
    fields(author, {"type", "identity"}, {"model", "provider", "settings", "usage"}, "annotation.author")
    require(author["type"] in ("manual", "model"), "annotation.author.type")
    string(author["identity"], "annotation.author.identity")
    string(annotation["notes"], "annotation.notes", empty=True)
    expressions = {}
    for side, kind in (("native", "native"), ("target", translation)):
        track = sample["tracks"][kind]
        selected = set(track["selected_cue_ids"])
        needed = {(c["id"], i) for c in track["cues"] if c["id"] in selected
                  for i, ch in enumerate(c["text"]) if not ch.isspace()}
        seen, ids = set(), {}
        exprs = annotation[side + "_expressions"]
        require(isinstance(exprs, list), side + "_expressions")
        for expr in exprs:
            fields(expr, {"id", "kind", "spans"}, {"reading", "romaji"}, side + ".expression")
            string(expr["id"], side + ".expression.id")
            require(expr["id"] not in ids, side + ".expression.id", "duplicate ID")
            require(expr["kind"] in ("dialogue", "annotation"), side + ".expression.kind")
            for key in ("reading", "romaji"):
                if key in expr:
                    string(expr[key], side + ".expression." + key, empty=True)
            points = set(span_points(track, expr["spans"]))
            require(all(c in selected for c, _ in points), side + ".spans", "outside selected scene")
            require(not points & seen, side + ".spans", "overlapping expression partition")
            seen |= points
            ids[expr["id"]] = expr
        require(needed <= seen, side + ".expressions", "incomplete text coverage")
        expressions[side] = ids
    linked = {side: set() for side in expressions}
    require(isinstance(annotation["associations"], list), "associations")
    association_ids = set()
    for link in annotation["associations"]:
        fields(link, {"id", "native", "target", "relation", "explanation", "certainty"}, path="association")
        string(link["id"], "association.id")
        require(link["id"] not in association_ids, "association.id", "duplicate ID")
        association_ids.add(link["id"])
        require(link["relation"] in ("meaning", "grammar", "idiom"), "association.relation")
        require(link["certainty"] in ("certain", "uncertain"), "association.certainty")
        string(link["explanation"], "association.explanation")
        for side in expressions:
            ids = link[side]
            require(isinstance(ids, list) and ids and all(isinstance(i, str) for i in ids), "association." + side)
            require(len(set(ids)) == len(ids) and set(ids) <= expressions[side].keys(), "association." + side, "unknown/duplicate expression")
            require(all(expressions[side][i]["kind"] == "dialogue" for i in ids), "association", "non-dialogue expression")
            linked[side].update(ids)
    disposed = {side: set() for side in expressions}
    require(isinstance(annotation["dispositions"], list), "dispositions")
    for disposition in annotation["dispositions"]:
        fields(disposition, {"side", "expressions", "reason"}, path="disposition")
        side, reason, ids = disposition["side"], disposition["reason"], disposition["expressions"]
        require(side in expressions, "disposition.side")
        require(reason in ({"omitted", "non_dialogue", "unresolved"} if side == "native" else
                           {"added", "non_dialogue", "unresolved"}), "disposition.reason")
        require(isinstance(ids, list) and ids and all(isinstance(i, str) for i in ids), "disposition.expressions")
        require(len(set(ids)) == len(ids) and set(ids) <= expressions[side].keys(), "disposition.expressions")
        require(not set(ids) & (linked[side] | disposed[side]), "disposition", "conflicting disposition/link")
        require(all((expressions[side][i]["kind"] == "annotation") == (reason == "non_dialogue") for i in ids),
                "disposition.reason", "expression kind mismatch")
        disposed[side].update(ids)
    for side in expressions:
        require(linked[side] | disposed[side] == expressions[side].keys(), side, "missing association/disposition")
