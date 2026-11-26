# Original Title Fallback Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** When Wikidata marks no title native, the label in the recording's spoken language becomes the work's native title, for new links and for works already linked.

**Architecture:** One pure function in `src/lib/library/metadata.ts` marks the title. `resolveIdentity` applies it when provider metadata is attached. The library pass's `buildRow` applies it to an existing work from its earliest entry's language, and raising `LIBRARY_VERSION` makes the next release run that pass over every work.

**Tech Stack:** SvelteKit + Convex, vitest, convex-test.

**Spec:** `docs/superpowers/specs/2026-11-26-original-title-fallback-design.md`

## Global Constraints

- The cached provider data (`metadataEntities`) is never changed; only the work's snapshot (`works.metadata`) is.
- A work whose metadata already marks any title native is never changed.
- No new translatable messages; no new public Convex functions.
- Run from `web/`. Worktree: take `PUBLIC_CONVEX_URL` from the base checkout's `web/.env.local` for vitest.

## Review Focus

1. Admin re-enrich of a work through a later dub entry: the original must stay the language already marked native, not become the dub's (Task 2 test).
2. A series: the earliest entry across all its episodes decides, not the first episode's first entry by id (Task 3 builder note).
3. A work whose earliest entry's language has no label: left unchanged on every sync, and a later entry in another language doesn't change it (Task 3 test).
4. `mul` labels (Wikidata's "multiple languages") never become native (Task 1 test).
5. Chinese: `yue` prefers a `yue`/`zh-yue` label, then exact `zh`, then a regional `zh-*` (Task 1 tests).

---

### Task 1: `withSpokenOriginal`

**Files:**
- Modify: `src/lib/library/metadata.ts` (beside `displayTitles`)
- Test: `src/lib/library/metadata.spec.ts`

**Interfaces:**
- Produces: `export function withSpokenOriginal<M extends Pick<WorkMetadata, 'titles'>>(metadata: M, spoken?: string): M`. It returns the **same object** when nothing changes, so callers can test `next !== metadata`.

- [ ] **Step 1: Write the failing tests** in a `describe('withSpokenOriginal')`:

```ts
const world = { titles: [{ language: 'en', text: 'Another World' }, { language: 'mul', text: 'Another World' }, { language: 'zh', text: '世外' }, { language: 'vi', text: 'Vùng đất luân hồi' }] };
it('marks the label in the spoken language native', () => {
	const m = withSpokenOriginal(world, 'yue');
	expect(m.titles.filter(t => t.native).map(t => t.text)).toEqual(['世外']);
	expect(displayTitles(m, 'en')).toEqual({ title: '世外', localized: 'Another World' });
});
it('prefers a label in the variety, then zh, then a regional zh', () => {
	expect(withSpokenOriginal({ titles: [{ language: 'zh', text: 'A' }, { language: 'yue', text: 'B' }] }, 'yue').titles.find(t => t.native)?.text).toBe('B');
	expect(withSpokenOriginal({ titles: [{ language: 'zh-hk', text: 'A' }, { language: 'zh', text: 'B' }] }, 'yue').titles.find(t => t.native)?.text).toBe('B');
	expect(withSpokenOriginal({ titles: [{ language: 'en', text: 'A' }, { language: 'zh-hk', text: 'B' }] }, 'yue').titles.find(t => t.native)?.text).toBe('B');
});
it('leaves metadata alone that has a native title, no spoken language or no label in it', () => {
	const native = { titles: [{ language: 'ja', text: '映画', native: true }, { language: 'zh', text: '电影' }] };
	expect(withSpokenOriginal(native, 'yue')).toBe(native);
	expect(withSpokenOriginal(world, undefined)).toBe(world);
	expect(withSpokenOriginal(world, 'ja')).toBe(world);
});
it('never marks a mul label', () => {
	expect(withSpokenOriginal({ titles: [{ language: 'mul', text: 'X' }, { language: 'en', text: 'X' }] }, 'en').titles.map(t => [t.language, !!t.native])).toEqual([['mul', false], ['en', true]]);
});
```

- [ ] **Step 2: Run, expect FAIL** (`withSpokenOriginal` not exported): `npx vitest run src/lib/library/metadata.spec.ts`

- [ ] **Step 3: Implement.** Order of preference: a title whose `language` equals `spoken`; then one with `normalizeLanguage(language) === normalizeLanguage(spoken)`; then, when `isChinese(spoken)` and spoken isn't `zh` itself, a title tagged exactly `zh`, then any whose primary subtag is `zh`. Skip titles whose language normalizes to one of `NO_LANGUAGE_CODES`. Mark only that one title `native: true`, keeping its order. `normalizeLanguage`, `isChinese`, `NO_LANGUAGE_CODES` and `primarySubtag` come from `../languages`. Add a short doc comment saying why (Wikidata items with no P1476 or P364).

- [ ] **Step 4: Run, expect PASS.** Same command.

- [ ] **Step 5: Commit** `src/lib/library/metadata.ts` and its spec.

### Task 2: Attaching provider metadata

**Files:**
- Modify: `convex/identity.ts` (`resolveIdentity`), `convex/jobs.ts:136`, `convex/library.ts` (`applyIdentity`, ~352)
- Test: `convex/metadata-identity.spec.ts`

**Interfaces:**
- Consumes: `withSpokenOriginal` (Task 1).
- Produces: `resolveIdentity(ctx, a: IdentityDraft, enrichExisting = false, spoken?: string)`.

- [ ] **Step 1: Write the failing tests** in `convex/metadata-identity.spec.ts`, using its `job`/`modules` fixtures. Use a provider entity whose titles are `en`/`mul` "Another World", `zh` 世外, none native (`{ ...manualMetadata('Another World'), kind: 'movie', qid: 'Q2', titles: [...] }`):
  - `it('takes the label in the recording's language as the native title when the provider marks none')`: `api.jobs.create` with `{ ...job, lang: 'yue', identity: { kind: 'movie', title: 'Another World', qid: 'Q2' } }`. Expect the job's `title` and the work's `title` to be `'世外'`, the work's `metadata.titles.find(t => t.native)?.text` to be `'世外'`, and the `metadataEntities` row's `data` to equal what was inserted.
  - `it('keeps the original language when an admin enriches through a dub')`: create the work as above (lang `yue`). Then insert an entry `{ lang: 'en', workId, ... }` with `add`, call `internal.library.applyIdentity` with that entry, `{ kind: 'movie', title: 'Another World', qid: 'Q2' }` and `enrich: true`. Expect the work's title to still be `'世外'`, with the `en` title not native.

- [ ] **Step 2: Run, expect FAIL**: `npx vitest run convex/metadata-identity.spec.ts`

- [ ] **Step 3: Implement.** In `resolveIdentity`, the provider metadata becomes `withSpokenOriginal(preserveRomanizationChoices(provider.data, root?.metadata), keep ?? spoken)`. `keep` is the language of `root.metadata`'s native title when `root.metadata?.qid === a.qid` (the snapshot being replaced already chose one). Do this before `title`, `search` and the fields are worked out. `jobs.ts` passes `a.lang`, and `applyIdentity` passes `entry.lang`. `confirm` is unchanged.

- [ ] **Step 4: Run, expect PASS**, plus the rest of the file and `convex/identity.spec.ts`: `npx vitest run convex/metadata-identity.spec.ts convex/identity.spec.ts`

- [ ] **Step 5: Commit.**

### Task 3: Works already linked (library pass)

**Files:**
- Modify: `convex/library.ts` (`buildRow` ~102, `LIBRARY_VERSION` ~247 → `2`), `convex/library-version.json`
- Modify: `docs/superpowers/specs/2026-11-26-original-title-fallback-design.md` ("Works already linked": the release's library pass, not a hand-run mutation)
- Test: `convex/library-version.spec.ts`

**Interfaces:**
- Consumes: `withSpokenOriginal` (Task 1).

- [ ] **Step 1: Extend the fixture** in `'the rows match LIBRARY_VERSION'`. After the Spirited Away film, insert a work `'world'`: `{ kind: 'movie', title: 'Another World', wikidataId: 'Q136691804', year: 2025, search: 'another world', updatedAt: 1, metadata: {...} }`, with the three titles from Task 1, none native, and the other fields as Spirited Away's but empty. Add `entry(t, 7, 'yue', world)` then `entry(t, 8, 'en', world)`, named `'world entry yue'`/`'world entry en'`. Add a work `'nolabel'` the same way but with only an `en` label, and `entry(t, 9, 'ja', nolabel)`. After `built`, add:

```ts
expect(built.entries.filter(e => e.no === 7 || e.no === 8).map(e => e.title)).toEqual(['世外', '世外']);
expect(built.entries.find(e => e.no === 9)?.title).toBe('Another World');
```

  (`nolabel`'s title text is `'Another World'` too.) Also assert the `world` work's `metadata.titles` has exactly one native title, 世外.

- [ ] **Step 2: Run, expect FAIL** on the new expectations: `npx vitest run convex/library-version.spec.ts`

- [ ] **Step 3: Implement in `buildRow`.** For a root work with `metadata`, collect the root's and its episodes' entries first. Take the one with the lowest `no` and apply `withSpokenOriginal(root.metadata, earliest.lang)`. If that returns a new object, patch the root with `{ metadata, title: displayTitles(metadata).title, updatedAt: Date.now() }` and continue with the re-read root, so `identityTitle` and `entryFields` see it. Then do the existing per-entry loop unchanged. Raise `LIBRARY_VERSION` to `2`. In the comment above it, add one line saying that 2 marks the spoken-language original title (this plan's spec).

- [ ] **Step 4: Run.** The expectations pass and the hash check fails, printing the new `{ version: 2, hash }`. Write that into `convex/library-version.json` and run again: PASS. Then `npx vitest run convex/library.spec.ts convex/library-version.spec.ts`: PASS.

- [ ] **Step 5: Update the spec's "Works already linked" paragraph and commit.**

### Final check

- [ ] `npm run check` reports 0 errors (in a worktree, only the two known symlink `$types` errors), and `npm test` passes.
- [ ] Hand-off: `web` is ready to commit and push. On release, `deploy-release.ts` runs `library.releaseRebuild`, which runs the pass because `LIBRARY_VERSION` changed, and that fixes `/library/m578gkey883t12p7q9bsygys4n8jwk3n`. Check that page after the deploy.
