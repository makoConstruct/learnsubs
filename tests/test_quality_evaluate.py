import tempfile
import unittest
from pathlib import Path

from tests.quality_helpers import sample, annotation, changed
from tests.test_quality_review import frozen
from learnsubs.quality.evaluate import evaluate


class EvaluateTest(unittest.TestCase):
    def check(self, prediction, **review):
        with tempfile.TemporaryDirectory() as d:
            ref = frozen(Path(d), **review)
            predictions = {} if prediction == "missing" else {sample()["revision"] + ":english": prediction}
            return evaluate(ref, predictions, {sample()["revision"]: sample()})

    def test_missing_empty_invalid_and_abstaining_are_not_successes(self):
        missing = self.check("missing")
        self.assertEqual(missing["overall"]["recall"], 0)
        self.assertEqual(missing["overall"]["coverage"], 0)
        self.assertEqual(missing["scenes"][0]["status"], "missing")
        self.assertEqual(self.check(None)["scenes"][0]["status"], "empty")
        self.assertEqual(self.check({})["scenes"][0]["status"], "invalid")
        a = annotation()
        def abstain(x):
            x["associations"] = []
            x["dispositions"] = [{"side": side, "expressions": [f"{p}0", f"{p}1"], "reason": "unresolved"}
                                  for side, p in (("native", "n"), ("target", "t"))]
        report = self.check(changed(a, abstain))
        self.assertEqual(report["overall"]["coverage"], 0)
        self.assertEqual(report["overall"]["recall"], 0)

    def test_false_secondary_link_penalized_and_occurrences_distinct(self):
        a = annotation()
        extra = {**a["associations"][0], "id": "wrong", "target": ["t1"]}
        report = self.check(changed(a, lambda x: x["associations"].append(extra)))
        self.assertAlmostEqual(report["overall"]["precision"], 2/3)
        self.assertEqual(report["overall"]["recall"], 1)
        self.assertEqual(report["scenes"][0]["repeat_occurrence_errors"], 1)
        wrong = changed(a, lambda x: [l.update(target=[f"t{1-i}"]) for i, l in enumerate(x["associations"])])
        self.assertEqual(self.check(wrong)["overall"]["recall"], 0)

    def test_equivalent_segmentation_and_alternatives_not_union(self):
        a = annotation()
        def split(x):
            x["target_expressions"][0]["spans"][0]["end"] = 2
            x["target_expressions"].append({"id": "rest", "kind": "dialogue", "spans": [{"cue_id": "0", "start": 2, "end": 5}]})
            x["associations"][0]["target"].append("rest")
        self.assertEqual(self.check(changed(a, split))["overall"]["f1"], 1)
        alt = changed(a, lambda x: [l.update(relation="grammar") for l in x["associations"]])
        mixed = changed(a, lambda x: x["associations"][0].update(relation="grammar"))
        self.assertEqual(self.check(mixed, alternatives=[alt])["overall"]["f1"], .5)

    def test_all_disputed_reference_has_no_accuracy_claim(self):
        unresolved = [{"side": side, "spans": [{"cue_id": str(i), "start": 0, "end": end} for i in range(2)], "note": "disputed"}
                      for side, end in (("native", 1), ("target", 5))]
        report = self.check(annotation(), unresolved=unresolved)
        self.assertIsNone(report["overall"]["f1"])
        self.assertIsNone(report["overall"]["coverage"])
        self.assertEqual(report["scenes"][0]["excluded_characters"], 12)


if __name__ == "__main__":
    unittest.main()
