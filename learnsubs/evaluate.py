"""Compare influence methods (Jev variants, cheap LLMs) against a gold annotation.

The evaluation set is frozen in eval/<section>/ (units_merged.json, gold.json, influence_*.json) so
re-running the pipeline can't silently change the units the gold annotation refers to.
"""
import json
import sys
from pathlib import Path

import numpy as np

from .render import order_repeats

EVAL = Path("eval")


def _repeated(words):
    norm = [w.lower() for w in words]
    return [norm.count(w) > 1 for w in norm]


def ease(x, floor=0.2):
    """Same as the renderer: drop faint scores (theme min_influence), then 1-(1-x)^2 to lift
    Jev's systematically low scores."""
    x = np.where(np.asarray(x) < floor, 0.0, x)
    return 1 - (1 - x) ** 2


def sharpen(m, g=1.0):
    """Same row/column competition as the renderer."""
    m = np.asarray(m, float)
    return m * ((m / (m.max(1, keepdims=True) + 1e-9)) * (m / (m.max(0, keepdims=True) + 1e-9))) ** (g / 2)


def _order(m, u):
    """Same repeated-word pairing as the renderer."""
    return order_repeats(m, [w["core"] or w["surface"] for w in u["tr_words"]], [w["core"] for w in u["src_words"]],
                         {"repeat_damp": 0.25})


def evaluate(d: Path):
    gold = json.loads((d / "gold.json").read_text())
    units = {str(u["id"]): u for u in json.loads((d / "units_merged.json").read_text())}
    rows = []
    variants = []
    for f in sorted(d.glob("influence_*.json")):
        if f.name.endswith(".cost.json"):
            continue
        name = f.stem.removeprefix("influence_")
        pred = json.loads(f.read_text())
        variants.append((name, f, pred))
        variants.append((name + "+ease", f, {k: ease(np.array(m)).tolist() for k, m in pred.items()}))
        variants.append((name + "+comp+ease", f, {k: ease(sharpen(m)).tolist() for k, m in pred.items()}))
        variants.append((name + "+order+comp+ease", f, {k: ease(sharpen(_order(m, units[k]))).tolist()
                                                         for k, m in pred.items()}))
        if any("allowed" in u for u in units.values()):
            masked = {k: (np.array(m) * np.array(units[k]["allowed"])).tolist() for k, m in pred.items()}
            variants.append((name + "+mask+ease", f, {k: ease(np.array(m)).tolist() for k, m in masked.items()}))
    for name, f, pred in variants:
        cost_f = f.with_suffix(".cost.json")
        cost = json.loads(cost_f.read_text())["cost"] if cost_f.exists() else None
        g_all, p_all, g_rep, p_rep = [], [], [], []
        top1_hits = top1_n = 0
        for uid, G in gold.items():
            if uid not in pred:
                continue
            G, P = np.array(G, float), np.array(pred[uid], float)
            u = units[uid]
            en_rep = _repeated([w["core"] or w["surface"] for w in u["tr_words"]])
            src_rep = _repeated([w["core"] for w in u["src_words"]])
            g_all += G.ravel().tolist()
            p_all += P.ravel().tolist()
            mask = np.array(en_rep)[:, None] | np.array(src_rep)[None, :]
            g_rep += G[mask].tolist()
            p_rep += P[mask].tolist()
            for i in range(G.shape[0]):  # does the brightest predicted src word match a gold source?
                if G[i].max() >= 0.67:
                    top1_n += 1
                    top1_hits += G[i, P[i].argmax()] >= 0.67
        g_all, p_all = np.array(g_all), np.array(p_all)
        rows.append({
            "method": name, "units": sum(uid in pred for uid in gold),
            "pearson": round(float(np.corrcoef(g_all, p_all)[0, 1]), 3),
            "mae": round(float(np.abs(g_all - p_all).mean()), 3),
            "top1_acc": round(top1_hits / max(1, top1_n), 3),
            "pearson_repeated_words": round(float(np.corrcoef(g_rep, p_rep)[0, 1]), 3) if len(g_rep) > 2 else None,
            "repeated_cells": len(g_rep),
            "cost_usd": round(cost, 4) if cost is not None else None,
        })
    return rows


def main():
    for name in sys.argv[1:] or ["B_kaworu"]:
        d = EVAL / name
        rows = evaluate(d)
        (d / "eval.json").write_text(json.dumps(rows, indent=1))
        cols = list(rows[0])
        print(" | ".join(cols))
        for r in rows:
            print(" | ".join(str(r[c]) for c in cols))


if __name__ == "__main__":
    main()
