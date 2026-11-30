# The Learnsubs Archive (web)

SvelteKit 3 single-page app (static files, `build/`) with Convex as the backend and Cloudflare R2 for files.

```
npm install
npx convex dev        # keep running: pushes convex/ and writes PUBLIC_CONVEX_URL to .env.local
npm run dev
npm test              # the renderer port against render.py's output, and the fingerprint
```

- `src/lib/render/`: `plan.ts` is a port of `learnsubs/render.py`'s timing and layout. `Subtitles.svelte` draws it over
  the video every frame, so theme changes apply instantly. The theme defaults are `../themes/default.json`.
  After changing `render.py`, regenerate `fixtures/B_kaworu.ref.{json,ass}` (`learnsubs.render.reference`, from the repo
  root: `uv run python -c 'from learnsubs.render import reference; reference("web/src/lib/render/fixtures/B_kaworu.learnsub.json",
  "web/src/lib/render/fixtures")'`) and run the tests. Lines wrap by display width (`width.ts`, CJK two columns).
- `src/lib/render/timings.ts`: builds what the player draws from a learnsub (`learnsubs/timings.py`), which the loader
  assembles from an entry's layers (`src/lib/learnsub/`), using the text it carries. `src/lib/subs/parse.ts` reads the
  SRT, WebVTT and ASS a viewer gives a new job, or a video embeds, into the same canonical text as pysubs2.
- `src/lib/i18n/`: the site's words. `t('area.key', params)` in components; English in `messages/en/<area>.json`
  (ICU MessageFormat subset, `format.ts`); `catalogue.spec.ts` fails on a key used but not written, written but not
  used, or written twice. The other catalogues are brought up to date in batches (CLAUDE.md, "Translating the site"), and
  `node --import tsx scripts/check-catalogue.ts` must report 0 problems for each; `scripts/catalogue.spec.ts` runs
  the same check in `npm test`. A catalogue is named for its language (`de.json`), or for a script of it where the
  registry gives one (`catalogues` in `languages.json`: `zh-Hant.json`, loaded for a reader of traditional Chinese);
  `i18n.catalogue` is the one loaded, and `i18n.tag` the tag the page is in, which `displayLocales()` gives `Intl`. Server
  errors a person sees: `userError('area.code')` (`convex/errors.ts`), English in `error.area.code`. An error nobody
  can act on has a code and no message: `fault('area.code')` on the server, `new Fault('area.code')` in the browser
  (`src/lib/fault.ts`); `errorText` shows the general sentence with the code after it. E2E tests of
  behaviour that set another viewer language use `e2e/english-ui.ts`; `e2e/rtl.spec.ts` and
  `e2e/traditional-site.spec.ts` read real catalogues.
- `src/lib/fingerprint.ts`: identifies a video file from its size and 16 sampled 64 KB chunks (BLAKE3).
- `src/lib/cowatch/`: watching together (`../docs/superpowers/specs/2026-11-03-cowatch-room-mesh-design.md`). A film and its learnsub travel through a mesh of
  WebRTC data channels (`swarm.ts`, `neighbour.ts`: each peer trades pieces with a few neighbours, STUN by default,
  optional TURN); `src/service-worker.ts` turns the arriving bytes into a URL the `<video>` plays. Every connection is
  made by `dialler.ts`, which the room's links, a film's swarm and each neighbour's further lanes each hold one of
  (`../docs/superpowers/specs/2026-11-11-cowatch-dialler-design.md`): a dial, its second try the other way, one link
  when two peers dial each other. A film's signals go by the session: over room links, and through Convex only for a
  peer's way into the film. A film neighbour the room's graph can't reach is dialled a room link over the film link
  (`room/links.ts` `mendOver`).
  Chat, presence, the film on, playback and control go between the browsers too, signed by their authors, over a few
  room links each (`room/`). Convex (`convex/cowatch.ts`) keeps only what it takes to get connected: each browser's
  row, a short list of whom a newcomer can dial (the door list), signals the room links can't carry and grants of
  control it signs. Nobody waits for anyone:
  `convex/cowatchRules.ts` has how peers follow, fall behind, catch up at pauses and join ahead. Putting a film on
  starts a new session, leaving any session the tab was in. `e2e/cowatch.spec.ts` covers it
  with real browsers.
- `convex/`: `entries` (the archive), `files` (fingerprint → entry), `jobs` + `jobLog` (making an entry).
  The pipeline gets jobs at `PIPELINE_URL` and talks back to Convex at `<CONVEX_SITE_URL>/pipeline` (`convex/http.ts`),
  with `PIPELINE_SECRET`:
  - `/pipeline/resume` answers what the job has published (its source, if any, and the kinds of its translations),
    which every job asks first and a rerun builds on; 409 for a job that has ended, which stops a late rerun before
    any paid work.
  - `/pipeline/upload` signs an upload for each layer, by role: `source`, `subtitles` or `gloss`, stored at
    `learnsubs/jobs/<id>/<role>.lse`. It refuses a role whose layer is already published.
  - `/pipeline` takes batches of events (`jobs.event`, `jobs.report`): `stage`, `log`, `spend` and `generated` as the
    job goes; `source` when the source layer is stored, which publishes the entry or the family's new source;
    `translation` for each translation layer, which is published at once and becomes current for its source, kind
    and language; `skipped` for a translation the job went on without, with a code its page explains; then `done` or
    `failed`. A job of kind `entry` or `source` is done when its source and at least one translation are published,
    one of kind `gloss` or `subtitles` when its translation is; one that has that much is done and charged even if it
    then fails or is ended by the stuck-job sweep (`failStuck`). What a job published stays whatever happens next; a
    failed job's unpublished outputs are deleted. `tests/events.json` holds the events a fake job of each kind
    reports: a Python test fails when it is stale, and `convex/events-contract.spec.ts` checks it against `jobs.event`.

## Patched dependencies

`patches/` holds fixes to packages, applied by `patch-package` on every `npm install`/`npm ci` (`postinstall`; it fails
the install if a patch no longer applies). A patched package is pinned to the exact version its patch was made against.

- `mediabunny+1.65.2.patch` (`dist/modules/src/matroska/matroska-demuxer.js`, the build every import here resolves to):
  a laced Matroska block with no duration (a SimpleBlock that ends its cluster, in a track without DefaultDuration)
  gave all its frames the block's timestamp and duration 0. MediaSource kept one of them, so selected Opus audio
  skipped 20-140 ms about every 3 s and ran ahead of the picture; the sample sinks (/get's extraction, the audio
  fingerprint) silenced the rest. Opus frames now take their duration from their TOC byte, other codecs that of the
  cluster's last lace with one. `src/lib/media/matroska-lacing.spec.ts` checks the behaviour, not the patch.
- `signalsmith-stretch+1.3.2.patch` (`SignalsmithStretch.mjs`, the file the site serves to the audio worklet that
  stretches a film's audio at another speed): its processor read audio added in more than one buffer from the wrong place whenever the
  stretch's input window lay across two of them, and threw once that ran past the window, which silenced it for
  good. The audio is added a fifth of a second at a time, so that was at once. At a rate of exactly 1 the processor
  now plays its input untouched, crossfaded over 10 ms with the stretched sound where the rate comes to or leaves 1:
  its own output there is the input with every phase made anew (not the near-identity the C++ library's `process()`
  gives), which blurs transients, and a film stays on the stretcher at 1x once its speed has been changed. The patch
  also puts the library's MIT notice at the head of the file, which the npm package leaves out. `src/lib/render/stretched-audio.ts` speaks
  the processor's message format directly, so the version is pinned for that too.

When upgrading mediabunny (check its releases now and then, `npm view mediabunny version`): install the new version
exactly, then `npx vitest run src/lib/media/matroska-lacing.spec.ts` with the patch reversed (`npx patch-package
--reverse`). If it passes, upstream has fixed it: delete the patch file (and `patch-package` with its `postinstall`
if no patch is left). If it fails, port the patch to the new version (edit the file, `npx patch-package mediabunny`,
remove the old patch file) and run the unit tests and the media e2e specs (`selected-media`, `audio-extraction`,
`audio`, `library-fingerprint`).

When upgrading signalsmith-stretch: install the new version exactly and run `e2e/stretched-audio.spec.ts` with the
patch reversed. If all but `at exactly 1x…` pass, the buffer fix is upstream; the 1x pass-through and the notice
stay ours unless the package has them. If the processor's messages have changed, `stretched-audio.ts` changes with them.

## Generating on this machine

For debugging a job against the local backend, with the real transcriber and models (so real spend, `OPENROUTER_API_KEY`
from `../.env`) but without Modal or R2. `scripts/local-generation` gives the local deployment what a job needs and runs
`learnsubs/local_runner.py`, which takes jobs as the Modal endpoint does and keeps uploads in `../work/local-files`, in
place of R2 (`convex/localFiles.ts`, only ever on a loopback backend). The dev site then makes entries as prod does.

```
scripts/local-generation                                  # keep running: its output is the pipeline's own log
env PUBLIC_CONVEX_URL=http://127.0.0.1:3210 npm run dev   # the backend's address
npm run watch-job                                         # every write of the newest job, live
```

Signed URLs and R2's own CORS rules aren't exercised, nor is Modal. Jobs run one at a time, and a job with its own
spoken-language subtitles still calls Modal's aligner, so it needs a Modal token. `npm run watch-job:prod [-- jobId]` follows
a job on prod the same way, with `../env`'s deploy key.

The user ships by pushing to `main`; GitHub CI runs checks and deploys changed targets (see the root CLAUDE.md).
The manual `../deploy` fallback is operator-only. Agents do not push or deploy.

Deployment env (`npx convex env set ...`): `R2_BUCKET R2_ENDPOINT R2_ACCESS_KEY_ID R2_SECRET_ACCESS_KEY R2_TOKEN`,
`PIPELINE_URL PIPELINE_SECRET`, and `LIBRARY_KEY_SECRET` and `COWATCH_SIGNING_JWK` (cowatch's Ed25519 private JWK,
`convex/cowatchKey.ts`), which a release checks and creates if missing.

## Archive identity and reuse configuration

Creation looks up Wikidata from the editable filename title and search language, with the UI language as a second
search. A direct QID or Wikidata link also works. The initial video probe supplies runtime independently of the selected
audio track. An exact title/alias plus corroborating year, film runtime, or explicit episode hint can preselect a single
supported candidate; competing candidates, contradictory evidence, and unknown types require review. Runtime tolerance
is the larger of two minutes or 5%; series runtimes do not prove episode identity. Create confirms the displayed selection.
No work is written during lookup. Selecting an existing archive identity reuses it; identical titles alone never merge works.

Filename parsing provides editable episode hints; `- 02` supplies episode 2 without inventing a season. Missing numbers
must be entered explicitly, and season zero represents specials. Provider errors and no results both allow an explicit
“Create unverified” choice. Search language is editable and does not establish the work's origin. Provider original titles
and original-language labels drive native-first display, with an available English title shown secondarily.

Wikidata requires no token. The Convex broker makes at most one upstream request at a time, with one-second start spacing,
a 25-request queue cap, a ten-second HTTP timeout, and at most two retries. Retry-After pauses the shared queue; an expired
lease recovers a lost worker. Search results cache for one day, empty results for 15 minutes, and entity batches for seven
days. Errors remain errors and have only a short retry cooldown. Lookup records reference a shared normalized entity cache;
bounded batches and compact raw claims keep multilingual data out of queue records. Hourly cleanup removes old request
and lookup records. Server logs use `wikidata.request` and `wikidata.lookup` for outcomes/retries and lookup latency.

The retired `TMDB_API_TOKEN` can be removed. Legacy provider fields/cache rows remain schema-compatible. Existing work IDs,
entries, and playback URLs remain usable. `/console` separates attaching reviewed metadata to an existing identity from
relinking a single entry; neither action automatically merges historical works. Enriched series titles flow through existing
episode pages and new jobs/entries without changing episode IDs.

Downloads carry an optional `media` extension with its own `version: 1`, language-tagged titles, provider identity and explicit
episode numbers. It is independent of the timing format version. Old learnsubs still load, invalid/future optional extensions
are ignored, and standalone JSON round-trips preserve valid metadata. Exports overlay current archive metadata without
rewriting sealed objects or changing pipeline output. This extension excludes local database IDs, keys and compatibility data.

Set these on the **Convex server**, never as `PUBLIC_*` browser variables:

```sh
# Run from web/; omit --prod for your development deployment.
npx convex env set --prod LIBRARY_KEY_SECRET
```

Use a random 32-byte value for `LIBRARY_KEY_SECRET` (for example generate one with `openssl rand -hex 32`), store it
securely, and keep it stable: replacing it makes existing retained key envelopes unreadable. The command prompts for
the value. Use a separate stable key on the development backend. `LIBRARY_KEY_SECRET` enables private reference/key registration and is required for new jobs.
The protected file key is retained independently of audio fingerprint registration, so every entry can be sealed again.

The GitHub web deployment initializes `LIBRARY_KEY_SECRET` with a random 32-byte key if it is absent, and preserves
an existing valid key. Invalid existing values stop deployment rather than being replaced. The key is never printed
in CI logs. CI also installs FFmpeg for media tests and supplies a test-only Convex URL; the production URL still comes
from `convex deploy`.

`/listings` supports shareable title search and language/genre filters and pages; legacy kind URLs still work.
`/library/<workId>` groups versions and available episodes, with years, origin, genres and animation shown where available.
Use the local console (`npm run console`, which needs `../env`) to resolve old entries or correct identity. No identity migration is required.

**Compatible-file reuse is enabled** when `LIBRARY_KEY_SECRET` is configured. Entries with registered reference
audio offer “Check this copy”; a successful match opens the existing learnsub using the candidate file's wrapped key.
Original-file owners can register older entries from the player. See [the benchmark record](../docs/library-validation.md)
for the real-media results. Registration failure is nonfatal: a new learnsub can still be created for the exact file.

The matcher accepts a constant audio shift within ±40 fingerprint steps (~4.95 seconds), at ~124 ms granularity,
only when all sampled windows agree. It retains the file's selected audio track and playback correction. The player
applies that correction automatically and allows manual adjustment, kept in the browser for that file; co-watch
metadata carries the active correction without changing canonical timestamps. Other tracks do not inherit the correction. Larger
stream-duration differences and drift remain incompatible. Legacy mappings and timings default to zero offset.
ASS exports from the player bake in the active file correction (including manual adjustments) for external
playback. Word animations shift with their cues; cues crossing video start are clipped and rebased.

Checks for this feature (the browser fixtures need ffmpeg and Playwright Chromium):

```sh
npm test
npm run check
npx tsc --noEmit -p convex/tsconfig.json
npm run build
npx playwright test e2e/identity-picker.spec.ts e2e/library-ui.spec.ts e2e/library-creation.spec.ts e2e/library-fingerprint.spec.ts e2e/selected-media.spec.ts --workers=1
# Optional read-only live Wikidata check (network required; no deployment):
node --import tsx scripts/metadata-smoke.ts
```

The offline Wikidata corpus covers 18 works, 49 title variants, and eight additional adaptation/collision targets. The
hydrated-candidate benchmark produces 41 supported suggestions with zero incorrect suggestions; eight variants need review.
This measures ranking over recorded candidates, not end-to-end search recall. See `src/lib/library/fixtures/README.md`.

## Learnsub format and releases

New jobs use the deployed pipeline's advertised format (`PIPELINE_FORMAT_VERSION` in Convex). A successful pipeline
deployment sets it to `LAYERS_VERSION`, 5. A job's format below that is refused, one above what the pipeline advertises
too. A job makes an entry's layers: a source and its translations, or one more translation on a stored source. Each is its
own sealed object, and word spans use Unicode codepoints in both Python and JavaScript.

CI and `../deploy` use the same ordered release runner (`src/lib/learnsub/release.ts`):

1. **Credentials** for the target.
2. **Functions**: deploy Convex and the build.
3. **Opening the archive**: every entry from its layers, with its retained key, each layer in the current format. An entry
   that can't be opened stops the release here (below), so nothing else is published.
4. **Cleanup**: start the library pass (`library:rebuild`) in the background, only when `LIBRARY_VERSION` (`convex/library.ts`)
   has changed since it last finished. `npx convex run library:rebuild` runs it by hand.
5. **Pipeline**, then **web**, then checking the configured site serves the new build.

A pipeline-only release runs only 1 and the pipeline: Convex and the archive stay as they are.

A web-only release doesn't need Modal credentials. Pipeline deployment runs only for Python source or dependency changes,
or an explicit `pipeline` or `all` request. The deploy key needs `deployment:functions:runInternalQueries`,
`deployment:functions:runInternalMutations` and `deployment:functions:runInternalActions`. A new deployment needs the
same, and an empty archive passes. An archive still on the old layout has no way forward from here: move it with the release
before old files were removed (`d4409bf`, with `LEARNSUBS_AUTO_UPGRADE=true`) first. Nor has one whose layers are format
4: the release that rewrote them as format 5 is `c956136`, and its rewrite has since been removed.

### The old layout

The schema no longer has the old fields, so pushing to a deployment with rows that still hold them fails, changing nothing.
Only prod cleared them: on an older local backend, whose data is disposable, stop it, delete `convex_local_backend.sqlite3`
and `convex_local_storage` from `.convex/local/default/`, and set its environment variables again.

There is no way back to the old layout: its files are gone, and old code can't read an entry without them. A Worker rollback
(`npx wrangler rollback --config wrangler.jsonc`, with `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`) returns to the
previous site, which is of use only if that site reads the format the archive is in: the site from before format 5 can't
open a format 5 entry. Anything else is a fix forward.

### Entries that can't be opened

Run these from `web/` with `PUBLIC_CONVEX_URL` and that deployment's `CONVEX_DEPLOY_KEY` in the environment (never browser
variables or command-line keys). `env` holds the key but not the URL:

```sh
set -a; . ../env; set +a
export PUBLIC_CONVEX_URL=https://usable-guineapig-437.convex.cloud
npm run library:retire                          # read-only list of entries that can't be opened, with reasons
npm run library:retire -- --apply --entries 12,26    # retire those numbers: rows and objects, for good
```

`library:retire` lists entries by number and reason: `noLayers`, `noKey`, `noText`, `unreadable` or `oldFormat` (whole, with
a layer in a format other than the current one; it is never retired, and none should exist: the release that brought
format 5 rewrote every stored layer). Output never includes
file keys or signed URLs. `--apply --entries` retires only the numbers named, and refuses, retiring nothing, if one is off
the fresh list, `unreadable` or `oldFormat`. A failed read can be transient, so `unreadable` entries are resolved by hand: list again to
rule out a passing failure and check `LIBRARY_KEY_SECRET`, then take out one that stays unreadable with
`npx convex run --prod entries:remove '{"no": 26}'`, which leaves that entry's objects in R2. Regenerating an entry costs
money, so try the other routes first.

An entry with no retained key is registered, in the background, when its original file next opens it in the player, which
preserves a protected key. If its audio can't serve as a reference (under 90 s, or a near-silent window), the key is still
kept and the reference refused. Restore the original `LIBRARY_KEY_SECRET` from backup if existing envelopes can't be opened.
Never rotate it as a repair.

A reference or a compatible match that turned out wrong (a "Wrong match?" report) is taken back by hand:
`npx convex run --prod compatibility:clearReference '{"no": 26}'` removes an entry's reference, so the next open of its
exact file registers another (its retained key stays, wherever it was held), and `npx convex run --prod compatibility:removeCopy '{"no": 26, "fp": "..."}'` removes that
fingerprint's compatible records on the entry, never an exact one.

A bad layer is taken out by hand, leaving the rest of its entry. Find the IDs with `npx convex data sources --prod` and
`npx convex data translations --prod` (the latest 100 rows, more with `--limit`), by `entryId`; `npx convex data entries --prod`
gives an entry's `_id` for its `no`.

```sh
npx convex run --prod entries:removeTranslation '{"no": 26, "translationId": "..."}'
npx convex run --prod entries:removeSource '{"no": 26, "sourceId": "..."}'
```

Each deletes the rows and their objects, for good, and refuses if the ID isn't in that entry or a job is queued or running on
that source (or, for an entry's oldest source, is making a new source in the family). `removeTranslation` makes the latest
translation it replaced current again, if there is one; a source left with none plays as its video, with a gloss on
offer. `removeSource` takes all the source's translations, current or not, and refuses a family's
last source: use `entries:remove` or `entries:retire`. The jobs that made them stay, as history.

### Pausing jobs

A release doesn't stop jobs. One that must have none running, a format change say, takes a pause by hand:

```sh
npm run library:release -- --begin-release me    # starting a job says the site is updating
npm run library:release -- --wait-idle           # waits for running jobs, 900 seconds by default
npm run library:release -- --end-release me      # afterwards, by the same owner
```

A pause names the format the deployed functions are on, and they refuse any other. So a release that changes the format
takes its pause from a checkout of the deployed commit (the tag `deployed/web`; `git fetch origin --tags --force` first,
because CI moves it), before the change is merged there: with the change, `--begin-release` asks for the new format.
`--wait-idle` and `--end-release` work from either.

This leaves the manual site lock (`settings:set '{"lockAll": true}'`, or the console) unchanged.

## Cowatch connectivity and diagnostics

### Watching with or without a learnsub

Open `/watch` and pick a movie; a learnsub is optional and can be added before or after choosing the video.
Without one, choose the movie's embedded audio track, then play locally or start a session. Both modes share
the same player, theater mode, chat, playback permissions and peer cache; invitation links use `/watch`.
Audio is fixed by the host for that session.
Subtitle tracks, visibility and timing offset are per-viewer choices, remembered by film fingerprint. The player’s
subtitle dialog lists embedded tracks only: there is no external subtitle/audio upload. Cue navigation and repeat
use the selected subtitle track, even when its text is hidden; without a supported track those controls are inactive.
Ordinary text/timing is rendered, not ASS typesetting or bitmap subtitles. Extracted subtitle metadata travels with
the film and remains available from independent cached seeds.

Japanese main audio and English dialogue subtitles are preferred over dubs, commentary and signs/songs where
the embedded metadata and names permit. Unsupported tracks remain visible as unavailable. The audio selected during
learnsub creation is also retained in newly generated learnsubs and entry metadata. Older learnsubs missing the
track number use the saved job/entry selection, or otherwise prefer the learnsub's spoken language instead of the
browser's default dub. The local watch page offers an audio override for learnsubs too; changing it preserves the
playback position and play/pause state, and starting a shared session fixes that choice for all viewers.

Both `/watch` and completed `/job/<id>` pages offer an **Export learnsub** menu: **Subtitles for VLC/mpv (.ass)**.
Completed jobs lead with **Watch it**; Japanese reading choices for the ASS export are inside that menu.
Archive downloads require the matching movie/key, and no plaintext copy is published to the server.

Under the player, the subtitle lines are a row of chips (`LineChip.svelte`), always in the order translation, spoken
words, reading over the words, romanized line. A chip's name shows or hides its line, and − / + (or the list between
them) sizes it; its icon (`LineIcon.svelte`) draws where the line sits. The translation chip holds both places a
translation can have: under the spoken words, and at the picture's top. Its second half brings the other translation
in at the top or takes it out, leaving the lower one where it is, and ⇅ puts the other one under the words (alone, if
only one is shown); a learnsub with three or more names the lower one in a list. Both share one size. Learnsubs with
multiple translations open on supplied subtitles alone, or on a gloss under them where the viewer's language has both;
what the viewer then chooses is kept as how films open. Each position retains its own source/translation pairing,
timing, highlighting and reading aids. Navigation, repeat and the single-track ASS export use the lower translation.
These display choices are local to the player. A learnsub is timed by the offset it carries for its audio track, with
nothing to adjust by hand; a video's own subtitles have a timing offset in their dialog. The audio track is a chip at
the end of the lines' row where it fits, and at the start of a row of its own where it doesn't. Change video, Watch together and Export learnsub share an action row below
the chips, and under that are the lesser links: reporting a track or a match, adding a gloss in another language.

Selected audio is applied to the original Blob or peer range URL through bounded MediaSource segments: video is
copied without re-encoding, audio is copied when supported or encoded at high quality without changing its channel
layout/sample rate. Unsupported codec combinations fail visibly, never fall back to the wrong track. MediaSource
support is required for this path. Subtitle support covers MKV/WebM UTF8/ASS/SSA and non-fragmented MP4/M4V/MOV
`tx3g` text; unsupported codecs/layouts are listed as unavailable.

Local selected-audio playback fills a 60-second forward buffer and retains roughly 30 seconds behind the
playhead (peer URLs retain the smaller 12/8-second window). Browser quota pressure reduces the working set
and retries the append; individual remux segments remain capped at 32 MiB. HEVC random-access segments omit
leading RASL pictures that depend on pre-seek frames, while continuous segments retain them. On Apple's
decoder (VideoToolbox: any browser on a Mac, iPhone or iPad), all HEVC seeks create a fresh decoding pipeline,
including seeks within buffered ranges; elsewhere HEVC seeks keep the buffer, as other codecs do. Audio and video use separate
SourceBuffers so audio encoder priming cannot reset video decoding at segment boundaries. Remaining decoder errors rebuild the media
attachment at the same position, preserving speed and play/pause state, with at most two automatic recovery
attempts per attachment. Recovery events do not change the cowatching room's playback.
The player's speeds are 0.6, 0.7, 0.8, 1, 1.2 and 1.5x (`SPEEDS`, `src/lib/render/playback.ts`). At any but 1x the
selected audio is not stretched by the browser, whose own stretch doubles and smears the consonants of slowed
speech: the track is decoded and played through Signalsmith Stretch (a phase vocoder, in an AudioWorklet) by
`src/lib/render/stretched-audio.ts`, and the video is attached with silence encoded in the track's place. The video
element stays the only clock: the stretch is trimmed a few percent either way to keep what is heard on what is shown
(`stretch-follow.ts`), using the context's output timestamp for the delay to the speakers. The first change of speed
attaches the media again in that form, as a decoder recovery does, at the same position and speed; from then on the
film stays in it, at 1x too (where the patched worklet plays the track untouched), until the film or its audio
track changes. Where an audio context can't run (no gesture yet, no AudioWorklet, a track the browser can't decode
to PCM) the browser's own stretch plays as before. `e2e/stretched-audio.spec.ts` measures the sound against the picture with a
film of tone bursts; STRETCH_REPORT=<directory> keeps its numbers and recordings.
Delayed or early-ending audio is padded with silence on the original video timeline. New transcription
exports also preserve this silence; previously generated subtitles may need regeneration. `e2e/audio-extraction.spec.ts` checks decoded PCM timing and playback outside audio coverage.
Persistent failures still report an error; this cannot repair damaged files or unsupported browser codecs.

`e2e/plain-player.spec.ts` exercises optional learnsubs, embedded multi-track files, cue navigation, per-viewer subtitles and seed recovery.
`e2e/selected-media.spec.ts` measures decoded audio and A/V timing. Media fixture tests require `ffmpeg`/`ffprobe`.
It also covers decoder recovery, cancellation, quota fallback and 10-bit open-GOP HEVC seeking. To include a
local problem file with Japanese audio using installed Chrome's HEVC decoder:

```sh
LEARNSUBS_TEST_BROWSER=chrome LEARNSUBS_TEST_MEDIA=/path/to/episode.mkv npx playwright test e2e/selected-media.spec.ts --workers=1
```

These variables can be kept in `web/.env.e2e` (gitignored), which `playwright.config.ts` loads when it's there.

For a remote Chromium browser, set `LEARNSUBS_TEST_CDP` to its forwarded CDP HTTP endpoint and
`LEARNSUBS_TEST_PORT` to the Vite port forwarded back to that machine. The optional media path must exist
on both machines. `LEARNSUBS_TEST_SEEKS=996.38` replaces the seeded 150-seek stress test with a six-second
playback check after each comma-separated seek target.

### Signalling and peer availability

Offers and answers are sent immediately; ICE candidates trickle through the same Convex signalling mailbox,
including candidates discovered after three seconds. Signals that arrive before the matching film is ready stay
unacknowledged until it can process them. Both browsers should reload after deploying this protocol change.

Connection negotiation and film ownership are independent. A viewer first tries creating the offer; if setup,
signalling or connectivity fails, it asks the supplier to offer on a fresh connection and answers that instead.
The supplier sends the film over the same bidirectional data channel in either case. Successful negotiation
direction is remembered for that pair within the film's swarm. Failed/racing attempts are cancelled, and late
signals cannot revive them. Trying both directions can take about a minute for a completely unreachable pair;
it is not a replacement for TURN when neither direction can establish a direct path.

Viewers already act as peer bridges: they forward cached pieces or fetch missing ones upstream, with urgent
playback requests first. Parent selection prefers available capacity, durable storage and complete seeds, then
races actual connections rather than inferring reachability from a public/static IP. If a new supplier/bridge
becomes available after a failed attachment, the viewer tries it automatically. Each supplier still has at most
four children, and parent changes are checked server-side for availability and cycles.

A viewer becomes an independent seed only after its complete video **and learnsub metadata** have been committed
to browser-private disk storage. The cached descriptor lets it reload and serve new viewers even after the
original file owner leaves. Restored piece lengths are checked before advertising a seed; incomplete caches,
storage failures and memory-only buffering do not claim independence. Caches retain the existing one-day expiry
after last use and remain subject to browser eviction. The file owner remains the film's original source and
playback control is unchanged; being an offerer or a seed does not grant control.

The session footer has a collapsed **Connection diagnostics** panel on hosts and viewers. It includes the failed
stage (setup, signalling, answer, ICE, channel, welcome or transfer) and what failed there as a code in no language
(`FailureCode` in `src/lib/cowatch/webrtc.ts`; the viewer reads the paragraph for the stage), browser, candidate-type counts, numeric STUN
errors, selected candidate-pair types/protocol/RTT when available, and negotiated message size. Copy it from both
ends after a failure. Each link also distinguishes negotiation role from upload/download direction. It stays
in memory, is bounded to the latest twelve links, and omits session tokens, peer
names, addresses, SDP and credentials. For lower-level browser details, open `brave://webrtc-internals` or
`chrome://webrtc-internals` **before** reproducing; those browser dumps are not redacted.

### Relays people bring

Without a relay, some network pairs still cannot connect, and our server runs none. A signed-in person can save one
TURN relay on their account at `/you`: one to four `turn:`/`turns:` URLs with a host and port (optionally
`?transport=udp` or `?transport=tcp`), a username and a password (where UDP is blocked, a `turns:` URL on port 443
helps). The password never goes back to a page. In a session, a controller with one saved can switch on "Bring my
relay" in the session bar; while they bring it, `cowatch:relays` hands it to the session's members, read from the
bringer's account each time it's asked, so switching it off, leaving, losing control or clearing it on `/you` stops
new handouts at once. Convex doesn't know who has control: the page stops bringing when its person loses it, and a
modified page can only bring its own account's relay. A bringer refreshes its row every 5 minutes, and a relay is
handed out while its bringer's row is under 12.5 minutes old. Keeping the password safe is a matter of trust between
the bringer and whoever they give the session link to.

Each browser probes its NAT mapping against STUN when it joins. A link asks for relays when that mapping varies per
destination (a symmetric NAT), and on the second attempt of any dial and that attempt's lanes; otherwise it uses
STUN only. ICE gets every brought relay at once (at most four, asked for again after 30 s) and still prefers direct
pairs. The mesh never dials between two symmetric NATs, which can't connect directly, unless someone brought a
relay; then it dials such pairs last. Diagnostics name relays by position, never by host, and never carry credentials.

`npm test` covers framing limits, signalling readiness/acknowledgements, error redaction, close/backpressure
cleanup, relay checks and handouts, and the mapping probe. Against a local development server and backend:

```sh
E2E_SLOW=1 PLAYWRIGHT_TEST_BASE_URL=http://127.0.0.1:5173 npx playwright test e2e/cowatch.spec.ts e2e/transport.spec.ts e2e/peer-relay.spec.ts --workers=1
```

`E2E_SLOW=1` lets in `cowatch.spec` and `peer-relay.spec`, half an hour or more; `transport.spec` runs
without it, in seconds. `playwright.config.ts` turns off Chromium's mDNS names for host candidates, so peers in one
browser reach each other where mDNS doesn't resolve (a sandbox, or macOS without local network access).

The transport tests import development source modules (use Vite, not the static preview). They exercise real
data channels in both directions with a 64 KiB negotiated message limit, exact byte reconstruction, delayed
and out-of-order ICE, reversed negotiation after failure, and forwarding through a partially buffered peer in
isolated browser contexts. Seed checks cover source departure, cache recovery, incomplete/truncated metadata
and storage failure. Session tests also cover metadata-transfer reconnection and copyable redacted diagnostics.
