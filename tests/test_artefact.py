"""A job's debug artefact (learnsubs/artefact.py) and its recording and storing by job.run (job.recorded)."""
import json
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

from learnsubs import artefact, job, trace
from learnsubs.report import Refused
from learnsubs.sealed import unseal

KEY = "ab" * 32
JOB = {"kind": "entry", "formatVersion": 5, "job_id": "j1", "lang": "ja", "target": "en", "key": KEY,
       "callback": "https://site.test/pipeline",
       "inputs": {"audio": "https://r2.test/a?sig=1", "tr_subs": "https://r2.test/t?sig=2"}}


class Dir(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.d = Path(tmp.name)


class ArtefactTest(Dir):
    def test_the_text_files_come_back_as_they_were_and_nothing_else_is_kept(self):
        d = self.d / "job"
        (d / "translations" / "gloss-en").mkdir(parents=True)
        (d / "cache" / "gloss").mkdir(parents=True)
        (d / "src.srt").write_text("1\n00:00:01,000 --> 00:00:02,000\nこんにちは\n", encoding="utf-8")
        (d / "trace.jsonl").write_text('{"kind":"stage"}\n')
        (d / "translations" / "gloss-en" / "units.json").write_text('{"units":[]}')
        (d / "translations" / "gloss-en" / "units_merged.json").write_text('{"units":[]}')
        (d / "cache" / "gloss" / "answer.json").write_text("{}")
        (d / "audio").write_bytes(b"\x00\x01")
        (d / "src_mono16k.wav").write_bytes(b"RIFF")
        (d / "bad.json").write_bytes(b"\xff\xfe")
        a = json.loads(json.dumps(artefact.pack(d, JOB, {"pair": "overlap-2"})))
        self.assertEqual(sorted(a["files"]), ["src.srt", "trace.jsonl", "translations/gloss-en/units.json"])
        self.assertEqual(a["same"], {"translations/gloss-en/units_merged.json": "translations/gloss-en/units.json"})
        self.assertEqual(a["left_out"], ["bad.json"])
        self.assertEqual(a["engines"], {"pair": "overlap-2"})
        out = self.d / "out"
        self.assertEqual(artefact.unpack(a, out), sorted([*a["files"], *a["same"]]))
        for name in artefact.unpack(a, out):
            self.assertEqual((out / name).read_text(encoding="utf-8"), (d / name).read_text(encoding="utf-8"))

    def test_it_says_what_the_job_asked_without_its_key_callback_or_urls(self):
        said = json.dumps(artefact.pack(self.d, JOB))
        for secret in (KEY, "site.test", "r2.test", "sig="):
            self.assertNotIn(secret, said)
        self.assertEqual(artefact.spec(JOB), {"kind": "entry", "formatVersion": 5, "job_id": "j1", "lang": "ja",
                                              "target": "en", "inputs": {"audio": True, "tr_subs": True}})

    def test_a_file_too_large_is_left_out_and_named(self):
        (self.d / "a.json").write_text("x" * 10)
        (self.d / "b.json").write_text("y" * 10)
        with patch.object(artefact, "MAX_FILE", 5):
            self.assertEqual(artefact.pack(self.d, JOB)["left_out"], ["a.json", "b.json"])
        with patch.object(artefact, "MAX_TOTAL", 15):
            a = artefact.pack(self.d, JOB)
        self.assertEqual((list(a["files"]), a["left_out"]), (["a.json"], ["b.json"]))

    def test_unpack_refuses_another_version_and_a_path_outside(self):
        with self.assertRaisesRegex(ValueError, "version"):
            artefact.unpack({"version": 2, "files": {}}, self.d)
        for name in ("../x.json", "/tmp/x.json", "a/../../x.json", "."):
            with self.assertRaisesRegex(ValueError, "outside"):
                artefact.unpack({"version": 1, "files": {"ok.json": "{}", name: "{}"}, "same": {}}, self.d / "in")
        self.assertFalse((self.d / "in" / "ok.json").exists() or (self.d / "x.json").exists())


class RecordedTest(Dir):
    """job.recorded around a job's work: what is stored as it ends."""

    def setUp(self):
        super().setUp()
        self.enterContext(patch.object(job, "LOCAL_FILES", True))
        self.d.joinpath("job").mkdir()
        self.stored = self.d / "stored" / "debug.lse"
        self.asked = []

        def urls(roles):
            self.asked.append(roles)
            return {r: {"url": self.stored.as_uri(), "key": f"jobs/j1/{r}"} for r in roles}
        self.rep = SimpleNamespace(upload_urls=urls, record=None)

    def opened(self):
        return unseal(self.stored.read_bytes(), KEY)

    def test_a_job_that_ends_stores_its_trace_events_and_layers_under_its_key(self):
        d = self.d / "job"
        with job.recorded(JOB, self.rep, d):
            self.assertIsNotNone(self.rep.record)
            trace.note("stage", id="fetch", state="active")
            (d / "src.srt").write_text("1\n")
            job.upload_layers(SimpleNamespace(upload_urls=lambda roles: {
                r: {"url": (self.d / "stored" / f"{r}.lse").as_uri(), "key": r} for r in roles}), KEY, {"source": {"a": 1}})
        self.assertIsNone(self.rep.record)
        self.assertFalse(trace.active())
        self.assertEqual(self.asked, [["debug"]])
        a = self.opened()
        self.assertEqual(sorted(a["files"]), ["events.jsonl", "layers/source.json", "src.srt", "started.json", "trace.jsonl"])
        self.assertEqual(json.loads(a["files"]["layers/source.json"]), {"a": 1})
        self.assertEqual(json.loads(a["files"]["events.jsonl"].splitlines()[-1])["type"], "done")
        self.assertEqual(json.loads(a["files"]["trace.jsonl"])["id"], "fetch")
        self.assertIsInstance(json.loads(a["files"]["started.json"])["epoch_ms"], int)
        self.assertNotIn("key", a["job"])

    def test_a_job_that_fails_stores_why_and_fails_as_it_would_have(self):
        with self.assertRaisesRegex(Refused, "too long"):
            with job.recorded(JOB, self.rep, self.d / "job"):
                raise Refused("minutes", "too long")
        end = json.loads(self.opened()["files"]["events.jsonl"].splitlines()[-1])
        self.assertEqual({k: end[k] for k in ("type", "error", "code")},
                         {"type": "failed", "error": "Refused: too long", "code": "minutes"})

    def test_a_preempted_job_stores_nothing(self):
        with self.assertRaises(KeyboardInterrupt):
            with job.recorded(JOB, self.rep, self.d / "job"):
                raise KeyboardInterrupt
        self.assertEqual(self.asked, [])

    def test_an_artefact_that_cant_be_stored_changes_nothing_for_the_job(self):
        self.rep.upload_urls = lambda roles: {}  # a site that doesn't sign the role
        with job.recorded(JOB, self.rep, self.d / "job"):
            pass
        self.rep.upload_urls = lambda roles: 1 / 0
        with self.assertRaisesRegex(ValueError, "the job's own"):
            with job.recorded(JOB, self.rep, self.d / "job"):
                raise ValueError("the job's own")
        self.assertFalse(self.stored.exists())


if __name__ == "__main__":
    unittest.main()


class FetchTest(Dir):
    """debug/fetch.py: a stored job's artefact as a run of the debugger's, without the site, node or ffmpeg."""

    def fetched(self, about: dict, packed: dict):
        from learnsubs.debug import bundle, fetch, inputs
        film = self.d / "film.mkv"
        film.write_bytes(b"film")
        asked = []

        def script(*args, env_file=None):
            asked.append(args)
            Path(args[2]).write_text(json.dumps({"job": about, "artefact": packed}), encoding="utf-8")
            return ""

        def extract(film, out, **kw):
            out.mkdir(parents=True, exist_ok=True)
            (out / "audio.wav").write_bytes(b"")
            asked.append(kw)
        with patch.object(fetch, "script", script), patch.object(inputs, "extract", extract), \
                patch.object(inputs, "probe", lambda film: {"duration_ms": 1000, "audio": [], "text": []}):
            run_dir, n = fetch.fetch(film, about["id"], self.d / "runs")
            again = fetch.fetch(film, about["id"], self.d / "runs")
        return run_dir, n, again, asked, bundle

    def test_a_job_becomes_a_run_named_by_its_id_with_a_sound_bundle(self):
        events = [{"type": "stage", "id": "transcribe", "state": "done", "at": 5},
                  {"type": "translation", "kind": "gloss", "key": "learnsubs/jobs/J1/gloss.lse", "language": "en",
                   "commit": "ab" * 20 + "-dirty", "at": 9},
                  {"type": "done", "at": 10}]
        packed = {"version": 1, "job": artefact.spec(JOB), "engines": {"pair": "overlap-2"}, "same": {}, "left_out": [],
                  "files": {"events.jsonl": "".join(json.dumps(e) + "\n" for e in events),
                            "started.json": json.dumps({"at": "2026-11-15T00:00:00.000+00:00", "epoch_ms": 1794700800000})}}
        about = {"id": "J1", "status": "done", "kind": "entry", "lang": "ja", "target": "en", "audioTrack": 2,
                 "sourceKind": "transcript"}
        run_dir, n, again, asked, bundle = self.fetched(about, packed)
        self.assertEqual((run_dir.name, n, again), ("job-j1", 1, (run_dir, 2)))  # fetched again: one more job
        self.assertEqual(asked[0][:2], ("J1", str((self.d / "film.mkv").resolve())))
        self.assertEqual([a for a in asked if isinstance(a, dict)],
                         [{"audio_track": 1, "src_subs": None, "tr_subs": None, "clip": None}])  # the second, extracted once
        self.assertEqual(bundle.validate(run_dir / "bundle.1"), [])
        m = bundle.load_json(run_dir / "bundle.1" / "manifest.json")
        self.assertEqual((m["state"], m["variants"], m["git"], m["engines"], m["options"]["lang"]),
                         ("done", ["transcript"], {"commit": "ab" * 20, "dirty": True}, {"pair": "overlap-2"}, "ja"))
        layer = next(s for s in m["stages"] if (s["id"], s["translation"]) == ("layer", "gloss"))
        self.assertEqual(layer["state"], "done")  # found by its kind: its key is where the site stored it
        self.assertNotIn("key", json.loads((run_dir / "job.1" / "transcript" / "job.json").read_text()))

    def test_the_variant_is_the_sources_kind_or_else_by_the_inputs(self):
        from learnsubs.debug.fetch import variant_of
        self.assertEqual(variant_of({"sourceKind": "subtitles"}, {}), "subtitles")
        self.assertEqual(variant_of({}, {"inputs": {"audio": True, "src_subs": True}}), "subtitles")
        self.assertEqual(variant_of({}, {"inputs": {"audio": True}}), "transcript")

    def test_what_the_script_refuses_is_said_and_nothing_is_made(self):
        from learnsubs.debug import fetch
        film = self.d / "film.mkv"
        film.write_bytes(b"film")

        def refuse(*args, env_file=None):
            raise fetch.FetchError("film.mkv isn't the file job J1 was made from")
        with patch.object(fetch, "script", refuse), self.assertRaisesRegex(fetch.FetchError, "isn't the file"):
            fetch.fetch(film, "J1", self.d / "runs")
        self.assertFalse((self.d / "runs").exists())
