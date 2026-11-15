"""The debugger's command line (learnsubs/debug/__main__.py, launch.py) and its server (server.py): the choice of
tracks with the flags' changes, refusals before anything is extracted, a run with every provider stubbed and its
second run, and the server's runs, files, audio ranges, run lock and what it refuses to answer."""
import contextlib
import http.client
import io
import json
import os
import tempfile
import threading
import unittest
from pathlib import Path
from unittest.mock import patch

from learnsubs.debug import __main__ as cli
from learnsubs.debug import bundle, launch, server
from learnsubs.debug.inputs import WEB

from debug_stubs import HAS_FFMPEG, make_film, no_http, quiet, stubbed_providers

HAS_NODE = bool(__import__("shutil").which("node")) and (WEB / "node_modules" / "tsx").exists()
AUDIO = bytes(range(256)) * 4


class Temp(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.dir = Path(temp.name)
        self.runs = self.dir / "runs"


class Served(Temp):
    """A server on a free port over self.runs."""

    def serve(self):
        quiet_log = patch.object(server.BaseHTTPRequestHandler, "log_message")  # its 4xx lines
        quiet_log.start()
        self.addCleanup(quiet_log.stop)
        self.server = server.make_server(self.runs, 0)
        self.port = self.server.server_address[1]
        threading.Thread(target=self.server.serve_forever, daemon=True).start()
        self.addCleanup(self.server.server_close)
        self.addCleanup(self.server.shutdown)

    def request(self, method, path, body=None, headers=None):
        """(status, headers, body bytes); the Host is the server's own unless given."""
        conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=30)
        self.addCleanup(conn.close)
        headers = dict(headers or {})
        if body is not None and not isinstance(body, bytes):
            body = json.dumps(body).encode()
            headers.setdefault("Content-Type", "application/json")
        conn.putrequest(method, path, skip_host="Host" in headers, skip_accept_encoding=True)
        for k, v in headers.items():
            conn.putheader(k, v)
        if body is not None:
            conn.putheader("Content-Length", str(len(body)))
        try:
            conn.endheaders(body)
        except (BrokenPipeError, ConnectionResetError):  # answered (and closed) before the body was read
            pass
        r = conn.getresponse()
        return r.status, r.headers, r.read()


class ServerTest(Served):
    """A run with one bundle made by hand, and a file beside the runs root that must stay unreachable."""

    def setUp(self):
        super().setUp()
        run_dir = self.runs / "clip"
        (run_dir / "bundle.1" / "stages").mkdir(parents=True)
        self.manifest = {"schema": 1, "run": "clip", "n": 1, "created": "2026-11-15T10:00:00.000+00:00",
                         "state": "done"}
        (run_dir / "bundle.1" / "manifest.json").write_text(json.dumps(self.manifest))
        (run_dir / "bundle.1" / "stages" / "select.json").write_text('{"stage": "select"}')
        (run_dir / "bundle").symlink_to("bundle.1")
        (run_dir / "inputs").mkdir()
        (run_dir / "inputs" / "audio.opus").write_bytes(AUDIO[:1000])
        (self.dir / "secret.txt").write_text("not to be served")
        (run_dir / "bundle.1" / "stages" / "leak.json").symlink_to(self.dir / "secret.txt")
        self.serve()

    def test_runs_lists_each_run_s_newest_bundle(self):
        status, _, body = self.request("GET", "/runs")
        self.assertEqual(status, 200)
        self.assertEqual(json.loads(body), [{"run": "clip", "n": 1, "state": "done", "created": self.manifest["created"]}])

    def test_a_bundle_s_files_are_served_from_the_newest_or_a_numbered_one(self):
        status, headers, body = self.request("GET", "/runs/clip/bundle/manifest.json")
        self.assertEqual((status, headers["Content-Type"], json.loads(body)), (200, "application/json", self.manifest))
        status, _, body = self.request("GET", "/runs/clip/bundle.1/stages/select.json")
        self.assertEqual((status, json.loads(body)), (200, {"stage": "select"}))
        self.assertEqual(self.request("GET", "/runs/clip/bundle.2/manifest.json")[0], 404)

    def test_nothing_outside_a_run_s_bundle_or_audio_is_served(self):
        for path in ("/runs/clip/bundle/../../../secret.txt", "/runs/clip/bundle/..%2f..%2f..%2fsecret.txt",
                     "/runs/clip/bundle/%2e%2e/%2e%2e/%2e%2e/secret.txt", "/runs/../secret.txt",
                     "/runs/..%2f/bundle/x", "/runs/clip/bundle/stages/leak.json", "/runs/clip/inputs/audio.opus",
                     "/runs/clip/bundle/../inputs/audio.opus", "/runs/clip/run.json"):
            with self.subTest(path):
                status, _, body = self.request("GET", path)
                self.assertEqual(status, 404)
                self.assertNotIn(b"not to be served", body)

    def test_audio_answers_a_range_with_206_and_those_bytes(self):
        status, headers, body = self.request("GET", "/runs/clip/audio", headers={"Range": "bytes=0-99"})
        self.assertEqual((status, len(body), body), (206, 100, AUDIO[:100]))
        self.assertEqual((headers["Content-Range"], headers["Accept-Ranges"]), ("bytes 0-99/1000", "bytes"))
        status, _, body = self.request("GET", "/runs/clip/audio", headers={"Range": "bytes=-10"})
        self.assertEqual((status, body), (206, AUDIO[990:1000]))
        status, headers, _ = self.request("GET", "/runs/clip/audio", headers={"Range": "bytes=1000-"})
        self.assertEqual((status, headers["Content-Range"]), (416, "bytes */1000"))
        status, headers, body = self.request("GET", "/runs/clip/audio")
        self.assertEqual((status, headers["Content-Type"], body), (200, "audio/ogg", AUDIO[:1000]))

    def test_only_requests_addressed_to_it_from_no_page_or_a_local_one_are_answered(self):
        self.assertEqual(self.request("GET", "/runs", headers={"Host": f"evil.example:{self.port}"})[0], 403)
        self.assertEqual(self.request("GET", "/runs", headers={"Host": "127.0.0.1"})[0], 403)  # not its port
        self.assertEqual(self.request("GET", "/runs", headers={"Host": f"localhost:{self.port}"})[0], 200)
        self.assertEqual(self.request("GET", "/runs", headers={"Origin": "https://evil.example"})[0], 403)
        self.assertEqual(self.request("POST", "/runs", {"film": "/nothing"}, {"Origin": "http://evil.example"})[0], 403)
        status, headers, _ = self.request("GET", "/runs", headers={"Origin": "http://localhost:5173"})
        self.assertEqual((status, headers["Access-Control-Allow-Origin"]), (200, "http://localhost:5173"))
        status, headers, _ = self.request("OPTIONS", "/runs", headers={"Origin": "http://127.0.0.1:5173",
                                                                      "Access-Control-Request-Method": "POST"})
        self.assertEqual((status, headers["Access-Control-Allow-Origin"], headers["Access-Control-Allow-Methods"]),
                         (204, "http://127.0.0.1:5173", "GET, POST"))
        self.assertIsNone(self.request("GET", "/runs")[1]["Access-Control-Allow-Origin"])
        # an <audio> on another site's page: no Origin, but the browser says where it comes from
        self.assertEqual(self.request("GET", "/runs/clip/audio", headers={"Sec-Fetch-Site": "cross-site"})[0], 403)
        self.assertEqual(self.request("GET", "/runs/clip/audio", headers={"Sec-Fetch-Site": "same-site"})[0], 200)
        self.assertEqual(self.request("GET", "/runs", headers={"Sec-Fetch-Site": "cross-site",
                                                               "Origin": "http://localhost:5173"})[0], 200)
        # refused before its size is looked at
        self.assertEqual(self.request("POST", "/runs", b"x" * (server.MAX_BODY + 1),
                                      {"Content-Type": "application/json", "Host": "evil.example"})[0], 403)
        self.assertEqual(self.request("POST", "/runs", b"x" * (server.MAX_BODY + 1),
                                      {"Content-Type": "application/json"})[0], 413)

    def test_a_post_is_json(self):
        self.assertEqual(self.request("POST", "/runs", b'{"film": "x"}', {"Content-Type": "text/plain"})[0], 415)
        self.assertEqual(self.request("POST", "/runs", b"[1]", {"Content-Type": "application/json"})[0], 400)

    def test_a_run_that_is_not_there_is_refused(self):
        status, _, body = self.request("POST", "/runs", {"film": str(self.dir / "nothing.mkv")})
        self.assertEqual(status, 400)
        self.assertIn("no film", json.loads(body)["error"])

    def test_pages_are_paginated_on_the_job_s_layers_with_the_limits_given(self):
        layers = self.runs / "clip" / "job.1" / "transcript" / "layers"
        layers.mkdir(parents=True)
        (layers / "source.json").write_text('{"role": "source"}')
        (layers / "gloss.json").write_text('{"role": "gloss"}')
        with patch.object(server.pages, "paginate", return_value={"pages": [], "units": [{}]}) as paginate:
            status, _, body = self.request("POST", "/runs/clip/pages", {"variant": "transcript", "translation": "gloss",
                                                                        "limits": {"maxSeconds": 4}})
        placed = [{"merged": None, "reason": "bundle.1 has no transcript.gloss.merged"}]  # this run has no bundle.1
        self.assertEqual((status, json.loads(body)), (200, {"pages": [], "units": [{}], "placed": placed}))
        paginate.assert_called_once_with({"role": "source"}, {"role": "gloss"}, {"maxSeconds": 4})
        self.assertEqual(self.request("POST", "/runs/clip/pages", {"variant": "transcript",
                                                                   "translation": "subtitles"})[0], 404)
        self.assertEqual(self.request("POST", "/runs/clip/pages", {"variant": "..", "translation": "gloss"})[0], 400)


@unittest.skipUnless(HAS_FFMPEG and HAS_NODE, "needs ffmpeg, ffprobe, node and web/node_modules")
class FilmTest(Served):
    """On make_film's film: a Japanese audio track, Japanese subtitles (0) and English (1)."""

    def setUp(self):
        super().setUp()
        self.film = make_film(self.dir / "film.mkv")

    def main(self, *args, stdin=None) -> tuple[int, str, str]:
        """The command line on the film, with stdin not a terminal unless given."""
        out, err = io.StringIO(), io.StringIO()
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err), \
                patch("sys.stdin", stdin or io.StringIO()):
            code = cli.main([str(self.film), f"--runs={self.runs}", *args])
        return code, out.getvalue(), err.getvalue()

    def test_confirm_prints_the_choice_and_writes_nothing(self):
        code, out, _ = self.main("--confirm")
        self.assertEqual(code, 0)
        chosen = json.loads(out)
        self.assertEqual(set(chosen), {"tracks", "decisions", "overrides", "chosen"})
        self.assertEqual(chosen["chosen"], {"lang": "ja", "audioTrack": 0, "srcSubs": 0, "trSubs": 1,
                                            "source": "subtitles"})
        self.assertEqual(chosen["overrides"], {})
        self.assertEqual(chosen["decisions"]["srcSubs"]["rule"], "only-plain")
        self.assertFalse(self.runs.exists())

    def test_a_flag_replaces_its_decision_and_is_listed_as_changed(self):
        code, out, _ = self.main("--confirm", "--src-subs=none", "--tr-subs=none", "--native=de")
        chosen = json.loads(out)
        self.assertEqual(chosen["overrides"], {"srcSubs": None})  # a German viewer gets no English subtitles anyway
        self.assertEqual(chosen["chosen"], {"lang": "ja", "audioTrack": 0, "srcSubs": None, "trSubs": None,
                                            "source": "transcript"})
        sub = self.dir / "film.en.srt"
        code, out, _ = self.main("--confirm", f"--tr-subs={sub}", "--source=both")
        self.assertEqual(json.loads(out)["chosen"]["trSubs"], str(sub.resolve()))
        # a flag that says what the site chose anyway changes nothing
        code, out, _ = self.main("--confirm", "--lang=ja", "--audio-track=0", "--src-subs=0", "--source=subtitles")
        self.assertEqual(json.loads(out)["overrides"], {})
        self.assertEqual(json.loads(out)["decisions"]["lang"]["rule"], "learning")

    def test_a_run_prints_the_choice_it_starts_on_and_at_a_terminal_asks_first(self):
        class Terminal(io.StringIO):
            def isatty(self):
                return True

        class Started(Exception):
            pass

        code, out, _ = self.main("--tr-subs=none", stdin=Terminal("n\n"))
        self.assertEqual(code, 1)
        lines = out.splitlines()
        self.assertEqual(lines[0], f"{self.film.resolve()}:")
        self.assertEqual(lines[1:6], [
            "  language                   ja  (rule first-foreign)",
            "  audio track                0 jpn  (rule in-language)",
            "  spoken-language subtitles  0 jpn  (rule only-plain)",
            "  translation subtitles      none  (changed by --tr-subs; the site's: 1 eng by fullest)",
            "  source                     subtitles  (default: spoken-language subtitles chosen)"])
        self.assertTrue(out.endswith("Start? [y/N] not started\n"), out)
        self.assertFalse(self.runs.exists())
        with patch.object(cli.launch, "Launch", side_effect=Started):
            for args, stdin in ((["--source=transcript"], Terminal("y\n")), (["--yes"], Terminal("")),
                                ([], io.StringIO(""))):  # not a terminal: an agent's or a pipe's
                with self.subTest(args), self.assertRaises(Started):
                    self.main(*args, stdin=stdin)
        code, out, _ = self.main("--source=transcript", "--confirm")
        self.assertNotIn("Start?", out)

    def test_a_run_whose_inputs_could_not_be_extracted_says_so_in_its_bundle(self):
        with patch.object(launch.inputs, "extract", side_effect=ValueError("ffmpeg says no")), quiet():
            code, out, _ = self.main("--to=3")
        self.assertEqual(code, 1)
        self.assertIn("error: ValueError: ffmpeg says no", out)
        b = self.runs / "film" / "bundle"
        manifest = json.loads((b / "manifest.json").read_text())
        inputs_stage = next(s for s in manifest["stages"] if s["id"] == "inputs")
        self.assertEqual((manifest["state"], inputs_stage["state"], inputs_stage["error"], manifest["audio"],
                          manifest["film"]["duration_ms"]), ("failed", "failed", "ValueError: ffmpeg says no", None, None))
        self.assertEqual(manifest["launch"], {"phase": "ended", "error": "ValueError: ffmpeg says no",
                                              "failed_at": "inputs"})
        self.assertEqual(bundle.validate(b), [])

    def test_a_run_the_job_can_t_take_is_refused_before_anything_is_made(self):
        for args, said in ((["--lang=la"], "'la' isn't a language the pipeline supports; it supports zh, "),
                           (["--src-subs=none", "--source=subtitles"], "needs spoken-language subtitles"),
                           (["--audio-track=3"], "no audio track 3"),
                           (["--tr-subs=7"], "no subtitle track 7"),
                           (["--tr-language=xx"], "unsupported translation language 'xx'"),
                           (["--from=30", "--to=40"], "after the film's end"),
                           (["--from=5", "--to=5"], "is empty"),
                           (["--cap=2"], "--cap and --minutes are the relay's grant's: give --relay too"),
                           (["--relay", "--cap=60"], "--cap is more than $0 and at most $50, not 60.0"),
                           (["--relay", "--cap=0"], "--cap is more than $0 and at most $50"),
                           (["--relay", "--minutes=241"], "--minutes is more than 0 and at most 240"),
                           (["--relay", "--offline"], "--offline pays for nothing and --relay pays with the site's key"),
                           (["--hybrid=no_such_module_here:combine", "--source=both"], "can't be imported"),
                           (["--hybrid=learnsubs.debug.hybrids:trivial", "--source=transcript"],
                            "give --source=both")):
            with self.subTest(args):
                code, out, err = self.main(*args)
                self.assertEqual(code, 1)
                self.assertIn(said, err)
                self.assertFalse(self.runs.exists())

    def test_a_run_prints_its_stages_and_ends_with_a_sound_bundle_and_a_second_pays_nothing(self):
        with stubbed_providers() as calls, quiet():
            code, out, _ = self.main("--source=transcript", "--from=0", "--to=12", "--run=clip")
        self.assertEqual(code, 0, out)
        self.assertGreater(calls.total(), 0)
        self.assertRegex(out, r"transcript/transcribe +done  \$0\.0\d+")
        self.assertRegex(out, r"transcript/gloss/layer +done")
        self.assertIn("\nvalid\n", out)
        self.assertIn("  source                     transcript  (changed by --source; the default: subtitles)\n", out)
        run_dir = self.runs / "clip"
        b = run_dir / "bundle"
        self.assertEqual(os.readlink(b), "bundle.1")
        self.assertEqual(bundle.validate(b), [])
        manifest = json.loads((b / "manifest.json").read_text())
        self.assertEqual((manifest["state"], manifest["film"]["clip"], manifest["options"]["source"]),
                         ("done", [0, 12000], "transcript"))
        self.assertAlmostEqual(manifest["film"]["duration_ms"], 12000, delta=50)  # the audio's: the clip's
        self.assertAlmostEqual(manifest["film"]["length_ms"], 20000, delta=100)  # the film's
        self.assertEqual(manifest["launch"], {"phase": "ended", "error": None, "failed_at": None})
        self.assertEqual((manifest["options"]["relay"], manifest["options"]["align"]), (False, "local"))
        self.assertNotIn("capUsd", manifest["options"])
        self.assertEqual(set(manifest["git"]), {"commit", "dirty"})
        select = json.loads((b / "stages" / "select.json").read_text())["data"]
        self.assertEqual(select["chosen"]["source"], "transcript")
        self.assertEqual(select["overrides"], {"source": "transcript"})
        self.assertTrue((run_dir / "inputs" / "tracks.json").exists())
        spent = float(out.rsplit("spent $", 1)[1])
        self.assertGreater(spent, 0)

        audio = (run_dir / "inputs" / "audio.wav").stat().st_mtime_ns
        with stubbed_providers() as calls, quiet():
            code, out, _ = self.main("--source=transcript", "--from=0", "--to=12", "--run=clip")
        self.assertEqual((code, calls.total()), (0, 0), out)
        self.assertEqual(os.readlink(b), "bundle.2")
        self.assertEqual((run_dir / "inputs" / "audio.wav").stat().st_mtime_ns, audio)  # the inputs kept
        self.assertTrue(out.rstrip().endswith("spent $0.0000"), out)

    def test_an_offline_run_pays_nothing_says_so_in_its_bundle_and_fails_where_an_answer_is_missing(self):
        from learnsubs import transcribe
        with stubbed_providers(), quiet():
            code, out, _ = self.main("--source=transcript", "--run=film")
        self.assertEqual(code, 0, out)
        # RUN_ON_S: as stubbed_providers sets it, so the transcript is cut as the stubbed run cut it
        with no_http() as attempted, patch.object(transcribe, "RUN_ON_S", 0), quiet():
            code, out, _ = self.main("--source=transcript", "--run=film", "--offline")
            self.assertEqual((code, attempted), (0, []), out)
            self.assertTrue(out.rstrip().endswith("spent $0.0000"), out)
            manifest = json.loads((self.runs / "film" / "bundle.2" / "manifest.json").read_text())
            self.assertEqual((manifest["state"], manifest["options"].get("offline")), ("done", True))
            self.assertEqual(bundle.validate(self.runs / "film" / "bundle.2"), [])
            # the same film in a run of its own has no answers kept: its transcript can't be made
            code, out, _ = self.main("--source=transcript", "--run=fresh", "--offline")
        self.assertEqual((code, attempted), (1, []), out)
        self.assertRegex(out, r"transcript/transcribe +failed  Offline: the run is offline, and 1 transcribe request is "
                              r"not in its cache: nothing was sent or paid for")
        self.assertRegex(out, r"transcript/read +done")
        self.assertNotIn("offline", json.loads((self.runs / "film" / "bundle.1" / "manifest.json").read_text())["options"])

    def test_probe_answers_the_tracks_and_the_site_s_choice(self):
        self.serve()
        status, _, body = self.request("POST", "/probe", {"film": str(self.film), "originals": ["ja"]})
        self.assertEqual(status, 200)
        got = json.loads(body)
        self.assertEqual(set(got), {"tracks", "decisions"})
        self.assertEqual(got["decisions"]["srcSubs"]["value"], 0)

    def test_a_run_while_one_is_going_is_409_and_one_that_stopped_says_why(self):
        self.serve()
        (self.runs / "film" / "inputs").mkdir(parents=True)
        (self.runs / "film" / "inputs" / "audio.opus").write_bytes(b"an earlier run's")
        release, entered = threading.Event(), threading.Event()

        def extract(*args, **kw):
            entered.set()
            release.wait(30)
            raise ValueError("ffmpeg says no")

        def manifest():
            return json.loads(self.request("GET", "/runs/film/bundle/manifest.json")[2])

        with patch.object(launch.inputs, "extract", extract), quiet():
            status, _, body = self.request("POST", "/runs", {"film": str(self.film), "source": "transcript",
                                                             "from": 0, "to": 3})
            self.assertEqual((status, json.loads(body)), (202, {"run": "film", "n": 1}))
            self.assertTrue(entered.wait(30))
            self.assertEqual(json.loads(self.request("GET", "/runs")[2]),
                             [{"run": "film", "n": 1, "state": "running", "created": manifest()["created"]}])
            m = manifest()  # extracting: nothing of an earlier run's inputs is this run's
            self.assertEqual((m["launch"]["phase"], m["audio"], m["film"]["duration_ms"]), ("extracting", None, None))
            self.assertEqual([(s["state"], s["file"]) for s in m["stages"] if s["id"] == "inputs"], [("active", None)])
            status, _, body = self.request("POST", "/runs", {"film": str(self.film), "run": "other"})
            self.assertEqual((status, json.loads(body)), (409, {"error": "a run is going"}))
            release.set()
            self.server.debugger.watcher.join(30)
        [listed] = json.loads(self.request("GET", "/runs")[2])
        self.assertEqual((listed["state"], listed["error"]), ("failed", "ValueError: ffmpeg says no"))
        self.assertEqual([(s["state"], s["error"]) for s in manifest()["stages"] if s["id"] == "inputs"],
                         [("failed", "ValueError: ffmpeg says no")])
        self.assertEqual(bundle.validate(self.runs / "film" / "bundle"), [])
        status, _, body = self.request("POST", "/runs", {"film": str(self.film), "lang": "la"})
        self.assertEqual(status, 400)
        self.assertIn("isn't a language the pipeline supports", json.loads(body)["error"])


if __name__ == "__main__":
    unittest.main()
