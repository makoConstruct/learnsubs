import concurrent.futures
import json
import tempfile
import unittest
from pathlib import Path

from tests.quality_helpers import sample, annotation, changed
from learnsubs.quality.schema import (load_json, seal, span_text, validate_sample,
                                     validate_annotation, write_artifact)


class SchemaTest(unittest.TestCase):
    def test_exact_unicode_and_cross_cue_spans(self):
        track = {"cues": [{"id": "0", "text": "水😀"}, {"id": "1", "text": "e\u0301"}]}
        self.assertEqual(span_text(track, [{"cue_id": "0", "start": 1, "end": 2}]), "😀")
        self.assertEqual(span_text(track, [{"cue_id": "0", "start": 0, "end": 1},
                                         {"cue_id": "1", "start": 0, "end": 2}]), "水e\u0301")

    def test_complete_repeated_occurrences_and_many_to_many(self):
        s, a = sample(), annotation()
        validate_sample(s)
        validate_annotation(a, s)
        a = changed(a, lambda x: x["associations"].append({"id": "phrase", "native": ["n0", "n1"],
                    "target": ["t0", "t1"], "relation": "grammar", "explanation": "context", "certainty": "uncertain"}))
        validate_annotation(a, s)

    def test_invalid_annotation_boundaries_and_coverage(self):
        mutations = [
            lambda a: a["native_expressions"][0]["spans"][0].update(end=2),
            lambda a: a["native_expressions"][0]["spans"][0].update(start=False),
            lambda a: a["native_expressions"][1].update(id="n0"),
            lambda a: a["native_expressions"][1]["spans"][0].update(cue_id="0"),
            lambda a: a["native_expressions"].pop(),
            lambda a: a["native_expressions"][0].update(text="invented"),
            lambda a: a["associations"][0].update(native=["missing"]),
            lambda a: a["dispositions"].append({"side": "native", "expressions": ["n0"], "reason": "omitted"}),
            lambda a: a.update(version=2),
        ]
        for mutate in mutations:
            with self.subTest(mutate=mutate), self.assertRaises(ValueError):
                validate_annotation(changed(annotation(), mutate), sample())

    def test_digest_detects_stale_content(self):
        a = annotation()
        a["notes"] = "tampered"
        with self.assertRaisesRegex(ValueError, "digest"):
            validate_annotation(a, sample())

    def test_json_rejects_duplicate_keys_nonfinite_and_nonobjects(self):
        with tempfile.TemporaryDirectory() as d:
            p = Path(d) / "input.json"
            for text in ['{"x":1,"x":2}', '{"x":NaN}', '{"x":1e999}', '[]']:
                p.write_text(text)
                with self.subTest(text=text), self.assertRaises(ValueError):
                    load_json(p)

    def test_atomic_immutable_writes_and_corruption_refusal(self):
        with tempfile.TemporaryDirectory() as d:
            root = Path(d)
            with concurrent.futures.ThreadPoolExecutor() as pool:
                paths = list(pool.map(lambda _: write_artifact(root, "samples", sample()), range(8)))
            self.assertEqual(len(set(paths)), 1)
            self.assertEqual(load_json(paths[0])["revision"], sample()["revision"])
            paths[0].write_text('{}')
            with self.assertRaises(ValueError):
                write_artifact(root, "samples", sample())
            with self.assertRaises(ValueError):
                write_artifact(root, "../escape", sample())


if __name__ == "__main__":
    unittest.main()
