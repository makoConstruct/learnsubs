# Wikidata identity implementation plan

User approved the detailed plan in chat and requested implementation.

**Goal:** Drop a file, review a supported identity, and Create; ambiguous matches require selection and unavailable lookups allow explicit unverified creation.

**Architecture:** Pure metadata normalization/ranking and portable metadata contracts; a persistent Convex request broker; transactional identity resolution at job creation; shared creation/admin picker; native-first library and export enrichment. Existing audio compatibility remains authoritative.

**Constraints:** Wikidata only, films and series; explicit file episode numbering; native/localized language-tagged titles; language and genre filter controls only; no artwork, automatic historical merges, pipeline timing version change, or deployment. Keep work IDs, entry URLs and legacy provider fields. Use uv for Python. User explicitly authorized execution; no additional approval gates.

## Tasks

- [x] 1. Metadata contracts, normalization, conservative ranking and backup round-trip tests. Files: `web/src/lib/library/{metadata,wikidata}.ts` and specs. Exact title plus corroboration; ambiguity/unknown types/missing data fail to manual selection. Runtime tolerance max(120 s, 5%).
- [x] 2. Convex broker and schema. Submit/status interfaces, shared cache and pacing, one request at a time, 1 s spacing, 25 pending maximum, 10 s HTTP timeout, two retries, Retry-After shared cooldown, recoverable lease. Search TTL 1 day, empty 15 min, entity 7 days. Test concurrency, cache/errors/recovery.
- [x] 3. Transactional identity and jobs. Draft selections refer to cached provider IDs, explicit existing IDs, or manual titles. No title-only merging. Job creation resolves identity and snapshot atomically. Test concurrent identity creation and invalid/stale choices.
- [x] 4. Shared picker and initial video probe. Debounced lookup, editable language/title/year/type, visible evidence, stale-result gates, explicit ambiguity choice, manual fallback and episode validation. Create confirms selected draft. Browser tests cover edits, fallback and creation.
- [x] 5. Library/admin and portable backups. Native-first display, aliases, language/genre filters, reviewed enrichment without automatic merge. Optional independently versioned media extension at load/export boundaries; leave frozen v2 timing core and pipeline untouched. Test old records, links and exports.
- [x] 6. Full unit/check/build and affected browser tests, documentation and independent review. No push/deploy.

## Review focus

- Dub language cannot identify origin; absent episode hints cannot prove film.
- Provider failure must never become a cached no-results response.
- Concurrent provider selections cannot create duplicate work identities.
- A late result cannot restore an invalidated draft; direct QIDs must be classified too.
- Export metadata must survive standalone import without leaking local IDs or compatibility secrets.

## Execution record

- Baseline: 283 unit tests pass. Feature branch `feat/wikidata-identity` created in place; existing untracked findings preserved.
- Ruling: user authorized implementing the reviewed chat plan, so no redundant design approval or worktree prompt. Work in the existing checkout on a feature branch.
- Ruling: retain optional metadata outside the frozen timing core; overlay archive metadata for backups, avoiding pipeline changes and sealed-object rewrites.

- Tasks 1–5 complete: metadata contracts/adapter/ranking, broker, atomic identity selection, shared picker/video runtime, library/admin and portable backups.
- Task 6 complete: 308/308 unit tests (42 files); npm run check (zero errors/warnings); Convex tsc; production build; git diff --check.
- Browser verification: picker 5, creation 5, library/admin 6, audio fingerprint 1, selected media 13, legacy backup round-trip 1 = 31 passed. Three selected-media cases skipped (HEVC decoder unavailable; two optional local-media fixtures absent).
- Live read-only Wikidata smoke: all 26 target/collision entities classified; 189 entities hydrated; native Spirited Away search and runtime-supported suggestion passed. Offline hydrated-pool ranking: 41/49 supported suggestions, zero incorrect; this does not measure live search recall.
- Final review: independent reviewer identified pending lookup scan and stale enriched episode labels. Indexed pending status, stored candidate QID references, and bounded entity batches to ten. Episode labels derive from the current series for library pages, job creation/completion and legacy admin relinking. Episode regression observed RED→GREEN, including sibling pages and job completion; final suite 308/308. Reviewer confirmed closure.
- Ruling: repository instructions leave the verified work uncommitted on feat/wikidata-identity for the user to commit/push. No deployment, historical merge, sealed-object rewrite or pipeline change. Existing findings file preserved.
- Release authorization: user subsequently requested committing the feature, fast-forwarding main and pushing it so GitHub CI deploys. This supersedes the earlier instruction to leave the work uncommitted; no local production credentials are required.
