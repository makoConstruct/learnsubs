"""The owner's page: a set's annotated units as one self-contained HTML document, for its owner to check by eye.

The set's score table heads it. Each unit the settled links hold follows, in the order worth checking (`order`): its
spoken line above as word boxes, each with its literal English gloss (src_gloss in links.json) under it, its
translation below (glossed too when not English), and the links drawn between them, sure solid and possible dashed.
Where the two passes differed, or Jev's rendered light falls outside the links, a unit says so in words. All text
from the set is escaped; the page loads nothing from the network.

    uv run python -m learnsubs.evalsets page SET [--limit=N]
"""
import html
import re

import numpy as np

from . import EVAL, load, spoken
from .links import differences
from .score import TIE, cell, count, rendered, table

COLUMNS = {"part": "part", "method": "method", "against": "against", "units": "units", "unsure": "unsure",
           "missing": "missing", "sure_masked": "sure masked", "top1": "top-1 sure",
           "top1_possible": "top-1 only possible", "top1_tied": "top-1 tied", "found": "sure links lit",
           "nosource_lit": "no-source words lit", "lit_false": "lit cells on no link", "cost": "cost $",
           "cost_per_1000_pairs": "$ per 1000 pairs"}


def _only(links: dict, keys: set[str]) -> dict:
    return links | {"units": {k: v for k, v in links["units"].items() if k in keys}}


def _differed(links: dict, a: dict | None, b: dict | None) -> dict[str, list[dict]]:
    """Each unit's differences between the passes, over the units the links and both passes hold, by unit id; a unit
    both passes flag unsure is no difference, whatever their reasons: only one pass flagging it is. Empty without
    both passes."""
    if a is None or b is None:
        return {}
    keys = set(links["units"]) & set(a["units"]) & set(b["units"])
    found = {}
    for d in differences(_only(a, keys), _only(b, keys)):
        if "unsure" not in d or (d["unsure"]["a"] is None) != (d["unsure"]["b"] is None):
            found.setdefault(str(d["id"]), []).append(d)
    return found


def _distance(drawn: dict, links: dict, jev: dict | None) -> int:
    """How far Jev is from a unit's links, as the scorer counts it on that unit alone: its words with a sure link whose
    brightest cell is on no link (or with nothing lit), plus its lit cells on no link. 0 without Jev's scores."""
    if jev is None:
        return 0
    c = count({"units": [drawn]}, links, jev["scores"])
    return c["words"] - c["top1_sure"] - c["top1_possible"] + c["lit_false"]


def order(units: dict, links: dict, a: dict | None, b: dict | None, jev: dict | None) -> list[int]:
    """The ids of the units the links hold, in the order worth checking: first those where the passes differed (most
    differing translated words first), then by how far Jev is from the settled links (`_distance`, most first), then
    the rest by id. Without passes or Jev's scores, that step orders nothing."""
    differed = _differed(links, a, b)

    def key(drawn: dict):
        k = str(drawn["id"])
        words = sum("word" in d for d in differed.get(k, []))
        return k not in differed, -words, -_distance(drawn, links, jev), drawn["id"]

    return [d["id"] for d in sorted((d for d in units["units"] if str(d["id"]) in links["units"]), key=key)]


def _namer(words: list[dict], glosses: list[str] | None):
    """name(i): word i as text says it, its core (else surface), numbered #n when its line has it more than once,
    and its gloss in brackets where it has one."""
    said = [w.get("core") or w["surface"] for w in words]

    def name(i: int) -> str:
        text = said[i]
        if said.count(text) > 1:
            text += f"#{said[:i + 1].count(text)}"
        gloss = glosses[i] if glosses else ""
        return f"{text} ({gloss})" if gloss else text

    return name


def _said(entry: dict, src) -> str:
    """One pass's links of a translated word in words: "去 (go), possibly 没 (not)", or "no source"."""
    parts = [src(s) for s in sorted(entry["sure"])]
    if entry["possible"]:
        parts.append("possibly " + ", ".join(src(s) for s in sorted(entry["possible"])))
    return ", ".join(parts) or "no source"


def _passes_said(found: list[dict], src, tr) -> list[str]:
    """What each pass said where they differed: one line a translated word, and one for a difference over unsure."""
    lines = []
    for d in found:
        if "unsure" in d:
            lines.append("; ".join(f"{w}: " + (f"unsure ({d['unsure'][w]})" if d["unsure"][w] else "not unsure")
                                   for w in "ab"))
        else:
            lines.append("; ".join(f"{w}: {tr(d['word'])} ← {_said(d[w], src)}" for w in "ab"))
    return lines


def _jev_said(unit: dict, reference: dict, m, src, tr) -> list[str]:
    """Where Jev's rendered light falls outside the links, in words: each translated word with a sure link whose
    brightest cells (the scorer's tie rule) are on no link, or that nothing lights; then each spoken word's other lit
    cells (those the renderer shows, not 0) on no link. Empty when Jev agrees with the links."""
    if m is None:
        return ["Jev has no scores for this unit"]
    shown = rendered(m, unit)
    lines = []
    for t in spoken(unit):
        sure, possible = set(reference["links"][t]["sure"]), set(reference["links"][t]["possible"])
        named = set()
        if sure:
            top = shown[t].max()
            brightest = np.flatnonzero(shown[t] >= top - TIE).tolist() if top > 0 else []
            if not brightest:
                lines.append(f"Jev lights nothing for {tr(t)}")
            elif not set(brightest) & (sure | possible):
                lines.append(f"Jev: {tr(t)} ← {', '.join(map(src, brightest))}, brightest, not a link")
                named = set(brightest)
        false = [s for s in np.flatnonzero(shown[t] > 0).tolist() if s not in sure | possible | named]
        if false:
            lines.append(f"Jev lights {tr(t)} ← {', '.join(map(src, false))}")
    return lines


def _box(side: str, i: int, word: dict, gloss: str, marks: list[str]) -> str:
    """One word box: the word large, its gloss small under it (none when it has none)."""
    attr = "data-t" if side == "tr" else "data-s"
    small = f"<small>{html.escape(gloss)}</small>" if gloss else ""
    return (f'<span class="{" ".join(["w", side, *marks])}" {attr}="{i}"><b>{html.escape(word["surface"])}</b>'
            f"{small}</span>")


def _mmss(seconds: float) -> str:
    return f"{int(seconds) // 60}:{int(seconds) % 60:02d}"


def _details(summary: str, lines: list[str]) -> str:
    items = "".join(f"<li>{html.escape(line)}</li>" for line in lines)
    return f"<details open><summary>{html.escape(summary)}</summary><ul>{items}</ul></details>"


def _unit(drawn: dict, reference: dict, found: list[dict], jev: dict | None) -> str:
    """A unit's section: where it is from, its two lines as word boxes with the links between them, and what the
    passes and Jev said apart from the links."""
    unit, unsure = drawn["unit"], reference["unsure"]
    src_gloss, tr_gloss = reference["src_gloss"], reference["tr_gloss"]
    src, tr = _namer(unit["src_words"], src_gloss), _namer(unit["tr_words"], tr_gloss)
    said = set(spoken(unit))
    differ_t, differ_s = set(), set()
    for d in found:
        if "word" in d:
            differ_t.add(d["word"])
            for kind in ("sure", "possible"):
                differ_s |= set(d["a"][kind]) ^ set(d["b"][kind])
    src_boxes = "".join(_box("src", i, w, src_gloss[i], ["differ"] if i in differ_s else [])
                        for i, w in enumerate(unit["src_words"]))
    tr_boxes = []
    for t, w in enumerate(unit["tr_words"]):
        links = reference["links"][t]
        if t not in said:
            marks = ["unspoken"]
        elif not unsure and not (links["sure"] or links["possible"]):
            marks = ["no-source"]
        else:
            marks = []
        if t in differ_t:
            marks.append("differ")
        tr_boxes.append(_box("tr", t, w, tr_gloss[t] if tr_gloss else "", marks))
    lines = ""
    if not unsure:
        drawn_lines = sorted((t, s, kind) for t, links in enumerate(reference["links"])
                             for kind in ("sure", "possible") for s in links[kind])
        lines = "".join(f'<path class="link-{kind}" data-t="{t}" data-s="{s}"/>' for t, s, kind in drawn_lines)
        lines = f'<svg class="lines" aria-hidden="true">{lines}</svg>'
    where = " · ".join(html.escape(str(v)) for v in (drawn["run"], drawn["source"], _mmss(unit["start"]),
                                                     drawn["part"]))
    out = [f'<section class="unit" id="u{drawn["id"]}">',
           f'<header><span class="id">#{drawn["id"]}</span> <span class="where">{where}</span></header>']
    if unsure:
        out.append(f'<p class="unsure">Unsure: {html.escape(unsure)}</p>')
    out.append(f'<div class="pair">{lines}<div class="row src">{src_boxes}</div>'
               f'<div class="row tr">{"".join(tr_boxes)}</div></div>')
    if found:
        words = sum("word" in d for d in found)
        on = ["whether the unit is unsure"] * any("unsure" in d for d in found)
        on += [f"{words} word{'s' * (words != 1)}"] * bool(words)
        out.append(_details("The annotators differed on " + " and on ".join(on), _passes_said(found, src, tr)))
    if jev is not None and not unsure:
        notes = _jev_said(unit, reference, jev["scores"].get(str(drawn["id"])), src, tr)
        if notes:
            out.append(_details("Where Jev's light falls outside the links", notes))
    out.append("</section>")
    return "\n".join(out)


def _table(rows: list[dict]) -> str:
    """The score table as the score command prints it, but for the set's name, which heads the page."""
    head = "".join(f"<th>{html.escape(label)}</th>" for label in COLUMNS.values())
    body = "".join("<tr>" + "".join(f"<td>{html.escape(cell(k, r))}</td>" for k in COLUMNS) + "</tr>" for r in rows)
    table = f'<table class="scores"><thead><tr>{head}</tr></thead><tbody>{body}</tbody></table>'
    return f'<div class="scroll">{table}</div>'


def _optional(name: str, file: str) -> dict | None:
    try:
        return load(name, file)
    except FileNotFoundError:
        return None


def page(name: str, limit: int | None = None) -> str:
    """The set's page: its score table (Jev's scores where it has them), a legend, then the units the settled links
    hold in `order`, the first `limit` of them (default all)."""
    units, links = load(name, "units.json"), load(name, "links.json")
    a, b, jev = _optional(name, "passes/a.json"), _optional(name, "passes/b.json"), _optional(name, "jev.json")
    jev_file = EVAL / name / "jev.json"
    rows = table(name, [jev_file] if jev is not None else [])
    ids = order(units, links, a, b, jev)
    shown = ids if limit is None else ids[:limit]
    by_id = {d["id"]: d for d in units["units"]}
    differed = _differed(links, a, b)
    sections = "\n".join(_unit(by_id[i], links["units"][str(i)], differed.get(str(i), []), jev) for i in shown)
    showing = f", the first {len(shown)} shown" if len(shown) < len(ids) else ""
    intro = (f"{len(ids)} of {len(units['units'])} units annotated{showing}. Units where the two annotators differed "
             "come first, then those where Jev's light is furthest from the links, then the rest.")
    parts = {"title": html.escape(name), "intro": html.escape(intro), "table": _table(rows), "units": sections}
    return re.sub(r"\{(title|intro|table|units)\}", lambda m: parts[m[1]], TEMPLATE)


TEMPLATE = """<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>{title}</title>
<style>
:root {
  --bg: #fafaf7; --fg: #1d1d1b; --muted: #6b6b66; --card: #ffffff; --edge: #d9d8d2;
  --box: #ffffff; --box-edge: #c9c8c1; --sure: #1f5fbf; --possible: #1f5fbf;
  --nosource: #b4541a; --differ: #fff0b8; --differ-edge: #c99a00; --unsure: #a3271f; --grey: #a3a29b;
}
@media (prefers-color-scheme: dark) {
  :root {
    --bg: #161615; --fg: #e9e8e3; --muted: #a09f98; --card: #1f1f1d; --edge: #3a3a36;
    --box: #262624; --box-edge: #4a4a45; --sure: #79a8f5; --possible: #79a8f5;
    --nosource: #f08a4b; --differ: #4a3d0e; --differ-edge: #d9b23a; --unsure: #f2837a; --grey: #77766f;
  }
}
* { box-sizing: border-box; }
body { margin: 0; background: var(--bg); color: var(--fg);
       font: 15px/1.45 system-ui, -apple-system, "Segoe UI", "Hiragino Sans", "Noto Sans CJK JP", sans-serif; }
main { max-width: 1200px; margin: 0 auto; padding: 20px 16px 60px; }
h1 { font-size: 22px; margin: 0 0 4px; }
.intro { color: var(--muted); margin: 0 0 14px; }
.scroll { overflow-x: auto; }
table.scores { border-collapse: collapse; font-size: 12.5px; width: 100%; }
.scores th, .scores td { padding: 3px 6px; border-bottom: 1px solid var(--edge); text-align: right; }
.scores th:nth-child(-n+3), .scores td:nth-child(-n+3) { text-align: left; }
.scores td { white-space: nowrap; }
.scores th { font-weight: 600; color: var(--muted); vertical-align: bottom; }
.legend { display: flex; flex-wrap: wrap; gap: 6px 22px; align-items: center; margin: 16px 0 22px;
          font-size: 13.5px; color: var(--muted); }
.legend span { display: inline-flex; align-items: center; gap: 7px; }
.legend svg { width: 34px; height: 10px; }
.legend .w { padding: 0 6px; }
.unit { background: var(--card); border: 1px solid var(--edge); border-radius: 10px; padding: 12px 16px 14px;
        margin: 0 0 16px; }
.unit header { font-size: 13px; color: var(--muted); margin-bottom: 10px; }
.unit header .id { color: var(--fg); font-weight: 600; }
.unsure { color: var(--unsure); font-weight: 600; margin: 0 0 8px; }
.pair { position: relative; }
.pair svg.lines { position: absolute; left: 0; top: 0; width: 100%; height: 100%; overflow: visible;
                  pointer-events: none; z-index: 0; }
.row { position: relative; z-index: 1; display: flex; flex-wrap: wrap; gap: 30px 10px; }
.row.src { margin-bottom: 54px; }
.w { display: inline-flex; flex-direction: column; align-items: center; min-width: 30px; padding: 3px 8px 4px;
     background: var(--box); border: 1px solid var(--box-edge); border-radius: 7px; cursor: default; }
.w b { font-weight: 500; font-size: 19px; line-height: 1.25; }
.w small { font-size: 12px; line-height: 1.2; color: var(--muted); margin-top: 1px; }
.w.no-source { border: 2px dashed var(--nosource); padding: 2px 7px 3px; }
.w.unspoken { color: var(--grey); border-style: dotted; }
.w.unspoken b { font-weight: 400; }
.w.differ { background: var(--differ); border-color: var(--differ-edge); }
.link-sure, .link-possible { fill: none; stroke-width: 1.6; stroke-linejoin: round; }
.link-sure { stroke: var(--sure); }
.link-possible { stroke: var(--possible); stroke-dasharray: 5 4; opacity: .55; }
.pair.focus .lines > :not(.on) { opacity: .08; }
.pair.focus .lines > .on { stroke-width: 2.4; }
.pair.focus .w:not(.on) { opacity: .4; }
details { margin-top: 10px; font-size: 14px; }
summary { cursor: pointer; color: var(--muted); }
details ul { margin: 4px 0 0; padding-left: 22px; }
</style>
</head>
<body>
<main>
<h1>{title}</h1>
<p class="intro">{intro}</p>
{table}
<div class="legend">
<span><svg><line class="link-sure" x1="0" y1="5" x2="34" y2="5"/></svg>sure link</span>
<span><svg><line class="link-possible" x1="0" y1="5" x2="34" y2="5"/></svg>possible link</span>
<span><span class="w no-source">word</span>no source (the translator added it)</span>
<span><span class="w unspoken">word</span>not spoken</span>
<span><span class="w differ">word</span>the two annotators differed</span>
<span>Hover over or tap a word to see its links alone.</span>
</div>
{units}
</main>
<script>
// Each link is a path from its spoken word's box down to its translated word's box. Where boxes have wrapped onto
// several rows, a path passes each row between them (spoken rows under its word, translated rows over its word)
// through the gap between two boxes nearest where a straight line would cross it, so it never runs over a word.
function rows(boxes) {
  const out = [];
  for (const r of boxes) {
    const row = out.find(o => Math.abs(o.top - r.top) < 4);
    if (row) { row.boxes.push(r); row.bottom = Math.max(row.bottom, r.bottom); }
    else out.push({ top: r.top, bottom: r.bottom, boxes: [r] });
  }
  for (const row of out) {
    const b = row.boxes.sort((p, q) => p.left - q.left);
    row.gaps = [b[0].left - 5, ...b.slice(1).map((r, i) => (b[i].right + r.left) / 2), b[b.length - 1].right + 5];
  }
  return out;
}
function place(pair) {
  const paths = [...pair.querySelectorAll("svg.lines path")];
  if (!paths.length) return;
  const box = pair.getBoundingClientRect(), byT = {}, byS = {};
  const rect = e => {
    const r = e.getBoundingClientRect();
    return { left: r.left - box.left, right: r.right - box.left, top: r.top - box.top, bottom: r.bottom - box.top };
  };
  const src = [...pair.querySelectorAll(".w.src")].map(rect), tr = [...pair.querySelectorAll(".w.tr")].map(rect);
  const srcRows = rows([...src]), trRows = rows([...tr]);
  for (const p of paths) {
    (byT[p.dataset.t] ||= []).push(p);
    (byS[p.dataset.s] ||= []).push(p);
  }
  // a box's ends spread over its middle, in the order of the words at their other ends
  const x = (r, all, p) =>
    r.left + (r.right - r.left) * (all.length < 2 ? .5 : .2 + .6 * all.indexOf(p) / (all.length - 1));
  for (const p of paths) {
    const s = src[p.dataset.s], t = tr[p.dataset.t];
    const x1 = x(s, byS[p.dataset.s], p), y1 = s.bottom, x2 = x(t, byT[p.dataset.t], p), y2 = t.top;
    const between = [...srcRows.filter(r => r.top > s.top + 4), ...trRows.filter(r => r.bottom < t.top)];
    const points = [[x1, y1]];
    for (const r of between) {
      const at = x1 + (x2 - x1) * ((r.top + r.bottom) / 2 - y1) / (y2 - y1);
      const g = r.gaps.reduce((best, g) => Math.abs(g - at) < Math.abs(best - at) ? g : best);
      points.push([g, r.top - 5], [g, r.bottom + 5]);
    }
    points.push([x2, y2]);
    p.setAttribute("d", "M" + points.map(q => q.map(v => v.toFixed(1)).join(" ")).join(" L"));
  }
}
function focus(pair, w) {
  pair.classList.toggle("focus", !!w);
  pair.querySelectorAll(".on").forEach(e => e.classList.remove("on"));
  if (!w) return;
  w.classList.add("on");
  const key = w.classList.contains("tr") ? "t" : "s";
  for (const p of pair.querySelectorAll(`path[data-${key}="${w.dataset[key]}"]`)) {
    p.classList.add("on");
    pair.querySelector(`.w.tr[data-t="${p.dataset.t}"]`).classList.add("on");
    pair.querySelector(`.w.src[data-s="${p.dataset.s}"]`).classList.add("on");
  }
}
const pairs = [...document.querySelectorAll(".pair")];
const placeAll = () => pairs.forEach(place);
for (const pair of pairs) {
  pair.addEventListener("mouseover", e => focus(pair, e.target.closest(".w")));
  pair.addEventListener("mouseleave", () => focus(pair, null));
  pair.addEventListener("click", e => focus(pair, e.target.closest(".w")));
}
placeAll();
window.addEventListener("load", placeAll);
window.addEventListener("resize", placeAll);
if (document.fonts) document.fonts.ready.then(placeAll);
</script>
</body>
</html>
"""
