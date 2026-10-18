# Versioned learnsubs implementation plan

Approved in conversation: one current player format, permanent adjacent free migrations, separate optional gloss, resumable library upgrades in CI, block release on incomplete upgrades. No paid regeneration or mandatory gloss.

## Shared contract

`CURRENT_VERSION = 2`. The JSON envelope remains `format: "learnsub-timings"`, with `version: 2`, `lang`, optional `audioTrack` and `subtitleOffsetSeconds`.

`source: { cues: [startMs, endMs, crc][], texts?: (string | null)[] }`.

`translations: { english?: Translation, gloss?: Translation }`, with at least one present.

`Translation = { cues: [startMs, endMs, crc][], texts?: (string | null)[], units: TimingUnit[], provenance: "provided" | "generated" | "unknown" }`.

`TimingUnit` retains v1 fields `start`, `end`, `src`, `en`, `influence`, and optional `read`. Source word refs always index shared source cues; English refs index this translation's cues. Different translations retain independent unit grouping and influences. Default translation English else Gloss.

Migration module `web/src/lib/learnsub/versions.ts` exports `CURRENT_VERSION`, `TranslationKind`, `Timings`, `LegacyTimings`, `upgradeTimings(raw, context?: { generated?: string[]; audioTrack?: number }): Timings`, `validateTimings(raw): asserts raw is Timings`, `defaultTranslation(t): TranslationKind`. v1 generated-en provenance moves the entire English track to gloss; otherwise English with unknown provenance unless explicitly known provided. No guessing from text. Missing embedded text is valid (legacy reconstruction); malformed spans/dimensions/unknown versions fail. No version means legacy v1 only if shape validates.

`web/src/lib/render/timings.ts` re-exports current Timings and implements `rebuild(t, subs=[], selection=defaultTranslation(t))` returning the existing `match`/`texts` result for the selected translation, plus current rebuilt Learnsub with all reconstructed translations. `withTexts(t, subs)` returns v2 with reconstructed texts in every present track. `hasTexts(t)` indicates source and every translation include text arrays. `learnsubAss(t,subs,theme,selection?)` renders selected translation.

Rebuilt Learnsub keeps `units` (default selected units for renderer compatibility), and adds `version:2`, `translations: Partial<Record<TranslationKind, Unit[]>>`. Normalize old cached/co-watch metadata before the player; no version branches in Player. Switching translates only, preserving media position/audio offset; ASS selected translation+offset; JSON both tracks.

## Work packages

1. Core (root): permanent v1 migration and validators, reconstruction, sealed load boundary, unit fixtures; shared browser/admin migration implementation. Tests first.
2. Pipeline: explicit generateGloss, keep English, separate gloss.srt, reuse alignment, independent pairing/influence, v2 export, offline Python tests. Own learnsubs/ and tests/.
3. Frontend: creation option forwards generateGloss and keeps English input, current format watch/job/cowatch normalization, English/Gloss selection, downloads; update relevant browser tests. Own routes/components except core timings/build/sealed.
4. Backend: revisions and protected independent entry keys; optional version on timingsUrl (omitted=v1), internal inventory/prepare/commit actions for CLI, source CAS, immutable output keys, pause/drain/release gate, jobs version+generateGloss dispatch, retain key independently of fingerprints. Own convex/.
5. Root integration: Node admin runner (preview default, apply, entry filter, require-current, concurrency2), staged uploads+validation using shared migrations, deployment script/CI ordering, no-op ordinary releases, docs and full verification/review.

## Backend/CLI boundary

Internal functions in `convex/upgrades.ts`: `inventory({version:2,entry?:number,cursor?:string})` paginates with `{entries:[{id,no,version,timingsKey,sealed,generated?,audioTrack?,ready:boolean}],cursor:null|string}`; `prepare({entryId,version:2})` returns `{sourceKey,sourceVersion,sourceUrl,sealed,key?:string,generated?,audioTrack?,uploadUrl,outputKey}`; `commit({entryId,version:2,sourceKey,outputKey,sha256})` records verified revision via CAS/idempotence; root runner downloads and independently validates before uploading and commit. Prepare unwraps keys only in authenticated internal admin call, never publicly or in logs. Missing original key blocks. Entries lacking full text block bulk upgrades (local files may reconstruct). Existing entryMedia keys fallback permitted. Unsealed old entries remain unsealed, no key invention. Preserve original object/version revision. `beginRelease({version})` acquires deployment-only lock; `releaseStatus({})` reports active jobs; `endRelease({})` restores availability; release lock separate from manual lockAll. Details may be refined with recorded rulings.

## Deployment and acceptance

Tests/backend additive deploy, preflight, pause starts/drain active generation, free upgrade+require-current, pipeline/frontend deploy, production verification, always release owned pause. Immutable v1 revisions remain accessible while v2 staged. Both source filters include shared format/migration files. No library updates on this implementation turn; deployment remains separate action.

Cover source/English/gloss data preservation, unknown provenance, strict validation, offsets/readings, load auto conversion, encrypted migration, missing keys/text, interrupts/retries/duplicate commits/stale source, CI failures. All initial upgrades run offline with model/audio services absent. Python commands use uv.

## Implementation refinements

- Preserve a negotiated v1 writer in the pipeline during rollout so an unsuccessful frontend deployment can resume
  the old site. Jobs request v2 explicitly; activate the minimum client version only after frontend verification.
- Unicode word spans are codepoints, matching Python, including non-BMP characters.
- Manual and CI releases share one runner. On initial activation, either target request deploys both targets.
- Interrupted release pauses have an explicit owner and manual recovery command; no automatic expiry can resume
  job starts halfway through a live migration. Ordinary failures release the owned pause in `finally`.

## Verification record

Implementation reviewed across format, pipeline, backend, UI and rollout boundaries. Regression coverage includes
historical protected publication, incomplete-text recovery, v1 reads during failed rollout, selected-track ASS offsets,
and termination of deployment subprocess descendants before restoring job starts. Full unit suite, offline Python
contract tests, frontend/Convex/script type checks and production build pass. Browser scenarios cover creation,
ordinary playback, both translation tracks, exports, co-watch metadata and historical archives. No live migration
or deployment was performed during implementation.
