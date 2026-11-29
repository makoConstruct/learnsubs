"""The viewer's subtitles read for a job (job.py): SRT or ASS as src.srt / tr.srt, with furigana, signs, karaoke and
songs taken out and typeset pieces joined (as_srt), put on the audio's timeline (coarse_sync) or a translation on its
source's (sync_translation), and their overlap with a source (subtitle_overlap)."""
import html
import json
import math
import re
import unicodedata
from pathlib import Path
from typing import TYPE_CHECKING

from . import trace
from .report import Refused

if TYPE_CHECKING:  # numpy, imported where a sync is made
    from . import sync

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
    part of a window in one segment is mapped as a cue starting there would be (TimeMap.window: removed when it ends
    at or before 0, its start clamped at 0, where a cue is dropped once its midpoint is before 0), so a window across a cut becomes its parts, whose union is the song on
    the audio. Known limit: a window inside a stretch the audio lacks (subtitle time inserted at a cut) can't be told
    from any other, since time_map's segments cover all subtitle time; it is mapped like the rest and may land on
    real speech, which a transcribed job then leaves untranscribed (as promo lines in such a stretch can survive).
    Defensively, a part in no segment is removed, as apply drops a cue starting there. A map of each caption's own move
    (retime.CueMap) moves a window as it does (its `windows`)."""
    if hasattr(time_map, "windows"):
        return time_map.windows(windows)
    out = []
    for start, end in windows:
        for segment in time_map.segments:
            lo, hi = max(start, segment.sub_from_ms), min(end, segment.sub_to_ms)
            if lo < hi and (window := time_map.window(lo, hi)):
                out.append(list(window))
    return sorted(out)


def coarse_sync(d: Path, sides: dict) -> "dict[str, sync.TimeMap]":
    """Subtitles made for another release can be far off this audio (src_mono16k.wav): src.srt or tr.srt (the sides
    present, by side their song windows) are put on its timeline before anything reads them, their song windows with
    them. Returns the time map (sync.TimeMap) of each side moved, by side, for what else came from its file (signs)."""
    from . import sync
    act, maps = sync.activity(d / "src_mono16k.wav"), {}
    for side in sides:
        if moved := sync.sync_srt(d / f"{side}.srt", act):
            print(f"{side}: {moved_note(moved, 'audio')}")
            sides[side] = moved_windows(moved["map"], sides[side])
            maps[side] = moved["map"]
    return maps


def dialogue_lines(srt: Path) -> list[tuple[int, int]]:
    """An SRT file's dialogue lines, (start, end) ms: what a sync is made from, and needs ENOUGH_LINES of."""
    from . import sync
    return sync._dialogue(sync._load(srt))


def sync_translation(tr_srt: Path, src_srt: Path) -> "sync.TimeMap | None":
    """A translation (tr_srt) made for another release can be far off its source (src_srt, on the audio's timeline):
    it is put on the source's by their line starts (its timing can follow the speech too loosely to be found on the
    audio), when each has ENOUGH_LINES dialogue lines. Returns the time map (sync.TimeMap) it was moved by, for what
    else came from its file (signs); None when it wasn't moved."""
    from . import sync
    src, tr = map(dialogue_lines, (src_srt, tr_srt))
    if min(len(src), len(tr)) < ENOUGH_LINES:
        return None
    frames = math.ceil((max(end for _, end in src + tr) + 5000) / (sync.FRAME_S * 1000))  # the later last line, and 5 s
    if moved := sync.sync_srt(tr_srt, sync.onset_mask(src, frames), onsets=True):
        print(f"tr: {moved_note(moved, 'source')}")
        return moved["map"]
    return None


# A character reference in a WebVTT cue's text: named (&amp;, &nbsp;, &lrm;) or numbered (&#8212;, &#x2014;)
_REFERENCE = re.compile(r"&(?:#[0-9]+|#[xX][0-9a-fA-F]+|[A-Za-z][A-Za-z0-9]*);?")


def read_subtitles(path: Path):
    """A subtitle file (SRT, ASS or WebVTT) as pysubs2 reads it, and how many character references were read in it.

    A WebVTT file's text may write a character as a reference, as HTML does (&amp; &lt; &gt; &nbsp; &lrm; &rlm;, or
    numbered: &#8212;), which pysubs2 leaves as written: Te Papa's English for He Paki Taonga i a Māui ends two cues in
    &nbsp;, which was shown on two pages and read into a word ("waka.&nbsp"). Each is read as the character it names,
    by HTML's table (html.unescape), as a browser reads a WebVTT track; one naming nothing stays as written (AT&T).
    SRT's and ASS's text is literal: theirs stay."""
    import pysubs2
    subs = pysubs2.SSAFile.from_string(path.read_text(encoding="utf-8"))
    read = 0
    if subs.format == "vtt":
        def character(m):
            nonlocal read
            was = m.group()
            now = html.unescape(was)
            read += now != was
            return now
        for e in subs:
            e.text = _REFERENCE.sub(character, e.text)
    return subs, read


def as_srt(path: Path, out: Path, *, lang=None, other: Path | None = None, closes=None,
           kept_songs: list | None = None) -> list[list[int]]:
    """The viewer's subtitles (SRT or ASS, as extracted in the browser, or a WebVTT file) as the src.srt / tr.srt the
    stages read (tr.srt: the translation, whatever its language). `other`: the other side's subtitles, whose timings
    help tell typeset dialogue from signs. A song style's lyrics (song_styles) are taken out where `closes` says their
    song (its window, [start, end] ms on the file's timeline) closes the film, and kept as lines elsewhere (the owner's
    decision, 2026-11-28: a song not at the very end is kept), each once (a typeset lyric comes in two layers, its fill
    and its shadow), less those over a line of dialogue (a song under a scene: Link Click S01E02's insert song under
    "This one..."), noted (song-under-dialogue); without `closes`, every song closes it, as every song's lyrics were
    taken out before. The windows of the songs kept are added to `kept_songs`. Returns where the songs whose lyrics
    were taken out play (song_windows). A WebVTT
    file's character references are read as the characters they name (read_subtitles), before the direction marks
    are taken out (&lrm; is one)."""
    from .text import DIRECTIONAL
    subs, references = read_subtitles(path)
    # Text written right to left keeps its direction marks on screen: the source's by its language, a translation's
    # (its language isn't told here) by its letters.
    rtl = getattr(lang, "rtl", False) if lang is not None else any(
        unicodedata.bidirectional(c) in ("R", "AL") for e in subs for c in e.text)
    marks = 0
    for e in subs:  # stray BOMs (Bilibili puts one before most lines); zero-width (non-)joiners and spaces are text
        e.text = e.text.replace("\ufeff", "")
        if not rtl:
            e.text, n = DIRECTIONAL.subn("", e.text)
            marks += n
    if (styles := len(set(subs.styles) | {e.style for e in subs})) > MAX_STYLES:
        raise ValueError(f"these subtitles have {styles} styles, more than the {MAX_STYLES} that can be processed")
    count = lambda: sum(not e.is_comment for e in subs)
    total, tally = count(), []  # what was taken out or joined, with counts: the log's summary and the error's
    if references:
        tally.append(f"{references} character reference{'s' * (references != 1)} read")
    if marks:
        tally.append(f"{marks} direction mark{'s' * (marks != 1)} taken out")
    traced, dropped = trace.active(), []  # the lines taken out, for the trace
    ruby = ruby_styles(subs)
    if had := {e.style for e in subs if not e.is_comment and e.style in ruby}:
        n = count()
        if traced:
            dropped += [_dropped(e, "furigana") for e in subs if not e.is_comment and e.style in ruby]
        subs.events = [e for e in subs if e.style not in ruby]
        tally.append(f"{n - count()} furigana ({', '.join(sorted(had))})")
    other_subs = None if other is None else read_subtitles(other)[0]
    starts = [] if other_subs is None else sorted(e.start for e in other_subs if not e.is_comment)
    signs, typeset = sign_styles(subs, starts)
    # before the signs, songs among them, are taken out; captions: twinned styles taken for signs, not songs
    songs = song_windows(subs, sung := song_styles(subs, captions := {}))
    heard = [w for w in songs if closes is not None and not closes(w)]  # the songs kept: their lyrics stay lines
    songs = [w for w in songs if w not in heard]
    lyric = lambda e: e.style in sung and any(a <= (e.start + e.end) / 2 <= b for a, b in heard)
    lyrics = kept_lyrics([e for e in subs if not e.is_comment and lyric(e)],
                         [e for e in subs if not e.is_comment and e.style not in signs], heard, dropped)
    if signs:
        n = count()
        if traced:
            dropped += [_dropped(e, "song" if e.style in sung else "sign")
                        for e in subs if not e.is_comment and e.style in signs and not lyric(e)]
        keep = {id(e) for e in lyrics}
        subs.events = [e for e in subs if e.style not in signs or id(e) in keep]
        tally.append(f"{n - count()} signs or karaoke ({', '.join(sorted(signs))})")
        if lyrics:
            tally.append(f"{len(lyrics)} lines of {len(heard)} song{'s' * (len(heard) != 1)} kept")
    if kept_songs is not None:
        kept_songs += heard
    pieces = 0
    if typeset:
        n, pieces = count(), sum(not e.is_comment and e.style in typeset for e in subs)
        join_fragments(subs, typeset, line_height(subs))
        tally.append(f"{pieces} typeset pieces joined into {pieces - n + count()} lines ({', '.join(sorted(typeset))})")
    if credited := credits(subs, lang):
        gone = {id(e) for e in credited}
        subs.events = [e for e in subs if id(e) not in gone]
        dropped += [_dropped(e, "credit") for e in credited]
        tally.append(f"{len(credited)} line{'s' * (len(credited) != 1)} of credits taken out")
    changed = []  # source lines whose text was changed, as the trace has them
    kept = [] if traced else None  # lines of sounds alone that were kept, and why: worked out only for the trace
    if lang is not None:  # the spoken language's own subtitles, as the source
        if lang.code == "ja":
            from .langs.ja import normalize_sdh
            normalize_sdh(subs)
        tally += spoken_source(subs, lang, other_subs, dropped, changed, readings := {}, kept, turns := {})
    if traced:
        dropped += [_dropped(e, "no-words") for e in no_words(subs, lang)]
    dialogue =sum(not e.is_comment and bool(e.plaintext.strip()) for e in subs)
    summary = f"{total} lines in, {dialogue} dialogue lines out" + "".join(f"; {t}" for t in tally)
    print(f"{out.stem}: {summary}")
    trace.note("ingest.read", side=out.stem, lines=dialogue, sign_styles=sorted(signs - sung), song_styles=sorted(sung),
               ruby_styles=sorted(had), caption_styles=captions, joined=pieces, songs=songs, kept_songs=heard,
               dropped=dropped,
               changed=changed, marks=marks, references=references, kept=kept)
    if not dialogue:
        side = {"src": "source", "tr": "translation"}.get(out.stem, out.stem)
        raise Refused("noDialogue", f"the {side} subtitles have no dialogue left once signs and karaoke are taken out: "
                      f"{summary}")
    subs.save(str(out), format_="srt")
    if lang is not None:
        for kept_beside, found in ((_readings_file(out), readings), (_turns_file(out), turns)):
            if found:
                kept_beside.write_text(json.dumps(found, ensure_ascii=False, indent=1), encoding="utf-8")
            else:
                kept_beside.unlink(missing_ok=True)
    return songs


def kept_lyrics(lyrics, dialogue, windows, dropped: list) -> list:
    """Of the kept songs' lyric lines (pysubs2 events, in the songs' `windows`), those to keep: each text once at a
    time (a typeset lyric comes in layers with the same text and times), none with no text, and none over a line of
    `dialogue` (the file's other lines), which the song plays under; and none of a song whose lyrics are in two
    styles or more (EMBER's OP02_Romaji and OP02_English, Evangelion's EDE and EDR), whose lines can't be told apart
    as the translation's and a reading's. Those taken out noted in `dropped` (song-under-dialogue, song-in-two-styles)."""
    out, seen = [], set()
    inside = lambda e, w: w[0] <= (e.start + e.end) / 2 <= w[1]
    twinned = [w for w in windows if len({e.style for e in lyrics if inside(e, w) and e.plaintext.strip()}) > 1]
    for e in sorted(lyrics, key=lambda e: (e.start, e.end)):
        if any(inside(e, w) for w in twinned):
            dropped.append(_dropped(e, "song-in-two-styles"))
            continue
        key = (e.start, e.end, e.plaintext.strip())
        if not key[2] or key in seen:
            continue
        seen.add(key)
        if any(d.start < e.end and e.start < d.end and d.plaintext.strip() for d in dialogue):
            dropped.append(_dropped(e, "song-under-dialogue"))
            continue
        out.append(e)
    return out


def lyrics_without_source(tr_srt: Path, src_srt: Path, windows) -> None:
    """Takes out of a translation (tr.srt, on the source's timeline) the lines of the kept songs' lyrics (centred in
    `windows`, [start, end] ms, on that timeline: as_srt's kept_songs, moved as the translation was) that no line of
    the source overlaps: the source doesn't have the song (subtitles that leave its lyrics out, as Link Click's
    Chinese do), and a translation's line with nothing to translate is no unit's. Each one noted (ingest.lyric)."""
    import pysubs2
    if not windows:
        return
    tr, src = pysubs2.load(str(tr_srt)), pysubs2.load(str(src_srt))
    sung = lambda e: any(a <= (e.start + e.end) / 2 <= b for a, b in windows)
    alone = [e for e in tr if sung(e) and not any(c.start < e.end and e.start < c.end for c in src)]
    for e in alone:
        trace.note("ingest.lyric", t0=e.start, t1=e.end, text=e.plaintext,
                   why="a kept song's lyric no line of the source overlaps: the source doesn't have the song")
    if alone:
        gone = {id(e) for e in alone}
        tr.events = [e for e in tr if id(e) not in gone]
        tr.save(str(tr_srt), format_="srt")
        print(f"{tr_srt.stem}: {len(alone)} lines of a song the source doesn't have taken out")


def no_words(subs, lang) -> list:
    """The lines with no word left once cleaned as they will be read (the language's Lang.clean, a translation's
    text.clean_tr): a sound, a speaker's note, a song's title alone ("[phone buzzing]", '[♪ "Do You Trust Me?"
    playing]', "(Смех)", Laughter). They stay in the file, and text.load_cues leaves them out of what is aligned or
    paired; the trace notes them here (ingest.read's `dropped`, "no-words"), where their times are still the file's."""
    from .text import clean_tr
    clean = getattr(lang, "clean", None) or clean_tr
    return [e for e in subs if not e.is_comment and e.plaintext.strip() and not re.search(r"\w", clean(e.text))]


def _readings_file(srt: Path) -> Path:
    return srt.with_suffix(".readings.json")


def given_readings(srt: Path) -> dict[str, list[list]]:
    """The readings the source's file gave for its words (漢字(かな)), which aren't in src.srt's text (`srt`): by a line's
    shown text (text.canon of it), what Lang.given found in the line, for Lang.said. They are kept beside src.srt
    (src.readings.json, written by as_srt whether or not a recording is open) and by the line's text, not its place or
    time, so they stay with their lines when the subtitles are moved onto the audio and lines are dropped (coarse_sync).
    Empty for a file that gave none."""
    path = _readings_file(srt)
    return json.loads(path.read_text(encoding="utf-8")) if path.exists() else {}


def _turns_file(srt: Path) -> Path:
    return srt.with_suffix(".turns.json")


def given_turns(srt: Path) -> dict[str, list[str]]:
    """The speakers' turns of the source's lines whose dashes `Lang.shown` took out of src.srt's text (`srt`), as
    Lang.turns gives them: by a line's shown text (text.canon of it), as given_readings keeps readings (src.turns.json,
    beside it), for the gloss (gloss.turns), which asks for each turn on its own. Only the job that read the file has
    them: job.rebuilt takes them to the source it rebuilds from the layer, which doesn't keep them. Empty for a file
    with none, or a language whose dashes stay in src.srt."""
    path = _turns_file(srt)
    return json.loads(path.read_text(encoding="utf-8")) if path.exists() else {}


def source_words(srt: Path, lang, cues) -> list[list]:
    """The words of each line of the source's src.srt (`cues`: text.load_cues of `srt`), for alignment. Where the
    subtitles' file gave a reading for a word (given_readings), the word is said and read as it gives (Lang.said): its
    author wrote one because the dictionary's isn't what is said (2007(トゥエンティオーセブン), 妹(いも)ちゃん)."""
    from .text import canon
    given = given_readings(srt) if getattr(lang, "said", None) else {}
    out, noted = [], []
    for i, c in enumerate(cues):
        words = lang.tokenize(c.text)
        if readings := given.get(canon(c.raw)):
            words, used = lang.said(words, readings)
            noted += [{"cue": i, "word": w.surface, "said": w.said, "above": w.above} for w in used]
        out.append(words)
    if noted:
        print(f"  {len(noted)} word{'s' * (len(noted) != 1)} said as the subtitles' readings give them")
        trace.note("align.said", words=noted)
    return out


def _dropped(e, why: str) -> dict:
    """A line as_srt takes out, as the trace has it: on the file's own timeline (ms), its text without tags."""
    return {"t0": e.start, "t1": e.end, "text": e.plaintext, "why": why}


def spoken_source(subs, lang, other, dropped: list, changed: list, readings: dict,
                  kept: list | None = None, turns: dict | None = None) -> list[str]:
    """The spoken language's own subtitles as the source is shown and aligned from them: a line's rows shown again
    are kept once (shown_on); what the language's rules say SDH adds that isn't said is taken out of the text (Lang.shown:
    speaker labels, readings); and lines of sounds alone (Lang.noise) with no translation of their own are taken out
    (sounds_alone; `other`, the translation's subtitles, None without them). Adds the lines taken out to `dropped` and
    those whose text changed to `changed`, as the trace has them (the text as the file has it; a changed line's times
    and text, `now`, as src.srt has them), the readings taken out of the lines that stay to `readings` (by the line's
    shown text: given_readings), and returns the log's tally. `kept`, when a list (a recording is open), is given the
    lines of sounds alone that stay, as the trace has them: sounds_alone's, and with "by": "not lined up" those kept
    because the translation covers less than LINED_UP of the source's dialogue (its share, and that limit). `turns`,
    when a dict, is given the speakers' turns of each line that stays whose speaker dashes `shown` took out
    (Lang.turns), by the line's shown text: given_turns."""
    from .text import canon
    originals, why, tally = {id(e): e.plaintext for e in subs}, {}, []
    given, found = getattr(lang, "given", None), {}
    turned, parted = getattr(lang, "turns", None), {}  # the turns of the lines whose dashes `shown` took out
    lines = lambda n: f"{n} line{'s' * (n != 1)}"
    repeats = shown_on(subs, originals, why)
    for e in repeats:
        dropped.append(_dropped(e, "repeat"))
    if repeats:
        tally.append(f"{lines(len(repeats))} shown on joined to the line they repeat")
    if shown := getattr(lang, "shown", None):  # a Lang, or a stand-in without the rules
        counts = {}
        for e in subs:
            if e.is_comment:
                continue
            text, what = shown(e.plaintext)
            if what:
                if given and "reading" in what and (said := given(e.plaintext)):
                    found[id(e)] = said
                if turned and "label" in what and (parts := turned(e.plaintext)):
                    parted[id(e)] = parts
                e.plaintext = text
                why.setdefault(id(e), set()).update(what)
                for w in what:
                    counts[w] = counts.get(w, 0) + 1
        if counts:
            tally.append(" and ".join(f"{n} {w}{'s' * (n != 1)}" for w, n in sorted(counts.items())) + " taken out")
    if getattr(lang, "noise", None) and other is not None:
        sounds, share = sounds_alone(subs, lang, other, kept)
        if sounds and share < LINED_UP:
            tally.append(f"{lines(len(sounds))} of sounds alone kept: the translation covers {share:.0%} of the "
                         f"source's dialogue, less than the {LINED_UP:.0%} that tells what it leaves out")
            if kept is not None:
                kept += [{"t0": e.start, "t1": e.end, "text": e.plaintext, "by": "not lined up", "share": round(share, 3),
                          "limit": {"share": LINED_UP}} for e in sounds]
        elif sounds:
            gone = {id(e) for e in sounds}
            subs.events = [e for e in subs if id(e) not in gone]
            dropped += [{**_dropped(e, "sounds"), "text": originals[id(e)]} for e in sounds]
            tally.append(f"{lines(len(sounds))} of sounds alone taken out, with no translation of their own")
    changed += [{"t0": e.start, "t1": e.end, "text": originals[id(e)], "now": e.plaintext,
                 "why": ", ".join(sorted(why[id(e)]))} for e in subs if id(e) in why]
    for e in subs:
        if id(e) in found:
            readings.setdefault(canon(e.plaintext), found[id(e)])
        if turns is not None and id(e) in parted:
            turns.setdefault(canon(e.plaintext), parted[id(e)])
    return tally


# Credits: who wrote, translated or edited the subtitles, in lines of their own at the file's start or end, which
# nobody says. Round 2026-11-18 found them in 3 of the 6 new films: TED's "Переводчик: Olga Lazareva / Редактор: Olga
# Mansurova" (Translator, Editor) and "תמלול: Gavriella Pollack / עריכה: Adham Tarek" (Transcription, Editing) at
# 0:00-0:07, and an uploader's "Субтитры: Юрий Белов, 2024 / linkedin.com/in/belov" (Subtitles) as the last line; read as
# speech they were aligned onto silence and glossed into the first sentence ("Transcription: Gavriella Pollack Editing:
# Adham Tarek Hard to me to understand my sister."). None of the other films' first or last lines is one, and of the
# test media's 140 text tracks every first or last line shaped "label: name" is a credit or a sign ("Episode 2: Chilly
# Apothecary"), never speech. A row is a credit row when it is a label, a colon and names: the label starts with one of
# the language's credit words (Lang.credits: Субтитры, תמלול, Untertitel von, 자막, ...), or, on the file's first line
# at 0 ms, the label is a word and the names are Latin names in capitals (TED's shape, in every language: "Translator:
# Maria Amelchenko / Reviewer: Yulia Kallistratova"). Names end with no sentence mark. A row can also be an address
# (linkedin.com/in/belov, YTS.MX); with one, a row of a few words leading to it is the line's too ("Downloaded from /
# YTS.MX"), and so is a row of a few words under a row with a credit word ("Svensktextning: Per Lundgren / Iyuno för
# UR").
_LABELLED = re.compile(r"(?P<label>[^:：\d.!?…]{1,40}?)\s*[:：]\s*(?P<names>\S.*)")
_ADDRESS = re.compile(r"(?:https?://)?(?:www\.)?[\w-]+(?:\.[\w-]+)*\.(?:[a-z]{2,6}|[A-Z]{2,6})(?:/\S*)?")
_SAID_ENDS = ".!?…。！？"
NAMES_WORDS = 8  # at most, after a credit word ("Translated by: Fy, geckyzz")
LEAD_WORDS = 5  # at most, in a row leading to an address ("Official YIFY movies site:")


def _latin_names(names: str) -> bool:
    """Names in Latin letters, each word in capitals: "Olga Lazareva", "Maria Amelchenko, Yulia Kallistratova"."""
    parts = [p.strip() for p in re.split(r"[,&/]| and ", names) if p.strip()]
    return bool(parts) and all(
        1 <= len(words := p.split()) <= 4 and all(
            unicodedata.name(w[0], "").startswith("LATIN CAPITAL") and re.fullmatch(r"[^\W\d_][\w'’.-]*", w)
            for w in words) for p in parts)


def credit_line(text: str, credit_words, *, first_at_0: bool) -> bool:
    """Whether a line's text (rows split by "\\n") is a credit (see above). first_at_0: it is the file's first line and
    starts at 0 ms, where TED's shape is one."""
    from .text import DIRECTIONAL
    rows = [r.strip() for r in DIRECTIONAL.sub("", text).split("\n") if r.strip()]
    kinds = []
    for row in rows:
        if _ADDRESS.fullmatch(row):
            kinds.append("address")
            continue
        m = _LABELLED.fullmatch(row)
        label, names = (m["label"].strip(), m["names"].strip()) if m else ("", "")
        if not m or names[-1] in _SAID_ENDS or len(label.split()) > 4:
            kinds.append("lead" if len(row.split()) <= LEAD_WORDS and row[-1] not in _SAID_ENDS else None)
        elif label.casefold().startswith(tuple(credit_words)) and len(names.split()) <= NAMES_WORDS:
            kinds.append("worded")
        elif first_at_0 and " " not in label and _latin_names(names):
            kinds.append("credit")
        else:
            kinds.append("lead" if len(row.split()) <= LEAD_WORDS and row[-1] not in _SAID_ENDS else None)
    if not rows or None in kinds:
        return False
    # ... or a row with the language's credit word and under it who it was made by or for, in a few words: UR's Swedish
    # subtitles end "Svensktextning: Per Lundgren / Iyuno för UR" (Swedish subtitling: Per Lundgren / Iyuno for UR:
    # Grannar, Städdag), which was aligned onto the closing music and glossed as a page
    return all(k in ("credit", "worded") for k in kinds) or "address" in kinds or kinds[0] == "worded"


def credits(subs, lang) -> list:
    """The lines of credits (credit_line) at the start and the end of subtitles, as many in a row as there are, but
    never every line. lang: the spoken language of a source, whose credit words are looked for; None for a translation,
    whose language isn't told here, and every language's are (the English track of the Russian TED talk opens
    "Translator: Maria Amelchenko / Reviewer: Yulia Kallistratova", which became a page of its own over no speech)."""
    from . import langs
    events = sorted((e for e in subs if not e.is_comment and e.plaintext.strip()), key=lambda e: e.start)
    words = getattr(lang, "credits", ()) if lang is not None else tuple(
        w.casefold() for e in langs.REGISTRY.values() for w in e.get("spoken", {}).get("credits", ()))
    head = 0
    while head < len(events) - 1 and credit_line(events[head].plaintext, words,
                                                 first_at_0=head == 0 and events[head].start == 0):
        head += 1
    tail = len(events)
    while tail - 1 > head and credit_line(events[tail - 1].plaintext, words, first_at_0=False):
        tail -= 1
    return events[:head] + events[tail:]


# A line's rows shown on as a line of their own start this soon after it ends (ms), as do the lines that come or go
# with them: a file made from a positioned format (lines at the top and the bottom of the screen at once) cuts the
# bottom line where the top one comes or goes, and shows its rows again from the next millisecond.
SHOWN_ON_MS = 20


def _rows(e) -> list[str]:
    return [r.strip(" \t\u3000") for r in e.plaintext.split("\n") if r.strip(" \t\u3000")]


def _placed(e) -> str:
    """Where a line is put on the screen: its \\an tag's number, 2 (bottom centre) without one."""
    m = re.search(r"\\an(\d)", e.text)
    return m[1] if m else "2"


def shown_on(subs, originals: dict, why: dict) -> list:
    """Rows shown on: a line whose rows are the last rows of a line ending at most SHOWN_ON_MS before it starts, when
    what is on the screen changes there (rows above them went, the line is placed elsewhere, or another line comes or
    goes then), is those rows shown on. It is taken out and its time joined to theirs; rows above them become a line of
    their own, with the earlier line's times (a split: `why` names it by each line's id, and `originals` has the new
    line's text as the file has it, the earlier line's). The same rows said again (shown again with nothing else on the
    screen changing, or later) are kept. Returns the lines taken out."""
    events = sorted(subs.events, key=lambda e: e.start)
    out, repeats = [], []
    for i, b in enumerate(events):
        rows = _rows(b)
        if b.is_comment or not rows:
            out.append(b)
            continue
        t = b.start
        nearby = [c for c in out[-20:] if not c.is_comment] + [
            c for c in events[i + 1:i + 20] if not c.is_comment and c.start <= t + SHOWN_ON_MS]

        def changes(a):
            others = (c for c in nearby if c is not a)
            return (len(_rows(a)) > len(rows) or _placed(a) != _placed(b)
                    or any(abs(c.start - t) <= SHOWN_ON_MS or abs(c.end - t) <= SHOWN_ON_MS for c in others))

        a = next((a for a in reversed(out[-20:]) if not a.is_comment and 0 <= t - a.end <= SHOWN_ON_MS
                  and _rows(a)[-len(rows):] == rows and changes(a)), None)
        if a is None:
            out.append(b)
            continue
        repeats.append(b)
        if len(had := _rows(a)) > len(rows):
            head = a.copy()
            head.plaintext = "\n".join(had[:-len(rows)])
            a.plaintext = "\n".join(rows)
            out.insert(out.index(a), head)
            originals[id(head)] = originals[id(a)]
            for e in (head, a):
                why.setdefault(id(e), set()).add("split")
        a.end = max(a.end, b.end)
    subs.events = out
    return repeats


# The share of the source's dialogue time a translation on its own timeline must cover for the source lines it leaves
# out to tell anything (sounds_alone): subtitles for another release, not yet put on the source's timeline, cover less.
# What supplied subtitles must cover once they are (job.MIN_SOURCE_OVERLAP).
LINED_UP = 0.5


# A translation line is a sound line's own (sounds_alone) when the source's lines with words cover less than this share
# of it; or when it starts and ends within TIMED_MS of the sound line and no line with words over it started less than
# UNDER_WAY_MS before it (a line already on screen when the sound and its translation came, as a file shows two lines).
OWN_SHARE = 0.5
TIMED_MS = 300
UNDER_WAY_MS = 1000


def _outside(start: int, end: int, spans) -> list[tuple[int, int]]:
    """The parts of [start, end] outside every one of `spans`."""
    parts = [(start, end)]
    for a, b in spans:
        parts = [p for s, e in parts for p in ((s, min(e, a)), (max(s, b), e)) if p[0] < p[1]]
    return parts


def sounds_alone(subs, lang, other, kept: list | None = None) -> tuple[list, float]:
    """The source's lines that are only sounds a voice makes (lang.noise of their cleaned text) with no translation of
    their own, and the share of the source's dialogue time the translation's lines with words cover (below LINED_UP,
    the lines are kept). `other`: the translation, on its own timeline; its lines with words count (not a sound cue
    like "[groans]").

    A translation line over a sound line is the sound's own when the words it translates aren't another line's: the
    source's lines with words cover less than OWN_SHARE of it and the sound is under the rest ("Yes, sir." over ええ;
    "- Let's do it! / - Huh?" over 行くわよ and then はあ？); or it starts and ends with the sound (TIMED_MS) over words
    that started UNDER_WAY_MS or more before it ("Sheesh!" with あ～あ！, shown above a line still on screen). A grunt
    under another speaker's translated line, or under the tail of the line before's translation, has none.

    `kept`, when a list (given only while a recording is open: nothing of it is worked out otherwise), is given each
    line of sounds that has a translation of its own, as the trace's ingest.read has it: {"t0", "t1", "text" (the
    line as it is shown), "by": "uncovered" (the first condition) or "timed" (the second), "share" (of the
    translation line, how much the source's lines with words cover), "limit" (what it met: {"share": OWN_SHARE}, or
    {"timed_ms", "under_way_ms"}), "tr": the translation line that is its own ({"t0", "t1", "text"})}."""
    from .text import on_screen_lines, spoken_tr
    # A translation line that is on-screen text (all capitals: text.on_screen_lines) isn't said either.
    shown = [e for e in other if not e.is_comment]
    said = sorted((e.start, e.end) for e, sign in zip(shown, on_screen_lines(e.plaintext for e in shown))
                  if not sign and spoken_tr(e.plaintext))
    lines = [(e, text) for e in subs if not e.is_comment and re.search(r"\w", text := lang.clean(e.text))]
    share = subtitle_overlap(said, [(e.start, e.end) for e, _ in lines])
    words = [(e.start, e.end) for e, text in lines if not lang.noise(text)]

    def own(e, a, b) -> str:
        """By which condition the translation line from a to b is the sound line's own: "uncovered", "timed", or ""."""
        over = [(c, d) for c, d in words if c < b and a < d]
        free = _outside(a, b, over)
        if sum(d - c for c, d in free) > (1 - OWN_SHARE) * (b - a) and any(c < e.end and e.start < d for c, d in free):
            return "uncovered"
        return "timed" if (abs(a - e.start) <= TIMED_MS and abs(b - e.end) <= TIMED_MS
                           and all(c <= a - UNDER_WAY_MS for c, _ in over)) else ""

    def noted(e, a, b, by) -> dict:
        """The trace's entry for a sound line kept by the translation line from a to b (see `kept`)."""
        free = sum(d - c for c, d in _outside(a, b, [(c, d) for c, d in words if c < b and a < d]))
        line = next(x for x in shown if (x.start, x.end) == (a, b))
        limit = {"share": OWN_SHARE} if by == "uncovered" else {"timed_ms": TIMED_MS, "under_way_ms": UNDER_WAY_MS}
        return {"t0": e.start, "t1": e.end, "text": e.plaintext, "by": by, "share": round(1 - free / (b - a), 3),
                "limit": limit, "tr": {"t0": a, "t1": b, "text": line.plaintext}}

    alone = []
    for e, text in lines:
        if not lang.noise(text):
            continue
        mine = next(((a, b, by) for a, b in said if a < e.end and e.start < b and (by := own(e, a, b))), None)
        if mine is None:
            alone.append(e)
        elif kept is not None:
            kept.append(noted(e, *mine))
    return alone, share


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


def song_styles(subs, captions: dict | None = None) -> set[str]:
    """The ASS styles that are songs' lyrics, typeset or not: named for a song (OP02_English, ED_Romaji, Insert Song),
    or bunched in the songs and shown only at the times of another style's lines (a lyric in two scripts).
    A style bunched and twinned so whose rows are mostly on-screen text (text.on_screen: in capitals) is a caption
    over a sign, not a lyric: Link Click S01E01's English "News" style, 186 of its 269 rows in capitals ("FEMALE BODY
    FOUND IN RIVER", "PHOTO OF DECEASED"; the rest "Breaking News"), shown over a newscast with the "Signs" style. As a
    song it put a song window over the newsreader's line. No lyric seen has a row in capitals: the twinned endings of
    Evangelion 1.0 (EDE, EDR: "It's only love", "moshimo negai hitotsu dake kanau nara"), and every named song style
    of the corpus and the test media (Link Click's, Clannad's, The Apothecary Diaries', Violet Evergarden's, Koupen-chan's).
    captions, when given, gets each such style: {style: {"rows", "on_screen"}}. sign_styles counts them as signs."""
    from .text import on_screen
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
    found = {}
    for s in twinned - named:
        texts = [t for e in events if e.style == s and (t := e.plaintext.strip())]
        if (n := sum(on_screen(t) for t in texts)) > len(texts) / 2:
            found[s] = {"rows": len(texts), "on_screen": n}
    if captions is not None:
        captions.update(found)
    return named | twinned - set(found)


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
    songs = song_styles(subs, captions := {})
    songs |= set(captions)  # signs however they are typeset, as when they were taken for songs (analyse.ts agrees)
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


def sign_only_styles(subs, other_starts=()) -> set[str]:
    """The styles of film signs, as as_srt reads them (furigana taken out first): sign_styles' signs, captions among
    them, less song_styles' songs. web/src/lib/subs/signs.ts (signStylesOf) decides the same on the same subtitles:
    tests/sign_style_cases.json."""
    import copy
    ruby, subs = ruby_styles(subs), copy.copy(subs)
    subs.events = [e for e in subs if e.style not in ruby]
    return sign_styles(subs, other_starts)[0] - song_styles(subs)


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
