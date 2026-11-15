"""What the job lets a local run change, offline: its paid answers kept across runs (job_caches with `paid`, and
transcribe.CACHE), files read and written at file:// URLs in place of signed ones, and (test_pipeline) its aligner."""
import contextlib
import hashlib
import io
import json
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

import httpx

from learnsubs import gloss, jev, job, readings, transcribe
from learnsubs.sealed import unseal

LANG = SimpleNamespace(code="fr", name="French", transcriber="m")
ANSWER = b'{"segments": [{"text": "Bonjour", "start": 0.5, "end": 1.0}], "words": [], "usage": {"cost": 0.01}}'


class TranscriptionCacheTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.posts = []
        posts = self.posts

        class Client:
            def __init__(self, **kwargs):
                pass

            def __enter__(self):
                return self

            def __exit__(self, *exc):
                return False

            def post(self, url, **kwargs):
                posts.append(kwargs["data"])
                return httpx.Response(200, content=ANSWER, request=httpx.Request("POST", url))

        def command(args, **kwargs):  # ffprobe's duration, or the clip ffmpeg cuts
            return SimpleNamespace(stdout="1" if args[0] == "ffprobe" else b"clip")

        for patcher in (patch.object(transcribe.httpx, "Client", Client), patch.object(transcribe.subprocess, "run", command),
                        patch.object(transcribe, "sound_chunks", return_value=([(0, 1)], [{"start": 0, "end": 1}])),
                        patch.object(transcribe, "bearer", return_value="offline")):
            self.enterContext(patcher)

    def transcribe(self, prompt=None):
        """What one job's transcription reports spent, in a directory of its own (its transcript.json is its own)."""
        d = Path(tempfile.mkdtemp(dir=self.root))
        spent = []
        with contextlib.redirect_stdout(io.StringIO()):
            transcribe.transcribe_section(d, LANG, prompt=prompt, spend=spent.append)
        return spent

    def test_the_same_clip_is_paid_for_once_and_its_answer_kept_as_it_came(self):
        with patch.object(transcribe, "CACHE", self.root / "paid"):
            self.assertEqual(self.transcribe(), [0.01])
            self.assertEqual(self.transcribe(), [0])
            self.assertEqual(len(self.posts), 1)
            key = hashlib.sha256(json.dumps(["m", "fr", ""]).encode() + b"clip").hexdigest()
            self.assertEqual((self.root / "paid" / f"{key}.json").read_bytes(), ANSWER)
            self.assertEqual(self.transcribe(prompt="Bonjour"), [0.01])  # another prompt is another question
            self.assertEqual(len(self.posts), 2)
            self.assertEqual(self.posts[1]["prompt"], "Bonjour")

    def test_without_a_cache_each_clip_is_asked_for(self):
        self.assertIsNone(transcribe.CACHE)
        self.assertEqual(self.transcribe() + self.transcribe(), [0.01, 0.01])
        self.assertEqual(len(self.posts), 2)
        self.assertEqual(len([p for p in self.root.rglob("*.json")]), 2)  # nothing kept beside the transcripts


class JobCachesTest(unittest.TestCase):
    MODULES = {"gloss": gloss, "jev": jev, "readings": readings, "transcribe": transcribe}

    def test_the_caches_go_under_paid_when_given_and_are_restored(self):
        before = {name: m.CACHE for name, m in self.MODULES.items()}
        with job.job_caches(Path("job"), Path("paid")):
            self.assertEqual({name: m.CACHE for name, m in self.MODULES.items()},
                             {name: Path("paid") / name for name in self.MODULES})
        self.assertEqual({name: m.CACHE for name, m in self.MODULES.items()}, before)

    def test_a_job_s_caches_are_in_its_directory(self):
        with job.job_caches(Path("job")):
            self.assertEqual({name: m.CACHE for name, m in self.MODULES.items()},
                             {name: Path("job/cache") / name for name in self.MODULES})
        self.assertIsNone(transcribe.CACHE)


class LocalFilesTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.d = Path(tmp.name)

    def test_a_file_url_is_copied_up_to_its_limit(self):
        (self.d / "in put").write_bytes(b"x" * 2000)
        url = (self.d / "in put").as_uri()
        with patch("httpx.stream", side_effect=AssertionError("no request")):
            job.fetch(url, self.d / "a", 2000)
            self.assertEqual((self.d / "a").read_bytes(), b"x" * 2000)
            with self.assertRaisesRegex(ValueError, "larger than"):
                job.fetch(url, self.d / "b", 1999)

    def test_a_layer_is_written_to_a_file_url(self):
        target = self.d / "objects" / "job" / "source"
        urls = lambda roles: {r: {"url": target.as_uri(), "key": f"stored/{r}"} for r in roles}
        with patch("httpx.put", side_effect=AssertionError("no request")):
            keys = job.upload_layers(SimpleNamespace(upload_urls=urls), "12" * 32, {"source": {"a": 1}})
        self.assertEqual(keys, {"source": "stored/source"})
        self.assertEqual(unseal(target.read_bytes(), "12" * 32), {"a": 1})


if __name__ == "__main__":
    unittest.main()
