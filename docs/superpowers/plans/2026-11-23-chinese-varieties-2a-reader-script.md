# Chinese varieties, stage 2a: the reader's script on the site. Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A viewer reads every Chinese line of a learnsub (the spoken line, both translations, the glosses under spoken
words) in the script they prefer, wherever the pipeline stored a rendering in it; each side is tagged and drawn in the
font of the script actually drawn; and the Get form preselects the Chinese subtitle track the design's rules name.

**Architecture:** The site carries what stage 1 stores (`script` on every Chinese layer, `scripts` on a source) into
the assembled learnsub, and `rebuild` gives each spoken word its form in the spoken line's rendering, as translation
words already have theirs. One browser-kept preference (`picked.svelte.ts`), or the script derived from the viewer's
browser tag, joins the Latin preference in one list of scripts the player reads in (`inScript`), so a Serbian
translation of a Chinese film is read by both. `sideScript` names the script drawn on each side for `lang`, fonts and
the `.ass` file. Nothing on the site converts text.

**Tech Stack:** SvelteKit with Svelte 5.57, TypeScript, vitest 4 (`environment: node`, every test must assert),
Playwright 1.64 against a dev server.

**Spec:** `docs/superpowers/specs/2026-11-23-chinese-varieties-design.md`, stage 2's first sentence in "Order of
work"; sections "Layers", "The reader's script", "Which of two Chinese subtitle tracks is used". Earlier design it
extends: `docs/superpowers/specs/2026-11-10-second-script-design.md` (the Serbian second script, which this follows
step for step). Measured browser and font facts: `/Users/jmz/git/learnsubs/work/chinese-support/experiments/e9-browsers/results.md`.

## Global Constraints

- Text is stored as written. The site never converts: no OpenCC, no table, no character mapping in `web/src`.
- A layer with no rendering in the script read is shown as written.
- Layers made before stage 1 (no `script`, no source `scripts`) and cowatch peers on an older build keep working. Every
  new field is optional; no protocol or layer version changes (Task 2 says why that is safe).
- No new translatable text. No catalogue file under `web/src/lib/i18n/` changes. The switch's label comes from
  `Intl.DisplayNames`; a malformed field is a `Fault` code (`learnsub.script`, `learnsub.words`), not a message.
- Codes stay `zh` and `yue` everywhere inside. A tag with a script (`zh-Hans`, `zh-Hant`, `yue-Hant`, `yue-Hans`) is
  composed only at the edges, by `langTag`: a `lang` attribute, a font, the `.ass` file.
- Subtitle fonts stay Noto Sans CJK SC and TC (`languages.json` `fonts`); Cantonese in traditional uses TC.
- Site code, its specs and site docs only: nothing in `learnsubs/`, `web/convex/` or prices.
- Tests, from `web/`. Vitest needs `PUBLIC_CONVEX_URL` from the base checkout (a worktree has no `web/.env.local`):
  `env "$(grep '^PUBLIC_CONVEX_URL=' /Users/jmz/git/learnsubs/web/.env.local | head -1)" npx vitest run <file>`.
  `npm run check` in a worktree stops at two false `Cannot find module './$types'` errors (in `src/routes/+layout.svelte`
  and `console/+page.svelte`): when only those appear, run `npx tsc --noEmit -p tsconfig.service-worker.json` and
  `npx tsc --noEmit -p tsconfig.scripts.json` by hand. e2e runs one test at a time against a dev server (Task 4 says
  how); a layout or styling change is tested by a screenshot.
- Never push and never deploy. Commit on the working branch. Before anything that takes more than about 2 minutes,
  say how long and ask.
- Scratch files (screenshots, one-off scripts) go in `/Users/jmz/git/learnsubs/work/chinese-varieties-2a/`.

## Review Focus

1. **A learnsub made before stage 1** (every film in the archive today): no switch, every line as written, tags and
   fonts guessed as before (now for `yue` too, the language's own script where the words don't tell), and no
   refusal for the missing fields. Task 1 (assembly), Task 2 (no forms, `inScript` returns its input), Task 4
   (`sideScript` falls back), Task 5 (no switch on screen) pin it.
2. **A traditional spoken line with a simplified gloss, for a viewer with no preference** (an English reader of a
   Taiwan film): both shown as written, each side tagged and drawn in its own script (`zh-Hant` over `zh-Hans`), and
   the switch neither on nor off but mixed. Task 4 and Task 5 pin it.
3. **A character outside the Basic Multilingual Plane** (𡃁, "young lad", two UTF-16 units, one code point): a
   rendering's line lengths are compared in code points, and the spoken word after it gets its own form, not its
   neighbour's. Task 1 and Task 2 pin it.
4. **A cowatch session between a new host and an old guest, and the reverse:** the old guest plays the new learnsub
   in the stored script; a new guest plays an old host's learnsub as written. Task 2 pins both.
5. **A viewer who flips the switch while paused in the study look:** the spoken words, the translation and the
   glosses under the spoken words all change script together, and each keeps its side's tag. Task 4 (drawn markup)
   and Task 5 (the player) pin it.

---

### Task 1: The assembled learnsub carries each layer's script and the spoken line's rendering

**Files:**
- Create: `web/src/lib/render/fixtures/layers-han.json`
- Modify: `web/src/lib/learnsub/v3.ts` (types at 5-39; `validateV3` at 117-133; a new `validateSourceScripts` beside `validateScripts`)
- Modify: `web/src/lib/learnsub/layers.ts` (types at 11-21; `splitTimings` at 39-40, 60, 74; `assembleTimings` at 89-91)
- Test: `web/src/lib/render/han.spec.ts` (new), `web/src/lib/learnsub/layers.spec.ts` (rewrite the test at 174-192)

**Interfaces:**
- Produces, in `web/src/lib/learnsub/v3.ts`:
  - `export type HanScript = 'Hans' | 'Hant'` and `export const HAN_SCRIPTS: readonly HanScript[] = ['Hans', 'Hant']`
  - `export interface SourceTrack extends CueTrack { script?: HanScript; scripts?: Record<string, { texts: string[] }> }`,
    and `Timings.source: SourceTrack`.
  - `Translation.script?: HanScript`
  - `validateV3` also throws `Invalid learnsub: script.` for a `script` (source or translation) not in `HAN_SCRIPTS`,
    and `Invalid learnsub: source script.` unless `source.scripts` is an object whose every key is in `HAN_SCRIPTS` and
    whose every entry has `texts`: strings, as many as the source's cues, each as long in code points (`[...s].length`)
    as the stored line at its place (a source with `scripts` and no `texts`, or a null stored line, is refused).
- Produces, in `web/src/lib/learnsub/layers.ts`: `SourceLayer.script?: HanScript`, `SourceLayer.scripts?:
  SourceTrack['scripts']`, `TranslationLayer.script?: HanScript`. `assembleTimings` copies the three fields when
  present; `splitTimings` accepts them (its `known` lists) and gives them back.

The fixture is what stage 1's `learnsubs/layers.py` (`translation_layer`, `han.rendering`) wrote on 2026-11-23 for a
traditional Mandarin source with two glosses: a Chinese gloss in simplified, carrying its traditional rendering with
glosses, and a Serbian gloss carrying Latin. Lines: 你快跟著我兩年了 "you've been following me for almost two years"
(traditional; simplified 你快跟着我两年了), 那個𡃁仔說 "that lad said" (traditional; simplified 那个𡃁仔说; 𡃁 is outside
the BMP and is the same in both), glossed 你跟着我快两年了 and 那个小伙子说 "that young guy said".

- [ ] **Step 1: Write the fixture** `web/src/lib/render/fixtures/layers-han.json`, exactly this (line breaks free):

```json
{"layers": {
"source": {"format": "learnsub-source", "version": 5, "lang": "zh", "cues": [[1000, 3000, "b72fc59c"], [3000, 5000, "0a06b7f4"]], "shifts": [0, 0], "texts": ["你快跟著我兩年了", "那個𡃁仔說"], "words": [{"cue": 0, "runs": [0, 1], "start": 1.0, "end": 1.2, "read": ["nǐ", ""]}, {"cue": 0, "runs": [1, 2], "start": 1.2, "end": 1.4, "read": ["kuài", ""]}, {"cue": 0, "runs": [2, 4], "start": 1.4, "end": 1.8, "read": ["gēnzhe", ""]}, {"cue": 0, "runs": [4, 5], "start": 1.8, "end": 2.0, "read": ["wǒ", ""]}, {"cue": 0, "runs": [5, 7], "start": 2.0, "end": 2.5, "read": ["liǎngnián", ""]}, {"cue": 0, "runs": [7, 8], "start": 2.5, "end": 2.7, "read": ["le", ""]}, {"cue": 1, "runs": [0, 2], "start": 3.1, "end": 3.5, "read": ["nàge", ""]}, {"cue": 1, "runs": [2, 4], "start": 3.5, "end": 4.0}, {"cue": 1, "runs": [4, 5], "start": 4.0, "end": 4.3, "read": ["shuō", ""]}], "script": "Hant", "scripts": {"Hans": {"texts": ["你快跟着我两年了", "那个𡃁仔说"]}}},
"translations": [
{"format": "learnsub-translation", "version": 5, "kind": "gloss", "language": "zh", "cues": [[1000, 3000, "38be64db"], [3000, 5000, "5b0cf3b4"]], "texts": ["你跟着我快两年了", "那个小伙子说"], "units": [{"start": 1.0, "end": 3.0, "tr": [[0, [0, 1]], [0, [1, 3]], [0, [3, 4]], [0, [4, 5]], [0, [5, 7]], [0, [7, 8]]], "influence": [[1.0, 0, 0, 0, 0, 0], [0, 0, 1.0, 0, 0, 0], [0, 0, 0, 1.0, 0, 0], [0, 1.0, 0, 0, 0, 0], [0, 0, 0, 0, 1.0, 0], [0, 0, 0, 0, 0, 1.0]], "glosses": ["你", "快要", "跟着", "我", "两年", "了"], "src": [0, 1, 2, 3, 4, 5]}, {"start": 3.0, "end": 5.0, "tr": [[1, [0, 2]], [1, [2, 5]], [1, [5, 6]]], "influence": [[1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]], "glosses": ["那个", "小伙子", "说"], "src": [6, 7, 8]}], "script": "Hans", "scripts": {"Hant": {"texts": ["你跟著我快兩年了", "那個小夥子說"], "tr": [[[0, [0, 1]], [0, [1, 3]], [0, [3, 4]], [0, [4, 5]], [0, [5, 7]], [0, [7, 8]]], [[1, [0, 2]], [1, [2, 5]], [1, [5, 6]]]], "glosses": [["你", "快要", "跟著", "我", "兩年", "了"], ["那個", "小夥子", "說"]]}}},
{"format": "learnsub-translation", "version": 5, "kind": "gloss", "language": "sr", "cues": [[1000, 3000, "7364c1b4"], [3000, 5000, "0233adf9"]], "texts": ["Прати ме скоро две године.", "Тај момак каже."], "units": [{"start": 1.0, "end": 3.0, "tr": [[0, [0, 5]], [0, [6, 8]], [0, [9, 14]], [0, [15, 18]], [0, [19, 26]]], "influence": [[0, 0, 1.0, 0, 0, 0], [0, 0, 0, 1.0, 0, 0], [0, 1.0, 0, 0, 0, 0], [0, 0, 0, 0, 1.0, 0], [0, 0, 0, 0, 1.0, 0]], "glosses": ["ти", "скоро", "прати", "мене", "две године", ""], "src": [0, 1, 2, 3, 4, 5]}, {"start": 3.0, "end": 5.0, "tr": [[1, [0, 3]], [1, [4, 9]], [1, [10, 15]]], "influence": [[1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]], "glosses": ["тај", "момак", "каже"], "src": [6, 7, 8]}], "scripts": {"Latn": {"texts": ["Prati me skoro dve godine.", "Taj momak kaže."], "tr": [[[0, [0, 5]], [0, [6, 8]], [0, [9, 14]], [0, [15, 18]], [0, [19, 26]]], [[1, [0, 3]], [1, [4, 9]], [1, [10, 15]]]], "glosses": [["ti", "skoro", "prati", "mene", "dve godine", ""], ["taj", "momak", "kaže"]]}}}
]}}
```

(Serbian glosses, for the reader: прати "follows", ме "me", скоро "almost", две године "two years", тај момак каже
"that guy says".)

- [ ] **Step 2: Write the failing tests.** `web/src/lib/render/han.spec.ts` (Tasks 2 and 4 add to it):

```ts
/** A Chinese film whose layers record their script (layers-han.json, what stage 1's pipeline writes): a traditional
 * spoken line with its simplified rendering, a simplified Chinese gloss with its traditional one, a Serbian gloss. */
import { describe, expect, it } from 'vitest';
import fixture from './fixtures/layers-han.json' with { type: 'json' };
import { assembleTimings, splitTimings, type Layers } from '../learnsub/layers';
import { validateV3, type Timings } from '../learnsub/v3';

const layers = () => structuredClone({ lang: 'zh', source: fixture.layers.source, translations: fixture.layers.translations }) as unknown as Layers;
const timings = () => assembleTimings(layers());
/** The same film as layers made before stage 1: no `script`, and no rendering but the Serbian gloss's Latin. */
const before = (): Timings => {
	const l = layers();
	delete l.source.script; delete l.source.scripts; delete l.translations[0].scripts;
	for (const t of l.translations) delete t.script;
	return assembleTimings(l);
};

describe('layers that record a Han script', () => {
	it('assemble with each script and the spoken line\'s rendering, pass validation, and split back into the same layers', () => {
		const t = timings();
		expect(() => validateV3(t)).not.toThrow();
		expect(t.source).toStrictEqual({ cues: fixture.layers.source.cues, texts: ['你快跟著我兩年了', '那個𡃁仔說'], script: 'Hant',
			scripts: { Hans: { texts: ['你快跟着我两年了', '那个𡃁仔说'] } } });
		expect(t.translations.map((x) => x.script)).toEqual(['Hans', undefined]);
		expect(t.translations[0].scripts!.Hant.texts).toEqual(['你跟著我快兩年了', '那個小夥子說']);
		expect(splitTimings(t)).toEqual(layers());
	});
	it('made before stage 1 assemble with neither field, and pass validation', () => {
		const t = before();
		expect(() => validateV3(t)).not.toThrow();
		expect(t.source).toStrictEqual({ cues: fixture.layers.source.cues, texts: ['你快跟著我兩年了', '那個𡃁仔說'] });
		expect(t.translations[0]).not.toHaveProperty('script');
	});
	type Rendering = { texts: unknown[] };
	it.each([
		['another number of lines', (r: Rendering) => { r.texts.pop(); }],
		['a line that is not text', (r: Rendering) => { r.texts[0] = null; }],
		// 6 code points where the stored 那個𡃁仔說 has 5; both are 6 UTF-16 units long
		['a line one code point longer', (r: Rendering) => { r.texts[1] = '那个小伙仔说'; }],
		['a line one code point shorter', (r: Rendering) => { r.texts[0] = '你快跟着我两年'; }],
	])('are refused with a spoken-line rendering of %s', (_, spoil) => {
		const t = timings();
		spoil(t.source.scripts!.Hans as Rendering);
		expect(() => validateV3(t)).toThrow('Invalid learnsub: source script');
	});
	it('are refused with a spoken-line rendering that is not renderings by Han script', () => {
		for (const scripts of [[], { Hans: { texts: 'x' } }, { Latn: { texts: ['你快跟着我两年了', '那个𡃁仔说'] } }]) {
			const t = timings();
			(t.source as { scripts: unknown }).scripts = scripts;
			expect(() => validateV3(t), JSON.stringify(scripts)).toThrow('Invalid learnsub: source script');
		}
	});
	it('accept a rendering line as long in code points, whatever its length in UTF-16', () => {
		const t = timings();
		t.source.scripts!.Hans.texts[1] = '那个小仔说'; // 5 code points and 5 UTF-16 units, beside the stored 5 and 6
		expect(() => validateV3(t)).not.toThrow();
	});
	it('are refused with a script that is not Hans or Hant', () => {
		const source = timings(), translation = timings();
		(source.source as { script: unknown }).script = 'hant';
		(translation.translations[0] as { script: unknown }).script = 'Latn';
		expect(() => validateV3(source)).toThrow('Invalid learnsub: script');
		expect(() => validateV3(translation)).toThrow('Invalid learnsub: script');
	});
});
```

In `web/src/lib/learnsub/layers.spec.ts`, rewrite the test at lines 174-192 so that after `assembleTimings` it expects
the fields carried: `expect(t.source).toStrictEqual({ cues: [[1000, 2000, 'a']], texts: ['汉语'], script: 'Hans',
scripts: { Hant: { texts: ['漢語'] } } })`, `expect(t.translations[0].script).toBe('Hans')`, keep the
`toMatchObject` on the translation's rendering, and replace the last line with
`expect(splitTimings(t)).toEqual(JSON.parse(JSON.stringify({ ...layers, source, translations: [zh] })))`. Its comment
says the site now carries both fields.

- [ ] **Step 3: Run them to see them fail**

Run: `env "$(grep '^PUBLIC_CONVEX_URL=' /Users/jmz/git/learnsubs/web/.env.local | head -1)" npx vitest run src/lib/render/han.spec.ts src/lib/learnsub/layers.spec.ts`
Expected: FAIL: `t.source` lacks `script` and `scripts`; `splitTimings` throws `Learnsub doesn't fit layers: source field script.`

- [ ] **Step 4: Implement** the Interfaces above. `validateSourceScripts(x: unknown, source: SourceTrack)` sits beside
  `validateScripts` and is called from `validateV3` after `validateTrack(raw.source)`; compare lengths with
  `[...text].length`, never `.length`. Update the header comment of `v3.ts` (Python parity: the pipeline's export never
  carries these fields, and `learnsubs/layers.py` `check_scripts` is the Python check of the same rule) and of
  `layers.ts` (assembling now carries `script` and a source's `scripts`).

- [ ] **Step 5: Run the tests**

Run: the Step 3 command, then `env "$(grep '^PUBLIC_CONVEX_URL=' /Users/jmz/git/learnsubs/web/.env.local | head -1)" npm test`
Expected: PASS, every file.

- [ ] **Step 6: Commit**

```bash
git add web/src/lib/render/fixtures/layers-han.json web/src/lib/render/han.spec.ts web/src/lib/learnsub/v3.ts web/src/lib/learnsub/layers.ts web/src/lib/learnsub/layers.spec.ts
git commit -m "The assembled learnsub carries each Chinese layer's script and the spoken line's rendering, which validateV3 checks line by line in code points"
```

### Task 2: Every drawn word has its form in every rendering, and the player reads in a list of scripts

**Files:**
- Modify: `web/src/lib/render/rebuild.ts` (`keptUnits` at 23-57, `rebuild` at 62-70)
- Modify: `web/src/lib/render/learnsub.ts` (`Word.scripts` doc at 27-29, `hasScript` at 32-34, `inScript` at 35-45, `RenderTranslation` at 60, `Learnsub` at 61-72, `parseLearnsub` at 82-135)
- Modify, callers kept to today's behaviour: `web/src/lib/render/Player.svelte:159-164`, `web/src/lib/render/build.ts`, `web/src/routes/job/[id]/+page.svelte:101`, `web/scripts/debug-pages.ts:23`
- Test: `web/src/lib/render/han.spec.ts`; update `web/src/lib/render/script.spec.ts` (65, 75-77, 92, 112-119) and `web/src/lib/render/learnsub.spec.ts` (190-200) to the list form

**Interfaces:**
- Consumes: `HanScript`, `SourceTrack`, `Translation.script` (Task 1).
- Produces, in `web/src/lib/render/learnsub.ts`:
  - `Word.scripts` is now on spoken words too: the word in the spoken line's rendering, `{ surface, core }` by script.
  - `Learnsub.sourceScript?: HanScript` (the spoken line's stored script) and `RenderTranslation.script?: HanScript`.
  - `hasScript(units: Unit[], script: string): boolean`: whether any spoken or translated word has a form in `script`.
  - `inScript(units: Unit[], scripts: readonly string[]): Unit[]`: each word (spoken or translated) that has a form in
    one of `scripts` shows the first such; each spoken word's gloss likewise from its `glosses`. Returns `units` itself
    when `scripts` is empty or no word has a form in any of them.
  - `parseLearnsub` keeps `sourceScript` and each translation's `script` when they are `'Hans'` or `'Hant'`, throws
    `Fault('learnsub.script')` for any other value, and checks spoken words' `scripts` as it checks translated words'
    (`Fault('learnsub.words')`).
- Produces, in `web/src/lib/render/build.ts`: `learnsubAss(t: Timings, th?: Theme, selection?: number, read: readonly string[] = [])`.
- In `Player.svelte`, `readIn` becomes `const read = $derived(latinScript() ? ['Latn'] : [])`, used for both `inScript`
  calls; the job page passes `latinScript() ? ['Latn'] : []`; `debug-pages.ts` passes `['Latn']`. Task 5 replaces the
  first two with the reader's scripts.

Why the cowatch addition needs no version: a guest checks the drawn learnsub with `parseLearnsub`
(`cowatch/meta.ts:69`). Today's parser builds each translation as `{ kind, language, units }` and the learnsub from
named fields, so `sourceScript` and `script` are dropped; it keeps a spoken word whole (`named`, `learnsub.ts:88-92`),
so a spoken word's `scripts` reaches an old player, whose `inScript` reads only translated words' forms and spoken
words' `glosses`. The host's meta is resource 0 of the film's swarm, capped at 64 MiB (`convex/cowatchRules.ts`
`MAX_META`), far above a film's forms. The Serbian change added `scripts` the same way (2026-11-10).

- [ ] **Step 1: Write the failing tests** (add to `han.spec.ts`; extend its imports with `rebuild` from `./rebuild`,
  `hasScript, inScript, parseLearnsub, type Unit` from `./learnsub`, and `Fault` from `../fault`)

```ts
const units = (t: Timings = timings(), selection = 0) => rebuild(t, selection).learnsub.units;
const surfaces = (us: Unit[], side: 'src_words' | 'tr_words') => us.map((u) => u[side].map((w) => w.surface));
const glosses = (us: Unit[]) => us.map((u) => u.src_words.map((w) => w.gloss));

describe('the drawn words', () => {
	it('give each spoken word its form in the spoken line\'s rendering, placed by code points', () => {
		const [first, second] = units();
		expect(first.src_words.map((w) => w.scripts)).toEqual(['你', '快', '跟着', '我', '两年', '了'].map((s) => ({ Hans: { surface: s, core: s } })));
		// 𡃁 is one code point and two UTF-16 units: the word after it is still 说 "said"
		expect(second.src_words.map((w) => [w.surface, w.scripts!.Hans.surface])).toEqual([['那個', '那个'], ['𡃁仔', '𡃁仔'], ['說', '说']]);
	});
	it('carry the scripts the layers record', () => {
		const { learnsub } = rebuild(timings(), 0);
		expect(learnsub.sourceScript).toBe('Hant');
		expect(learnsub.translations.map((x) => x.script)).toEqual(['Hans', undefined]);
	});
	it('of a learnsub made before stage 1 have no forms and no scripts', () => {
		const { learnsub } = rebuild(before(), 0);
		expect(learnsub).not.toHaveProperty('sourceScript');
		expect(learnsub.translations[0]).not.toHaveProperty('script');
		expect(learnsub.units.some((u) => [...u.src_words, ...u.tr_words].some((w) => 'scripts' in w || 'glosses' in w))).toBe(false);
	});
});

describe('inScript', () => {
	it('reads the spoken line, the translation and the glosses under the spoken words in the script asked for', () => {
		const hans = inScript(units(), ['Hans']), hant = inScript(units(), ['Hant']);
		expect(surfaces(hans, 'src_words')).toEqual([['你', '快', '跟着', '我', '两年', '了'], ['那个', '𡃁仔', '说']]);
		expect(surfaces(hans, 'tr_words')).toEqual([['你', '跟着', '我', '快', '两年', '了'], ['那个', '小伙子', '说']]);
		expect(surfaces(hant, 'src_words')).toEqual([['你', '快', '跟著', '我', '兩年', '了'], ['那個', '𡃁仔', '說']]);
		expect(surfaces(hant, 'tr_words')).toEqual([['你', '跟著', '我', '快', '兩年', '了'], ['那個', '小夥子', '說']]);
		expect(glosses(hant)).toEqual([['你', '快要', '跟著', '我', '兩年', '了'], ['那個', '小夥子', '說']]);
	});
	it('reads a Serbian translation of a Chinese film by each side\'s own script', () => {
		const shown = inScript(units(timings(), 1), ['Latn', 'Hans']);
		expect(surfaces(shown, 'src_words')).toEqual([['你', '快', '跟着', '我', '两年', '了'], ['那个', '𡃁仔', '说']]);
		expect(surfaces(shown, 'tr_words')).toEqual([['Prati', 'me', 'skoro', 'dve', 'godine.'], ['Taj', 'momak', 'kaže.']]);
		expect(glosses(shown)).toEqual([['ti', 'skoro', 'prati', 'mene', 'dve godine', undefined], ['taj', 'momak', 'kaže']]);
		expect(surfaces(inScript(units(timings(), 1), ['Hant']), 'tr_words')[0][0]).toBe('Прати');
	});
	it('returns what it was given for no script, a script nothing has, and units without forms', () => {
		const stored = units(), old = units(before());
		expect(inScript(stored, [])).toBe(stored);
		expect(inScript(stored, ['Grek'])).toBe(stored);
		expect(inScript(old, ['Hans'])).toBe(old);
	});
	it('is told by hasScript of a rendering only the spoken words have', () => {
		expect(hasScript(units(timings(), 1), 'Hans')).toBe(true);
		expect(hasScript(units(timings(), 1), 'Hant')).toBe(false);
		expect(hasScript(units(before(), 1), 'Hans')).toBe(false);
	});
});

describe('a drawn learnsub from a cowatch peer', () => {
	const sent = (t: Timings = timings()) => JSON.parse(JSON.stringify(rebuild(t, 0).learnsub));
	const code = (x: unknown) => { try { parseLearnsub(x); return null; } catch (e) { return (e as Fault).code; } };
	it('keeps the stored scripts and the spoken words\' forms', () => {
		const parsed = parseLearnsub(sent());
		expect(parsed.sourceScript).toBe('Hant');
		expect(parsed.translations.map((x) => x.script)).toEqual(['Hans', undefined]);
		expect(surfaces(inScript(parsed.translations[0].units, ['Hans']), 'src_words')[0]).toEqual(['你', '快', '跟着', '我', '两年', '了']);
	});
	it('from a host on an older build is drawn as written', () => {
		const parsed = parseLearnsub(sent(before()));
		expect(parsed).not.toHaveProperty('sourceScript');
		expect(inScript(parsed.translations[0].units, ['Hans'])).toBe(parsed.translations[0].units);
	});
	it.each([['Latn'], ['hant'], [7]])('refuses a stored script %s', (bad) => {
		expect(code({ ...sent(), sourceScript: bad })).toBe('learnsub.script');
		const learnsub = sent();
		learnsub.translations[0].script = bad;
		expect(code(learnsub)).toBe('learnsub.script');
	});
	it.each([['a list', []], ['text', '跟着'], ['a form without its core', { Hans: { surface: '跟着' } }], ['a form that is nothing', { Hans: null }]])(
		'refuses spoken-word forms that are %s', (_, forms) => {
			const learnsub = sent();
			learnsub.translations[0].units[0].src_words[2].scripts = forms;
			expect(code(learnsub)).toBe('learnsub.words');
		});
});
```

In `script.spec.ts` and `learnsub.spec.ts`, change each `inScript(x, 'Latn')` to `inScript(x, ['Latn'])`,
`inScript(x, null)` to `inScript(x, [])`, `inScript(x, 'Grek')` to `inScript(x, ['Grek'])`, and in `script.spec.ts`
`learnsubAss(…, 'Latn')` to `learnsubAss(…, ['Latn'])` and `learnsubAss(…, null)` to `learnsubAss(…, [])`. No
expected value changes.

- [ ] **Step 2: Run to see them fail**

Run: `env "$(grep '^PUBLIC_CONVEX_URL=' /Users/jmz/git/learnsubs/web/.env.local | head -1)" npx vitest run src/lib/render/han.spec.ts`
Expected: FAIL: spoken words have no `scripts`; `learnsub.sourceScript` is undefined.

- [ ] **Step 3: Implement** the Interfaces. In `keptUnits`, a spoken word's forms are `word(r.texts[cue], runs)` for
  each entry of `learnsub.source.scripts`, as translated words' are made from the translation's `scripts`; a word gets
  `scripts` only when the source has a rendering. `rebuild` copies `t.source.script` to `sourceScript` and each
  translation's `script`, only when present.

- [ ] **Step 4: Run the tests**

Run: `env "$(grep '^PUBLIC_CONVEX_URL=' /Users/jmz/git/learnsubs/web/.env.local | head -1)" npm test`, then `npm run check` (see Global Constraints)
Expected: PASS; check reports no error but the two known false ones.

- [ ] **Step 5: An old guest plays the new learnsub.** Check it once with today's parser, not committed:

```bash
mkdir -p /Users/jmz/git/learnsubs/work/chinese-varieties-2a
git -C /Users/jmz/git/learnsubs/.claude/worktrees/interesting-fermat-ce379f show cf812154:web/src/lib/render/learnsub.ts > /Users/jmz/git/learnsubs/.claude/worktrees/interesting-fermat-ce379f/web/src/lib/render/learnsub-before.ts
```

Write `/Users/jmz/git/learnsubs/work/chinese-varieties-2a/old-guest.ts`: with absolute imports from the worktree's
`web/src/lib`, it assembles the fixture's layers (`assembleTimings`), makes the drawn learnsub (`rebuild` from
`render/rebuild.ts`, which has no catalogue), sends it through `JSON.parse(JSON.stringify(...))`, and parses and reads
it with `parseLearnsub` and `inScript` from `render/learnsub-before.ts` (their old signatures: `inScript(units, 'Latn')`).
It prints the spoken and translated surfaces of translation 0 and 1. Run
`node --import tsx /Users/jmz/git/learnsubs/work/chinese-varieties-2a/old-guest.ts` from `web/`, then
`rm web/src/lib/render/learnsub-before.ts`.
Expected: no throw; translation 0 reads 你 快 跟著 我 兩年 了 over 你 跟着 我 快 两年 了 (as stored); translation 1 reads
the same spoken words over Prati me skoro dve godine. (its Latin, as an old guest who reads Latin sees it today).

- [ ] **Step 6: Commit**

```bash
git add web/src/lib/render/rebuild.ts web/src/lib/render/learnsub.ts web/src/lib/render/build.ts web/src/lib/render/Player.svelte web/src/routes/job/\[id\]/+page.svelte web/scripts/debug-pages.ts web/src/lib/render/han.spec.ts web/src/lib/render/script.spec.ts web/src/lib/render/learnsub.spec.ts
git commit -m "Each spoken word of a drawn learnsub has its form in the spoken line's rendering, the drawn learnsub names each layer's script, and inScript reads in a list of scripts, so a Chinese and a Serbian rendering can be read at once"
```

### Task 3: The script a viewer reads Chinese in

**Files:**
- Modify: `web/src/lib/languages.ts` (`LanguageInfo` at 12; new functions after `langTag` at 61-64)
- Modify: `web/src/lib/render/track-choice.ts` (`trackScript` at 96-102 reads tags through `scriptOfTag`)
- Modify: `web/src/lib/picked.svelte.ts` (after the Latin choice, 43-52)
- Modify: `web/src/lib/native-language.svelte.ts`
- Test: `web/src/lib/languages.spec.ts`, `web/src/lib/picked.spec.ts`, `web/src/lib/native-language.spec.ts`

**Interfaces:**
- Consumes: `HanScript` (Task 1).
- Produces, in `web/src/lib/languages.ts`:
  - `LanguageInfo.scripts?: string[]` (the registry's field, `zh` and `yue` today).
  - `isChinese(code: string | null | undefined): boolean`: the language's text may be in either Han script (its entry
    has `scripts`).
  - `scriptOfTag(tag: string): HanScript | undefined`: the tag's script subtag (`hans`, `hant`), else its region (`cn`,
    `sg`: Hans; `tw`, `hk`, `mo`: Hant), case and `_` ignored; undefined when it names neither. This is the tag half of
    `trackScript`, which now calls it.
  - `readerScriptOf(code: string, tag?: string): HanScript | null`: for `zh`, `scriptOfTag(tag)` or `'Hans'`; for
    `yue`, `'Hans'` only when the tag's script subtag is `hans`, else `'Hant'`; for any other language, null.
- Produces, in `web/src/lib/picked.svelte.ts`: `chosenChineseScript(): HanScript | undefined` and
  `setChineseScript(script: HanScript): void`, kept in this browser under `chineseScript`; anything else kept there
  reads as unset; a private window still switches.
- Produces, in `web/src/lib/native-language.svelte.ts`:
  - `browserTag(code: string): string | undefined`: the first of the browser's tags whose `normalizeLanguage` is `code`.
  - `readerScript(): HanScript | null`: the chosen script, else `readerScriptOf(nativeLanguage.code, browserTag(nativeLanguage.code))`.
    Reactive: it reads `$state` only.
  - `scriptsRead(): string[]`: `'Latn'` when `latinScript()`, then `readerScript()` when set: what the player reads in.

- [ ] **Step 1: Write the failing tests.** In `languages.spec.ts` (import the three new functions):

```ts
describe('the Chinese script of a tag', () => {
	it('is its script subtag, else its region', () => {
		expect(['zh-Hans', 'zh-CN', 'zh_SG', 'cmn-Hans', 'zh-Hans-HK', 'yue-Hans'].map((t) => scriptOfTag(t))).toEqual(Array(6).fill('Hans'));
		expect(['zh-Hant', 'zh-TW', 'zh-HK', 'zh-MO', 'zh-Hant-TW', 'zh-Hant-CN', 'yue-HK'].map((t) => scriptOfTag(t))).toEqual(Array(7).fill('Hant'));
		expect(['zh', 'yue', 'en-US', 'zh-yue', ''].map((t) => scriptOfTag(t))).toEqual(Array(5).fill(undefined));
	});
	it('gives a reader of Chinese their script until they choose one, and nobody else one', () => {
		expect(['zh-TW', 'zh-HK', 'zh-MO', 'zh-Hant', 'zh-Hant-HK'].map((t) => readerScriptOf('zh', t))).toEqual(Array(5).fill('Hant'));
		expect(['zh-CN', 'zh-SG', 'zh', undefined].map((t) => readerScriptOf('zh', t))).toEqual(Array(4).fill('Hans'));
		expect(['yue-HK', 'yue', 'yue-CN', undefined].map((t) => readerScriptOf('yue', t))).toEqual(Array(4).fill('Hant'));
		expect(readerScriptOf('yue', 'yue-Hans')).toBe('Hans');
		expect(readerScriptOf('en', 'en-US')).toBeNull();
		expect(readerScriptOf('ja', 'zh-TW')).toBeNull();
	});
	it('isChinese is the languages written in either Han script', () => {
		expect(['zh', 'yue'].map(isChinese)).toEqual([true, true]);
		expect(['ja', 'sr', '', undefined, null].map(isChinese)).toEqual([false, false, false, false, false]);
	});
});
```

In `picked.spec.ts`, with its `picked(storage)` helper:

```ts
describe('the Chinese script choice', () => {
	it('is unset until the viewer touches it', async () => {
		expect((await picked({})).chosenChineseScript()).toBeUndefined();
		expect((await picked({ chineseScript: 'maybe' })).chosenChineseScript()).toBeUndefined();
	});
	it('is kept in this browser and read back', async () => {
		const kept: Record<string, string> = {};
		(await picked(kept)).setChineseScript('Hant');
		expect(kept).toEqual({ chineseScript: 'Hant' });
		expect((await picked(kept)).chosenChineseScript()).toBe('Hant');
	});
	it.each([['no storage', null], ['a private window', 'throws' as const]])('still switches with %s', async (_, storage) => {
		const p = await picked(storage);
		p.setChineseScript('Hans');
		expect(p.chosenChineseScript()).toBe('Hans');
	});
});
```

In `native-language.spec.ts` (add `afterEach, vi` to its vitest import):

```ts
/** The two modules afresh, for a browser that prefers `languages` and keeps `kept`. */
async function viewer(languages: string[], kept: Record<string, string> = {}) {
	vi.resetModules();
	vi.stubGlobal('navigator', { languages, language: languages[0] });
	vi.stubGlobal('localStorage', { getItem: (k: string) => kept[k] ?? null, setItem: (k: string, v: string) => { kept[k] = v; }, removeItem: (k: string) => { delete kept[k]; } });
	return { ...(await import('./native-language.svelte.ts')), ...(await import('./picked.svelte.ts')) };
}
afterEach(() => vi.unstubAllGlobals());

describe('the script a viewer reads Chinese in', () => {
	it.each([
		[['zh-TW', 'zh', 'en-US'], 'zh', 'Hant'], [['zh-Hant-HK', 'en-HK'], 'zh', 'Hant'], [['zh-MO', 'zh', 'pt'], 'zh', 'Hant'],
		[['zh-CN'], 'zh', 'Hans'], [['zh-SG'], 'zh', 'Hans'], [['zh'], 'zh', 'Hans'],
		[['yue-HK', 'zh-HK'], 'yue', 'Hant'], [['yue-Hans'], 'yue', 'Hans'], [['en-US'], 'en', null],
	])('follows a browser that prefers %j until they choose', async (languages, native, script) => {
		const v = await viewer(languages);
		expect(v.nativeLanguage.code).toBe(native);
		expect(v.readerScript()).toBe(script);
	});
	it('follows the browser\'s tag for the language the viewer chose', async () => {
		expect((await viewer(['en-US', 'zh-TW'], { 'native-language': 'zh' })).readerScript()).toBe('Hant');
		expect((await viewer(['en-US'], { 'native-language': 'zh' })).readerScript()).toBe('Hans');
	});
	it('is the viewer\'s choice once they make one, whoever they are', async () => {
		expect((await viewer(['zh-CN'], { chineseScript: 'Hant' })).readerScript()).toBe('Hant');
		expect((await viewer(['en-US'], { chineseScript: 'Hant' })).readerScript()).toBe('Hant');
		const v = await viewer(['zh-TW']);
		v.setChineseScript('Hans');
		expect(v.readerScript()).toBe('Hans');
	});
	it('joins the Latin choice in what the player reads in', async () => {
		expect((await viewer(['zh-TW'])).scriptsRead()).toEqual(['Latn', 'Hant']);
		expect((await viewer(['en-US'])).scriptsRead()).toEqual(['Latn']);
		expect((await viewer(['en-US'], { latinScript: 'false' })).scriptsRead()).toEqual([]);
	});
});
```

- [ ] **Step 2: Run to see them fail**

Run: `env "$(grep '^PUBLIC_CONVEX_URL=' /Users/jmz/git/learnsubs/web/.env.local | head -1)" npx vitest run src/lib/languages.spec.ts src/lib/picked.spec.ts src/lib/native-language.spec.ts src/lib/render/track-choice.spec.ts`
Expected: FAIL: the new functions are not exported. `track-choice.spec.ts` passes before and must pass after.

- [ ] **Step 3: Implement** the Interfaces. `native-language.svelte.ts` already imports `picked.svelte.ts`; the reverse
  import would be a cycle, so the derived script lives in `native-language.svelte.ts`.

- [ ] **Step 4: Run the tests**

Run: the Step 2 command, then `npm test`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add web/src/lib/languages.ts web/src/lib/render/track-choice.ts web/src/lib/picked.svelte.ts web/src/lib/native-language.svelte.ts web/src/lib/languages.spec.ts web/src/lib/picked.spec.ts web/src/lib/native-language.spec.ts
git commit -m "The script a viewer reads Chinese in: their choice, kept in this browser, or else their browser's tag for their language (traditional for Taiwan, Hong Kong, Macau or Hant; Cantonese unless the tag says Hans), and none for a viewer who reads neither"
```

### Task 4: Each side's tag, font and `.ass` style follow the script drawn

**Files:**
- Modify: `web/src/lib/languages.ts` (`langTag` at 61-64)
- Modify: `web/src/lib/render/han-script.ts` (`sideScript` at 37-42; new `signsScript`)
- Modify: `web/src/lib/render/build.ts` (the `scripts` passed to `toAss`)
- Modify: `web/src/lib/render/Player.svelte` (169-174: the stored scripts and `read`; 551: the signs' script)
- Modify: `web/src/app.css` (35: a `--zh-hant` stack; 134: the `:lang` rules)
- Create: `web/e2e/han-script.spec.ts` (Task 5 adds to it)
- Test: `web/src/lib/languages.spec.ts` (replace 99-105), `web/src/lib/render/han-script.spec.ts`, `web/src/lib/render/han.spec.ts`

**Interfaces:**
- Consumes: `isChinese` (Task 3); `Learnsub.sourceScript`, `RenderTranslation.script`, `inScript`, `learnsubAss(…, read)` (Task 2).
- Produces:
  - `langTag(code: string, script?: string | null): string`: `${code}-${script}` when a script is given and either the
    language is Chinese (`isChinese`) or the script is not its own; else `code`. Today it gives `zh` for simplified and
    `yue` for traditional; its only callers are `Subtitles.svelte:82` and `Signs.svelte:79`. CSS `:lang(zh)` matches
    `zh-Hans` as it matched `zh`.
  - `sideScript(units: readonly Unit[], side: 'src_words' | 'tr_words', code: string | null | undefined, stored?: HanScript | null, read: readonly string[] = []): HanScript | null`
    in `han-script.ts`: null unless `isChinese(code)`; else the first of `read` that is a Han script and some word on
    that side has a form in; else `stored`; else `hanScript` of the side's words; else the language's own script
    (`info(code).script`: `zh` Hans, `yue` Hant).
  - `signsScript(signs: readonly Cue[], code: string | null | undefined, stored?: HanScript | null): HanScript | null`
    in `han-script.ts`: null unless Chinese; else `hanScript` of the signs' texts, else `stored`, else the language's
    own. Signs have no rendering and are drawn as written, so their script is read from them, never from the
    translation's rendering (today `Player.svelte:551` passes `trScript`, which would follow the switch).
  - `app.css`: `--zh-hant: "Noto Sans TC", "PingFang TC", "Microsoft JhengHei", sans-serif` beside `--zh`, and after
    `:lang(zh)`: `:lang(zh-Hant), :lang(yue) { font-family: var(--zh-hant) }` then `:lang(yue-Hans) { font-family: var(--zh) }`.
    Today `:lang(zh)` also catches `zh-Hant` and draws it with PingFang SC's simplified shapes (e9 section 3).

- [ ] **Step 1: Write the failing tests.** Replace `languages.spec.ts` 99-105 with:

```ts
	it('tags Chinese with the script drawn, and other languages\' scripts only where not their own', () => {
		expect(langTag('zh', 'Hant')).toBe('zh-Hant');
		expect(langTag('zh', 'Hans')).toBe('zh-Hans');
		expect(langTag('yue', 'Hant')).toBe('yue-Hant');
		expect(langTag('yue', 'Hans')).toBe('yue-Hans');
		expect(langTag('zh', null)).toBe('zh');
		expect(langTag('sr', 'Latn')).toBe('sr-Latn');
		expect(langTag('sr', 'Cyrl')).toBe('sr');
		expect(langTag('ja', undefined)).toBe('ja');
		expect(langTag('', 'Hant')).toBe('');
		expect(scriptFont('Noto Sans CJK JP', 'yue')).toBe('Noto Sans CJK TC');
		expect(scriptFont('Noto Sans CJK JP', 'yue', 'Hans')).toBe('Noto Sans CJK SC');
	});
```

In `han-script.spec.ts` (import `sideScript, signsScript`; the fixture as `han.spec.ts` imports it; `assembleTimings`
and `type Layers` from `../learnsub/layers`; `rebuild` from `./rebuild`; `type Unit` from `./learnsub`):

```ts
describe('sideScript', () => {
	const drawn = (selection: number) => rebuild(assembleTimings(structuredClone({ lang: 'zh', ...fixture.layers }) as unknown as Layers), selection).learnsub.units;
	const [zh, sr] = [drawn(0), drawn(1)];
	const words = (...lines: string[]): Unit[] => [{ id: 0, start: 0, end: 1, influence: null, src_words: lines.map((s) => ({ surface: s, core: s })), tr_words: [] }];
	it('is the rendering read where a word has it, else the script stored', () => {
		expect(sideScript(zh, 'src_words', 'zh', 'Hant')).toBe('Hant');
		expect(sideScript(zh, 'src_words', 'zh', 'Hant', ['Hans'])).toBe('Hans');
		expect(sideScript(zh, 'tr_words', 'zh', 'Hans', ['Hans'])).toBe('Hans');
		expect(sideScript(zh, 'tr_words', 'zh', 'Hans', ['Hant'])).toBe('Hant');
		expect(sideScript(sr, 'src_words', 'zh', 'Hant', ['Latn', 'Hans'])).toBe('Hans');
		expect(sideScript(sr, 'tr_words', 'sr', undefined, ['Latn', 'Hans'])).toBeNull();
	});
	it('is guessed from the words of a layer that records none, else the language\'s own, Cantonese too', () => {
		const traditional = words('你快跟著我兩年了', '這裡是公司', '還是早點回家吧', '別慌跟著我說');
		const simplified = words('你只有12个小时', '这里是公司', '您要不还是早点回家吧', '别慌跟着我说');
		expect(sideScript(traditional, 'src_words', 'zh')).toBe('Hant');
		expect(sideScript(simplified, 'src_words', 'yue')).toBe('Hans');
		expect(sideScript(words('好的', '第一'), 'src_words', 'zh')).toBe('Hans');
		expect(sideScript(words('好的', '第一'), 'src_words', 'yue')).toBe('Hant');
		expect(sideScript(words('好的'), 'src_words', 'ja')).toBeNull();
	});
});
describe('signsScript', () => {
	it('is read from the signs, which are drawn as written', () => {
		expect(signsScript([[0, 1000, '這裡是公司'], [0, 1000, '還是早點回家吧'], [0, 1000, '別慌跟著我說']], 'zh', 'Hans')).toBe('Hant');
		expect(signsScript([[0, 1000, '出口']], 'zh', 'Hant')).toBe('Hant'); // 出口 "exit": the same in both scripts
		expect(signsScript([[0, 1000, '出口']], 'zh')).toBe('Hans');
		expect(signsScript([[0, 1000, 'EXIT']], 'en', 'Hant')).toBeNull();
	});
});
```

In `han.spec.ts` (import `render` from `svelte/server`, `Subtitles` from `./Subtitles.svelte`, `pausedPlan` from
`./study-view`, `DEFAULT_LIMITS` from `./pagination`, `DEFAULT_THEME` from `./learnsub`, `sideScript` from
`./han-script`, `learnsubAss` from `./build`):

```ts
describe('the study look while paused', () => {
	/** The paused page at 1.5 s, drawn as the player draws it for a viewer who reads in `read`. */
	const drawn = (read: string[]) => {
		const us = inScript(units(), read);
		return render(Subtitles, { props: { blocks: pausedPlan(us, DEFAULT_THEME, 'zh', DEFAULT_LIMITS), time: 1.5, theme: DEFAULT_THEME, lang: 'zh', trLang: 'zh',
			srcScript: sideScript(us, 'src_words', 'zh', 'Hant', read), trScript: sideScript(us, 'tr_words', 'zh', 'Hans', read), study: true, stilled: true } }).body;
	};
	const lines = (html: string) => [...html.matchAll(/<div class="ln[^"]*" lang="([^"]*)"/g)].map((m) => m[1]);
	const glossed = (html: string) => [...html.matchAll(/<span class="gl[^"]*" lang="([^"]*)"[^>]*>([^<]*)</g)].map((m) => `${m[1]} ${m[2]}`).slice(0, 6);
	it('draws each Chinese line as written, tagged by its own script, for a viewer with no preference', () => {
		expect(lines(drawn([]))).toEqual(['zh-Hant', 'zh-Hans']);
		expect(glossed(drawn([]))).toEqual(['你', '快要', '跟着', '我', '两年', '了'].map((g) => `zh-Hans ${g}`));
	});
	it('re-reads the spoken line, the translation and the glosses together when the script is switched', () => {
		expect(lines(drawn(['Hant']))).toEqual(['zh-Hant', 'zh-Hant']);
		expect(glossed(drawn(['Hant']))).toEqual(['你', '快要', '跟著', '我', '兩年', '了'].map((g) => `zh-Hant ${g}`));
		expect(lines(drawn(['Hans']))).toEqual(['zh-Hans', 'zh-Hans']);
	});
});

describe('the .ass file', () => {
	const styles = (read: string[]) => learnsubAss(timings(), DEFAULT_THEME, 0, read).ass.split('\n').filter((l) => l.startsWith('Style:')).map((l) => l.split(',').slice(0, 2).join(','));
	it('names the font of the script drawn on each side', () => {
		expect(styles([])).toEqual(['Style: SRC,Noto Sans CJK TC', 'Style: TR,Noto Sans CJK SC']);
		expect(styles(['Hans'])).toEqual(['Style: SRC,Noto Sans CJK SC', 'Style: TR,Noto Sans CJK SC']);
		expect(styles(['Hant'])).toEqual(['Style: SRC,Noto Sans CJK TC', 'Style: TR,Noto Sans CJK TC']);
	});
	it('is written in the script read', () => {
		const hans = learnsubAss(timings(), DEFAULT_THEME, 0, ['Hans']).ass, hant = learnsubAss(timings(), DEFAULT_THEME, 0, ['Hant']).ass;
		expect(hans).toContain('跟着'); expect(hans).not.toContain('跟著');
		expect(hant).toContain('跟著'); expect(hant).not.toContain('跟着');
	});
});
```

`web/e2e/han-script.spec.ts`, header and first test:

```ts
import { test, expect } from '@playwright/test';

// The script Chinese is read in (layers-han.json, what stage 1's pipeline writes). Run against a development server
// with PLAYWRIGHT_TEST_BASE_URL set; HAN_SCRIPT_SHOTS names a folder for screenshots.
const base = () => { if (!process.env.PLAYWRIGHT_TEST_BASE_URL) throw new Error('Set PLAYWRIGHT_TEST_BASE_URL'); return process.env.PLAYWRIGHT_TEST_BASE_URL; };

test('the interface draws traditional Chinese in traditional shapes, and simplified in simplified', async ({ page }) => {
	await page.goto(base());
	const family = (lang: string) => page.evaluate((lang) => {
		const span = Object.assign(document.createElement('span'), { lang, textContent: '骨' }); // 骨 "bone": its Taiwan form differs
		document.body.append(span);
		return getComputedStyle(span).fontFamily;
	}, lang);
	for (const lang of ['zh-Hant', 'zh-Hant-TW', 'yue', 'yue-Hant']) expect(await family(lang), lang).toContain('Noto Sans TC');
	for (const lang of ['zh', 'zh-Hans', 'yue-Hans']) expect(await family(lang), lang).toContain('Noto Sans SC');
});
```

- [ ] **Step 2: Run the unit tests to see them fail**

Run: `env "$(grep '^PUBLIC_CONVEX_URL=' /Users/jmz/git/learnsubs/web/.env.local | head -1)" npx vitest run src/lib/languages.spec.ts src/lib/render/han-script.spec.ts src/lib/render/han.spec.ts`
Expected: FAIL: `langTag('zh', 'Hans')` is `zh`; `signsScript` is not exported; lines are tagged `zh`.

- [ ] **Step 3: Implement** the Interfaces. In `Player.svelte`, `srcScript`, `trScript` and `topScript` pass
  `learnsub.sourceScript`, the shown translations' `script` and `read`; `<Signs>` gets
  `script={signsScript(signs, trLang, learnsub?.translations[selectedTranslation]?.script)}`. In `build.ts`, both
  sides go through `sideScript` with the stored scripts and `read`. The tests at `reading-aids.spec.ts:155-162` and
  `study-look.spec.ts:186-193` pass a null script and keep expecting `lang="zh"`: leave them.

- [ ] **Step 4: Run the unit tests**

Run: `npm test` (with the prefix), then `npm run check`
Expected: PASS.

- [ ] **Step 5: Run the interface-font test.** Start what e2e needs (about a minute; say so first):
  `/Users/jmz/git/learnsubs/web/scripts/convex-local up` (it lives only in the base checkout and replaces any backend
  already running), then in the background from the worktree's `web/`:
  `env "$(grep '^PUBLIC_CONVEX_URL=' /Users/jmz/git/learnsubs/web/.env.local | head -1)" npx vite dev --host 127.0.0.1 --port 5173 --strictPort`.

Run: `PLAYWRIGHT_TEST_BASE_URL=http://127.0.0.1:5173 npx playwright test e2e/han-script.spec.ts -g "interface draws"`
Expected: PASS. Leave the server up for Task 5.

- [ ] **Step 6: Commit**

```bash
git add web/src/lib/languages.ts web/src/lib/render/han-script.ts web/src/lib/render/build.ts web/src/lib/render/Player.svelte web/src/app.css web/e2e/han-script.spec.ts web/src/lib/languages.spec.ts web/src/lib/render/han-script.spec.ts web/src/lib/render/han.spec.ts
git commit -m "Each side's lang tag, font and .ass style follow the script drawn (zh-Hans, zh-Hant, yue-Hant, yue-Hans), the script stored or rendered and not the language's default; signs are tagged by their own text; the interface draws zh-Hant and Cantonese in traditional shapes"
```

### Task 5: The player reads Chinese in the viewer's script, with a switch for it

**Files:**
- Create: `web/src/lib/HanScript.svelte`
- Modify: `web/src/lib/languages.ts` (new `scriptLabel`, beside `languageName` at 96-100)
- Modify: `web/src/lib/render/Player.svelte` (imports 40, 49; `read` from Task 2; the drawn scripts; the row at 676)
- Modify: `web/src/routes/job/[id]/+page.svelte` (24, 101)
- Modify: `DESIGN.md` (the last two sentences of the paragraph at 403-420)
- Test: `web/src/lib/languages.spec.ts`, `web/e2e/han-script.spec.ts`

**Interfaces:**
- Consumes: `scriptsRead`, `setChineseScript` (Task 3); `hasScript`, `inScript` (Task 2); `sideScript` (Task 4).
- Produces:
  - `scriptLabel(script: string, locale = displayLocaleNow()): string` in `languages.ts`: `Intl.DisplayNames(…, { type:
    'script' })`'s name, its first letter upper-cased with `toLocaleUpperCase(locale)`; English's where the locale
    has none; the code where neither does.
  - `HanScript.svelte`, props `{ drawn: readonly HanScript[] }`: the scripts of the Chinese lines on screen. A checkbox
    labelled `scriptLabel('Hant')` (re-read when `i18n.locale` or `i18n.second` changes), checked when `drawn` is
    non-empty and all `'Hant'`, `indeterminate` (set through an `{@attach}`) when `drawn` holds both; on change,
    `setChineseScript(checked ? 'Hant' : 'Hans')`. Built as `LatinScript.svelte` is.
  - In `Player.svelte`: `read = $derived(scriptsRead())`; the switch in its own `LineChip` after the Latin one, shown
    when `hasScript(storedUnits, s) || hasScript(storedTop, s)` for `s` of `'Hans'`, `'Hant'`; `drawn` is
    `[showSrc ? srcScript : null, trScript, topScript]` without the nulls.
  - The job page's `.ass` download: `learnsubAss(…, scriptsRead())`.

The switch's state rule (left to the builder by the design): it shows what is drawn, never the preference alone. On
where every Chinese line drawn is traditional, off where every one is simplified, and mixed where they differ. A viewer
who reads no Chinese and hasn't chosen sees a traditional spoken line under a simplified gloss as mixed, not as a state
one of the two lines contradicts; so does a viewer with a preference whose old layer has no rendering in it. Pressing
a mixed switch makes it on (the browser's own behaviour), which chooses traditional.

- [ ] **Step 1: Write the failing tests.** In `languages.spec.ts` (values measured under Node 26.8.1, ICU 78.3):

```ts
	it('names a script in the site\'s language, first letter up', () => {
		expect(['en', 'zh', 'zh-Hant', 'fr', 'de', 'ja'].map((l) => scriptLabel('Hant', l))).toEqual(['Traditional', '繁体', '繁體', 'Traditionnel', 'Traditionell', '繁体字']);
		expect(scriptLabel('Hant', 'sr-Latn')).toBe('Tradicionalno kinesko pismo');
		expect(scriptLabel('Hans', 'en')).toBe('Simplified');
	});
```

Add to `web/e2e/han-script.spec.ts` (Node imports and the film are as in `e2e/second-script.spec.ts`; this task's
tests open the fixture with `fakeEntry`, which needs Task 1's `splitTimings`):

```ts
let directory: string, film: string;
const fixture = JSON.parse(readFileSync(new URL('../src/lib/render/fixtures/layers-han.json', import.meta.url), 'utf8'));
const timings = () => assembleTimings({ lang: 'zh', source: structuredClone(fixture.layers.source), translations: structuredClone(fixture.layers.translations) } as Layers);
const shots = process.env.HAN_SCRIPT_SHOTS;
test.beforeAll(() => { /* the 6 s test film of second-script.spec.ts, and mkdir shots */ });
test.afterAll(() => rmSync(directory, { recursive: true, force: true }));
test.beforeEach(async ({ page }) => englishUi(page));

/** Opens `learnsub` paused at 1.5 s, in the study look, for a viewer who has chosen `chosen` (or nothing). */
async function open(page: Page, learnsub: object, chosen?: 'Hans' | 'Hant') {
	const errors: string[] = [];
	page.on('pageerror', (e) => errors.push(e.message));
	if (chosen) await page.addInitScript((s) => localStorage.setItem('chineseScript', s), chosen);
	await fakeEntry(page, film, learnsub, { lang: 'zh', minutes: 1 });
	await page.setViewportSize({ width: 1280, height: 900 });
	await page.goto(`${base()}/watch?entry=1`);
	await page.locator('input[type=file][accept^="video/"]').setInputFiles(film);
	await expect.poll(() => page.locator('video').evaluate((v: HTMLVideoElement) => v.readyState)).toBeGreaterThanOrEqual(2);
	await page.locator('video').evaluate((v: HTMLVideoElement) => { v.pause(); v.currentTime = 1.5; });
	return errors;
}
const line = (page: Page, lang: string) => page.locator(`.subs-layer .ln[lang="${lang}"]`);
const gloss = (page: Page, lang: string, text: string) => page.locator(`.subs-layer .gl[lang="${lang}"]`, { hasText: text });

test('a viewer who reads no Chinese sees each line as written, and the switch shows them mixed', async ({ page }) => {
	const errors = await open(page, timings());
	await expect(line(page, 'zh-Hant').first()).toContainText('跟著');   // the spoken line, traditional as stored
	await expect(line(page, 'zh-Hans').first()).toContainText('跟着');   // the gloss, simplified as stored
	await expect(gloss(page, 'zh-Hans', '跟着').first()).toBeVisible();
	const choice = page.getByLabel('Traditional', { exact: true });
	await expect(choice).toHaveJSProperty('indeterminate', true);
	if (shots) await page.screenshot({ path: join(shots, 'as-written.png'), fullPage: true });
	expect(errors).toEqual([]);
});

test('the switch, flipped while paused, reads every Chinese line in one script, and is kept', async ({ page }) => {
	const errors = await open(page, timings());
	const choice = page.getByLabel('Traditional', { exact: true });
	await choice.click();
	await expect(choice).toBeChecked();
	await expect(line(page, 'zh-Hans')).toHaveCount(0);
	await expect(gloss(page, 'zh-Hant', '跟著').first()).toBeVisible();
	await expect(line(page, 'zh-Hant').first()).toHaveAttribute('style', /Noto Sans CJK TC/);
	if (shots) await page.screenshot({ path: join(shots, 'traditional.png'), fullPage: true });
	await choice.uncheck();
	await expect(line(page, 'zh-Hant')).toHaveCount(0);
	await expect(line(page, 'zh-Hans').first()).toContainText('跟着');
	await expect(gloss(page, 'zh-Hans', '跟着').first()).toBeVisible();
	if (shots) await page.screenshot({ path: join(shots, 'simplified.png'), fullPage: true });
	expect(await page.evaluate(() => localStorage.getItem('chineseScript'))).toBe('Hans');
	expect(errors).toEqual([]);
});

test('a Serbian translation of a Chinese film is read by each side\'s own switch', async ({ page }) => {
	const errors = await open(page, timings(), 'Hant');
	await page.locator('.player-bar .swap').click();   // the Serbian gloss as the lower translation
	await expect(page.getByLabel('Latin script')).toBeChecked();
	await expect(page.getByText('Prati', { exact: true }).first()).toBeVisible();
	await expect(gloss(page, 'sr', 'prati').first()).toBeVisible();
	await expect(line(page, 'zh-Hant').first()).toContainText('跟著');
	await page.getByLabel('Traditional', { exact: true }).uncheck();
	await expect(line(page, 'zh-Hans').first()).toContainText('跟着');
	await expect(page.getByText('Prati', { exact: true }).first()).toBeVisible();
	if (shots) await page.screenshot({ path: join(shots, 'serbian.png'), fullPage: true });
	expect(errors).toEqual([]);
});

test('a learnsub made before stage 1 has no switch and is drawn as written', async ({ page }) => {
	const old = timings();
	delete old.source.script; delete old.source.scripts; delete old.translations[0].scripts;
	for (const t of old.translations) delete t.script;
	const errors = await open(page, old, 'Hans');
	await expect(page.getByText('跟著', { exact: true }).first()).toBeVisible();
	await expect(page.getByLabel('Traditional', { exact: true })).toHaveCount(0);
	expect(errors).toEqual([]);
});
```

(The gloss on a Serbian line is tagged `sr`, not `sr-Latn`: `trScript` is null for a language that is not Chinese, as
today. Making Serbian's tag follow the Latin switch is not in this plan.)

- [ ] **Step 2: Run to see them fail**

Run: `npx vitest run src/lib/languages.spec.ts` (with the prefix), then, with Task 4's server up,
`PLAYWRIGHT_TEST_BASE_URL=http://127.0.0.1:5173 npx playwright test e2e/han-script.spec.ts -g "reads no Chinese"`
Expected: FAIL: `scriptLabel` is not exported; no element is labelled Traditional.

- [ ] **Step 3: Implement** the Interfaces.

- [ ] **Step 4: Run the tests**

Run: `npm test` and `npm run check`; then each e2e test by name, one at a time, with
`HAN_SCRIPT_SHOTS=/Users/jmz/git/learnsubs/work/chinese-varieties-2a/shots`:
`-g "interface draws"`, `-g "reads no Chinese"`, `-g "flipped while paused"`, `-g "Serbian translation"`,
`-g "before stage 1"`; and `PLAYWRIGHT_TEST_BASE_URL=http://127.0.0.1:5173 npx playwright test e2e/second-script.spec.ts`
(the Latin switch, unchanged). A few seconds each.
Expected: PASS.

- [ ] **Step 5: Look at the screenshots.** `as-written.png`: the spoken line 你快跟著我兩年了 in traditional over the
  gloss 你跟着我快两年了 in simplified, the glosses under the spoken words in simplified, and in the row of reading
  switches, after Pinyin, a chip "Traditional" drawn as off (hatched; mixed has no look of its own in `LineChip`).
  `traditional.png`: every Chinese character traditional (跟著, 兩年), the chip filled. `simplified.png`: every one
  simplified (跟着, 两年). `serbian.png`: 你快跟着我两年了 over Prati me skoro dve godine., with Latin glosses, and both
  chips, "Latin script" and "Traditional". Say in the report what each shows; stop and report if any line is in the
  wrong script or overlaps another.

- [ ] **Step 6: Bring DESIGN.md up to date.** Replace "The site accepts both fields and reads neither yet: when it
  assembles a learnsub it drops `script`, and a source's `scripts`." with a paragraph **The reader's script** saying:
  the assembled and drawn learnsub carry each layer's `script` and every word's form in each rendering; one
  preference, kept in this browser (`chineseScript`), or the browser's tag for the viewer's language, joins the Latin
  one in the scripts the player and the `.ass` file read in (`inScript`); each side's `lang` and font are the script
  drawn (`sideScript`); signs are drawn as written; the switch's label is `Intl`'s name for `Hant`, and it shows what
  is drawn (on, off, or mixed); a cowatch guest reads in its own script, and an older peer in the stored one. Name the
  open ends: Serbian lines are tagged `sr` when drawn in Latin; the plain player's choice between two Chinese tracks of
  a film without a learnsub stays simplified.

- [ ] **Step 7: Commit**

```bash
git add web/src/lib/HanScript.svelte web/src/lib/languages.ts web/src/lib/render/Player.svelte web/src/routes/job/\[id\]/+page.svelte web/src/lib/languages.spec.ts web/e2e/han-script.spec.ts DESIGN.md
git commit -m "The player reads every Chinese line in the viewer's script where it has a rendering in it, with a switch in the row of reading switches named by Intl for Hant, which shows what is drawn; the job page's .ass is written in the same scripts"
```

### Task 6: The Get form's choice between a simplified and a traditional Chinese track

**Files:**
- Modify: `web/src/lib/render/track-choice.ts` (`defaultSubtitles` at 42-45, `subtitleScore` at 67-74, `defaultSpokenSubtitles` and `onlyOne` at 114-128, `ChoiceInput` at 252-261, `chooseSubtitles` at 294-324)
- Modify: `web/src/lib/learnsub/better-version.ts` (the `family` parameter of `betterVersionTrack` and `versionRows`)
- Modify: `web/src/routes/get/+page.svelte` (82, 303-320, 357-365), `web/src/lib/library/IdentityPicker.svelte:18`
- Modify: `docs/source-selection.md` (79-82, 87, 158-160)
- Test: `web/src/lib/render/track-choice.spec.ts`, `web/src/lib/learnsub/better-version.spec.ts`

**Interfaces:**
- Consumes: `HanScript` (Task 1).
- Produces, in `web/src/lib/render/track-choice.ts`:
  - `TRADITIONAL_COUNTRIES: ReadonlySet<string>` = `Q865` Taiwan, `Q8646` Hong Kong, `Q14773` Macau, `Q1054923` British
    Hong Kong, `Q3916279` Portuguese Macau; `MAINLAND_COUNTRIES: ReadonlySet<string>` = `Q148` People's Republic of
    China, `Q19188` mainland China, `Q29520` China. (Wikidata's countries of origin, P495; checked on Wikidata
    2026-11-23: Cantonese-language films give Hong Kong 1,224 times, British Hong Kong 36, Taiwan 15; The Last Dance and
    Another World give Hong Kong; Link Click gives the People's Republic of China.)
  - `spokenScript(madeIn: readonly string[]): HanScript`: `'Hant'` when some country is in `TRADITIONAL_COUNTRIES`
    and none in `MAINLAND_COUNTRIES`; else `'Hans'`, including no countries.
  - `ChoiceInput.madeIn?: readonly string[]`: the work's countries of origin, by Wikidata id.
  - `defaultSpokenSubtitles(tracks, language, madeIn: readonly string[] = [])`: of a simplified and a traditional
    Chinese pair, the one in `spokenScript(madeIn)`.
  - `defaultSubtitles(tracks, language, script: HanScript = 'Hans')`: of equal Chinese tracks, the one in `script`.
    `chooseSubtitles` passes `'Hant'` for the translation (and scores `trConsidered` with it); the plain player
    (`Player.svelte:107`) passes nothing and keeps simplified.
  - The rule of a pair chosen by script is `'simplified'` or `'traditional'`.
- Produces, in `better-version.ts`: `family.madeIn?: readonly string[]`, passed to `chooseSubtitles`.
- In `get/+page.svelte`: the work's countries, `madeIn`, from the family's work for a new version in a family, else
  the work chosen on the form, else the series (the order `originals` already takes at 304); passed in `choiceInput`
  and to both `better-version` calls; and the spoken subtitles re-picked when `spokenScript(madeIn)` changes, as when
  `dub` does (365), unless the viewer chose them.

What the Get form knows when it preselects: it picks the defaults when the file is probed (`pickDefaults`), before the
viewer chooses the work in `IdentityPicker`. At that moment it knows countries only for `/get?series=` (the series'
metadata) and `/get?work=` (passed to the picker, which reports it once its suggestion loads). Otherwise the country
is unknown, so the form selects simplified, and selects again once the work is chosen, unless the viewer has chosen a
track (`spokenChosen`). A new version in a family (`makingFor`, and the Found view's rows) has only `entry.media`,
which keeps titles and Wikidata id but no countries (`identitySnapshot`, `metadata.ts portableMedia`): the form asks
`api.library.work` for the entry's `workId` (an existing public query, as `/get?work=` uses), whose metadata has them.
`IdentityPicker`'s selection already carries whole metadata; only its type (`Pick<WorkMetadata, 'titles'>`, line 18,
and the page's at 82) widens to `'titles' | 'countries'`. The debugger's track choice (`scripts/choose-tracks.ts`)
passes no countries and so keeps simplified.

- [ ] **Step 1: Write the failing tests.** In `track-choice.spec.ts`:

```ts
describe('which of a simplified and a traditional Chinese track', () => {
	const pair = [track(4, 'chi', '简体中文'), track(5, 'chi', '繁體中文')];
	const sub = (madeIn: string[]) => chooseSubtitles({ text: pair, audio: [], spoken: ['zh'], native: 'en', learning: null, lang: 'zh', madeIn }).srcSubs;
	it('is the traditional one as the spoken line of a film made in Taiwan, Hong Kong or Macau', () => {
		for (const country of ['Q865', 'Q8646', 'Q14773', 'Q1054923', 'Q3916279']) expect(defaultSpokenSubtitles(pair, 'zh', [country]), country).toBe(5);
		expect(sub(['Q8646'])).toMatchObject({ value: 5, rule: 'traditional' });
	});
	it('is the simplified one otherwise: made on the mainland, with the mainland, elsewhere, or nobody knows where', () => {
		for (const madeIn of [['Q148'], ['Q8646', 'Q148'], ['Q865', 'Q19188'], ['Q30'], []]) expect(defaultSpokenSubtitles(pair, 'zh', madeIn), madeIn.join()).toBe(4);
		expect(defaultSpokenSubtitles(pair, 'zh')).toBe(4);
		expect(sub([])).toMatchObject({ value: 4, rule: 'simplified' });
	});
	it('is the traditional one as a translation, wherever the film was made', () => {
		const text = [track(1, 'zh-Hans', ''), track(2, 'zh-Hant', '')];
		expect(chooseSubtitles({ text, audio: [{ number: 0, language: 'jpn' }], spoken: ['ja', 'zh'], native: 'zh', learning: null, lang: 'ja' }).trSubs)
			.toMatchObject({ value: 2, rule: 'fullest' });
		expect(defaultSubtitles(text, 'zh', 'Hant')).toBe(2);
		expect(defaultSubtitles(text, 'zh')).toBe(1); // the plain player's default, unchanged
	});
});
```

In `better-version.spec.ts`:

```ts
describe('a Chinese family made in Hong Kong', () => {
	const zh = { lang: 'zh', originals: ['zh'], versions: [{ kind: 'transcript' as const, level: 2 as Level }] };
	const pair = { audio: [{ number: 1, language: 'chi' }], text: [
		{ number: 4, language: 'chi', name: '简体中文', isDefault: false, supported: true },
		{ number: 5, language: 'chi', name: '繁體中文', isDefault: false, supported: true }] };
	it('would take the traditional track, and lists it first', () => {
		expect(betterVersionTrack({ ...zh, madeIn: ['Q8646'] }, pair, viewer, ['zh'])).toBe(5);
		expect(versionRows({ ...zh, madeIn: ['Q8646'] }, pair, viewer, ['zh'])[0]).toEqual({ kind: 'track', number: 5, filled: true });
		expect(betterVersionTrack(zh, pair, viewer, ['zh'])).toBe(4); // its countries unknown
	});
});
```

- [ ] **Step 2: Run to see them fail**

Run: `npx vitest run src/lib/render/track-choice.spec.ts src/lib/learnsub/better-version.spec.ts` (with the prefix)
Expected: FAIL: the HK cases give 4; the translation case gives 1.

- [ ] **Step 3: Implement** the Interfaces in `track-choice.ts` and `better-version.ts`; then wire the Get page and
  widen the two types. Update `docs/source-selection.md`: the pair's spoken default by country (with the two sets and
  why: a mainland show's traditional track can be localised for Taiwan, 主管 where its speech has 领导, "boss"), the
  rule names `simplified` and `traditional`, the re-pick when the work is chosen, and the translation default now
  traditional.

- [ ] **Step 4: Run the tests**

Run: `npm test` and `npm run check`
Expected: PASS.

- [ ] **Step 5: Check nothing translatable changed, then commit**

Run: `git diff --stat origin/main -- web/src/lib/i18n` (expected: no output)

```bash
git add web/src/lib/render/track-choice.ts web/src/lib/learnsub/better-version.ts web/src/routes/get/+page.svelte web/src/lib/library/IdentityPicker.svelte web/src/lib/render/track-choice.spec.ts web/src/lib/learnsub/better-version.spec.ts docs/source-selection.md
git commit -m "Of a simplified and a traditional Chinese track, the Get form selects the traditional one as the spoken line of a film made in Taiwan, Hong Kong or Macau and not with the mainland, the simplified one otherwise or while the country is unknown, and the traditional one as a translation"
```

- [ ] **Step 6: Tell the user** stage 2a is finished and tested on the site, and ready to commit and push (the user
  pushes; CI deploys `web`). Stop the dev server; leave the local Convex backend as it is.
