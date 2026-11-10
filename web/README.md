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
  used, or written twice. After changing English, update the languages kept in step with it by hand (`EVERY_CHANGE` in
  `scripts/catalogue.ts`; the others in batches: CLAUDE.md, "Translating the site"), then
  `node --import tsx scripts/check-catalogue.ts` must report 0 problems for each. Server
  errors a person sees: `userError('area.code')` (`convex/errors.ts`), English in `error.area.code`. E2E tests of
  behaviour that set another viewer language use `e2e/english-ui.ts`.
- `src/lib/fingerprint.ts`: identifies a video file from its size and 16 sampled 64 KB chunks (BLAKE3).
- `src/lib/cowatch/`: watching together (`../docs/superpowers/specs/2026-11-03-cowatch-room-mesh-design.md`). A film and its learnsub travel through a mesh of
  WebRTC data channels (`swarm.ts`, `neighbour.ts`: each peer trades pieces with a few neighbours, STUN by default,
  optional TURN); `src/service-worker.ts` turns the arriving bytes into a URL the `<video>` plays.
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

## Library identity and reuse configuration

Creation looks up Wikidata from the editable filename title and search language, with the UI language as a second
search. A direct QID or Wikidata link also works. The initial video probe supplies runtime independently of the selected
audio track. An exact title/alias plus corroborating year, film runtime, or explicit episode hint can preselect a single
supported candidate; competing candidates, contradictory evidence, and unknown types require review. Runtime tolerance
is the larger of two minutes or 5%; series runtimes do not prove episode identity. Create confirms the displayed selection.
No work is written during lookup. Selecting an existing library identity reuses it; identical titles alone never merge works.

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
3. **The archive's format** (`scripts/library-format5.ts`): old jobs get their kind, and every layer still stored as format 4
   is rewritten as format 5 (below). Once that has been done there is nothing to rewrite, and this step does nothing.
4. **Opening the archive**: every entry from its layers, with its retained key, each layer in the current format. An entry
   that can't be opened stops the release here (below), so nothing is deleted and nothing else is published.
5. **Cleanup**: start `entries:backfill` and `cleanup:run` in the background.
6. **Pipeline**, then **web**, then checking the configured site serves the new build.
7. **Deleting what the archive no longer names**: the format 4 objects of the layers that were rewritten. It is the only
   step that can't be undone, so it is the last. If it fails the release fails, and the next release deletes what is left.

A pipeline-only release runs only 1 and the pipeline: Convex and the archive stay as they are.

A web-only release doesn't need Modal credentials. Pipeline deployment runs only for Python source or dependency changes,
or an explicit `pipeline` or `all` request. The deploy key needs `deployment:functions:runInternalQueries`,
`deployment:functions:runInternalMutations` and `deployment:functions:runInternalActions`. A new deployment needs the
same, and an empty archive passes. An archive still on the old layout has no way forward from here: move it with the release
before old files were removed (`d4409bf`, with `LEARNSUBS_AUTO_UPGRADE=true`) first.

### The rewrite to format 5

A format 4 layer is rewritten in the release that deploys the code for format 5: a source gains each line's shift (from its
word times for supplied subtitles, 0 for a transcript) and a translation loses `provenance`. Layers don't change, so the
format 5 one is a new object beside the old, `<name>.5.lse` for `<name>.lse`, sealed with the same key.

The step reads and converts every layer of every entry first, current or not, and writes nothing if any entry can't be
rewritten: it names the first such entry by number, and the release stops with the archive as it was. Then, entry by
entry, it uploads the new objects, reads each back from the store and compares it, and points all the entry's rows at
them in one transaction. The format 4 objects are deleted by the release's last step, after every entry has opened and
the new site is live, and only for rows that name their format 5 object. A release that stops anywhere is finished by
running it again.

That first pass opens translations that have been replaced (rows with `current` false) too, which the release's check
and `library:retire` never open. An old replaced row whose object is missing or malformed therefore stops the release
there, for an entry that opens fine for viewers. The step names the entry and the fault, not the row, so whether the
row is a replaced one has to be found out:

- `npm run library:retire` from this checkout can't say. It reads format 5 only and gives up on an entry at the first
  layer that isn't, which is the first one it opens, the entry's first source. Before anything is rewritten it lists
  every entry with layers as `oldFormat`, the refused one too, whatever state its other layers are in (`unreadable`
  only if that first source is itself the bad object).
- `npm run library:retire` from a checkout of `deployed/web` (with `npm ci` in its `web/` and the same environment) can.
  That code reads format 4, and opens every source and current translation of an entry and no replaced one;
  `upgrades:inventory` and `upgrades:layers`, which it calls, are the same in both versions. Run it with no option.
- Not listed there, and the step said a layer couldn't be read, isn't opened by the retained key or isn't a sealed
  learnsub: the bad object is a replaced translation's. Remove that row with `entries:removeTranslation` (finding its ID:
  "Entries that can't be opened", below, among the entry's `translations` rows with `current` false) and run the release
  again. With several replaced rows, remove one at a time: while the step refuses, it writes nothing.
- Listed there (`unreadable`, `noText`): a layer viewers read is bad, the entry can't be rewritten, and "Entries that
  can't be opened" applies: list again to rule out a passing failure, check `LIBRARY_KEY_SECRET`, then take out the
  entry (`entries:remove`) or, if it is known which, the one layer. Then run the release again.
- Not listed there, and the step said a layer can't be rewritten (the conversion's shape check, which is stricter than
  the reader): its message says whether a source or a translation layer fails. A source is always one viewers read. For
  a translation, remove the replaced rows one at a time and run the release again; if it still refuses with none left,
  a current translation fails the check though viewers can open it, and the choice is between changing the conversion
  (`src/lib/learnsub/format5.ts`) and removing that layer.

**Between the rewrite and the new site going live, the previous site can't open a rewritten entry.** It can't read format
5, so a viewer who opens one there is told the learnsub isn't available, and one who still has the old site loaded once
the new one is live is told so until they reload. In a release that goes through, that lasts as long as the pipeline and site deploys take. If the
pipeline deploy fails, `../deploy web` gets the new site out without it (it finds nothing left to rewrite). Until the last
step has run, every format 4 object is still stored, so at worst the rows could be pointed back at them by hand. After it
there is no way back: the previous site and pipeline can't read format 5.

Rewriting needs no job running and none starting: the step checks, and refuses to start otherwise, with counts (the
layers and entries still to rewrite, the jobs queued or running) and no entry numbers. Take the
pause and wait for the jobs to end **before pushing**, because the new functions refuse what a job already running reports.
For this one release the usual command (below) can't take it beforehand: until the release's functions are live,
production takes a pause only for format 4, and `library:release` from this checkout asks for 5. Take it with either of:

```sh
npx convex run --prod upgrades:beginRelease '{"version": 4, "owner": "me"}'
npm run library:release -- --begin-release me    # from a checkout of the deployed commit, the tag deployed/web
```

`npm run library:release -- --wait-idle` and `-- --end-release me` work from this checkout, before and after. Nobody has
tried the first command against production: if it is refused, the second is the one the deployed code was written for.
`deployed/web` is the commit the functions and site were last deployed from (CI moves the tag, so fetch it with
`git fetch origin --tags --force`); it is `origin/main` only when the last push changed the site and its deploy succeeded.

`npm run library:format5` runs the rewrite by hand, and `npm run library:format5 -- --cleanup` opens every entry and then
deletes the format 4 objects, with the environment `library:retire` needs (below). Run `--cleanup` only once the new
site is live: it checks that every entry opens, not that a site which reads format 5 is serving, and until one is the
format 4 objects are the way back.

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
a layer in a format before the current one: a release rewrites it, and it is never retired). Output never includes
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

A release doesn't stop jobs. One that must have none running, a format change say, takes a pause by hand (the release that
moves the archive to format 5 takes it another way: above):

```sh
npm run library:release -- --begin-release me    # starting a job says the site is updating
npm run library:release -- --wait-idle           # waits for running jobs, 900 seconds by default
npm run library:release -- --end-release me      # afterwards, by the same owner
```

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

Both `/watch` and completed `/job/<id>` pages offer a **Download** menu: **Subtitles for VLC/mpv (.ass)**.
Completed jobs lead with **Watch it**; Japanese reading choices for the ASS export are inside the download menu.
Archive downloads require the matching movie/key, and no plaintext copy is published to the server.

Learnsubs with multiple translations default to supplied subtitles when showing one track.
Enabling **Show both** selects gloss as the lower translation; disabling it selects supplied subtitles again.
Choose the **Lower translation**; the other track is shown above automatically. Each position retains its own source/translation pairing,
timing, highlighting and reading aids. Navigation, repeat and the single-track ASS download use the bottom
translation. Manual translation choices apply until the display mode changes. These display choices are local to the player.
Download and Watch together share an action row below the subtitle settings.

Selected audio is applied to the original Blob or peer range URL through bounded MediaSource segments: video is
copied without re-encoding, audio is copied when supported or encoded at high quality without changing its channel
layout/sample rate. Unsupported codec combinations fail visibly, never fall back to the wrong track. MediaSource
support is required for this path. Subtitle support covers MKV/WebM UTF8/ASS/SSA and non-fragmented MP4/M4V/MOV
`tx3g` text; unsupported codecs/layouts are listed as unavailable.

Local selected-audio playback fills a 60-second forward buffer and retains roughly 30 seconds behind the
playhead (peer URLs retain the smaller 12/8-second window). Browser quota pressure reduces the working set
and retries the append; individual remux segments remain capped at 32 MiB. HEVC random-access segments omit
leading RASL pictures that depend on pre-seek frames, while continuous segments retain them. All HEVC
seeks create a fresh decoding pipeline, including seeks within buffered ranges. Audio and video use separate
SourceBuffers so audio encoder priming cannot reset video decoding at segment boundaries. Remaining decoder errors rebuild the media
attachment at the same position, preserving speed and play/pause state, with at most two automatic recovery
attempts per attachment. Recovery events do not change the cowatching room's playback.
Delayed or early-ending audio is padded with silence on the original video timeline. New transcription
exports also preserve this silence; previously generated subtitles may need their File sync offset adjusted
or regeneration. `e2e/audio-extraction.spec.ts` checks decoded PCM timing and playback outside audio coverage.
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
stage (setup, signalling, answer, ICE, channel, welcome or transfer), browser, candidate-type counts, numeric STUN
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
