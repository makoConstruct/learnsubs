# Taiwan wording preference Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A viewer chooses on the profile page to read Chinese in Taiwan's wording (or not); the choice is kept in the
browser and decides which Chinese gloss is shown first, offered in the player, and made for a new learnsub.

**Architecture:** A three-state preference in `web/src/lib/native-language.svelte.ts` feeds the existing
`readerRegion()`; the profile's native-language list gains one option per region of a language; the watch page and the
Get form read `readerRegion()`; `jobs.create` accepts the `targetRegion` the rest of the server and the pipeline
already carry.

**Tech Stack:** SvelteKit 5 (runes), TypeScript, Convex, vitest (with convex-test), Playwright; a Python offline test.

**Spec:** `docs/superpowers/specs/2026-11-25-taiwan-wording-preference-design.md`

## Global Constraints

- No file under `web/src/lib/i18n/messages/` changes. No new `t('...')` key. A message may be given a different
  argument value, never different arguments.
- Real money: nothing on the path from the Get form to `jobs:create` may send a language, region or audio track other
  than what the form shows. No change to prices, estimates, admission or the ledger.
- The only server change is `jobs.create`'s new optional argument and the comments it makes false. No change under
  `learnsubs/` but a test. No public Convex function added.
- No region is named in code: read the registry (`info(code).regions`, `isRegion`). `'TW'` appears only in tests.
- `localStorage`: a browser without the new key `native-region` behaves exactly as today. Its values are a region code,
  `none`, or absent; anything else reads as absent.
- Tests first, watched failing. In `web/`: `PUBLIC_CONVEX_URL="$(grep '^PUBLIC_CONVEX_URL=' /Users/jmz/git/learnsubs/web/.env.local | cut -d= -f2-)" npm test`
  and `npm run check` (known noise: three false `./$types` errors and one Chat.svelte warning). Python: `./deploy --test`
  runs the offline suite.
- One commit per task part, the message one full sentence saying what now happens and why; no attribution; no push.
- The owner reads only English: an English gloss beside any Chinese in a report.

## Review Focus

1. A browser with no `native-region`: `zh-TW` still gets Taiwan's gloss first and now shows the Taiwan option selected;
   `zh-CN`, `zh-HK` and `en-US` are exactly as before, in the profile, the player and what the Get form sends.
2. A `zh-TW` browser that chose 繁體中文 "Traditional Chinese": no region anywhere, and none sent to `jobs:create`.
3. A Taiwan reader whose script is simplified (pressed the player's switch, or chose 简体中文): no region in force;
   back to traditional, Taiwan's again, without having chosen it anew when it came from the browser or was kept.
4. A region kept for Chinese, then the native language changed to English: no region in force, none sent; back to
   Chinese, the kept region applies again.
5. The player's switch pressed on a film with both Chinese glosses: the gloss shown changes and the kept
   subtitles-or-gloss preference survives; on a film with one, nothing but the script changes.

---

### Task 1: the preference and the profile's list (design "The preference", "The profile's list")

**Files:**
- Modify: `web/src/lib/native-language.svelte.ts`, `web/src/routes/you/+page.svelte`
- Test: `web/src/lib/native-language.spec.ts`; `web/e2e/traditional-site.spec.ts`, `web/e2e/taiwan-gloss.spec.ts`

**Interfaces (produces, in `native-language.svelte.ts`):**
- `chosenRegion(): string | null | undefined`: the region kept (`'TW'`), `null` where `none` is kept, `undefined`
  where nothing (or junk) is.
- `setRegion(region: string | null | undefined): void`: keeps a code, `none` for `null`, forgets for `undefined`.
- `readerRegion(): string | undefined` (same name and shape as today): `chosenRegion()` when not `undefined` (`null`
  gives none), else the browser tag's region as today; in every case only when `isRegion(nativeLanguage.code, region)`
  and `info(nativeLanguage.code).regions[region].script === readerScript()`.
- `nativeOptions()` items gain `region?: string`; a language with `catalogues` and `regions` has, after its script
  options, one option per region: `value` `langTag(code, regionScript) + '-' + region` (`zh-Hant-TW`), `script` the
  region's, `region`, names from `languageNames(value)`.
- `nativeOption()`: the region option's value when `readerRegion()` gives one, else as today.
- `chooseNative(option: { code: string; script?: HanScript; region?: string })`: a region option sets language, script
  and region; a script option of a language with `regions` sets language, script and `setRegion(null)`; any other
  option leaves the region alone.
- `resetNativeLanguage()` also `setRegion(undefined)` when the language left has `regions`; `nativeChosen()` is true
  when a region is kept (not `undefined`) for a language with `regions`.

- [ ] **Step 1: failing tests** in `native-language.spec.ts` (the file already fakes `navigator.languages` and
  `localStorage`; follow it). With native `zh`:

| browser | `native-region` | `chineseScript` | `readerRegion()` | `nativeOption()` |
|---|---|---|---|---|
| `zh-TW` | absent | absent | `'TW'` | `'zh-Hant-TW'` |
| `zh-TW` | `none` | absent | `undefined` | `'zh-Hant'` |
| `zh-TW` | absent | `Hans` | `undefined` | `'zh-Hans'` |
| `zh-CN` | absent | absent | `undefined` | `'zh-Hans'` |
| `zh-CN` | `TW` | absent | `undefined` (reads simplified) | `'zh-Hans'` |
| `zh-CN` | `TW` | `Hant` | `'TW'` | `'zh-Hant-TW'` |
| `zh-HK` | absent | absent | `undefined` | `'zh-Hant'` |
| `zh-TW` | `XX` (junk) | absent | `'TW'` | `'zh-Hant-TW'` |

  With native `en` and `native-region` `TW`: `readerRegion()` is `undefined`. And: `nativeOptions()` holds
  `zh-Hans`, `zh-Hant`, `zh-Hant-TW` adjacent in that order, the third's `own` 繁體中文（台灣） and `english`
  "Traditional Chinese (Taiwan)" (as `Intl` gives them; skip the name assertion where the runtime lacks the data, as
  the file's other name tests do); `chooseNative` of the third keeps `TW` and `Hant`; of `zh-Hant` keeps `none`; of
  `de` after `TW` leaves `TW` kept; `resetNativeLanguage()` from `zh` forgets it; `nativeChosen()` is true with only a
  region kept.
- [ ] **Step 2:** run, see them fail.
- [ ] **Step 3:** implement. Profile page: the list's `onchange` passes the option to `chooseNative` as today; labels
  come from the same function as the other options.
- [ ] **Step 4:** e2e expectations (`traditional-site.spec.ts`: the native list now has three Chinese options; a
  `zh-TW` browser has the Taiwan one selected and `<html lang>` unchanged; choosing 繁體中文 keeps `none`).
- [ ] **Step 5:** `npm test`, `npm run check`; commit.

### Task 2: the player offers the reader's wording (design "What reads it" 1 and 2)

**Files:**
- Modify: `web/src/routes/watch/+page.svelte`; `web/src/lib/render/Player.svelte` and
  `web/src/routes/job/[id]/+page.svelte` only if Review Focus 5 needs it
- Test: `web/e2e/taiwan-gloss.spec.ts`; `web/src/lib/learnsub/gloss-languages.spec.ts` if a pure helper is added

**Interfaces:**
- Consumes: `readerRegion()` (Task 1).
- Produces: where the unasked offer's tag is decided (`missingTag`, `watch/+page.svelte` about :245): with
  `nativeMissing`, `translationTag(nativeLanguage.code, readerRegion())` when `glossOptions` holds it, else
  `nativeLanguage.code`. A pure helper `offeredTag(options: readonly string[], language: string, region?: string): string`
  in `gloss-languages.ts` is the place for it, with unit tests.

- [ ] **Step 1: failing tests.** Unit: `offeredTag(['zh', 'zh-TW', 'ko'], 'zh', 'TW')` → `'zh-TW'`;
  `(['zh', 'ko'], 'zh', 'TW')` → `'zh'`; `(['zh', 'zh-TW'], 'zh')` → `'zh'`. e2e (`taiwan-gloss.spec.ts`, which already
  fakes entries with Chinese glosses): a Taiwan reader on a film with nothing in Chinese is offered "Add a gloss in
  Chinese (Taiwan)" unasked; a `zh-CN` reader "Add a gloss in Chinese"; a Taiwan reader on a film with both glosses is
  shown Taiwan's, pressing the script switch to simplified shows the mainland one and back shows Taiwan's, with the
  kept `translation-preference` unchanged across the presses.
- [ ] **Step 2:** run the unit test, see it fail; run the e2e spec (a dev server will be named in the dispatch) and
  see the new cases fail.
- [ ] **Step 3:** implement. Read how `Player.svelte` (about :132-150), `watch/+page.svelte:95` and
  `job/[id]/+page.svelte:96-98` re-choose the translation when `readerRegion()` changes; make only the change Review
  Focus 5 needs, if any, and say what you found.
- [ ] **Step 4:** `npm test`, `npm run check`, the e2e spec; commit.

### Task 3: a new learnsub's gloss in the reader's wording (design "What reads it" 3, "The server")

**Files:**
- Modify: `web/convex/jobs.ts` (`create`, and the comments at `publishTranslation` and the `translation` event that
  say only an added gloss has a region), `web/src/routes/get/+page.svelte` (`make()`, the `glossExplain` row)
- Test: `web/convex/jobs.spec.ts`; `tests/test_job_seams.py` (or the pipeline test file that already covers
  `target_region`); `web/e2e/library-creation.spec.ts` or `taiwan-gloss.spec.ts`

**Interfaces:**
- Consumes: `readerRegion()` (Task 1).
- Produces: `api.jobs.create` args gain `targetRegion: v.optional(v.string())`; refused with the existing
  `userError('make.reloadLanguage')` unless `isRegion(a.target, a.targetRegion)`; stored on the job by the existing
  spread.

- [ ] **Step 1: failing tests.**
  - `jobs.spec.ts` (beside the existing `addTranslation` region tests, about :589-652): `create` with
    `target: 'zh', targetRegion: 'TW'` stores it (`jobs.get` shows `targetRegion: 'TW'`); with `target: 'en',
    targetRegion: 'TW'` and with `target: 'zh', targetRegion: 'XX'` it rejects with `make.reloadLanguage` and inserts
    no job; without the argument the job has no `targetRegion`; for a job created with the region, a reported
    `translation` event of kind `gloss` with `region: 'TW'` publishes and one without a region is refused, and a
    `subtitles` event with no region publishes.
  - Pipeline: a job dict of `kind: "entry"` with `target: "zh", targetRegion: "TW"` passes validation and
    `target_region` returns `"TW"`; with `target: "en"` it raises.
  - e2e on the Get form: as a Taiwan reader (browser `zh-TW`, nothing kept) with no Chinese subtitles supplied, the
    gloss sentence reads "… in Chinese (Taiwan)" with "Chinese" as the subtitles' language, and `jobs:create` is called
    with `target: 'zh', targetRegion: 'TW'`; as the same browser with `native-region` `none`, the sentence says
    "Chinese" and the call has no `targetRegion`; as `en-US`, unchanged.
- [ ] **Step 2:** run, see them fail.
- [ ] **Step 3:** implement. In `make()` read the region once beside `target` (`const target = nativeLanguage.code,
  targetRegion = readerRegion()`), send it only when `isRegion(target, targetRegion)`, for a new film and for a new
  version in a family alike. The `glossExplain` row passes `languageName(native, region)` as `{link}`'s text and
  leaves `{language}` as it is.
- [ ] **Step 4:** `npm test`, `npm run check`, `./deploy --test`, the e2e spec; commit.
