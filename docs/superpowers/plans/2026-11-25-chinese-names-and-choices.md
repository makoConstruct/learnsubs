# Chinese names and choices Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A viewer sees Mandarin and Cantonese named apart, the Get form leads a learner of a Chinese variety to the
right learnsub, and the spoken Chinese line can be read in one script while the viewer's own language stays in another.

**Architecture:** All in `web/`. Pure functions change in `src/lib` (track choice, gloss offering, language names,
script rendering) with vitest specs; the Get, profile, archive, watch and player components call them. No catalogue
message, pipeline, Convex function or schema changes.

**Tech Stack:** SvelteKit 5 (runes), TypeScript, vitest, Playwright.

**Spec:** `docs/superpowers/specs/2026-11-25-chinese-names-and-choices-design.md`

## Global Constraints

- No file under `web/src/lib/i18n/messages/` changes. No new `t('...')` key. A message may be given a different
  argument value, never different arguments.
- No change under `learnsubs/`, `web/convex/` (other than what importing `web/src/lib/languages.ts` brings), or to
  anything that holds money.
- A value kept today in `localStorage` (`chineseScript`, `native-language`, `learning-language`) keeps its meaning.
- "Chinese variety" in code is never the literal `'yue'`: it is a spoken language with `isChinese(code)` other than
  `'zh'`. Tests include a made-up second variety.
- Tests first, watched failing. In `web/`: `PUBLIC_CONVEX_URL="$(grep '^PUBLIC_CONVEX_URL=' /Users/jmz/git/learnsubs/web/.env.local | cut -d= -f2-)" npm test`
  and `npm run check` (a worktree's symlinked `node_modules` gives two known false `$types` errors in svelte-check;
  report any other). Report how many tests ran and how many were skipped.
- No dev server, no e2e run, no paid or network call by an implementer; the controller runs e2e and screenshots.
- One commit per part, the message one full sentence saying what now happens and why; no attribution lines; no push.
- Scratch files go in the worktree's `work/chinese-names/<task>/`, never in `/tmp` or the base checkout.
- The owner reads only English: an English gloss beside any non-English text in a report.

## Review Focus

1. A browser that kept `chineseScript` before this change and has no `spokenChineseScript`: every line draws as it
   did. (Task 6: `spokenLineScript` falls back to `readerScript()`; test it.)
2. A file with two tracks that say only Chinese, Cantonese chosen: choosing the other track by hand keeps Cantonese;
   choosing Cantonese by hand keeps the track. (Task 4.)
3. The site's display tags (`zh-Hans`, `zh-Hant`, `yue-Hant`, `sr`, `sr-Latn`) and Convex (no display tag set, so
   `en`) all resolve in `spokenName`. (Task 2.)
4. A language list whose "own" group is empty, or is the whole list: no separator, and no language twice. (Task 5.)
5. A learnsub made before layers had script renderings: the player's switch is hidden and `inScript` returns the same
   units. (Task 6.)

---

### Task 1: Chinese and Cantonese audio together are no dub; a gloss beside subtitles (design parts 3, 4)

**Files:**
- Modify: `web/src/lib/render/track-choice.ts` (`likelyDub`, its last line)
- Modify: `web/src/lib/learnsub/gloss-languages.ts` (`glossLanguages`)
- Test: `web/src/lib/render/track-choice.spec.ts`, `web/src/lib/learnsub/gloss-languages.spec.ts`

**Interfaces:**
- Produces: `likelyDub` unchanged in signature. `glossLanguages(present: readonly { kind?: string; language: string; region?: string | null }[]): string[]`.
  A `present` item with no `kind` counts as a gloss (old callers and rows).

- [ ] **Step 1: failing tests.** In `track-choice.spec.ts`:

```ts
it('does not call Cantonese or Mandarin a dub for being in one file together', () => {
	expect(likelyDub('yue', [], ['yue', 'zh'])).toBe(false);
	expect(likelyDub('zh', [], ['zh', 'yue'])).toBe(false);
	expect(likelyDub('yue', [], ['yue', 'zh', 'eng'])).toBe(true);  // another language too: either could be the dub
	expect(likelyDub('ja', [], ['jpn', 'eng'])).toBe(true);          // unchanged
});
```

In `gloss-languages.spec.ts`:

```ts
it('offers a gloss in a language the source has only subtitles in', () => {
	expect(glossLanguages([{ kind: 'subtitles', language: 'zh' }])).toContain('zh');
	expect(glossLanguages([{ kind: 'gloss', language: 'zh' }])).not.toContain('zh');
	expect(glossLanguages([{ kind: 'gloss', language: 'zh' }])).toContain('zh-TW');
	expect(glossLanguages([{ language: 'en' }])).not.toContain('en'); // no kind: a gloss
});
```

  An existing test that expects subtitles to hide a gloss changes to match the design; `offeredUnasked`'s tests don't.
- [ ] **Step 2:** run both spec files, see the new tests fail for the expected reason.
- [ ] **Step 3:** `likelyDub`: in the last resort, count the Chinese languages (`isChinese`) as one. `glossLanguages`:
  build `has` from the items whose `kind` is not `'subtitles'`. Update both doc comments.
- [ ] **Step 4:** `npm test`, `npm run check`.
- [ ] **Step 5:** two commits, one per part.

### Task 2: `spokenName` (design part 6, the function)

**Files:**
- Read: `web/src/lib/spoken-names.json` (committed: `{ source, names: { zh: { <catalogue code>: { long, short } } } }`)
- Modify: `web/src/lib/languages.ts`, `web/src/lib/native-language.svelte.ts`
- Test: `web/src/lib/languages.spec.ts`, `web/src/lib/native-language.spec.ts`

**Interfaces:**
- Produces, in `languages.ts`:
  - `type NameForm = 'long' | 'short'`
  - `spokenName(code: string, form: NameForm = 'long'): string`: the table's name for `code` in the site's language,
    looked up by `displayLocaleNow()`'s full tag, then that tag without its last subtag repeatedly (`zh-Hans` → `zh`,
    `yue-Hant` → `yue`), then `en`; `languageName(code)` when the table has no entry for `code`.
  - `spokenList(codes: readonly string[], type: 'conjunction' | 'disjunction' = 'conjunction'): string`: as
    `languageList`, with `spokenName(code, 'short')`.
- Produces, in `native-language.svelte.ts`:
  - `spokenNames(code: string): { own: string; english: string; site: string }`, all short forms: `own` the table's
    entry keyed by `code` itself where there is one (`zh` → 普通话 "Putonghua"), else `languageNames(code).own`;
    `english` the table's `en`, else `languageNames(code).english`; `site` `spokenName(code, 'short')`.

- [ ] **Step 1: failing tests** in `languages.spec.ts` (set the display tag with `setDisplayLocale`, restore `'en'` after):

```ts
it('names Mandarin as a spoken language in the site\'s language', () => {
	expect(spokenName('zh')).toBe('Chinese (Mandarin)');
	expect(spokenName('zh', 'short')).toBe('Mandarin');
	for (const [tag, long, short] of [['de', 'Chinesisch (Mandarin)', 'Mandarin'], ['zh-Hans', '中文（普通话）', '普通话'],
		['zh-Hant', '中文（普通話）', '普通話'], ['yue-Hant', '中文 (普通話)', '普通話'], ['sr-Latn', 'mandarinski kineski', 'mandarinski kineski'],
		['sr', 'мандарински кинески', 'мандарински кинески'], ['xx', 'Chinese (Mandarin)', 'Mandarin']] as const) {
		setDisplayLocale(tag);
		expect(spokenName('zh'), tag).toBe(long);
		expect(spokenName('zh', 'short'), tag).toBe(short);
	}
});
it('names every other spoken language as languageName does', () => {
	for (const code of SPOKEN.filter((c) => c !== 'zh')) expect(spokenName(code)).toBe(languageName(code));
});
it('has both forms for every catalogue, and no comma in a name', () => {
	// catalogue codes: the files of src/lib/i18n/messages/*.json, read with node:fs
	for (const code of [...catalogueCodes, 'en', 'sr-Latn']) {
		const entry = table.names.zh[code];
		expect(entry?.long, code).toBeTruthy(); expect(entry?.short, code).toBeTruthy();
		expect(/[,،，]/.test(entry.long + entry.short), code).toBe(false);
	}
});
it('lists spoken languages by their short names', () => {
	expect(spokenList(['zh', 'yue', 'ja'], 'disjunction')).toBe('Cantonese, Japanese, or Mandarin');
});
```

  In `native-language.spec.ts`: `spokenNames('zh')` is `{ own: '普通话', english: 'Mandarin', site: 'Mandarin' }` with
  the site in English; `spokenNames('ja')` equals `languageNames('ja')` plus `site: 'Japanese'`.
- [ ] **Step 2:** run, see them fail.
- [ ] **Step 3:** implement. `languages.ts` is imported by Convex: import the JSON with `with { type: 'json' }` as
  `registry` is.
- [ ] **Step 4:** `npm test`, `npm run check`.
- [ ] **Step 5:** commit.

### Task 3: spoken languages named with it (design part 6, "Where")

**Files:**
- Modify: every call site of `languageName`, `languageList` and `languageNames` in `web/src` that names what a film's
  speech is in (about 45 call sites to classify; `grep -rnE "(languageName|languageList|languageNames)\(" src convex`).
- Test: the specs of any pure module changed (`series-creation`, `job-labels`, `errors` where they name a spoken
  language); e2e specs that assert the old name (`spoken-languages.spec.ts`, `cantonese-tracks.spec.ts`,
  `library-ui.spec.ts`): update their expectations, the controller runs them.

**Interfaces:**
- Consumes: `spokenName`, `spokenList` (`languages.ts`), `spokenNames` (`native-language.svelte.ts`) from Task 2.

**The rule.** The language named is what a film's speech is in (a job's or entry's `lang`, a member of `SPOKEN`
offered as a spoken or learning language, a list of the spoken languages) → `spokenName`. It is what text is written
in (a translation's, gloss's or subtitle track's language, the viewer's native language, both names in
`SameLanguage.svelte`, Convex's gloss notifications) → `languageName` stays.

**The form.**
- Long: the Get form's spoken-language `<select>`; the archive's spoken filter and its column cells; the title, entry
  and job pages' spoken language where it stands alone as a value; the profile's learning list (Task 5 relabels it).
- Short: `make.get.subsIn`'s `{language}`; the Get page's found-entry line; the drop zone's and the series form's
  lists (`spokenList`); `site.you.notYet`'s `{spoken}`; `BetterVersionNotice.svelte`; all three forms in
  `LanguageName.svelte`; the home strip (`SpokenLanguages.svelte`: `spokenNames(code).own`, and its `title` becomes
  `spokenNames(code).site` where it is `.english` today).

- [ ] **Step 1:** write the classification as a table in the report: file:line, what the language is there, the
  function and form chosen. A site where the rule doesn't decide is listed with the reason for the choice made.
- [ ] **Step 2:** failing tests for each pure module that changes; run them.
- [ ] **Step 3:** change the call sites.
- [ ] **Step 4:** `npm test`, `npm run check`; `grep` again and confirm every remaining `languageName` of a `lang` is
  in the table as deliberate.
- [ ] **Step 5:** commit.

### Task 4: the Get form on audio that says only Chinese; tracks named by what they are (design parts 1, 2)

**Files:**
- Modify: `web/src/lib/render/track-choice.ts` (`defaultSpoken`, `chooseTracks`), `web/src/routes/get/+page.svelte`
- Test: `web/src/lib/render/track-choice.spec.ts`; `web/e2e/cantonese-tracks.spec.ts` (expectations; controller runs)

**Interfaces:**
- Consumes: `spokenName` (Task 2); `ownFirst` does not exist yet (Task 5): order the list here with a local helper
  and leave a note for Task 5 to share it.
- Produces, in `track-choice.ts`:
  - `saysOnlyChinese(a: { language: string; name?: string }): boolean` (`reportedAudioLanguage(a) === 'zh'`)
  - `audioFits(a: AudioChoice, lang: string): boolean`: `audioIn(a) === lang`, or `saysOnlyChinese(a)` and
    `isChinese(lang)`
  - `chooseTracks(...).lang.rule` gains `'chinese-learning'`; `'series'` also covers a series' variety claiming a
    says-only-Chinese track.
  - `defaultSpoken` takes the audio tracks (`readonly AudioChoice[]`), not codes; its existing tests pass tracks.

- [ ] **Step 1: failing tests** in `track-choice.spec.ts`. With `only = { number: 1, language: 'chi' }`,
  `mandarin = { number: 2, language: 'chi', name: '国语' }` ("Mandarin"), `cantonese = { number: 3, language: 'chi', name: '粤语' }`
  ("Cantonese"), `spoken = ['zh', 'yue', 'ja', 'en']`, `native: 'en'`, no text tracks:

| audio | learning | preferred | lang.value | lang.rule | audioTrack.value |
|---|---|---|---|---|---|
| `[only]` | `'yue'` | | `'yue'` | `'chinese-learning'` | 1 |
| `[only]` | `'zh'` | | `'zh'` | `'learning'` | 1 |
| `[only]` | `'ja'` | | `'zh'` | `'first-foreign'` | 1 |
| `[only]` | `null` | | `'zh'` | `'first-foreign'` | 1 |
| `[only]` | `null` | `['yue']` | `'yue'` | `'series'` | 1 |
| `[only]` | `'yue'` | `['zh']` | `'zh'` | `'series'` | 1 |
| `[only]` | `null` | `['zh', 'yue']` | `'zh'` | `'series'` | 1 |
| `[mandarin, only]` | `'yue'` | | `'yue'` | `'chinese-learning'` | 1 (`only`'s number) |
| `[only, mandarin]` | `'yue'` | | `'yue'` | `'chinese-learning'` | 1 |
| `[mandarin, only]` | `null` | | `'zh'` | `'first-foreign'` | 2 |
| `[only, cantonese]` | `'yue'` | | `'yue'` | `'learning'` | 3 |
| `[only]`, native `'zh'` | `'yue'` | | `'yue'` | `'chinese-learning'` | 1 |

  And with `spoken = ['zh', 'yue', 'nan']` after adding a registry-shaped stand-in is not possible (`isChinese` reads
  the registry): instead assert the rule through `audioFits(only, 'yue')`, `audioFits(only, 'zh')`,
  `!audioFits(only, 'ja')`, `!audioFits(mandarin, 'yue')`, and that `track-choice.ts` holds no `'yue'` literal in
  `defaultSpoken`, `chooseTracks`, `saysOnlyChinese` or `audioFits` (a source-text assertion is acceptable here).
  Each `considered` note for `only` is `says only Chinese`.
- [ ] **Step 2:** run, see them fail.
- [ ] **Step 3:** implement in `track-choice.ts` as the design's part 1 states.
- [ ] **Step 4:** `get/+page.svelte`:
  - `followTrack`: a says-only-Chinese track leaves `lang` when `isChinese(lang)`. `followLanguage`: a current track
    that `audioFits` the language stays; else the first that does.
  - A `langTouched` state: false when a file is read or the defaults are taken, true on the list's `onchange`.
    The `make.get.languageUnknown` caution shows when `!lang`, or when the chosen audio track `saysOnlyChinese`,
    `!langTouched`, and the rule that chose `lang` was not `'series'`.
  - While the chosen audio track `saysOnlyChinese`, the spoken-language `<select>` lists the `isChinese` spoken
    languages first, then `<hr>`, then the others.
  - `trackLabel`: `language: languageName(trackLanguage(choice))`, `choice` the `textChoices` item of the track
    (the tag's and name's language until texts are read). `audioSelect`: `language` is `spokenName('zh', 'short')`
    where `reportedAudioLanguage(a) === 'cmn'`, `languageName('zh')` where `saysOnlyChinese(a)`, else
    `spokenName(audioIn(a) || 'und', 'short')` for a spoken language and `languageName(normalizeLanguage(a.language) || 'und')`
    for any other.
- [ ] **Step 5:** `npm test`, `npm run check`; update `e2e/cantonese-tracks.spec.ts` expectations that name a raw tag.
- [ ] **Step 6:** two commits (part 1, part 2).

### Task 5: the viewer's own languages first (design part 5)

**Files:**
- Create: `web/src/lib/language-order.ts`, `web/src/lib/language-order.spec.ts`
- Modify: `web/src/routes/you/+page.svelte`, `web/src/lib/native-language.svelte.ts` (`nativeOptions`),
  `web/src/routes/listings/+page.svelte`, `web/src/routes/get/+page.svelte` ("Translated into", and Task 4's local
  helper), `web/src/routes/watch/+page.svelte` (add-a-gloss list)
- Test: `language-order.spec.ts`, `native-language.spec.ts`

**Interfaces:**
- Consumes: `spokenNames` (Task 2).
- Produces: `ownFirst<T>(all: readonly T[], own: readonly string[], code: (item: T) => string): { first: T[]; rest: T[] }`:
  `first` the items whose code is in `own`, in `own`'s order, each once; `rest` the others in `all`'s order. When
  `first` would be empty or hold every item: `{ first: [], rest: [...all] }`.

- [ ] **Step 1: failing tests** for `ownFirst`: own `['de', 'en']` over `['en', 'fr', 'de']` → first `['de', 'en']`,
  rest `['fr']`; own `[]` → first `[]`, rest all; own covering all → first `[]`, rest all; an own code not in `all`
  is ignored; a code twice in `own` appears once. For `nativeOptions`: labels' order follows the site's language
  (`displayLocales()` collation), Chinese's two scripts stay together.
- [ ] **Step 2:** run, see them fail.
- [ ] **Step 3:** implement, then use it:
  - Profile native list: own = `browserLanguages()`; label `site-language name · own name`, one name where equal;
    sorted by site-language name. For the two Chinese options the site-language name is `languageName` of the option's
    tag (`zh-Hans`, `zh-Hant`).
  - Profile learning list: own = `SPOKEN`; a spoken language's label from `spokenNames` (`site · own`), another's
    from `languageName` and `languageNames(code).own`.
  - "Translated into" (archive filter, Get form) and the add-a-gloss list: own = `[nativeLanguage.code, ...browserLanguages()]`.
  - Each renders `first`, `<hr>` when `first.length`, then `rest`.
- [ ] **Step 4:** `npm test`, `npm run check`.
- [ ] **Step 5:** commit.

### Task 6: two scripts (design part 7)

**Files:**
- Modify: `web/src/lib/picked.svelte.ts`, `web/src/lib/native-language.svelte.ts`, `web/src/lib/render/learnsub.ts`
  (`inScript`), `web/src/lib/render/Player.svelte`, `web/src/lib/HanScript.svelte`, `web/src/lib/render/build.ts`,
  `web/src/routes/job/[id]/+page.svelte`, `web/src/routes/you/+page.svelte`, and any other caller of `inScript`,
  `scriptsRead` or `sideScript` (`grep`)
- Modify: `docs/language-support.md` and comments that describe one script preference
- Test: `picked.spec.ts`, `native-language.spec.ts`, `render/learnsub.spec.ts`, `render/han.spec.ts`;
  `e2e/han-script.spec.ts`, `e2e/traditional-site.spec.ts` (expectations; controller runs)

**Interfaces:**
- Produces, in `picked.svelte.ts`: `chosenSpokenChineseScript(): HanScript | undefined`,
  `setSpokenChineseScript(script: HanScript | null): void`, kept under `localStorage` key `spokenChineseScript`,
  anything else kept there reading as unset.
- Produces, in `native-language.svelte.ts`: `spokenLineScript(): HanScript | null`
  (`chosenSpokenChineseScript() ?? readerScript()`), `spokenScriptsRead(): string[]` (Latin as `scriptsRead` has it,
  then `spokenLineScript()` where there is one). `scriptsRead()` is unchanged: the reader's.
- Produces, in `learnsub.ts`: `inScript(units: Unit[], reader: readonly string[], spoken: readonly string[] = reader): Unit[]`:
  a spoken word's `surface`/`core` from `spoken`, its `gloss` (from `glosses`) and every translation word from
  `reader`. The same array back when no word has a form in any script of either list.
- Produces, in `HanScript.svelte`: prop `sets: 'spoken' | 'reader'` (default `'reader'`, today's behaviour).

- [ ] **Step 1: failing tests.**
  - `picked.spec.ts`: set, read back, forget, a junk kept value reads unset; setting it leaves `chosenChineseScript()` alone.
  - `native-language.spec.ts`: `spokenLineScript()` is `readerScript()` until chosen, for a `zh`, a `yue` and an `en`
    reader; with `chineseScript` kept as `'Hant'` and nothing else, it is `'Hant'` (Review Focus 1); chosen `'Hant'`
    under a reader of `'Hans'` gives `'Hant'` and leaves `readerScript()` `'Hans'`.
  - `learnsub.spec.ts` / `han.spec.ts`, on units whose spoken words have `scripts` in both and `glosses` in both, and
    whose translation words have `scripts` in both: `inScript(units, ['Hans'], ['Hant'])` gives traditional spoken
    surfaces with simplified glosses and simplified translation words; `(['Hant'], ['Hans'])` the reverse;
    `(['Hans'])` equals today's `inScript(units, ['Hans'])` deeply; units with no `scripts` come back identical (`toBe`).
- [ ] **Step 2:** run, see them fail.
- [ ] **Step 3:** implement the three modules.
- [ ] **Step 4:** the player. `read` stays `scriptsRead()`; add `readSpoken = spokenScriptsRead()`. Every `inScript`
  call passes both; `sideScript(..., 'src_words', ...)` takes `readSpoken`, the `tr_words` calls `read`. With
  `chineseFilm = isChinese(lang)`:
  - `chineseFilm`: the switch shows while `showSrc` and the spoken words have a rendering in another script;
    `<HanScript drawn={[srcScript]} sets="spoken" />`.
  - else: as today (`drawnHan` of the translations shown, `sets="reader"`).
  `HanScript.svelte`: `sets="spoken"` calls `setSpokenChineseScript`, and its "other script" for a mixed press is the
  one other than `spokenLineScript()`.
- [ ] **Step 5:** saved subtitles and the job page's export pass both lists (`build.ts`, `job/[id]/+page.svelte`).
- [ ] **Step 6:** the profile page: for a native language with `isChinese(code)` and no `catalogues` in its record
  (Cantonese), a script switch under the native list where `LatinScript` sits for Serbian: a checkbox labelled
  `scriptLabel('Hant')`, checked when `readerScript() === 'Hant'`, setting `setChineseScript`. Reuse `HanScript.svelte`
  with `drawn={[readerScript()]}` if that reads cleanly, else a small sibling component.
- [ ] **Step 7:** `npm test`, `npm run check`; update the e2e expectations: on a Chinese film the switch changes the
  spoken line's `lang` attribute only, `<html lang>` and the translation's stay.
- [ ] **Step 8:** update `docs/language-support.md` and the comments; commit.
