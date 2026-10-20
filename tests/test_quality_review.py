import tempfile
import unittest
from pathlib import Path

from tests.quality_helpers import sample, annotation, changed
from learnsubs.quality.review import compare_annotations, record_review, freeze_reference, validate_reference
from learnsubs.quality.schema import load_json, write_artifact, seal


def decision(a, **kwargs):
    return {"reviewer": {"type": "human", "identity": "test reviewer"}, "mode": "adjudication",
            "annotation": a, "alternatives": [], "unresolved": [], "note": "checked", **kwargs}


def frozen(root, a=None, **kwargs):
    s = sample()
    a = a or annotation(s)
    write_artifact(root, "samples", s)
    p = record_review(root, s, [a], decision(a, **kwargs))
    return load_json(freeze_reference(root, [load_json(p)], label="synthetic"))


class ReviewTest(unittest.TestCase):
    def test_exact_occurrences_and_segmentation_independence(self):
        s, a = sample(), annotation()
        swapped = changed(a, lambda x: [l.update(target=[f"t{1-i}"]) for i, l in enumerate(x["associations"])])
        self.assertFalse(compare_annotations(a, swapped, s)["equal"])
        split = changed(a, lambda x: x["target_expressions"].extend([]))
        split["target_expressions"][0]["spans"][0]["end"] = 2
        split["target_expressions"].append({"id": "rest", "kind": "dialogue", "spans": [{"cue_id": "0", "start": 2, "end": 5}]})
        split["associations"][0]["target"].append("rest")
        self.assertTrue(compare_annotations(a, seal(split), s)["equal"])

    def test_freeze_preserves_tiers_alternatives_and_hashes(self):
        with tempfile.TemporaryDirectory() as d:
            root = Path(d)
            a = annotation()
            ref = frozen(root, a, alternatives=[changed(a, lambda x: x.update(notes="acceptable variant"))])
            validate_reference(ref)
            self.assertEqual(ref["entries"][0]["review"]["tier"], "human_reviewed")
            self.assertEqual(len(ref["entries"][0]["review"]["decision"]["alternatives"]), 1)
            p = record_review(root, sample(), [a, changed(a, lambda x: x.update(request_digest="3" * 64))],
                              decision(a, mode="agreement", reviewer={"type": "model", "identity": "review model"}))
            self.assertEqual(load_json(p)["tier"], "model_agreement")
            stale = load_json(p)
            stale["tier"] = "human_reviewed"
            with self.assertRaises(ValueError):
                freeze_reference(root, [stale], label="forged")

    def test_unreviewed_stale_and_missing_uncertainty_are_rejected(self):
        with tempfile.TemporaryDirectory() as d:
            root, s = Path(d), sample()
            unknown = changed(s, lambda x: x["eligibility"].update(status="unreviewed"))
            a = annotation(unknown)
            write_artifact(root, "samples", unknown)
            review = load_json(record_review(root, unknown, [a], decision(a)))
            with self.assertRaisesRegex(ValueError, "eligibility"):
                freeze_reference(root, [review], label="bad")
            with self.assertRaises(ValueError):
                record_review(root, s, [a], decision(a))
            uncertain = changed(annotation(), lambda x: x["associations"][0].update(certainty="uncertain"))
            with self.assertRaisesRegex(ValueError, "unresolved"):
                record_review(root, s, [uncertain], decision(uncertain))
            unresolved = [{"side": "native", "spans": [{"cue_id": "0", "start": 0, "end": 1}], "note": "uncertain"},
                          {"side": "target", "spans": [{"cue_id": "0", "start": 0, "end": 5}], "note": "uncertain"}]
            ref = frozen(root, uncertain, unresolved=unresolved)
            self.assertEqual(ref["entries"][0]["review"]["status"], "partial")


if __name__ == "__main__":
    unittest.main()
