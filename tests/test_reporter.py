"""Callback delivery without network, provider credentials or paid compute: Reporter and run_job."""
import contextlib
import io
import json
import re
import sys
import unittest
from unittest.mock import patch

import httpx

from learnsubs import job, serve
from learnsubs.report import ATTEMPTS, LogLines, Refused, Reporter, error_text

JOB = {"job_id": "job-fixture", "callback": "https://backend.invalid/pipeline"}


class ReporterTest(unittest.TestCase):
    def setUp(self):
        self.received = []
        self.respond = lambda request, body: httpx.Response(204)
        client_type = httpx.Client

        def handler(request):
            self.assertEqual(request.headers["authorization"], "Bearer fixture")
            body = json.loads(request.content)
            self.received.append(body)
            return self.respond(request, body)

        for p in (patch.dict("os.environ", {"PIPELINE_SECRET": "fixture"}), patch("time.sleep"),
                  patch("httpx.Client", side_effect=lambda **kw: client_type(transport=httpx.MockTransport(handler), **kw)),
                  contextlib.redirect_stdout(io.StringIO()), patch("sys.__stdout__", io.StringIO())):
            p.__enter__()
            self.addCleanup(p.__exit__, None, None, None)

    def reporter(self):
        rep = Reporter(JOB["callback"], JOB["job_id"])
        self.addCleanup(rep.http.close)
        return rep

    def test_batches_carry_the_run_and_their_order(self):
        rep = self.reporter()
        rep.stage("fetch")
        rep.stage("fetch", "done")
        other = self.reporter()
        other.stage("fetch")
        self.assertEqual([(b["job_id"], b["seq"]) for b in self.received], [("job-fixture", 1), ("job-fixture", 2), ("job-fixture", 1)])
        self.assertRegex(rep.run, r"^[0-9a-f]{32}$")
        self.assertEqual(self.received[0]["run"], self.received[1]["run"])
        self.assertNotEqual(self.received[0]["run"], self.received[2]["run"])

    def test_a_lost_acknowledgement_resends_the_same_batch_before_later_events(self):
        def respond(request, body):
            if len(self.received) == 1:
                raise httpx.ReadTimeout("acknowledgement lost", request=request)
            return httpx.Response(204)

        self.respond = respond
        rep = self.reporter()
        rep.spend("align", 0.01)
        rep.stage("align", "done")
        self.assertEqual(len(self.received), 3)
        self.assertEqual(self.received[0], self.received[1])
        self.assertEqual(self.received[0]["events"], [{"type": "spend", "kind": "align", "usd": 0.01, "generated": False}])
        self.assertEqual((self.received[1]["seq"], self.received[2]["seq"]), (1, 2))
        self.assertEqual(self.received[2]["events"][0]["type"], "stage")

    def test_transient_failures_retry_then_the_batch_is_dropped_and_later_ones_still_go(self):
        for status, attempts in ((408, ATTEMPTS), (429, ATTEMPTS), (503, ATTEMPTS), (400, 1), (401, 1), (422, 1)):
            with self.subTest(status=status):
                self.received.clear()
                self.respond = lambda request, body: httpx.Response(status if body["seq"] == 1 else 204)
                rep = self.reporter()
                self.assertFalse(rep.send({"type": "stage", "id": "align", "state": "active"}, now=True))
                self.assertEqual(len(self.received), attempts)
                self.assertTrue(all(b == self.received[0] for b in self.received))
                self.assertIn("dropped undelivered batch 1", sys.__stdout__.getvalue())
                self.assertTrue(rep.send({"type": "failed", "error": "x"}, now=True))
                self.assertEqual(self.received[-1]["seq"], 2)
                self.assertEqual(self.received[-1]["events"], [{"type": "failed", "error": "x"}])

    def test_alone_says_whether_its_own_batch_was_delivered_whatever_became_of_the_one_before(self):
        """A stage (batch 1), a log line queued behind it (batch 2, sent when `alone` empties the queue), then the
        event sent alone (batch 3)."""
        for dropped, delivered in ((set(), True), ({2}, True), ({3}, False), ({2, 3}, False)):
            with self.subTest(dropped=sorted(dropped)):
                self.received.clear()
                sys.__stdout__.seek(0)
                sys.__stdout__.truncate(0)
                self.respond = lambda request, body: httpx.Response(503 if body["seq"] in dropped else 204)
                rep = self.reporter()
                rep.stage("align", "done")
                rep.log("align", "1 words timed in 1 lines", "ok")
                self.assertEqual(rep.send({"type": "source", "key": "k"}, alone=True), delivered)
                sent = {b["seq"]: [e["type"] for e in b["events"]] for b in self.received}
                self.assertEqual(sent, {1: ["stage"], 2: ["log"], 3: ["source"]})
                for seq in (2, 3):  # a dropped batch is still printed, the earlier one too
                    self.assertEqual(f"dropped undelivered batch {seq} " in sys.__stdout__.getvalue(), seq in dropped)
                self.assertTrue(rep.flush())  # nothing is left queued

    def test_a_queued_event_is_not_yet_dropped_and_a_flush_says_if_it_is(self):
        self.respond = lambda request, body: httpx.Response(503 if body["seq"] == 2 else 204)
        rep = self.reporter()
        rep.stage("gloss")
        self.assertTrue(rep.send({"type": "log", "stage": "gloss", "text": "queued", "kind": ""}))  # within 2 s: not sent
        self.assertEqual(len(self.received), 1)
        self.assertFalse(rep.flush())
        self.assertTrue(rep.flush())  # nothing left

    def test_log_stage_and_spend_never_raise_into_the_job(self):
        def respond(request, body):
            raise httpx.ConnectError("no route", request=request)

        self.respond = respond
        rep = self.reporter()
        with contextlib.redirect_stdout(LogLines(rep, ["fetch"])):
            for k in range(3):
                print(f"line {k}")
            rep.stage("gloss", done=1, total=2)
            rep.spend("gloss", 0.5, generated=True)
        self.assertEqual(len(self.received), 2 * ATTEMPTS)  # the first line, at once; then the stage, with the rest
        self.assertFalse(rep.flush())  # the spend, dropped

    def test_spend_adds_up_per_kind_until_the_batch_is_sent(self):
        rep = self.reporter()
        rep.stage("gloss")
        for usd in (0.1, 0.2, 0.0000004):
            rep.spend("gloss", usd, generated=True)
        rep.spend("influence", 0.25)
        rep.log("gloss", "half way")
        rep.spend("gloss", 0.3, generated=True)
        rep.spend("gloss", 0)
        self.assertEqual(len(self.received), 1)
        rep.flush()
        self.assertEqual(self.received[1]["events"], [
            {"type": "spend", "kind": "gloss", "usd": 0.6, "generated": True},
            {"type": "spend", "kind": "influence", "usd": 0.25, "generated": False},
            {"type": "log", "stage": "gloss", "text": "half way", "kind": ""}])

    def test_upload_urls_retries_and_raises_when_it_gets_no_answer(self):
        self.respond = lambda request, body: httpx.Response(503)
        with self.assertRaises(httpx.HTTPStatusError):
            self.reporter().upload_urls(["learnsub"])
        self.assertEqual(self.received, [{"job_id": "job-fixture", "roles": ["learnsub"]}] * ATTEMPTS)
        self.respond = lambda request, body: httpx.Response(200, json={"learnsub": {"url": "u", "key": "k"}})
        self.assertEqual(self.reporter().upload_urls(["learnsub"]), {"learnsub": {"url": "u", "key": "k"}})

    def test_published_asks_the_resume_endpoint(self):
        answer, paths = {"source": "https://r2.invalid/source?sig=1", "translations": ["subtitles"]}, []

        def respond(request, body):
            paths.append(request.url.path)
            return httpx.Response(200, json=answer)

        self.respond = respond
        self.assertEqual(self.reporter().published(), answer)
        self.assertEqual((paths, self.received), (["/pipeline/resume"], [{"job_id": "job-fixture"}]))
        self.received.clear()
        self.respond = lambda request, body: httpx.Response(503)
        with self.assertRaises(httpx.HTTPStatusError):  # never taken for "nothing published"
            self.reporter().published()
        self.assertEqual(self.received, [{"job_id": "job-fixture"}] * ATTEMPTS)

    def test_a_job_that_isnt_running_is_refused_at_its_first_request(self):
        """/resume answers 409 for a job that has ended or hasn't started (web/convex/http.ts): a late rerun stops
        there, at once, before anything is paid for (job.run asks first)."""
        self.respond = lambda request, body: httpx.Response(409, text="the job is not running")
        with self.assertRaises(httpx.HTTPStatusError) as caught:
            self.reporter().published()
        self.assertEqual(caught.exception.response.status_code, 409)
        self.assertEqual(self.received, [{"job_id": "job-fixture"}])  # not retried

    def run_job(self, run):
        with patch.object(job, "run", run), patch.object(job.traceback, "print_exc"):
            serve.run_job.local(dict(JOB))
        return [e for b in self.received for e in b["events"]]

    def test_failure_is_reported_on_its_own_without_urls_after_a_refused_batch(self):
        self.respond = lambda request, body: httpx.Response(
            400 if any(e["type"] == "log" for e in body["events"]) else 204)

        def run(job, rep):
            rep.stage("fetch")
            rep.log("fetch", "a line the backend refuses")
            raise httpx.HTTPStatusError("Client error '403 Forbidden' for url 'https://r2.invalid/audio?X-Amz-Signature=abc'",
                                        request=None, response=None)

        self.run_job(run)
        self.assertEqual(self.received[-1]["events"], [
            {"type": "failed", "error": "HTTPStatusError: Client error '403 Forbidden' for url '<url>'"}])
        self.assertEqual([b["seq"] for b in self.received], [1, 2, 3])

    def test_failure_is_still_attempted_when_the_callback_is_down(self):
        def respond(request, body):
            raise httpx.ConnectError("no route", request=request)

        self.respond = respond

        def run(job, rep):
            rep.stage("fetch")
            raise ValueError("bad audio")

        self.run_job(run)  # doesn't raise
        self.assertEqual(self.received[-1]["events"], [{"type": "failed", "error": "ValueError: bad audio"}])
        self.assertEqual(len(self.received), 2 * ATTEMPTS)

    def test_a_failure_the_page_explains_is_reported_with_its_code_and_any_other_without(self):
        for error, failed in ((Refused("audioLonger", "the audio is 10.0 min long"),
                               {"type": "failed", "error": "Refused: the audio is 10.0 min long", "code": "audioLonger"}),
                              (ValueError("bad audio"), {"type": "failed", "error": "ValueError: bad audio"})):
            with self.subTest(error=error):
                def run(job, rep):
                    raise error

                self.assertEqual(self.run_job(run)[-1], failed)

    def test_queued_spend_is_sent_when_the_job_is_stopped(self):
        class Cancelled(BaseException):  # like modal.exception.InputCancellation, on a timeout
            pass

        for stop, failed in ((KeyboardInterrupt, False), (Cancelled, True)):  # KeyboardInterrupt: preemption
            with self.subTest(stop=stop.__name__):
                self.received.clear()

                def run(job, rep):
                    rep.stage("gloss")
                    rep.spend("gloss", 0.5, generated=True)
                    raise stop()

                with self.assertRaises(stop):
                    self.run_job(run)
                events = [e for b in self.received for e in b["events"]]
                self.assertIn({"type": "spend", "kind": "gloss", "usd": 0.5, "generated": True}, events)
                self.assertEqual(events[-1]["type"] == "failed", failed)

    def test_the_result_must_be_delivered(self):
        self.respond = lambda request, body: httpx.Response(
            422 if any(e["type"] == "done" for e in body["events"]) else 204)

        def run(job, rep):
            rep.log("influence", "almost")
            if not rep.send({"type": "done"}, alone=True):
                raise RuntimeError("the finished learnsub could not be reported")

        events = self.run_job(run)
        self.assertEqual([e["type"] for e in events][-1], "failed")
        self.assertEqual([[e["type"] for e in b["events"]] for b in self.received], [["log"], ["done"], ["failed"]])


class ErrorTextTest(unittest.TestCase):
    def test_urls_are_removed(self):
        e = RuntimeError("GET https://bucket.r2.invalid/a?sig=1 failed, see http://x.invalid/doc.")
        self.assertEqual(error_text(e), "RuntimeError: GET <url> failed, see <url>")
        self.assertIsNone(re.search("sig=", error_text(e)))


if __name__ == "__main__":
    unittest.main()
