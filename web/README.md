# The Learnsubs Archive (web)

SvelteKit 3 single-page app (static files, `build/`) with Convex as the backend and Cloudflare R2 for files.

```
npm install
npx convex dev        # keep running: pushes convex/ and writes PUBLIC_CONVEX_URL to .env.local
npx convex run seed   # once: puts prod's Tange Sazen entry in the local archive (convex/seed.ts)
npm run dev
npm test              # the renderer port against render.py's output, and the fingerprint
```

- `src/lib/render/`: `plan.ts` is a port of `learnsubs/render.py`'s timing and layout. `Subtitles.svelte` draws it over
  the video every frame, so theme changes apply instantly. The theme defaults are `../themes/default.json`.
  After changing `render.py`, regenerate `fixtures/B_kaworu.ref.{json,ass}` (`learnsubs.render.reference`, from the repo
  root: `uv run python -c 'from learnsubs.render import reference; reference("web/src/lib/render/fixtures/B_kaworu.learnsub.json",
  "web/src/lib/render/fixtures")'`) and run the tests. Lines wrap by display width (`width.ts`, CJK two columns).
- `src/lib/render/timings.ts`: rebuilds a learnsub from the archive's timings file (`learnsubs/timings.py`) and the
  viewer's subtitle files, finding each cue by crc32 of its text. `src/lib/subs/parse.ts` reads SRT, WebVTT and ASS
  into the same canonical text as pysubs2.
- `src/lib/i18n/`: the site's words. `t('area.key', params)` in components; English in `messages/en/<area>.json`
  (ICU MessageFormat subset, `format.ts`); `catalogue.spec.ts` fails on a key used but not written, written but not
  used, or written twice. After changing English, update every other language by hand (CLAUDE.md, "Translating the
  site"), then `node --import tsx scripts/check-catalogue.ts` must report 0 problems for each. Server
  errors a person sees: `userError('area.code')` (`convex/errors.ts`), English in `error.area.code`. E2E tests of
  behaviour that set another viewer language use `e2e/english-ui.ts`.
- `src/lib/fingerprint.ts`: identifies a video file from its size and 16 sampled 64 KB chunks (BLAKE3).
- `src/lib/cowatch/`: watching together (`../cowatch design.md`). Whoever puts a film on sends it and its learnsub
  down a tree of WebRTC data channels (`swarm.ts`, `tree.ts`: at most four children per peer, STUN by default,
  optional TURN); `src/service-worker.ts` turns the arriving bytes into a URL the `<video>` plays.
  Convex (`convex/cowatch.ts`) carries signaling, presence, chat and the playback state. Nobody waits for anyone:
  `convex/cowatchRules.ts` has how peers follow, fall behind, catch up at pauses and join ahead. Putting a film on
  starts a new session, leaving any session the tab was in. `e2e/cowatch.spec.ts` covers it
  with real browsers.
- `convex/`: `entries` (the archive), `files` (fingerprint → entry), `jobs` + `jobLog` (making an entry).
  The pipeline gets jobs at `PIPELINE_URL` and reports progress to `POST <CONVEX_SITE_URL>/pipeline`.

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
`PIPELINE_URL PIPELINE_SECRET`.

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
the value. Use a separate stable key on the development backend. `LIBRARY_KEY_SECRET` enables private reference/key registration and is required for new v2 jobs.
The protected file key is retained independently of audio fingerprint registration, so every new archive can be migrated.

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

## Learnsub versions and library upgrades

New jobs use the deployed pipeline's advertised format (`PIPELINE_FORMAT_VERSION` in Convex, default **v1**).
A successful pipeline deployment sets this to **v2**; web-only deployments leave it unchanged. The creation page
requests that format and offers an additional gloss alongside supplied English only when the service supports it.
The viewer can load both formats. In v2, ordinary English and generated gloss are separate translations, each with its own word
pairing and influence data against shared source cues. Gloss remains optional. When both exist, the player defaults
to English and offers an English/Gloss selector. ASS exports use the selected translation and current timing offset.

Browser load boundaries automatically run permanent, free adjacent migrations before the player sees a file.
Older archive entries still open; unknown future versions fail clearly. A v1 archive whose job records generated English
is migrated to Gloss. Without that provenance, it stays English with unknown origin. Migration never calls a model,
aligns audio, or invents missing subtitle text. Word spans use Unicode codepoints in both Python and JavaScript.

Run maintenance from `web/` with `PUBLIC_CONVEX_URL` and that deployment's `CONVEX_DEPLOY_KEY` in the environment
(never browser variables or command-line keys):

```sh
npm run library:upgrade -- --help
npm run library:upgrade                         # read-only inventory and validation
npm run library:upgrade -- --apply --require-current
npm run library:upgrade -- --apply --entry 42    # retry one entry
npm run library:retire                          # read-only list of entries that can't be opened, with reasons
npm run library:retire -- --apply --entries 12,26    # retire those numbers: rows and objects, for good
```

`library:retire` lists entries by number and reason: `unsealed`, `noKey`, `noText` or `unreadable`. Any listed entry
blocks a release with upgrades enabled. `--apply --entries` retires only the numbers named, and refuses, retiring nothing,
if one is off the fresh list or `unreadable`. A failed read can be transient, so `unreadable` entries are resolved by hand: list again to
rule out a passing failure and check `LIBRARY_KEY_SECRET`, then take out one that stays unreadable with
`npx convex run --prod entries:remove '{"no": 26}'`, which leaves that entry's objects in R2.

Concurrency defaults to two (`--concurrency 1` through `16`). `--require-current` exits nonzero for pending or
blocked entries. Rerunning is safe: current entries are skipped. Output reports entry numbers and actionable failures,
not file keys or signed URLs. An upgrade splits an entry's sealed file into a source layer and one layer per translation,
sealed with the same key. It opens those sealed bytes and assembles them, and any difference from the original blocks the
entry. It then inserts the entry's `sources` and `translations` rows in one mutation, if `timingsKey` hasn't changed. The
old file and `timingsKey` stay until Task 10. An interrupted upload changes nothing: the next run makes a new attempt and
schedules the old attempt's objects for deletion. An entry with a source is current.

An old sealed entry without a retained key blocks the release. Its original-file owner can open the movie and
register the entry from the player, which preserves a protected key; then rerun the command. Restore the original
`LIBRARY_KEY_SECRET` from backup if existing envelopes cannot be opened. Never rotate it as a repair. Missing embedded
subtitle text needs recovery from the original subtitles before bulk conversion; the command will not guess.

**Automatic archive upgrades are temporarily disabled by default.** CI and `../deploy` publish only the requested
targets, without release pauses, archive rewrites, or client-version activation. Their one internal call reads
`minimumClientVersion` first: if the archive isn't migrated to layers, or that read fails, the release refuses, naming
`LEARNSUBS_AUTO_UPGRADE`, because a site on an unmigrated archive opens no entry.
A web-only release deploys Convex and the website, verifies the served build, and does not need Modal credentials.
Pipeline deployment runs only for Python source/dependency changes or an explicit `pipeline`/`all` request;
changes to shared deployment scripts do not trigger it. Manual `library:upgrade` commands remain available with a
suitable key.

To restore automatic upgrades, grant the deploy key `deployment:functions:runInternalQueries`,
`deployment:functions:runInternalMutations`, and `deployment:functions:runInternalActions`, then set the GitHub
repository variable `LEARNSUBS_AUTO_UPGRADE=true` (or that environment variable for a local release).

With upgrades enabled, CI and `../deploy` use the same ordered release runner: deploy additive backend/build, preview, pause job starts,
drain active generation, apply all free upgrades, open the archive again if the pass upgraded anything, deploy pipeline
then frontend, verify the served build, and resume. Any blocked archive prevents publication. Ordinary releases skip
already-current archives. The first versioned release deploys both targets even when only one was requested, so all
deployment credentials must be configured. Old tabs keep viewing through `timingsKey` until Task 10. New jobs need format
4 as soon as the Convex functions are live, whatever the release has reached, so the old site can view but can't make if a
release fails. The player itself contains no legacy-format rendering branches.

When upgrades are enabled, the owned release pause is removed in `finally` on ordinary failures and handled termination signals; CI also runs
an always-run cleanup step. If the runner is killed outright or loses backend
access, check that the old release is no longer running and remove only its printed pause owner:

```sh
npm run library:upgrade -- --end-release release-OWNER-FROM-LOG
```

This leaves the manual site lock unchanged. Do not use `--activate` for recovery; a normal successful rerun activates
the new client version after verification. Future format changes must retain earlier migration functions and fixtures,
add an adjacent free migration (or explicitly mark paid regeneration as blocked), and update both writer and validator.

### The layers release: runbook

For the one release that moves the archive to layers. Delete this section at Task 10. Every command below runs from `web/`,
in a shell prepared with this. `env` holds `CONVEX_DEPLOY_KEY` but not the URL, as `../deploy` also assumes:

```sh
set -a; . ../env; set +a
export PUBLIC_CONVEX_URL=https://usable-guineapig-437.convex.cloud
```

**Before pushing**

1. `gh variable set LEARNSUBS_AUTO_UPGRADE --body true`, and check the deploy key has the internal-function permissions
   above. With upgrades off, the release stops at its first step.
2. `npm run library:precheck`. It runs the real split and comparison over every entry, using the functions live today,
   and writes nothing. It prints a count, then a number and reason for each blocked entry, and exits nonzero if any is
   blocked. It stops working once this release's Convex functions are live. Resolve blocked entries (below) before
   pushing. For `library:retire`, use a checkout at `origin/main` with this release not yet in it, prepared the same way:
   that one asks for version 3, while this commit's asks for 4, which the live functions refuse with `Unsupported target
   learnsub version`. After a push, during preflight, use this release's `library:retire`.
3. `npx convex run --prod settings:set '{"lockAll": true}'`, or the console.
4. `npm run library:upgrade -- --wait-idle`, to wait until no job is running.

After a successful release, clear the lock: `npx convex run --prod settings:set '{"lockAll": false}'`. Nothing else
clears it.

**What to expect**

- Viewing has no gap: the old site reads `timingsKey`, which the migration leaves alone, and the new site reads layers,
  which exist before it goes live.
- Making is off from the Convex deploy until the pipeline step finishes, because `jobs.create` and `jobs.start` refuse a
  job below format 4. An open tab on the old site gets a reload message, and can make again once it loads the new site.
- After a failed release, the old site can view but can't make until a retry succeeds. Rerun from the Actions tab, or
  with `../deploy all`. Migrated entries are skipped. A local `../deploy all` also needs `LEARNSUBS_AUTO_UPGRADE=true`,
  `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`, `MODAL_TOKEN_ID` and `MODAL_TOKEN_SECRET` exported first: none are in `env`.

**A blocked entry during preflight**

The release has stopped with the new Convex functions live, nothing paused and the old site still up. A rerun picks up
where it left off. `Entries that can't be opened: N` comes from the `library:retire` list, and the rest come from the
report, by reason:

| Reason | Meaning | By hand |
|---|---|---|
| `Missing retained original file key`; `Only a sealed learnsub ...`; `Missing embedded subtitle text ...` | It can't become sealed layers. | `npm run library:retire`, read the list, then `--apply --entries` the numbers. |
| `Could not read ...`; `Could not decrypt or decode ...`; `The retained key does not open ...` | A failed read or the wrong secret. May pass. | Run again. Check `LIBRARY_KEY_SECRET`, and never rotate it. If it stays, see `unreadable` above. |
| `... exceeds the 64 MiB migration limit` | The file is over the limit. | Raise the limit in `upgrade-library.ts` if the size is real. |
| `Stored version disagrees with file version` | The entry's `formatVersion` isn't the file's. | Correct `formatVersion` on the entry in the dashboard to the file's version. |
| `The entry and its learnsub disagree on the audio track (file N, entry M)` | No layer stores the track, and viewers would read the entry's. The old client read the file's. | Set `audioTrack` on the entry to the file's value in the dashboard, unless you know the file is wrong. |
| `No layer can keep this learnsub's subtitle offset` | A non-zero offset in the file would be lost. `openEntry` has always replaced it with the `files` row's value or 0, so viewers don't see it today. | Decide whether to drop it. If so, remove that line from `layered` for this release and push. |
| `Learnsub doesn't fit layers: ...`; `Invalid learnsub: ...` | The file holds something the split can't give back exactly, such as different times for a word from an old addition. | Teach `splitTimings` and `learnsubs/layers.py` that shape, with a test, and push. Or take the entry out (below). |
| `Assembled layers differ from the original learnsub` | A bug in split, assemble or sealing. | Fix the code. Never bypass the check. |
| `Source changed; retry the entry`; `Output was not prepared ...` | Something moved during the pass. | Run again. |

`library:retire` refuses an entry whose old file opens, so such an entry can only come out by
`npx convex run --prod entries:remove '{"no": 26}'`. Removing it deletes the retained key: its object stays in R2, but
only someone with the original video can open it again. Regenerating it costs money, so try the other routes first.

**Going back: the Worker only**

Try this first. `npx wrangler rollback --config wrangler.jsonc` returns to the previous Worker version, and Convex and
the pipeline stay as they are. It needs Cloudflare auth (`CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`), which isn't in
`env`. Not run in this repository, nor has the old client been run end to end against the new
functions.

- Works: migrated entries open through the old client, since `timingsKey`, its object and `entries.timingsUrl` are
  untouched until Task 10.
- Doesn't work:
  - Entries made since the release: they have no `timingsKey`.
  - Glosses added since the release: they exist only as layers, so the old file doesn't have them.
  - Making: `jobs.create` refuses format 3, and `jobs.addTranslation` now takes `sourceId`.

**Going back: a full revert**

A plain `git revert` stops being deployable once anything publishes, because the old schema requires `entries.timingsKey`
and doesn't know `jobs.sourceId` or `upgradeAttempts.objects`. Either:

- **Clear the data first, while the new functions are live:**
  - Remove every entry with no `timingsKey` with `entries:remove`. Those entries are lost, and regenerating them costs money.
  - Clear `sourceId` on every job that has it.
  - Delete the `upgradeAttempts` rows.
  - Then deploy the revert.
- **Or revert while keeping the new optional fields:** keep `sources`, `translations`, `jobs.sourceId`,
  `upgradeAttempts.objects` and an optional `timingsKey` in the schema, and make the old code typecheck against that.
  Entries made since still won't open.

Either way, also:

- Set `npx convex env set PIPELINE_FORMAT_VERSION 3 --prod`: the old code reads 4 as 1, and `/get` would say it's updating.
- Set `minimumClientVersion` back to 3 in the dashboard, if the release activated: format 3 jobs are refused otherwise.
- Redeploy the old pipeline. It can't report layers, and the new one can't serve old jobs.

Unverified: whether Convex accepts a schema that drops `sources` and `translations` while they hold rows. If the deploy
refuses, clear those tables in the dashboard first.

**Going forward again after a revert**

Clear `sources` and `translations` first, because `upgrades.ts` treats any source row as migrated, and the old file may
have changed since. Objects under `learnsubs/layers/` are left unreferenced, and nothing deletes them. Run
`library:precheck` again, as the live functions are the old ones once more. Then follow the steps above from the start.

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
relay" in the session bar; while they bring it, `cowatch:relays` hands it to the session's online members, read
from the bringer's account each time it's asked, so switching it off, leaving, losing control or clearing it on
`/you` stops new handouts at once. Keeping the password safe is a matter of trust between the bringer and whoever
they give the session link to.

Each browser probes its NAT mapping against STUN when it joins. A link asks for relays when that mapping varies per
destination (a symmetric NAT), and on the second attempt of any dial and that attempt's lanes; otherwise it uses
STUN only. ICE gets every brought relay at once (at most four, asked for again after 30 s) and still prefers direct
pairs. The mesh never dials between two symmetric NATs, which can't connect directly, unless someone brought a
relay; then it dials such pairs last. Diagnostics name relays by position, never by host, and never carry credentials.

`npm test` covers framing limits, signalling readiness/acknowledgements, error redaction, close/backpressure
cleanup, relay checks and handouts, and the mapping probe. Against a local development server and backend:

```sh
PLAYWRIGHT_TEST_BASE_URL=http://127.0.0.1:5173 npx playwright test e2e/cowatch.spec.ts e2e/transport.spec.ts e2e/peer-relay.spec.ts --workers=1
```

The transport tests import development source modules (use Vite, not the static preview). They exercise real
data channels in both directions with a 64 KiB negotiated message limit, exact byte reconstruction, delayed
and out-of-order ICE, reversed negotiation after failure, and forwarding through a partially buffered peer in
isolated browser contexts. Seed checks cover source departure, cache recovery, incomplete/truncated metadata
and storage failure. Session tests also cover metadata-transfer reconnection and copyable redacted diagnostics.
