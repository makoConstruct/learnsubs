"""Semantic comparison only: no timing or linguistic quality claims from proxies."""
from collections import Counter

from .review import expression_points, semantic_sets, unresolved_points, validate_reference
from .schema import JsonObject, require, seal, validate_annotation, validate_sample


def _score(correct, predicted, expected):
    return {"correct": correct, "predicted": predicted, "expected": expected,
            "precision": correct / predicted if predicted else None,
            "recall": correct / expected if expected else None,
            "f1": 2 * correct / (predicted + expected) if predicted + expected else None}


def _mask(relations, dispositions, excluded):
    masked, touching = set(), 0
    for relation, native, target in relations:
        if set(native) & excluded["native"] or set(target) & excluded["target"]:
            touching += 1
        n, t = tuple(p for p in native if p not in excluded["native"]), tuple(p for p in target if p not in excluded["target"])
        if n and t:
            masked.add((relation, n, t))
    return masked, {d for d in dispositions if (d[1], d[2]) not in excluded[d[0]] and d[3] != "unresolved"}, touching


def _pairs(relations):
    return {(kind, a, b) for kind, native, target in relations for a in native for b in target}


def _all_points(sample, translation):
    return {side: {(cue["id"], i) for cue in sample["tracks"][kind]["cues"]
                   if cue["id"] in sample["tracks"][kind]["selected_cue_ids"]
                   for i, ch in enumerate(cue["text"]) if not ch.isspace()}
            for side, kind in (("native", "native"), ("target", translation))}


def _repeat_errors(extra, gold, sample, translation):
    texts = [{c["id"]: c["text"] for c in sample["tracks"][kind]["cues"]} for kind in ("native", translation)]
    def spelled(link):
        return (link[0], *("".join(texts[k][c][i] for c, i in points) for k, points in enumerate(link[1:])))
    gold_text = {spelled(link) for link in gold}
    return sum(spelled(link) in gold_text for link in extra)


def _aggregate(scenes):
    out = _score(*(sum(s["metrics"][key] for s in scenes) for key in ("correct", "predicted", "expected")))
    resolved, possible = (sum(s[key] for s in scenes) for key in ("resolved_characters", "scorable_characters"))
    out.update(resolved_characters=resolved, scorable_characters=possible,
               coverage=resolved / possible if possible else None, statuses=dict(Counter(s["status"] for s in scenes)))
    out["dispositions"] = _score(*(sum(s["dispositions"][key] for s in scenes) for key in ("correct", "predicted", "expected")))
    return out


def evaluate(reference: JsonObject, predictions: dict[str, JsonObject | None], samples: dict[str, JsonObject]) -> JsonObject:
    validate_reference(reference)
    require(isinstance(predictions, dict) and isinstance(samples, dict), "evaluation.inputs")
    scenes, expected_keys = [], set()
    for entry in reference["entries"]:
        sample, review = entry["sample"], entry["review"]
        revision, translation = sample["revision"], review["translation"]
        require(revision in samples, "evaluation.samples", "missing frozen sample")
        validate_sample(samples[revision])
        require(samples[revision]["digest"] == sample["digest"], "evaluation.samples", "changed sample")
        key = f"{revision}:{translation}"
        expected_keys.add(key)
        prediction, error = predictions.get(key), None
        status = "missing" if key not in predictions else "empty" if prediction is None else "valid"
        if prediction is not None:
            try:
                if isinstance(prediction, dict) and prediction.get("format") == "learnsubs-quality-failure":
                    status, error = "failed", "annotation import failed"
                else:
                    validate_annotation(prediction, sample)
                    require(prediction["translation"] == translation, "prediction.translation")
            except (ValueError, TypeError, KeyError) as exc:
                status, error = "invalid", str(exc)
        usable = status == "valid"
        excluded = unresolved_points(review["decision"], sample, translation)
        pr, pd = semantic_sets(prediction, sample) if usable else (set(), set())
        pr, pd, touching = _mask(pr, pd, excluded)
        alternatives = [review["decision"]["annotation"]] + review["decision"]["alternatives"]
        options = []
        for gold in alternatives:
            gr, gd, _ = _mask(*semantic_sets(gold, sample), excluded)
            metrics, disposition_metrics = _score(len(pr & gr), len(pr), len(gr)), _score(len(pd & gd), len(pd), len(gd))
            options.append((metrics["f1"] or 0, disposition_metrics["f1"] or 0, gold["digest"], gr, gd, metrics, disposition_metrics))
        # Select one complete interpretation; never combine mutually exclusive alternatives.
        _, _, chosen, gr, gd, metrics, disposition_metrics = sorted(options, key=lambda o: (-o[0], -o[1], o[2]))[0]
        total = _all_points(sample, translation)
        scorable = sum(len(total[side] - excluded[side]) for side in total)
        resolved = {side: set() for side in total}
        if usable:
            points = {side: expression_points(prediction, sample, side) for side in total}
            for link in prediction["associations"]:
                if link["certainty"] == "certain":
                    for side in total:
                        resolved[side].update(set().union(*(points[side][i] for i in link[side])))
            for disposition in prediction["dispositions"]:
                if disposition["reason"] != "unresolved":
                    side = disposition["side"]
                    resolved[side].update(set().union(*(points[side][i] for i in disposition["expressions"])))
        pp, gp = _pairs(pr), _pairs(gr)
        scenes.append({"key": key, "sample_id": sample["sample_id"], "split": sample["split"],
                       "status": status, "error": error, "selected_reference": chosen, "review_tier": review["tier"],
                       "review_digest": review["digest"],
                       "prediction_digest": prediction.get("digest") if isinstance(prediction, dict) else None,
                       "metrics": metrics, "dispositions": disposition_metrics,
                       "by_relation": {kind: _score(len({r for r in pr & gr if r[0] == kind}),
                           len({r for r in pr if r[0] == kind}), len({r for r in gr if r[0] == kind}))
                           for kind in ("meaning", "grammar", "idiom")},
                       "scorable_characters": scorable,
                       "resolved_characters": sum(len(resolved[side] - excluded[side]) for side in total),
                       "excluded_characters": sum(len(total[side] & excluded[side]) for side in total),
                       "candidate_relations_touching_disputes": touching,
                       "partial_character_pair_iou": len(pp & gp) / len(pp | gp) if pp | gp else None,
                       "extra_relations": sorted(pr - gr), "missed_relations": sorted(gr - pr),
                       "extra_dispositions": sorted(pd - gd), "missed_dispositions": sorted(gd - pd),
                       "repeat_occurrence_errors": _repeat_errors(pr - gr, gr, sample, translation)})
    return seal({"format": "learnsubs-quality-evaluation", "version": 1, "reference_digest": reference["digest"],
                 "metric_version": 1, "scenes": scenes, "overall": _aggregate(scenes),
                 "splits": {split: _aggregate([s for s in scenes if s["split"] == split]) for split in ("development", "heldout")},
                 "unexpected_prediction_keys": sorted(set(predictions) - expected_keys),
                 "limitations": "Character-pair overlap and repeated-spelling errors are diagnostics, not linguistic quality scores. No timing/highlight evaluation."})
