# Chinese pipeline fixes: design

## Why

A real Chinese test case (official Bilibili international subtitles for Link Click S01E01, both a human-made simplified and a
separate human-made traditional track; `work/linkclick-subs/`) and three live prod jobs showed eight problems
(`work/chinese-pipeline/report.md`). The code-level analysis behind this spec, with file:line references and the real strings
to test with, is `work/chinese-pipeline/fix-design.txt`: implementers read it; its numbered sections match the fixes below.

## The eight fixes

1. **U+FEFF drops words (any language).** `timings.py:69` compares a rebuilt word against the unstripped surface, and FEFF is
   in `text._STRIP` but is not `\s`, so a word carrying one gets no runs and the player drops it. A dropped external file keeps
   a BOM on nearly every line (407 of 451 cues lost a word), MKV-embedded tracks lose few because the browser strips one BOM
   per block. Fix: strip U+FEFF (only; ZWNJ, ZWJ and ZWSP are real text in Persian, Hindi, Thai, Khmer, Lao) in `serve.as_srt`
   right after `SSAFile.from_string`, and make the check at `timings.py:69` ignore the `_STRIP` characters. `text.canon` and
   `load_cues` do NOT change (they feed layer checksums and the web copy of canon).
2. **A subtitle track that is far out of sync goes through silently** (a 35 s late file produced a "ready" learnsub, every
   word 35 s wrong). Fix: (a) a coarse sync, new torch-free `learnsubs/sync.py` (speech-energy vs subtitle on/off
   cross-correlation, +-90 s, applied only when the lag is at least 2.5 s with peak z >= 5 and z - z(0) >= 3, so that
   already-synced tracks stay untouched and bit-identical to today; the drift and step fit added later did not, at first,
   for synced tracks with a long stretch without lines: see "Drift and steps"), run in `serve.run` right after the audio is
   decoded and before gloss; it REWRITES `src.srt` onto the audio's timeline, then `tr.srt` onto the corrected source's (its
   line starts against the source's, with a higher bar, z >= 6: a translation can follow the speech too loosely to be found
   on the audio), or onto the audio's when there is no source (a transcribed job). Not an offset carried into
   `align_section`, because pairing and additions assume a shared timeline; (b) a gate after alignment and before
   pairing/influence: fail the job with an English `ValueError` (the pipeline's existing mechanism; no site message, so no
   77-language text) when at least 20 cues were used, `within_0.3s < 0.25` and mean character probability `< 0.30` (garbage
   0.16-0.22 / 0.17-0.18; the worst legitimate case measured, an English dub against mismatching English subtitles, is 0.242
   / 0.32 and passes because both conditions are required).
3. **Traditional Chinese segments and reads wrongly** (jieba and pypinyin are simplified: 著 always zhù, 還債 háizhài, 乾淨
   qiánjìng; only 302 of 451 cues segmented like the simplified text). Fix: in `zh.py`, analyse a same-length simplified copy
   (OpenCC `t2s`, plus full-width digits/Latin folded, plus a rule that reads 著 as 着 outside a short list of zhù words) and
   map words back by position; surfaces stay as written. No script detection (t2s is the identity on simplified text).
   New dependency `opencc-python-reimplemented==0.1.7` (Apache-2.0, pure Python, 1.2 MB).
4. **Traditional entries are drawn with simplified-Chinese glyphs** (`lang="zh"`, Noto Sans CJK SC). Fix: derive the script in
   the browser from the layer's words (a small committed table of simplified/traditional pairs; traditional if at least 5
   hits and 4x the simplified hits, and the reverse), then use `lang="zh-Hant"` and Noto Sans CJK TC. Nothing is stored: no
   format change.
5. **A simplified + traditional pair of tracks gives no default** (the form preselects paid transcription), and tags like
   简中/繁中/CHS/CHT/zh-yue are not recognised. Fix: for a pair, preselect the simplified track; map those names/tags.
6. **Song lyrics and a mid-line speaker dash survive `zh.clean`** (51 lyric lines glossed and charged as dialogue). Fix, Chinese
   only: drop lines wrapped in music notes; strip a dash that follows whitespace mid-line.
7. **Numbers are read wrongly** (2023年 as èrqiānlíng…, 10% as shí, full-width digits split per digit). Fix in `zh.py`: years
   digit by digit, percent as 百分之…, full-width folded (by fix 3's helper).
8. **Smaller:** traditional forms in the hallucination filter; invisible format characters count as zero columns in
   `width.py` and `width.ts` (explicit list, not every Cf character); tests for all of the above.

## Decisions taken (veto at review)

- The `opencc-python-reimplemented` dependency (pyproject, uv.lock, `serve.PACKAGES`, the offline-test package list in `deploy`).
- A job the gate rejects shows the English pipeline error, and has spent its gloss and alignment (about $0.005); influence, 90%
  of the cost, is not run.
- After a coarse shift the archived source's cue times are the audio's (a better value, same format).
- Simplified is preselected for a simplified/traditional pair (a browser-locale preference would change the /get default by
  locale: not done).
- Traditional entries are drawn with traditional-Chinese glyphs.
- Lyric lines are dropped for Chinese only (changing English/Japanese SDH, where the lyrics are what is sung, is a separate decision).
- Out of scope: reading 2 as 两 before a measure word (optional in the analysis), labelling versions by track name (needs a
  schema field and a message in 77 languages), changing which version an entry opens on, applying the coarse sync to the local
  `align.main` path.

## Format and compatibility

None of the fixes changes the sealed layer format, `formatVersion`, the Convex schema, the browser-to-pipeline contract or the
shape of `languages.json` (only more `names` entries). Known side effect of fix 6: adding a translation to an EXISTING entry
whose source contains music-note lyric cues will fail the rebuild check; acceptable in the pre-economic phase.

Known limits of fix 3: a cue counts as traditional only when OpenCC `t2s` changes it, so a cue whose only traditional
character is 著 (默念著) keeps the simplified reading zhù, and a simplified cue holding a character `t2s` changes (乾, 後,
於, 麽…) gets the 著 rule as if traditional: such characters alone are in about one simplified cue in a thousand, and
with a 著 in the same cue, a few per million. In traditional text the zhù list leaves out
compounds that dialogue mostly means as verb + 著, so the formal 他著有三本書, 他的新著, 三人合著, 著書, 著作 (but
not 著作權), 論著, 編著, 譯著 and 著錄 read zhe; the set phrases 著書立說 and 見微知著 are kept as zhù exceptions to the 著書
and 知著 rule. 著名 and 顯著 still catch a few verb + 著 lines (叫著名字, 明顯著急). `t2s` also
rewrites a few characters that simplified text uses, so rare names read wrong (乾清宫, 萧乾 as gàn, 沈默 as chén);
OpenCC's phrases protect the common ones (乾隆, 哪吒, 沈阳).

Known limits of fix 6: a lyric that spans two lines (a note only where it opens and where it closes) is kept as
dialogue, ♬ and 𝅘𝅥𝅮 are not taken for music notes, and in a cue that mixes a lyric line with dialogue a dialogue word can
be placed partly on the lyric's characters (the display is still correct). A minus at the very start of a line (-5度)
is taken for a speaker dash; inside a line a dash before a digit (气温 -5度) or between two numbers (2 - 3) is kept.

Known limits of fix 7: a four-digit number from 1000 to 2999 before 年 is read as a year even when it counts years
(1000年前, 他坐了1000年的牢, 1500年来, 2000年左右); two-digit years (98年) stay numbers; and in a range (2023-2024年) only
the second year is read digit by digit.

## Validation

- Offline: new `tests/test_sync.py` and cases in the existing Python and web specs, using the real strings from the kit.
- Before shipping fix 2: run the coarse sync over the held-out and test-kit sections (`work/ctc-handler/heldout`,
  `work/chinese-pipeline`), expecting no shift applied to any already-synced track.
- After deploy (the user's call): re-run prod job E (the raw +35 s track) and expect it to be corrected, not silent.

## Drift and steps (added at the user's request, after Task 2)

The coarse sync of fix 2 assumed one constant lag. Measured on real tracks with synthetic transforms of the timing (`work/chinese-pipeline/drift/drift-design.txt`): frame-rate mismatches (25/23.976, 25/24) were never corrected (94% of cues more than 1 s off), 0.35 s/min drift left 75% off, steps of 8 or 90 s mid-file left about 40% off, and on the full Ghost in the Shell S01E01 the plain RMS activity does not follow speech (synced z 2.4) so the sync found nothing at all. Design (Tasks 10-13 of the plan): a speech-band contrast feature; a search over seven standard frame-rate ratios; windowed lag estimation (240 s windows, 60 s hop) fitted to lines (Theil-Sen), merged when collinear; per-cue assignment by dynamic programming; a `TimeMap` of segments applied by `sync_srt` (still an SRT on the audio's timeline, no format change) and, in `serve.run`, to the moved side's song windows (each part of a window by its own segment); the translation synced against the corrected source's cue-onset mask, where chance peaks run higher, so with higher bars (z 6.0 for one lag, 7.0 and a gain of 4.0 over one lag for a frame-rate ratio, 7.0 per window). The job log says what moved, e.g. `src: subtitles off the audio (x25/23.976, +12.0 s), moved (confidence 7.6)` or `tr: subtitles off the source in 2 parts (+0.1 s to 11:20, +90.1 s after; 3 lines dropped), moved`. Synced tracks keep the identity map and untouched files (0 false moves in 147 unrelated and 36 synced trials). Real synced tracks with 4-15 minutes of their lines removed (as in an action scene or a montage) were moved at first (9 of 216 and 39 of 480 probes, 5 of 244 in a third set): a window inside the stretch sees only lines 70-100 s away and peaks there by chance at z 6-12, and two such windows made a line that a few cues near the stretch went to. The coverage floor (`MIN_COVER`: a window counts only where the cues cover its span at least a third as densely as the whole file) brought that to 0 of 940 (audio path; the onset path moved none before or after), with the variants and validation above unchanged. Known limits: steps within about 2 minutes of either end are not split; promo lines inside an inserted stretch may survive, and in a transcribed job a song window inside a stretch of extra subtitle time is mapped onto real audio, which then goes untranscribed; 13-25 real cues around a 90 s removal/insertion boundary are lost; below about 8 minutes of audio only the global fit applies.
