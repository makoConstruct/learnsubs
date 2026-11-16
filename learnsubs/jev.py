"""Minimal async client for TypeSafe Jev (System One) via OpenRouter, with an on-disk cache.

Request: {"model", "state", "questions": {key: {"type": "score"|"choice"|"noul", ...}}}
Score answers are on a 0..n-1 scale (n = number of criteria); we normalise to 0..1.
"""
import asyncio
import hashlib
import json
import random
from pathlib import Path

import httpx

from .credentials import provider, sending

MODEL = "jev-latest"
CACHE = Path("work/cache/jev")
MAX_QUESTIONS = 200  # per request; 300 short ones fit, ~2000 don't


class Jev:
    def __init__(self, concurrency=8, spend=lambda usd: None):
        """spend: called with each request's cost as it is paid."""
        self.sem = asyncio.Semaphore(concurrency)
        base, token = provider()
        self.client = httpx.AsyncClient(timeout=120, base_url=base, headers={"Authorization": f"Bearer {token}"})
        self.spend = spend
        self.cost = 0.0       # newly spent
        self.cost_all = 0.0   # incl. cached answers, for comparing methods
        self.input_tokens = 0
        self.calls = 0
        self.cached = 0
        self.asking = {}  # request key: the answer on its way, which a second asker of the same request waits for
        CACHE.mkdir(parents=True, exist_ok=True)

    async def close(self):
        await self.client.aclose()

    async def ask(self, state, questions: dict) -> dict:
        if len(questions) > MAX_QUESTIONS:  # the request would exceed Jev's input limit (on-screen letters: 2000)
            items = list(questions.items())
            parts = await asyncio.gather(*(self.ask(state, dict(items[k:k + MAX_QUESTIONS]))
                                           for k in range(0, len(items), MAX_QUESTIONS)))
            return {key: a for part in parts for key, a in part.items()}
        body = {"model": MODEL, "state": state, "questions": questions}
        key = hashlib.sha256(json.dumps(body, sort_keys=True, ensure_ascii=False).encode()).hexdigest()
        path = CACHE / f"{key}.json"
        res = json.loads(path.read_text()) if path.exists() else None
        if res is not None and "answers" in res:
            self.cached += 1
        elif key in self.asking:
            # The same request is being asked (two units alike: 部長! = "Department head!" twice in a film): one answer,
            # paid for once, and the same for both, as it would be from the cache a moment later.
            res = await self.asking[key]
            self.cached += 1
        else:
            self.asking[key] = asyncio.get_running_loop().create_future()
            try:
                sending("jev")  # an offline run (the debugger's) stops here: the question is counted, not asked
                res = await self._post(body)
                usage = res.get("usage", {})
                cost = usage.get("cost", 0) or 0
                self.cost += cost
                self.spend(cost)
                self.input_tokens += usage.get("input_tokens", 0) or 0
                self.calls += 1
                if not isinstance(res.get("answers"), dict):  # an error in a 200: not cached, so it is asked again
                    raise RuntimeError(f"Jev answered without answers: {json.dumps(res)[:300]}")
                path.write_text(json.dumps(res, ensure_ascii=False))
                self.asking[key].set_result(res)
            except BaseException as e:
                self.asking[key].set_exception(e)
                self.asking[key].exception()  # retrieved here: with no second asker it would be reported as lost
                raise
            finally:
                del self.asking[key]
        self.cost_all += res.get("usage", {}).get("cost", 0) or 0
        return res["answers"]

    async def _post(self, body):
        async with self.sem:
            for attempt in range(8):
                try:
                    r = await self.client.post("systemone", json=body)  # at its base_url
                except httpx.TransportError as e:
                    error = type(e).__name__
                    await asyncio.sleep(2 ** attempt)
                    continue
                if r.status_code in (408, 429) or r.status_code >= 500:
                    error = f"{r.status_code} {r.text[:300]}"
                    wait = float(r.headers.get("retry-after", 0) or 0) or 2 ** attempt
                    await asyncio.sleep(wait + random.random())
                    continue
                if r.status_code >= 400:
                    raise RuntimeError(f"Jev request failed: {r.status_code} {r.text[:300]}")
                return r.json()
            raise RuntimeError(f"Jev request failed after retries: {error}")


def score01(answer: dict, n_levels: int) -> float:
    return answer["score"] / (n_levels - 1)
