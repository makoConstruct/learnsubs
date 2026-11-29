"""Transcription of each section, by Microsoft's MAI-Transcribe-2 via OpenRouter (Scribe v2 for Persian: lang.transcriber).

Whisper via OpenRouter was dropped (2026-10): OpenRouter sends most whisper-large-v3-turbo requests to a provider
whose transcripts drop words and invent phrases, and its transcription endpoint can't be pinned to a provider. MAI
has a single provider (Microsoft's own Azure) and was the most accurate of the models tried, in every language
measured (docs/language-support.md). Its verbose_json has Whisper's shape: segments, and words with times.

A language's record may name another transcriber (lang.transcriber): Scribe v2 for Persian, Qwen3-ASR for Cantonese.
Qwen's times are not used: where the record's `times` is "aligner", each chunk's answer is one segment over the chunk's
own span, of the answer's text as the language's `heard` keeps it (yue.heard: guards, and traditional
characters), and the transcript's words are the aligner's, each chunk's timed inside it (align.chunk_words) before
any line is cut: from then on it is a transcript like any other.

Used to (a) flag cues whose subtitle text diverges from what is actually said,
(b) give an independent timing reference for the forced aligner, and (c) supply the spoken-language text
when the source has no subtitles in it.
"""
import difflib
import hashlib
import importlib
from bisect import bisect_left, bisect_right
import io
from itertools import accumulate
import json
import re
import subprocess
import sys
import time
import unicodedata
from collections import Counter
from collections.abc import Callable
from pathlib import Path

import httpx
import numpy as np
import pysubs2

from . import trace
from .extract import WORK, load_config, section_lang, source, sub_file
from .langs import CLAUSE_MARKS, REGISTRY, SENTENCE_MARKS, mostly
from .text import canon, clean_tr, load_cues, on_screen_lines, spoken_tr
from .credentials import Offline, provider, sending

# Where the transcriber's answers are kept, by what was asked (transcribe_clip), and taken from instead of asking again:
# set for a job (job.job_caches), not otherwise.
CACHE: Path | None = None
EVENT = re.compile(r"\s*[\[(][^\])]*[\])]")  # Scribe's audio-event tags: "[music]", "(laughs)"
# What a transcriber's provider is asked beside the request, as OpenRouter passes it on (the request's `provider`
# field, JSON: options keyed by the provider's slug). MAI-Transcribe-2 is served by Azure's speech service, whose
# profanity filter is on unless asked: it wrote "**** eksamen." for "Fuck eksamen!" (Flink EP01, Norwegian), "ska vi
# ******?" (Swedish knulla), "Ja, **** da." (Danish), "****** ah!" (Dutch godver), "Όχι, ο ****** το πούλησα" (Greek
# βλάκας "idiot") and, in Vietnamese, the everyday verb mong "to hope" every time it was said ("Vậy mình **** là bạn
# đã thích video này", So I hope you liked this video: 6 of 6 in two films); a token of asterisks has no letters, so
# the line lost the word and was glossed without it. With profanityFilterMode None the same clips come back whole.
PROVIDER_OPTIONS = {"microsoft/mai-transcribe-2": json.dumps({"options": {"azure": {"profanityFilterMode": "None"}}})}
MAX_CHUNK_S = 25.0
# A chunk is cut again in the cues' gaps of CUE_GAP_S or more (chunks_from_cues), at the gap's quietest, and a piece
# that leaves under MIN_PIECE_S is joined to one it touches (joined_pieces). Cut at a gap's middle, at two touching
# cues and every 25 s of a gap longer than 37.5 s, the pieces of He Paki Taonga i a Māui E15 (Māori, its English
# captions in whole seconds) had 12 of 41 cuts louder than -40 dB and 7 pieces of 0.37 to 2.85 s, two answered
# "[outro jingle]", one "Ah whakahau mā" ("ah, command for": whakamā "ashamed", cut short); Te Karere 2022-03-02 had
# 37 of 155 cuts inside a word of its transcript or with under 0.1 s between the words either side, most in its
# captions' 243 s gap. Simulated on the 15 corpus films with a translation (2026-11-28, from each run's audio and
# cues): cuts 1,858 to 1,316, louder than -40 dB 952 to 483 (the rest mostly the chunks' own, in a film's music),
# pieces under 3 s that touch another 255 to 1, in or between close words 58 to 13 (Paki 12 to 1 loud, 7 to 0 short;
# Te Karere 37 to 4). Not a thin choice: a gap of 0.15, 0.3 or 0.5 s leaves 509, 483 or 473 loud cuts and 16, 13, 14
# in speech; joining under 2 s leaves 54 pieces of 2 to 3 s, under 4 s about the same as 3 s (459 loud, 12 in speech).
CUE_GAP_S, MIN_PIECE_S = 0.3, 3.0
ATTEMPTS = 4  # per chunk, 2, 4 and 8 s apart, on transport errors, 408, 429 and 5xx
MAX_CUE_S = 7.0  # longer transcript segments are split into sentences
SNAP = 3  # letters; how far a translation cue boundary inside a transcript segment may move to punctuation
SPEECH_FILTER_VERSION = 2  # 1: Silero VAD speech; 2: anything louder than silence
SILENCE_DB = -60  # dBFS RMS per 0.1 s. Film silence is rarely digital: 8% of Evangelion is quieter, but under 1% of its
                  # subtitled lines (at -50: 21% of the film, and 3% of the lines)
SPEECH_TOLERANCE_S = 0.15  # tolerate small boundary disagreements, not silent gaps
NOTES = "♪♫♬♩"  # in a subtitle line: it is sung, or says music plays (marked_songs)
MAX_SONG_S = 360.0  # a longer stretch isn't taken for one song
# A stretch of the transcript that no line of the translation overlaps is a song (untranslated_songs) when it has this
# many lines over this long. Ghost in the Shell S01E01's two songs are 16 lines over 79 s and 8 over 77 s; its longest
# such stretch of dialogue is 2 lines over 0.5 s (a yelp), and The Apothecary Diaries S01E01 has none longer than 1.
SONG_LINES, SONG_S = 5, 45.0
SONG_SHARE = 0.25  # with more of the transcript's lines than this in such stretches, the translation isn't a whole one
# Nor is a stretch said faster than this share of the film's own speech (its letters a second over the stretch's span,
# against those of the transcript's lines a line of the translation overlaps, over the time their words take): it is
# dialogue the translation has a gap over. Te Karere 2022-03-02's English captions keep the timing of its ad breaks:
# no caption is over the 235 s (48 lines) of news that follow its first, back at 13:13.3 ("Hei rā e te iwi hoki mai
# anō rā ki Te Karere", "well everyone, back again to Te Karere"), said at 0.93 of the bulletin's rate. The corpus's
# songs (2026-11-28) are said at 0.38 to 0.55: Ghost in the Shell S01E01's opening and ending 0.53 and 0.45, S01E02's
# 0.45 and 0.40, Chainsmoker Cat S01E01's two 0.52 and 0.55, Replay EP01's 0.54, Alice and Steve S01E01's 0.38. The
# margin is wide (0.55 against 0.93) but on one case of dialogue. A film's translated dialogue measured the same way
# over any stretch as long as a song's is said at a median 0.43 to 0.90 of its rate, so a slow stretch of dialogue the
# translation leaves out (background talk) is still taken for a song.
SONG_RATE = 0.75
# A song's first or last line more than EDGE_GAP_S from the rest of it is no part of it (apart): Alice and Steve
# S01E01's closing song took in "And..." (27:19.7), said 13.2 s before the lyrics start ("Silver and sunshine", the
# song the SDH marks from 27:31.5) under a line of its SDH's dialogue ("Oh, that's really funny. Um…"), and Ghost in
# the Shell S01E02's opening a breath, "ふっ。" ("hmph"), 10.4 s before its first lyric. The other edges of the corpus's
# songs are 0.0 to 4.0 s from the lines beside them; inside a song, lines are up to 34.3 s apart (an instrumental
# break: Ghost in the Shell S01E02's ending), so a song is never cut in two this way.
EDGE_GAP_S = 8.0
# A song is left out only when it closes the film (the owner's decision, 2026-11-28: a song anywhere else is kept,
# an opening after a cold open too, with no test of how well it was heard: the aligner's fit was measured on the
# corpus and told good transcripts of songs from garbled ones no better than how loud the voice is over the music):
# when what of it the transcript has ends within CLOSING_S of the film's end. The
# corpus's closing songs end 0 to 37 s before it (Replay EP01 0, Alice and Steve S01E01 1, Chainsmoker Cat S01E01 12,
# then its translator's credit and an on-screen notice; Ghost in the Shell S01E01 and S01E02 37 and 35, its ending in
# two pieces, 22:37-23:08 and 23:33-23:53, then 5 s of sound and silence; Link Click's lyric styles 9 s); the nearest
# song that doesn't close one ends 120 s before it (Link Click S01E02's insert song, 19:00-21:04 of 23:04, its
# ending after), then 1,045 s (Ghost in the Shell S01E01's opening). A film whose credits song is followed by a scene
# over a minute long keeps it, as a song in the middle.
CLOSING_S = 60.0
# A transcript line no line of the translation overlaps is left out as no dialogue (stray_lines) only inside translated
# dialogue: from the end of the translation's line before it to the start of the one after is this at most. On Another
# World's transcript (2026-11-24), of the 118 lines that would go with no such limit, at 20 s 35 stay left out, at 30 s
# 49, at 60 s 89, at 90 s 106, at 120 s and 180 s 114 (the 4 before the translation's first line stay at any). "Oh, oh,
# oh" (87:33) is in a gap of 5.4 s, "Yes." (7:44) of 13.6 s, "I'm not afraid to die." (78:09) of 60.1 s. Each side of
# 90 s: the widest gap in, 74.2 s (4 sounds at 50:04-50:47), and the narrowest out, 93.0 s (4 at 105:02-106:17), then
# 102.6 s (4 at 33:31-34:19). A part the translation skips (393 s in the tests) and a forced track's lines 400 s apart
# are far outside; a sparse track whose lines are 90 s apart or closer is inside, but no whole translation, and
# nothing is left out by it (transcript_lines).
STRAY_GAP_S = 90.0
WORD_S = 1.0  # a word counts for this long at most: the last one before music comes back stretched over it (7 s)
# A transcriber's word lasts no longer than CAPPED_WORD_S and CAPPED_LETTER_S for each letter beyond its first
# (capped_words): MAI and Scribe stretch a word to where the speech comes back, over music or a pause, and a line is
# as long as its words (frames.by_words). Ghost in the Shell S01E01's kept opening ends "Just you.", its "you."
# stretched over the music from 6:59.2 for 7.13 s, a line of 7.5 s, over MAX_CUE_S; Alice and Steve S01E01's
# "Tomorrow." (1:45.9) runs 9.20 s into a song, Underground Mea Shearim EP01's "זה?" ("this?") 6.90 s. Of the
# corpus's 42,503 transcribed words (2026-11-28), 24 are shortened: those, to 3.1 and 1.3 s; "green." 11.99 s to
# 2.2; the most a word that sounds said in full loses is 0.58 s ("busy." 2.48 s, 5 letters, to 1.9) and 0.08 s
# ("Yeah.", 1.98 s); the longest left as they are, 1.96 s ("Goodbye.") and 2.20 s ("понятно...", "clear..."). A
# Japanese or Chinese word, a character as MAI gives them (0.08 s mostly), may last 1.0 s; none does more.
CAPPED_WORD_S, CAPPED_LETTER_S = 1.0, 0.3
# A line of the transcript is a fragment (join_fragments) when its words take less than FRAGMENT_S and it ends at no
# mark (or is an opener), and is joined to the next when that is the next segment within JOIN_GAP_S. In Ghost in the
# Shell S01E01 the pieces of an utterance the chunks cut apart follow at 0.00 s ("泳い" + "よ。") and are 0.26 to
# 1.04 s long; another speaker follows a line that was cut off at 0.24 s, and the shortest unfinished line that isn't
# a fragment is 1.76 s. By their words the fragments of that episode and S01E02 take 0.08 to 1.28 s
# ("壊れたロボットみたいに", 1.54 s as a segment's piece).
# But segments touch at every chunk's end, whatever was said either side of it, so the next line's first word must
# also follow the fragment's last within FRAGMENT_GAP_S (OPENER_GAP_S after an opener). Of the 21 joins the segments
# alone made on six films (Link Click S01E01 and S01E02 in Mandarin; Ghost in the Shell S01E01 and S01E02, Chainsmoker
# Cat S01E01, Hanamaru S01E01 in Japanese), the 7 pieces of a word or phrase, one line in the Japanese subtitles, go on
# 0.10 to 0.53 s later ("泳い" + "よ。" 0.13 s; "いつの時代も" + "我々のような部隊は必要だ。", "in every era | a unit
# like us is a must", 0.53 s); the 7 lines of two or more letters that the Chinese subtitles and the English both cut
# after are followed 0.75 to 3.93 s later ("是的" + "但可惜的是", "Yes." | "But unfortunately", 0.75 s; "还惦记呢" +
# "惦记他们的不光是我吧", "Still thinking about them?" | "I'm not the only one", two speakers, 0.88 s). The margin is
# thin, 0.53 against 0.75 s. One more, "啊，爸，我-" ("Ah, Dad, I—") before another speaker's line 0.45 s on, the
# transcriber ended with a dash (BROKEN_OFF): a line it marks broken off is never joined. Of the other 6, all a single
# letter or an opener, see OPENER_GAP_S; "总" (a stray syllable) 0.23 s before "喂，卢光" ("Hey, Lu Guang") is joined,
# with nothing to say whether it should be.
FRAGMENT_S, JOIN_GAP_S, FRAGMENT_GAP_S = 1.5, 0.1, 0.65
BROKEN_OFF = "-‐‑‒–—―"  # a line that ends with one of these (after its last letter) was broken off
# A line of the translation doesn't cut an opener off what it opens (sentence_cues) when the speech goes on within
# this. In the same episode the nine openers that run on do so within 0.24 to 0.96 s ("石川、" + "俺はどうも落ち着かねえ。",
# one line in its Japanese subtitles too); "ああ、" (a sigh, a line of its own in both subtitle tracks) is 1.32 s
# before what follows. A fragment that opens (join_fragments: one of up to SNAP letters at a clause's mark, or a single
# letter, as a filler is) is joined to the next line within it too: "ま、" + "ちょっとくらい汚くても…" ("Well," + "if
# it's just a little messy…", one line in both tracks) at 0.94 s, "呃" + "抱歉于女士" ("uh" + "sorry, Ms Yu") at 0.80 s;
# not "嗯" ("mm") 3.78 s before "就是现在推开她" ("Now, push her away"), nor "那" 1.15 s before "老规矩，一起吃" ("Here." |
# "Let's eat together, like old times", the English's cut), nor "ま" ("Well…", a line of its own in the English but
# not in the Japanese subtitles) 1.76 s before "とりあえず、これは嘘じゃないみたいだし。".
OPENER_GAP_S = 1.0
# A segment is cut where its speech stops (sentence_cues): for PAUSE_S after a sentence's mark, for LONG_PAUSE_S between
# any two words. Against the Japanese subtitle files of four episodes (does a cue of the file start there?): after a
# sentence's mark, at 14 of the 16 pauses of 1.0 s or more (one is inside a cue, one has no cue near), at 4 of the 9
# of 0.8 to 1.0 s ("I wouldn't get off that easy. | I appreciate the thought, though." is one cue, 0.92 s) and 4 of
# the 22 of 0.6 to 0.8 s; after a comma, at all 4 of 1.5 s or more, none of the 3 of 1.0 to 1.5 s ("Ehh? | You started
# a job?", 1.16 s) and 5 of the 19 of 0.8 to 1.0 s; at no mark none is as long as 1.5 s, and it is at 1 of the 3 of
# 1.0 to 1.5 s ("a hundred… | cats?", 1.44 s, is one cue).
PAUSE_S, LONG_PAUSE_S = 1.0, 1.5
# A line of the translation doesn't cut a phrase in two (sentence_cues): a cut that lands at no mark isn't made when
# the next word follows within this. Translations order a sentence their own way, so their lines turn mid-phrase in
# the source ("the budget … the council [object] | passed, I told you", 0.08 s apart). Of the 15 such cuts in the same
# four episodes (those made at a line of on-screen text aside), 9 have the next word within 0.35 s, and the Japanese
# subtitles start a line at 2 of those 9; they do at 4 of the 6 with a longer pause ("a military AI | or something
# like it", 0.56 s). A cut at a comma is made either way: the Japanese subtitles start a line at only 3 of the 11
# with the next word that soon, but both pieces are clauses with a line of the translation each.
RUN_ON_S = 0.35
# A piece still over max_s with no sentence's or clause's mark left in it is cut where the speech stops longest between
# two of its words (sentence_cues), pauses within TIE_S (a frame) of the widest being tied, toward the piece's middle.
# TEDx Sunny Yanai (Hebrew, a talk read out) has 8 such lines, 7.2 to 10.0 s: 7 of the cuts are then within 0.07 s of
# where the Hebrew subtitles start a line ("גילינו שבסכרים עם התסמונת | יש פגיעה…", "we found that in males with the
# syndrome | there is damage…", 0.58 s, the next widest 0.48 s); the one miss is "קשה לי כי אחותי שני | חירשת…" ("it's
# hard for me because my sister Shani | is deaf…", 0.68 s), where the subtitles cut before כי ("because", 0.52 s). The
# margin is thin: the pauses taken are 0.52 to 0.68 s, the next widest 0.24 to 0.56 s, and one was a three-way tie at
# 0.56 s to the hundredth (0.561 s, the middle one, won, and the subtitles cut there too). No other film has such a
# line but Sebasi's sung "Somewhere over the rainbow…" (8.2 s, under a line of the subtitles that is only [음악]).
TIE_S = 0.02
# In a language written with spaces, a translation's cut at no mark moves on a word to the mark that word ends at, when
# the next word follows within MOVE_S where it fell (sentence_cues): SNAP's letters reach no further than a long word's
# first ones, and translations turn a line one word before the source's mark. TEDx Nyuta Federmesser (Russian) has 10
# such cuts that ran on (RUN_ON_S): the 8 within 0.06 to 0.10 s are where the Russian subtitles cut a word later
# ("последние минуты || жизни. | Всё было", "her last minutes || of life. | Everything was"; "заботилась о || ком-то.",
# "took care of || someone."); the 2 at 0.28 and 0.34 s are where they cut ("самим собой | тогда, когда всё уже сказано",
# "themselves | then, when everything has been said"). One more was made at no mark (its pieces too long together) 0.12 s
# before "близкими," ("со своими || близкими,", "with one's || close ones,"), a line of its own in the subtitles: it
# moves to the comma, where the English starts a line. The margin is thin, 0.12 against 0.28 s, all on one film; no
# other film has such a cut (the Korean transcripts have no marks inside a sentence; a mark one word back is moved to
# in one case and away from the subtitles' cut in another, so a cut never moves back).
MOVE_S = 0.2


def chunks_from_cues(cues, total_s, rms):
    """Spans (s) cut in the gaps between the cues (those of CUE_GAP_S or more, after the latest end so far), at the
    gap's quietest 0.1 s by `rms` (_rms: per 0.1 s; ties toward the gap's middle), one at least every MAX_CHUNK_S * 0.6
    s. Each transcription chunk is cut at them too (sound_chunks), so a span can be as long as a gap the cues leave:
    the chunks are cut to MAX_CHUNK_S in their own quiet. The gap's middle was the cut until 2026-11-28, and two
    touching cues made one: on loosely timed captions both are in speech (He Paki Taonga i a Māui E15, 12 of 41 cuts
    louder than -40 dB: "Nō te rā-", "From the …-", cut off at 0:58.98)."""
    bounds, cur, reach = [], 0.0, 0
    for a, b in zip(cues, cues[1:]):
        reach = max(reach, a.end)  # a cue inside a longer one leaves no gap
        if b.start - reach < CUE_GAP_S * 1000 or b.start / 1000 - cur <= MAX_CHUNK_S * 0.6:
            continue
        cut = quietest(rms, reach / 1000, b.start / 1000)
        if cut - cur > MAX_CHUNK_S * 0.6:  # else the next gap: a quieter cut in this one is too soon
            bounds.append((cur, cut))
            cur = cut
    return [*bounds, (cur, total_s)]


def quietest(rms, a, b) -> float:
    """The middle of the quietest 0.1 s frame (`rms`, _rms's) wholly inside a to b s, those as quiet the one nearest
    the middle; the middle of a to b when no frame is wholly inside."""
    lo, hi = int(np.ceil(a * 10 - 1e-9)), min(int(np.floor(b * 10 + 1e-9)), len(rms))
    if hi <= lo:
        return (a + b) / 2
    frames = rms[lo:hi]
    least = np.flatnonzero(frames == frames.min())
    k = lo + int(min(least, key=lambda k: abs(lo + k + 0.5 - (a + b) * 5)))
    return (k + 0.5) / 10


def detect_sound(wav: Path, min_gap=1.0):
    """The audio, and its non-silent regions: 0.1 s frames louder than SILENCE_DB, gaps under min_gap s bridged.

    Not speech detection: Silero VAD missed most dialogue under music in films (docs/language-support.md), and MAI
    doesn't invent dialogue over music the way Whisper did, so everything but silence is sent."""
    pcm = subprocess.run(["ffmpeg", "-v", "error", "-i", str(wav), "-ac", "1", "-ar", "16000", "-f", "s16le", "-"],
                          check=True, capture_output=True).stdout
    x = np.frombuffer(pcm, np.int16).astype(np.float32) / 32768
    loud = _rms(x) > 10 ** (SILENCE_DB / 20)
    sound = []
    for k in np.flatnonzero(loud):
        if sound and k / 10 - sound[-1]["end"] < min_gap:
            sound[-1]["end"] = (k + 1) / 10
        else:
            sound.append({"start": k / 10, "end": (k + 1) / 10})
    return x, sound


def _rms(x):
    """Per 0.1 s of 16 kHz audio."""
    return np.sqrt((x[:len(x) // 1600 * 1600].reshape(-1, 1600) ** 2).mean(1))


def sound_chunks(wav: Path, total_s, pad=0.4, merge_gap=2.0, *, cues=(), songs=()):
    """Return padded transcription chunks and unpadded non-silent regions.

    Nearby sound is merged up to MAX_CHUNK_S; longer stretches are cut at their quietest 0.1 s.
    Provided dialogue cues rescue speech too quiet to pass as sound. Retain unpadded regions
    to reject segments the transcriber puts in padding and silent gaps inside merged chunks.
    `songs` ((start, end) s: where the subtitles' song lyrics were) don't count as sound, so they are sent only where
    a dialogue cue is, and what the transcriber hears of them elsewhere is rejected.
    With `cues`, each chunk is cut again in the gaps between them (chunks_from_cues), the pieces neither sound nor a
    dialogue cue supports left out, and a piece under MIN_PIECE_S joined to one it touches (joined_pieces)."""
    x, sound = detect_sound(wav)
    sound = without(sound, songs)
    rms = _rms(x)
    merged = []
    for t in sorted([*sound, *cue_support(cues)], key=lambda t: t["start"]):
        a, b = max(0.0, t["start"] - pad), min(total_s, t["end"] + pad)
        if b <= a:
            continue
        if merged and (a <= merged[-1][1]
                       or a - merged[-1][1] < merge_gap and b - merged[-1][0] <= MAX_CHUNK_S):
            merged[-1][1] = max(b, merged[-1][1])
        else:
            merged.append([max(a, merged[-1][1]) if merged else a, b])
    out = []
    for a, b in merged:
        while b - a > MAX_CHUNK_S:
            lo, hi = int((a + MAX_CHUNK_S * 0.6) * 10), int((a + MAX_CHUNK_S) * 10)
            cut = (lo + int(np.argmin(rms[lo:hi])) + 0.5) / 10
            out.append((a, cut))
            a = cut
        out.append((a, b))
    if cues:
        subtitles, bounds = cue_support(cues), chunks_from_cues(cues, total_s, rms)
        out = joined_pieces([(max(a, c), min(b, e)) for a, b in out for c, e in bounds
                             if supported(max(a, c), min(b, e), sound, subtitles, songs)], rms)
    sung = f", {sum(b - a for a, b in songs):.0f} s of songs left out" if songs else ""
    print(f"  {len(sound)} non-silent regions{sung}; with dialogue hints, {sum(b - a for a, b in out):.0f} of {total_s:.0f} s sent to the transcriber",
          flush=True)
    return out, sound


def joined_pieces(pieces, rms) -> list[tuple[float, float]]:
    """The chunks (s, in order) with each under MIN_PIECE_S joined to one it touches (a piece of the same stretch of
    sound, cut off it at a cue's gap), across the louder of its two cuts (`rms`, _rms's), when the two together fit in
    MAX_CHUNK_S; each joined, or kept for want of room, noted (transcribe.piece)."""
    out, k = [list(p) for p in pieces], 0
    loud = lambda t: float(rms[min(max(int(t * 10), 0), len(rms) - 1)]) if len(rms) else 0.0
    while k < len(out):
        a, b = out[k]
        if b - a >= MIN_PIECE_S:
            k += 1
            continue
        touching = [j for j in (k - 1, k + 1) if 0 <= j < len(out) and (out[j][1] == a if j < k else out[j][0] == b)]
        fits = [j for j in touching if max(b, out[j][1]) - min(a, out[j][0]) <= MAX_CHUNK_S]
        if not fits:
            if touching:
                trace.note("transcribe.piece", t0=_ms(a), t1=_ms(b),
                           why=f"kept: {b - a:.2f} s, under {MIN_PIECE_S:g} s, but joined to the piece it touches it "
                               f"would be over {MAX_CHUNK_S:g} s")
            k += 1
            continue
        j = max(fits, key=lambda j: loud(a if j < k else b))  # the louder cut goes: the earlier one when as loud
        cut = a if j < k else b
        db = 20 * np.log10(max(loud(cut), 1e-9))
        trace.note("transcribe.piece", t0=_ms(a), t1=_ms(b),
                   why=f"joined: {b - a:.2f} s, under {MIN_PIECE_S:g} s, to the piece {'before' if j < k else 'after'} "
                       f"it, across its cut at {_clock(cut)} ({db:.0f} dB)")
        out[min(j, k)] = [min(a, out[j][0]), max(b, out[j][1])]
        del out[max(j, k)]
        k = min(j, k)
    return [tuple(p) for p in out]


def without(regions, windows):
    """The regions ({"start", "end"}, s) less the windows ((start, end), s)."""
    out = []
    for r in regions:
        pieces = [(r["start"], r["end"])]
        for a, b in windows:
            pieces = [p for s, e in pieces for p in ((s, min(e, a)), (max(s, b), e)) if p[1] > p[0]]
        out += [{"start": s, "end": e} for s, e in pieces]
    return out


def dialogue(cues) -> list[bool]:
    """Which of a subtitle file's lines (text.load_cues) say something spoken: with a word to say (not "[music]"),
    and not text on the screen (text.on_screen_lines: a sign or a caption, written all in capitals)."""
    return [spoken_tr(c.text) and not sign for c, sign in zip(cues, on_screen_lines(c.text for c in cues))]


def cue_support(cues):
    return [{"start": c.start / 1000, "end": c.end / 1000} for c, said in zip(cues, dialogue(cues)) if said]


def sung(text: str) -> bool:
    """A subtitle line marked as a song's or as music: each of its lines that has a letter has a note (♪) too, or it
    is notes alone. "♪ La la ♪", "♪～", "[♪ music ♪]"; not "- ♪ La la ♪" over "- What is that?"."""
    lines = text.replace("\\N", "\n").split("\n")
    return any(ch in text for ch in NOTES) and all(any(ch in l for ch in NOTES) for l in lines if re.search(r"\w", l))


def merged(windows, gap=0) -> list[list[int]]:
    """Spans in order, those overlapping or no more than `gap` apart as one."""
    out = []
    for a, b in sorted(map(tuple, windows)):
        if out and a - out[-1][1] <= gap:
            out[-1][1] = max(out[-1][1], b)
        else:
            out.append([a, b])
    return out


def marked_songs(path: Path, gap=5000) -> list[list[int]]:
    """Where a subtitle file (SRT or ASS, of either side) says a song or music plays, [start, end] ms on its own
    timeline: each line marked with a note (sung), and from a line that opens a song ("♪～": a note, then a tilde,
    and no words) to the next that closes one ("～♪") when that is within MAX_SONG_S; those no more than `gap` apart
    joined, as ingest.song_windows joins a song style's lines. The file's lines stay as they are: this is only where
    a transcript shouldn't take what it hears for dialogue (sound_chunks). It is here, not beside song_windows in
    ingest.py, which reads the styles."""
    subs = pysubs2.SSAFile.from_string(path.read_text(encoding="utf-8"))
    note, tilde = f"[{NOTES}]", "[～〜~]"
    windows, opened = [], None
    for e in sorted((e for e in subs if not e.is_comment), key=lambda e: e.start):
        text = e.plaintext
        if not sung(text):
            continue
        windows.append([e.start, e.end])
        if not re.search(r"\w", text):
            if re.search(rf"{tilde}\s*{note}", text) and opened is not None and e.end - opened <= MAX_SONG_S * 1000:
                windows.append([opened, e.end])
            opened = e.start if re.search(rf"{note}\s*{tilde}", text) else None
    windows = merged(windows, gap)
    trace.note("transcribe.marked", side=path.stem, songs=windows)
    return windows


def has_sound(start, end, sound, tolerance=SPEECH_TOLERANCE_S):
    return end > start and any(min(end, s["end"] + tolerance)
                               > max(start, s["start"] - tolerance) for s in sound)


def supported(start, end, sound, subtitles, songs=()):
    # Subtitle hints corroborate their own interval, not surrounding silence. Sound near a song (sound_chunks) doesn't
    # stretch into it: a segment centred in one, like its first syllable, needs a dialogue cue.
    sung = any(a <= (start + end) / 2 <= b for a, b in songs)
    return has_sound(start, end, sound) and not sung or has_sound(start, end, subtitles, tolerance=0)


def _ms(t: float) -> int:
    return round(t * 1000)


def _note_dropped(start: float, end: float, text: str, why: str) -> None:
    """The trace's transcribe.dropped: a transcript segment or line (s) left out of the source, and why."""
    trace.note("transcribe.dropped", t0=_ms(start), t1=_ms(end), text=text, why=why)


def _note_sound(sound, chunks, subtitles, songs) -> None:
    """The trace's transcribe.sound, in ms: the non-silent regions, the chunks sent to the transcriber (null when the
    transcript was taken from transcript.json, sending none), the dialogue cues that may support a segment, the songs
    left out."""
    if trace.active():
        spans = lambda pairs: [[_ms(a), _ms(b)] for a, b in pairs]
        trace.note("transcribe.sound", sound=spans((s["start"], s["end"]) for s in sound),
                   chunks=None if chunks is None else spans(chunks),
                   subtitle_support=spans((s["start"], s["end"]) for s in subtitles), songs=spans(songs))


def word_limit(word: str) -> float:
    """How long a transcriber's word may last (s): CAPPED_WORD_S, and CAPPED_LETTER_S for each letter beyond its
    first."""
    return CAPPED_WORD_S + CAPPED_LETTER_S * max(0, _letters(word) - 1)


def capped_words(words) -> list[dict]:
    """The transcriber's words ({"word", "start", "end"} s, in order), each ending no later than word_limit after its
    start, which stays; each one shortened noted (transcribe.capped), with how long it was. A word without times
    stays as it is, and so does one the aligner timed (it has a score: align.chunk_words, which caps its own)."""
    out, capped = [], []
    for w in words:
        start, end = w.get("start"), w.get("end")
        if ("score" in w or not all(type(t) in (int, float) for t in (start, end))
                or end - start <= (limit := word_limit(w["word"]))):
            out.append(w)
            continue
        out.append({**w, "end": round(start + limit, 3)})
        capped.append({"t": _ms(start), "word": w["word"], "was_s": round(end - start, 2), "now_s": round(limit, 2)})
    if capped:
        trace.note("transcribe.capped", words=capped, limits={"word_s": CAPPED_WORD_S, "letter_s": CAPPED_LETTER_S})
        longest = max(c["was_s"] for c in capped)
        print(f"  {len(capped)} words the transcriber stretched ended sooner (the longest {longest:.1f} s)", flush=True)
    return out


def filter_silence(res, sound, subtitles=(), songs=()):
    """Reject ASR segments supported by neither audio nor provided dialogue timing, or sung (sound_chunks)."""
    original_segments = res.get("raw_segments", res["segments"])
    original_words = res.get("raw_words", res["words"])
    kept, removed = [], []
    for segment in original_segments:
        (kept if supported(segment["start"], segment["end"], sound, subtitles, songs) else removed).append(segment)
    words = capped_words([w for w in original_words
                          if any(s["start"] <= (w["start"] + w["end"]) / 2 <= s["end"] for s in kept)])
    print(f"  Silence check: rejected {len(removed)} unsupported transcript segments", flush=True)
    for segment in removed if trace.active() else ():  # silent, or sung without a dialogue cue
        _note_dropped(segment["start"], segment["end"], segment["text"],
                      "silence" if not has_sound(segment["start"], segment["end"], sound) else "unsupported")
    return {**res, "segments": kept, "words": words, "sound": sound,
            "subtitle_support": list(subtitles), "raw_segments": original_segments, "raw_words": original_words,
            "filtered_segments": removed, "speech_filter_version": SPEECH_FILTER_VERSION}


def _whole(answer, lang) -> bool:
    """Whether the transcriber's answer is one to keep in the cache: an object with its segments, or, where the aligner
    times the language's words and only the answer's text is used (Lang.times "aligner"), an object whose text is a
    string, "" too (Qwen's answer for a chunk with no speech has no segments: {"text": ""})."""
    if not isinstance(answer, dict):
        return False
    if getattr(lang, "times", None) == "aligner":
        return isinstance(answer.get("text"), str)
    return isinstance(answer.get("segments"), list)


def transcribe_clip(client, wav: Path, a: float, b: float, lang, prompt=None):
    """The transcriber's answer for wav's a to b s, as it came. With CACHE set, one it gave before for the same clip,
    model, language, prompt and provider options (PROVIDER_OPTIONS), with its usage.cost 0: it was paid for when it
    was asked."""
    # WAV, not MP3: MAI doesn't skip an MP3 encoder's start delay, so its times came back 80 ms late
    clip = subprocess.run(["ffmpeg", "-v", "error", "-ss", str(a), "-t", str(b - a), "-i", str(wav),
                           "-ac", "1", "-ar", "16000", "-c:a", "pcm_s16le", "-f", "wav", "-"],
                          check=True, capture_output=True).stdout
    kept, options = None, PROVIDER_OPTIONS.get(lang.transcriber)
    if CACHE is not None:
        asked = hashlib.sha256(json.dumps([lang.transcriber, lang.code, prompt or "", *([options] if options else [])]).encode())
        asked.update(clip)
        kept = CACHE / f"{asked.hexdigest()}.json"
        if kept.exists():
            answer = json.loads(kept.read_bytes())
            return {**answer, "usage": {**(answer.get("usage") or {}), "cost": 0}}
    sending("transcribe")  # an offline run (the debugger's) stops here: the clip is counted, not sent
    base, token = provider()
    for attempt in range(ATTEMPTS):
        if attempt:
            time.sleep(2 ** attempt)
        try:
            r = client.post(f"{base}/audio/transcriptions", headers={"Authorization": f"Bearer {token}"},
                            files={"file": ("clip.wav", io.BytesIO(clip), "audio/wav")},
                            data={"model": lang.transcriber, "language": lang.code, "response_format": "verbose_json",
                                  "timestamp_granularities[]": ["word", "segment"],
                                  **({"prompt": prompt} if prompt else {}),
                                  **({"provider": options} if options else {})})
        except httpx.TransportError:
            if attempt == ATTEMPTS - 1:
                raise
            continue
        if not (r.status_code in (408, 429) or r.status_code >= 500) or attempt == ATTEMPTS - 1:
            r.raise_for_status()
            answer = r.json()
            # Only a whole answer is kept, as it came: anything else would be kept across runs for good.
            if kept is not None and _whole(answer, lang):
                kept.parent.mkdir(parents=True, exist_ok=True)
                (part := kept.with_suffix(".part")).write_bytes(r.content)
                part.replace(kept)  # whole or not at all: a run stopped while writing leaves no half an answer
            return answer


def _heard_segment(lang, answer: dict, a: float, b: float) -> tuple[dict | None, list[str]]:
    """The transcript's one segment for the chunk from a to b s, where the aligner times the language's words: the
    answer's text as the language's `heard` keeps it, less its sentences that are a stock line (_without_stock_lines),
    over the chunk's span (the answer's times are not used: the aligner's words are timed inside it); None for no text,
    as an empty answer gives no segment. And the guards that changed it: a chunk a guard changed or dropped is noted
    (transcribe.heard; the conversion to traditional characters alone is not)."""
    text = answer.get("text")
    text = text.strip() if isinstance(text, str) else ""
    kept, guards = lang.heard(text, b - a) if getattr(lang, "heard", None) else (text, [])
    if guards:
        trace.note("transcribe.heard", t0=_ms(a), t1=_ms(b), guards=guards, before=text, after=kept)
    kept = _without_stock_lines(lang, kept, a, b)
    return {"start": a, "end": b, "text": kept} if kept.strip() else None, guards


def _without_stock_lines(lang, text: str, a: float, b: float) -> str:
    """A chunk's text (a to b s) less each of its sentences that a stock line (Lang.hallucinations: a video's
    "subscribe", "thanks for watching") overlaps, each noted as transcript_lines notes a segment it drops, over the
    chunk's span: where the aligner times the words, a segment is a whole chunk, up to MAX_CHUNK_S of dialogue, and the
    line left out is never aligned. The stock lines are found in the whole text, so one with a sentence mark of its own
    (amara.org) drops the sentences from the one holding its start to the one holding its end, noted as one; sentences
    that share none are noted apart. The rest is kept as written. Since the search runs over the whole chunk, a pattern
    anchored with ^ or $ would match at the chunk's start or end, not each sentence's: only yue reaches this (the one
    language the aligner times) and its pattern has no anchors."""
    pieces = re.split(f"({SENTENCE_END})", text)  # each sentence, then the space after it
    sentences = [sentence + space for sentence, space in zip(pieces[::2], [*pieces[1::2], ""])]
    starts = list(accumulate(map(len, sentences), initial=0))
    holding = lambda at: bisect_right(starts, at) - 1  # the sentence (with its space) holding text[at]
    runs = []  # the (first, last) sentence each stock line spans, merged where two share a sentence
    for m in lang.hallucinations.finditer(text):
        first, last = holding(m.start()), holding(max(m.start(), m.end() - 1))
        if runs and first <= runs[-1][1]:
            runs[-1] = (runs[-1][0], max(last, runs[-1][1]))
        else:
            runs.append((first, last))
    dropped = set()
    for first, last in runs:
        _note_dropped(a, b, "".join(sentences[first:last + 1]).strip(), "hallucination")
        dropped.update(range(first, last + 1))
    return "".join(s for i, s in enumerate(sentences) if i not in dropped).strip()


def transcribe_section(d: Path, lang, chunk_cues=None, prompt=None, spend=lambda usd: None, songs=(), aligner=None):
    """Transcribe non-silent audio and provided dialogue windows; never use cue hints to admit the whole file.
    spend: called with each chunk's cost as it is paid. songs: as sound_chunks. aligner: where the aligner times the
    language's words (Lang.times "aligner"), the one that does (align.chunk_words; the CTC app's when not given), as the
    chunks' answers are read, before any segment is checked against the sound: the transcript then has words with
    times, as a transcriber's would."""
    out = d / "transcript.json"
    # Only explicitly supplied, independent cues may corroborate ASR. src.srt may
    # itself have been generated from this transcript and must not validate itself.
    cues = chunk_cues if chunk_cues is not None else []
    subtitles = cue_support(cues)
    cached = json.loads(out.read_text()) if out.exists() else None
    if cached is not None and cached.get("speech_filter_version") == SPEECH_FILTER_VERSION:
        if trace.active():
            _note_sound(cached["sound"], None, subtitles, songs)
        if cached.get("subtitle_support") == subtitles:
            return cached
        res = filter_silence(cached, cached["sound"], subtitles, songs)
        out.write_text(json.dumps(res, ensure_ascii=False, indent=1))
        return res
    wav = d / "src_full.wav"  # the transcriber copes with music; keeps it independent of the separator
    total = float(subprocess.run(["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0",
                                  str(wav)], capture_output=True, text=True, check=True).stdout)
    chunks, sound = sound_chunks(wav, total, cues=cues, songs=songs)  # cut in the cues' gaps too
    if cached is not None:
        # Validate older cached results without making another paid transcription request.
        _note_sound(sound, None, subtitles, songs)
        res = filter_silence(cached, sound, subtitles, songs)
        out.write_text(json.dumps(res, ensure_ascii=False, indent=1))
        return res
    _note_sound(sound, chunks, subtitles, songs)
    res = {"segments": [], "words": [], "cost": 0.0, "audio": wav.name, "model": lang.transcriber}
    unsent = None  # in an offline run (the debugger's): the first clip that wasn't in the cache
    guarded = Counter()  # where the aligner times the words: how many chunks each of the language's guards changed
    with httpx.Client(timeout=120) as client:
        for k, (a, b) in enumerate(chunks):
            if k % 50 == 0 and len(chunks) > 50:
                print(f"  transcribing chunk {k}/{len(chunks)}", flush=True)
            try:
                j = transcribe_clip(client, wav, a, b, lang, prompt)
            except Offline as e:  # the rest are still looked for, so that the error counts every clip it lacks
                unsent = unsent or e
                continue
            cost = j.get("usage", {}).get("cost", 0) or 0
            res["cost"] += cost
            spend(cost)
            if getattr(lang, "times", None) == "aligner":
                segment, changed = _heard_segment(lang, j, a, b)
                res["segments"] += [segment] if segment else []
                guarded.update(changed)
                continue
            for s in j.get("segments", []):
                res["segments"].append({**s, "text": EVENT.sub("", s["text"]), "start": a + s["start"], "end": a + s["end"]})
            for w in j.get("words", []):
                if w.get("type") not in ("audio_event", "spacing") and not EVENT.fullmatch(w["word"]):
                    res["words"].append({**w, "start": a + w["start"], "end": a + w["end"]})
    if unsent is not None:
        raise unsent
    if guarded:  # "dense" and "mandarin" last: the chunks they changed were dropped whole
        dropped = ("dense", "mandarin")
        counts = ", ".join(f"{g} {guarded[g]}" for g in sorted(guarded, key=lambda g: g in dropped))
        print(f"  Of {len(chunks)} chunks, the guards changed: {counts}"
              + (" (those two dropped whole)" if all(guarded[g] for g in dropped) else
                 f" ({next(g for g in dropped if guarded[g])} dropped whole)" if any(guarded[g] for g in dropped) else ""),
              flush=True)
    if getattr(lang, "times", None) == "aligner":  # its words, each chunk's timed inside it, before any line is cut
        from .align import chunk_words, make_aligner
        res["words"] = chunk_words(aligner or make_aligner(lang), d, lang, res["segments"])
    res = filter_silence(res, sound, subtitles, songs)
    out.write_text(json.dumps(res, ensure_ascii=False, indent=1))
    return res


def _letters(s):
    return len(re.sub(r"\W|_", "", s))


_S, _C = re.escape(SENTENCE_MARKS), re.escape(CLAUSE_MARKS)
SENTENCE_END = rf"(?<=[{_S}])(?![{_S}{_C}\d])\s*"  # not inside "...", "etc., " or "3.5"
CLAUSE_END = rf"(?<=[{_C}])\s*"


def ends(text: str) -> str:
    """What the text ends at, by the last mark after its last letter: "sentence", "clause", or "" (neither: it stops
    mid-sentence, or mid-word)."""
    marks = [ch for ch in re.search(r"[\W_]*$", text).group() if ch in SENTENCE_MARKS or ch in CLAUSE_MARKS]
    return "" if not marks else "sentence" if marks[-1] in SENTENCE_MARKS else "clause"


def cue_cuts(cues) -> list[float]:
    """Times (s) between consecutive cues: the middle of the gap, or where the next cue starts if they overlap."""
    return [(a.end + b.start) / 2000 if b.start >= a.end else b.start / 1000 for a, b in zip(cues, cues[1:])]


def word_starts(text, tokenize) -> list[int]:
    """Letters before each word of `text` as `tokenize` (lang.tokenize) splits it; [] when its words don't cover the
    text letter for letter."""
    starts, n = [], 0
    for w in tokenize(text):
        starts.append(n)
        n += _letters(w.surface)
    return starts if n == _letters(text) else []


def clause_ending(code: str):
    """The language's test of a clause's end where its transcripts write no mark (langs/<code>.py `ends_clause`:
    Korean's verb endings, the words English opens a clause with), or None."""
    try:
        module = importlib.import_module(f"{__package__}.langs.{code}")
    except ModuleNotFoundError as e:
        if e.name != f"{__package__}.langs.{code}":
            raise
        return None
    return getattr(module, "ends_clause", None)


def sentence_cues(seg, words, max_s=MAX_CUE_S, cuts=(), tokenize=None, last=False, whys=None, spaced=False,
                  ends_clause=None):
    """A transcript segment as cues: first cut at `cuts` (the translation cue boundaries, so each such cue gets its own src
    cue and neighbouring lines, often different speakers, stay apart) and where the speech stops for a while (after
    a sentence's mark for PAUSE_S, between any two words for LONG_PAUSE_S: the transcriber puts a cry and the answer
    to it 3 s later in one segment), then each piece longer than max_s as whole sentences, each <= max_s where
    possible, a sentence longer than that cut at commas.

    Split times come from the segment's own words' timestamps (those centred in [start, end), or [start, end] for the
    transcript's `last` segment: a neighbouring segment's word would shift every letter by one word; one centred on a
    boundary two segments share is the later one's), matched by letter count since word tokens needn't follow the
    text's spaces (" C", "'est"); proportional to letters when the words don't cover the segment.
    A cut moves to punctuation, else a word boundary (a space, or between `tokenize`'s words, for scripts without
    spaces), up to SNAP letters away, and is dropped that close to either end; `spaced` (a language written with
    spaces), one still at no mark moves on a word to the mark that word ends at, when the next word follows within
    MOVE_S where it fell (as the boundary's `moved` notes). One that would cut an opener off what
    it opens isn't made: a piece of up to SNAP letters that ends at a clause's mark ("石川、", "Oh,"), when the speech
    goes on within OPENER_GAP_S. Nor one that would cut a phrase in two while it is being said: at no mark, the next
    word within RUN_ON_S, when the pieces either side fit in max_s together, and `ends_clause` (the language's
    grammar where its transcripts mark no clause: clause_ending) finds no clause's end there. Each cut not made is noted
    (transcribe.declined: where, the text either side, why, the cut, and `measured` beside `limits`: what the rule
    measured and what it was held to, by the same names).
    `whys`, a list, is given why each cue starts where it does, as the trace's transcribe.boundary has it: "segment"
    (the transcriber's own), "translation" (a cut), "pause" (the speech stopped before it, and no line of the
    translation starts there) or "punctuation" (a split at a sentence's or clause's end). The trace's boundary at a
    pause, the speech's own or a cut that fell in it, has `pause` too: {"s": the silence measured, "after": what the
    speech had reached ("sentence", "clause" or "word"), "limit": PAUSE_S or LONG_PAUSE_S, whichever that is held
    to}."""
    text, a, b = seg["text"].strip(), seg["start"], seg["end"]
    # The place in `cuts` as given of each cut inside the segment, which its boundary names
    places = [k for k, t in enumerate(cuts) if a < t < b]
    cuts = [t for t in cuts if a < t < b]
    total = _letters(text)
    ws = [w for w in words if a <= (mid := (w["start"] + w["end"]) / 2) < b or last and mid == b] if total else []
    marks, n = [], 0  # (letters before this word, word start, word end, its letters)
    for w in ws:
        marks.append((n, w["start"], w["end"], _letters(w["word"])))
        n += marks[-1][3]
    exact = total and abs(n - total) <= 0.1 * total

    def at(k, end):
        if not exact:
            return a + (b - a) * k / max(1, total)
        m = max((m for m in marks if m[0] <= k), default=marks[0])
        return m[2] if end else m[1]

    def gap(k):  # how long nothing is said before letter k: from the word before, which counts for WORD_S at most
        return at(k, False) - min(at(k - 1, True), at(k - 1, False) + WORD_S)

    pos = [i for i, ch in enumerate(text) if re.match(r"\w", ch) and ch != "_"]  # char index of each letter
    starts = set(word_starts(text, tokenize)) if tokenize and total else set()  # letters before each of the words
    # Where the speech stops for a while, by letters before: after a sentence's mark for PAUSE_S, anywhere between two
    # words for LONG_PAUSE_S (a clause's mark, a space, `tokenize`'s words). Only by the words' own times.
    pauses = {}
    for k in sorted({m[0] for m in marks if m[3] and 0 < m[0] < total} if exact else ()):
        end = ends(text[:pos[k]])
        if gap(k) >= (PAUSE_S if end == "sentence" else LONG_PAUSE_S) and (end or text[pos[k] - 1].isspace() or k in starts):
            pauses[k] = gap(k)
    if b - a <= max_s and not cuts and not pauses or not total:
        trace.note("transcribe.boundary", t=_ms(a), why="segment")
        if whys is not None:
            whys.append("segment")
        return [(a, b, text)]

    def pieces(text, k, pattern):
        """[start, end, text, letters before it, what followed it in the text] of each piece between the pattern's
        matches."""
        out, split = [], re.split(f"({pattern})", text)
        for p, after in zip(split[::2], split[1::2] + [""]):
            if p.strip():
                n = _letters(p)
                out.append([at(k, False), at(max(k, k + n - 1), True), p, k, after])
                k += n
        return out

    def greedy(ps):  # pieces joined again with what was between them: nothing in Chinese, a space in English
        out = []
        for p in ps:
            if out and p[1] - out[-1][0] <= max_s:
                out[-1][1:3] = [p[1], out[-1][2] + out[-1][4] + p[2]]
                out[-1][4] = p[4]
            else:
                out.append(list(p))
        return out

    def letters_before(t):  # letters before the first word centred after time t
        if not exact:
            return round(total * (t - a) / (b - a))
        return min((m[0] for m in marks if (m[1] + m[2]) / 2 >= t), default=total)

    # Where a cut may move, best first: punctuation, the segment's ends (no cut: word times drift, so a cut a letter
    # or two in is usually wrong), a word boundary. One that falls in a pause is where it is: the pause's own cut.
    snaps = [[k for k in range(1, total) if ends(text[:pos[k]])], [0, total],
             [k for k in range(1, total) if text[pos[k] - 1].isspace() or k in starts]]
    wanted = []  # (letters before it, its place in `cuts` as given, its time) of each cut where it moved to
    moved = {}  # letters before a cut moved on a word to a mark: the word it moved over, and the pause it left
    for j, t in enumerate(cuts):
        k = letters_before(t)
        if k not in pauses:
            k = next((min(c, key=lambda s: abs(s - k)) for c in ([s for s in tier if abs(s - k) <= SNAP]
                                                                 for tier in snaps) if c), k)
            # With spaces between words, one at no mark with the speech running straight on moves on a word when
            # that word ends at a mark: "последние минуты || жизни." ("last minutes || of life.")
            if spaced and exact and 0 < k < total and not ends(text[:pos[k]]) and (g := gap(k)) < MOVE_S:
                on = min((s for s in snaps[2] if s > k), default=total)
                if on < total and ends(text[:pos[on]]) and on not in pauses:
                    moved[on] = {"over": text[pos[k]:pos[on]].strip(), "gap_s": round(g, 3)}
                    k = on
        if (wanted[-1][0] if wanted else 0) < k < total:
            wanted.append((k, places[j], t))
    made = dict.fromkeys(pauses)  # letters before each cut made: the translation's cut it is (place, time), None a pause's
    ended = {}  # letters before a cut made at a clause's end by the grammar alone: the ending's tag
    for i, (k, place, t) in enumerate(wanted):
        k0 = max((c for c in made if c < k), default=0)
        k1 = min([c for c in pauses if c > k] + [c for c, _, _ in wanted[i + 1:i + 2]] + [total])  # the next cut
        before, why, ending = text[pos[k0]:pos[k]], None, ""
        if k in pauses:
            pass
        # An opener isn't cut off what it opens: "石川、" (Ishikawa,) off "俺はどうも落ち着かねえ。", for a cut that fell
        # in the silence before both and moved to the comma. Up to SNAP letters and a clause's mark, the speech
        # going on within OPENER_GAP_S.
        elif k - k0 <= SNAP and ends(before) == "clause" and (on := at(k, False) - at(k - 1, True)) < OPENER_GAP_S:
            why = f"opener: {k - k0} letters and a clause's mark, the speech going on {on:.2f} s later"
        # Nor a phrase in two while it is being said: a cut that found no mark to move to, the next word within
        # RUN_ON_S (by the words' own times), when the two pieces fit in a line, and the language's grammar ends no
        # clause there (ends_clause: Korean's 만나서, "meet, and…"; English's "on the monkey bars | with their…").
        elif (exact and not ends(before) and gap(k) < RUN_ON_S and at(k1 - 1, True) - at(k0, False) <= max_s
              and not (ending := ends_clause(before, text[pos[k]:]) if ends_clause else "")):
            why = (f"runs on: at no mark, the next word {gap(k):.2f} s later, the two pieces "
                   f"{at(k1 - 1, True) - at(k0, False):.2f} s together")
        if why:
            if trace.active():  # with what was measured and the limits it was held to, by the same names
                if why.startswith("opener"):
                    measured = {"letters": k - k0, "gap_s": round(on, 3)}
                    limits = {"letters": SNAP, "gap_s": OPENER_GAP_S}
                else:
                    measured = {"gap_s": round(gap(k), 3), "together_s": round(at(k1 - 1, True) - at(k0, False), 3)}
                    limits = {"gap_s": RUN_ON_S, "together_s": max_s}
                trace.note("transcribe.declined", t=_ms(at(k, False)), text=before.strip(),
                           next=text[pos[k]:pos[k1] if k1 < total else None].strip(), why=why,
                           cut={"index": place, "t": _ms(t)}, measured=measured, limits=limits)
            continue
        made[k] = (place, t)
        if ending:
            ended[k] = ending
    def lead(k) -> int:
        """Where the piece that starts at letter k starts in the text: what leads its word goes with it, from the space
        before it, as widest() cuts ('rawa atu. | "Kōinei', not 'rawa atu. "| Kōinei'; «), and with no space there
        (an unspaced script) at the letter."""
        space = [i for i in range(pos[k - 1] + 1, pos[k]) if text[i].isspace()]
        return space[-1] + 1 if space else pos[k]

    ks = sorted(made)
    parts = [[at(k0, False), at(k1 - 1, True), text[lead(k0) if k0 else 0:lead(k1) if k1 < total else None].strip(), k0]
             for k0, k1 in zip([0] + ks, ks + [total])]
    parts[0][0], parts[-1][1] = a, b

    def widest(c) -> list[tuple[list, dict | None]]:
        """A piece over max_s with no mark left to cut at, cut where the speech stops longest between two of its
        words (pauses within TIE_S of the widest: the one nearest its middle), and each half still over max_s again;
        each piece with the note of the pause it starts at (None for the first). Its length is its words', the last
        counting for WORD_S at most: a lyric's last word can run on to the music's end ("Just you.", 7.5 s)."""
        k0, k1 = c[3], c[3] + _letters(c[2])
        between = [k for k in sorted({m[0] for m in marks}) if k0 < k < k1
                   and (text[pos[k] - 1].isspace() or k in starts or ends(text[:pos[k]]))] if exact else []
        if not between or min(at(k1 - 1, True), at(k1 - 1, False) + WORD_S) - at(k0, False) <= max_s:
            return [(c, None)]
        top, middle = max(gap(k) for k in between), (c[0] + c[1]) / 2
        k = min((k for k in between if gap(k) >= top - TIE_S), key=lambda k: abs(at(k, False) - middle))
        letters = [j for j, ch in enumerate(c[2]) if re.match(r"\w", ch) and ch != "_"]
        j, before = letters[k - k0], letters[k - k0 - 1] + 1
        space = [i for i in range(before, j) if c[2][i].isspace()]  # what leads the word ("“") goes with it
        j = space[-1] + 1 if space else j
        note = {"s": round(gap(k), 3), "after": ends(text[:pos[k]]) or "word", "limit": None,
                "widest_in_s": round(c[1] - c[0], 3)}
        (first, _), *rest = widest([c[0], at(k - 1, True), c[2][:j].strip(), k0, " "])
        (second, _), *more = widest([at(k, False), c[1], c[2][j:].strip(), k, c[4]])
        return [(first, None), *rest, (second, note), *more]

    cues, cut_at, paused_at = [], [], []  # each cue, and for the trace the translation's cut and the pause it starts at
    given, whys = whys, []  # why each cue starts where it does (the trace's transcribe.boundary)
    for i, part in enumerate(parts):
        n = len(cues)
        if part[1] - part[0] <= max_s:
            split = [(part, None)]
        else:
            split = []
            for c in greedy(pieces(part[2], part[3], SENTENCE_END)):
                for p in greedy(pieces(c[2], c[3], CLAUSE_END)) if c[1] - c[0] > max_s else [c]:
                    split += widest(p)
        cues += [c for c, _ in split]
        if len(cues) > n:
            cut = made[part[3]] if i else None
            paused = part[3] if i and part[3] in pauses else None
            end = ends(text[:pos[paused]]) if paused is not None else None
            whys += ["segment" if not i else "translation" if cut else "pause"] + \
                ["pause" if note else "punctuation" for _, note in split[1:]]
            cut_at += [(*cut, moved.get(part[3]), ended.get(part[3])) if cut else None] + [None] * (len(cues) - n - 1)
            paused_at += [{"s": round(pauses[paused], 3), "after": end or "word",
                           "limit": PAUSE_S if end == "sentence" else LONG_PAUSE_S} if paused is not None else None]
            paused_at += [note for _, note in split[1:]]
    out = [(max(a, s0), min(b, max(s1, s0 + 0.2)), t) for s0, s1, t, *_ in cues]
    if given is not None:
        given += whys
    for k, ((start, _, _), why) in enumerate(zip(out, whys) if trace.active() else ()):
        # A translation boundary names the cut it was made at: its place in `cuts` as given, and its time unsnapped.
        # One at a pause (the speech's own, or a cut that fell in it) says how long the pause was measured, what the
        # speech had reached and the limit that is for; one at the widest pause of a piece too long, no limit, and
        # how long that piece was. One moved on a word to a mark (MOVE_S) names that word and the pause it left; one
        # made where the speech ran on, at no mark but at a clause's end by the grammar (ends_clause), the ending's tag
        # (Korean's: Kiwi's EC or EF) or the word the next clause opens with (English's: "and").
        cut = cut_at[k] if k < len(cut_at) else None
        paused = paused_at[k] if k < len(paused_at) else None
        trace.note("transcribe.boundary", t=_ms(start), why=why,
                   **({"cut": {"index": cut[0], "t": _ms(cut[1])}} if cut is not None else {}),
                   **({"pause": paused} if paused is not None else {}),
                   **({"moved": cut[2]} if cut is not None and cut[2] else {}),
                   **({"ending": cut[3]} if cut is not None and cut[3] else {}))
    return out


def transcript_srt(d: Path, lang, prompt=None, spend=lambda usd: None, songs=(), aligner=None, tr_language=None,
                   gloss_spend=lambda usd: None):
    """src.srt from the transcriber, for sources without subtitles in the spoken language.

    Non-silent audio and provided dialogue windows are transcribed. The translation's cues (tr.srt, any language:
    only their timing is used) also provide chunk and cue boundary hints, but their presence never bypasses
    silence detection. spend, aligner: as transcribe_section. songs: [start, end] ms where the subtitles' song lyrics
    were (ingest.song_windows, marked_songs): those that close the film (closing_songs) are left untranscribed, the
    others transcribed, and what the translation has no line for in them is a song, kept (transcript_lines).
    tr_language: the translation's language, which the transcript's sentences are glossed in to put its captions on
    the speech they translate (retime.py; gloss_spend: what that gloss costs, as it is paid); without one, they are
    left as they are."""
    en = d / "tr.srt"
    tr_cues = load_cues(en, clean_tr) if en.exists() else []
    wav = d / "src_full.wav"
    length = _seconds(wav) if wav.exists() else None
    songs = [(a / 1000, b / 1000) for a, b in songs]
    closing = closing_songs(songs, length)
    heard = [w for w in songs if w not in closing]
    if songs:
        trace.note("transcribe.song_windows", closing=[[_ms(a), _ms(b)] for a, b in closing],
                   heard=[[_ms(a), _ms(b)] for a, b in heard], length_ms=None if length is None else _ms(length),
                   limits={"closing_s": CLOSING_S})
    # A line the translation marks as sung (♪) is no dialogue's hint: its song is among `songs` (marked_songs)
    res = transcribe_section(d, lang, [c for c in tr_cues if not sung(c.raw)], prompt, spend, songs=closing,
                             aligner=aligner)
    # A translation off the audio in pieces (a broadcast's, timed with its ad breaks in) is put on it by the words it
    # shares with what was heard, before its lines support any of it or cut it (anchors.py): nothing is asked again
    from .anchors import retime_evidence
    from . import retime

    def moved_with(moved):
        """tr.srt was rewritten and the songs moved with it: what supports the transcript is asked again where its
        lines now are, and which songs close the film."""
        nonlocal tr_cues, songs, closing, heard, res
        tr_cues, songs = load_cues(en, clean_tr), moved
        closing = closing_songs(songs, length)
        heard = [w for w in songs if w not in closing]
        res = filter_silence(res, res["sound"], cue_support([c for c in tr_cues if not sung(c.raw)]), closing)
        (d / "transcript.json").write_text(json.dumps(res, ensure_ascii=False, indent=1))

    if en.exists() and (moved := retime_evidence(d, res, songs)) is not None:
        moved_with(moved)
    # Then each of its captions, still off the speech by a few seconds where it was captioned live, on the speech it
    # translates, by the gloss of the transcript's own sentences (retime.py): one more gloss, paid
    if en.exists() and tr_cues and (moved := retime.retime_evidence(d, res, lang, tr_language, songs,
                                                                     gloss_spend)) is not None:
        moved_with(moved)
    subs = pysubs2.SSAFile()
    for a, b, text in transcript_lines(res, lang, tr_cues, closing, length=length, heard=heard):
        subs.append(pysubs2.SSAEvent(start=int(a * 1000), end=int(b * 1000), text=text))
    subs.save(str(d / "src.srt"))
    print(f"  src.srt transcribed: {len(subs)} cues, ${res['cost']:.5f}", flush=True)


def _seconds(wav: Path) -> float:
    """How long an audio file is, s (ffprobe)."""
    return float(subprocess.run(["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0",
                                 str(wav)], capture_output=True, text=True, check=True).stdout)


def closing_songs(windows, length) -> list:
    """Of song `windows` ((start, end) s), those that close a film `length` s long: ending within CLOSING_S of its
    end. Without a length, all of them, as every song was left out before."""
    return [w for w in windows if length is None or length - w[1] <= CLOSING_S]


def transcript_lines(res, lang, tr_cues=(), songs=(), *, length=None, heard=()) -> list[tuple[float, float, str]]:
    """The source's lines (start, end s, text) from a transcript (transcribe_section's): each segment as
    sentence_cues cuts it at the lines of the translation (tr_cues, tr.srt's; those marked as sung and those that
    are text on the screen aside: neither is a line of dialogue starting, nor a translation of what is heard under
    it), less what nothing supports, less the film's closing song (judged_songs), the fragments joined (join_fragments), less the lines of sounds
    alone or invented Latin letters it has no line over (stray_lines), a kept song's aside. songs: (start, end) s,
    as sound_chunks. A song is a stretch the translation leaves untranslated (untranslated_songs), or the lines it
    has no line for in a window its subtitles mark as sung (`heard`, (start, end) s, transcribed). length: the film's,
    s, which tells its closing song: without it, every song is left out, as before."""
    said = [s and not sung(c.raw) for c, s in zip(tr_cues, dialogue(tr_cues))]
    spoken = [c for c, s in zip(tr_cues, said) if s]
    cuts = cue_cuts(spoken)  # not at "[music]", nor at "THE PREVIOUS DAY"
    if trace.active():  # each cut, with the translation's cue it starts (by its place in tr.srt's cues)
        places = [k for k, s in enumerate(said) if s]
        signs = [{"cue": k, "start": c.start, "end": c.end, "text": canon(c.raw)} for k, c in enumerate(tr_cues)
                 if not said[k] and spoken_tr(c.text) and not sung(c.raw)]  # the lines taken for on-screen text
        trace.note("transcribe.cuts", cuts=[{"t": _ms(t), "cue": k, "start": c.start, "end": c.end, "text": canon(c.raw)}
                                            for t, c, k in zip(cuts, spoken[1:], places[1:])],
                   **({"on_screen": signs} if signs else {}))
    lines = []  # [start, end, text, why it starts there]
    for seg in res["segments"]:  # in time order
        if not seg["text"].strip():
            continue
        if lang.hallucinations.search(seg["text"]):
            _note_dropped(seg["start"], seg["end"], seg["text"], "hallucination")
            continue
        whys = []
        # The language's plain tokenizer: the film's own words (vocab.py) are found from these lines, once they exist.
        # So a cut can still fall inside a name the dictionary splits (程|小时), where no mark or pause is nearer.
        for k, (a, b, text) in enumerate(sentence_cues(seg, res["words"], cuts=cuts, tokenize=lang.tokenize,
                                                       last=seg is res["segments"][-1], whys=whys,
                                                       spaced=getattr(lang, "joiner", "") == " ",
                                                       ends_clause=clause_ending(getattr(lang, "code", "")))):
            if not supported(a, b, res["sound"], res["subtitle_support"], songs):
                _note_dropped(a, b, text, "unsupported")
                continue
            lines.append([a, b, text, whys[k] if k < len(whys) else "segment"])
    found, whole = _songs(lines, res["words"], spoken)
    if found and whole:
        trace.note("transcribe.untranslated", songs=[[_ms(lines[i][0]), _ms(lines[j - 1][1])] for i, j in found])
    out, kept = judged_songs(lines, res["words"], spoken, found if whole else [], heard, length)
    for i, j, why in out:
        print(f"  {_clock(lines[i][0])}-{_clock(lines[j - 1][1])}: {j - i} lines no line of the translation overlaps, "
              f"left out as a song", flush=True)
        for a, b, text, _ in lines[i:j]:
            _note_dropped(a, b, text, why)
    lines = [l for k, l in enumerate(lines) if not any(i <= k < j for i, j, _ in out)]
    # A sound the chunks cut off what it opens is joined to it first: 嗯 "mm" then 走啊！ "go!" is one line, and stays.
    lines = join_fragments(lines, getattr(lang, "joiner", ""), res["words"])
    strays = stray_lines(lines, res["words"], spoken, lang) if whole else []
    # a kept song's lines are the song's: an English lyric in a Japanese song, its "yeah", are no strays
    strays = [(k, why) for k, why in strays if not any(a <= (lines[k][0] + lines[k][1]) / 2 <= b for a, b in kept)]
    for k, why in strays:
        a, b, text, _ = lines[k]
        _note_dropped(a, b, text, STRAYS[why])
    if strays:
        kinds, gone = Counter(why for _, why in strays), {k for k, _ in strays}
        print(f"  {len(strays)} lines no line of the translation overlaps, left out: {kinds['cry']} of sounds alone, "
              f"{kinds['latin']} all in Latin letters", flush=True)
        lines = [l for k, l in enumerate(lines) if k not in gone]
    return [(a, b, text) for a, b, text, _ in lines]


def _clock(t: float) -> str:
    return f"{int(t // 60)}:{t % 60:04.1f}"


def untranslated_songs(lines, words, cues) -> list[tuple[int, int]]:
    """The stretches of the transcript's `lines` ([start, end, ...] s, in order) that are songs by what the
    translation leaves out, as [first, after the last) places in `lines`: SONG_LINES or more lines in a row, over
    SONG_S to MAX_SONG_S, that no line of the translation (`cues`, its spoken ones) overlaps, with none of its lines
    starting between them. Subtitles translate the dialogue and seldom the songs; they also leave out a scene's
    background talk, so a stretch is long before it is a song, and with more than SONG_SHARE of the lines in such
    stretches the translation isn't a whole one (forced subtitles, a part of the film) and says nothing of songs.
    A stretch said faster than SONG_RATE of the film's own speech is dialogue the translation has a gap over (an ad
    break its timing keeps), and stays, noted (transcribe.unsung). A line is measured to WORD_S past its last word's start (`words`, the transcript's): its end can be the end of
    the music after it. None without a translation."""
    found, whole = _songs(lines, words, cues)
    return found if whole else []


def _songs(lines, words, cues) -> tuple[list[tuple[int, int]], bool]:
    """untranslated_songs' stretches, as it finds them before asking whether the translation is a whole one, and
    whether it is (it says so when it isn't): stray_lines is asked of a whole one only. Neither without one."""
    if not cues or not lines:
        return [], False
    said, translated = _overlaps(words, cues)
    begins = sorted(c.start for c in cues)
    runs, run = [], []
    for k, line in enumerate(lines):
        if translated(line):
            run = []
            continue
        if run and bisect_left(begins, line[0] * 1000) > bisect_left(begins, lines[run[-1]][0] * 1000):
            run = []  # a line of the translation between them, with nothing heard
        if not run:
            runs.append(run)
        run.append(k)
    found = [(r[0], r[-1] + 1) for r in runs
             if len(r) >= SONG_LINES and said(lines[r[-1]]) - lines[r[0]][0] >= SONG_S
             and lines[r[-1]][1] - lines[r[0]][0] <= MAX_SONG_S]
    if sum(j - i for i, j in found) > SONG_SHARE * len(lines):
        print(f"  {sum(j - i for i, j in found)} of the transcript's {len(lines)} lines are in long stretches the "
              "translation has no line for: it isn't a whole one, and no song or stray line is told by it", flush=True)
        return found, False
    pace = _pace([line for line in lines if translated(line)], words)
    songs = []
    for i, j in found:  # a stretch said as fast as the film's dialogue is dialogue (SONG_RATE)
        over = said(lines[j - 1]) - lines[i][0]
        rate = sum(_letters(line[2]) for line in lines[i:j]) / over
        if pace and rate > SONG_RATE * pace:
            why = (f"dialogue: {j - i} lines over {over:.0f} s that no line of the translation overlaps, said at "
                   f"{rate:.1f} letters a second, {rate / pace:.2f} of the {pace:.1f} the lines it overlaps are said at "
                   f"(a song at most {SONG_RATE:g})")
            print(f"  {_clock(lines[i][0])}-{_clock(lines[j - 1][1])}: {j - i} lines no line of the translation "
                  f"overlaps, kept: said at {rate / pace:.2f} of the film's rate, as dialogue is", flush=True)
            trace.note("transcribe.unsung", t0=_ms(lines[i][0]), t1=_ms(lines[j - 1][1]), text=lines[i][2],
                       next=lines[j - 1][2], why=why, limits={"share": SONG_RATE},
                       measured={"share": round(rate / pace, 3), "letters_per_s": round(rate, 2),
                                 "film_letters_per_s": round(pace, 2), "lines": j - i, "s": round(over, 1)})
            continue
        songs.append(apart(lines, i, j))
    return songs, True


def apart(lines, i, j) -> tuple[int, int]:
    """A song's stretch ([i, j) places in `lines`, [start, end, text, ...] s) less a first or a last line more than
    EDGE_GAP_S from the rest of it: a line said before the music, or after it, that the stretch took in because the
    translation has no line over it either. Each is noted (transcribe.apart)."""
    for k, other, gap in ((i, i + 1, lines[i + 1][0] - lines[i][1] if j - i > 1 else 0),
                          (j - 1, j - 2, lines[j - 1][0] - lines[j - 2][1] if j - i > 1 else 0)):
        if gap > EDGE_GAP_S and j - i > 1:
            trace.note("transcribe.apart", t0=_ms(lines[k][0]), t1=_ms(lines[k][1]), text=lines[k][2],
                       next=lines[other][2], why=f"not the song's: {gap:.1f} s from the rest of it (over {EDGE_GAP_S:g})",
                       measured={"gap_s": round(gap, 1)}, limits={"gap_s": EDGE_GAP_S})
            i, j = (i + 1, j) if k == i else (i, j - 1)
    return i, j


def judged_songs(lines, words, cues, found, heard=(), length=None
                 ) -> tuple[list[tuple[int, int, str]], list[tuple[float, float]]]:
    """Which songs of the transcript's `lines` ([start, end, text, ...] s, in order) go: the stretches
    untranslated_songs `found` ([first, after the last) places in `lines`), and in each window the subtitles mark as
    sung (`heard`, (start, end) s) the lines centred in it that no line of the translation (`cues`, its spoken ones)
    overlaps, a stretch and such lines that share a line taken as one song. A song that ends (where its last line is
    said, as _overlaps measures it) within CLOSING_S of the film's end (`length`, s) is its closing song and goes;
    one anywhere else is kept. Without a length every song goes, as every song did before. Each song is noted
    (transcribe.song) with what decided it. Returns the songs that go, (first, after the last, why each of its lines
    goes), and the (start, end) s of those kept."""
    if not lines or not cues:
        return [], []
    said, translated = _overlaps(words, cues)
    spans = [tuple(s) for s in found]
    for a, b in heard:
        run = []  # each run of such lines in a row, a line the translation overlaps between two runs
        for k, line in enumerate([*lines, None]):
            if line is not None and a <= (line[0] + line[1]) / 2 <= b and not translated(line):
                run.append(k)
            elif run:
                spans.append((run[0], run[-1] + 1))
                run = []
    songs = []
    for i, j in sorted(spans):
        if songs and i < songs[-1][1]:
            songs[-1][1] = max(songs[-1][1], j)
        else:
            songs.append([i, j])
    marked = lambda i, j: any(a <= (lines[k][0] + lines[k][1]) / 2 <= b for k in range(i, j) for a, b in heard)
    out, kept = [], []
    for i, j in songs:
        end, n = said(lines[j - 1]), j - i
        what = (f"{n} lines over {lines[j - 1][1] - lines[i][0]:.0f} s that no line of the translation overlaps"
                + (", where the subtitles mark a song" if marked(i, j) else ""))
        before = None if length is None else length - end
        if before is None:
            why = f"song: one of {what}, the film's length not known"
        elif before <= CLOSING_S:
            why = f"song: one of {what}, the film's closing song, said until {before:.0f} s before its end " \
                  f"(within {CLOSING_S:g})"
        else:
            why = f"kept: {what}, a song said until {before:.0f} s before the film's end (over {CLOSING_S:g})"
        trace.note("transcribe.song", t0=_ms(lines[i][0]), t1=_ms(lines[j - 1][1]), text=lines[i][2],
                   next=lines[j - 1][2], kept=why.startswith("kept"), why=why,
                   measured={"lines": n, "s": round(end - lines[i][0], 1),
                             "before_end_s": None if before is None else round(before, 1)},
                   limits={"closing_s": CLOSING_S})
        if why.startswith("kept"):
            print(f"  {_clock(lines[i][0])}-{_clock(lines[j - 1][1])}: {why}", flush=True)
            kept.append((lines[i][0], lines[j - 1][1]))
        else:
            out.append((i, j, why))
    return out, kept


def _pace(lines, words) -> float | None:
    """Letters a second the transcript's `lines` ([start, end, text, ...] s) are said at: their letters over the time
    their words take (those centred in each, as sentence_cues takes them: from the first's start, or the line's, to
    WORD_S past the last's start, or the line's end), a line without words over its own span. None for none."""
    timed = sorted(((w["start"] + w["end"]) / 2, w["start"]) for w in words)
    mids = [m for m, _ in timed]
    letters = spoken = 0.0
    for line in lines:
        heard = timed[bisect_left(mids, line[0]):bisect_left(mids, line[1])]
        took = (min(line[1], heard[-1][1] + WORD_S) - max(line[0], heard[0][1])) if heard else line[1] - line[0]
        if took > 0:
            letters, spoken = letters + _letters(line[2]), spoken + took
    return letters / spoken if spoken else None


def _overlaps(words, cues) -> tuple[Callable, Callable]:
    """For the transcript's lines ([start, end, ...] s), by its `words` and the translation's `cues` (its spoken
    ones): `said`, where a line ends by its last word (those centred in it, as sentence_cues takes them), counted to
    WORD_S past that word's start at most; and `translated`, whether a line of the translation overlaps it, starting
    before it is said to end and ending after it starts."""
    cues = sorted(cues, key=lambda c: c.start)
    begins, reach = [c.start for c in cues], []
    for c in cues:
        reach.append(max(c.end, reach[-1] if reach else 0))  # the latest end of the cues up to this one
    timed = sorted(((w["start"] + w["end"]) / 2, w["start"]) for w in words)
    mids = [m for m, _ in timed]

    def said(line) -> float:
        k = bisect_left(mids, line[1]) - 1
        return min(line[1], timed[k][1] + WORD_S) if k >= 0 and mids[k] >= line[0] else line[1]

    def translated(line) -> bool:
        k = bisect_left(begins, said(line) * 1000)  # the cues that start before it ends
        return k > 0 and reach[k - 1] > line[0] * 1000

    return said, translated


# Why stray_lines leaves out a line of each kind, as the trace's transcribe.dropped says (the debugger's rule first)
STRAYS = {"cry": "cry: sounds alone that no line of the translation overlaps",
          "latin": "latin: all in Latin letters, in a language not written in them, that no line of the translation "
                   "overlaps"}


def stray_lines(lines, words, cues, lang) -> list[tuple[int, str]]:
    """The transcript's lines ([start, end, text, ...] s, in order) that no line of the translation (`cues`, its
    spoken ones) overlaps, as untranslated_songs measures it, inside translated dialogue (from the end of its line
    before the line to the start of its line after the line is said is STRAY_GAP_S at most), and that nobody would
    subtitle: each line's place in `lines` and why, as STRAYS names it. "cry": sounds a voice makes alone (lang.cry:
    嗯 "mm", 啊！ "ah!"), but not one that asks (啊？ "what?", ending in a question mark), which is a reply. "latin": all
    in Latin letters, in a language whose script is another, which the transcriber invents ("Yes.", "I'm not afraid
    to die."), where the translation's own letters are mostly not Latin either. A translation skips such sounds, and
    one in another script translates an English word said in the language, or the word is part of a line with the
    language's own letters ("OK，走啦。"); but English subtitles leave English said in the film without a line
    ("Sorry.", "Thank you." in a Hong Kong film), so with a translation in Latin letters such a line stays:
    Chainsmoker Cat S01E01's "No." over a breath, against its English, is one. The translation is judged by its lines,
    which are here whoever runs this (the job's `trLanguage` can be "und", and the section runner knows none). Far
    from any line of the translation, it says nothing of what it leaves out: a part of the film it doesn't translate,
    or a forced track; and transcript_lines asks only of a whole translation (untranslated_songs), since a sparse track
    can have its lines within STRAY_GAP_S of each other.

    In Another World's transcript of the whole film (Cantonese, 2026-11-24, against the Chinese translation), 104 of
    its 1,251 lines go: 101 sounds alone, 80 of them shown for 0.02 s, and 3 all in Latin letters ("Yes." 5 s, "I'm
    not afraid to die.", "Oh, oh, oh"); 12 more sounds alone are far from any line of the translation and 2 are calls
    (哎！ "hey!", 嘿。 "hey."). The human Cantonese subtitles have a line with words over 8 of the 101: 4 the
    transcript has in the line beside, and 4 it has nowhere, a sound (啊！ "ah!", 嗯。 "mm.") written where the words
    were missed. "Okay.", 0.18 s, stays: the end of the line before's translation overlaps it by 0.12 s. No other
    saved transcript loses a line all in Latin letters: "Oh." in Another World's first 30 minutes and "No." stay, their
    translations English; in all of them, those with a line of the translation over them ("OK", "HA3", "APP", "But.",
    an English lyric) stay too. A line the rule leaves out keeps
    its words in transcript.json, as a song's do; on the film no kept line's word times changed."""
    if not cues or not lines:
        return []
    said, translated = _overlaps(words, cues)
    ends, starts = sorted(c.end / 1000 for c in cues), sorted(c.start / 1000 for c in cues)

    def inside(line) -> bool:  # the gap between the translation's lines either side of it is STRAY_GAP_S at most
        k, j = bisect_right(ends, line[0]), bisect_left(starts, said(line))
        return k > 0 and j < len(starts) and starts[j] - ends[k - 1] <= STRAY_GAP_S

    cry = getattr(lang, "cry", None)
    other = REGISTRY.get(getattr(lang, "code", ""), {}).get("script", "Latn") != "Latn" and not _latin_letters(cues)
    out = []
    for k, line in enumerate(lines):
        if translated(line) or not inside(line):
            continue
        if cry is not None and cry(line[2]) and not re.search(r"[?？]\W*$", line[2]):  # 啊？ "what?" is a reply
            out.append((k, "cry"))
        elif other and _latin(line[2]):
            out.append((k, "latin"))
    return out


def _latin_letters(cues) -> bool:
    """Whether most of the letters of `cues`' lines are Latin (full-width ones too)."""
    return mostly((cue.text for cue in cues), "LATIN")


def _latin(text: str) -> bool:
    """Whether `text` has letters and all of them are Latin, full-width ones too (ＯＫ)."""
    letters = [c for c in unicodedata.normalize("NFKC", text) if unicodedata.category(c)[0] == "L"]
    return bool(letters) and all(unicodedata.name(c, "").startswith("LATIN") for c in letters)


def join_fragments(lines, joiner="", words=()) -> list[list]:
    """The transcript's lines ([start, end, text, why it starts there], in order) with each fragment joined to the
    line it runs into: a line shorter than FRAGMENT_S that ends at no mark (mid-sentence, or mid-word: "泳い", then
    "よ。"), or at a clause's when it is an opener of up to SNAP letters ("ま、": a longer one is a clause the
    transcriber ended itself, "単体では無害だけど、", a line of its own in the Japanese subtitles), when the next
    starts within JOIN_GAP_S of its end at the transcriber's own boundary ("segment": the audio is sent in chunks,
    and a chunk's end can cut an utterance), its first word follows the fragment's last within FRAGMENT_GAP_S
    (OPENER_GAP_S when the fragment is a single letter, as a filler is, or an opener: segments touch at a chunk's end
    whatever the pause between their words) and both fit in MAX_CUE_S. A boundary made on purpose stays (a line of
    the translation starts there, the speech paused, or a long segment was split at a sentence's end), and so does
    a short line that ends its sentence ("了解。"), whatever follows, and one the transcriber ended with a dash
    (BROKEN_OFF: "啊，爸，我-", "Ah, Dad, I—", before another speaker).
    A line is as long as its words take, from its first one's start to its last one's end (`words`, the transcript's:
    those centred in it, as sentence_cues takes them), as it will be shown (frames.by_words): its segment can start
    before them and run on to the chunk's end. Without words in either line, the pause is the segments' gap.
    Each fragment the chunks cut is noted, as transcribe.joined or transcribe.unjoined, with the pause it was decided on.
    joiner: between the two texts (lang.joiner: nothing in Japanese, a space in English)."""
    timed = sorted(((w["start"] + w["end"]) / 2, w["start"], w["end"]) for w in words if _letters(w["word"]))
    mids = [m for m, _, _ in timed]

    def said(line) -> list:
        return timed[bisect_left(mids, line[0]):bisect_left(mids, line[1])]

    def spoken(line) -> float:
        heard = said(line)
        return min(line[1], max(e for _, _, e in heard)) - max(line[0], heard[0][1]) if heard else line[1] - line[0]

    def pause(prev, line) -> float:  # from the fragment's last word's end to the next line's first word's start
        before, after = said(prev), said(line)
        return after[0][1] - max(e for _, _, e in before) if before and after else line[0] - prev[1]

    out = []
    for line in lines:
        prev = out[-1] if out else None
        end = ends(prev[2]) if prev else "sentence"
        opener = prev is not None and (end == "clause" and _letters(prev[2]) <= SNAP or not end and _letters(prev[2]) == 1)
        if (line[3] == "segment" and (not end or opener) and (length := spoken(prev)) < FRAGMENT_S
                and (gap := line[0] - prev[1]) <= JOIN_GAP_S and line[1] - prev[0] <= MAX_CUE_S):
            heard, limit = pause(prev, line), OPENER_GAP_S if opener else FRAGMENT_GAP_S
            broken = any(ch in BROKEN_OFF for ch in re.search(r"[\W_]*$", prev[2]).group())
            what = (f"{'an opener' if opener else 'a fragment'}: {length:.2f} s, ends "
                    f"{'broken off' if broken else 'at a clause' if end else 'mid-sentence'}")
            if heard <= limit and not broken:
                trace.note("transcribe.joined", t=_ms(line[0]), to=_ms(prev[0]), text=prev[2], next=line[2],
                           why=f"{what}, the next word {heard:.2f} s on (at most {limit:g}), its segment {gap:.2f} s")
                prev[1:3] = [line[1], prev[2] + joiner + line[2]]
                continue
            trace.note("transcribe.unjoined", t0=_ms(prev[0]), t1=_ms(line[0]), text=prev[2], next=line[2],
                       why=f"{what}: a line the transcriber broke off" if broken else
                           f"{what}, the next word {heard:.2f} s on, over {limit:g}, though its segment is {gap:.2f} s",
                       pause_s=round(heard, 2), limit_s=limit, segments_s=round(gap, 2))
        out.append(list(line))
    return out


def compare(d: Path, lang, aligned_name="src_aligned.json"):
    """How much of each cue the transcriber actually heard.

    The subtitle cue times are offset from the audio (by up to ~1.5 s), so instead of windowing
    by cue time the full transcript is sequence-aligned to the concatenated subtitle text (as lang.compare_key, e.g. kana), and each cue
    gets the fraction of its characters that were matched.
    """
    wh = json.loads((d / "transcript.json").read_text())
    cues = json.loads((d / aligned_name).read_text())["cues"]
    heard = lang.compare_key("".join(s["text"] for s in wh["segments"]))
    subs = [lang.compare_key(c["text"]) for c in cues]
    owner = [i for i, s in enumerate(subs) for _ in s]
    matched = [0] * len(cues)
    for m in difflib.SequenceMatcher(None, "".join(subs), heard, autojunk=False).get_matching_blocks():
        for k in range(m.a, m.a + m.size):
            matched[owner[k]] += 1
    report = []
    for c, s, n in zip(cues, subs, matched):
        conf = [w["score"] for w in c["words"] if w["score"] is not None]
        report.append({"start": c["start"], "sub": c["text"], "heard_frac": round(n / max(1, len(s)), 2),
                       "align_conf": round(float(np.mean(conf)), 3) if conf else None})
    confs = [r["align_conf"] for r in report if r["align_conf"] is not None]
    summary = {"cues": len(report),
               "heard_frac": round(sum(matched) / max(1, sum(map(len, subs))), 3),
               "cues_mostly_unheard": sum(r["heard_frac"] < 0.6 for r in report),
               "mean_align_conf": round(float(np.mean(confs)), 3) if confs else None,
               "low_conf_cues": sum(c < 0.15 for c in confs)}
    return summary, report


def runner_aligner(lang, local: bool):
    """The aligner the section runner (python -m learnsubs: its extract and transcribe stages) gives transcribe_section
    for `lang`: where the aligner times the language's words (Lang.times "aligner"), with --local, the model on this
    machine's CPU, as source_timing.main aligns supplied subtitles; else None (the CTC app's, made only when needed)."""
    if getattr(lang, "times", None) != "aligner" or not local:
        return None
    from .align import make_aligner
    return make_aligner(lang, remote=False)


def main():
    cfg = load_config()
    names = [a for a in sys.argv[1:] if not a.startswith("--")]
    for sec in cfg["sections"]:
        if not names or sec["name"] in names:
            d, lang = WORK / sec["name"], section_lang(cfg, sec["name"])
            film = source(cfg, sec)
            provided = next(((d / f"{side}.srt", clean) for side, clean in (("tr", clean_tr), ("src", lang.clean))
                             if sub_file(film, side) is not None), None)
            cues = load_cues(*provided) if provided else []
            res = transcribe_section(d, lang, cues, aligner=runner_aligner(lang, "--local" in sys.argv))
            print(sec["name"], f"transcribed {res['audio']}, cost ${res['cost']:.5f}")
            if (d / "src_aligned.json").exists():
                summary, report = compare(d, lang)
                (d / "compare.json").write_text(
                    json.dumps({"summary": summary, "cues": report}, ensure_ascii=False, indent=1))
                print("  compare", summary)


if __name__ == "__main__":
    main()
