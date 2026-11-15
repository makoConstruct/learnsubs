"""--relay: a local run's paid calls made with the deployed site's provider key, through the relay on the pipeline's
Modal app (learnsubs/relay.py, serve.relay), under a grant minted in Convex with the deployment's admin key.

grant() mints the grant (web/scripts/debug-grant.ts, with the main checkout's env file): its token, expiry, cap and the
relay's URL. relayed(grant) is the run's way to the relay while it lasts: a forwarder on 127.0.0.1 that
LEARNSUBS_RELAY_URL and LEARNSUBS_RELAY_TOKEN name (with a secret of its own), so the provider modules reach it through
credentials.provider() as they would OpenRouter, unchanged. It sends each request on to the relay with the grant's
token, which is therefore never in the run's environment, files or logs, and:

- follows Modal's answer to a web request still running after 150 s, a 303 to a result URL, with a GET (httpx's
  follow_redirects, which sends the Authorization header on only to the relay's own host), and asks that URL again
  while it answers 202. A client's own timeout bounds its call as it does against OpenRouter.
- answers a 502 of its own when the relay gives no answer, marked (FORWARDER) with whether the request reached it.
- ends the run's paid calls at the relay's first 401 (the grant expired, or its token isn't the deployment's) or 402
  (the grant is spent or locked, or the site's locks are on): that call and every later one are answered with the same
  refusal, which says which it might be, and `refused` holds it for the launcher to end the run with.

RelayedAligner is the CTC aligner with its GPU step through the relay (POST /relay/ctc/<model>, then GET
/relay/ctc/call/<handle> until it is done). Its gpu_seconds, which the job's align spend is, are the relay's estimate
for each call it spawns (relay.ctc_estimate, which the relay reports to the site, logging a report that fails), which
the trace notes (align.estimate) so the bundle marks it."""
import base64
import contextlib
import hmac
import json
import os
import secrets
import subprocess
import threading
import time
from collections import deque
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from ..ctc.engine import CtcAligner
from ..relay import CAPS
from .inputs import WEB

URL_VAR, TOKEN_VAR = "LEARNSUBS_RELAY_URL", "LEARNSUBS_RELAY_TOKEN"
DEFAULT_CAP_USD, DEFAULT_MINUTES = 5, 60  # web/convex/debug.ts GRANT's defaults
MAX_CAP_USD, MAX_MINUTES = 50, 240  # and its maxima
PROD_CONVEX = "https://usable-guineapig-437.convex.cloud"  # as package.json's :prod scripts default it
# The env file is sourced as package.json's watch-job:prod sources ../env, then the script is run with the flags.
GRANT_SCRIPT = ('set -a; . "$1"; set +a; shift; : "${PUBLIC_CONVEX_URL:=' + PROD_CONVEX + '}"; export PUBLIC_CONVEX_URL; '
                'exec node --import tsx scripts/debug-grant.ts "$@"')
HOP_S = 330  # one request to the relay: Modal redirects at 150 s, and the relay holds a call for up to 300 s
RESULT_WAIT_S = 1800  # how long a result URL answering 202 is asked again
POLL_S = 2.0
CTC_MARGIN_S = 120  # past the CTC app's own timeout, before a relayed CTC call is given up
ATTEMPTS = 4  # a spawn's tries, and a poll's failures in a row before the call is given up
# The header on an answer the forwarder made itself because the relay gave none: "unreached" when the request never
# reached the relay (it couldn't connect), "unanswered" when it may have (it went unanswered, or was answered with a
# redirect to a result that couldn't be fetched), so may have been acted on.
FORWARDER = "X-Learnsubs-Forwarder"
REFUSED = {
    401: "the relay refused the grant (401): it has expired (a grant lasts --minutes, 60 by default) or its token isn't "
         "the deployment's; run again for a new grant",
    402: "the relay refused the call (402): the grant's cap is spent, the grant is locked (an answer came without its "
         "cost), or the site's locks are on (lockAll, or lockTranscribe for a transcription; see /console)",
}


class GrantError(RuntimeError):
    """A grant that could not be minted, saying why."""


def grant(cap_usd: float = DEFAULT_CAP_USD, minutes: float = DEFAULT_MINUTES, *, env_file: Path | None = None) -> dict:
    """A new grant of `cap_usd` for `minutes`: {"token", "expires" (ms since 1970), "capUsd", "relay" (its URL)}, from
    web/scripts/debug-grant.ts run with the main checkout's env file (its deploy key); GrantError, saying why, if there
    is none."""
    from .launch import main_checkout
    env_file = Path(env_file) if env_file else main_checkout() / "env"
    if not env_file.is_file():
        raise GrantError(f"--relay mints its grant with the deploy key in {env_file}, which isn't there")
    try:
        done = subprocess.run(["sh", "-c", GRANT_SCRIPT, "sh", str(env_file), f"--cap={cap_usd}", f"--minutes={minutes}"],
                              cwd=WEB, capture_output=True, text=True, timeout=120)
    except (OSError, subprocess.SubprocessError) as e:
        raise GrantError(f"the grant could not be minted: {type(e).__name__}: {e}") from None
    said = [line for line in done.stderr.splitlines() if line.strip()]
    if done.returncode:
        raise GrantError(f"the grant could not be minted: {said[-1][:500] if said else f'exit {done.returncode}'}")
    try:
        g = json.loads(done.stdout.strip().splitlines()[-1])
    except (ValueError, IndexError):
        raise GrantError("the grant could not be minted: debug-grant.ts answered no JSON") from None
    if not (isinstance(g, dict) and isinstance(g.get("token"), str) and g["token"]
            and type(g.get("expires")) in (int, float) and type(g.get("capUsd")) in (int, float)
            and isinstance(g.get("relay"), str) and g["relay"].startswith("https://")):
        raise GrantError("the grant could not be minted: debug-grant.ts answered something else than a grant")
    return g


@contextlib.contextmanager
def relayed(g: dict):
    """The run's provider calls through the relay under grant `g` while it lasts (a Forwarder, which it yields), with
    LEARNSUBS_RELAY_URL and LEARNSUBS_RELAY_TOKEN naming it; they are as they were after."""
    forwarder = Forwarder(g["relay"], g["token"]).start()
    saved = {k: os.environ.get(k) for k in (URL_VAR, TOKEN_VAR)}
    os.environ[URL_VAR], os.environ[TOKEN_VAR] = forwarder.url, forwarder.secret
    try:
        yield forwarder
    finally:
        for k, v in saved.items():
            if v is None:
                os.environ.pop(k, None)
            else:
                os.environ[k] = v
        forwarder.close()


class Forwarder:
    """The relay at `relay_url` (https://...modal.run), from 127.0.0.1: what reaches /relay/<path> here with this
    forwarder's own secret as bearer is sent there with `token` (see the module's docstring). `refused`: the relay's
    first refusal of the grant (a REFUSED message), or None."""

    transport = None  # the httpx transport to the relay (tests set a fake relay)

    def __init__(self, relay_url: str, token: str):
        import httpx
        self.relay, self.token, self.secret = relay_url.rstrip("/"), token, secrets.token_urlsafe(32)
        self.refused, self.refusal = None, None
        self.client = httpx.Client(follow_redirects=True, transport=self.transport,
                                   timeout=httpx.Timeout(HOP_S, connect=30))
        self.server = ThreadingHTTPServer(("127.0.0.1", 0), self.handler())
        self.server.daemon_threads = True
        self.url = f"http://127.0.0.1:{self.server.server_address[1]}"

    def start(self) -> "Forwarder":
        threading.Thread(target=self.server.serve_forever, name="debug-relay", daemon=True).start()
        return self

    def close(self) -> None:
        self.server.shutdown()
        self.server.server_close()
        self.client.close()

    def forward(self, method: str, path: str, ctype: str | None,
                body: bytes | None) -> tuple[int, str | None, bytes, dict]:
        """(status, content type, body, other headers) of the relay's answer to `method` `path` (/relay/...)."""
        import httpx
        if self.refusal:
            return self.refusal
        auth = {"Authorization": f"Bearer {self.token}"}
        asked = self.client.build_request(method, self.relay + path, content=body,
                                          headers={**auth, **({"Content-Type": ctype} if ctype else {})})
        try:
            r = self.client.send(asked)
            waited, redirected = time.monotonic() + RESULT_WAIT_S, bool(r.history)
            while r.status_code == 202 and redirected and time.monotonic() < waited:  # a result URL, not yet done
                time.sleep(POLL_S)
                r = self.client.get(r.url, headers=auth if origin(r.url) == origin(httpx.URL(self.relay)) else None)
        except httpx.HTTPError as e:  # as a gateway would: the modules retry a 502 as they retry a transport error
            # Unreached only if the request that failed is the one asked, not a redirect's or a poll's after an answer
            connect = isinstance(e, (httpx.ConnectError, httpx.ConnectTimeout))
            reached = "unreached" if connect and e.request is asked else "unanswered"
            return (502, "application/json", json.dumps({"error": f"the relay didn't answer: {type(e).__name__}"}).encode(),
                    {FORWARDER: reached})
        if r.status_code in REFUSED:
            self.refused = REFUSED[r.status_code]
            self.refusal = r.status_code, "application/json", json.dumps({"error": self.refused}).encode(), {}
            return self.refusal
        return r.status_code, r.headers.get("content-type"), r.content, {}

    def handler(self):
        forwarder = self

        class Handler(BaseHTTPRequestHandler):
            protocol_version = "HTTP/1.1"

            def log_message(self, *args):
                pass

            def answer(self, status: int, ctype: str | None, body: bytes, headers: dict | None = None) -> None:
                try:
                    self.send_response(status)
                    if ctype:
                        self.send_header("Content-Type", ctype)
                    for k, v in (headers or {}).items():
                        self.send_header(k, v)
                    self.send_header("Content-Length", str(len(body)))
                    self.end_headers()
                    self.wfile.write(body)
                except OSError:  # the client gave up waiting
                    self.close_connection = True

            def body(self) -> bytes | None:
                """The request's body (by its length, or chunked); None for one past the relay's largest."""
                if self.headers.get("Transfer-Encoding", "").lower() == "chunked":
                    chunks, size = [], 0
                    while (n := int(self.rfile.readline().split(b";")[0].strip() or b"0", 16)):
                        size += n
                        if size > CAPS["ctc"]:
                            return None
                        chunks.append(self.rfile.read(n))
                        self.rfile.readline()
                    while self.rfile.readline() not in (b"\r\n", b"\n", b""):  # trailers
                        pass
                    return b"".join(chunks)
                length = int(self.headers.get("Content-Length") or 0)
                return None if length > CAPS["ctc"] else self.rfile.read(length)

            def handle_one(self, method: str) -> None:
                given = self.headers.get("Authorization", "")
                if not hmac.compare_digest(given.encode(), f"Bearer {forwarder.secret}".encode()):
                    self.close_connection = True
                    return self.answer(403, None, b"")
                if not self.path.startswith("/relay/"):
                    self.close_connection = True
                    return self.answer(404, None, b"")
                body = self.body() if method == "POST" else None
                if method == "POST" and body is None:
                    self.close_connection = True
                    return self.answer(413, None, b"")
                self.answer(*forwarder.forward(method, self.path, self.headers.get("Content-Type"), body))

            def do_POST(self):
                self.handle_one("POST")

            def do_GET(self):
                self.handle_one("GET")

        return Handler


def origin(url) -> tuple:
    """An httpx.URL's scheme, host and port, which say whether two URLs are one site's."""
    return url.scheme, url.host, url.port


class RelayedAligner(CtcAligner):
    """The CTC aligner whose GPU step is the deployed CTC app's, called through the relay (credentials.provider(): the
    run's Forwarder) instead of Modal's client: each batch is posted to /relay/ctc/<model>, at most the model's
    max_containers at once, and its handle polled until it is done, for at most the CTC app's timeout and a margin.
    Its gpu_seconds are the GPU seconds of the relay's estimate for each call it spawns, added as it is spawned, so the
    job's align spend is what the relay counts against the grant (when its report reaches the site)."""

    def __init__(self, spec, vocab: dict[str, int]):
        super().__init__(spec, vocab, remote=True)
        self.estimated_usd = 0.0

    def remote_results(self, batches: list, columns: list[int] | None):
        import httpx

        from ..credentials import provider
        base, token = provider()
        with httpx.Client(base_url=base + "/", timeout=httpx.Timeout(HOP_S, connect=30),
                          headers={"Authorization": f"Bearer {token}"}) as client:
            todo, going = iter(batches), deque()

            def spawn_next():
                if (batch := next(todo, None)) is not None:
                    going.append((self.spawn(client, batch, columns), time.monotonic()))

            for _ in range(self.spec.max_containers):
                spawn_next()
            while going:
                handle, spawned = going.popleft()
                result = self.fetch(client, handle, spawned)
                spawn_next()
                yield result

    def bill(self, calls: list[dict]) -> str:
        return f"; ${self.estimated_usd:.4f} estimated, as the relay estimates it"

    def spawn(self, client, batch: list, columns: list[int] | None) -> str:
        """The handle of the CTC call the relay spawned on `batch`, its estimate added to gpu_seconds. Retried only
        when the request can't have reached the relay (no connection) or the relay answered a 5xx itself (it spawns
        nothing then), never after the relay may have spawned it."""
        import httpx

        from .. import relay, trace
        audio_s = relay.ctc_seconds(self.spec, batch)
        body = {"batch": [[base64.b64encode(piece).decode(), pre, keep] for piece, pre, keep in batch],
                "columns": columns}
        for attempt in range(ATTEMPTS):
            if attempt:
                time.sleep(POLL_S * 2 ** attempt)
            try:
                r = client.post(f"ctc/{self.spec.key}", json=body)
            except httpx.ConnectError as e:  # the forwarder, on this machine, wasn't reached
                error = type(e).__name__
                continue
            marked = r.headers.get(FORWARDER)
            if r.status_code >= 500 and marked in (None, "unreached"):
                error = f"{r.status_code} {r.text[:300]}"
                continue
            if r.status_code != 200:
                raise RuntimeError(f"relayed alignment: {r.status_code} {r.text[:300]}")
            usd = relay.ctc_estimate(self.spec, audio_s)
            self.estimated_usd += usd
            self.gpu_seconds += usd / self.usd_per_s
            trace.note("align.estimate", usd=round(usd, 6), audio_s=round(audio_s, 3))
            return r.json()["call"]
        raise RuntimeError(f"relayed alignment: {error}, {ATTEMPTS} times")

    def fetch(self, client, handle: str, spawned: float) -> dict:
        """The call's result as remote._call returns it (its pieces as bytes), polled every POLL_S while the relay
        answers 202 (or fails to answer), for at most the CTC app's timeout and CTC_MARGIN_S from its spawning."""
        import httpx

        from ..ctc.remote import TIMEOUT_S
        limit, failures = TIMEOUT_S + CTC_MARGIN_S, 0
        while True:
            try:
                r = client.get(f"ctc/call/{handle}")
                status, said = r.status_code, f"{r.status_code} {r.text[:300]}"
            except httpx.TransportError as e:
                status, said = None, type(e).__name__
            if status == 200:
                res = r.json()
                return {**res, "pieces": [base64.b64decode(p) for p in res["pieces"]]}
            if status == 202:
                failures = 0
                if time.monotonic() - spawned > limit:
                    raise TimeoutError(f"relayed alignment: a CTC call wasn't done {limit} s after it was spawned (the "
                                       f"CTC app's timeout is {TIMEOUT_S} s)")
                time.sleep(POLL_S)
                continue
            if status is not None and status < 500:
                raise RuntimeError(f"relayed alignment: {said}")
            failures += 1  # a 5xx (the relay's 502 when the call itself failed) or no answer
            if failures >= ATTEMPTS:
                raise RuntimeError(f"relayed alignment: a CTC call's result: {said}, {ATTEMPTS} times in a row")
            time.sleep(POLL_S * 2 ** failures)
