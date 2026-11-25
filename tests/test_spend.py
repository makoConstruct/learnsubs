"""Paid requests offline: spend is reported as each request is paid, transient failures are retried a few times, and
nothing unusable is cached."""
import asyncio
import importlib.util
import json
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

import httpx

from learnsubs import gloss, influence, jev, langs, transcribe
from learnsubs.text import Cue

LANG = SimpleNamespace(code="fr", name="French", transcriber="m")


def response(status, **body):
    return httpx.Response(status, json=body, request=httpx.Request("POST", "https://provider.invalid"))


class TranscribeSpendTest(unittest.TestCase):
    def test_each_chunk_is_reported_as_it_is_paid_even_if_a_later_one_fails(self):
        answers = [{"segments": [], "words": [], "usage": {"cost": 0.01}}, {"segments": [], "words": [], "usage": {"cost": 0.02}},
                   RuntimeError("provider down")]
        spent = []
        with tempfile.TemporaryDirectory() as temp, \
                patch.object(transcribe, "sound_chunks", return_value=([(0, 1), (2, 3), (4, 5)], [{"start": 0, "end": 5}])), \
                patch.object(transcribe.subprocess, "run", return_value=SimpleNamespace(stdout="6")), \
                patch.object(transcribe, "transcribe_clip", side_effect=answers), self.assertRaises(RuntimeError):
            transcribe.transcribe_section(Path(temp), LANG, spend=spent.append)
        self.assertEqual(spent, [0.01, 0.02])

    def test_a_clip_is_retried_on_transient_failures_only(self):
        class Client:
            def __init__(self, *answers):
                self.answers, self.calls = list(answers), 0

            def post(self, url, **kwargs):
                self.calls += 1
                answer = self.answers.pop(0)
                if isinstance(answer, Exception):
                    raise answer
                return answer

        with patch.object(transcribe.subprocess, "run", return_value=SimpleNamespace(stdout=b"wav")), \
                patch.object(transcribe, "provider", return_value=("https://provider.invalid", "offline")), patch("time.sleep"):
            client = Client(httpx.ReadTimeout("slow"), response(503), response(429), response(200, segments=[]))
            self.assertEqual(transcribe.transcribe_clip(client, Path("a.wav"), 0, 1, LANG), {"segments": []})
            self.assertEqual(client.calls, 4)
            for answers, calls in (([response(400)], 1), ([response(500)] * transcribe.ATTEMPTS, transcribe.ATTEMPTS),
                                   ([httpx.ConnectError("down")] * transcribe.ATTEMPTS, transcribe.ATTEMPTS)):
                client = Client(*answers)
                with self.subTest(answers=answers[0]), self.assertRaises(httpx.HTTPError):
                    transcribe.transcribe_clip(client, Path("a.wav"), 0, 1, LANG)
                self.assertEqual(client.calls, calls)


class GlossSpendTest(unittest.TestCase):
    def batch(self, *answers):
        spent, calls = [], []

        class Client:
            async def post(self, url, json):
                calls.append(json)
                answer = answers[len(calls) - 1]
                if isinstance(answer, Exception):
                    raise answer
                return answer

        tally = gloss.Tally(spent.append)
        with tempfile.TemporaryDirectory() as temp, patch.object(gloss, "CACHE", Path(temp)), \
                patch("asyncio.sleep", AsyncMock()):
            try:
                return asyncio.run(gloss.gloss_batch(Client(), asyncio.Semaphore(1), LANG, langs.translation("en"), [],
                                                     [Cue(0, 1, "Bonjour")], tally)), spent, calls
            except RuntimeError as e:
                return e, spent, calls

    def test_paid_answers_are_reported_even_when_the_batch_then_fails(self):
        unusable = response(200, choices=[{"message": {"content": "no json"}}], usage={"cost": 0.002})
        out, spent, calls = self.batch(unusable, response(400))
        self.assertIsInstance(out, RuntimeError)
        self.assertEqual(spent, [0.002])
        self.assertEqual(len(calls), 2)

    def test_lost_connections_and_server_errors_are_retried_a_few_times(self):
        good = response(200, choices=[{"message": {"content": '{"lines": ["Good day"]}'}}], usage={"cost": 0.003})
        out, spent, calls = self.batch(httpx.ConnectError("down"), response(502), good)
        self.assertEqual((out, spent, len(calls)), (["Good day"], [0.003], 3))
        out, spent, calls = self.batch(*[httpx.ReadTimeout("slow")] * gloss.ATTEMPTS)
        self.assertIsInstance(out, RuntimeError)
        self.assertEqual((spent, len(calls)), ([], gloss.ATTEMPTS))  # not split up into more requests


class JevTest(unittest.TestCase):
    def setUp(self):
        self.temp = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.requests, self.answer = [], None
        client_type = httpx.AsyncClient

        def handler(request):
            body = json.loads(request.content)
            self.requests.append(body)
            if self.answer:
                return httpx.Response(200, json=self.answer(body))
            noul = any(q["type"] == "noul" for q in body["questions"].values())

            def answer(q):
                if q["type"] == "noul":
                    return {"noul": 0.0}
                if q["type"] == "choice":  # the first option
                    keys = list(q["criteria"])
                    return {"choice": keys[0], "probabilities": {k: float(k == keys[0]) for k in keys},
                            "confidence": 1.0}
                return {"score": 3}

            return httpx.Response(200, json={
                "answers": {k: answer(q) for k, q in body["questions"].items()},
                "usage": {"cost": 0.001 if noul else 0.002}})

        self.enterContext(patch.object(jev, "CACHE", self.temp / "cache"))
        self.enterContext(patch.object(jev, "provider", return_value=("https://provider.invalid", "offline")))
        self.enterContext(patch.object(jev.httpx, "AsyncClient", side_effect=lambda **kw: client_type(
            transport=httpx.MockTransport(handler), **kw)))

    def ask(self, spent):
        async def go():
            j = jev.Jev(spend=spent.append)
            try:
                return await j.ask({"text": "x"}, {"q": {"type": "score", "criteria": ["a", "b"]}})
            finally:
                await j.close()
        return asyncio.run(go())

    def test_a_response_without_answers_is_paid_for_but_never_cached(self):
        spent = []
        self.answer = lambda body: {"error": "overloaded", "usage": {"cost": 0.001}}
        with self.assertRaisesRegex(RuntimeError, "without answers"):
            self.ask(spent)
        self.assertEqual(spent, [0.001])
        self.assertEqual(list((self.temp / "cache").iterdir()), [])
        self.answer = None
        self.assertEqual(self.ask(spent), {"q": {"score": 3}})
        self.assertEqual(self.ask(spent), {"q": {"score": 3}})  # now from the cache
        self.assertEqual((len(self.requests), spent), (2, [0.001, 0.002]))

    def test_a_cached_response_without_answers_is_asked_again(self):
        self.ask([])
        path, = (self.temp / "cache").iterdir()
        path.write_text('{"error": "from an older version"}')
        self.assertEqual(self.ask([]), {"q": {"score": 3}})
        self.assertEqual(len(self.requests), 2)

    def test_influence_reports_new_spend_merging_included_and_not_cached_answers(self):
        def unit(i, start, src, en):
            return {"id": i, "start": start, "end": start + 1, "src_text": src, "tr_text": en, "allowed": [[1]],
                    "src_words": [{"core": src, "surface": src}], "tr_words": [{"core": en, "surface": en}]}

        units = [unit(0, 0, "Bonjour", "Hello"), unit(1, 1.5, "Merci", "Thanks")]
        for name in ("first", "again"):
            (self.temp / name).mkdir()
            (self.temp / name / "units.json").write_text(json.dumps(units))
        spent = []
        asyncio.run(influence.run_section(self.temp / "first", langs.get("fr"), modes=("ctx_claims",),
                                          spend=spent.append))
        # the claims mode's: the merge question, then two requests a unit (each word asked for its counterpart, from
        # either side)
        self.assertEqual(sorted(spent), [0.001, 0.002, 0.002, 0.002, 0.002])
        again = []
        asyncio.run(influence.run_section(self.temp / "again", langs.get("fr"), modes=("ctx_claims",),
                                          spend=again.append))
        self.assertEqual(again, [])
        self.assertEqual(len(self.requests), 5)


@unittest.skipUnless(importlib.util.find_spec("torch") and importlib.util.find_spec("torchaudio"), "needs torch")
class AlignOffsetTest(unittest.TestCase):
    def test_without_cues_long_enough_to_judge_offsets_are_zero(self):
        from dataclasses import replace

        import torch
        from learnsubs.ctc.engine import CtcAligner
        from learnsubs.ctc.models import REGISTRY
        spec = replace(REGISTRY["omniasr-300m-v2"], renorm=False, tail_s=0.0, wide=1.0, stream="written")
        aligner = CtcAligner(spec, {"<blank>": 0, "a": 1}, remote=True)
        aligner.set_columns([0, 1])
        words = [SimpleNamespace(roman="a", written="a")]
        offsets, stats = aligner.estimate_offsets(torch.zeros(100, 3), 0.02, [((0.1, 0.5), words), ((1.0, 1.4), words)])
        self.assertEqual((offsets, stats), ([0.0, 0.0], {"cues_used": 0, "left_out": {}}))


if __name__ == "__main__":
    unittest.main()
