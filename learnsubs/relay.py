"""The relay: a web endpoint of the pipeline's Modal app (serve.relay, apart from the site's serve.web) through which
a local debugging run makes provider calls with this deployment's key, which never leaves Modal. Each call
carries a grant's token from Convex (web/convex/debug.ts) and its cost is reported back there (/pipeline/debug), which
says whether the grant may go on.

Modal's documentation (modal.com/docs, read 2026-11-15): a web endpoint's HTTP request may take at most 150 s; one still
running then is answered with a 303 redirect to a result URL that blocks until the call ends (a client follows up to its
redirect limit: 20 in browsers, 4 in urllib; httpx needs follow_redirects), and a function's own timeout defaults to
300 s. Long work is spawned instead: `.spawn()` returns a call whose `object_id` the client polls, rebuilt with
`modal.FunctionCall.from_id(id).get(timeout=0)`, which raises TimeoutError while it runs; results are kept 7 days, then
OutputExpiredError. So a provider call is forwarded while the client waits (a gloss call past 150 s is the redirect,
which the client follows), and a CTC batch is spawned and polled.

How far a grant can overrun its cap: Convex's check before each call sees only spend already reported, so a grant can
overrun by the calls in flight when it reaches its cap times what each costs: at most serve.relay's max_containers (2)
x 32 inputs, 64 calls. A debugging run asks at most 8 gloss requests at once, 16 for readings, 8 for influence and 4
CTC batches: 36 if all four overlapped. Each costs at most what one of the pipeline's own could: a request is refused
(400, before the check, so nothing is sent or reported) unless it is one the pipeline could send, checked field by
field: a chat request only gloss's model (which readings posts with too), with the fields gloss and readings send,
their messages' shape (text from the user: no content parts, which the provider would fetch and bill beyond the
request's size) and max_tokens, which they always send, at most the larger of theirs; a Jev request only jev's
model, with at most its MAX_QUESTIONS questions; a transcription only by a transcriber the languages name, in
transcribe_clip's form; each at most its CAPS in size.
(learnsubs/llm_influence.py, an experiment and no part of a job, also asks a model the pipeline doesn't: refused.)

What is reported: a provider call's usage.cost once it answers. A 2xx answer without one locks the grant (Convex records
no spend for it, and refuses the grant's next call), unless it is the provider's error in a 200 (a JSON object with an
`error` that isn't null or empty), which did no paid work and is reported as nothing; the pipeline's own requests
always get usage.cost, and requests that would not, asking to stream or for another format, are refused before they
are sent. A CTC call's estimate is reported when it is spawned. What is not reported: a provider call that got no answer
(a transport error or timeout, which the provider may still bill), and a report still undelivered after its retries,
which is logged with the grant's id.

Standard library only at module level: `modal deploy` loads serve.py, which imports this, without the pipeline's
packages; fastapi, httpx and modal are imported where they are used.
"""
import base64
import hashlib
import hmac
import json
import math
import re
import time
from urllib.parse import urlsplit

PATHS = ("chat/completions", "audio/transcriptions", "systemone")
KINDS = dict(zip(PATHS, ("gloss", "transcribe", "influence")))
PROVIDER = "https://openrouter.ai/api/v1"
PROVIDER_TIMEOUT_S = 300  # readings' own client timeout, the longest of the four modules
# What the pipeline's requests ask for, which tests/test_relay.py holds equal to the pipeline's own (a change there
# fails that test rather than having relayed runs refused). chat/completions: gloss.MODEL, which readings posts with too; the
# fields gloss and readings send (readings adds a seed when it asks again), so none that streams (its answer has no
# usage.cost), names models to fall back on, adds a paid plugin or picks a provider; messages as they write them, each
# {"role", "content"} with a role of CHAT_ROLES and text as its content (not content parts: a file, image or audio the
# provider would fetch and bill); and max_tokens, which they always send, at most readings' 16000 (gloss asks 8000).
CHAT_MODELS = ("deepseek/deepseek-v4.1-flash-1017",)
# The one provider field they send (gloss.EXTRA): providers to ignore, exactly; nothing that picks one or falls back.
CHAT_PROVIDER = {"ignore": ["alibaba", "baidu", "streamlake", "siliconflow", "antdigital"]}
CHAT_ROLES = ("user",)
MAX_TOKENS = 16000
# systemone: jev.MODEL, and no more than jev.MAX_QUESTIONS questions, which jev.Jev.ask splits a longer ask into.
JEV_MODEL = "jev-latest"
MAX_QUESTIONS = 200
JSON_FIELDS = {"chat/completions": ("model", "messages", "response_format", "temperature", "max_tokens", "reasoning",
                                    "seed", "provider"),
               "systemone": ("model", "state", "questions")}
JSON_PATHS = tuple(JSON_FIELDS)  # requests the relay reads and checks
# audio/transcriptions: the transcribers the languages name (each spoken language's `transcriber` in langs).
TRANSCRIBERS = ("elevenlabs/scribe-v2", "microsoft/mai-transcribe-2", "qwen/qwen3-asr-1.7b")
# A transcription request's form, as learnsubs/transcribe.py's transcribe_clip sends it: a WAV clip; the model, the
# language, verbose_json (a text, srt or vtt answer has no usage.cost) and the timestamps it asks for; its prompt; and
# what its model's provider is asked beside it, exactly transcribe.PROVIDER_OPTIONS's for that model (MAI's: Azure's
# profanity filter off) and nothing else: a `provider` field could otherwise route or configure the request.
TRANSCRIPTION_FIELDS = ("model", "language", "response_format", "timestamp_granularities[]", "prompt", "provider")
PROVIDER_OPTIONS = {"microsoft/mai-transcribe-2": '{"options": {"azure": {"profanityFilterMode": "None"}}}'}
GRANULARITIES = ("word", "segment")
MB = 1024 * 1024
# The most a request may send: a gloss or influence request is text; a transcription clip is a WAV of a few minutes; a
# CTC batch is engine.per_call FLAC pieces of chunk_s plus context and silence, in base64.
CAPS = {"chat/completions": 4 * MB, "systemone": 4 * MB, "audio/transcriptions": 64 * MB, "ctc": 64 * MB}
MODEL = r"[a-z0-9-]+"  # a ctc.models.REGISTRY key
HANDLE = re.compile(rf"({MODEL})\.([A-Za-z0-9_-]+)\.([0-9a-f]{{64}})")
# A CTC call's spend, reported when it is spawned, as an estimate that errs high (the call's own record, remote._call's,
# isn't seen until a client fetches it, and may never be). Run: web/convex/estimator.ts measured about 2.5 s of T4 a
# minute of audio on cold prod jobs; this is four times that. Startup: estimator.ts measured a container's 14.5 s;
# this allows four times that for a larger model, and charges it, with the spec's scaledown_s idle wait, on every call,
# where engine.billed charges them once per container started. Priced at the spec's usd_per_s, as the aligner is.
RUN_S_PER_AUDIO_S = 4 * 2.5 / 60
STARTUP_S = 60.0


def _sign(secret: str, text: str) -> str:
    return hmac.new(secret.encode(), text.encode(), hashlib.sha256).hexdigest()


def verify(token: str, secret: str, now: float) -> dict:
    """The token's payload {"g": grant id, "e": expiry in ms, "u": the deployment's site URL}, if it is signed with
    `secret` (debug.ts tokenFor) and hasn't expired at `now` (seconds since 1970); else PermissionError."""
    body, dot, signature = token.partition(".")
    if not body or not dot or not signature.isascii() or not hmac.compare_digest(signature.encode(),
                                                                                  _sign(secret, body).encode()):
        raise PermissionError("bad token")
    try:
        claims = json.loads(base64.urlsafe_b64decode(body + "=" * (-len(body) % 4)))
    except ValueError:  # bad base64 (binascii.Error), JSON or UTF-8
        raise PermissionError("bad token") from None
    if not (isinstance(claims, dict) and isinstance(claims.get("g"), str) and isinstance(claims.get("u"), str)
            and type(claims.get("e")) in (int, float) and math.isfinite(claims["e"])):
        raise PermissionError("bad token")
    if now * 1000 >= claims["e"]:
        raise PermissionError("expired token")
    return {"g": claims["g"], "e": claims["e"], "u": claims["u"]}


def site_of(u, configured: str | None) -> str:
    """Where spend is reported: the token's `u`, which must be a Convex site over https (and the deployment's own when
    it is configured), without a trailing slash; else PermissionError."""
    if not isinstance(u, str):
        raise PermissionError("bad site")
    u = u.rstrip("/")
    if configured:
        if u != configured.rstrip("/"):
            raise PermissionError("another site")
        return u
    try:
        s = urlsplit(u)
        port = s.port
    except ValueError:
        raise PermissionError("bad site") from None
    host = s.hostname or ""
    if (s.scheme != "https" or port is not None or s.username is not None or s.path or s.query or s.fragment
            or "#" in u or "?" in u or s.netloc != host or not re.fullmatch(r"[a-z0-9-]+\.convex\.site", host)):
        raise PermissionError("bad site")
    return u


def allowed(raw_path: str, query: str) -> str | None:
    """The provider path a request's raw path asks for, if it is one of PATHS exactly with no query; else None."""
    if query or any(s in raw_path for s in ("..", "//", "?", "%")) or not raw_path.startswith("/relay/"):
        return None
    path = raw_path[len("/relay/"):]
    return path if path in PATHS else None


def kind(path: str) -> str:
    """The spend kind of a provider path, as the job's spend events name it."""
    return KINDS[path]


def _usage_cost(response_json) -> float | None:
    usage = response_json.get("usage") if isinstance(response_json, dict) else None
    c = usage.get("cost") if isinstance(usage, dict) else None
    return float(c) if type(c) in (int, float) and math.isfinite(c) and c >= 0 else None


def cost(path: str, response_json) -> float:
    """What a provider call cost: its usage.cost, or 0 when there isn't a finite non-negative number there."""
    c = _usage_cost(response_json)
    return 0.0 if c is None else c


def ctc_seconds(spec, batch: list[tuple[bytes, int, int]]) -> float:
    """The seconds of audio a CTC batch holds, decoded as the CTC app decodes it (soundfile); ValueError for more pieces
    than engine.per_call, or a piece that isn't 16 kHz mono FLAC of at most the spec's chunk_s with its context and
    silence either side."""
    import io

    import soundfile as sf

    from .ctc.engine import per_call
    from .ctc.pieces import SR
    if len(batch) > per_call(spec):
        raise ValueError("too many pieces")
    longest, frames = round((spec.chunk_s + 2 * (spec.context_s + spec.pad_s)) * SR), 0
    for piece, _, _ in batch:
        try:
            with sf.SoundFile(io.BytesIO(piece)) as f:
                if f.format != "FLAC" or f.samplerate != SR or f.channels != 1:
                    raise ValueError("not 16 kHz mono FLAC")
                n = len(f.read(longest + 1, dtype="float32"))  # one frame past the most, so none is decoded whole
        except (RuntimeError, TypeError) as e:  # soundfile's LibsndfileError is a RuntimeError
            raise ValueError(type(e).__name__) from None
        if n > longest:
            raise ValueError("a piece too long")
        frames += n
    return frames / SR


def ctc_estimate(spec, audio_s: float) -> float:
    """What a CTC call on `audio_s` seconds of audio is reported to cost (RUN_S_PER_AUDIO_S, STARTUP_S)."""
    return (audio_s * RUN_S_PER_AUDIO_S + STARTUP_S + spec.scaledown_s) * spec.usd_per_s


def _handled(grant: str, model: str, call_id: str) -> str:
    """What a handle signs: a line apart from a token's body, which has no newline."""
    return f"ctc\n{grant}\n{model}\n{call_id}"


def ctc_handle(secret: str, grant: str, model: str, call_id: str) -> str:
    """The handle a client polls a spawned CTC call by: signed for its grant, so a token opens only its own calls (not
    any call in the workspace, a prod job's included) and the model, which prices it, can't be swapped."""
    return f"{model}.{call_id}.{_sign(secret, _handled(grant, model, call_id))}"


def open_handle(secret: str, grant: str, handle: str) -> tuple[str, str]:
    """(model, call id) of a handle ctc_handle made for `grant`; else PermissionError."""
    m = HANDLE.fullmatch(handle)
    if not m or not hmac.compare_digest(m[3], _sign(secret, _handled(grant, m[1], m[2]))):
        raise PermissionError("bad handle")
    return m[1], m[2]


def ctc_request(body: bytes, outputs: int) -> tuple[list[tuple[bytes, int, int]], list[int]]:
    """A CTC request's (batch, columns), as remote's logprobs takes them, from its JSON {"batch": [[FLAC in base64, pre,
    keep], ...], "columns": [ids]}; ValueError if it isn't that, or if the columns aren't distinct ids of the model's
    `outputs` (ctc.models.ModelSpec.outputs), which bounds what a call computes and sends back. Columns null or left
    out, the whole table, are refused: the engine always names its columns, and a piece's whole table is about 35 MB
    over the registered model's 10,288 outputs (2026-11-25)."""
    def count(x):
        return type(x) is int and x >= 0
    req = json.loads(body)
    batch, columns = (req.get("batch"), req.get("columns")) if isinstance(req, dict) else (None, None)
    if not (isinstance(batch, list) and batch and all(isinstance(p, list) and len(p) == 3 and isinstance(p[0], str)
                                                      and count(p[1]) and count(p[2]) for p in batch)):
        raise ValueError("batch")
    if not (isinstance(columns, list) and all(count(c) and c < outputs for c in columns)
            and len(set(columns)) == len(columns)):
        raise ValueError("columns")
    return [(base64.b64decode(f, validate=True), pre, keep) for f, pre, keep in batch], columns


def _object(pairs: list) -> dict:
    """A JSON object, refused (ValueError) when it names a field twice: the provider might read the first where json
    reads the last."""
    if len({k for k, _ in pairs}) != len(pairs):
        raise ValueError("a field twice")
    return dict(pairs)


def json_request(path: str, body: bytes) -> None:
    """ValueError unless `body` is a request the pipeline could send on `path` (one of JSON_PATHS): a JSON object of
    that path's JSON_FIELDS, none twice, asking for one of its models and no more than it asks for: for a chat, messages
    of the pipeline's shape, max_tokens, and the providers it ignores (CHAT_PROVIDER); for Jev, questions."""
    asked = json.loads(body, object_pairs_hook=_object)
    if not isinstance(asked, dict) or not set(asked) <= set(JSON_FIELDS[path]):
        raise ValueError("fields")
    if path == "chat/completions":
        tokens, messages = asked.get("max_tokens"), asked.get("messages")
        if asked.get("model") not in CHAT_MODELS or type(tokens) is not int or not 0 < tokens <= MAX_TOKENS:
            raise ValueError("model or max_tokens")
        if asked.get("provider") != CHAT_PROVIDER:
            raise ValueError("provider")
        if not (isinstance(messages, list) and messages
                and all(isinstance(m, dict) and set(m) == {"role", "content"} and m["role"] in CHAT_ROLES
                        and isinstance(m["content"], str) for m in messages)):
            raise ValueError("messages")
    elif (asked.get("model") != JEV_MODEL or not isinstance(asked.get("questions"), dict)
          or len(asked["questions"]) > MAX_QUESTIONS):
        raise ValueError("model or questions")


def transcription_request(fields: list[tuple[str, object]]) -> tuple[bytes, str]:
    """A transcription request's multipart body and its content type, rebuilt from its parsed form `fields` ((name, str)
    or (name, (filename, content type, bytes)) for a file), so the provider is sent exactly what was checked. ValueError
    unless they are transcribe_clip's: one WAV file, a model of TRANSCRIBERS and response_format "verbose_json", at
    most one language and prompt, timestamp_granularities[] of word and segment, each at most once, and at most the
    model's own provider options (PROVIDER_OPTIONS); nothing else."""
    import httpx
    files = [v for k, v in fields if k == "file"]
    data = [(k, v) for k, v in fields if k != "file"]
    if len(files) != 1 or len(fields) != 1 + len(data) or not isinstance(files[0], tuple):
        raise ValueError("one file")
    wav = files[0][2]
    if not (wav[:4] == b"RIFF" and wav[8:12] == b"WAVE"):
        raise ValueError("not a WAV")
    names = [k for k, _ in data]
    if any(k not in TRANSCRIPTION_FIELDS or not isinstance(v, str) for k, v in data):
        raise ValueError("a field transcribe_clip doesn't send")
    granularities = [v for k, v in data if k == "timestamp_granularities[]"]
    if (any(names.count(k) > 1 for k in TRANSCRIPTION_FIELDS if k != "timestamp_granularities[]")
            or dict(data).get("model") not in TRANSCRIBERS or dict(data).get("response_format") != "verbose_json"
            or len(set(granularities)) != len(granularities) or not set(granularities) <= set(GRANULARITIES)
            or ("provider" in names and dict(data)["provider"] != PROVIDER_OPTIONS.get(dict(data)["model"]))):
        raise ValueError("fields")
    form = {}
    for k, v in data:
        form.setdefault(k, []).append(v)
    request = httpx.Request("POST", PROVIDER, data=form, files={"file": ("clip.wav", wav, "audio/wav")})
    return request.read(), request.headers["content-type"]


# The real provider, Convex and CTC app, which serve.relay passes to router.

def http_post(url: str, headers: dict, body: bytes, *, transport=None) -> tuple[int, str | None, bytes]:
    """POSTs `body` to the provider: (status, content type, body)."""
    import httpx
    with httpx.Client(timeout=PROVIDER_TIMEOUT_S, transport=transport) as client:
        r = client.post(url, headers=headers, content=body)
        return r.status_code, r.headers.get("content-type"), r.content


def convex_report(secret: str, *, transport=None):
    """report(u, g, kind, usd, lock=False) -> /pipeline/debug's {go, usd, capUsd} at site `u`; `lock` locks the grant
    (debug.ts spend). A paid call's report and a lock are retried as a job's reports are (report.retrying); a check (usd
    0) is asked once, and its failure counts as no."""
    import httpx

    from .report import retrying

    def report(u: str, g: str, kind: str, usd: float, lock: bool = False) -> dict:
        body = {"grant": g, "kind": kind, "usd": round(usd, 6), **({"lock": True} if lock else {})}
        with httpx.Client(timeout=30, transport=transport, headers={"Authorization": f"Bearer {secret}"}) as client:
            def send():
                return client.post(f"{u}/pipeline/debug", json=body)
            return (retrying(send) if usd or lock else send().raise_for_status()).json()
    return report


def spawn_ctc(model: str, batch: list, columns: list[int] | None) -> str:
    """Spawns the deployed CTC app's logprobs on a batch, as the pipeline's aligner calls it (ctc.remote._remote_fn):
    the call's id."""
    from .ctc.models import REGISTRY
    from .ctc.remote import _remote_fn
    return _remote_fn(REGISTRY[model]).spawn(batch, columns).object_id


def poll_ctc(call_id: str) -> dict | None:
    """A spawned call's result, None while it runs; LookupError once Modal no longer has it."""
    import modal
    try:
        return modal.FunctionCall.from_id(call_id).get(timeout=0)
    except TimeoutError:
        return None
    except (modal.exception.OutputExpiredError, modal.exception.NotFoundError) as e:
        raise LookupError(type(e).__name__) from None


def router(secret: str, provider_key: str, *, post, report, spawn, poll, site: str | None = None):
    """The relay's routes, for serve.relay (post, report, spawn and poll are http_post, convex_report(secret), spawn_ctc
    and poll_ctc there; tests pass fakes). `site`: the deployment's CONVEX_SITE_URL when the endpoint knows it, the only
    site a token may then name.

    Nothing here logs a token, the provider key or a body: a log line names the grant."""
    from fastapi import APIRouter, HTTPException, Request, Response
    from starlette.datastructures import UploadFile
    from starlette.exceptions import HTTPException as StarletteHTTPException
    from starlette.formparsers import MultiPartException
    from starlette.concurrency import run_in_threadpool

    from .ctc.models import REGISTRY
    from .report import error_text

    api = APIRouter()

    def grant(request: Request) -> tuple[str, str]:
        """(report site, grant id) of the request's bearer token; else 401."""
        auth = request.headers.get("authorization", "")
        if not auth.startswith("Bearer "):
            raise HTTPException(401)
        try:
            claims = verify(auth[len("Bearer "):], secret, time.time())
            return site_of(claims["u"], site), claims["g"]
        except PermissionError:
            raise HTTPException(401) from None

    def raw_path(request: Request) -> str:
        raw = request.scope.get("raw_path")
        return raw.decode("latin-1") if raw is not None else request.scope["path"]

    async def read(request: Request, limit: int) -> bytes:
        """The body, up to `limit` bytes; else 413."""
        length = request.headers.get("content-length", "")
        if length.isdigit() and int(length) > limit:
            raise HTTPException(413)
        chunks, size = [], 0
        async for chunk in request.stream():
            size += len(chunk)
            if size > limit:
                raise HTTPException(413)
            chunks.append(chunk)
        return b"".join(chunks)

    async def may_go(u: str, g: str, k: str) -> None:
        """Asks Convex whether the grant may make a call; 402 if not, or if it can't be asked."""
        try:
            answer = await run_in_threadpool(report, u, g, k, 0)
        except Exception as e:
            print(f"relay: grant {g}'s check failed ({error_text(e)}), so its {k} call is refused", flush=True)
            answer = None
        if not (isinstance(answer, dict) and answer.get("go") is True):
            raise HTTPException(402, "the grant is spent, expired or locked")

    def spent(u: str, g: str, k: str, usd: float, lock: bool = False) -> None:
        try:
            report(u, g, k, usd, lock=True) if lock else report(u, g, k, usd)
        except Exception as e:
            what = "lock" if lock else f"spend of ${usd:.6f}"
            print(f"relay: grant {g}'s {k} {what} went unreported ({error_text(e)})", flush=True)

    # Each paid call and the report of its spend run together in one thread: a client that goes away mid-call cancels
    # the route's await, but not the thread, so what was spent is still reported.

    def call_provider(u: str, g: str, path: str, headers: dict, body: bytes):
        """(status, content type, body) of the provider's answer, its spend reported: its usage.cost; for a 2xx answer
        without one, nothing if it is the provider's error in a 200, else a lock on the grant."""
        status, ctype, content = post(f"{PROVIDER}/{path}", headers, body)
        try:
            answer = json.loads(content)
        except ValueError:
            answer = None
        if 200 <= status < 300 and _usage_cost(answer) is None:
            if isinstance(answer, dict) and answer.get("error"):
                print(f"relay: grant {g}'s {path} answer is an error in a 200", flush=True)
            else:
                print(f"relay: grant {g}'s {path} answer has no usage.cost, so the grant is locked", flush=True)
                spent(u, g, kind(path), 0, lock=True)
                return status, ctype, content
        spent(u, g, kind(path), cost(path, answer))
        return status, ctype, content

    def spawn_call(u: str, g: str, model: str, batch: list, columns: list[int] | None, usd: float) -> str:
        call_id = spawn(model, batch, columns)
        spent(u, g, "align", usd)
        return call_id

    async def transcription(request: Request, body: bytes) -> tuple[bytes, str]:
        """The transcription request's body rebuilt from its form (transcription_request), and its content type; 400
        if it isn't transcribe_clip's."""
        async def receive():
            return {"type": "http.request", "body": body, "more_body": False}
        form = None
        try:
            form = await Request(request.scope, receive).form(max_files=1, max_fields=len(TRANSCRIPTION_FIELDS) + 1)
            fields = [(k, (v.filename, v.content_type, await v.read()) if isinstance(v, UploadFile) else v)
                      for k, v in form.multi_items()]
            return transcription_request(fields)
        except (ValueError, StarletteHTTPException, MultiPartException):  # Request.form raises starlette's
            raise HTTPException(400) from None
        finally:
            if form is not None:
                await form.close()

    # The CTC routes come first: /relay/{path:path} would match them.

    @api.post("/relay/ctc/{model}")
    async def ctc(model: str, request: Request):
        u, g = grant(request)
        if model not in REGISTRY or request.url.query or raw_path(request) != f"/relay/ctc/{model}":
            raise HTTPException(404)
        spec = REGISTRY[model]
        try:
            batch, columns = ctc_request(await read(request, CAPS["ctc"]), spec.outputs)
        except ValueError:
            raise HTTPException(400) from None
        await may_go(u, g, "align")  # before the decoding: a spent grant costs none
        try:
            usd = ctc_estimate(spec, await run_in_threadpool(ctc_seconds, spec, batch))
        except ValueError:
            raise HTTPException(400) from None
        try:
            call_id = await run_in_threadpool(spawn_call, u, g, model, batch, columns, usd)
        except Exception as e:
            print(f"relay: grant {g}'s {model} call could not be spawned ({error_text(e)})", flush=True)
            raise HTTPException(502) from None
        return {"call": ctc_handle(secret, g, model, call_id)}

    @api.get("/relay/ctc/call/{handle}")
    async def ctc_result(handle: str, request: Request):
        """A spawned call's result; its spend was reported when it was spawned."""
        _, g = grant(request)
        if request.url.query or raw_path(request) != f"/relay/ctc/call/{handle}":
            raise HTTPException(404)
        try:
            model, call_id = open_handle(secret, g, handle)
            result = await run_in_threadpool(poll, call_id)
        except (PermissionError, LookupError):
            raise HTTPException(404) from None
        except Exception as e:
            print(f"relay: grant {g}'s {model} call failed ({type(e).__name__})", flush=True)
            raise HTTPException(502) from None
        if result is None:
            return Response(status_code=202)
        return {"pieces": [base64.b64encode(p).decode() for p in result["pieces"]], "container": result["container"],
                "seconds": result["seconds"], "startup": result["startup"]}

    @api.post("/relay/{path:path}")
    async def forward(path: str, request: Request):
        u, g = grant(request)
        p = allowed(raw_path(request), request.url.query)
        if p is None:
            raise HTTPException(404)
        body = await read(request, CAPS[p])
        if p in JSON_PATHS:
            try:
                json_request(p, body)
            except ValueError:
                raise HTTPException(400) from None
            ctype = "application/json"
        else:
            body, ctype = await transcription(request, body)
        await may_go(u, g, kind(p))
        headers = {"Authorization": f"Bearer {provider_key}", "Content-Type": ctype}
        try:
            status, ctype, content = await run_in_threadpool(call_provider, u, g, p, headers, body)
        except Exception as e:
            print(f"relay: grant {g}'s {kind(p)} call got no answer ({error_text(e)})", flush=True)
            raise HTTPException(502) from None
        return Response(content, status_code=status, headers={"content-type": ctype} if ctype else None)

    return api
