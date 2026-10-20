import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

from tests.test_quality_corpus import make_config
from tests.test_quality_requests import answer_body
from tests.test_quality_review import decision
from learnsubs.quality.schema import load_json, seal


class CliTest(unittest.TestCase):
    def test_complete_offline_reference_workflow(self):
        with tempfile.TemporaryDirectory() as d:
            folder, root = Path(d), Path(d) / "corpus"
            def put(name, value):
                p = folder / name
                p.write_text(json.dumps(value, ensure_ascii=False))
                return str(p)
            def run(*args, ok=True):
                env = {k: v for k, v in os.environ.items() if k != "OPENROUTER_API_KEY"}
                result = subprocess.run([sys.executable, "-m", "learnsubs.quality", "--root", str(root), *args],
                                        text=True, capture_output=True, env=env)
                self.assertEqual(result.returncode, 0 if ok else 1, result.stderr)
                return Path(result.stdout.strip()) if ok else result
            imported = run("import", "--config", put("config.json", make_config(d)))
            sample_path = run("eligibility", "--sample", load_json(imported)["revision"], "--verdict", "accepted",
                              "--reviewer", "synthetic tester", "--note", "synthetic only")
            sample = load_json(sample_path)
            requests = [run("request", "--sample", sample["revision"], "--translation", "english",
                            "--pass-id", str(i), "--model", "model-placeholder") for i in range(2)]
            def expressions(track, prefix):
                return [{"id": prefix + c["id"], "kind": "dialogue", "spans": [{"cue_id": c["id"], "start": 0, "end": len(c["text"])}],
                         **({"romaji": "mizu"} if prefix == "n" else {})} for c in track["cues"]]
            body = {"sample_revision": sample["revision"], "translation": "english",
                    "native_expressions": expressions(sample["tracks"]["native"], "n"),
                    "target_expressions": expressions(sample["tracks"]["english"], "t"),
                    "associations": [{"id": "all", "native": ["n0", "n1", "n2"], "target": ["t0"],
                                      "relation": "meaning", "certainty": "certain", "explanation": "<script>alert(1)</script>"}],
                    "dispositions": [], "notes": "synthetic plumbing test, not linguistic gold"}
            response = put("answer.json", body)
            author = put("author.json", {"type": "manual", "identity": "test"})
            answers = [run("answer", "--request", str(p), "--response", response, "--author", author) for p in requests]
            comp = run("compare", "--sample", sample["revision"], "--left", str(answers[0]), "--right", str(answers[1]))
            self.assertTrue(load_json(comp)["equal"])
            review_path = run("review", "--sample", sample["revision"], "--candidates", *map(str, answers),
                              "--decision", put("decision.json", decision(load_json(answers[0]))))
            ref = run("freeze", "--reviews", str(review_path), "--label", "synthetic")
            report = run("evaluate", "--reference", str(ref), "--predictions", put("predictions.json", {
                sample["revision"] + ":english": str(answers[0])}))
            self.assertEqual(load_json(report)["overall"]["f1"], 1)
            bad = folder / "bad.json"
            bad.write_text('{"broken":')
            error = run("answer", "--request", str(requests[0]), "--response", str(bad), "--author", author, ok=False)
            self.assertIn("retained", error.stderr)
            self.assertTrue(list((root / "failures").glob("*.json")))
            run("request", "--sample", "invalid", "--translation", "english", "--pass-id", "x", "--model", "x", ok=False)

    def test_private_destination_cannot_be_tracked(self):
        result = subprocess.run([sys.executable, "-m", "learnsubs.quality", "--root", "docs/private-samples", "import",
                                 "--config", "does-not-exist.json"], text=True, capture_output=True)
        self.assertEqual(result.returncode, 1)
        self.assertIn("gitignored", result.stderr)
        self.assertFalse(Path("docs/private-samples").exists())


if __name__ == "__main__":
    unittest.main()
