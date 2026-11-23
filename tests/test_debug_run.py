"""The debugger's runner (learnsubs/debug/run.py): the job's own steps on a run's inputs, a job directory for each
source variant of each run, kept with its events, trace and layers, and the paid answers carried to the next run."""
import asyncio
import contextlib
import hashlib
import importlib.util
import json
import os
import re
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

from learnsubs import credentials, job
from learnsubs.debug import bundle, hybrids, inputs, run
from learnsubs.report import Refused

from debug_stubs import HAS_FFMPEG, FakeAligner, make_film, make_run, no_http, quiet, srt, stubbed_providers

HAS_TORCH = importlib.util.find_spec("torch") is not None
OPTIONS = {"lang": "ja", "target": "en", "trLanguage": "en"}


def events(d: Path) -> list[dict]:
    return [json.loads(line) for line in (d / "events.jsonl").read_text().splitlines()]


def files(d: Path) -> dict:
    """Every file under d, by its path there, with its size and when it was written."""
    return {str(p.relative_to(d)): (p.stat().st_size, p.stat().st_mtime_ns) for p in sorted(d.rglob("*")) if p.is_file()}


class Temp(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)


class FileReporterTest(Temp):
    def test_events_are_appended_with_their_time_and_layers_written_at_file_urls(self):
        rep = run.FileReporter(self.root)
        rep.stage("align", "done", done=3, total=3)
        rep.spend("gloss", 0.002, generated=True)
        rep.spend("gloss", 0)
        rep.log("align", "ok")
        self.assertEqual(rep.published(), {"source": None, "translations": []})
        with patch.object(job, "LOCAL_FILES", True):
            keys = job.upload_layers(rep, run.KEY, {"source": {"format": "learnsub-source"}})
        self.assertEqual(keys, {"source": "source"})
        self.assertTrue((self.root / "layers" / "source.lse").exists())
        self.assertEqual([{k: v for k, v in e.items() if k != "at"} for e in events(self.root)], [
            {"type": "stage", "id": "align", "state": "done", "done": 3, "total": 3},
            {"type": "spend", "kind": "gloss", "usd": 0.002, "generated": True},
            {"type": "log", "stage": "align", "text": "ok", "kind": ""}])
        self.assertTrue(all(type(e["at"]) is int and e["at"] >= 0 for e in events(self.root)))


class RunWithoutFilmTest(Temp):
    """What the runner does around the job, with the job's steps replaced."""

    def setUp(self):
        super().setUp()
        self.run_dir = self.root / "film"
        (self.run_dir / "inputs").mkdir(parents=True)
        for name in ("audio.opus", "audio.wav", "src.subs"):
            (self.run_dir / "inputs" / name).write_bytes(b"")

    def test_a_failed_job_ends_its_events_as_report_job_reports_it_and_the_next_variant_runs(self):
        made = []

        def make_source(spec, rep, d, lang, *, aligner=None):
            made.append((d.name, job.LOCAL_FILES, aligner))
            raise Refused("subsMismatch", "these subtitles don't match the audio") if d.name == "subtitles" \
                else ValueError("no audio at file:///somewhere")

        aligner = FakeAligner()
        with patch.object(job, "make_source", make_source), quiet():
            out = run.run(self.run_dir, {**OPTIONS, "source": "both"}, aligner=aligner)
        self.assertEqual(out, self.run_dir.resolve() / "job.1")
        self.assertEqual(made, [("subtitles", True, aligner), ("transcript", True, aligner)])
        self.assertFalse(job.LOCAL_FILES)
        self.assertEqual({k: v for k, v in events(out / "subtitles")[-1].items() if k != "at"},
                         {"type": "failed", "error": "Refused: these subtitles don't match the audio",
                          "code": "subsMismatch"})
        self.assertEqual({k: v for k, v in events(out / "transcript")[-1].items() if k != "at"},
                         {"type": "failed", "error": "ValueError: no audio at <url>"})

    def test_what_fails_after_a_job_has_ended_is_a_warning_in_its_log_and_the_next_variant_runs(self):
        def unseal_layers(d):
            raise OSError(f"no room for {d.name}")

        with patch.object(job, "make_source", side_effect=ValueError("stop")), \
                patch.object(run, "unseal_layers", unseal_layers), quiet():
            out = run.run(self.run_dir, {**OPTIONS, "source": "both"}, aligner=FakeAligner())
        for variant in ("subtitles", "transcript"):
            self.assertEqual([{k: v for k, v in e.items() if k != "at"} for e in events(out / variant)], [
                {"type": "failed", "error": "ValueError: stop"},
                {"type": "log", "stage": "influence", "kind": "warn",
                 "text": f"the layers could not be unsealed: OSError: no room for {variant}"}])

    def test_what_fails_after_a_job_that_did_not_end_is_its_failure(self):
        with patch.object(job, "make_source", side_effect=KeyboardInterrupt), \
                patch.object(run, "unseal_layers", side_effect=OSError("no room")), quiet(), \
                self.assertRaises(KeyboardInterrupt):
            run.run(self.run_dir, {**OPTIONS, "source": "subtitles"}, aligner=FakeAligner())
        self.assertEqual([{k: v for k, v in e.items() if k != "at"} for e in events(self.run_dir / "job.1" / "subtitles")],
                         [{"type": "failed", "error": "OSError: no room"}])
        self.assertFalse(job.LOCAL_FILES)

    def test_each_variant_s_job_is_written_beside_it_with_its_inputs_as_file_urls(self):
        (self.run_dir / "inputs" / "tr.subs").write_bytes(b"")
        with patch.object(job, "make_source", side_effect=ValueError("stop")), quiet():
            out = run.run(self.run_dir, {**OPTIONS, "source": "both"}, aligner=FakeAligner())
        inputs_dir = self.run_dir.resolve() / "inputs"
        for variant in ("subtitles", "transcript"):
            spec = json.loads((out / variant / "job.json").read_text())
            sides = {"audio": "audio.opus", "tr_subs": "tr.subs"} | ({"src_subs": "src.subs"} if variant == "subtitles"
                                                                    else {})
            self.assertEqual(spec, {"kind": "entry", "formatVersion": job.FORMAT_VERSION, "key": "00" * 32,
                                    "job_id": f"film/job.1/{variant}", **OPTIONS,
                                    "inputs": {k: (inputs_dir / v).as_uri() for k, v in sides.items()}})
        started = {v: json.loads((out / v / "started.json").read_text()) for v in ("subtitles", "transcript")}
        self.assertLessEqual(started["subtitles"]["epoch_ms"], started["transcript"]["epoch_ms"])
        self.assertRegex(started["subtitles"]["at"], r"^\d{4}-\d\d-\d\dT")

    def test_a_gloss_s_region_is_the_job_s_and_a_run_without_one_asks_for_none(self):
        for options, region in (({"target": "zh", "targetRegion": "TW"}, {"targetRegion": "TW"}), ({}, {})):
            with self.subTest(options=options), quiet(), \
                    patch.object(job, "make_source", side_effect=ValueError("stop")):
                out = run.run(self.run_dir, {**OPTIONS, **options, "source": "transcript"})
                spec = json.loads((out / "transcript" / "job.json").read_text())
                self.assertEqual({k: spec[k] for k in ("target", "targetRegion") if k in spec},
                                 {"target": options.get("target", "en"), **region})

    def test_a_run_given_its_number_makes_that_job_and_never_one_already_there(self):
        with patch.object(job, "make_source", side_effect=ValueError("stop")), quiet():
            self.assertEqual(run.run(self.run_dir, {**OPTIONS, "source": "transcript"}, n=5),
                             self.run_dir.resolve() / "job.5")
            self.assertEqual(run.next_job(self.run_dir), 6)
            with self.assertRaises(FileExistsError):
                run.run(self.run_dir, {**OPTIONS, "source": "transcript"}, n=5)

    def test_only_an_offline_run_s_jobs_are_offline(self):
        seen = []

        def make_source(spec, rep, d, lang, *, aligner=None):
            seen.append(credentials.is_offline())
            raise ValueError("stop")

        with patch.object(job, "make_source", make_source), quiet():
            run.run(self.run_dir, {**OPTIONS, "source": "transcript"})
            run.run(self.run_dir, {**OPTIONS, "source": "transcript"}, offline=True)
        self.assertEqual(seen, [False, True])
        self.assertFalse(credentials.is_offline())

    def test_an_offline_run_aligns_on_this_machine_whatever_it_was_asked(self):
        asked = []
        align = SimpleNamespace(make_aligner=lambda lang, remote=True: asked.append(remote) or FakeAligner())
        with patch.dict(sys.modules, {"learnsubs.align": align}), \
                patch.object(job, "make_source", side_effect=ValueError("stop")), quiet():
            run.run(self.run_dir, {**OPTIONS, "source": "subtitles"}, local_align=False, offline=True)
        self.assertEqual(asked, [False])  # never the CTC app: that is a Modal call

    def test_a_transcript_the_aligner_times_is_aligned_on_this_machine_too(self):
        # Cantonese's (Lang.times "aligner"), with the run's emissions carried in; a Japanese transcript is not aligned
        for lang, made in (("yue", [False]), ("ja", [])):
            asked, given = [], []
            align = SimpleNamespace(make_aligner=lambda lang, remote=True: asked.append(remote) or FakeAligner())

            def make_source(spec, rep, d, lang, *, aligner=None):
                given.append(aligner is not None)
                raise ValueError("stop")

            with self.subTest(lang=lang), patch.dict(sys.modules, {"learnsubs.align": align}), \
                    patch.object(run, "carry_emissions") as carried, patch.object(job, "make_source", make_source), quiet():
                run.run(self.run_dir, {**OPTIONS, "lang": lang, "source": "transcript"})
                self.assertEqual((asked, given, carried.call_count), (made, [bool(made)], len(made)))

    def test_a_run_whose_inputs_are_missing_raises_before_anything_runs(self):
        (self.run_dir / "inputs" / "src.subs").unlink()
        with patch.object(job, "make_source") as make_source:
            for source in ("subtitles", "both"):
                with self.subTest(source=source), self.assertRaisesRegex(ValueError, "src.subs"):
                    run.run(self.run_dir, {**OPTIONS, "source": source}, aligner=FakeAligner())
            with self.assertRaisesRegex(ValueError, "--source=both"):
                run.run(self.run_dir, {**OPTIONS, "source": "transcript"}, hybrid="learnsubs.debug.hybrids:trivial")
            with self.assertRaisesRegex(hybrids.Unavailable, "module:function"):
                run.run(self.run_dir, {**OPTIONS, "source": "both"}, hybrid="transcript")
        make_source.assert_not_called()
        self.assertEqual(sorted(p.name for p in self.run_dir.iterdir()), ["inputs"])


class OfflineTest(Temp):
    """credentials.offline(): no paid module sends a request, each counts those it would have sent, and none needs a
    key. The modules' own code runs here, with no provider stubbed: any request that got past the switch would be an
    HTTP request, which no_http refuses and lists."""

    def setUp(self):
        super().setUp()
        stack = contextlib.ExitStack()
        self.addCleanup(stack.close)
        stack.enter_context(patch.dict(os.environ, {"OPENROUTER_API_KEY": "fake-key-that-must-not-be-used"}))
        stack.enter_context(job.job_caches(self.root / "job", self.root / "paid"))
        self.attempted = stack.enter_context(no_http())

    def test_requests_are_sent_as_ever_outside_an_offline_run(self):
        self.assertFalse(credentials.is_offline())
        credentials.sending("jev")  # nothing
        self.assertEqual(credentials.provider(), ("https://openrouter.ai/api/v1", "fake-key-that-must-not-be-used"))
        with self.assertRaisesRegex(AssertionError, "an HTTP request was attempted: POST https://openrouter.ai/"):
            asyncio.run(self.ask(["one"]))
        self.assertEqual(len(self.attempted), 1)

    async def ask(self, questions):
        from learnsubs.jev import Jev
        jev = Jev()
        try:
            return await asyncio.gather(*(jev.ask({"text": "x"}, {q: {"type": "noul", "instructions": q}})
                                          for q in questions))
        finally:
            await jev.close()

    def test_offline_there_is_no_key_and_no_provider_whatever_the_environment_holds(self):
        with patch.dict(os.environ, {"LEARNSUBS_RELAY_URL": "https://relay.example", "LEARNSUBS_RELAY_TOKEN": "t"}):
            with credentials.offline():
                self.assertTrue(credentials.is_offline())
                self.assertEqual(credentials.provider(), credentials.OFFLINE_PROVIDER)
                self.assertNotIn("fake-key", " ".join(credentials.provider()))
            self.assertEqual(credentials.provider(), ("https://relay.example/relay", "t"))

    def test_offline_every_question_asked_of_jev_at_once_is_counted_and_none_is_sent(self):
        with credentials.offline() as unsent, self.assertRaises(credentials.Offline) as raised:
            asyncio.run(self.ask(["one", "two", "three"]))
        self.assertEqual((unsent, raised.exception.count), ({"jev": 3}, 3))
        self.assertEqual(str(raised.exception), "the run is offline, and 3 jev requests are not in its cache: nothing "
                                                "was sent or paid for")
        self.assertEqual(self.attempted, [])

    def test_offline_an_answer_in_the_cache_is_used_and_only_the_others_are_counted(self):
        from learnsubs import jev
        body = {"model": jev.MODEL, "state": {"text": "x"}, "questions": {"one": {"type": "noul", "instructions": "one"}}}
        key = hashlib.sha256(json.dumps(body, sort_keys=True, ensure_ascii=False).encode()).hexdigest()
        jev.CACHE.mkdir(parents=True)
        (jev.CACHE / f"{key}.json").write_text(json.dumps({"answers": {"one": {"noul": 0.25}}, "usage": {"cost": 1}}))
        with credentials.offline() as unsent:
            self.assertEqual(asyncio.run(self.ask(["one"])), [{"one": {"noul": 0.25}}])
            with self.assertRaisesRegex(credentials.Offline, "1 jev request is not in its cache"):
                asyncio.run(self.ask(["one", "two"]))
        self.assertEqual((unsent, self.attempted), ({"jev": 1}, []))

    def test_offline_every_batch_of_a_gloss_is_counted_and_none_is_sent(self):
        from learnsubs import gloss, langs
        d = self.root / "section"
        d.mkdir()
        (d / "src.srt").write_text(srt([(k * 1000, k * 1000 + 900, f"これは{k}番目です。") for k in range(gloss.BATCH * 2 + 5)]),
                                   encoding="utf-8")
        with credentials.offline() as unsent, quiet(), self.assertRaisesRegex(credentials.Offline, "3 gloss requests"):
            asyncio.run(gloss.gloss_srt(d, langs.get("ja")))
        self.assertEqual((unsent, self.attempted), ({"gloss": 3}, []))
        self.assertFalse((d / "gloss.srt").exists())

    def gloss_twice(self, usable, lines=3) -> tuple[list, str, str, dict]:
        """A gloss of `lines` lines made paying, by a model whose answer to a request can be used only when
        usable(how many lines it asks for, its seed), and then again offline: the seeds of the requests paid for, both
        gloss.srt files, and the requests the offline one didn't send."""
        from learnsubs import gloss, langs
        d, asked = self.root / "section", []
        d.mkdir()
        (d / "src.srt").write_text(srt([(k * 1000, k * 1000 + 900, f"これは{k}番目です。") for k in range(lines)]),
                                   encoding="utf-8")

        async def post(client, sem, body, what):
            n = int(re.search(r"\.\.\.(\d+) strings", body["messages"][0]["content"]).group(1))
            asked.append((n, body.get("seed")))
            answer = [f"line of {n}"] * (n if usable(n, body.get("seed")) else n + 1)  # or one line too many
            return {"choices": [{"message": {"content": json.dumps({"lines": answer})}}], "usage": {"cost": 0.0001}}

        with patch.object(gloss, "post", post), quiet():
            asyncio.run(gloss.gloss_srt(d, langs.get("ja")))
        paid = (d / "gloss.srt").read_text()
        (d / "gloss.srt").unlink()
        with credentials.offline() as unsent, quiet():
            asyncio.run(gloss.gloss_srt(d, langs.get("ja")))
        return asked, paid, (d / "gloss.srt").read_text(), unsent

    def test_offline_a_gloss_the_paying_run_had_to_ask_for_again_is_found_under_the_request_that_was_kept(self):
        """An answer that can't be used (a line too many) isn't kept, so the run that paid asked again, with a seed,
        and kept that answer: offline, the first request isn't in the cache and the second is."""
        asked, paid, offline, unsent = self.gloss_twice(lambda n, seed: seed is not None)
        self.assertEqual(asked, [(3, None), (3, 1)])
        self.assertEqual((offline, unsent, self.attempted), (paid, {}, []))
        self.assertIn("line of 3", paid)

    def test_offline_a_gloss_the_paying_run_split_up_is_found_under_its_pieces(self):
        """No answer for the lines together could be used, four times: they were asked for one by one."""
        asked, paid, offline, unsent = self.gloss_twice(lambda n, seed: n == 1, lines=2)
        self.assertEqual(asked, [(2, None), (2, 1), (2, 2), (2, 3), (1, None), (1, None)])
        self.assertEqual((offline, unsent, self.attempted), (paid, {}, []))
        self.assertIn("line of 1", paid)

    def test_offline_every_batch_of_reading_aids_is_counted_and_none_is_sent(self):
        from learnsubs import readings
        lang = SimpleNamespace(name="Russian", asks=("stress marks", None))
        cues = [(f"слово {k}", [SimpleNamespace(core="слово", above="", below="")]) for k in range(readings.BATCH + 1)]
        with credentials.offline() as unsent, quiet(), self.assertRaisesRegex(credentials.Offline, "2 readings requests"):
            readings.annotate(lang, cues)
        self.assertEqual((unsent, self.attempted), ({"readings": 2}, []))

    def test_offline_a_clip_not_in_the_cache_is_not_sent_to_the_transcriber(self):
        from learnsubs import langs, transcribe

        class Client:
            def post(self, *args, **kwargs):
                raise AssertionError("the transcriber was asked")

        clip = SimpleNamespace(stdout=b"RIFF....WAVE")
        with patch.object(transcribe.subprocess, "run", return_value=clip), credentials.offline() as unsent:
            with self.assertRaisesRegex(credentials.Offline, "1 transcribe request is not in its cache"):
                transcribe.transcribe_clip(Client(), self.root / "a.wav", 0, 5, langs.get("ja"))
        self.assertEqual((unsent, self.attempted), ({"transcribe": 1}, []))


@unittest.skipUnless(HAS_FFMPEG, "needs ffmpeg and ffprobe")
class RunTest(Temp):
    """Runs of the job's own code on a short film, with the providers answered offline."""

    def run_dir(self, **film) -> Path:
        run_dir = self.root / "run"
        film_path = make_film(self.root / "film.mkv", **film)
        have = [side for side in ("src_subs", "tr_subs") if film.get(side, True)]
        inputs.extract(film_path, run_dir / "inputs", audio_track=0, clip=None,
                       **{side: have.index(side) if side in have else None for side in ("src_subs", "tr_subs")})
        return run_dir

    def runs(self, run_dir, source, failing=()):
        with stubbed_providers(failing) as calls, quiet():
            out = run.run(run_dir, {**OPTIONS, "source": source}, aligner=FakeAligner())
        return out, calls

    def test_a_transcript_run_leaves_its_events_trace_and_layers(self):
        out, calls = self.runs(self.run_dir(), "transcript")
        d = out / "transcript"
        self.assertEqual(sorted(p.name for p in out.iterdir()), ["transcript"])
        self.assertEqual(events(d)[-1]["type"], "done")
        self.assertIn("transcribe", {e["id"] for e in events(d) if e["type"] == "stage"})
        trace = [json.loads(line) for line in (d / "trace.jsonl").read_text().splitlines()]
        self.assertIn({"kind": "stage", "id": "transcribe", "state": "active"},
                      [{k: v for k, v in note.items() if k != "at"} for note in trace])
        self.assertEqual(json.loads((d / "layers" / "source.json").read_text())["format"], "learnsub-source")
        self.assertEqual(json.loads((d / "layers" / "gloss.json").read_text())["kind"], "gloss")
        self.assertEqual(json.loads((d / "layers" / "subtitles.json").read_text())["kind"], "subtitles")
        self.assertNotIn("src_subs", json.loads((d / "job.json").read_text())["inputs"])
        self.assertGreater(calls.transcribe, 0)

    def test_a_second_run_is_a_new_job_and_asks_no_provider_again(self):
        run_dir = self.run_dir()
        first, calls = self.runs(run_dir, "transcript")
        self.assertGreater(calls.total(), 0)
        before = files(first)
        second, calls = self.runs(run_dir, "transcript")
        self.assertEqual(second, run_dir.resolve() / "job.2")
        self.assertEqual(files(first), before)
        self.assertEqual(calls.total(), 0)  # every answer came from paid/
        self.assertEqual(events(second / "transcript")[-1]["type"], "done")
        self.assertEqual([e for e in events(second / "transcript") if e["type"] == "spend" and e["usd"]], [])

    def test_a_job_that_fails_ends_with_failed_and_the_run_returns(self):
        run_dir = self.run_dir(tr_subs=False)  # the gloss is its only translation
        out, calls = self.runs(run_dir, "transcript", failing={"gloss"})
        d = out / "transcript"
        self.assertEqual(out, run_dir.resolve() / "job.1")
        self.assertEqual({k: v for k, v in events(d)[-1].items() if k != "at"},
                         {"type": "failed", "error": "RuntimeError: gloss: the stub refuses"})
        self.assertEqual(sorted(p.name for p in (d / "layers").iterdir()), ["source.json", "source.lse"])
        self.assertGreater(calls.gloss, 0)

    def offline_run(self, run_dir, **options) -> tuple[Path, list]:
        """A run offline, with no provider stubbed: the job directory, and the HTTP requests it attempted."""
        from learnsubs import transcribe
        # RUN_ON_S: as stubbed_providers sets it, so the transcript is cut as the stubbed run cut it
        with no_http() as attempted, patch.object(transcribe, "RUN_ON_S", 0), quiet():
            out = run.run(run_dir, {**OPTIONS, **options, "source": "transcript"}, offline=True)
        return out, attempted

    def test_an_offline_run_of_a_film_never_run_fails_at_its_transcript_saying_how_many_clips_it_lacks(self):
        from learnsubs import transcribe
        run_dir = self.run_dir()
        with patch.object(transcribe, "MAX_CHUNK_S", 6.0):  # the film's 20 s in more clips than one
            out, attempted = self.offline_run(run_dir)
        d = out / "transcript"
        notes = [json.loads(line) for line in (d / "trace.jsonl").read_text().splitlines()]
        clips = len(next(n for n in notes if n["kind"] == "transcribe.sound")["chunks"])
        self.assertGreater(clips, 1)
        self.assertEqual({k: v for k, v in events(d)[-1].items() if k != "at"},
                         {"type": "failed", "error": f"Offline: the run is offline, and {clips} transcribe requests are "
                                                     "not in its cache: nothing was sent or paid for"})
        self.assertEqual(attempted, [])
        self.assertEqual(list((run_dir / "paid").rglob("*.json")), [])
        self.assertFalse((d / "transcript.json").exists())
        manifest = json.loads((bundle.build(run_dir, 1, state="failed") / "manifest.json").read_text())
        stages = {s["id"]: s for s in manifest["stages"] if s["variant"] == "transcript" and not s["translation"]}
        self.assertEqual([stages[k]["state"] for k in ("read", "transcribe", "align")], ["done", "failed", "skipped"])
        self.assertIn(f"{clips} transcribe requests are not in its cache", stages["transcribe"]["error"])
        self.assertEqual(sum(s["usd"] for s in manifest["stages"]), 0)

    def test_an_offline_rerun_makes_the_same_layers_and_a_changed_request_fails_only_its_translation(self):
        run_dir = self.run_dir()
        first, calls = self.runs(run_dir, "transcript")
        self.assertGreater(calls.total(), 0)
        second, attempted = self.offline_run(run_dir)
        self.assertEqual(events(second / "transcript")[-1]["type"], "done")
        for role in ("source", "subtitles", "gloss"):
            self.assertEqual(*(json.loads((d / "transcript" / "layers" / f"{role}.json").read_text())
                               for d in (first, second)), role)
        self.assertEqual([e for e in events(second / "transcript") if e["type"] == "spend" and e["usd"]], [])
        # Another language for the gloss is another request: it isn't in the cache, and only the gloss fails.
        third, attempted_again = self.offline_run(run_dir, target="de")
        got = events(third / "transcript")
        self.assertEqual([(e["kind"], e["error"]) for e in got if e["type"] == "skipped"],
                         [("gloss", "Offline: the run is offline, and 1 gloss request is not in its cache: nothing was "
                                    "sent or paid for")])
        self.assertEqual([e["kind"] for e in got if e["type"] == "translation"], ["subtitles"])
        self.assertEqual(got[-1]["type"], "done")
        self.assertEqual(attempted + attempted_again, [])

    @unittest.skipUnless(HAS_TORCH, "needs torch (align.py)")
    def test_both_sources_run_each_in_its_own_directory_and_a_second_run_aligns_nothing_again(self):
        run_dir = make_run(self.root, "both")
        first = run_dir / "job.1"
        self.assertEqual(sorted(p.name for p in first.iterdir()), ["compare.json", "subtitles", "transcript"])
        for variant in ("subtitles", "transcript"):
            self.assertEqual(events(first / variant)[-1]["type"], "done", variant)
            self.assertEqual([e["kind"] for e in events(first / variant) if e["type"] == "source"], [variant])
            self.assertTrue((first / variant / "layers" / "source.json").exists())
        audio = run.audio_id(run_dir / "inputs" / "audio.wav")
        self.assertEqual([str(p.relative_to(run_dir / "paid")) for p in (run_dir / "paid").rglob("emissions_*.pt")],
                         [f"emissions/{audio}/emissions_src_mono16k_fake.pt"])
        self.assertEqual(list((first / "transcript").glob("emissions_*")), [])
        aligner = FakeAligner()
        with stubbed_providers() as calls, quiet():
            second = run.run(run_dir, {**OPTIONS, "source": "both"}, aligner=aligner)
        self.assertEqual((second.name, calls.total(), aligner.emitted), ("job.2", 0, 0))
        self.assertEqual(events(second / "subtitles")[-1]["type"], "done")

    @unittest.skipUnless(HAS_TORCH, "needs torch (align.py)")
    def test_emissions_are_carried_only_to_a_run_of_the_audio_they_were_computed_from(self):
        run_dir = make_run(self.root, "subtitles")

        def emitted():
            aligner = FakeAligner()
            with stubbed_providers(), quiet():
                out = run.run(run_dir, {**OPTIONS, "source": "subtitles"}, aligner=aligner)
            self.assertEqual(events(out / "subtitles")[-1]["type"], "done")
            return aligner.emitted

        self.assertEqual(emitted(), 0)
        # Another track or clip extracted into the same run, with the same subtitles.
        subprocess.run(["ffmpeg", "-v", "error", "-y", "-f", "lavfi", "-i", "sine=frequency=660:duration=20", "-ac", "1",
                        "-ar", "16000", str(run_dir / "inputs" / "audio.wav")], check=True)
        self.assertEqual(emitted(), 1)
        self.assertEqual(emitted(), 0)
        self.assertEqual(len(list((run_dir / "paid" / "emissions").iterdir())), 2)


if __name__ == "__main__":
    unittest.main()
