# Chinese varieties, stage 2b: the Taiwan gloss. Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A viewer can ask for a second Chinese gloss of a film, written in traditional characters with the words used
in Taiwan. It is stored beside the mainland gloss, both current, told apart by an optional `region: "TW"` everywhere a
translation is keyed, named by `Intl` for `zh-TW`, and shown first to a viewer whose browser names Taiwan.

**Architecture:** The registry (`learnsubs/langs/languages.json`, read by the pipeline, Convex and the site) gives
Chinese a `regions` record: `TW`, asked for and checked in `Hant`, with the phrase the prompts use. A translation's
identity becomes kind, language and region, absent meaning mainland. The pipeline's `TrLang` carries the region and
the script it is asked in; a job carries `targetRegion`; the layer and its events carry `region`. Convex stores
`region` on a translation row and `targetRegion` on a job, and compares by all three. The site carries `region` from
layer to player, names it, offers it in the add-a-gloss list as the tag `zh-TW`, and ranks it in the default
translation by the viewer's browser tag.

**Tech Stack:** Python 3 (unittest, `uv`), Convex (convex-test under vitest), SvelteKit with Svelte 5, TypeScript,
vitest 4 (every test must assert), Playwright against a dev server.

**Spec:** `docs/superpowers/specs/2026-11-23-chinese-varieties-design.md`, section "Chinese glosses: two wordings, each
in its own script", the "Glosses and tracks" line of "Testing", and stage 2's second sentence in "Order of work".
Measurements behind it: `/Users/jmz/git/learnsubs/work/chinese-support/experiments/e6c-traditional-master/results.md`
(the phrase passed the script check on all 22 batches of two films, 0 of 485 word glosses lost).

## Global Constraints

- The phrase, verbatim: `traditional Chinese characters, with the words used in Taiwan`. It stands where a prompt
  names the script (`{S}`), in the line gloss, the word glosses and the grammar labels.
- The only region is `TW`, of `zh`. Only a gloss has a region: supplied subtitles and sources never do.
- Absent means mainland. Every translation, layer, row, job and event made before this stays valid and means what it
  meant; every new field is optional and left out (not null, not "") when there is no region. No layer or protocol
  version changes.
- Codes stay `zh` inside. The tag `zh-TW` is composed only at edges: the `gloss` URL parameter, the add-a-gloss
  `<select>`'s option values, and `Intl.DisplayNames`. A `lang` attribute stays `zh-Hant` or `zh-Hans` (the script
  drawn), as stage 2a made it.
- No new translatable text. No file under `web/src/lib/i18n/` changes. The name is `Intl`'s for `zh-TW` in the site's
  language. A malformed field is a code, not a message.
- The Taiwan gloss is made only when someone asks for it. A new film's job (`jobs.create`) takes no region and makes
  the mainland gloss.
- Money: an added Taiwan gloss is priced, admitted and charged exactly as any added gloss. No ledger, balance or
  price code changes.
- Admin functions stay internal.
- Tests. Python, from the repository root: `uv run python -m unittest discover -s tests -p '<file>'`. Site, from
  `web/`: `env "$(grep '^PUBLIC_CONVEX_URL=' /Users/jmz/git/learnsubs/web/.env.local | head -1)" npx vitest run <file>`.
  `npm run check` in a worktree stops at three false `Cannot find module './$types'` errors: when only those appear,
  run `npx tsc --noEmit -p tsconfig.service-worker.json` and `npx tsc --noEmit -p tsconfig.scripts.json` by hand. e2e
  runs one test at a time against a dev server and a local Convex backend (`web/scripts/convex-local up`); `web/e2e/han-script.spec.ts`
  shows the harness. A layout change is tested by a screenshot.
- Never push and never deploy. Commit on the working branch. Before anything that takes more than about 2 minutes,
  say how long.
- Scratch files go in `work/chinese-varieties-2b/` inside this worktree (git-ignored); the coordinator copies them out.

## Review Focus

1. **A film with both Chinese glosses.** Both are current; making, replacing or removing one leaves the other; the
   site opens the film (no "duplicate translation"). Task 2 (publish, remove), Task 3 and Task 4 (uniqueness) pin it.
2. **A pipeline and a Convex of different ages.** A job asked for Taiwan and answered with a gloss that names no
   region (an older pipeline) is refused, never published as either gloss. Task 2 pins it.
3. **Everything made before this.** A layer, row, job or event with no region validates and behaves as it did; a
   mainland gloss answered in traditional is still asked for again. Tasks 1 to 4 each keep one such test.
4. **A Taiwan gloss whose lines don't tell their script** (a short film: no character only one script writes). Its
   layer records `Hant`, the script asked for, not the language's default `Hans`. Task 3 pins it.
5. **A region where none belongs:** on subtitles, on another language (`de`, `TW`), an unknown one (`zh`, `HK`), in a
   job, a layer, an event, a Convex argument, a URL. Each boundary refuses it. Tasks 2, 3, 4 and 6 pin them.
6. **A viewer and a film that don't match.** A Taiwan viewer on a film with only the mainland gloss reads it (in
   traditional, by its rendering); a mainland viewer on a film with only the Taiwan gloss reads that one (in
   simplified); a viewer who reads no Chinese gets the mainland one first. Task 5 pins it.

---

### Task 1: The registry names Taiwan, and the pipeline's prompts ask for it

**Files:**
- Modify: `learnsubs/langs/languages.json` (the `zh` entry, and a sentence in `_comment`)
- Modify: `learnsubs/langs/__init__.py` (`TrLang`, `translation`, `script_name`, `wrong_script`)
- Modify: `learnsubs/gloss.py` (`gloss_srt`, `gloss_batch`), `learnsubs/wordgloss.py` (every `script_name` and
  `wrong_script` call)
- Test: `tests/test_gloss_script.py`, `tests/test_wordgloss.py`

**Interfaces:**
- Produces, in the registry: `languages.zh.regions = {"TW": {"script": "Hant", "ask": "traditional Chinese characters, with the words used in Taiwan"}}`.
  Tasks 2 to 6 read it (the site through `web/src/lib/languages.ts`).
- Produces: `TrLang.region: str | None = None` and `TrLang.script: str | None = None` (the script a gloss in it is
  asked for and checked in: the region's, else the language's registry `script`; `None` only for `und`).
- Produces: `langs.translation(code, *, region: str | None = None, allow_und=False) -> TrLang`. `ValueError` for a
  region the language's entry doesn't have, and for any region with `und`.
- Produces: `langs.script_name(tr: TrLang) -> str` (was `script_name(code)`): the region's `ask`, else the script's
  `name`.
- Produces: `langs.wrong_script(code, lines, script: str | None = None)`: judged against `script` when given, else the
  language's. Every call in `gloss.py` and `wordgloss.py` passes `tr.script`.
- Produces: `gloss_srt(d, lang, progress=..., target="en", spend=..., region: str | None = None)`.

- [ ] **Step 1: Write the failing tests** in `tests/test_gloss_script.py`, beside the tests they mirror:

```python
def test_a_region_of_a_language_is_asked_for_in_its_script_and_its_words(self):
    tw, zh = langs.translation("zh", region="TW"), langs.translation("zh")
    self.assertEqual((tw.code, tw.name, tw.region, tw.script), ("zh", "Chinese", "TW", "Hant"))
    self.assertEqual((zh.region, zh.script), (None, "Hans"))
    self.assertEqual(langs.script_name(tw), "traditional Chinese characters, with the words used in Taiwan")
    self.assertEqual(langs.script_name(zh), "simplified Chinese characters")
    self.assertEqual(langs.script_name(langs.translation("sr")), "Cyrillic script")

def test_a_region_a_language_does_not_have_is_refused(self):
    for code, region in (("de", "TW"), ("zh", "HK"), ("zh", ""), ("yue", "TW")):
        with self.assertRaises(ValueError):
            langs.translation(code, region=region)
    with self.assertRaises(ValueError):
        langs.translation("und", region="TW", allow_und=True)
```

and, in `GlossScriptTest`, with that class's existing fake client: the prompt of a Taiwan gloss contains
`Write the Chinese in traditional Chinese characters, with the words used in Taiwan.`; a Taiwan gloss answered in
simplified is asked for again and one answered in traditional is kept (the mirror of
`test_a_simplified_gloss_answered_in_traditional_is_asked_for_again`, which stays and still passes). In
`tests/test_wordgloss.py`: the word-gloss prompt and the labels prompt of a Taiwan translation contain the phrase, and
a unit's word glosses in simplified are dropped for it as traditional ones are for a mainland translation.

- [ ] **Step 2: Run them and see them fail**

Run: `uv run python -m unittest discover -s tests -p 'test_gloss_script.py'` and `-p 'test_wordgloss.py'`
Expected: FAIL (`translation() got an unexpected keyword argument 'region'`).

- [ ] **Step 3: Implement the interfaces above.** Update every caller and test of `script_name(code)` to pass a
  `TrLang`. Search the pipeline for any cache or memo keyed by a translation's code alone (`grep -n "tr.code" learnsubs/`):
  one that would give a Taiwan request a mainland answer takes the region into its key. (The request caches are keyed
  by the request body, which the phrase changes.)

- [ ] **Step 4: Run the two files, then every test that names `script_name` or `wrong_script`**

Run: the two commands above, then `uv run python -m unittest discover -s tests -p 'test_*.py' -k script` 
Expected: PASS.

- [ ] **Step 5: Commit** (`learnsubs/langs/languages.json`, `learnsubs/langs/__init__.py`, `learnsubs/gloss.py`,
  `learnsubs/wordgloss.py`, the tests).

---

### Task 2: Convex keeps a Taiwan gloss beside the mainland one

**Files:**
- Modify: `web/src/lib/languages.ts` (helpers, `LanguageInfo.regions`), `web/src/lib/languages.spec.ts`
- Modify: `web/convex/schema.ts` (`translations.region`, `jobs.targetRegion`)
- Modify: `web/convex/jobs.ts` (`addTranslation`, `refuseAddition`, the `event` validator, `publishTranslation`,
  `_inputs`, `dispatch`, the notify body), `web/convex/entries.ts` (`removeTranslation`, `layers`),
  `web/convex/library.ts` (`listedSource`), `web/convex/economy.ts` (`glossTarget` and the lines built from it),
  `web/convex/debug.ts` (`about`), `web/convex/reports.ts` (the job snapshot)
- Test: `web/convex/jobs.spec.ts`, `web/convex/jobs-lifecycle.spec.ts`, `web/convex/library.spec.ts`,
  `web/convex/layers.spec.ts`, `web/convex/economy.spec.ts`, `web/convex/jobs.fixture.ts`

**Interfaces:**
- Consumes: the registry's `regions` (Task 1).
- Produces, in `web/src/lib/languages.ts`:
  - `isRegion(language: string, region: string): boolean` — the registry's entry for `language` has it.
  - `translationTag(language: string, region?: string | null): string` — `'zh-TW'`, or the bare code.
  - `parseTranslationTag(tag: string): { language: string; region?: string } | null` — exactly a translation
    language's code, or `<code>-<REGION>` with `isRegion`; anything else `null` (no case folding, no aliases).
  - `languageName(code: string, region?: string | null): string` — with a region, `Intl`'s name for the tag.
  - `sameTranslation(a, b): boolean` over `{ kind: string; language: string; region?: string | null }` — kind,
    language and region equal, an absent region equal to `null` and `undefined`.
  - `translationKey(t): string` — `` `${t.kind} ${translationTag(t.language, t.region)}` ``.
- Produces, in Convex: `translations.region?: string`; `jobs.targetRegion?: string`;
  `api.jobs.addTranslation` takes `targetRegion?: string`; the request body to the pipeline carries `targetRegion`;
  the `translation` and `skipped` events accept `region?: string`; `api.entries.layers` and `library`'s listed
  sources give each translation its `region` when it has one; a job handed to the site with its `target` carries its
  `targetRegion` beside it (the job page's query, `economy`'s statement and history lines).

Rules:
- `addTranslation`: a `targetRegion` is accepted only with `kind` `'gloss'` and `isRegion(target, targetRegion)`;
  otherwise `userError('make.glossLanguage')`. `jobs.create` is unchanged.
- `refuseAddition(db, sourceId, kind, target, region?)`: "already has one" compares by `sameTranslation`. The rule of
  one job at a time per source and language stays by language: a Taiwan gloss waits for a mainland gloss's job on the
  source, and the reverse.
- `publishTranslation`: a gloss's event must name the job's `targetRegion` (both absent, or equal) and a subtitles
  event must name none; otherwise the refusal already returned for a wrong language. What it replaces is found by
  `sameTranslation`. The row stores `region` when the event has one.
- `removeTranslation` gives the current place back to the latest it replaced by `sameTranslation`.
- `translationPairs` (the listings' counts) stays by language: a Taiwan gloss counts as a Chinese gloss.

- [ ] **Step 1: Write the failing tests.** `languages.spec.ts`:

```ts
it('names a region of a language, and reads its tag', () => {
	expect(isRegion('zh', 'TW')).toBe(true);
	for (const [l, r] of [['zh', 'HK'], ['de', 'TW'], ['yue', 'TW'], ['zh', 'tw'], ['zh', '']]) expect(isRegion(l, r)).toBe(false);
	expect(translationTag('zh', 'TW')).toBe('zh-TW');
	expect(translationTag('zh')).toBe('zh');
	expect(parseTranslationTag('zh-TW')).toEqual({ language: 'zh', region: 'TW' });
	expect(parseTranslationTag('de')).toEqual({ language: 'de' });
	for (const tag of ['zh-tw', 'zh-HK', 'de-TW', 'zh-Hant', 'zh-Hant-TW', 'xx', '', 'zh-']) expect(parseTranslationTag(tag)).toBeNull();
	expect(sameTranslation({ kind: 'gloss', language: 'zh' }, { kind: 'gloss', language: 'zh', region: null })).toBe(true);
	expect(sameTranslation({ kind: 'gloss', language: 'zh' }, { kind: 'gloss', language: 'zh', region: 'TW' })).toBe(false);
	expect(translationKey({ kind: 'gloss', language: 'zh', region: 'TW' })).toBe('gloss zh-TW');
	expect(languageName('zh', 'TW')).not.toBe(languageName('zh'));
});
```

  with one more assertion of `languageName('zh', 'TW')` in English, written from what Node's ICU gives (check it
  first; the design expects "Chinese (Taiwan)"). In `jobs.spec.ts`, in `describe('adding a translation to a source')`,
  beside the tests they mirror (same helpers and fixtures):
  - a Taiwan gloss added to a source with a current mainland `zh` gloss publishes, and both rows are current
    (`[undefined, 'TW']` as their regions);
  - a second Taiwan gloss is refused with `make.alreadyHasGloss` while one is current; a mainland one is still
    allowed beside it;
  - a newer Taiwan gloss makes only the older Taiwan row not current, and a newer mainland one only the mainland row;
  - `targetRegion` is refused with `make.glossLanguage` for `('de', 'TW')`, `('zh', 'HK')` and for `kind: 'subtitles'`;
  - the body sent to the pipeline has `targetRegion: 'TW'`, and a job without one has no such key;
  - a Taiwan job answered by a `translation` event with no `region` fails as a job answered in another language does,
    and so does a mainland job answered with `region: 'TW'`, and a subtitles job answered with any region.
  `library.spec.ts`: removing the current Taiwan gloss restores the earlier Taiwan one and leaves the mainland row as
  it was. `layers.spec.ts`: `layers` lists a Taiwan gloss's `region`. `economy.spec.ts`: the statement and history
  line of an added Taiwan gloss carries `targetRegion: 'TW'` beside `target`.

- [ ] **Step 2: Run them and see them fail** (`npx vitest run src/lib/languages.spec.ts convex/jobs.spec.ts convex/library.spec.ts convex/layers.spec.ts convex/economy.spec.ts`, with the env prefix). Expected: FAIL.

- [ ] **Step 3: Implement.** Add the fields as `v.optional(v.string())` with a comment each. Find every query that
  hands the site a job's `target` (`grep -n "target" web/convex/*.ts`) and carry `targetRegion` with it.

- [ ] **Step 4: Run the Convex and languages tests** (`npx vitest run convex src/lib/languages.spec.ts`), then
  `npm run check`. Expected: PASS; only the known false errors.

- [ ] **Step 5: Commit.**

---

### Task 3: A job with `targetRegion` makes, stores and reports the Taiwan gloss

**Files:**
- Modify: `learnsubs/job.py` (`target_region`, `run`, `add_translations`), `learnsubs/timings.py` (`export`,
  `validate_v3`), `learnsubs/layers.py` (`translation_layer`, `_han_script`), `learnsubs/serve.py` (the docstring's
  request line and field list)
- Modify: `learnsubs/debug/__main__.py`, `learnsubs/debug/launch.py`, `learnsubs/debug/run.py` (the option
  `--target-region`, `targetRegion`), `web/src/lib/debug/bundle.ts`, `web/src/lib/debug/Debug.svelte` (the manifest's
  options and the run-again body carry `targetRegion` as they carry `target`)
- Modify: `tests/test_events.py`, `tests/events.json` (rewritten by `EVENTS=write`), `web/convex/events-contract.spec.ts`
- Test: `tests/test_layers.py`, `tests/test_job_seams.py`, the test file that holds `validate_v3`'s tests (find it:
  `grep -ln "duplicate translation" tests/`), `tests/test_debug_run.py`

**Interfaces:**
- Consumes: `langs.translation(code, region=...)`, `gloss_srt(..., region=...)` (Task 1); Convex's `targetRegion` in
  the request and `region` on events (Task 2).
- Produces: `job.target_region(job: dict) -> str | None` — the job's `targetRegion`, checked: `ValueError` when it
  isn't a region of the job's `target`, and when the job's kind is `"subtitles"`. `run` calls it beside
  `job_languages`, before any paid work.
- Produces: `timings.export(..., region: str | None = None)` — the translation has `"region"` when given.
- Produces: a translation layer with `"region": "TW"` after `"language"`, its `script` `"Hant"` and `scripts.Hans`
  its rendering; `translation` and `skipped` events with `"region"` for a gloss that has one, and no such key otherwise.
- `validate_v3` (Python; Task 4 makes the site's equal): `region`, when present, is a string that is a region of the
  translation's language, on a gloss only; translations are unique by kind, language and region.

Rules:
- In `add_translations` the gloss's `TrLang` is `langs.translation(target, region=region)` everywhere it is made
  (the gloss, pairing, influence, word glosses); the subtitles' never has a region. The log name of a Taiwan gloss
  reads `gloss (zh-TW)`.
- `_han_script`: where the layer has a region, the script taken when its lines don't tell is the region's
  (`Hant`), not the language's.
- `ENGINES` is unchanged: the layer's `region` says which prompt made it.

- [ ] **Step 1: Write the failing tests.**
  - validator: two `zh` glosses, one with `region: "TW"`, validate; two with the same region are a
    `duplicate translation`; `region` on `subtitles`, `("de", "TW")`, `("zh", "HK")` and `region: None` are refused;
    a file with no region validates as before.
  - `tests/test_layers.py`: a Taiwan gloss exported with `region="TW"` becomes a layer with `region` `"TW"`, `script`
    `"Hant"` and a `Hans` rendering of equal line lengths; one whose lines have no character only one script writes
    (`["你好", "好"]`) still records `Hant`, where the same lines without a region record `Hans`.
  - `tests/test_job_seams.py`, beside `SourceScriptTest`'s job tests: a gloss job with `target: "zh"`,
    `targetRegion: "TW"` asks with the phrase, uploads a layer with `region: "TW"` and reports a `translation` event
    with `"region": "TW"`; `target_region` raises for `("de", "TW")`, `("zh", "HK")` and a `subtitles` job, and gives
    `None` for a job without the field.
  - `tests/test_debug_run.py`: the option `targetRegion` reaches the job.
  - `tests/test_events.py`: a fifth fake job, `"added Taiwan gloss"` (a gloss in `zh` with `targetRegion` `TW` added
    to the entry's source). `web/convex/events-contract.spec.ts`: its batches, fed to a Taiwan addition, publish a
    current gloss row with language `zh` and region `TW`.

- [ ] **Step 2: Run them and see them fail.**

- [ ] **Step 3: Implement**, then rewrite the contract: `EVENTS=write uv run python -m unittest discover -s tests -p 'test_events.py'`.

- [ ] **Step 4: Run** the files above, `npx vitest run convex/events-contract.spec.ts` from `web/`, then the whole
  offline suite `./deploy --test` (about 2 minutes; it must end `OK`).

- [ ] **Step 5: Commit.**

---

### Task 4: The site's learnsub carries a translation's region

**Files:**
- Modify: `web/src/lib/learnsub/v3.ts` (`Translation.region`, `validateV3`), `web/src/lib/learnsub/layers.ts`
  (`TranslationLayer.region`, `splitTimings`, `assembleTimings`), `web/src/lib/render/learnsub.ts`
  (`RenderTranslation.region`, `parseLearnsub`), `web/src/lib/render/rebuild.ts`
- Create: `web/src/lib/render/fixtures/layers-taiwan.json`
- Test: `web/src/lib/learnsub/versions.spec.ts`, `web/src/lib/learnsub/layers.spec.ts`,
  `web/src/lib/render/learnsub.spec.ts`, `web/src/lib/render/han.spec.ts`

**Interfaces:**
- Consumes: `isRegion`, `translationKey` (Task 2).
- Produces: `region?: string` on `Translation`, `TranslationLayer` and `RenderTranslation`, carried by
  `assembleTimings`, `splitTimings`, `rebuild` and `parseLearnsub`, and left out where a translation has none.
- `validateV3`: as Task 3's Python rule, refused with `invalid('translation region')`; uniqueness by `translationKey`.
- `parseLearnsub` (what a cowatch peer receives): a region that isn't one of the translation's language, or on
  subtitles, is `Fault('learnsub.region')`; a peer on an older build drops the field and shows two Chinese glosses,
  which its build allows (it checks no uniqueness: confirm by reading `parseLearnsub` at `cf812154`).
- `layers-taiwan.json`: the layers of `layers-han.json` plus a second `zh` gloss made from its first: `region: "TW"`,
  `script: "Hant"`, `texts` the first's `scripts.Hant.texts`, and `scripts.Hans` holding the first's own `texts`
  with the first's `scripts.Hant` `tr` and `glosses` shape. Same wording in both: it is a fixture of structure. Say
  so, and how it was made, in the header comment of `layers.ts` that names the fixtures.

- [ ] **Step 1: Write the failing tests:** `validateV3` accepts the fixture assembled (two `zh` glosses) and refuses
  the same six cases as Task 3's validator test; `assembleTimings` then `splitTimings` returns the layers it was
  given, region included, and a layer without one has no `region` key; `rebuild` gives
  `translations.map(t => [t.kind, t.language, t.region])` with `'TW'` on the second; `parseLearnsub` keeps the region
  through a JSON round trip, refuses `{ kind: 'subtitles', language: 'zh', region: 'TW' }` and
  `{ kind: 'gloss', language: 'de', region: 'TW' }`, and a learnsub with no region parses as before; with
  `inScript(units, ['Hans'])` the Taiwan gloss's words are its simplified forms.
- [ ] **Step 2: Run them and see them fail.**
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npx vitest run src/lib/learnsub src/lib/render` and `npm run check`. Expected: PASS.
- [ ] **Step 5: Commit.**

---

### Task 5: The Taiwan gloss is named, and shown first to a viewer whose browser names Taiwan

**Files:**
- Modify: `web/src/lib/languages.ts` (`regionOfTag`), `web/src/lib/native-language.svelte.ts` (`readerRegion`),
  `web/src/lib/learnsub/versions.ts` (`defaultTranslation`)
- Modify the callers of `defaultTranslation`: `web/src/lib/render/Player.svelte`, `web/src/routes/watch/+page.svelte`,
  `web/src/lib/cowatch/next-film.ts`, `web/src/routes/job/[id]/+page.svelte`
- Modify the callers of `t('translation.label', …)`: `web/src/lib/render/Player.svelte`,
  `web/src/lib/learnsub/VersionPanel.svelte`, `web/src/routes/library/[id]/+page.svelte`,
  `web/src/routes/entry/[no]/+page.svelte`, `web/src/routes/job/[id]/+page.svelte`, `web/src/routes/recent/+page.svelte`
- Test: `web/src/lib/languages.spec.ts`, `web/src/lib/native-language.spec.ts`,
  `web/src/lib/learnsub/versions.spec.ts`, `web/src/lib/cowatch/next-film.spec.ts`

**Interfaces:**
- Consumes: `languageName(code, region)`, `isRegion` (Task 2); `region` on a drawn translation (Task 4).
- Produces: `regionOfTag(tag: string): string | undefined` — the tag's region subtag, upper-cased, when it is a region
  of the tag's language (`normalizeLanguage`): `'zh-TW'`, `'zh-Hant-TW'`, `'zh_tw'` give `'TW'`; `'zh'`, `'zh-HK'`,
  `'zh-Hant'`, `'en-TW'`, `'yue-TW'` give `undefined`.
- Produces: `readerRegion(): string | undefined` — `regionOfTag` of `browserTag(nativeLanguage.code)`.
- Produces: `defaultTranslation(t, viewer, kind = 'subtitles', region?: string): number`, ranking by
  `(language === viewer ? 0 : 4) + (kind === preferred ? 0 : 2) + ((x.region ?? undefined) === region ? 0 : 1)`,
  the lowest first, ties to the earliest.
- Every caller of `defaultTranslation` that passes the viewer's language passes `readerRegion()` (`next-film.ts`'s
  `learnsubFilm` takes it as a parameter beside `native`). Every `translation.label` gets
  `languageName(x.language, x.region)`.

- [ ] **Step 1: Write the failing tests.** `versions.spec.ts`:

```ts
const film = (...ts: [Translation['kind'], string, string?][]) => ({ translations: ts.map(([kind, language, region]) => ({ kind, language, ...(region && { region }) })) });
it('gives a viewer whose browser names Taiwan the Taiwan gloss, and anyone else the mainland one', () => {
	const both = film(['gloss', 'zh', 'TW'], ['gloss', 'zh']);
	expect(defaultTranslation(both, 'zh', 'gloss', 'TW')).toBe(0);
	expect(defaultTranslation(both, 'zh', 'gloss')).toBe(1);
	expect(defaultTranslation(both, 'en')).toBe(1);                                           // reads no Chinese: the mainland one
	expect(defaultTranslation(film(['gloss', 'zh']), 'zh', 'gloss', 'TW')).toBe(0);           // only the mainland one
	expect(defaultTranslation(film(['gloss', 'en'], ['gloss', 'zh', 'TW']), 'zh')).toBe(1);   // only the Taiwan one
	expect(defaultTranslation(film(['gloss', 'zh', 'TW'], ['subtitles', 'zh']), 'zh', 'subtitles', 'TW')).toBe(1); // the kind preferred comes first
	expect(defaultTranslation(film(['gloss', 'de'], ['gloss', 'zh', 'TW']), 'de', 'gloss', 'TW')).toBe(0);         // language before region
});
```

  `languages.spec.ts`: the `regionOfTag` cases above. `native-language.spec.ts`, with that file's way of faking the
  browser's languages: `['zh-TW']` gives `'TW'`; `['zh', 'zh-TW']` gives `'TW'`; `['zh-HK']`, `['zh-CN']`,
  `['en-US', 'zh-TW']` (a viewer whose language is English) give `undefined`. `next-film.spec.ts`: `learnsubFilm`
  given the region picks the Taiwan gloss.

- [ ] **Step 2: Run them and see them fail.**
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npx vitest run src/lib` and `npm run check`. Expected: PASS.
- [ ] **Step 5: Commit.**

---

### Task 6: Asking for the Taiwan gloss

**Files:**
- Modify: `web/src/lib/learnsub/gloss-languages.ts`, `web/src/lib/library/library.ts` (`glossParam`, `withGloss`),
  `web/src/lib/library/TranslationCell.svelte`, `web/src/routes/watch/+page.svelte` (the gloss offer, `listed`),
  `web/src/routes/library/[id]/+page.svelte`, `web/src/routes/entry/[no]/+page.svelte`,
  `web/src/routes/job/[id]/+page.svelte`, `web/src/routes/you/+page.svelte`, `web/e2e/fake-entry.ts`
- Create: `web/e2e/taiwan-gloss.spec.ts`
- Modify: `DESIGN.md` (where it describes a translation's identity and the gloss offer; find with
  `grep -n "gloss" DESIGN.md`), `learnsubs/serve.py` only if Task 3 left its docstring without `targetRegion`
- Test: `web/src/lib/learnsub/gloss-languages.spec.ts`, `web/src/lib/library/library.spec.ts`

**Interfaces:**
- Consumes: `parseTranslationTag`, `translationTag`, `translationKey`, `languageName(code, region)` (Task 2);
  `api.jobs.addTranslation`'s `targetRegion` and the `region` on `api.entries.layers`'s translations (Task 2);
  `readerRegion`, names in the player (Task 5).
- Produces: `glossLanguages(present: readonly { language: string; region?: string }[]): string[]` — tags: every
  language a gloss can be made in and every region of one (`zh-TW`), without those a present translation has (same
  language and same region, of either kind), by name in the site's language.
- Produces: `glossParam(params): string | null` — the `gloss` parameter when `parseTranslationTag` takes it;
  `withGloss(href, tag)` unchanged in shape.

Rules:
- `/watch`: the `<select>`'s values are tags and its options are named `languageName(language, region)`. The offer
  made unasked is still the viewer's bare language, when the film lacks it. Pressing the button sends
  `target: language` and, for a region, `targetRegion`. `SameLanguage` is asked by the tag's language. `listed`
  compares by `translationKey`, so a Taiwan gloss arriving beside a mainland one reopens the layers.
- A `gloss=zh-TW` link carries through the title page and the entry page to `/watch`, where it starts chosen. The
  title page's column and `TranslationCell` stay by language (the tag's), and the cell's links carry the tag
  (`TranslationCell` gains an optional `carry` prop, the tag its links carry, default its `language`).
- The job page and `/you` name an added Taiwan gloss by `languageName(target, targetRegion)`.

- [ ] **Step 1: Write the failing unit tests.** `gloss-languages.spec.ts`: with nothing present the list has `'zh'`
  and `'zh-TW'`, adjacent in English order; with `{ language: 'zh' }` present it has `'zh-TW'` and not `'zh'`; with
  `{ language: 'zh', region: 'TW' }` present, the reverse; with both, neither. `library.spec.ts`: `glossParam` takes
  `zh-TW` and `ko`, and gives `null` for `zh-HK`, `zh-tw`, `xx`; `withGloss('/watch?entry=1', 'zh-TW')` round-trips.
- [ ] **Step 2: Run them and see them fail.**
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npx vitest run src/lib` and `npm run check`.
- [ ] **Step 5: Write `web/e2e/taiwan-gloss.spec.ts`,** on the harness of `han-script.spec.ts` and the gloss-offer
  tests of `subtitle-offsets.spec.ts` (lines 456 to 595), with `layers-taiwan.json` served by `fake-entry.ts`:
  1. a browser with locale `zh-TW` opens the film on the Taiwan gloss: the translation chooser's chosen option is
     `Intl`'s name for `zh-TW` in the site's language, and the lower line's `lang` is `zh-Hant`;
  2. a browser with locale `zh-CN` opens on the mainland gloss, `lang` `zh-Hans`;
  3. an English browser sees both in the chooser, named differently, and opens on the mainland one;
  4. on a film with only the mainland gloss, the add-a-gloss list offers the Taiwan gloss; choosing it and pressing
     the button calls `jobs:addTranslation` with `target: 'zh'`, `targetRegion: 'TW'`;
  5. `?gloss=zh-TW` starts with it chosen; `?gloss=zh-HK` is ignored.
  Run each alone: `PLAYWRIGHT_TEST_BASE_URL=http://127.0.0.1:5173 npx playwright test e2e/taiwan-gloss.spec.ts:<line>`.
- [ ] **Step 6: Screenshots** to `work/chinese-varieties-2b/shots/`, desktop width and 390 px: the player's chooser
  open with both glosses (English site), and the add-a-gloss offer with the Taiwan gloss chosen. Name what each shows
  in the report.
- [ ] **Step 7: Update `DESIGN.md`** in its own words: a translation is one of a kind, a language and, for a Chinese
  gloss, a region; what the offer lists.
- [ ] **Step 8: Commit.**

---

### Task 7: One real Taiwan gloss, read beside its mainland gloss

No product code. A run through the debugger (`uv run python -m learnsubs.debug`, `docs/` and
`/Users/jmz/git/learnsubs/work/chinese-varieties-1/` show how stage 1's real run was made, with its scripts) of one
English film or episode from the test media, glossed twice from one source: `--target zh`, and `--target zh
--target-region TW`. Reuse a stored source and paid caches where they exist; use an excerpt of about ten minutes if a
whole episode would cost more.

**Budget:** $1.00 in all, about 15 minutes. Stop and report if either would be passed. Never print the key.

- [ ] **Step 1:** Make both runs. Keep logs in `work/chinese-varieties-2b/run/`.
- [ ] **Step 2:** Check the Taiwan layer: `region` `TW`, `script` `Hant`, `scripts.Hans` with every line the length
  of its stored line; every stage done, no rendering dropped, no warning about word glosses.
- [ ] **Step 3:** Count, for each run: lines glossed, batches asked again for their script, units with word glosses,
  cost. Count the wording with the list in
  `/Users/jmz/git/learnsubs/work/chinese-support/experiments/e6c-traditional-master/scripts/wording.py` (mainland
  form against Taiwan form) in both glosses.
- [ ] **Step 4:** Open both layers through the site's own code (a vitest one-off or a node script kept in scratch):
  `assembleTimings` with both glosses validates, and `defaultTranslation` picks each for its viewer.
- [ ] **Step 5:** Write `work/chinese-varieties-2b/report.md`: the answer first, the two tables, twelve lines side by
  side where the wording differs (each Chinese line with an English gloss of it), what the run showed that tests
  could not, and the spend. If the Taiwan gloss is worse than the mainland one by any count, say so plainly.
