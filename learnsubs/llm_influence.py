"""Baseline: ask a cheap chat LLM for the whole translation x src influence matrix of a unit in one call.

An experiment on the local sections, whose translations are English: the prompt says English. (The pipeline's
own influence.py takes the translation's language.) No part of a job, so it need not work through the debugger's relay
(relay.py), which takes only the pipeline's models: its qwen requests are refused there."""
import asyncio
import hashlib
import json
import re
import sys
from pathlib import Path

import httpx

from .extract import WORK, load_config, section_lang
from .credentials import provider

# model -> extra request params (disable thinking where the model has it, to keep it cheap)
MODELS = {"deepseek/deepseek-v4-flash": {"reasoning": {"enabled": False}},
          "qwen/qwen3-235b-a22b-2507": {}}
CACHE = Path("work/cache/llm")

PROMPT = """You align a {L} subtitle with its English translation at the word level.

{L}: {src_text}
English: {tr_text}

{L} words (index: word):
{src_list}

English words (index: word):
{en_list}

For every English word i and {L} word j, rate how much of the meaning of English word i comes from {L} word j:
0 = none, 1 = slight (minor nuance or grammatical hint), 2 = substantial part of its meaning, 3 = direct translation.
Several {L} words may contribute to one English word and vice versa; most cells are 0.

Reply with JSON only: {{"matrix": [[...{n_src} integers for English word 0...], ... {n_en} rows]}}"""


async def llm_matrix(client, sem, model, unit, lang, tally):
    src = [w["core"] for w in unit["src_words"]]
    en = [w["core"] or w["surface"] for w in unit["tr_words"]]
    prompt = PROMPT.format(L=lang.name, src_text=unit["src_text"], tr_text=unit["tr_text"],
                           src_list="\n".join(f"{j}: {w}" for j, w in enumerate(src)),
                           en_list="\n".join(f"{i}: {w}" for i, w in enumerate(en)),
                           n_src=len(src), n_en=len(en))
    body = {"model": model, "messages": [{"role": "user", "content": prompt}],
            "response_format": {"type": "json_object"}, "temperature": 0, "max_tokens": 4000,
            **MODELS[model]}
    key = hashlib.sha256(json.dumps(body, sort_keys=True).encode()).hexdigest()
    path = CACHE / f"{key}.json"
    for attempt in range(4):
        if path.exists():
            res = json.loads(path.read_text())
        else:
            async with sem:
                r = await client.post("chat/completions", json=body)  # at its base_url
            if r.status_code == 429 or r.status_code >= 500:
                await asyncio.sleep(2 ** attempt)
                continue
            if r.status_code >= 400:
                raise RuntimeError(f"{model}: {r.status_code} {r.text[:300]}")
            res = r.json()
            tally["calls"] += 1
        tally["cost"] += res.get("usage", {}).get("cost", 0) or 0  # incl. cached: comparable across runs
        try:
            text = res["choices"][0]["message"]["content"]
            m = json.loads(re.search(r"\{.*\}", text, re.S).group(0))["matrix"]
            assert len(m) == len(en) and all(len(row) == len(src) for row in m)
            path.write_text(json.dumps(res))
            return [[round(min(3, max(0, float(x))) / 3, 3) for x in row] for row in m]
        except Exception:
            path.unlink(missing_ok=True)
            body["seed"] = attempt + 1  # vary the request so the retry isn't identical
            key = hashlib.sha256(json.dumps(body, sort_keys=True).encode()).hexdigest()
            path = CACHE / f"{key}.json"
    tally["failed"] += 1
    return None


async def run_section(d: Path, lang):
    CACHE.mkdir(parents=True, exist_ok=True)
    units = [u for u in json.loads((d / "units_merged.json").read_text()) if u["src_words"] and u["tr_words"]]
    sem = asyncio.Semaphore(8)
    base, token = provider()
    async with httpx.AsyncClient(timeout=180, base_url=base, headers={"Authorization": f"Bearer {token}"}) as client:
        for model in MODELS:
            tally = {"cost": 0.0, "calls": 0, "failed": 0}
            mats = await asyncio.gather(*(llm_matrix(client, sem, model, u, lang, tally) for u in units))
            out = {u["id"]: m for u, m in zip(units, mats) if m is not None}
            name = model.split("/")[1]
            (d / f"influence_llm_{name}.json").write_text(json.dumps(out))
            (d / f"influence_llm_{name}.cost.json").write_text(json.dumps(tally))
            print(f"  {model}: {len(out)}/{len(units)} units, {tally}")


def main():
    cfg = load_config()
    names = [a for a in sys.argv[1:] if not a.startswith("--")]
    for sec in cfg["sections"]:
        if not names or sec["name"] in names:
            print("llm influence", sec["name"])
            asyncio.run(run_section(WORK / sec["name"], section_lang(cfg, sec["name"])))


if __name__ == "__main__":
    main()
