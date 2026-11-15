"""The viewer's subtitles read for a job (job.py): SRT or ASS as src.srt / tr.srt, with furigana, signs, karaoke and
songs taken out and typeset pieces joined (as_srt), put on the audio's timeline (coarse_sync) or a translation on its
source's (sync_translation), and their overlap with a source (subtitle_overlap)."""
import math
import re
from pathlib import Path

from . import trace
from .report import Refused

# ASS styles that can be processed, which the sign detection goes over in turn (job.py's limits).
MAX_STYLES = 5000
# Lines enough to tell whether subtitles fit what they are compared with: a translation is synced to its source only
# when each has this many dialogue lines (a correlation of a handful of line starts has no meaningful peak: a one-line
# source moved a translation +87.7 s at confidence 6.3, over sync.ONSET_MIN_Z), and alignment judges how subtitles fit
# the audio only on this many (job.check_alignment).
ENOUGH_LINES = 20


def subtitle_overlap(cues, source_cues) -> float:
    """The fraction of the source's dialogue time (start, end) cues cover, in ms on its timeline (own-subtitles.ts)."""
    def joined(spans):
        out = []
        for start, end in sorted(spans):
            if out and start <= out[-1][1]:
                out[-1][1] = max(out[-1][1], end)
            else:
                out.append([start, end])
        return out

    source, track = joined(source_cues), joined(cues)
    total = sum(end - start for start, end in source)
    covered = sum(max(0, min(end, t_end) - max(start, t_start)) for start, end in source for t_start, t_end in track)
    return covered / total if total else 0


def _clock(seconds: float) -> str:
    """m:ss, or h:mm:ss from an hour on."""
    s = max(0, round(seconds))
    return f"{s // 3600}:{s // 60 % 60:02d}:{s % 60:02d}" if s >= 3600 else f"{s // 60}:{s % 60:02d}"


def moved_note(moved: dict, reference: str) -> str:
    """The log's account of subtitles sync.sync_srt moved onto the `reference` ("audio" or "source"): how late they
    were (the subtitles' time at the reference's start), with the rate when they were made for another frame rate
    (named, within 1e-4 of a standard ratio) or drift (0.05% or more: 0.1 s/min is 0.17%; less is a fitted slope's
    noise); in parts where the timing steps, each up to where the next takes over on the reference (the earlier of
    where it ends and where the next starts: the cut, whichever has the stretch the other lacks); the lines dropped."""
    from .sync import RATIOS, rate_name

    def part(rate, lag, sep):
        late = f"{round(rate * lag, 1) + 0.0:+.1f} s"
        standard = next((r for r in RATIOS[1:] if abs(rate - r) < 1e-4), None)
        if standard is None and abs(rate - 1) < 5e-4:
            return late
        return f"x{rate_name(standard or rate)}{sep}{late}"

    segments, dropped = moved["segments"], moved["dropped"]
    tail = f"; {dropped} line{'s' * (dropped != 1)} dropped" if dropped else ""
    if not segments:  # sync_srt always gives one or more
        return f"subtitles off the {reference}{f' ({tail[2:]})' if tail else ''}, moved (confidence {moved['z']:.1f})"
    if len(segments) == 1:
        _, _, rate, lag = segments[0]
        return f"subtitles off the {reference} ({part(rate, lag, ', ')}{tail}), moved (confidence {moved['z']:.1f})"
    parts = [f"{part(rate, lag, ' ')} to {_clock(min(end / rate - lag, end / next_rate - next_lag))}"
             for (_, end, rate, lag), (_, _, next_rate, next_lag) in zip(segments, segments[1:])]
    parts.append(f"{part(*segments[-1][2:], ' ')} after")
    return f"subtitles off the {reference} in {len(segments)} parts ({', '.join(parts)}{tail}), moved"


def moved_windows(time_map, windows) -> list[list[int]]:
    """Song windows ([start, end] ms) on the timeline the subtitles were moved to by `time_map` (sync.TimeMap): each
    part of a window in one segment is mapped as a cue starting there would be (TimeMap.apply: removed when it ends
    at or before 0, its start clamped at 0), so a window across a cut becomes its parts, whose union is the song on
    the audio. Known limit: a window inside a stretch the audio lacks (subtitle time inserted at a cut) can't be told
    from any other, since time_map's segments cover all subtitle time; it is mapped like the rest and may land on
    real speech, which a transcribed job then leaves untranscribed (as promo lines in such a stretch can survive).
    Defensively, a part in no segment is removed, as apply drops a cue starting there."""
    out = []
    for start, end in windows:
        for segment in time_map.segments:
            lo, hi = max(start, segment.sub_from_ms), min(end, segment.sub_to_ms)
            if lo < hi and (window := time_map.apply(lo, hi)):
                out.append(list(window))
    return sorted(out)


def coarse_sync(d: Path, sides: dict) -> None:
    """Subtitles made for another release can be far off this audio (src_mono16k.wav): src.srt or tr.srt (the sides
    present, by side their song windows) are put on its timeline before anything reads them, their song windows with
    them."""
    from . import sync
    act = sync.activity(d / "src_mono16k.wav")
    for side in sides:
        if moved := sync.sync_srt(d / f"{side}.srt", act):
            print(f"{side}: {moved_note(moved, 'audio')}")
            sides[side] = moved_windows(moved["map"], sides[side])


def dialogue_lines(srt: Path) -> list[tuple[int, int]]:
    """An SRT file's dialogue lines, (start, end) ms: what a sync is made from, and needs ENOUGH_LINES of."""
    from . import sync
    return sync._dialogue(sync._load(srt))


def sync_translation(tr_srt: Path, src_srt: Path) -> None:
    """A translation (tr_srt) made for another release can be far off its source (src_srt, on the audio's timeline):
    it is put on the source's by their line starts (its timing can follow the speech too loosely to be found on the
    audio), when each has ENOUGH_LINES dialogue lines."""
    from . import sync
    src, tr = map(dialogue_lines, (src_srt, tr_srt))
    if min(len(src), len(tr)) < ENOUGH_LINES:
        return
    frames = math.ceil((max(end for _, end in src + tr) + 5000) / (sync.FRAME_S * 1000))  # the later last line, and 5 s
    if moved := sync.sync_srt(tr_srt, sync.onset_mask(src, frames), onsets=True):
        print(f"tr: {moved_note(moved, 'source')}")


def as_srt(path: Path, out: Path, *, lang=None, other: Path | None = None) -> list[list[int]]:
    """The viewer's subtitles (SRT or ASS, as extracted in the browser) as the src.srt / tr.srt the stages read
    (tr.srt: the translation, whatever its language). `other`: the other side's subtitles, whose timings help tell
    typeset dialogue from signs. Returns where the songs whose lyrics were taken out play (song_windows)."""
    import pysubs2
    subs = pysubs2.SSAFile.from_string(path.read_text(encoding="utf-8"))
    for e in subs:  # stray BOMs (Bilibili puts one before most lines); zero-width (non-)joiners and spaces are text
        e.text = e.text.replace("\ufeff", "")
    if (styles := len(set(subs.styles) | {e.style for e in subs})) > MAX_STYLES:
        raise ValueError(f"these subtitles have {styles} styles, more than the {MAX_STYLES} that can be processed")
    count = lambda: sum(not e.is_comment for e in subs)
    total, tally = count(), []  # what was taken out or joined, with counts: the log's summary and the error's
    traced, dropped = trace.active(), []  # the lines taken out, for the trace
    ruby = ruby_styles(subs)
    if had := {e.style for e in subs if not e.is_comment and e.style in ruby}:
        n = count()
        if traced:
            dropped += [_dropped(e, "furigana") for e in subs if not e.is_comment and e.style in ruby]
        subs.events = [e for e in subs if e.style not in ruby]
        tally.append(f"{n - count()} furigana ({', '.join(sorted(had))})")
    starts = [] if other is None else sorted(
        e.start for e in pysubs2.SSAFile.from_string(other.read_text(encoding="utf-8")) if not e.is_comment)
    signs, typeset = sign_styles(subs, starts)
    songs = song_windows(subs, sung := song_styles(subs))  # before the signs, songs among them, are taken out
    if signs:
        n = count()
        if traced:
            dropped += [_dropped(e, "song" if e.style in sung else "sign")
                        for e in subs if not e.is_comment and e.style in signs]
        subs.events = [e for e in subs if e.style not in signs]
        tally.append(f"{n - count()} signs or karaoke ({', '.join(sorted(signs))})")
    pieces = 0
    if typeset:
        n, pieces = count(), sum(not e.is_comment and e.style in typeset for e in subs)
        join_fragments(subs, typeset, line_height(subs))
        tally.append(f"{pieces} typeset pieces joined into {pieces - n + count()} lines ({', '.join(sorted(typeset))})")
    dialogue = sum(not e.is_comment and bool(e.plaintext.strip()) for e in subs)
    summary = f"{total} lines in, {dialogue} dialogue lines out" + "".join(f"; {t}" for t in tally)
    print(f"{out.stem}: {summary}")
    trace.note("ingest.read", side=out.stem, lines=dialogue, sign_styles=sorted(signs - sung), song_styles=sorted(sung),
               ruby_styles=sorted(had), joined=pieces, songs=songs, dropped=dropped)
    if not dialogue:
        side = {"src": "source", "tr": "translation"}.get(out.stem, out.stem)
        raise Refused("noDialogue", f"the {side} subtitles have no dialogue left once signs and karaoke are taken out: "
                      f"{summary}")
    if lang is not None and lang.code == "ja":
        from .langs.ja import normalize_sdh
        normalize_sdh(subs)
    subs.save(str(out), format_="srt")
    return songs


def _dropped(e, why: str) -> dict:
    """A line as_srt takes out, as the trace has it: on the file's own timeline (ms), its text without tags."""
    return {"t0": e.start, "t1": e.end, "text": e.plaintext, "why": why}


def ruby_styles(subs) -> set[str]:
    """Furigana styles, which karaskel names "<style>-furigana": readings typeset above another style's lines."""
    styles = set(subs.styles) | {e.style for e in subs}
    return {s for s in styles if s.endswith("-furigana") and s.removesuffix("-furigana") in styles}


_PLACED = re.compile(r"\\(?:pos|move)\(\s*(-?[\d.]+)\s*,\s*(-?[\d.]+)")


def line_height(subs) -> float:
    """How far apart in y two placed pieces can be and still be on one line: 2% of the script's height."""
    try:
        return float(subs.info.get("PlayResY") or 288) * 0.02
    except ValueError:
        return 288 * 0.02


# Words of an ASS style's name that make it a song's lyrics: OP or ED in capitals or lower case (OP02_Romaji, ed_eng;
# "Ed" is more likely a character's), the rest in any case.
_SONG_WORDS = {"opening", "ending", "song", "songs", "insert", "karaoke", "lyric", "lyrics", "romaji"}


def _bins(starts, t0, t1) -> int:
    """How many tenths of the track [t0, t1] these line starts fall in: the songs take a bin or two, dialogue most."""
    return len({min(9, 10 * (s - t0) // max(t1 - t0, 1)) for s in starts})


def song_styles(subs) -> set[str]:
    """The ASS styles that are songs' lyrics, typeset or not: named for a song (OP02_English, ED_Romaji, Insert Song),
    or bunched in the songs and shown only at the times of another style's lines (a lyric in two scripts)."""
    events = [e for e in subs if not e.is_comment]
    if not events:
        return set()
    times = {}
    for e in events:
        times.setdefault(e.style, set()).add((e.start, e.end))
    t0, t1 = min(e.start for e in events), max(e.end for e in events)
    named = {s for s in times if any(w in ("OP", "ED", "op", "ed") or w.lower() in _SONG_WORDS
                                     for w in re.findall(r"[A-Z]+(?![a-z])|[A-Z]?[a-z]+", s))}
    twinned = {s for s, shown in times.items() if len(shown) >= 3 and _bins((a for a, _ in shown), t0, t1) < 5
               and any(other != s and shown <= also for other, also in times.items())}
    return named | twinned


def song_windows(subs, styles: set[str], gap=5000) -> list[list[int]]:
    """Where the songs play, [start, end] ms: the lines of song `styles`, those less than `gap` apart joined."""
    windows = []
    for start, end in sorted((e.start, e.end) for e in subs if not e.is_comment and e.style in styles):
        if windows and start - windows[-1][1] < gap:
            windows[-1][1] = max(windows[-1][1], end)
        else:
            windows.append([start, end])
    return windows


def sign_styles(subs, other_starts=()) -> tuple[set[str], set[str]]:
    """(signs, typeset dialogue): the ASS styles that are typeset signs, karaoke or songs, and those typeset like them
    that are dialogue all the same. Songs' lyrics are signs however they are typeset (song_styles). A style is typeset
    when most of its lines are placed with \\pos/\\move or timed with \\k; dialogue styles have a few placed lines at
    most (moved off on-screen text), and keep them.

    Some tracks typeset every dialogue line (karaskel furigana splits each line into pieces placed around the
    kanji). A typeset style is dialogue when its lines are spread over the track, not bunched in the songs, and
    they sit on one baseline or start with the other side's cues (`other_starts`, ms, sorted)."""
    import bisect
    events = [e for e in subs if not e.is_comment]
    lines, typeset = {}, {}
    for e in events:
        lines[e.style] = lines.get(e.style, 0) + 1
        if re.search(r"\\(?:pos|move)\(|\\[kK][fo]?\d", e.text):
            typeset[e.style] = typeset.get(e.style, 0) + 1
    songs = song_styles(subs)
    styles = {s for s, n in lines.items() if typeset.get(s, 0) > n / 2 and s not in songs}
    if not styles:
        return songs, set()
    t0, t1 = min(e.start for e in events), max(e.end for e in events)
    tolerance = line_height(subs)

    def matched(t):
        i = bisect.bisect_left(other_starts, t - 100)
        return i < len(other_starts) and other_starts[i] <= t + 100

    def dialogue(style):
        shown = {}  # (start, end) -> y of the line's first placed piece
        for e in events:
            if e.style == style:
                m = _PLACED.search(e.text)
                shown.setdefault((e.start, e.end), float(m[2]) if m else None)
        if len(shown) < 3:
            return False
        if _bins((s for s, _ in shown), t0, t1) < 5:
            return False
        ys = sorted(y for y in shown.values() if y is not None)
        on_baseline = bool(ys) and sum(abs(y - ys[len(ys) // 2]) <= tolerance for y in ys) >= 0.8 * len(shown)
        return on_baseline or sum(matched(s) for s, _ in shown) >= len(shown) / 2

    dialogue_styles = {s for s in styles if dialogue(s)}
    return styles - dialogue_styles | songs, dialogue_styles


def join_fragments(subs, styles: set[str], tolerance: float):
    """The pieces of each typeset line in `styles` (events with the same style and times) joined into one line
    without tags: rows top to bottom, pieces left to right."""
    groups, order = {}, []
    for e in subs:
        if e.style in styles and not e.is_comment:
            key = (e.style, e.start, e.end)
            if key not in groups:
                groups[key] = []
                order.append(e)
            groups[key].append(e)
        else:
            order.append(e)
    joined = []
    for e in order:
        if e.style not in styles or e.is_comment:
            joined.append(e)
            continue
        pieces = []
        for piece in groups[(e.style, e.start, e.end)]:
            m = _PLACED.search(piece.text)
            pieces.append((float(m[2]) if m else 0.0, float(m[1]) if m else 0.0, re.sub(r"{[^}]*}", "", piece.text)))
        rows = []
        for y, x, text in sorted(pieces):
            if rows and y - rows[-1][0] <= tolerance:
                rows[-1][1].append((x, text))
            else:
                rows.append((y, [(x, text)]))
        e.text = "\\N".join("".join(t for _, t in sorted(row)) for _, row in rows)
        joined.append(e)
    subs.events = joined
