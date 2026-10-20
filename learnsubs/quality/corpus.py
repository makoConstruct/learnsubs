"""Lossless subtitle intake; original media is referenced, never transcoded."""
import hashlib
import json
import re
from pathlib import Path

import pysubs2

from .schema import (JsonObject, artifact_path, fields, load_json, require, seal,
                     validate_sample, write_artifact, write_bytes)


def _stamp(path):
    stat = Path(path).stat()
    return stat.st_dev, stat.st_ino, stat.st_size, stat.st_mtime_ns, stat.st_ctime_ns


def _fingerprint(path):
    before = _stamp(path)
    digest = hashlib.sha256()
    with Path(path).open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(chunk)
    require(before == _stamp(path), "input", "file changed while hashing")
    return digest.hexdigest(), before


def _track(config, scene):
    fields(config, {"path", "offset_seconds"}, {"provenance", "boundary_choices", "stream", "generation", "encoding"}, "track config")
    path = Path(config["path"]).resolve()
    sha, stamp = _fingerprint(path)
    raw_bytes = path.read_bytes()
    require(hashlib.sha256(raw_bytes).hexdigest() == sha, "input", "subtitles changed while reading")
    subtitle_text = raw_bytes.decode(config.get("encoding", "utf-8-sig"))
    parsed = pysubs2.SSAFile.from_string(subtitle_text)
    parser_name = f"pysubs2/{pysubs2.__version__}:event.plaintext"
    if parsed.format == "srt":
        times = re.findall(r"(?m)^\s*(-?\d+:\d{2}:\d{2}[,.]\d{1,3})\s*-->\s*(-?\d+:\d{2}:\d{2}[,.]\d{1,3})", subtitle_text)
        if any(stamp.startswith("-") for pair in times for stamp in pair):
            require(len(times) == len(parsed), "track.timestamps", "cannot safely recover signed SRT times")
            def milliseconds(stamp):
                hours, minutes, seconds, fraction = re.split(r"[:,.]", stamp.lstrip("-"))
                value = ((int(hours) * 60 + int(minutes)) * 60 + int(seconds)) * 1000 + int(fraction.ljust(3, "0"))
                return -value if stamp.startswith("-") else value
            for event, (start, end) in zip(parsed, times):
                event.start, event.end = milliseconds(start), milliseconds(end)
            parser_name += "+signed-srt-v1"
    cues, selected, context = [], [], []
    choices = config.get("boundary_choices", {})
    require(isinstance(choices, dict), "track.boundary_choices")
    used_choices = set()
    for i, event in enumerate(parsed):
        cue = {"id": str(i), "start_ms": event.start, "end_ms": event.end, "raw": event.text, "text": event.plaintext}
        cues.append(cue)
        start, end = event.start / 1000 + config["offset_seconds"], event.end / 1000 + config["offset_seconds"]
        if end <= scene["context_start"] or start >= scene["context_end"]:
            continue
        overlaps = end > scene["start"] and start < scene["end"]
        boundary = overlaps and (start < scene["start"] or end > scene["end"])
        if boundary:
            choice = choices.get(str(i))
            require(choice in ("include", "context"), f"track.boundary.{i}", "choose include or context for entire cue")
            used_choices.add(str(i))
            overlaps = choice == "include"
        (selected if overlaps else context).append(str(i))
    require(set(choices) == used_choices, "track.boundary_choices", "choice does not refer to a boundary cue")
    track = {"sha256": sha, "provenance": config.get("provenance", "provided"),
             "offset_seconds": config["offset_seconds"], "parser": parser_name,
             "selected_cue_ids": selected, "context_cue_ids": context, "cues": cues}
    for key in ("stream", "generation"):
        if key in config:
            track[key] = config[key]
    return track, path, stamp, raw_bytes


def import_sample(root: Path, config: JsonObject) -> Path:
    fields(config, {"sample_id", "media_path", "audio_stream", "clip_origin_seconds", "language", "split", "scene", "tracks"},
           {"media_identity", "cut"}, "config")
    fields(config["tracks"], {"native"}, {"english", "gloss"}, "config.tracks")
    media_path = Path(config["media_path"]).resolve()
    media_hash, stamp = _fingerprint(media_path)
    inputs = [(media_path, stamp)]
    originals, tracks, local_paths = [], {}, {"media": str(media_path)}
    for name, track_config in config["tracks"].items():
        track, path, track_stamp, raw = _track(track_config, config["scene"])
        tracks[name] = track
        inputs.append((path, track_stamp))
        originals.append((track["sha256"], raw))
        local_paths[name] = str(path)
    media = {"sha256": media_hash, "audio_stream": config["audio_stream"], "clip_origin_seconds": config["clip_origin_seconds"]}
    for key, source in (("identity", "media_identity"), ("cut", "cut")):
        if source in config:
            media[key] = config[source]
    sample = seal({"format": "learnsubs-quality-sample", "version": 1, "sample_id": config["sample_id"],
                   "media": media, "scene": config["scene"], "split": config["split"], "language": config["language"],
                   "tracks": tracks, "eligibility": {"status": "unreviewed", "reviewer": "", "note": ""}})
    validate_sample(sample)
    require(bool(tracks["native"]["selected_cue_ids"]), "sample.native", "no selected native cues")
    for path, before in inputs:
        require(before == _stamp(path), "input", f"file changed during import: {path.name}")
    # An immutable family assignment also makes simultaneous conflicting imports fail.
    family = hashlib.sha256(sample["scene"]["family"].encode()).hexdigest()
    family_path = Path(root) / "families" / family
    if family_path.exists():
        require(family_path.read_text() == sample["split"], "sample.split", "scene family already assigned to another split")
    write_bytes(family_path, sample["split"].encode())
    for sha, raw in originals:
        write_bytes(Path(root) / "originals" / sha, raw)
    # Private path manifests can differ between machines while portable revisions stay identical.
    private = seal({"sample_revision": sample["revision"], "paths": local_paths})
    write_bytes(Path(root) / "local" / f"{private['digest']}.json",
                (json.dumps(private, ensure_ascii=False, indent=2) + "\n").encode())
    return write_artifact(root, "samples", sample)


def load_sample(root: Path, revision: str) -> JsonObject:
    sample = load_json(artifact_path(root, "samples", revision))
    validate_sample(sample)
    require(sample["revision"] == revision, "sample.revision", "file identity mismatch")
    return sample


def set_eligibility(root: Path, revision: str, *, verdict: str, reviewer: str, note: str) -> Path:
    sample = load_sample(root, revision)
    sample["parent_revision"] = revision
    sample["eligibility"] = {"status": verdict, "reviewer": reviewer, "note": note}
    sample = seal(sample)
    validate_sample(sample)
    return write_artifact(root, "samples", sample)
