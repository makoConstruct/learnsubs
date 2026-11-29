"""The relay (learnsubs/relay.py): its token check, path allow-list and cost, and its routes with the provider, the
spend reports and the CTC app faked. The route tests need fastapi, which only the endpoint's image installs."""
import asyncio
import base64
import contextlib
import hashlib
import hmac
import io
import json
import logging
import threading
import time
import unittest
from contextlib import redirect_stdout
from unittest import mock

from learnsubs import relay

try:
    import warnings
    from fastapi import FastAPI
    with warnings.catch_warnings():  # starlette's TestClient would rather have httpx2
        warnings.filterwarnings("ignore", message="Using `httpx`")
        from fastapi.testclient import TestClient
except ImportError:  # the offline suite (./deploy --test) has no fastapi
    FastAPI = None

SECRET = "relay-test-secret"
# Task 13's vector (web/convex/debug.spec.ts): a token tokenFor makes, copied verbatim.
PAYLOAD = {"g": "k57a3bq8m2xw9d4fh1c6t0vrys5n2e8p", "e": 1763200800000, "u": "https://deployment.convex.site"}
BODY = ("eyJnIjoiazU3YTNicThtMnh3OWQ0ZmgxYzZ0MHZyeXM1bjJlOHAiLCJlIjoxNzYzMjAwODAwMDAwLCJ1IjoiaHR0cHM6Ly9kZXBsb3ltZW50Lm"
        "NvbnZleC5zaXRlIn0")
SIGNATURE = "ca2986c59f9961bf37dc966705000b1badcf3d87d2c06062af55b67b4d488a23"
TOKEN = f"{BODY}.{SIGNATURE}"
BEFORE = PAYLOAD["e"] / 1000 - 60  # a minute before it expires, in seconds
KEY = "sk-or-provider-key"
MODEL = "omniasr-300m-v2"  # the CTC model a call names (ctc.models.REGISTRY)
SR = 16000


def wav(seconds: float = 0.1) -> bytes:
    import numpy as np
    import soundfile as sf
    buf = io.BytesIO()
    sf.write(buf, np.zeros(round(seconds * SR), dtype=np.float32), SR, format="WAV", subtype="PCM_16")
    return buf.getvalue()


def form_of(body: bytes, ctype: str) -> list[tuple[str, object]]:
    """A multipart body's fields in order: (name, text) or (name, (filename, content type, bytes))."""
    import email
    import email.policy
    message = email.message_from_bytes(f"Content-Type: {ctype}\r\n\r\n".encode() + body, policy=email.policy.HTTP)
    fields = []
    for part in message.iter_parts():
        name, filename = part.get_param("name", header="content-disposition"), part.get_filename()
        data = part.get_payload(decode=True)
        fields.append((name, (filename, part.get_content_type(), data) if filename else data.decode()))
    return fields


# A transcription request as learnsubs/transcribe.py's transcribe_clip makes it.
ASKED = {"model": "microsoft/mai-transcribe-2", "language": "ja", "response_format": "verbose_json",
         "timestamp_granularities[]": ["word", "segment"], "prompt": "僕は"}


def flac(seconds: float, rate: int = SR, channels: int = 1) -> bytes:
    """Silence as a CTC piece travels (ctc.pieces.flac)."""
    import numpy as np
    import soundfile as sf
    buf = io.BytesIO()
    sf.write(buf, np.zeros((round(seconds * rate), channels), dtype=np.float32), rate, format="FLAC", subtype="PCM_16")
    return buf.getvalue()
GOOD = None  # a token of PAYLOAD's grant for the next hour: the vector's expired by now (RoutesTest.setUpClass)
PIECES = ()  # two FLAC pieces of a CTC batch, 34 s and 2.5 s (RoutesTest.setUpClass)


def token(payload: dict, secret: str = SECRET) -> str:
    """A token made as tokenFor makes one."""
    body = base64.urlsafe_b64encode(json.dumps(payload, separators=(",", ":")).encode()).decode().rstrip("=")
    return f"{body}.{hmac.new(secret.encode(), body.encode(), hashlib.sha256).hexdigest()}"


class VerifyTest(unittest.TestCase):
    def test_the_vector_verifies_to_its_payload(self):
        self.assertEqual(token(PAYLOAD), TOKEN)
        self.assertEqual(relay.verify(TOKEN, SECRET, BEFORE), PAYLOAD)

    def test_another_secret_is_refused(self):
        with self.assertRaises(PermissionError):
            relay.verify(TOKEN, "another-secret", BEFORE)

    def test_an_expired_token_is_refused(self):
        with self.assertRaises(PermissionError):
            relay.verify(TOKEN, SECRET, PAYLOAD["e"] / 1000)

    def test_a_changed_payload_is_refused(self):
        forged = token({**PAYLOAD, "e": PAYLOAD["e"] + 3_600_000}).split(".")[0]
        with self.assertRaises(PermissionError):
            relay.verify(f"{forged}.{SIGNATURE}", SECRET, BEFORE)

    def test_malformed_tokens_are_refused(self):
        for bad in ("", ".", BODY, f"{BODY}.", f".{SIGNATURE}", f"{TOKEN}.x", f"{BODY}.{SIGNATURE.upper()}",
                    f"{BODY}.é{SIGNATURE[1:]}", token({"g": "x", "e": "soon", "u": PAYLOAD["u"]}),
                    token({"g": "x", "u": PAYLOAD["u"]}), token({"g": 1, "e": PAYLOAD["e"], "u": PAYLOAD["u"]}),
                    token({"g": "x", "e": True, "u": PAYLOAD["u"]}),
                    token({"g": "x", "e": float("nan"), "u": PAYLOAD["u"]}),
                    token({"g": "x", "e": float("inf"), "u": PAYLOAD["u"]}), token([1, 2]), "bm90IGpzb24." + "0" * 64):
            with self.subTest(bad), self.assertRaises(PermissionError):
                relay.verify(bad, SECRET, BEFORE)


class SiteTest(unittest.TestCase):
    def test_a_convex_site_over_https_is_the_report_address(self):
        self.assertEqual(relay.site_of(PAYLOAD["u"], None), "https://deployment.convex.site")
        self.assertEqual(relay.site_of("https://deployment.convex.site/", None), "https://deployment.convex.site")

    def test_anything_else_is_refused(self):
        for u in ("http://deployment.convex.site", "https://evil.example", "https://convex.site.evil.example",
                  "https://deployment.convex.site/pipeline", "https://user@deployment.convex.site",
                  "https://deployment.convex.site:8443", "https://deployment.convex.site?x=1", "https://.convex.site",
                  "https://deployment.convex.site#x", "", 7):
            with self.subTest(u), self.assertRaises(PermissionError):
                relay.site_of(u, None)

    def test_the_configured_site_is_the_only_one_taken(self):
        self.assertEqual(relay.site_of(PAYLOAD["u"], "https://deployment.convex.site/"), PAYLOAD["u"])
        with self.assertRaises(PermissionError):
            relay.site_of("https://other.convex.site", "https://deployment.convex.site")


class PathTest(unittest.TestCase):
    def test_kinds_by_path(self):
        self.assertEqual([relay.kind(p) for p in relay.PATHS], ["gloss", "transcribe", "influence"])

    def test_only_the_three_paths_exactly(self):
        for p in relay.PATHS:
            self.assertEqual(relay.allowed(f"/relay/{p}", ""), p)
        for raw, query in (("/relay/models", ""), ("/relay/chat/completions/", ""), ("/relay//chat/completions", ""),
                           ("/relay/chat//completions", ""), ("/relay/chat%2Fcompletions", ""),
                           ("/relay/chat/completions", "x=1"), ("/relay/chat/completions?", ""),
                           ("/relay/x/../chat/completions", ""), ("/relay/./chat/completions", ""),
                           ("/relay/Chat/Completions", ""), ("/chat/completions", ""), ("/relay/systemone/x", "")):
            with self.subTest(raw=raw, query=query):
                self.assertIsNone(relay.allowed(raw, query))


class CostTest(unittest.TestCase):
    def test_usage_cost_or_nothing(self):
        self.assertEqual(relay.cost("chat/completions", {"usage": {"cost": 0.0123}}), 0.0123)
        self.assertEqual(relay.cost("systemone", {"usage": {"cost": 2}}), 2.0)
        for answer in ({}, {"usage": None}, {"usage": {}}, {"usage": {"cost": None}}, {"usage": {"cost": "0.5"}},
                       {"usage": {"cost": -1}}, {"usage": {"cost": float("nan")}}, {"usage": {"cost": float("inf")}},
                       {"usage": {"cost": True}}, [], None, "text"):
            with self.subTest(answer):
                self.assertEqual(relay.cost("chat/completions", answer), 0.0)


class CtcEstimateTest(unittest.TestCase):
    def setUp(self):
        from learnsubs.ctc.models import REGISTRY
        self.spec = REGISTRY[MODEL]

    def test_a_batch_is_its_decoded_seconds(self):
        self.assertAlmostEqual(relay.ctc_seconds(self.spec, [(flac(34), 0, 1), (flac(2.5), 0, 1)]), 36.5)

    def test_a_batch_the_ctc_app_wouldnt_take_is_refused(self):
        from dataclasses import replace

        from learnsubs.ctc.engine import per_call
        BATCH = per_call(self.spec)
        longest = self.spec.chunk_s + 2 * self.spec.context_s
        short = replace(self.spec, chunk_s=5.0, pad_s=0.5)  # shorter pieces, each with silence either side: more a call
        relay.ctc_seconds(short, [(flac(short.chunk_s + 2 * (short.context_s + short.pad_s)), 0, 1)] * 2
                          + [(flac(1), 0, 1)] * (per_call(short) - 2))
        with self.assertRaises(ValueError):
            relay.ctc_seconds(short, [(flac(short.chunk_s + 2 * (short.context_s + short.pad_s) + 0.01), 0, 1)])
        with self.assertRaises(ValueError):
            relay.ctc_seconds(short, [(flac(1), 0, 1)] * (per_call(short) + 1))
        for batch in ([(flac(1), 0, 1)] * (BATCH + 1), [(flac(longest + 0.01), 0, 1)], [(flac(1, rate=8000), 0, 1)],
                      [(flac(1, channels=2), 0, 1)], [(b"fLaC not really", 0, 1)], [(b"RIFF", 0, 1)]):
            with self.subTest(n=len(batch), size=len(batch[0][0])), self.assertRaises(ValueError):
                relay.ctc_seconds(self.spec, batch)
        relay.ctc_seconds(self.spec, [(flac(longest), 0, 1)] * BATCH)

    def test_the_estimate_errs_high(self):
        # A cold 10-minute batch measured 2.5 s a minute and a 14.5 s startup (web/convex/estimator.ts), idle 10 s.
        measured = (10 * 2.5 + 14.5 + self.spec.scaledown_s) * self.spec.usd_per_s
        self.assertGreater(relay.ctc_estimate(self.spec, 600), 2 * measured)
        self.assertAlmostEqual(relay.ctc_estimate(self.spec, 600), (100 + 60 + 10) * self.spec.usd_per_s)


class TranscriptionRequestTest(unittest.TestCase):
    def fields(self, **changes):
        data = {**ASKED, **changes}
        return [(k, x) for k, v in data.items() if v is not None for x in (v if isinstance(v, list) else [v])]

    def test_the_body_is_rebuilt_from_the_checked_fields(self):
        clip = wav()
        body, ctype = relay.transcription_request(self.fields() + [("file", ("mine.wav", "audio/x-wav", clip))])
        self.assertTrue(ctype.startswith("multipart/form-data; boundary="))
        self.assertEqual(form_of(body, ctype), self.fields() + [("file", ("clip.wav", "audio/wav", clip))])
        bare = self.fields(language=None, prompt=None, **{"timestamp_granularities[]": None})
        body, ctype = relay.transcription_request(bare + [("file", ("a.wav", "audio/wav", clip))])
        self.assertEqual(form_of(body, ctype), bare + [("file", ("clip.wav", "audio/wav", clip))])

    def test_a_models_own_provider_options_pass_and_no_others(self):
        from learnsubs import transcribe
        self.assertEqual(relay.PROVIDER_OPTIONS, transcribe.PROVIDER_OPTIONS)  # the relay's copy is transcribe's
        clip, unmasked = ("clip.wav", "audio/wav", wav()), relay.PROVIDER_OPTIONS["microsoft/mai-transcribe-2"]
        asked = self.fields() + [("provider", unmasked), ("file", clip)]
        body, ctype = relay.transcription_request(asked)
        self.assertEqual(form_of(body, ctype), asked)
        for fields in (self.fields() + [("provider", '{"only": ["deepinfra"]}'), ("file", clip)],  # routing
                       self.fields() + [("provider", unmasked.replace("None", "Tags")), ("file", clip)],
                       self.fields() + [("provider", unmasked), ("provider", unmasked), ("file", clip)],
                       self.fields(model="elevenlabs/scribe-v2") + [("provider", unmasked), ("file", clip)]):
            with self.assertRaises(ValueError):
                relay.transcription_request(fields)

    def test_anything_transcribe_clip_doesnt_send_is_refused(self):
        clip = ("clip.wav", "audio/wav", wav())
        for fields in (self.fields(response_format="text") + [("file", clip)],
                       self.fields(response_format=None) + [("file", clip)],
                       self.fields(model=None) + [("file", clip)],
                       self.fields() + [("stream", "true"), ("file", clip)],
                       self.fields() + [("model", "another"), ("file", clip)],
                       self.fields(model="openai/whisper-1") + [("file", clip)],
                       self.fields(model="elevenlabs/scribe-v2:online") + [("file", clip)],
                       self.fields(**{"timestamp_granularities[]": ["word", "word"]}) + [("file", clip)],
                       self.fields(**{"timestamp_granularities[]": ["char"]}) + [("file", clip)],
                       self.fields(),
                       self.fields() + [("file", clip), ("file", clip)],
                       self.fields() + [("file", "clip.wav")],
                       self.fields() + [("file", ("x.mp3", "audio/mpeg", b"ID3\x04" + bytes(20)))],
                       self.fields() + [("prompt", ("p.txt", "text/plain", b"x")), ("file", clip)]):
            with self.subTest(fields), self.assertRaises(ValueError):
                relay.transcription_request(fields)


class CtcRequestTest(unittest.TestCase):
    def test_columns_are_distinct_ids_of_the_models_outputs(self):
        def body(columns):
            return json.dumps({"batch": [["AA==", 0, 1]], "columns": columns}).encode()
        self.assertEqual(relay.ctc_request(body(list(range(31))), 31)[1], list(range(31)))
        for columns in ([31], [0, 40], list(range(32)), [1, 1], [0] * 1000, [True], [2.0]):
            with self.subTest(columns), self.assertRaises(ValueError):
                relay.ctc_request(body(columns), 31)

    def test_a_request_for_the_whole_table_is_refused(self):
        # the engine always names its columns; the whole table is 10,288 columns, about 35 MB a piece
        for body in (b'{"batch": [["AA==", 0, 1]], "columns": null}', b'{"batch": [["AA==", 0, 1]]}'):
            with self.subTest(body), self.assertRaises(ValueError):
                relay.ctc_request(body, 31)


class HandleTest(unittest.TestCase):
    def test_every_model_fits_a_handle(self):
        from learnsubs.ctc.models import REGISTRY
        for key in REGISTRY:
            with self.subTest(key):
                self.assertRegex(key, rf"\A{relay.MODEL}\Z")
                h = relay.ctc_handle(SECRET, "g1", key, "fc-01ABC")
                self.assertEqual(relay.open_handle(SECRET, "g1", h), (key, "fc-01ABC"))

    def test_a_handle_opens_for_its_grant_only(self):
        h = relay.ctc_handle(SECRET, "g1", MODEL, "fc-01ABC")
        self.assertEqual(relay.open_handle(SECRET, "g1", h), (MODEL, "fc-01ABC"))
        for g, handle in (("g2", h), ("g1", h.replace(MODEL, "another-model", 1)),
                          ("g1", h.replace("fc-01ABC", "fc-01ABD")),
                          ("g1", h[:-1] + ("0" if h[-1] != "0" else "1")), ("g1", f"{MODEL}.fc-01ABC"), ("g1", "")):
            with self.subTest(g=g, handle=handle), self.assertRaises(PermissionError):
                relay.open_handle(SECRET, g, handle)
        with self.assertRaises(PermissionError):
            relay.open_handle("another-secret", "g1", h)


class Sent(Exception):
    """Raised by a fake provider once it has kept what it was sent: the module asks nothing more."""


def chat_bodies() -> list[dict]:
    """The chat requests gloss and readings send (readings' second with the seed it asks again with)."""
    import tempfile
    from pathlib import Path

    from learnsubs import gloss, langs, readings
    from learnsubs.text import Cue
    sent = []

    async def post(client, sem, body, what):
        sent.append(json.loads(json.dumps(body)))
        if what == "readings" and "seed" not in body:
            return {"choices": [{"message": {"content": "not the lines"}}]}  # asked again, with a seed
        raise Sent
    arabic = langs.get("ar")
    with tempfile.TemporaryDirectory() as temp, mock.patch.object(gloss, "CACHE", Path(temp)), \
            mock.patch.object(readings, "CACHE", Path(temp)), mock.patch.object(gloss, "post", post), \
            mock.patch.object(readings, "post", post):
        for ask in (gloss.gloss_batch(None, None, langs.get("ja"), langs.translation("en"), [], [Cue(0, 1, "駅")],
                                      gloss.Tally()),
                    readings._batch(None, None, arabic, [("مرحبا", arabic.tokenize("مرحبا"))],
                                    gloss.Tally())):
            with contextlib.suppress(Sent):
                asyncio.run(ask)
    return sent


def jev_bodies(questions: int) -> list[dict]:
    """The Jev requests jev.Jev.ask sends for `questions` questions."""
    import tempfile
    from pathlib import Path

    from learnsubs import jev
    sent = []

    async def post(self, body):
        sent.append(json.loads(json.dumps(body)))
        raise Sent

    async def ask():
        j = jev.Jev()
        try:
            with contextlib.suppress(Sent):
                await j.ask("state", {f"q{k}": {"type": "score"} for k in range(questions)})
        finally:
            await j.close()
    with tempfile.TemporaryDirectory() as temp, mock.patch.object(jev, "CACHE", Path(temp)), \
            mock.patch.object(jev, "provider", return_value=("http://relay", "t")), \
            mock.patch.object(jev.Jev, "_post", post):
        asyncio.run(ask())
    return sent


def transcription_fields(lang, prompt=None) -> list[tuple[str, object]]:
    """The form transcribe_clip sends for `lang`, as the relay's route parses it."""
    from pathlib import Path

    from learnsubs import transcribe
    sent = []

    class Client:
        def post(self, url, headers, files, data):
            sent.append((files, data))
            raise Sent
    clip = wav()
    with mock.patch.object(transcribe, "CACHE", None), mock.patch.object(transcribe, "provider",
                                                                         return_value=("http://relay", "t")), \
            mock.patch.object(transcribe.subprocess, "run", return_value=mock.Mock(stdout=clip)), \
            contextlib.suppress(Sent):
        transcribe.transcribe_clip(Client(), Path("film.wav"), 0, 1, lang, prompt)
    [(files, data)] = sent
    name, f, ctype = files["file"]
    return ([(k, x) for k, v in data.items() for x in (v if isinstance(v, list) else [v])]
            + [("file", (name, ctype, f.read()))])


class PipelineRequestsTest(unittest.TestCase):
    """The relay takes what the pipeline's own modules send, and its allow-lists are theirs: a change there fails here
    rather than refusing a relayed run."""

    def test_the_allowed_values_are_the_pipelines(self):
        from learnsubs import gloss, jev, langs
        self.assertEqual(relay.CHAT_MODELS, (gloss.MODEL,))
        self.assertEqual({b["model"] for b in chat_bodies()}, {gloss.MODEL})  # readings posts with gloss's
        self.assertEqual([b["provider"] for b in chat_bodies()], [relay.CHAT_PROVIDER] * len(chat_bodies()))
        self.assertEqual(relay.MAX_TOKENS, max(b["max_tokens"] for b in chat_bodies()))
        # Each message as gloss and readings write it: a role of CHAT_ROLES and its text, nothing else.
        messages = [m for b in chat_bodies() for m in b["messages"]]
        self.assertEqual({tuple(sorted(m)) for m in messages}, {("content", "role")})
        self.assertEqual({m["role"] for m in messages}, set(relay.CHAT_ROLES))
        self.assertEqual({type(m["content"]) for m in messages}, {str})
        self.assertEqual((relay.JEV_MODEL, relay.MAX_QUESTIONS), (jev.MODEL, jev.MAX_QUESTIONS))
        self.assertEqual(set(relay.TRANSCRIBERS), {langs.get(code).transcriber for code in langs.SPOKEN})
        self.assertEqual(len(relay.TRANSCRIBERS), len(set(relay.TRANSCRIBERS)))

    def test_what_gloss_and_readings_send_is_taken(self):
        bodies = chat_bodies()
        self.assertEqual([("seed" in b, b["max_tokens"]) for b in bodies],
                         [(False, 8000), (False, 16000), (True, 16000)])
        for body in bodies:
            with self.subTest(body["max_tokens"], seed=body.get("seed")):
                relay.json_request("chat/completions", json.dumps(body).encode())

    def test_what_jev_sends_is_taken(self):
        bodies = jev_bodies(2 * relay.MAX_QUESTIONS + 1)
        self.assertEqual(sorted(len(b["questions"]) for b in bodies), [1, relay.MAX_QUESTIONS, relay.MAX_QUESTIONS])
        for body in bodies:
            relay.json_request("systemone", json.dumps(body, ensure_ascii=False).encode())

    def test_what_transcribe_clip_sends_is_taken_for_every_language(self):
        from learnsubs import langs
        for code in langs.SPOKEN:
            with self.subTest(code):
                relay.transcription_request(transcription_fields(langs.get(code), prompt="僕は"))
        relay.transcription_request(transcription_fields(langs.get("ja")))


CHAT = {"model": "deepseek/deepseek-v4.1-flash-1017", "messages": [{"role": "user", "content": "僕"}],
        "response_format": {"type": "json_object"}, "temperature": 0, "max_tokens": 8000,
        "reasoning": {"enabled": False},
        "provider": {"ignore": ["alibaba", "baidu", "streamlake", "siliconflow", "antdigital"]}}
JEV = {"model": "jev-latest", "state": "s", "questions": {"q": {"type": "score"}}}


class JsonRequestTest(unittest.TestCase):
    def refused(self, path, body):
        with self.subTest(path=path, body=body), self.assertRaises(ValueError):
            relay.json_request(path, body if isinstance(body, bytes) else json.dumps(body).encode())

    def test_a_chat_request_for_another_model_or_more_output_is_refused(self):
        relay.json_request("chat/completions", json.dumps({**CHAT, "max_tokens": relay.MAX_TOKENS}).encode())
        unbounded = {k: v for k, v in CHAT.items() if k != "max_tokens"}  # only the model's own most would bound it
        for body in (unbounded, {**CHAT, "model": "openai/o1-pro"}, {k: v for k, v in CHAT.items() if k != "model"},
                     {**CHAT, "model": [CHAT["model"]]}, {**CHAT, "model": CHAT["model"] + ":online"},
                     {**CHAT, "max_tokens": relay.MAX_TOKENS + 1}, {**CHAT, "max_tokens": 0},
                     {**CHAT, "max_tokens": 8000.0}, {**CHAT, "max_tokens": True}, {**CHAT, "max_tokens": None}):
            self.refused("chat/completions", body)

    def test_a_message_but_the_pipelines_text_from_its_user_is_refused(self):
        # Content parts would have the provider fetch and bill a file, an image or audio beyond the request's own size.
        url = "https://example.com/a-film.mp3"
        for messages in ([], {"role": "user", "content": "x"}, ["x"], [{"role": "user"}], [{"content": "x"}],
                         [{"role": "user", "content": [{"type": "text", "text": "x"}]}],
                         [{"role": "user", "content": [{"type": "image_url", "image_url": {"url": url}}]}],
                         [{"role": "user", "content": [{"type": "file", "file": {"file_data": url}}]}],
                         [{"role": "user", "content": None}], [{"role": "user", "content": "x", "name": "n"}],
                         [{"role": "user", "content": "x", "cache_control": {"type": "ephemeral"}}],
                         [{"role": "system", "content": "x"}, {"role": "user", "content": "x"}],
                         [{"role": "assistant", "content": "x"}], [{"role": "tool", "content": "x"}]):
            self.refused("chat/completions", {**CHAT, "messages": messages})
        self.refused("chat/completions", {k: v for k, v in CHAT.items() if k != "messages"})
        two = [{"role": "user", "content": "a"}, {"role": "user", "content": ""}]
        relay.json_request("chat/completions", json.dumps({**CHAT, "messages": two}).encode())

    def test_a_field_the_pipeline_doesnt_send_is_refused(self):
        # Another model to fall back on, a paid plugin, a provider of its choosing, more answers, a stream.
        for extra in ({"models": ["openai/o1-pro"]}, {"plugins": [{"id": "web"}]}, {"n": 8}, {"max_completion_tokens": 10 ** 6}, {"stream": True}, {"stream": False}):
            self.refused("chat/completions", {**CHAT, **extra})
            self.refused("systemone", {**JEV, **extra})

    def test_a_chat_request_but_for_the_pipelines_ignored_providers_is_refused(self):
        # A provider of its choosing, providers to fall back on, or a filtering provider let back in.
        ignored = relay.CHAT_PROVIDER["ignore"]
        for provider in ({"order": ["x"]}, {"only": ["x"]}, {**relay.CHAT_PROVIDER, "order": ["x"]},
                         {**relay.CHAT_PROVIDER, "allow_fallbacks": True}, {"ignore": ignored[1:]},
                         {"ignore": ignored + ["x"]}, {"ignore": list(reversed(ignored))}, {}, None, "alibaba"):
            self.refused("chat/completions", {**CHAT, "provider": provider})
        self.refused("chat/completions", {k: v for k, v in CHAT.items() if k != "provider"})
        self.refused("systemone", {**JEV, "provider": relay.CHAT_PROVIDER})

    def test_a_field_twice_is_refused_wherever_it_is(self):
        # The provider might read the first where this reads the last.
        self.refused("chat/completions", b'{"model": "openai/o1-pro", "model": "deepseek/deepseek-v4.1-flash-1017"}')
        self.refused("systemone", b'{"model": "jev-latest", "state": "s", "questions": {"q": {}, "q": {}}}')

    def test_a_jev_request_for_another_model_or_more_questions_is_refused(self):
        relay.json_request("systemone", json.dumps(
            {**JEV, "questions": {f"q{k}": {"type": "score"} for k in range(relay.MAX_QUESTIONS)}}).encode())
        for body in ({**JEV, "model": "jev-1"}, {k: v for k, v in JEV.items() if k != "model"},
                     {**JEV, "questions": {f"q{k}": {} for k in range(relay.MAX_QUESTIONS + 1)}},
                     {**JEV, "questions": [{"type": "score"}]}, {k: v for k, v in JEV.items() if k != "questions"}):
            self.refused("systemone", body)

    def test_anything_but_a_json_object_is_refused(self):
        for path in relay.JSON_PATHS:
            for body in (b"", b"not json", b"[1]", b'"x"', b"\xff{}"):
                self.refused(path, body)


class Fake:
    """The provider, Convex's spend reports and the CTC app, recording what they were asked."""

    def __init__(self, go=True, answer=(200, "application/json", b'{"usage": {"cost": 0.25}, "x": 1}'),
                 polled=None):
        self.go, self.answer, self.polled = go, answer, polled
        self.posts, self.reports, self.spawns, self.polls = [], [], [], []

    def post(self, url, headers, body):
        self.posts.append((url, headers, body))
        return self.answer

    def report(self, u, g, kind, usd, lock=False):
        self.reports.append((u, g, kind, usd, "lock") if lock else (u, g, kind, usd))
        if isinstance(self.go, Exception):
            raise self.go
        return {"go": self.go, "usd": usd, "capUsd": 5}

    def spawn(self, model, batch, columns):
        self.spawns.append((model, batch, columns))
        return "fc-01CALL"

    def poll(self, call_id):
        self.polls.append(call_id)
        if isinstance(self.polled, Exception):
            raise self.polled
        return self.polled


@unittest.skipIf(FastAPI is None, "fastapi isn't installed: only the endpoint's image has it")
class RoutesTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        global GOOD, PIECES
        GOOD = token({**PAYLOAD, "e": int((time.time() + 3600) * 1000)})
        PIECES = (flac(34), flac(2.5))

    def client(self, fake, site=None):
        api = FastAPI()
        api.include_router(relay.router(SECRET, KEY, post=fake.post, report=fake.report, spawn=fake.spawn,
                                        poll=fake.poll, site=site))
        return TestClient(api)

    def relayed(self, fake, path="chat/completions", tok=None, body=None, ctype="application/json", site=None,
                **headers):
        """A request on `path` (by default one as the pipeline sends: CHAT or JEV) with token `tok` (GOOD)."""
        tok = GOOD if tok is None else tok
        if body is None:
            body = json.dumps(JEV if path == "systemone" else CHAT).encode()
        auth = {"Authorization": f"Bearer {tok}"} if tok else {}
        return self.client(fake, site).post(f"/relay/{path}", content=body,
                                            headers={**auth, "Content-Type": ctype, **headers})

    def test_a_token_from_another_secret_is_refused(self):
        fake = Fake()
        self.assertEqual(self.relayed(fake, tok=token({**PAYLOAD, "e": time.time() * 1000 + 60_000}, "another-secret"))
                         .status_code, 401)
        self.assertEqual((fake.posts, fake.reports), ([], []))

    def test_an_expired_or_missing_token_is_refused(self):
        fake = Fake()
        expired = token({**PAYLOAD, "e": int(time.time() * 1000) - 1})
        self.assertEqual(self.relayed(fake, tok=expired).status_code, 401)
        self.assertEqual(self.relayed(fake, tok=TOKEN).status_code, 401)  # the vector, long expired
        self.assertEqual(self.relayed(fake, tok="").status_code, 401)
        self.assertEqual(self.client(fake).post("/relay/chat/completions", content=b"{}",
                                                headers={"Authorization": GOOD}).status_code, 401)
        self.assertEqual((fake.posts, fake.reports), ([], []))

    def test_a_token_for_another_site_is_refused(self):
        fake = Fake()
        self.assertEqual(self.relayed(fake, site="https://prod.convex.site").status_code, 401)
        evil = token({**PAYLOAD, "e": time.time() * 1000 + 60_000, "u": "https://evil.example"})
        self.assertEqual(self.relayed(fake, tok=evil).status_code, 401)
        self.assertEqual((fake.posts, fake.reports), ([], []))

    def test_other_paths_are_not_found(self):
        fake = Fake()
        for path in ("models", "chat/completions?x=1", "chat%2Fcompletions", "chat//completions", "chat/completions/",
                     "ctc/call/x", f"ctc/{MODEL}/x"):
            with self.subTest(path):
                self.assertEqual(self.relayed(fake, path=path).status_code, 404)
        self.assertEqual(self.client(fake).get("/relay/chat/completions",
                                               headers={"Authorization": f"Bearer {GOOD}"}).status_code, 405)
        self.assertEqual((fake.posts, fake.reports), ([], []))

    def test_a_grant_that_may_not_go_on_is_never_forwarded(self):
        for go in (False, RuntimeError("Convex is down")):
            with self.subTest(go):
                fake, out = Fake(go=go), io.StringIO()
                with redirect_stdout(out):
                    self.assertEqual(self.relayed(fake).status_code, 402)
                self.assertEqual(out.getvalue(), "" if go is False else
                                 f"relay: grant {PAYLOAD['g']}'s check failed (RuntimeError: Convex is down), "
                                 "so its gloss call is refused\n")
                self.assertEqual(fake.posts, [])
                self.assertEqual(fake.reports, [(PAYLOAD["u"], PAYLOAD["g"], "gloss", 0)])

    def test_a_call_is_forwarded_unchanged_and_its_cost_reported(self):
        fake = Fake()
        body = json.dumps(CHAT, ensure_ascii=False).encode()
        r = self.relayed(fake, body=body, ctype="text/plain",
                         **{"X-Forwarded-For": "1.2.3.4", "Connection": "keep-alive"})
        self.assertEqual(r.status_code, 200)
        self.assertEqual(r.content, fake.answer[2])
        self.assertEqual(r.headers["content-type"], "application/json")
        [(url, headers, sent)] = fake.posts
        self.assertEqual(url, "https://openrouter.ai/api/v1/chat/completions")
        self.assertEqual(headers, {"Authorization": f"Bearer {KEY}", "Content-Type": "application/json"})
        self.assertEqual(sent, body)
        self.assertEqual(fake.reports, [(PAYLOAD["u"], PAYLOAD["g"], "gloss", 0),
                                        (PAYLOAD["u"], PAYLOAD["g"], "gloss", 0.25)])

    def transcribed(self, fake, data=ASKED, files=None, body=None, ctype=None):
        import httpx
        if body is None:
            asked = httpx.Request("POST", "http://relay", data=data,
                                  files={"file": ("clip.wav", wav(), "audio/wav")} if files is None else files)
            body, ctype = asked.read(), asked.headers["content-type"]
        return self.relayed(fake, path="audio/transcriptions", body=body, ctype=ctype, site=PAYLOAD["u"])

    def test_a_transcription_is_sent_as_the_form_it_was_checked_as(self):
        fake, (body, ctype) = Fake(), self.form()
        clip = form_of(body, ctype)[-1][1][2]
        boundary = ctype.split("boundary=")[1].encode()
        extra = body + b"\r\nan EPILOGUE the provider never sees"
        r = self.transcribed(fake, body=extra, ctype=ctype)
        self.assertEqual(r.status_code, 200)
        [(url, headers, sent)] = fake.posts
        self.assertEqual(url, "https://openrouter.ai/api/v1/audio/transcriptions")
        self.assertEqual(set(headers), {"Authorization", "Content-Type"})
        self.assertNotIn(boundary, headers["Content-Type"].encode())
        self.assertNotIn(b"EPILOGUE", sent)
        self.assertEqual(form_of(sent, headers["Content-Type"]),
                         [(k, x) for k, v in ASKED.items() for x in (v if isinstance(v, list) else [v])]
                         + [("file", ("clip.wav", "audio/wav", clip))])
        self.assertEqual(fake.reports[-1][2:], ("transcribe", 0.25))

    def form(self):
        import httpx
        asked = httpx.Request("POST", "http://relay", data=ASKED, files={"file": ("clip.wav", wav(), "audio/wav")})
        return asked.read(), asked.headers["content-type"]

    def test_a_transcription_that_isnt_transcribe_clips_is_refused_unsent(self):
        fake = Fake()
        for data in ({**ASKED, "response_format": "text"}, {**ASKED, "response_format": "srt"},
                     {**ASKED, "stream": "true"}, {**ASKED, "temperature": "0"}, {**ASKED, "model": ["a", "b"]},
                     {k: v for k, v in ASKED.items() if k != "response_format"}):
            with self.subTest(data):
                self.assertEqual(self.transcribed(fake, data=data).status_code, 400)
        two = [("file", ("a.wav", wav(), "audio/wav")), ("file", ("b.wav", wav(), "audio/wav"))]
        self.assertEqual(self.transcribed(fake, files=two).status_code, 400)
        mp3 = {"file": ("a.mp3", b"ID3" + bytes(64), "audio/mpeg")}
        self.assertEqual(self.transcribed(fake, files=mp3).status_code, 400)
        parser = logging.getLogger("python_multipart")
        level = parser.level
        parser.setLevel(logging.CRITICAL)  # it warns of each malformed body
        self.addCleanup(parser.setLevel, level)
        for body, ctype in ((b"model=m&response_format=verbose_json", "application/x-www-form-urlencoded"),
                            (b"--x\r\nnot a part", "multipart/form-data; boundary=x"), (b"RIFF", "audio/wav"),
                            (b"a preamble\r\n" + self.form()[0], self.form()[1])):
            with self.subTest(ctype):
                r = self.transcribed(fake, body=body, ctype=ctype)
                self.assertEqual((r.status_code, r.json()), (400, {"detail": "Bad Request"}))  # no parser detail
        self.assertEqual((fake.posts, fake.reports), ([], []))

    def test_a_transcriptions_parsed_form_is_closed_whatever_it_held(self):
        from starlette.datastructures import FormData
        closed, close = [], FormData.close

        async def counted(form):
            closed.append(form)
            await close(form)
        with mock.patch.object(FormData, "close", counted):
            fake = Fake()
            self.assertEqual(self.transcribed(fake).status_code, 200)
            self.assertEqual(self.transcribed(fake, data={**ASKED, "response_format": "text"}).status_code, 400)
            from starlette.datastructures import UploadFile
            with mock.patch.object(UploadFile, "read", side_effect=ValueError("unreadable")):
                self.assertEqual(self.transcribed(fake).status_code, 400)
        self.assertEqual(len(closed), 3)  # (a form that doesn't parse has nothing to close: starlette closes its files)

    def test_the_providers_failure_is_returned_as_it_came(self):
        fake = Fake(answer=(429, "text/plain", b"slow down"))
        r = self.relayed(fake, path="systemone")
        self.assertEqual((r.status_code, r.content, r.headers["content-type"]), (429, b"slow down", "text/plain"))
        self.assertEqual(fake.reports[-1][2:], ("influence", 0.0))

    def test_an_undelivered_report_is_logged_without_the_token(self):
        fake = Fake()
        calls = []

        def report(u, g, kind, usd):
            calls.append(usd)
            if usd:
                raise RuntimeError(f"could not reach {u}/pipeline/debug")
            return {"go": True}
        fake.report = report
        out = io.StringIO()
        with redirect_stdout(out):
            r = self.relayed(fake)
        self.assertEqual((r.status_code, r.content), (200, fake.answer[2]))
        self.assertEqual(calls, [0, 0.25])
        self.assertIn(PAYLOAD["g"], out.getvalue())
        self.assertNotIn(GOOD.split(".")[0], out.getvalue())
        self.assertNotIn(KEY, out.getvalue())

    def test_a_body_over_its_paths_limit_is_refused(self):
        self.assertEqual(relay.CAPS, {"chat/completions": 4 << 20, "systemone": 4 << 20,
                                      "audio/transcriptions": 64 << 20, "ctc": 64 << 20})
        fake, chat, jev = Fake(), json.dumps(CHAT).encode(), json.dumps(JEV).encode()
        with mock.patch.dict(relay.CAPS, {"chat/completions": len(chat), "audio/transcriptions": 4}):
            self.assertEqual(self.relayed(fake, body=chat).status_code, 200)
            self.assertEqual(self.relayed(fake, body=chat + b" ").status_code, 413)
            self.assertEqual(self.relayed(fake, path="systemone", body=jev + b" " * len(chat)).status_code, 200)
            self.assertEqual(self.relayed(fake, path="audio/transcriptions", body=b"RIFF!").status_code, 413)
        with mock.patch.dict(relay.CAPS, {"ctc": 10}):
            self.assertEqual(self.spawned(fake).status_code, 413)
        self.assertEqual(len(fake.posts), 2)

    def test_a_request_the_pipeline_wouldnt_send_is_refused_before_the_check_and_unsent(self):
        fake = Fake()
        for path, asked in (("chat/completions", CHAT), ("systemone", JEV)):
            for body in (b"", b"not json", b"[1]", b'"x"', json.dumps({**asked, "stream": True}).encode(),
                         json.dumps({**asked, "model": "openai/o1-pro"}).encode(),
                         json.dumps({**asked, "models": ["openai/o1-pro"]}).encode()):
                with self.subTest(path=path, body=body):
                    self.assertEqual(self.relayed(fake, path=path, body=body).status_code, 400)
        self.assertEqual(self.relayed(fake, body=json.dumps({**CHAT, "max_tokens": relay.MAX_TOKENS + 1}).encode())
                         .status_code, 400)
        parts = [{"role": "user", "content": [{"type": "image_url", "image_url": {"url": "https://example.com/x"}}]}]
        self.assertEqual(self.relayed(fake, body=json.dumps({**CHAT, "messages": parts}).encode()).status_code, 400)
        many = {**JEV, "questions": {f"q{k}": {} for k in range(relay.MAX_QUESTIONS + 1)}}
        self.assertEqual(self.relayed(fake, path="systemone", body=json.dumps(many).encode()).status_code, 400)
        self.assertEqual(self.transcribed(fake, data={**ASKED, "model": "openai/whisper-1"}).status_code, 400)
        self.assertEqual((fake.posts, fake.reports), ([], []))

    def relayed_on(self, fake, path):
        return self.transcribed(fake) if path == "audio/transcriptions" else self.relayed(fake, path=path)

    def test_an_answer_with_its_cost_reports_it(self):
        for path in relay.PATHS:
            fake, out = Fake(answer=(200, "application/json", b'{"usage": {"cost": 0.125}}')), io.StringIO()
            with self.subTest(path), redirect_stdout(out):
                self.assertEqual(self.relayed_on(fake, path).status_code, 200)
            self.assertEqual(fake.reports[-1], (PAYLOAD["u"], PAYLOAD["g"], relay.kind(path), 0.125))
            self.assertEqual(out.getvalue(), "")

    def test_an_answer_without_its_cost_is_returned_and_locks_the_grant(self):
        for path, answer in (("systemone", b'{"choices": []}'), ("chat/completions", b"data: {}\n\n"),
                             ("systemone", b'{"usage": {"cost": "1"}}'), ("audio/transcriptions", b"1\n00:00 hi"),
                             ("chat/completions", b'[{"error": "x"}]')):
            fake, out = Fake(answer=(200, "text/plain", answer)), io.StringIO()
            with self.subTest(path=path, answer=answer), redirect_stdout(out):
                r = self.relayed_on(fake, path)
                self.assertEqual((r.status_code, r.content), (200, answer))
                self.assertEqual(fake.reports[-1], (PAYLOAD["u"], PAYLOAD["g"], relay.kind(path), 0, "lock"))
                self.assertEqual(out.getvalue(), f"relay: grant {PAYLOAD['g']}'s {path} answer has no usage.cost, "
                                                 "so the grant is locked\n")

    def test_an_error_in_a_200_is_returned_and_costs_nothing(self):
        for path in relay.PATHS:
            answer = b'{"error": {"code": 502, "message": "upstream"}}'
            fake, out = Fake(answer=(200, "application/json", answer)), io.StringIO()
            with self.subTest(path), redirect_stdout(out):
                r = self.relayed_on(fake, path)
                self.assertEqual((r.status_code, r.content), (200, answer))
            self.assertEqual(fake.reports[-1], (PAYLOAD["u"], PAYLOAD["g"], relay.kind(path), 0.0))
            self.assertEqual(out.getvalue(), f"relay: grant {PAYLOAD['g']}'s {path} answer is an error in a 200\n")

    def test_an_answer_whose_error_is_null_or_empty_without_its_cost_locks_the_grant(self):
        for answer in (b'{"error": null, "choices": []}', b'{"error": "", "choices": []}', b'{"error": {}}'):
            fake, out = Fake(answer=(200, "application/json", answer)), io.StringIO()
            with self.subTest(answer=answer), redirect_stdout(out):
                r = self.relayed_on(fake, "chat/completions")
                self.assertEqual((r.status_code, r.content), (200, answer))
            self.assertEqual(fake.reports[-1], (PAYLOAD["u"], PAYLOAD["g"], "gloss", 0, "lock"))
            self.assertIn("has no usage.cost, so the grant is locked", out.getvalue())

    def test_a_client_gone_mid_call_still_has_its_spend_reported(self):
        # Through the ASGI app, as Modal runs it: the request's task is cancelled while the provider is answering.
        import httpx
        fake, started, release = Fake(), threading.Event(), threading.Event()
        provider = fake.post

        def post(url, headers, body):
            started.set()
            release.wait(5)
            return provider(url, headers, body)
        fake.post = post
        api = FastAPI()
        api.include_router(relay.router(SECRET, KEY, post=fake.post, report=fake.report, spawn=fake.spawn,
                                        poll=fake.poll))

        async def gone():
            async with httpx.AsyncClient(transport=httpx.ASGITransport(app=api), base_url="http://relay") as client:
                call = asyncio.create_task(client.post("/relay/chat/completions", content=json.dumps(CHAT).encode(),
                                                       headers={"Authorization": f"Bearer {GOOD}"}))
                await asyncio.to_thread(started.wait, 5)
                call.cancel()
                release.set()
                with self.assertRaises(asyncio.CancelledError):
                    await call
        asyncio.run(gone())
        self.assertEqual(fake.reports, [(PAYLOAD["u"], PAYLOAD["g"], "gloss", 0),
                                        (PAYLOAD["u"], PAYLOAD["g"], "gloss", 0.25)])

    # The CTC app, through a spawned call and its handle.

    def spawned(self, fake, model=MODEL, body=None, tok=None):
        tok = tok or GOOD
        batch = [[base64.b64encode(PIECES[0]).decode(), 32000, 480000], [base64.b64encode(PIECES[1]).decode(), 0, 100]]
        body = json.dumps({"batch": batch, "columns": [0, 4, 7]}).encode() if body is None else body
        return self.client(fake).post(f"/relay/ctc/{model}", content=body,
                                      headers={"Authorization": f"Bearer {tok}", "Content-Type": "application/json"})

    def test_a_ctc_call_is_spawned_its_estimate_reported_and_its_handle_returned(self):
        from learnsubs.ctc.models import REGISTRY
        fake = Fake()
        r = self.spawned(fake)
        self.assertEqual(r.status_code, 200)
        self.assertEqual(fake.spawns, [(MODEL, [(PIECES[0], 32000, 480000), (PIECES[1], 0, 100)], [0, 4, 7])])
        self.assertEqual(relay.open_handle(SECRET, PAYLOAD["g"], r.json()["call"]), (MODEL, "fc-01CALL"))
        estimate = relay.ctc_estimate(REGISTRY[MODEL], 34 + 2.5)
        self.assertEqual(fake.reports, [(PAYLOAD["u"], PAYLOAD["g"], "align", 0),
                                        (PAYLOAD["u"], PAYLOAD["g"], "align", estimate)])

    def test_a_ctc_call_is_refused_as_others_are(self):
        fake = Fake(go=False)
        with mock.patch.object(relay, "ctc_seconds", side_effect=AssertionError("decoded for a spent grant")):
            self.assertEqual(self.spawned(fake).status_code, 402)
        from learnsubs.ctc.models import REGISTRY
        outputs = REGISTRY[MODEL].outputs
        for columns in ([0, outputs], list(range(outputs + 1)), [4, 4], None):
            with self.subTest(columns):
                body = json.dumps({"batch": [[base64.b64encode(PIECES[1]).decode(), 0, 1]], "columns": columns})
                self.assertEqual(self.spawned(Fake(), body=body.encode()).status_code, 400)
        body = json.dumps({"batch": [[base64.b64encode(PIECES[1]).decode(), 0, 1]]})  # no columns: the whole table
        self.assertEqual(self.spawned(Fake(), body=body.encode()).status_code, 400)
        fake = Fake()
        self.assertEqual(self.spawned(fake, tok=TOKEN).status_code, 401)
        self.assertEqual(self.spawned(fake, model="whisper").status_code, 404)
        for body in (b"not json", b'{"batch": []}', b'{"batch": [["!!", 0, 1]]}', b'{"batch": [["AA==", "0", 1]]}',
                     b'{"batch": [["AA==", 0, 1]], "columns": [-1]}', b'{"batch": [["AA==", 0, 1]], "columns": "all"}',
                     b'{"batch": [["AA==", 0, 1]], "columns": null}'):
            with self.subTest(body):
                self.assertEqual(self.spawned(fake, body=body).status_code, 400)
        self.assertEqual(fake.spawns, [])

    def polled(self, fake, handle):
        tok = GOOD
        return self.client(fake).get(f"/relay/ctc/call/{handle}", headers={"Authorization": f"Bearer {tok}"})

    def test_a_running_call_is_accepted_and_a_finished_one_returned_with_nothing_reported(self):
        handle = relay.ctc_handle(SECRET, PAYLOAD["g"], MODEL, "fc-01CALL")
        fake = Fake(polled=None)
        self.assertEqual(self.polled(fake, handle).status_code, 202)
        self.assertEqual((fake.polls, fake.reports), (["fc-01CALL"], []))
        result = {"pieces": [b"\x93NUMPY1", b"\x93NUMPY2"], "container": "c1", "seconds": 12.5, "startup": 30.0}
        fake = Fake(polled=result)
        for _ in range(3):  # however often it is fetched: it was reported when it was spawned
            r = self.polled(fake, handle)
            self.assertEqual(r.status_code, 200)
            self.assertEqual(r.json(), {"pieces": [base64.b64encode(b"\x93NUMPY1").decode(),
                                                   base64.b64encode(b"\x93NUMPY2").decode()],
                                        "container": "c1", "seconds": 12.5, "startup": 30.0})
        self.assertEqual((len(fake.polls), fake.reports), (3, []))

    def test_a_call_of_another_grant_or_unknown_is_not_found(self):
        fake = Fake(polled={"pieces": [], "container": "c", "seconds": 1.0, "startup": None})
        for handle in (relay.ctc_handle(SECRET, "another-grant", MODEL, "fc-01CALL"), "fc-01CALL",
                       f"{MODEL}.fc-01CALL.00"):
            with self.subTest(handle):
                self.assertEqual(self.polled(fake, handle).status_code, 404)
        self.assertEqual(fake.polls, [])
        handle = relay.ctc_handle(SECRET, PAYLOAD["g"], MODEL, "fc-01CALL")
        self.assertEqual(self.polled(Fake(polled=LookupError("expired")), handle).status_code, 404)
        failed, out = Fake(polled=RuntimeError("CUDA out of memory")), io.StringIO()
        with redirect_stdout(out):
            self.assertEqual(self.polled(failed, handle).status_code, 502)
        self.assertEqual(out.getvalue(), f"relay: grant {PAYLOAD['g']}'s {MODEL} call failed (RuntimeError)\n")
        self.assertEqual(failed.reports, [])


class ConvexReportTest(unittest.TestCase):
    """The default report: a POST to the token's site, retried after a paid call and not before one."""

    def setUp(self):
        import httpx
        self.httpx, self.sent, self.status = httpx, [], [200]

        def handle(request):
            self.sent.append(request)
            status = self.status.pop(0) if len(self.status) > 1 else self.status[0]
            return httpx.Response(status, json={"go": True, "usd": 0.5, "capUsd": 5})
        self.report = relay.convex_report(SECRET, transport=httpx.MockTransport(handle))
        sleep = mock.patch("learnsubs.report.time.sleep")
        sleep.start()
        self.addCleanup(sleep.stop)

    def test_it_posts_the_spend_with_the_secret(self):
        self.assertEqual(self.report(PAYLOAD["u"], PAYLOAD["g"], "gloss", 0.5), {"go": True, "usd": 0.5, "capUsd": 5})
        [request] = self.sent
        self.assertEqual(str(request.url), "https://deployment.convex.site/pipeline/debug")
        self.assertEqual(request.headers["authorization"], f"Bearer {SECRET}")
        self.assertEqual(json.loads(request.content), {"grant": PAYLOAD["g"], "kind": "gloss", "usd": 0.5})

    def test_a_paid_calls_report_is_retried(self):
        self.status[:] = [503, 503, 200]
        self.report(PAYLOAD["u"], PAYLOAD["g"], "gloss", 0.5)
        self.assertEqual(len(self.sent), 3)

    def test_a_lock_is_sent_and_retried(self):
        self.status[:] = [503, 200]
        self.report(PAYLOAD["u"], PAYLOAD["g"], "gloss", 0, lock=True)
        self.assertEqual(len(self.sent), 2)
        self.assertEqual(json.loads(self.sent[-1].content),
                         {"grant": PAYLOAD["g"], "kind": "gloss", "usd": 0, "lock": True})

    def test_a_check_is_asked_once(self):
        self.status[:] = [503, 200]
        with self.assertRaises(self.httpx.HTTPStatusError):
            self.report(PAYLOAD["u"], PAYLOAD["g"], "gloss", 0)
        self.assertEqual(len(self.sent), 1)


class ImportTest(unittest.TestCase):
    def test_the_module_needs_only_the_standard_library(self):
        import subprocess
        import sys
        code = ("import sys, learnsubs.relay; "
                "bad = sorted(m for m in sys.modules if m.split('.')[0] in ('fastapi', 'httpx', 'modal', 'starlette', "
                "'numpy', 'torch')); print(bad); sys.exit(1 if bad else 0)")
        r = subprocess.run([sys.executable, "-c", code], capture_output=True, text=True)
        self.assertEqual(r.returncode, 0, r.stdout + r.stderr)


if __name__ == "__main__":
    unittest.main()
