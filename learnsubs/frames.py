"""Where a source line is shown: from its first timed word's start to its last one's end, whether its words were
timed by the transcriber (source_timing.asr_section) or by aligning supplied subtitles (align.align_section).

Both end with by_words. A line then holds its own words, and two lines overlap only where their words do: people
speaking at once stay at once, and nothing is put in an order the words don't have. The line's shift (`offset`) stays
the aligner's (0 for a transcript): how far the file's timing is off the audio around that line, which a translation
sharing the file's timing is moved by (pair.place). So a line's own time, start less offset, is where its words are
in the file's timing, no longer the file's cue (or the transcriber's segment); that is noted for the debugger
(`source.frames`).

No lead-in or hold is added. The player adds its own to what it shows (web/src/lib/render/plan.ts: lead_in and
lead_out around the words), the same for every source, and a subtitle author's lead-in differs line by line."""
from . import trace
from .text import canon


def by_words(cues, lines, measured) -> None:
    """Sets each line's start and end (s, rounded to ms) from its words' times.

    cues: the file's lines (text.load_cues), which `lines` (src_aligned.json's "cues": start, end, offset, text, words)
    were made from, in order. measured: whether a word's times were found for it rather than spread over its line.

    - A line with a measured word runs from the earliest start to the latest end among them.
    - An end whose own word (the line's first, or last) isn't measured keeps the time the line had there, unless a
      measured word is past it: where that word is said isn't known, and the line had room for it.
    - A line with no measured word keeps the time it has.
    - Two lines in a row that read the same, and would now overlap, keep the time they have: text.load_cues reads
      such a pair as one line, so the source couldn't be rebuilt from its layer (addition.rebuild_source).
    - A line's own time is never before 0, which a subtitle file can't say: its shift is lowered to its start."""
    was = [(line["start"], line["end"], line["offset"]) for line in lines]
    by = []
    for line in lines:
        words = line["words"]
        spans = [(w["start"], w["end"]) for w in words if measured(w)]
        by.append("words" if spans else "cue")
        if not spans:
            continue
        first, last = min(a for a, _ in spans), max(b for _, b in spans)
        line["start"] = round(first if measured(words[0]) else min(line["start"], first), 3)
        line["end"] = round(last if measured(words[-1]) else max(line["end"], last), 3)
        if line["start"] < line["offset"]:
            line["offset"] = line["start"]

    own = lambda line: [round((line[t] - line["offset"]) * 1000) for t in ("start", "end")]
    twins = [k for k in range(1, len(lines)) if cues[k].text == cues[k - 1].text
             and canon(cues[k].raw) == canon(cues[k - 1].raw)]
    again = True
    while again:
        again = False
        for k in twins:
            if own(lines[k])[0] < own(lines[k - 1])[1]:
                for i in (k - 1, k):
                    if by[i] == "words":
                        lines[i]["start"], lines[i]["end"], lines[i]["offset"] = was[i]
                        by[i], again = "cue: twin", True
    if trace.active():
        trace.note("source.frames", lines=[
            {"own": [round((start - offset) * 1000), round((end - offset) * 1000)], "by": how}
            for (start, end, offset), how in zip(was, by)])
