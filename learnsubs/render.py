"""Render animated bilingual subtitles.

Activation of a spoken-language (src) word is 1 while it's spoken (with short attack/release ramps). A translated
word's activation is max_j(influence[tr][src_j] * activation_j), with influences sharpened by
row/column competition (after repeated words are paired up in order) and those below min_influence dropped. Activations are shaped by 1-(1-x)^ease_power so weak links stay visible.
Activation drives colour (idle -> active), opacity (idle -> active) and glyph weight (thicken).

Each line is drawn as two ASS layers: an outline-only layer and a fill layer whose border is the
fill colour, so animating that border makes the glyphs bolder without fattening the black outline.
Lines that are on screen at the same time are stacked so they never overlap.

Theme: themes/default.json, overridden by --theme=FILE.
Outputs per section: out/<name>.ass, out/<name>.mkv, and out/<name>.timings.json, the archive's file: timings and
influences without the subtitle text (see timings.py), plus out/<name>.src.srt when that text is our own transcript.
"""
import json
import math
import shutil
import subprocess
import sys
from pathlib import Path

from . import langs
from .extract import WORK, load_config, section_lang, source, sub_file
from .timings import export
from .width import cols

OUT = Path("out")
DEFAULT_THEME = Path(__file__).resolve().parent.parent / "themes" / "default.json"


def load_theme(path=None):
    theme = json.loads(DEFAULT_THEME.read_text())
    if path:
        theme.update(json.loads(Path(path).read_text()))
    return theme


# ---------- curves ----------

def activity(t, s, e, th):
    a, r = th["attack"], th["release"]
    if t <= s - a or t >= e + r:
        return 0.0
    if t < s:
        return (t - (s - a)) / a
    if t <= e:
        return 1.0
    return 1 - (t - e) / r


def ease(x, th):
    return 1 - (1 - x) ** th["ease_power"]


def _alike(a, b):
    return a == b or (min(len(a), len(b)) >= 2 and (a.startswith(b) or b.startswith(a)))


def order_repeats(infl, tr_cores, src_cores, th):
    """Jev scores each word pair on its own, so every "kappa" links to every カッパ about equally.
    When a translated word repeats and its best src sources look alike, pair the occurrences up in order
    (k-th with k-th, spread proportionally when the counts differ) and damp the other pairings."""
    damp, tau = th["repeat_damp"], 0.5
    out = [row[:] for row in infl]
    groups = {}
    for i, w in enumerate(tr_cores):
        groups.setdefault(w.lower(), []).append(i)
    for rows in groups.values():
        if len(rows) < 2:
            continue
        best = {src_cores[max(range(len(src_cores)), key=infl[i].__getitem__)] for i in rows if max(infl[i]) >= tau}
        cols = [j for j, w in enumerate(src_cores) if any(_alike(w, b) for b in best)]
        if len(cols) < 2:
            continue
        keep = {(i, cols[round(k * (len(cols) - 1) / (len(rows) - 1))]) for k, i in enumerate(rows)}
        keep |= {(rows[round(k * (len(rows) - 1) / (len(cols) - 1))], j) for k, j in enumerate(cols)}
        for i in rows:
            for j in cols:
                if (i, j) not in keep:
                    out[i][j] *= damp
    return out


def sharpen(infl, th):
    """Competition: scale each link by sqrt(its share of the row max * its share of the column max)
    ** competition. A src word that clearly belongs to one translated word stops lighting look-alikes
    (初号 -> "01", not "1"); on the gold sets this halves false highlights. Then drop faint links."""
    g = th["competition"]
    rmax = [max(r) or 1.0 for r in infl]
    cmax = [max(c) or 1.0 for c in zip(*infl)]
    out = []
    for i, r in enumerate(infl):
        row = []
        for j, x in enumerate(r):
            y = x * ((x / rmax[i]) * (x / cmax[j])) ** (g / 2) if g else x
            row.append(y if y >= th["min_influence"] else 0.0)
        out.append(row)
    return out


# ---------- ASS helpers ----------

def ass_time(t):
    cs = round(max(0.0, t) * 100)
    return f"{cs // 360000}:{cs // 6000 % 60:02d}:{cs // 100 % 60:02d}.{cs % 100:02d}"


def _rgb(hex_color):
    h = hex_color.lstrip("#")
    return [int(h[k:k + 2], 16) for k in (0, 2, 4)]


def ass_color(rgb):
    r, g, b = (round(c) for c in rgb)
    return f"&H{b:02X}{g:02X}{r:02X}&"


def ass_alpha(opacity):
    return f"&H{round((1 - max(0.0, min(1.0, opacity))) * 255):02X}&"


def _escape(text):
    return text.replace("{", "(").replace("}", ")").replace("\\", "/")


class Look:
    """Maps an activation in [0,1] to override tags for the two layers."""

    def __init__(self, th):
        self.th = th
        self.idle, self.active = _rgb(th["idle_color"]), _rgb(th["active_color"])

    def opacity(self, a):
        return self.th["idle_opacity"] + (self.th["active_opacity"] - self.th["idle_opacity"]) * a

    def outline_tags(self, a):
        op = self.opacity(a)
        return (f"\\1a&HFF&\\bord{self.th['outline'] + self.th['thicken'] * a:.2f}"
                f"\\3a{ass_alpha(op)}\\4a{ass_alpha(op * 0.5)}")

    def fill_tags(self, a):
        col = ass_color([i + (j - i) * a for i, j in zip(self.idle, self.active)])
        op = ass_alpha(self.opacity(a))
        return f"\\shad0\\bord{self.th['thicken'] * a:.2f}\\1c{col}\\3c{col}\\1a{op}\\3a{op}"


def animated(text, act_at, keytimes, t0, tags):
    """Override block that animates `tags(activation)` along the piecewise-linear activation curve."""
    out = [tags(act_at(t0))]
    prev_t, prev_a = t0, act_at(t0)
    for t in keytimes:
        a = act_at(t)
        if abs(a - prev_a) > 0.01:
            out.append(f"\\t({round((prev_t - t0) * 1000)},{round((t - t0) * 1000)},{tags(a)})")
        prev_t, prev_a = t, a
    return "{" + "".join(out) + "}" + _escape(text)


# ---------- line breaking ----------

def break_lines(lengths, max_cols):
    """Split word indices into balanced lines of roughly equal width, each ~<= max_cols (width.cols)."""
    total = sum(lengths)
    n = max(1, math.ceil(total / max_cols))
    lines, cur, acc = [], [], 0
    for k, ln in enumerate(lengths):
        if cur and len(lines) < n - 1 and acc + ln / 2 > total / n * (len(lines) + 1):
            lines.append(cur)
            cur = []
        cur.append(k)
        acc += ln
    lines.append(cur)
    return lines


def break_tr(tr, max_cols, joiner=" "):
    """Translated words as their cues' own lines (a word with `br` starts one, so each cue does too), each balanced into
    more if too long. joiner: between the words ("" for languages written without spaces)."""
    lines, start = [], 0
    for k in range(1, len(tr) + 1):
        if k == len(tr) or tr[k].get("br"):
            lines += [[start + i for i in line]
                      for line in break_lines([cols(w["surface"]) + cols(joiner) for w in tr[start:k]], max_cols)]
            start = k
    return lines


def tr_joiner(code: str) -> str:
    """Between translated words on screen: none for languages written without spaces (langs.UNSPACED)."""
    return "" if code in langs.UNSPACED else " "


# ---------- units -> display blocks ----------

def plan_unit(u, infl, th, tr_code="en"):
    """Display window, line breaks and activation functions for one unit, translated into `tr_code`."""
    src, tr = u["src_words"], u["tr_words"]
    show_src = th["show_src"] and bool(src)
    if not tr and not show_src:
        return None
    spoken = [(w["start"], w["end"]) for w in src if w["start"] is not None]
    core0 = min([s - th["attack"] for s, _ in spoken], default=u["start"])
    core1 = max([e + th["release"] for _, e in spoken], default=u["end"])
    keys = sorted({k for s, e in spoken for k in (s - th["attack"], s, e, e + th["release"])})

    def src_act(j):
        w = src[j]
        return lambda t: ease(activity(t, w["start"], w["end"], th), th)

    if infl:
        infl = order_repeats(infl, [w["core"] or w["surface"] for w in tr], [w["core"] for w in src], th)
    sharp = sharpen(infl, th) if infl else None

    def tr_act(i):
        row = sharp[i]
        return lambda t: ease(max([row[j] * activity(t, w["start"], w["end"], th)
                                   for j, w in enumerate(src)] + [0.0]), th)

    joiner = tr_joiner(tr_code)
    tr_lines = break_tr(tr, th["max_tr_cols"], joiner) if tr else []
    src_lines = break_lines([cols(w["surface"]) for w in src], th["max_src_cols"]) if show_src else []
    lh = th["line_height"]
    height = len(tr_lines) * th["tr_size"] * lh
    if src_lines:
        height += th["src_gap"] + len(src_lines) * th["src_size"] * lh
    return {"u": u, "infl": infl, "keys": keys, "src_act": src_act, "tr_act": tr_act,
            "tr_lines": tr_lines, "src_lines": src_lines, "tr_joiner": joiner, "height": height, "core": (core0, core1),
            "t0": min(u["start"], core0 - th["lead_in"]), "t1": max(u["end"], core1 + th["lead_out"])}


def layout(blocks, th):
    """Trim the optional lead-in/out padding against neighbours, then stack blocks that still
    overlap in time at increasing heights so no two visible lines ever cover each other."""
    blocks.sort(key=lambda b: b["t0"])
    for a, b in zip(blocks, blocks[1:]):
        if a["t1"] > b["t0"]:
            spoken_overlap = a["core"][1] - b["core"][0]
            if spoken_overlap < th["max_overlap_cut"]:
                # Quick exchange: hand over at the boundary (a's fade-out tail is cut short).
                cut = (max(a["core"][1], b["core"][0] - th["lead_in"]) if spoken_overlap <= 0
                       else (a["core"][1] + b["core"][0]) / 2)
                a["t1"] = b["t0"] = max(cut, a["t0"] + 0.1)
    placed = []
    for b in blocks:
        b["t0"] = max(b["t0"], 0.0)
        live = [p for p in placed if p["t1"] > b["t0"] + 0.01]
        taken = {p["slot"] for p in live}
        b["slot"] = next(k for k in range(len(live) + 1) if k not in taken)
        b["margin"] = max([th["margin_bottom"]] + [p["margin"] + p["height"] + th["stack_gap"]
                                                   for p in live if p["slot"] < b["slot"]])
        placed.append(b)
    return blocks


def block_events(b, th, look, word_gap):
    u, t0, t1 = b["u"], b["t0"], b["t1"]
    keys = [k for k in b["keys"] if t0 < k <= t1]
    src, tr = u["src_words"], u["tr_words"]

    def runs(words, lines, act, sep, tags):
        # Words joined without spaces keep a space they end with (between Thai clauses: text.tokenize_tr).
        strip = str.lstrip if sep == "" else str.strip
        out = []
        for line in lines:
            parts = [animated(strip(words[k]["surface"]), act(k), keys, t0, tags) for k in line]
            out.append(sep.join(parts))
        return "\\N".join(out)

    events = []
    margin = round(b["margin"])
    if tr:
        if b["infl"] is not None and src:
            act, lk = b["tr_act"], look
        else:  # no src words to link to: show plainly
            act, lk = (lambda i: lambda t: 1.0), Look(dict(th, active_opacity=th["tr_only_opacity"]))
        events += [(0, "TR", margin, runs(tr, b["tr_lines"], act, b["tr_joiner"], lk.outline_tags)),
                   (1, "TR", margin, runs(tr, b["tr_lines"], act, b["tr_joiner"], lk.fill_tags))]
    if b["src_lines"]:
        sm = margin + round(len(b["tr_lines"]) * th["tr_size"] * th["line_height"] + th["src_gap"])
        events += [(0, "SRC", sm, runs(src, b["src_lines"], b["src_act"], word_gap, look.outline_tags)),
                   (1, "SRC", sm, runs(src, b["src_lines"], b["src_act"], word_gap, look.fill_tags))]
    return [f"Dialogue: {layer},{ass_time(t0)},{ass_time(t1)},{style},,0,0,{mv},,{text}"
            for layer, style, mv, text in events]


ASS_HEADER = """[Script Info]
ScriptType: v4.00+
PlayResX: 1280
PlayResY: 720
WrapStyle: 2
ScaledBorderAndShadow: yes

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
{src_style}
{tr_style}

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
"""


def ass_header(th, lang_code, tr_code):
    """Each style is in its side's language: the font for its script (langs.font), and for right-to-left languages
    Encoding -1, which has libass take each line's base direction from its text (it is left to right otherwise)."""
    oc = ass_color(_rgb(th["outline_color"])).rstrip("&")

    def style(name, size, code):
        rtl = langs.REGISTRY.get(code, {}).get("rtl", False)
        return (f"Style: {name},{langs.font(th['font'], code)},{size},&H00FFFFFF,&H00FFFFFF,{oc},&H80000000,0,0,0,0,"
                f"100,100,0,0,1,{th['outline']},{th['shadow']},2,40,40,0,{-1 if rtl else 1}")
    return ASS_HEADER.format(src_style=style("SRC", th["src_size"], lang_code), tr_style=style("TR", th["tr_size"], tr_code))


def ass_text(units, infl, th, lang, tr_code="en"):
    """The .ass file for units (units_merged.json) and their influences ({unit id: matrix}), with the blocks."""
    look = Look(th)
    blocks = layout([b for u in units if (b := plan_unit(u, infl.get(str(u["id"])), th, tr_code))], th)
    word_gap = lang.word_gap if th["src_word_gap"] is None else th["src_word_gap"]
    lines = [ev for b in blocks for ev in block_events(b, th, look, word_gap)]
    return ass_header(th, lang.code, tr_code) + "\n".join(lines) + "\n", blocks


def render_section(d: Path, name: str, lang, th: dict, generated=(), tr_code="en"):
    """tr_code: the language of the translation (tr.srt), sections.json "tr_lang"."""
    units = json.loads((d / "units_merged.json").read_text())
    infl = json.loads((d / f"influence_{th['method']}.json").read_text())
    grouped = d / f"groups_{th['method']}.json"  # only a claims mode writes it
    groups = json.loads(grouped.read_text()) if grouped.exists() else None
    glossed = d / "glosses.json"
    glosses = json.loads(glossed.read_text()) if glossed.exists() else None
    text, blocks = ass_text(units, infl, th, lang, tr_code)
    OUT.mkdir(exist_ok=True)
    ass = OUT / f"{name}.ass"
    ass.write_text(text)
    timings, misses = export(d, lang, units, infl, language=tr_code, groups=groups, glosses=glosses)
    (OUT / f"{name}.timings.json").write_text(json.dumps(timings, ensure_ascii=False, separators=(",", ":")))
    if misses:
        print(f"  {len(misses)} words not found in their cue's text, left empty")
    for side in generated:  # our own transcript: the viewer needs it to rebuild the words (DESIGN.md)
        shutil.copy(d / f"{side}.srt", OUT / f"{name}.{side}.srt")
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-i", str(d / "clip.mkv"), "-i", str(ass),
                    "-map", "0", "-map", "1", "-c", "copy", "-metadata:s:s:0", f"language={lang.iso3}",
                    "-metadata:s:s:0", "title=learnsubs", "-disposition:s:0", "default",
                    str(OUT / f"{name}.mkv")], check=True)
    stacked = sum(b["slot"] > 0 for b in blocks)
    print(f"  wrote {ass} ({len(blocks)} blocks, {stacked} stacked to avoid overlap) and {OUT / (name + '.mkv')}")


def reference(learnsub_path, out_dir):
    """Writes the web renderer's parity fixtures (web/src/lib/render/fixtures/B_kaworu.ref.json and .ref.ass, compared
    by plan.spec.ts and ass.spec.ts) from a render-format learnsub.json, Japanese with an English translation:
    python -c 'from learnsubs.render import reference; reference("web/src/lib/render/fixtures/B_kaworu.learnsub.json",
    "web/src/lib/render/fixtures")'"""
    data = json.loads(Path(learnsub_path).read_text())
    th = load_theme()
    units = [dict(u, tr_words=u.get("tr_words", u.get("en_words", []))) for u in data["units"]]
    infl = {str(u["id"]): u["influence"] for u in units if u.get("influence")}
    text, blocks = ass_text(units, infl, th, langs.get("ja"), "en")
    ref = {"theme": {k: v for k, v in th.items() if not k.startswith("show_") or k == "show_src"}, "blocks": []}
    for b in blocks:
        times = [b["t0"] + (b["t1"] - b["t0"]) * k / 24 for k in range(25)]
        ref["blocks"].append({
            "id": b["u"]["id"], "t0": b["t0"], "t1": b["t1"], "slot": b["slot"], "margin": b["margin"],
            "height": b["height"], "tr_lines": b["tr_lines"], "src_lines": b["src_lines"], "times": times,
            "src": [[b["src_act"](j)(t) for t in times] for j in range(len(b["u"]["src_words"]))],
            "tr": [[b["tr_act"](i)(t) for t in times] for i in range(len(b["u"]["tr_words"]))] if b["infl"] else [],
        })
    out = Path(out_dir)
    (out / "B_kaworu.ref.json").write_text(json.dumps(ref, ensure_ascii=False))
    (out / "B_kaworu.ref.ass").write_text(text)


def main():
    cfg = load_config()
    args = sys.argv[1:]
    theme_path = next((a.split("=", 1)[1] for a in args if a.startswith("--theme=")), None)
    th = load_theme(theme_path)
    names = [a for a in args if not a.startswith("--")]
    for sec in cfg["sections"]:
        if not names or sec["name"] in names:
            print("rendering", sec["name"])
            film = source(cfg, sec)
            generated = [side for side in ("src", "tr") if sub_file(film, side) is None]
            render_section(WORK / sec["name"], sec["name"], section_lang(cfg, sec["name"]), th, generated,
                           film.get("tr_lang", "en"))


if __name__ == "__main__":
    main()
