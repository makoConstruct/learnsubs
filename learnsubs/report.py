"""The job's reporting to its callback (web/convex/http.ts), for job.py: events in ordered batches (Reporter), the
printed log (LogLines), and failures the job's page explains (Refused)."""
import contextlib
import io
import json
import os
import re
import sys
import threading
import time
import uuid

ATTEMPTS = 4  # per callback request and upload, 1, 2 and 4 s apart, on transport errors, 408, 429 and 5xx
URL = re.compile(r"\b[a-z][a-z0-9+.-]*://[^\s'\"<>]+", re.I)


class Refused(ValueError):
    """A failure the job's page explains to the viewer by its code (web/src/lib/job-labels.ts FAILURES): its message
    stays the job's English detail, for problem reports and the console."""

    def __init__(self, code: str, message: str):
        super().__init__(message)
        self.code = code


def error_text(e: BaseException) -> str:
    """An exception as the job reports it, without URLs: httpx errors quote the inputs' signed URLs."""
    return URL.sub("<url>", f"{type(e).__name__}: {e}")


def retrying(request):
    """request()'s response, retrying transport errors, 408, 429 and 5xx (ATTEMPTS); raises if there is none."""
    import httpx
    for attempt in range(ATTEMPTS):
        if attempt:
            time.sleep(2 ** (attempt - 1))
        try:
            r = request()
        except httpx.TransportError:
            if attempt == ATTEMPTS - 1:
                raise
            continue
        if not (r.status_code in (408, 429) or r.status_code >= 500) or attempt == ATTEMPTS - 1:
            return r.raise_for_status()


class Reporter:
    """Sends events to Convex in ordered batches: stage changes at once, log lines and spend at most every 2 s.

    Each batch carries this run's id and its number, and a retry resends the same body, so Convex can ignore
    repeats. Transient failures are retried a few times under the lock, which keeps the batches in order. A batch
    still undelivered after that, or refused (any other 4xx), is printed and dropped: sending never raises into
    the job, which logs from print() (LogLines) and from the gloss's progress callback. Only upload_urls and
    published raise, since the job needs their answers."""

    def __init__(self, callback: str, job_id: str):
        import httpx
        self.url, self.job, self.run, self.seq = callback, job_id, uuid.uuid4().hex, 0
        self.http = httpx.Client(timeout=30, headers={"Authorization": f"Bearer {os.environ['PIPELINE_SECRET']}"})
        self.buf, self.last, self.lock = [], 0.0, threading.Lock()
        self.record = None  # (file, time.monotonic() at the job's start): where send also writes each event (job.recorded)

    def send(self, *events, now=False, alone=False) -> bool:
        """Queues events, and sends the queue if `now` or 2 s after the last send. Spend adds up per kind in the
        queue. alone: what was queued goes first, so these events get a batch of their own (a dropped batch loses
        everything in it).

        Returns whether these events got through: False if the batch holding them was sent and dropped, True if it
        was delivered or is still queued. With `alone` that batch is theirs only. The batch of what was queued before
        them may have been dropped (it is printed, as any dropped batch is) and this still returns True: a caller that
        must know its event arrived (job.py, for `source`, `translation` and `done`) is told about that event, not
        about the log lines sent before it."""
        if self.record is not None:
            with contextlib.suppress(Exception):  # the record is for debugging: it never stops an event
                path, started = self.record
                at = round((time.monotonic() - started) * 1000)
                with path.open("a", encoding="utf-8") as f:
                    f.writelines(json.dumps({**e, "at": at}, ensure_ascii=False) + "\n" for e in events)
        with self.lock:
            if alone:
                self._flush()
            for e in events:
                same = e["type"] == "spend" and next((q for q in self.buf if q["type"] == "spend" and q["kind"] == e["kind"]
                                                      and q["generated"] == e["generated"]), None)
                if same:
                    same["usd"] += e["usd"]
                else:
                    self.buf.append(dict(e))
            return self._flush() if now or alone or time.monotonic() - self.last > 2 else True

    def flush(self) -> bool:
        """Sends what is queued. False if that batch was dropped."""
        with self.lock:
            return self._flush()

    def _flush(self) -> bool:
        if not self.buf:
            return True
        self.seq += 1
        events = [dict(e, usd=round(e["usd"], 6)) if e["type"] == "spend" else e for e in self.buf]
        body = {"job_id": self.job, "run": self.run, "seq": self.seq, "events": events}
        self.buf, self.last = [], time.monotonic()
        try:
            self._post("", body)
            return True
        except Exception as e:
            # Not print(): that is the job's log, which comes back here.
            sys.__stdout__.write(f"dropped undelivered batch {self.seq} ({error_text(e)}): {json.dumps(events)}\n")
            return False

    def _post(self, path, body):
        """The response to `body` at the callback + path, retrying transient failures; raises if there is none."""
        return retrying(lambda: self.http.post(self.url + path, json=body))

    def stage(self, id, state="active", **counts):
        self.send({"type": "stage", "id": id, "state": state, **counts}, now=True)

    def log(self, stage, text, kind=""):
        self.send({"type": "log", "stage": stage, "text": text, "kind": kind})

    def spend(self, kind, usd, generated=False):
        if usd:
            self.send({"type": "spend", "kind": kind, "usd": usd, "generated": generated})

    def upload_urls(self, roles):
        return self._post("/upload", {"job_id": self.job, "roles": roles}).json()

    def published(self):
        """What the job has published so far, by any of its runs: {"source": its signed URL or None, "translations":
        their kinds}. Raises without an answer: taking that for "nothing" would make a second source. A job that has
        ended or hasn't started is answered 409, which raises at once (retrying): its late rerun stops before any paid
        work."""
        return self._post("/resume", {"job_id": self.job}).json()


class LogLines(io.TextIOBase):
    """stdout that also sends each printed line to the job's log."""

    def __init__(self, rep: Reporter, stage: list):
        self.rep, self.stage, self.part = rep, stage, ""

    def write(self, s):
        sys.__stdout__.write(s)
        self.part += s
        *lines, self.part = self.part.split("\n")
        for line in lines:
            if line.strip():
                self.rep.log(self.stage[0], line.strip())
        return len(s)
