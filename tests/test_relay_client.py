"""--relay on this machine (learnsubs/debug/relay_client.py): the grant minted by web/scripts/debug-grant.ts, the
forwarder the provider modules reach the relay through (the grant's token, Modal's 303 and 202, the relay's 401 and
402), the relayed aligner, and a relayed run of the command line whose files hold no token. The relay is a fake
(an httpx.MockTransport); nothing here makes a network call."""
import asyncio
import base64
import contextlib
import email.parser
import importlib.util
import io
import json
import os
import subprocess
import tempfile
import threading
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

import httpx

from learnsubs import credentials, gloss, langs, relay, transcribe
from learnsubs.ctc.models import REGISTRY
from learnsubs.debug import __main__ as cli
from learnsubs.debug import bundle, launch, relay_client
from learnsubs.debug.inputs import WEB

from debug_stubs import HAS_FFMPEG, gloss_answer, jev_answer, make_film, quiet, readings_answer, transcript
from test_debug_server import Served

HAS_TORCH = importlib.util.find_spec("torch") is not None
HAS_NODE = bool(__import__("shutil").which("node")) and (WEB / "node_modules" / "tsx").exists()


MODEL = "omniasr-300m-v2"


def cached_vocab() -> bool:
    """Whether the aligner's vocabulary loads from the HF cache, with no network (a relayed run of subtitles aligns
    with it)."""
    if not (HAS_TORCH and importlib.util.find_spec("torchaudio")):
        return False
    from learnsubs.ctc import streams
    with patch.dict(os.environ, {"HF_HUB_OFFLINE": "1"}):
        try:
            streams.load_vocab(REGISTRY[MODEL])
            return True
        except Exception:
            return False


HAS_VOCAB = cached_vocab()
RELAY = "https://learnsubs-pipeline-relay.modal.run"
TOKEN = "eyJnIjoiZ3JhbnQtMSJ9.0123456789abcdef-the-grants-token"
GRANT = {"token": TOKEN, "expires": 1763204400000, "capUsd": 2, "relay": RELAY}


class FakeRelay:
    """The relay's routes as a MockTransport: `answer(request)` gives each answer (by default 200 with a cost), and
    `seen` keeps (method, URL, Authorization header, body, content type) of every request it was sent."""

    def __init__(self, answer=None):
        self.seen, self.lock = [], threading.Lock()
        self.answer = answer or (lambda r: httpx.Response(200, json={"usage": {"cost": 0.01}}))

    def __call__(self, request: httpx.Request) -> httpx.Response:
        with self.lock:
            self.seen.append((request.method, str(request.url), request.headers.get("authorization"), request.read(),
                              request.headers.get("content-type")))
        return self.answer(request)

    def transport(self):
        return httpx.MockTransport(self)


@contextlib.contextmanager
def through(fake: FakeRelay, g=GRANT):
    """relayed(g) with `fake` as the relay, its polls at once."""
    with patch.object(relay_client.Forwarder, "transport", fake.transport()), patch.object(relay_client, "POLL_S", 0), \
            relay_client.relayed(g) as forwarder:
        yield forwarder


def ask_gloss(body=None) -> dict:
    """gloss.post's answer to `body`, through a client made as gloss_srt makes it."""
    async def go():
        base, token = credentials.provider()
        async with httpx.AsyncClient(timeout=30, base_url=base, headers={"Authorization": f"Bearer {token}"}) as c:
            return await gloss.post(c, asyncio.Semaphore(8), body or {"model": "m", "messages": []}, "gloss")
    return asyncio.run(go())


class ForwarderTest(unittest.TestCase):
    def test_a_gloss_request_goes_to_the_relay_with_the_grants_token_and_the_environment_is_restored(self):
        fake = FakeRelay()
        before = {k: os.environ.get(k) for k in (relay_client.URL_VAR, relay_client.TOKEN_VAR)}
        with patch.dict(os.environ, {"OPENROUTER_API_KEY": "sk-local"}), through(fake) as forwarder:
            self.assertEqual(credentials.endpoint("chat/completions"), f"{forwarder.url}/relay/chat/completions")
            self.assertNotIn(TOKEN, os.environ.values())  # the run's environment holds the forwarder's own secret
            self.assertEqual(ask_gloss({"model": "m", "messages": [1]}), {"usage": {"cost": 0.01}})
        self.assertEqual(fake.seen, [("POST", f"{RELAY}/relay/chat/completions", f"Bearer {TOKEN}",
                                      b'{"model":"m","messages":[1]}', "application/json")])
        self.assertEqual({k: os.environ.get(k) for k in before}, before)

    def test_a_call_past_modals_150_s_is_followed_to_its_result_with_a_get_asked_again_while_it_answers_202(self):
        result = f"{RELAY}/relay/chat/completions?__modal_function_call_id=fc-01"
        gets = []

        def answer(r):
            if r.method == "POST":
                return httpx.Response(303, headers={"Location": result})
            gets.append(1)
            return httpx.Response(202) if len(gets) < 3 else httpx.Response(200, json={"usage": {"cost": 0.02}})
        fake = FakeRelay(answer)
        with through(fake):
            self.assertEqual(ask_gloss(), {"usage": {"cost": 0.02}})
        self.assertEqual([(m, u, a) for m, u, a, *_ in fake.seen],
                         [("POST", f"{RELAY}/relay/chat/completions", f"Bearer {TOKEN}")] +
                         [("GET", result, f"Bearer {TOKEN}")] * 3)
        self.assertEqual([b for _, _, _, b, _ in fake.seen[1:]], [b""] * 3)

    def test_a_redirect_to_another_host_isnt_sent_the_token(self):
        def answer(r):
            if r.url.host == "elsewhere.example":
                return httpx.Response(200, json={"usage": {"cost": 0}})
            return httpx.Response(303, headers={"Location": "https://elsewhere.example/result"})
        fake = FakeRelay(answer)
        with through(fake):
            ask_gloss()
        self.assertEqual([(m, u, a) for m, u, a, *_ in fake.seen],
                         [("POST", f"{RELAY}/relay/chat/completions", f"Bearer {TOKEN}"),
                          ("GET", "https://elsewhere.example/result", None)])

    def test_a_402_ends_the_runs_paid_calls_with_what_it_might_be_and_a_401_says_the_grant_expired(self):
        for status, said in ((402, "the grant's cap is spent, the grant is locked"), (401, "it has expired")):
            fake = FakeRelay(lambda r, status=status: httpx.Response(status, json={"detail": "no"}))
            with self.subTest(status), through(fake) as forwarder:
                with self.assertRaises(RuntimeError) as raised:
                    ask_gloss()
                self.assertIn(f"gloss: {status} ", str(raised.exception))
                self.assertIn(said, str(raised.exception))
                self.assertEqual(len(fake.seen), 1)  # not retried
                base, token = credentials.provider()
                r = httpx.post(f"{base}/systemone", headers={"Authorization": f"Bearer {token}"}, json={})
                self.assertEqual((r.status_code, r.json()), (status, {"error": relay_client.REFUSED[status]}))
                self.assertEqual(len(fake.seen), 1)  # refused here: the relay isn't asked again
                self.assertEqual(forwarder.refused, relay_client.REFUSED[status])
                self.assertLess(len(r.text), 300)  # gloss and jev quote 300 characters of it

    def test_a_relay_that_doesnt_answer_is_a_502_which_the_modules_retry(self):
        def answer(r):
            raise httpx.ConnectError("no route")
        with through(FakeRelay(answer)) as forwarder:
            base, token = credentials.provider()
            r = httpx.post(f"{base}/systemone", headers={"Authorization": f"Bearer {token}"}, json={})
        self.assertEqual((r.status_code, r.json()), (502, {"error": "the relay didn't answer: ConnectError"}))
        self.assertIsNone(forwarder.refused)

    def test_only_a_request_that_never_reached_the_relay_is_marked_unreached(self):
        """A connection refused on the request itself is unreached; on the GET of Modal's result URL, or while it
        answers 202, the request was answered (with a 303), so it may have been acted on: unanswered."""
        result = f"{RELAY}/relay/ctc/{MODEL}?__modal_function_call_id=fc-01"

        def refused(r):
            raise httpx.ConnectError("no route")

        def redirected(polls):
            def answer(r):
                if r.method == "POST":
                    return httpx.Response(303, headers={"Location": result})
                gets.append(r)
                if len(gets) <= polls:
                    return httpx.Response(202)
                raise httpx.ConnectError("no route")
            return answer

        def timed_out(r):
            raise httpx.ConnectTimeout("slow")
        for name, answer, marked in (("on the request", refused, "unreached"), ("its connect timed out", timed_out,
                                                                                 "unreached"),
                                     ("on the redirect", redirected(0), "unanswered"),
                                     ("while it answers 202", redirected(2), "unanswered")):
            gets = []
            with self.subTest(name), through(FakeRelay(answer)):
                base, token = credentials.provider()
                r = httpx.post(f"{base}/ctc/{MODEL}", headers={"Authorization": f"Bearer {token}"}, json={})
                self.assertEqual((r.status_code, r.headers[relay_client.FORWARDER]), (502, marked))

    def test_only_the_runs_own_requests_for_relay_paths_are_forwarded(self):
        fake = FakeRelay()
        with through(fake) as forwarder:
            base, token = credentials.provider()
            for path, auth, status in (("/relay/systemone", "Bearer someone-else", 403),
                                       ("/relay/systemone", f"Bearer {TOKEN}", 403),
                                       ("/elsewhere", f"Bearer {token}", 404)):
                with self.subTest(path=path, auth=auth):
                    r = httpx.post(forwarder.url + path, headers={"Authorization": auth}, content=b"{}")
                    self.assertEqual(r.status_code, status)
            r = httpx.post(f"{base}/systemone", headers={"Authorization": f"Bearer {token}"},
                           content=iter([b'{"a"', b": 1}"]))  # chunked
            self.assertEqual(r.status_code, 200)
        self.assertEqual([(u, b) for _, u, _, b, _ in fake.seen], [(f"{RELAY}/relay/systemone", b'{"a": 1}')])

    @unittest.skipUnless(HAS_FFMPEG, "needs ffmpeg")
    def test_a_transcription_reaches_the_relay_as_transcribe_clip_sent_it(self):
        import numpy as np
        import soundfile as sf
        with tempfile.TemporaryDirectory() as d:
            wav = Path(d) / "src_full.wav"
            sf.write(wav, np.zeros(16000, dtype="float32"), 16000)
            fake = FakeRelay(lambda r: httpx.Response(200, json=transcript(0, 1)))
            with through(fake), httpx.Client(timeout=30) as client, patch.object(transcribe, "CACHE", None):
                answer = transcribe.transcribe_clip(client, wav, 0, 1, langs.get("ja"), "僕は")
        self.assertEqual(answer, transcript(0, 1))
        (method, url, auth, body, ctype), = fake.seen
        self.assertEqual((method, url, auth), ("POST", f"{RELAY}/relay/audio/transcriptions", f"Bearer {TOKEN}"))
        fields = form(body, ctype)
        self.assertEqual([k for k, _ in fields], ["model", "language", "response_format", "timestamp_granularities[]",
                                                  "timestamp_granularities[]", "prompt", "provider", "file"])
        # MAI's provider (Azure) is asked not to mask swear words, as the relay expects it to be asked
        self.assertEqual(dict(f for f in fields if f[0] == "provider")["provider"],
                         '{"options": {"azure": {"profanityFilterMode": "None"}}}')
        self.assertEqual(fields[-1][1][:4], b"RIFF")


def form(body: bytes, ctype: str) -> list[tuple[str, bytes | str]]:
    """A multipart body's fields in order: (name, text) or (name, a file's bytes)."""
    message = email.parser.BytesParser().parsebytes(f"Content-Type: {ctype}\r\n\r\n".encode() + body)
    out = []
    for part in message.get_payload():
        name = part.get_param("name", header="content-disposition")
        data = part.get_payload(decode=True)
        out.append((name, data if part.get_filename() else data.decode()))
    return out


class GrantTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.dir = Path(temp.name)
        self.env = self.dir / "env"
        self.env.write_text("CONVEX_DEPLOY_KEY='prod:x|deploy-key'\n")

    def test_the_grant_is_debug_grant_ts_s_answer_run_with_the_env_files_deploy_key(self):
        # A `node` that answers as debug-grant.ts would, with what it was given: its environment and its arguments.
        bin_dir = self.dir / "bin"
        bin_dir.mkdir()
        (bin_dir / "node").write_text('#!/bin/sh\nprintf \'{"token": "t", "expires": 1, "capUsd": 2, "relay": '
                                      '"https://r.modal.run", "url": "%s", "key": "%s", "cwd": "%s", "args": "%s"}\\n\' '
                                      '"$PUBLIC_CONVEX_URL" "$CONVEX_DEPLOY_KEY" "$(pwd -P)" "$*"\n')
        (bin_dir / "node").chmod(0o755)
        with patch.dict(os.environ, {"PATH": f"{bin_dir}:{os.environ['PATH']}"}):
            os.environ.pop("PUBLIC_CONVEX_URL", None)
            g = relay_client.grant(2, 30, env_file=self.env)
        self.assertEqual(g["key"], "prod:x|deploy-key")
        self.assertEqual(g["url"], relay_client.PROD_CONVEX)
        self.assertEqual(Path(g["cwd"]).resolve(), WEB.resolve())
        self.assertEqual(g["args"], "--import tsx scripts/debug-grant.ts --cap=2 --minutes=30")

    def test_a_grant_that_cant_be_minted_says_why(self):
        def ran(code=0, out="", err=""):
            return patch.object(relay_client.subprocess, "run",
                                return_value=subprocess.CompletedProcess([], code, out, err))
        cases = ((ran(1, "", "Uncaught ConvexError: The cap is more than $0 and at most $50.\n"),
                  "the grant could not be minted: Uncaught ConvexError: The cap is more than $0 and at most $50."),
                 (ran(0, "not json\n"), "debug-grant.ts answered no JSON"),
                 (ran(0, '{"token": "t", "expires": 1, "capUsd": 2, "relay": "http://plain"}\n'),
                  "answered something else than a grant"),
                 (ran(0, '{"token": "", "expires": 1, "capUsd": 2, "relay": "https://r"}\n'),
                  "answered something else than a grant"))
        for runner, said in cases:
            with self.subTest(said), runner, self.assertRaises(relay_client.GrantError) as raised:
                relay_client.grant(env_file=self.env)
            self.assertIn(said, str(raised.exception))
        with self.assertRaises(relay_client.GrantError) as raised:
            relay_client.grant(env_file=self.dir / "missing")
        self.assertIn("the deploy key in", str(raised.exception))

    def test_without_an_env_file_given_it_is_the_main_checkouts(self):
        with patch.object(launch, "main_checkout", return_value=self.dir), \
                patch.object(relay_client.subprocess, "run", return_value=subprocess.CompletedProcess(
                    [], 0, json.dumps(GRANT) + "\n", "")) as run:
            self.assertEqual(relay_client.grant(), GRANT)
        self.assertEqual(run.call_args.args[0][4:], [str(self.env), "--cap=5", "--minutes=60"])


SPEC = SimpleNamespace(key=MODEL, max_containers=2, scaledown_s=10, usd_per_s=0.001, chunk_s=30.0, context_s=2.0, pad_s=0.0,
                       star_lp=-2.0, blank=0, outputs=31, renorm=False, tail_s=0.0, wide=1.0)


def piece(seconds: float) -> bytes:
    """A CTC piece as the aligner sends one: `seconds` of 16 kHz mono silence as FLAC."""
    import numpy as np

    from learnsubs.ctc.pieces import flac
    return flac(np.zeros(round(16000 * seconds), dtype="float32"))


def ctc_relay(polls=1, status=None, failing=0):
    """A fake relay for CTC calls: a spawn answers a handle per batch ("h<n>"); a poll of it answers 202 `polls` times,
    then 502 `failing` times (the relay's answer when the call itself failed), then the batch's pieces back (each
    piece's bytes reversed). `status`: what a spawn answers instead (or a function of the request). `most`: how many
    calls had been spawned and not fetched at most."""
    state = SimpleNamespace(batches=[], polled={}, going=0, most=0)

    def answer(r):
        if r.method == "POST":
            if status:
                return status(r) if callable(status) else httpx.Response(status, json={"detail": "no"})
            batch, columns = relay.ctc_request(r.read(), SPEC.outputs)  # the relay's own parse of it
            state.batches.append((batch, columns))
            state.going += 1
            state.most = max(state.most, state.going)
            return httpx.Response(200, json={"call": f"h{len(state.batches) - 1}"})
        n = int(r.url.path.rsplit("/h", 1)[1])
        state.polled[n] = state.polled.get(n, 0) + 1
        if state.polled[n] <= polls:
            return httpx.Response(202)
        if state.polled[n] <= polls + failing:
            return httpx.Response(502, json={"detail": "Bad Gateway"})
        state.going -= 1
        pieces = [base64.b64encode(p[::-1]).decode() for p, _, _ in state.batches[n][0]]
        return httpx.Response(200, json={"pieces": pieces, "container": "c", "seconds": 1.5, "startup": None})
    return FakeRelay(answer), state


class RelayedAlignerTest(unittest.TestCase):
    def aligner(self):
        return relay_client.RelayedAligner(SPEC, {"<pad>": 0})

    def test_batches_are_spawned_through_the_relay_and_polled_at_most_max_containers_at_once(self):
        fake, state = ctc_relay(polls=2)
        batches = [[(piece(1 + k), 0, 16000 * (1 + k))] for k in range(5)]
        with through(fake):
            results = list(self.aligner().remote_results(batches, [0, 3, 7]))
        self.assertEqual([r["pieces"] for r in results], [[b[0][0][::-1]] for b in batches])
        self.assertEqual({k: v for k, v in results[0].items() if k != "pieces"},
                         {"container": "c", "seconds": 1.5, "startup": None})
        self.assertEqual([b for b, _ in state.batches], batches)
        self.assertEqual({tuple(c) for _, c in state.batches}, {(0, 3, 7)})
        self.assertEqual(state.most, SPEC.max_containers)
        self.assertEqual(state.polled, {k: 3 for k in range(5)})
        urls = {u.split("/relay/")[1].split("/h")[0] for _, u, _, _, _ in fake.seen}
        self.assertEqual(urls, {f"ctc/{MODEL}", "ctc/call"})
        self.assertEqual({a for _, _, a, _, _ in fake.seen}, {f"Bearer {TOKEN}"})

    def test_each_spawned_call_is_counted_at_the_relays_estimate(self):
        fake, _ = ctc_relay(polls=0)
        a = self.aligner()
        with through(fake):
            list(a.remote_results([[(piece(10), 0, 160000), (piece(5), 0, 80000)], [(piece(3), 0, 48000)]], [0, 3, 7]))
        want = relay.ctc_estimate(SPEC, 15) + relay.ctc_estimate(SPEC, 3)
        self.assertAlmostEqual(a.gpu_seconds * a.usd_per_s, want)  # what the job's align spend is
        self.assertAlmostEqual(a.estimated_usd, want)
        self.assertEqual(a.bill([]), f"; ${want:.4f} estimated, as the relay estimates it")

    def test_a_refused_spawn_isnt_retried_and_a_call_never_done_is_given_up(self):
        fake, _ = ctc_relay(status=402)
        a = self.aligner()
        with through(fake), self.assertRaises(RuntimeError) as raised:
            list(a.remote_results([[(piece(1), 0, 16000)]], [0, 3, 7]))
        self.assertIn("relayed alignment: 402", str(raised.exception))
        self.assertIn("the grant's cap is spent", str(raised.exception))
        self.assertEqual((len(fake.seen), a.gpu_seconds), (1, 0))  # nothing spawned, nothing counted
        from learnsubs.ctc import remote
        fake, _ = ctc_relay(polls=10 ** 6)
        with through(fake), patch.object(remote, "TIMEOUT_S", 0), patch.object(relay_client, "CTC_MARGIN_S", 0), \
                self.assertRaises(TimeoutError) as raised:
            list(self.aligner().remote_results([[(piece(1), 0, 16000)]], [0, 3, 7]))
        self.assertIn("a CTC call wasn't done 0 s after it was spawned", str(raised.exception))

    def test_a_call_that_failed_ends_alignment_after_a_few_polls_with_the_relays_answer(self):
        fake, state = ctc_relay(polls=1, failing=10 ** 6)
        with through(fake), self.assertRaises(RuntimeError) as raised:
            list(self.aligner().remote_results([[(piece(1), 0, 16000)]], [0, 3, 7]))
        self.assertEqual(str(raised.exception), 'relayed alignment: a CTC call\'s result: 502 {"detail":"Bad Gateway"}, '
                                                f"{relay_client.ATTEMPTS} times in a row")
        self.assertEqual(state.polled, {0: 1 + relay_client.ATTEMPTS})
        fake, state = ctc_relay(polls=1, failing=relay_client.ATTEMPTS - 1)  # fewer in a row: it goes on
        with through(fake):
            self.assertEqual(len(list(self.aligner().remote_results([[(piece(1), 0, 16000)]], [0, 3, 7]))), 1)

    def test_a_spawn_is_retried_only_when_the_relay_cant_have_spawned_it(self):
        def failing(error):
            def answer(r):
                raise error
            return answer
        def lost(r):  # the spawn answered with Modal's redirect, whose result URL can't be reached
            if r.method == "POST":
                return httpx.Response(303, headers={
                    "Location": f"{RELAY}/relay/ctc/{MODEL}?__modal_function_call_id=fc"})
            raise httpx.ConnectError("refused")
        for name, status, tries in (("the relay's own 502", lambda r: httpx.Response(502), relay_client.ATTEMPTS),
                                    ("no connection", failing(httpx.ConnectError("refused")), relay_client.ATTEMPTS),
                                    ("no answer", failing(httpx.ReadTimeout("slow")), 1)):
            fake, _ = ctc_relay(status=status)
            with self.subTest(name), through(fake), self.assertRaises(RuntimeError) as raised:
                list(self.aligner().remote_results([[(piece(1), 0, 16000)]], [0, 3, 7]))
            self.assertEqual(len(fake.seen), tries)
            self.assertIn("relayed alignment: 502", str(raised.exception))
        fake = FakeRelay(lost)
        with through(fake), self.assertRaises(RuntimeError) as raised:
            list(self.aligner().remote_results([[(piece(1), 0, 16000)]], [0, 3, 7]))
        self.assertEqual([m for m, *_ in fake.seen], ["POST", "GET"])  # spawned once, not again
        self.assertIn("relayed alignment: 502", str(raised.exception))

    @unittest.skipUnless(HAS_TORCH, "needs torch")
    def test_emissions_are_the_tables_of_the_pieces_the_relay_sent_back(self):
        import numpy as np

        from learnsubs.ctc import engine
        frames = []

        def answer(r):
            if r.method == "POST":
                batch, columns = relay.ctc_request(r.read(), SPEC.outputs)
                lp = []
                for _, _, keep in batch:
                    x = np.full((keep // 320, len(columns)), -float(len(frames) + 1), dtype=np.float16)
                    frames.append(len(x))
                    buf = io.BytesIO()
                    np.save(buf, x)
                    lp.append(base64.b64encode(buf.getvalue()).decode())
                answer.results.append(lp)
                return httpx.Response(200, json={"call": f"h{len(answer.results) - 1}"})
            n = int(r.url.path.rsplit("/h", 1)[1])
            return httpx.Response(200, json={"pieces": answer.results[n], "container": "c", "seconds": 1.0,
                                             "startup": 5.0})
        answer.results = []
        spec = SimpleNamespace(**{**vars(SPEC), "chunk_s": 1.0, "context_s": 0.0})
        a = relay_client.RelayedAligner(spec, {"<pad>": 0, "a": 1})
        with through(FakeRelay(answer)), patch.object(engine, "BATCH_S", 2.0), quiet():
            em, frame_s = a.emissions(np.zeros(16000 * 5, dtype="float32"), [0, 1])
        self.assertEqual((tuple(em.shape), frames), ((250, 5), [50] * 5))  # the two columns and the <star> added
        self.assertEqual([float(em[50 * k, 0]) for k in range(5)], [-1.0, -2.0, -3.0, -4.0, -5.0])
        self.assertAlmostEqual(frame_s, 0.02)
        self.assertAlmostEqual(a.gpu_seconds * a.usd_per_s, sum(relay.ctc_estimate(spec, s) for s in (2, 2, 1)))

    @unittest.skipUnless(HAS_TORCH, "needs torch (align.py)")
    def test_make_aligner_relays_the_remote_aligner_when_a_run_has_a_relay(self):
        from learnsubs import align
        with patch.object(align.streams, "load_vocab", return_value={"<pad>": 0}):
            with patch.dict(os.environ, {relay_client.URL_VAR: "http://127.0.0.1:1", relay_client.TOKEN_VAR: "s"}):
                self.assertIsInstance(align.make_aligner(langs.get("ja"), remote=True), relay_client.RelayedAligner)
            with patch.dict(os.environ, {relay_client.URL_VAR: "", relay_client.TOKEN_VAR: ""}):
                remote = align.make_aligner(langs.get("ja"), remote=True)
            self.assertNotIsInstance(remote, relay_client.RelayedAligner)
            self.assertTrue(remote.remote)


def provider_relay(refuse=None):
    """A fake relay answering the job's provider calls as debug_stubs' stubs do, each with its cost, and its CTC calls
    with even log-probs over the columns asked for, a frame each 20 ms of a piece's kept audio; `refuse`: a path
    (chat/completions, systemone, audio/transcriptions) answered 402 instead."""
    import numpy as np
    calls = []

    def answer(r):
        path = r.url.path.removeprefix("/relay/")
        if path.startswith("ctc/call/"):
            return httpx.Response(200, json={"pieces": calls[int(path.rsplit("/h", 1)[1])], "container": "c",
                                             "seconds": 1.0, "startup": 3.0})
        if path.startswith("ctc/"):
            batch, columns = relay.ctc_request(r.read(), REGISTRY[MODEL].outputs)
            out = []
            for _, _, keep in batch:
                buf = io.BytesIO()
                np.save(buf, np.full((keep // 320, len(columns)), -np.log(len(columns) + 1), dtype=np.float16))
                out.append(base64.b64encode(buf.getvalue()).decode())
            calls.append(out)
            return httpx.Response(200, json={"call": f"h{len(calls) - 1}"})
        if path == refuse:
            return httpx.Response(402, json={"detail": "the grant is spent, expired or locked"})
        if path == "audio/transcriptions":
            clip = dict(form(r.read(), r.headers["content-type"]))["file"]
            seconds = (len(clip) - clip.index(b"data") - 8) / 32000  # 16 kHz mono 16-bit, after its data header
            return httpx.Response(200, json=transcript(0, seconds))
        body = json.loads(r.read())
        if path == "systemone":
            return httpx.Response(200, json=jev_answer(body))
        prompt = body["messages"][0]["content"]
        return httpx.Response(200, json=gloss_answer(body) if " strings" in prompt else readings_answer(body))
    return FakeRelay(answer)


# node: a run's tracks are chosen by the site's own rules (inputs.choose runs web/scripts/choose-tracks.ts)
@unittest.skipUnless(HAS_FFMPEG and HAS_NODE, "needs ffmpeg, ffprobe, node and web/node_modules")
class RelayedRunTest(Served):
    def setUp(self):
        super().setUp()
        self.film = make_film(self.dir / "film.mkv")

    def main(self, *args, fake=None, minted=GRANT) -> tuple[int, str, str]:
        out, err = io.StringIO(), io.StringIO()
        mint = patch.object(relay_client, "grant", side_effect=minted) if isinstance(minted, Exception) else \
            patch.object(relay_client, "grant", return_value=minted)
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err), patch("sys.stdin", io.StringIO()), \
                mint as self.minted, patch.object(relay_client.Forwarder, "transport", (fake or FakeRelay()).transport()), \
                patch.dict(os.environ, {"OPENROUTER_API_KEY": "sk-local-unused", "HF_HUB_OFFLINE": "1"}):
            code = cli.main([str(self.film), f"--runs={self.runs}", *args])
        return code, out.getvalue(), err.getvalue()

    def test_a_relayed_run_pays_through_the_relay_and_keeps_no_token(self):
        fake = provider_relay()
        with quiet():
            code, out, err = self.main("--relay", "--cap=2", "--minutes=30", "--source=transcript", "--from=0",
                                       "--to=12", fake=fake)
        self.assertEqual(code, 0, out)
        self.minted.assert_called_once_with(cap_usd=2.0, minutes=30.0)
        paths = {u.removeprefix(f"{RELAY}/relay/") for _, u, _, _, _ in fake.seen}
        self.assertEqual(paths, {"audio/transcriptions", "chat/completions", "systemone"})
        self.assertEqual({a for _, _, a, _, _ in fake.seen}, {f"Bearer {TOKEN}"})
        self.assertIn("relayed, under a grant of $2 until 2025-11-15T11:00:00+00:00; alignment relay\n", out)
        b = self.runs / "film" / "bundle"
        self.assertEqual(bundle.validate(b), [])
        manifest = json.loads((b / "manifest.json").read_text())
        o = manifest["options"]
        self.assertEqual((o["relay"], o["capUsd"], o["expires"], o["align"]),
                         (True, 2, "2025-11-15T11:00:00+00:00", "relay"))
        self.assertNotIn("localAlign", o)
        self.assertGreater(sum(s["usd"] for s in manifest["stages"]), 0)  # the relayed answers' usage.cost, as locally
        files = [p for p in (self.runs / "film").rglob("*") if p.is_file()]
        self.assertTrue(any(p.name == "job.json" for p in files) and any(p.name == "trace.jsonl" for p in files))
        self.assertEqual([p for p in files if TOKEN.encode() in p.read_bytes()], [])
        self.assertNotIn(TOKEN, out + err)
        self.assertNotIn(relay_client.URL_VAR, os.environ)
        align = next(s for s in manifest["stages"] if s["id"] == "align")
        self.assertNotIn("estimated", align)

    @unittest.skipUnless(HAS_TORCH and HAS_VOCAB, "needs torch, torchaudio and the model's vocabulary in the HF cache")
    def test_a_relayed_subtitles_run_aligns_on_the_ctc_app_through_the_relay_and_counts_its_estimate(self):
        fake = provider_relay()
        with quiet():
            code, out, err = self.main("--relay", "--source=subtitles", "--from=0", "--to=12", fake=fake)
        self.assertEqual(code, 0, out + err)
        spawned = [b for m, u, _, b, _ in fake.seen if u == f"{RELAY}/relay/ctc/{MODEL}"]
        self.assertEqual(len(spawned), 1)  # 12 s: one 30 s piece, one call
        audio_s = relay.ctc_seconds(REGISTRY[MODEL], relay.ctc_request(spawned[0], REGISTRY[MODEL].outputs)[0])
        self.assertAlmostEqual(audio_s, 12, delta=0.1)
        b = self.runs / "film" / "bundle"
        self.assertEqual(bundle.validate(b), [])
        manifest = json.loads((b / "manifest.json").read_text())
        align = next(s for s in manifest["stages"] if s["id"] == "align")
        self.assertEqual((align["state"], align["estimated"]), ("done", ["usd"]))
        # the relay's estimate of the call, with the reading aids' cost (readings_answer's)
        self.assertGreaterEqual(align["usd"], round(relay.ctc_estimate(REGISTRY[MODEL], audio_s), 6))
        self.assertEqual([s["id"] for s in manifest["stages"] if "estimated" in s], ["align"])
        files = [p for p in (self.runs / "film").rglob("*") if p.is_file()]
        self.assertEqual([p for p in files if TOKEN.encode() in p.read_bytes()], [])
        self.assertNotIn(TOKEN, out + err)

    def test_local_align_keeps_alignment_on_the_cpu(self):
        with patch.object(launch.run, "run") as ran, quiet():
            self.main("--relay", "--local-align", "--source=transcript", "--to=3")
        self.assertEqual(ran.call_args.kwargs["local_align"], True)
        self.assertEqual(ran.call_args.args[1]["align"], "local")
        self.minted.assert_called_once_with(cap_usd=5, minutes=60)
        with patch.object(launch.run, "run") as ran, quiet():
            self.main("--relay", "--source=transcript", "--to=3")
        self.assertEqual(ran.call_args.kwargs["local_align"], False)

    def test_a_402_ends_the_run_with_what_it_might_be(self):
        with quiet():
            code, out, _ = self.main("--relay", "--source=transcript", "--to=12", fake=provider_relay("systemone"))
        self.assertEqual(code, 1)
        self.assertIn(f"error: {relay_client.REFUSED[402]}\n", out)
        manifest = json.loads((self.runs / "film" / "bundle" / "manifest.json").read_text())
        self.assertEqual((manifest["state"], manifest["launch"]["error"]), ("failed", relay_client.REFUSED[402]))

    def test_a_grant_that_cant_be_minted_refuses_the_run_before_anything_is_made(self):
        code, _, err = self.main("--relay", "--source=transcript", minted=relay_client.GrantError("no deploy key"))
        self.assertEqual((code, err), (1, "refused: no deploy key\n"))
        self.assertFalse(self.runs.exists())

    def test_the_server_refuses_a_grant_past_convexs_maxima_or_one_that_cant_be_minted(self):
        self.serve()
        for asked, said in (({"cap": 60}, "--cap is more than $0 and at most $50, not 60"),
                            ({"minutes": 0}, "--minutes is more than 0 and at most 240, not 0"),
                            ({"cap": True}, "cap can't be True")):
            with self.subTest(asked):
                status, _, body = self.request("POST", "/runs", {"film": str(self.film), "relay": True, **asked})
                self.assertEqual((status, json.loads(body)), (400, {"error": said}))
        with patch.object(relay_client, "grant", side_effect=relay_client.GrantError("no deploy key")) as mint:
            status, _, body = self.request("POST", "/runs", {"film": str(self.film), "relay": True, "cap": 3,
                                                             "source": "transcript"})
        self.assertEqual((status, json.loads(body)), (400, {"error": "no deploy key"}))
        mint.assert_called_once_with(cap_usd=3, minutes=60)
        self.assertFalse(self.runs.exists())


if __name__ == "__main__":
    unittest.main()
