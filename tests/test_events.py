"""The events the pipeline reports, as a file Convex is tested against too (web/convex/events-contract.spec.ts): a
change on one side the other can't read fails a test, not a job after its paid work.

events.json holds, for each of six fake jobs (the harness of test_pipeline.py, run as the pipeline runs a job, with a
real Reporter), the batches it sent, each the list of its events. EVENTS=write rewrites it.
"""
import json
import os
import unittest
from pathlib import Path
from unittest.mock import patch

from learnsubs.sealed import seal
from tests import test_pipeline

FILE = Path(__file__).parent / "events.json"
COMMIT = "0123456789abcdef0123456789abcdef01234567"  # as the deploy writes it (serve.built), which Convex stores on each layer
# How well a source's subtitles fit the audio (job.alignment_check), which Convex stores on the source: the fake jobs'
# few lines are too few to judge.
CHECK = {"fit": 0.9, "confidence": 0.6}


def written(made) -> str:
    """The file's text: an event to a line, in its batch."""
    event = lambda e: "   " + json.dumps(e, ensure_ascii=False)
    batch = lambda b: "  [\n" + ",\n".join(map(event, b)) + "\n  ]"
    return "{\n" + ",\n".join(f" {json.dumps(name)}: [\n" + ",\n".join(map(batch, batches)) + "\n ]"
                              for name, batches in made.items()) + "\n}\n"


class EventsTest(unittest.TestCase):
    produce = test_pipeline.PipelineTranslationsTest.produce

    def made(self):
        """{scenario: [batch, ...]}, the fake jobs' batches, from code a deploy has said the commit of, of subtitles
        judged to fit."""
        with patch("learnsubs.serve.built", return_value={"commit": COMMIT}), \
                patch("learnsubs.job.alignment_check", return_value=CHECK):
            return self.scenarios()

    def scenarios(self):
        lines = test_pipeline.lines
        made = {}
        # A new entry's subtitles and gloss: subtitles in trLanguage ("en"), a gloss in target.
        uploaded, _ = self.produce(english=True, target="de", wire=True)
        made["entry with subtitles"] = self.batches
        # Subtitles for two of the source's five lines: they cover 40% of its dialogue, and are skipped with a code.
        self.produce(english=True, target="de", source=lines("Bonjour", "Merci", "Au revoir", "Oui", "Non"),
                     translation=lines("Hello there", "Thanks"), wire=True)
        made["entry with skipped subtitles"] = self.batches
        # A gloss added to the source the first job stored.
        family = seal(json.loads(json.dumps(uploaded["source"])), "12" * 32)
        self.produce(english=False, kind="gloss", base="family-source", family=family, target="es", wire=True)
        made["added gloss"] = self.batches
        # A gloss in Chinese in Taiwan's words added to that source.
        self.produce(english=False, kind="gloss", base="family-source", family=family, target="zh", targetRegion="TW",
                     gloss_srt=lines("你好"), wire=True)
        made["added Taiwan gloss"] = self.batches
        # The only translation of a new entry fails, after its source was reported.
        self.produce(english=False, target="de", fails={"gloss": RuntimeError("no answer")}, wire=True)
        made["failed after the source"] = self.batches
        # A new entry without a gloss: its source alone.
        self.produce(english=False, gloss=False, wire=True)
        made["entry without a gloss"] = self.batches
        return made

    def test_the_file_is_what_the_pipeline_reports(self):
        made = self.made()
        if os.environ.get("EVENTS") == "write":
            FILE.write_text(written(made), encoding="utf-8")
        self.assertEqual(json.loads(FILE.read_text(encoding="utf-8")), made,
                         "tests/events.json is stale: EVENTS=write rewrites it, and Convex is tested against it")

    def test_the_scenarios_end_as_they_are_meant_to(self):
        """What each fake job did, so a harness change can't quietly make one of them another."""
        ends = {name: [[e["type"] for e in batch if e["type"] in ("source", "translation", "skipped", "done", "failed")]
                       for batch in batches] for name, batches in self.made().items()}
        ends = {name: [types for types in batches if types] for name, batches in ends.items()}
        self.assertEqual(ends, {
            "entry with subtitles": [["source"], ["translation"], ["translation"], ["done"]],
            "entry with skipped subtitles": [["source"], ["skipped"], ["translation"], ["done"]],
            "added gloss": [["translation"], ["done"]],
            "added Taiwan gloss": [["translation"], ["done"]],
            "failed after the source": [["source"], ["skipped"], ["failed"]],
            "entry without a gloss": [["source"], ["done"]]})

    def test_the_file_holds_no_temporary_paths_run_ids_or_times(self):
        text = FILE.read_text(encoding="utf-8")
        for leak in ("/tmp", "/var/folders", "tmp", "fixture", "\"run\"", "\"seq\"", "\"t\""):
            with self.subTest(leak=leak):
                self.assertNotIn(leak, text)


if __name__ == "__main__":
    unittest.main()
