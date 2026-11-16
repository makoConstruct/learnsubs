# Compatible-copy validation, 2026-10-18

Compatible-copy reuse is **enabled** (`AUTOMATIC_REUSE_VALIDATED = true`) following the supplied real-media tests
and the user's acceptance of ~124 ms timing granularity. It requires a configured `LIBRARY_KEY_SECRET` and registered
reference audio. These measurements do not establish that sampled audio detects every edit across arbitrary editions.
The original file remains usable and nonmatching copies can create their own version.

## Implementation and measurements

- `rusty-chromaprint-wasm` is pinned to 0.1.5. Its incremental `Fingerprinter` API runs in a disposable worker with
  Mediabunny audio decoding. A small explicit WASM loader is needed for Vite's worker build.
- Six 30-second windows distributed through a Japanese-dialogue episode at 90, 300, 500, 700, 950 and 1200 seconds
  produced 221 uint32 hashes each: 5,304 raw bytes total. No original media is checked into the repository.
- The WASM heap stayed at 3,014,656 bytes over 30 repeated windows; fingerprinting took about 10 ms/window on the
  local machine, excluding decode time. PCM memory is bounded by decoder samples, not feature duration.
- A generated MP4 fixture verifies the real worker in Chromium, repeated deterministic results, progress, cancellation,
  and no upload requests. Production Vite build verifies WASM bundling. Browser codec support can still vary.
- Stream-boundary tests use generated media with separate video and audio lengths, including multiple audio tracks.
  Profiles compare each selected stream's first timestamp and end independently.

For each hash pair, error is the number of differing bits out of 32, averaged over a window. Measurements below used
real Japanese dialogue, an English dub from the same release, unrelated dialogue, silence, and controlled transformations:

| Fixture / transformation | Observed evidence |
| --- | --- |
| Fresh 24 kbps Opus roundtrip | Zero-lag mean error 0.529–1.190 bits |
| 50 ms offset | 2.136–2.362 bits; below the provisional 2.5 threshold |
| 100 ms offset | 3.977–4.235 bits; best offset about 123.81 ms |
| ±250 ms offset | About 8.1–8.58 bits; best offset about 247.6 ms |
| English dub | About 9.7–14.7 bits, but shared music can match locally |
| Silence | Perfect self-match, only one unique hash; must be rejected as evidence |
| Global 1.001 speed | Growing offsets across the film |
| Window-local 1.001 speed | Can be indistinguishable at this fingerprint cadence |
| Bare AAC/MP3 encodes | Codec delay causes 2.6–3.2-bit errors or a one-bin shift in some samples |

The provisional matcher requires at least three distinctive distributed windows, matching language, each stream
start/end within 250 ms, and low error in every window. The updated matcher accepts a constant unique best lag
across every window, searching ±40 steps (±4.952 s). It compares the same interior at every lag, excluding 40 hashes
at each end and requiring at least 120 comparisons. Tied best lags and insufficient overlap are unverified;
changing lags are incompatible. A later candidate needs a negative player offset:
`subtitleTime = mediaTime - lag * 1365 / 11025`. No speed or edit correction is attempted.
The agreed timing granularity is approximately 123.81 ms; finer alignment is not required for this version.
Edits between sampled windows remain unobserved.

Two pre-existing browser-extracted Opus samples had a consistent roughly 990 ms offset from their source MKV.
Their extraction origin was not established, so they were excluded as positive matching examples. Do not use
an output merely because it has the same nominal duration as its source.

## Additional validation opportunities

Expand to multiple independent Japanese and French films/episodes, remuxes and container-compensated codec
re-encodes, reordered audio tracks, wrong dubs, commentary, cuts, same-duration edits, offsets, drift and local speed
changes. Use the agreed ~124 ms timing tolerance, measure false acceptance at that bound, and test every
supported browser decoder. Sampling alone cannot
certify all unseen edits; ambiguous evidence must continue to return `unverified`.

Convex integration tests exercise missing-configuration behavior, failed registration cleanup, original-key verification,
private/public projections, candidate-key wrapping and selected-track persistence using the actual enabled path.
Those synthetic tests establish data-flow correctness, not production media-match precision.

Creation browser tests mount the actual route with provider/codec boundaries stubbed: confirmation is required,
unmounting during reference extraction sends authenticated cancellation, and an unsupported reference codec still
allows exact-file creation. Backend tests verify cancellation and expiry delete keys, fingerprints and uploaded inputs,
while leaving started jobs alone.

## Real-file constant-offset validation

On 2026-10-18 the actual Chromium worker and matcher were run against the supplied *Chainsmoker Cat* S01E01
triplet. Each candidate used the JPN release's six 30-second windows. No media upload requests occurred.

| Candidate against the H.264 JPN release | Result |
| --- | --- |
| H.265 SUBFRENCH, Japanese track 1 (default) | Compatible, player correction +0.1238095238 s |
| H.265 SUBFRENCH, Japanese track 2 | Compatible, correction 0 s |
| H.264 DUAL, Japanese track | Incompatible: stream ends approximately 12 s later, despite identical sampled hashes |
| H.264 DUAL, English track | Incompatible: spoken language differs |

The H.265 second Japanese track and DUAL Japanese track contain the JPN source's full encoded audio packet sequence
as a prefix, followed by extra packets. The H.265 default track contains different encoded audio. This positive shifted
case establishes the intended behavior on a real re-encoded track, not general false-acceptance rates.

After 200 warm-up comparisons, 5,000 iterations on the matching second Japanese track averaged **0.0832 ms** for the
previous ±8-step matcher and **0.1693 ms** for the expanded ±40-step matcher, including evidence validation. The new
matcher performs 81 × 141 × 6 = 68,526 hash comparisons for six 221-hash windows. Fingerprint generation including
decoding took **0.423–0.570 s per track**. These are local Chromium measurements, not performance guarantees.

Offsets are stored with the accepted file/track mapping and default to zero for legacy records. Playback applies
them to subtitle display, word highlighting, navigation and looping; switching tracks removes the previous track's
correction. Downloaded timings and co-watch metadata retain the active correction, including manual adjustment,
without rewriting canonical timestamps. Browser regression tests exercise this entire route and real player with
generated media and stubbed server boundaries. Unit tests cover both ±40-step boundaries, inconsistent/tied lags,
insufficient overlap, persistence and legacy data. Reuse still requires the library key and registered reference evidence.

## Matcher on dual-audio pairs (2026-11-01)

`web/e2e/match-real-media.spec.ts`, real files in Chrome, nothing uploaded. Scores are mean differing bits per hash at the
best lag, limit 2.5, and every one of the windows must pass at one shared lag. Two tracks of a dual-audio film are treated
as one language, since the fingerprint ignores the tag.

| Pair | Result | Scores across six windows |
| --- | --- | --- |
| Chainsmoker Cat JPN, against SUBFRENCH track 1 (re-encode) | Compatible, +0.124 s | 1.14, 1.42, 1.43, 1.80, 1.72, 1.39 |
| Chainsmoker Cat JPN, against SUBFRENCH track 2 | Compatible, 0 s | 0.00, 0.05, 0.00, 0.09, 0.01, 0.00 |
| Student Council, against its REPACK | Compatible, 0 s | all 0.00 |
| Chainsmoker Cat DUAL, Japanese against English | Incompatible | 0.45, 13.81, 14.41, 10.57, 10.89, 0.31 |
| SUBFRENCH track 1, against DUAL English | Incompatible | 1.06, 12.37, 14.71, 13.94, 12.91, 1.43 |
| Clannad, Japanese against English | Incompatible | 8.98, 13.53, 13.59, 14.53, 14.17, 11.36 |
| Link Click, English against Japanese | Incompatible | 8.75, 10.03, 13.21, 4.59, 7.33, 14.74 |
| Link Click, Chinese against Japanese | Incompatible | 7.76, 9.01, 13.32, 4.09, 7.07, 0.18 |
| Link Click, English against Chinese | Incompatible | 7.79, 10.18, 12.13, 4.44, 7.06, 14.77 |

True copies stayed at or under 1.80 and windows with different dialogue at or over 4.09, so the limit sits in the gap.
Shared opening and ending music matches closely (0.18 to 1.43), so rejection rests on windows with dialogue, and on every
window having to pass. A film whose six windows all fall on shared music or silence would not be told apart, though
near-silent windows come out `unverified`. Four dual-audio films and one re-encode are few samples.

Not measured: a commentary track, as none was to hand, and Ghost in the Shell's E-AC3 tracks, where the page failed
twice loading a module before any result.

## Provider title romanizations

Native titles can carry optional `romanizations` in work metadata and portable `media.titles`.
Each reading records its language and Wikidata provenance: either a romanization `property` or
an `aliasLanguage` explicitly selected by an administrator. A `scheme` is present only when the
provider property identifies one. Existing files without readings remain valid; malformed optional
readings are dropped without rejecting the underlying identity or subtitle data.

Title-level Wikidata qualifiers supply readings automatically, preserving provider spelling,
capitalization, diacritics and spacing. P1721 is Hanyu Pinyin for Mandarin (`cmn`), including when
the provider labels the source title generically `zh`; it is not applied to Cantonese (`yue`).
Provider Pinyin is not claimed to satisfy GB/T 16159-2012. Other mapped qualifiers include
Hepburn, Korean systems, ISO 9, ISO 15919, ALA-LC, Wylie, THL, IAST, Thai and Georgian
romanization, plus generic Latin-script transliteration.

An administrator may select a Latin-script provider alias as a title reading in Archive identity.
This requires an explicit choice because aliases can also be translations. It cannot introduce
arbitrary text. The choice survives refresh only for the same QID, native title and language while
the alias remains in the provider data. Clearing it restores the designated provider reading.
No generated readings are published or generation service introduced by this change.

Archive browse and creation suggestions search romanizations without accents; automatic identity
ranking retains its original exact-title rules. The normal broker is reused, with a versioned lookup
key to refresh normalized snapshots; cached raw entities already retain the required qualifiers.

Behavioral tests cover provider title association, Japanese/Mandarin/Korean/Russian examples,
Cantonese exclusion, portable backup roundtrips, accent-insensitive search, unchanged auto-matching,
admin authorization and alias validation, refresh persistence, and native/romanized/translated
rendering in the archive and creation picker. Browser tests for player/co-watch/peer-relay/transport
also require a running application server and `PLAYWRIGHT_TEST_BASE_URL`; invoking the entire
suite without that setup produced 46 setup failures, 49 passes and 3 optional skips.

Final feature validation: 319 unit tests, 19 library/entry/creation browser tests, Svelte/TypeScript
checks, Convex type checking and production build passed. Code review found and verified a fix for
modifier letters such as `ʼ` and `ʿ`, which must be preserved in legitimate provider readings.

## Creation selection clarity

Wikidata lookup now runs only from Search Wikidata or a non-composing Enter keypress. Local
archive suggestions still update with the title input. Search progress/completion and retry are
explicit, and choosing an existing work highlights it, states that the archive identity is in use,
and hides the unverified fallback. Change selection restores the choice of matching or continuing
without a match. Pending provider responses cannot replace a subsequent archive/manual choice.

Creation now reuses the player's English subtitle ranking. The local Apothecary S01E02 file has
track 4 `Signs & Songs` (default, not forced) followed by track 5 `Dialogue`; the actual MKV parser
and shared chooser select track 5. Browser regressions reproduce that order and verify manual
subtitle selection survives identity edits. Additional cases cover explicit search, selected series
and episode changes, stale responses, retry and Japanese IME composition.

Final checks for this correction: 319 unit tests, 25 affected browser tests, Svelte/TypeScript and
Convex checks, and the production build passed. Review verified the IME Enter guard and request
invalidation behavior.

### Screen-only metadata search and optional language filter (2026-10-19)

- Reproduced the jmzbook screenshot: the previous allow-by-default classifier exposed light-novel volumes as unknown screen types.
- Lookup now requires positive video ancestry. Film, series and other video are supported through creation, archive browsing, job snapshots and portable metadata; music videos and video albums retain the other classification. Season groupings remain represented by a series plus season/episode numbers.
- Title search uses the broker for Wikidata CirrusSearch `inlabel`, across all label/alias languages by default. An optional modal restricts title language only when applied. Lookup cache version 3 avoids reusing old normalization; cached unknown results are also suppressed.
- Creation defaults to TV/anime. Provider selections set the type. Runtime ranks candidates, but automatic series matching requires a provider qualifier that identifies an episode duration; unscoped or aggregate series runtimes do not independently verify a match.
- Regression tests were observed failing for unknown/non-video classification, other identity persistence, modal/default behavior and aggregate runtimes before the fixes.
- Final checks: 329 unit tests, 27 affected browser tests, Svelte and TypeScript checks (including Convex), and production build passed. Independent code review completed.
- Live upstream check for `apothecary diaries`, using the production resolver's 30-hit limit and bounded ancestry traversal, returned only Q116787865 (The Apothecary Diaries anime series). No learnsub was created or media uploaded.
- Search syntax reference: https://www.mediawiki.org/wiki/Help:Extension:WikibaseCirrusSearch#inlabel/incaption
