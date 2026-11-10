# A language's second script Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A translation in a language with a second script (Serbian: Cyrillic, and Latin made from it by machine) is stored in both, and the viewer chooses which they read, in the player and for the site's own text.

**Architecture:** The registry (`languages.json`) names the second script and holds the letter table. One converter rule exists in Python and TypeScript, held to a shared fixture. The pipeline adds an optional `scripts` field to a format 5 translation layer when it writes it. The site carries the field through to each drawn translation word, and each viewer's player picks a script from a browser-kept preference, which the site's catalogue follows too.

**Tech Stack:** Python 3.12 (unittest), SvelteKit and TypeScript (vitest, Playwright), Convex untouched.

**Spec:** `docs/superpowers/specs/2026-11-10-second-script-design.md`

## Global Constraints

- Format 5 stays format 5. `scripts` is an optional field; no stored layer is rewritten and no version changes.
- Positions are Unicode code points, never UTF-16 units: in TypeScript, index `[...text]`.
- The stored text is the registry's `script` (Cyrillic for Serbian). The second rendering is stored only when converting changes at least one line.
- The one new translatable message is `site.script.latin`, English exactly `Latin script`. No other text is added.
- Catalogues: Claude writes each translation itself (CLAUDE.md); `node --import tsx scripts/check-catalogue.ts <code>` reports 0 problems for every catalogue touched; `messages/sources/<code>.json` holds the English each message was written from.
- Convex is not changed: layers are sealed, and Convex never reads them.
- Temporary files go in `/Users/jmz/git/learnsubs/work/second-script/`. Test spend stays under $1. Nothing is pushed.
- Python tests: `./deploy --test`. Web: `npm test` and the three `tsc` projects in `web/` (in this worktree `PUBLIC_CONVEX_URL=http://127.0.0.1:3210 npx vitest run`; `svelte-check` has two known `./$types` errors here).

## Review Focus

1. A word whose span starts or ends at a letter that becomes two (љ, њ, џ): its Latin span must take in both letters, or the word draws as `l` and the next as `jubav`. Task 2's layer test spells every unit's Latin runs.
2. A line that mixes Latin and Cyrillic (names kept as they are, `NASA`): Latin passes through unchanged and positions after it stay right. In Task 1's fixture.
3. Supplied Serbian subtitles already in Latin: no `scripts` field, no switch in the player. Tasks 2 and 4.
4. A line in capitals (a shout, a sign): `ЉУБАВ` is `LJUBAV`, not `LjUBAV`. In Task 1's fixture.
5. A cowatch guest: the drawn learnsub a host sends carries each word's Latin form, a malformed one is refused, and one from a peer on the old build, with no forms, still plays. Task 3.

---

### Task 1: The registry's second script and the converter, in both languages

**Files:**
- Modify: `learnsubs/langs/languages.json`, `learnsubs/langs/__init__.py`
- Create: `learnsubs/langs/scripts.py`, `tests/scripts.json`, `tests/test_scripts.py`
- Create: `web/src/lib/scripts.ts`, `web/src/lib/scripts.spec.ts`
- Modify: `deploy` (the `web` and `pipeline` source lists), `.github/workflows/deploy.yml` (both path filters): add `tests/scripts.json` wherever `tests/events.json` is listed

**Interfaces:**
- Produces (Python): `langs.second(code: str) -> dict | None`, the entry's `second` (`{"script": "Latn", "by": "sr-Cyrl-Latn"}`) or None, also None for `"und"` and unknown codes. `learnsubs.langs.scripts.convert(by: str, text: str) -> tuple[str, list[int]]`: the converted text and `at`, where `at[i]` is the code point position in the converted text of code point `i` of `text`, and `len(at) == len(text) + 1`.
- Produces (TypeScript): `secondScript(code: string): { script: string; by: string } | undefined` and `convert(by: string, text: string): { text: string; at: number[] }` from `web/src/lib/scripts.ts`.

- [ ] **Step 1: Registry data.** In `languages.json`: `languages.sr` gains `"second": {"script": "Latn", "by": "sr-Cyrl-Latn"}`; a top-level `"conversions": {"sr-Cyrl-Latn": {...}}` maps the 30 lower-case letters а б в г д ђ е ж з и ј к л љ м н њ о п р с т ћ у ф х ц ч џ ш to a b v g d đ e ž z i j k l lj m n nj o p r s t ć u f h c č dž š; the `_comment` says what both are.

- [ ] **Step 2: The shared fixture.** `tests/scripts.json` is `{"sr-Cyrl-Latn": [{"from", "to", "at"}, ...]}` with at least these cases (compute each `at` by hand for the first four, by the rule for the rest):

| from | to | at |
|---|---|---|
| `Љубав` | `Ljubav` | `[0,2,3,4,5,6]` |
| `ЉУБАВ` | `LJUBAV` | `[0,2,3,4,5,6]` |
| `Љ` | `Lj` | `[0,2]` |
| `ПОЉ` | `POLJ` | `[0,1,2,4]` |
| `Њујорк и Џон` | `Njujork i Džon` | |
| `ЏЕП` | `DŽEP` | |
| `Ђорђе Ћирић` | `Đorđe Ćirić` | |
| `Мотоко, где је Батоу?` | `Motoko, gde je Batou?` | |
| `NASA и Batou` | `NASA i Batou` | |
| `први ред\nдруги ред` | `prvi red\ndrugi red` | |
| `` (empty) | `` | `[0]` |
| `ы ў 9.` | `ы ў 9.` | `[0,1,2,3,4,5,6]` |

- [ ] **Step 3: Failing tests.** `tests/test_scripts.py`: every fixture case gives `(to, at)`; `langs.second("sr")` is the entry and `langs.second("en")`, `langs.second("und")` are None; every `second.by` in the registry has a table, every table key is one lower-case letter, and every language with a `second` has `second.script` in `langs.SCRIPTS`. `web/src/lib/scripts.spec.ts`: the same fixture cases through `convert`, and `secondScript('sr')`, `secondScript('en')`. Run both; they fail for want of the functions.

- [ ] **Step 4: Implement both converters** by the spec's rule ("The converter"): table letters by entry; a capital by its entry's capital form, a two-letter entry all capitals when the letter beside it is a capital (the character right after if that is a letter, otherwise the one right before); everything else unchanged.

- [ ] **Step 5: Run** `./deploy --test` and the web suite and `tsc -p tsconfig.scripts.json`: all pass. `./deploy --status` lists both targets.

- [ ] **Step 6: Commit.**

### Task 2: The pipeline stores the second rendering

**Files:**
- Modify: `learnsubs/layers.py` (`translation_layer`), `tests/test_layers.py`
- Create: `web/src/lib/render/fixtures/layers-second-script.json`

**Interfaces:**
- Consumes: `langs.second`, `scripts.convert` (Task 1).
- Produces: a translation layer may carry `"scripts": {"Latn": {"texts": [str, ...], "tr": [[[cue, runs], ...], ...]}}`: `texts` one per line, `tr` one list per unit in order, each the unit's `tr` references with runs remapped by `at`. Absent unless the language has a second script and some line changes. The fixture file is `{"exported": <v3 learnsub with one Serbian gloss, provenance "generated">, "layers": {"source": ..., "translations": [<the layer>]}}`.

- [ ] **Step 1: Failing tests** in `tests/test_layers.py`, class `SecondScriptTest`, on a small Serbian translation whose lines include `Љубав је овде.`, a line with a Latin name, and a two-line cue:
  - the layer has `scripts.Latn.texts` equal to each line converted, and `len(scripts.Latn.tr) == len(units)`;
  - for every unit and every `tr` reference, the Latin runs spell (with `timings.rebuild`) the conversion of what the stored runs spell;
  - `cues`, each unit's `src`, `start`, `end` and `influence`, and the stored `texts` are exactly what they are without the field;
  - a Serbian translation written in Latin letters, and a translation in a language with no second script, have no `scripts` key.
  - `SharedFixtureTest`: `translation_layer(fixture["layers"]["source"], fixture["exported"]) == fixture["layers"]["translations"][0]`.

- [ ] **Step 2: Run them; they fail.**

- [ ] **Step 3: Implement** in `translation_layer`, after the layer is built; raise the module's `_invalid(...)` if a run falls outside its line's `at`.

- [ ] **Step 4: Write the fixture** from the pipeline's own output for a source of three Serbian-glossed lines (reuse the source of `layers-added-subtitles.json` or a small made-up one with real checksums), so the Step 1 fixture test passes.

- [ ] **Step 5: Run** `./deploy --test`: passes. **Commit.**

### Task 3: The site carries both forms to each drawn word

**Files:**
- Modify: `web/src/lib/learnsub/v3.ts` (type and `validateV3`), `web/src/lib/learnsub/layers.ts` (`TranslationLayer`, `assembleTimings`, `splitTimings`), `web/src/lib/render/timings.ts` (`rebuildTranslation`), `web/src/lib/render/learnsub.ts` (`Word`, `parseLearnsub`, `inScript`, `hasScript`)
- Test: `web/src/lib/learnsub/layers.spec.ts`, `web/src/lib/learnsub/versions.spec.ts` or the file that tests `validateV3`, `web/src/lib/render/current-timings.spec.ts`, a new `web/src/lib/render/script.spec.ts`

**Interfaces:**
- Consumes: the layer field (Task 2), the fixture, `convert` (Task 1).
- Produces: `Translation.scripts?: Record<string, { texts: string[]; tr: [number, number[]][][] }>`; `Word.scripts?: Record<string, { surface: string; core: string }>` on translation words; `inScript(units: Unit[], script: string | null): Unit[]` (the same array when `script` is null or no word has it); `hasScript(units: Unit[], script: string): boolean`.

- [ ] **Step 1: Failing tests.**
  - `assembleTimings` of the fixture's layers keeps `scripts` on the translation, the result passes `validateV3`, and `splitTimings` of that gives the layers back.
  - `validateV3` refuses: a `scripts.Latn.texts` of another length, a `tr` list count other than the units', a unit's reference count that differs, a run past its Latin line's end.
  - `rebuild` of the fixture: every translation word has `scripts.Latn`, and its `surface` equals `convert('sr-Cyrl-Latn', word.surface).text`; `br` and the words kept are the same as without the field.
  - `inScript(units, 'Latn')` gives those surfaces and cores and leaves `src_words`, `influence`, ids and times alone; `inScript(units, null)` and `inScript(unitsWithoutForms, 'Latn')` return their argument; `hasScript` is true only for the first.
  - `parseLearnsub` keeps `scripts` on a translation word, refuses one whose value isn't `{surface: string, core: string}` per script (`watch.error.invalidWords`), and accepts words with none.

- [ ] **Step 2: Run; they fail.**

- [ ] **Step 3: Implement.** `rebuildTranslation` builds each form with the existing `word(text, runs)` from `translation.scripts[name].texts[cue]` and `translation.scripts[name].tr[unit][i][1]`.

- [ ] **Step 4: Run** the web suite and the three `tsc` projects: pass. **Commit.**

### Task 4: The preference, the player's switch and its text

**Files:**
- Modify: `web/src/lib/picked.svelte.ts`, `web/src/lib/render/Player.svelte`
- Create: `web/src/lib/LatinScript.svelte`
- Modify: `web/src/lib/i18n/messages/en/site.json`; `messages/<code>.json` and `messages/sources/<code>.json` for the 19 other `EVERY_CHANGE` languages and for `sr`
- Test: `web/src/lib/picked.spec.ts` if it exists, else a new spec beside it; `web/e2e/player.spec.ts` (one test)

**Interfaces:**
- Consumes: `inScript`, `hasScript` (Task 3).
- Produces: `latinScript(): boolean` (the browser-kept choice, true when untouched), `setLatinScript(on: boolean)` (keeps it under the local storage key `latinScript`), both from `picked.svelte.ts`; `<LatinScript />`, a labelled checkbox bound to them, text `t('site.script.latin')`.

- [ ] **Step 1: The message.** `site.script.latin`: `Latin script`. Translations, each with its `sources` entry `Latin script`:

| | | | |
|---|---|---|---|
| ar `الخط اللاتيني` | de `Lateinische Schrift` | es `Alfabeto latino` | fa `خط لاتین` |
| fr `Alphabet latin` | he `כתב לטיני` | hi `लैटिन लिपि` | id `Huruf Latin` |
| it `Alfabeto latino` | ja `ラテン文字` | ko `라틴 문자` | nl `Latijns schrift` |
| pl `Alfabet łaciński` | pt `Alfabeto latino` | ru `Латиница` | th `อักษรละติน` |
| tr `Latin alfabesi` | uk `Латиниця` | vi `Chữ Latinh` | zh `拉丁字母` |

  Serbian, the language whose readers see the switch, gets it too though it is a batch language: sr `Латиница`. Run the checker for all 21 catalogues: 0 problems each.

- [ ] **Step 2: Failing tests.** The preference: untouched is true; set false is kept and read back; a private window (storage throws) still answers. Playwright, against the dev server and local backend with a learnsub built from the Task 2 fixture: the switch is present and checked, the subtitle shows `Ljubav`, unchecking shows `Љубав`, and a learnsub without the forms has no switch.

- [ ] **Step 3: Implement.** In `Player.svelte`, the lower and upper units used for `plan(...)`, for `toAss(...)` and for the script of the translation side come through `inScript(units, latinScript() ? 'Latn' : null)`; `<LatinScript />` sits in the row with `<Readings>` when `hasScript` is true of either translation on screen.

- [ ] **Step 4: Run** the web suite, the `tsc` projects and the one Playwright test; take a screenshot of the player in each script into the work folder. **Commit.**

### Task 5: The site's own text follows the preference

**Files:**
- Modify: `web/src/lib/i18n/index.svelte.ts` (`loadCatalogue`, `loadLocale`), `web/src/routes/+layout.svelte`, `web/src/routes/+layout.ts`, `web/src/lib/native-language.svelte.ts` (`languageNames`), `web/src/routes/you/+page.svelte`
- Test: `web/src/lib/i18n/i18n.spec.ts`, `web/scripts/catalogue.spec.ts`

**Interfaces:**
- Consumes: `secondScript`, `convert` (Task 1); `latinScript`, `<LatinScript />` (Task 4).
- Produces: `loadLocale(code: string, second = false, catalogues = CATALOGUES)`: with `second` true and a language that has a second script, the messages are each converted and the tag given to `setDisplayLocale` and to `document.documentElement.lang` is `<code>-<script>` (`sr-Latn`); `i18n.locale` stays the catalogue's code. Changing `second` for the same code loads again.

- [ ] **Step 1: Failing tests.**
  - `loadLocale('sr', true)` with a stub catalogue `{ a: 'Љубав {count, plural, one {# ред} other {# редова}}' }`: `t('a', { count: 2 })` is `Ljubav 2 redova`; `i18n.locale` is `sr`; the display locale is `sr-Latn`. Then `loadLocale('sr', false)`: `Љубав 2 редова`, display locale `sr`. `loadLocale('de', true)` is unchanged German.
  - The whole real Serbian catalogue converted: no message has a letter matching `\p{Script=Cyrillic}`, and `checkTranslation(english[key], converted[key])` is null for every key.
  - `languageNames('sr').own` is `Srpski` with the preference on and `Српски` with it off.

- [ ] **Step 2: Run; they fail.**

- [ ] **Step 3: Implement.** The layout's effect reads `latinScript()` beside `nativeLanguage.code`, so the switch changes the site at once. On `/you`, `<LatinScript />` sits beside the language choice when `secondScript(nativeLanguage.code)` is defined.

- [ ] **Step 4: Run** the web suite and `tsc`; screenshot `/you` in Serbian in each script. **Commit.**

### Task 6: Documents, and one real gloss in both scripts

**Files:**
- Modify: `DESIGN.md` (the "Serbian is written in Latin script" paragraph, and where layers are described), `web/README.md` if it describes the layer's fields

- [ ] **Step 1: DESIGN.md.** The Serbian paragraph says what is built: both scripts stored, Latin by machine at generation, one browser-kept switch for the player and the site, on by default; and what is not: translations made earlier have one rendering, a language whose second script is not Latin, Chinese. The layer description names the optional `scripts` field.

- [ ] **Step 2: A real job.** On the local backend (`web/scripts/convex-local up`), gloss a clip of about two minutes into Serbian (spend a few cents, report it). Open it in the player: Latin by default, Cyrillic when switched, the `.ass` download in the script on screen. Screenshots into the work folder. If no Modal token is on this machine, align on the CPU through a scratch wrapper as the source-first rehearsal did, and say so.

- [ ] **Step 3: Whole-branch checks.** `./deploy --test`, the web suite, the three `tsc` projects, the checker for the 21 catalogues. **Commit.**
