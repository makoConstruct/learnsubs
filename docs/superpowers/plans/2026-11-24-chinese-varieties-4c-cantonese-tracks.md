# Chinese varieties, stage 4c: a Cantonese film's tracks. Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The Get form takes a Cantonese film as Cantonese: an audio track tagged only Chinese is Cantonese when its title
says so (粤语 "Cantonese"), and the Get page shows the titles of two audio tracks of one language. A subtitle track
tagged or named Chinese is written Chinese (`zh`) or written Cantonese (`yue`) by its text. On a Cantonese film the
written-Chinese track is never the spoken line and is selected as the translation when the file has none in the
viewer's language. Wikidata's stated original language decides whether a Chinese or Cantonese track is a dub; Chinese
titles alone don't. A supplied simplified Cantonese translation gets a traditional rendering by the Cantonese rules.

**Architecture:** Almost all of it is the site's track choice (`web/src/lib/render/track-choice.ts`), which the Get page
and the debugger (`web/scripts/choose-tracks.ts`) share. A new `audioTrackLanguage` reads an audio track's title words
(the registry's new `yue.names` and the Mandarin words already in `zh.names`), and every place that compares an audio
track's language with a recording's uses it. `TrackChoice` gains the language and script its text was read as
(`textLanguage`, `textScript`), which the Get page fills once it has read the file's subtitles. `trackLanguage` then
lets the text choose between `zh` and `yue`. `chooseSubtitles` gains the rule `written-chinese`, and `likelyDub` takes
Wikidata's original-language statement (P364), which the work's metadata now keeps (`originalLanguages`). In the
pipeline, `han.rendering` and `layers` render a `yue` layer from simplified with `han.to_hant(..., cantonese=True)`.
No new message, no change to money, no new paid step in a job.

**Tech Stack:** SvelteKit with Svelte 5, TypeScript, vitest 4 (every test must assert), Playwright (e2e against a dev
server and the local Convex backend), Convex (validators); Python 3.12 (unittest, `uv`), OpenCC 1.4.2 through
`learnsubs/langs/han.py`.

**Spec:** `docs/superpowers/specs/2026-11-23-chinese-varieties-design.md`, sections "Registry" (`yue.names`), "Layers",
"Converting", "Which of two Chinese subtitle tracks is used", "Cantonese as a spoken language" → "A Cantonese film's
tracks" (all four bullets), "Errors", the "Cantonese" line ("track choice on the real track lists of The Last Dance and
Another World") and the "Glosses and tracks" line of "Testing", stage 4 of "Order of work". It builds on plan 4a
(`docs/superpowers/plans/2026-11-23-chinese-varieties-4a-cantonese-transcribed.md`: Cantonese spoken, the 關係 guard,
the D8 rule in `spokenCandidates`, `han.to_hant(cantonese=True)`) and on plan 2a's Task 6 (the choice between a
simplified and a traditional track by the film's country). Measurements behind it, read only, in
`/Users/jmz/git/learnsubs/work/chinese-support/experiments/` (abbreviated `EXP/` below): `e0-survey` (the library's
real tags and titles), `e3-variety-probe`, `e4-conversion`; and
`/Users/jmz/git/learnsubs/work/chinese-support/reports/Chinese and Cantonese experiment results.md` ("Defects found in
passing" 1 to 6).

## Global Constraints

Values, each with the file it comes from. Copy them as given. Where a value here differs from its source, the difference
is named and is deliberate.

- **What the library holds.** These are the base rates for every rule below (`EXP/e0-survey/out/q1_stdout.txt`, the
  distinct-file table: 592 distinct Matroska files on the media server, 2026-11-23).
  - Chinese audio: 3 tracks in 2 films. The Last Dance has `chi`/BCP 47 `zh` titled 粤语 "Cantonese" and `chi`/`zh`
    titled 国语 "Mandarin". Another World has `chi`/BCP 47 `yue`, untitled. E3 (`EXP/e3-variety-probe/results.md` §d)
    adds Link Click's untitled `chi` tracks, not in the library. Titles settled 2 of the 6 Chinese tracks it saw.
  - Chinese subtitles: 105 tracks in 60 files. Titles seen that name a variety: "Cantonese Chinese" (1 track, `zh`,
    Alien 1979), "Simplified Mandarin Chinese" and "Traditional Mandarin Chinese" (1 each, same file), "Hong Kong" (6,
    `zh-HK`).
  - Seen **0 times**, listed only "by convention" (`EXP/e0-survey/results.md` §2): 粵語, 廣東話, 广东话, 國語, 普通话,
    普通話, 華語, 粤配 "Cantonese dub", 港配 "Hong Kong dub", 國配/国配/台配 "Mandarin dub", 中文(粤语) "Chinese
    (Cantonese)", `zh-yue`, `cmn`. Every rule below is therefore tested on 2 real films and on cases written for the
    tests.
- **`yue.names`**, exactly: `["粵語", "粤语", "廣東話", "广东话"]` ("Cantonese" in both scripts, formal and everyday; the
  design's "Registry"). `languageNames('yue')` adds Intl's English "Cantonese" and, in Node, its own name 粵語. Chromium
  has no Cantonese locale data (`EXP/e9-browsers`), which is why 粵語 is listed too.
- **Title words for an audio track tagged only Chinese** (the design's "A Cantonese film's tracks", Audio).
  - Cantonese: the words of `languageNames('yue')`: 粤语, 粵語, 廣東話, 广东话, "Cantonese". **Differs from the
    design's list:** 广东话 is added. It is in the design's `yue.names`, and 广东话 "Guangdong speech" is E0's defect 2.
  - Mandarin: `MANDARIN_WORDS` = `mandarin`, 国语, 國語, 普通话, 普通話, 华语, 華語. These are the `zh.names` entries that
    name the spoken variety, not a script (简中, 繁中, chs and cht name scripts). **Differs from the design's list**
    (国语, 國語, 普通话, "Mandarin"): 普通話, 华语 and 華語 are added, since `zh.names` already reads them as Chinese.
  - Words are matched as `languageFromName` matches names: a name with no Latin, Cyrillic or Greek letter anywhere in
    the title, a Latin one as a whole word, both after NFKC, lower-casing and folding.
  - A title with a Cantonese word and no Mandarin word makes the track `yue`. A Mandarin word and no Cantonese word,
    neither, or both leave it `zh`.
  - "Tagged only Chinese" means the tag normalises to `zh` and its primary subtag isn't `cmn`, which says Mandarin.
    `chi`, `zho`, `zh`, `zh-HK` and `zh-Hant` count. An untagged track is read by name as `trackLanguage` reads it
    today. A `yue` or `zh-yue` tag is never overridden by a title.
- **The text test** is unchanged from 4a (`web/src/lib/subs/text-language.ts`):
  - markers `[嘅冇咗唔喺嘢佢哋啲]|(?<![關关])係`;
  - 0.03 for each distinct marker in the first 400 lines; Cantonese needs 0.06, so two distinct markers.
  - Base rate on the one real written-Chinese film: The Last Dance's traditional track has 6 lines of 1,521 with a site
    marker, 4 of them 係 inside 關係 "relation", and the simplified track has 2 (`EXP/e0-survey/results.md` §4). Before
    4a's guard, 4 of 8 windows of 400 lines (starting every 200) read `yue` on 佢 "he" plus 關係
    (`EXP/e0-survey/out/q4_site_windows.txt`).
  - E3's wider marker set and its rate rule (at least 5 markers per 100 Han characters) were measured on transcripts,
    not on subtitles, and are **not** adopted here.
- **Text decides only between `zh` and `yue`.** It decides only for a track whose tag or name says `zh` or `yue`, and
  only when `languageFromText` answers `zh` or `yue`. Any other answer, or none, leaves the tag's language.
- **Wikidata, as fetched 2026-11-23** (`EXP/e0-survey/data/wikidata/`, CC0):
  - The Last Dance, Q124196410: P364 Q7033959 (Yue Chinese, ISO 639-3 `yue`); P1476 破·地獄 (its Chinese title) tagged
    `zh-hant`, and "The Last Dance" tagged `en`; P495 Q8646 (Hong Kong).
  - Another World, Q136691804: no P364, no P1476; P495 Q8646.
  - The site keeps P364 nowhere today: `normalizeEntity` uses it only to mark labels native when a work has no P1476
    (`web/src/lib/library/wikidata.ts:86-93`). So The Last Dance's originals are `zh` and `en`, and its Cantonese track
    is judged a dub (E0 defect 6: `likelyDub('yue', ['zh-hant','en'], …)` is true).
- **The real track lists.** These are the fixtures of Task 7.
  - The media server's headers (`/Users/jmz/git/learnsubs/work/tekapo-zh-subs/mkv.jsonl` lines 106 and 497).
  - The local copies by ffprobe (`/Users/jmz/git/learnsubs/work/chinese-support/media/`, 2026-11-24).
  - The browser numbers audio tracks from 1 among audio tracks and keeps only BCP 47's primary subtag (mediabunny
    1.65.2). It numbers subtitles by Matroska track number (`web/src/lib/subs/mkv.ts`, full BCP 47). The debugger
    numbers each kind from 0 (ffprobe, which ignores BCP 47).

  | File | Audio | Subtitles |
  |---|---|---|
  | The Last Dance (server) | 2: `chi`/`zh` 粤语; 3: `chi`/`zh` 国语 (both AC3 5.1) | 4: `chi`/`zh` 简体 "simplified"; 5: `chi`/`zh` 繁体 "traditional" (SRT, no FlagDefault, so default) |
  | Another World (server) | 2: `chi`/`yue`, untitled (E-AC3 5.1) | 3: `eng`/`en-US` (default); 4: `spa`/`es-419`; 5: `fre`/`fr-FR` |
  | `last-dance.mka` (copy) | 0: `chi` 粤语; 1: `chi` 国语 | 0: `chi` 简体; 1: `chi` 繁体 (all default) |
  | `another-world.mka` (copy) | 0: `chi`, untitled, `original` | 0: `eng`, untitled |

  The copies lost their BCP 47 tags, and Another World's copy has one subtitle track of three (E0 "Limits"). So the
  copy of Another World reads as Mandarin, in the debugger and in a browser.
- **Conversion base rates** (`EXP/e4-conversion/results.md` table 4). On native Cantonese text sent round
  through `t2s` and `s2tw`, without the Cantonese rules:
  - UD Cantonese-HK: 15,428 characters; (a) 14, (b) 43, (d) 459, or 29.8 per 1,000 Cantonese words damaged; 31% of lines.
  - HKCanCor: 161,138 characters; (a) 484, (b) 606, (d) 9,538, or 59.2 per 1,000; 44% of lines.

  The design's 1.5 wrong characters per 1,000 for `s2tw` with the rules was measured on Qwen's transcripts, which mix
  the scripts. Rules 11 and 12 weren't in that measurement, and rule 1 had its defect then
  (`EXP/e1b-merge/results.md` §3). No genuine simplified Cantonese text was available (E4 "Limits"). Task 6 measures
  the round trip with the rules.
- **Text: no new message.** The Get page shows a track's title as the file's own words, outside any message:
  `{t('make.get.audioTrack', …)}` followed by ` · {name}`, as the subtitle options already add ` · {n} lines`.
  `make.get.audioTrack` and every catalogue stay as they are. Each task that touches the site checks
  `git diff --stat d4fcedb4 -- web/src/lib/i18n` (expected: no output). Notes in a decision's `considered` are the
  debugger's English, not catalogue text.
- **Money.** No change to balances, ledger rows, card fields, the estimator or `jobQ`. A Cantonese job that now takes
  the film's written-Chinese track as its translation is priced as any job with translation subtitles: `hasTrSubs`
  and `trChars` as the form already sends them.
- **Tests.** Site, from `web/`:
  `env "$(grep '^PUBLIC_CONVEX_URL=' /Users/jmz/git/learnsubs/web/.env.local | head -1)" npx vitest run <file>`.
  `npm run check` in a worktree stops at three false `Cannot find module './$types'` errors. When only those appear,
  run `npx tsc --noEmit -p tsconfig.service-worker.json` and `npx tsc --noEmit -p tsconfig.scripts.json` by hand.
  For e2e:
  - Run `web/scripts/convex-local up` from the worktree's `web/`. It kills any backend and pushes this branch's
    functions. Take the `PUBLIC_CONVEX_URL` it prints.
  - Start a dev server on that URL.
  - Run `PLAYWRIGHT_TEST_BASE_URL=http://127.0.0.1:5173 npx playwright test e2e/<file>[:<line>]`.

  Python, from the worktree root: `uv run python -m unittest discover -s tests -p '<file>'`. The whole offline suite
  is `./deploy --test` (about 2 minutes: say so).
- **Paid testing:** Task 7 only. **$0.25 in all for this plan; stop at $0.20 spent and report.** Expected $0.06: one
  300 s excerpt of The Last Dance, as 4a's cost $0.054 (Qwen $0.00225, gloss $0.001, influence $0.051 for two
  translations; `/Users/jmz/git/learnsubs/work/chinese-varieties-4a/report.md` "Spend and time"). Never print the key.
- Never push and never deploy (`./deploy --test` only). Commit on the working branch. Before anything over about 2
  minutes, say how long. Scratch goes in `work/chinese-varieties-4c/` inside this worktree (git-ignored); the
  coordinator copies it out. Every Chinese example in a test comment or a report carries an English gloss.

### Two ages at once

`web/src/lib/learnsub/release.ts` deploys Convex's functions, then the pipeline (Modal), then the Worker. A tab may
run an older Worker build for days. `languages.json` is in the sources of both `web` and `pipeline`.

- **Track choice** (Tasks 1 to 4) is in the browser only, and in the debugger, which runs the checkout's own code. A
  job carries `lang`, `audioTrack` and `trLanguage` as before. An old tab takes The Last Dance as Mandarin on its
  first track with its simplified track as the spoken line (today's defect). A new tab makes it a `yue` job with a
  `zh` translation. Convex and the pipeline from 4a take both.
- **`yue.names`** is read only by the site (`languageNames`). The pipeline reads no `names`. An old bundle has no
  `yue.names`, but reads 粵語 and "Cantonese" through Intl as before.
- **A recording made from a zh-tagged Cantonese track.** The Last Dance's `yue` family has `audioTrack` 1 and a
  profile whose audio language is the tag, `zh` (`media/compatibility.ts`, unchanged).
  - A new tab finds another copy of it through `audioTrackLanguage` (`archive-match`, `your-copy`; Task 1).
  - An old tab skips the comparison (no track of that copy is "in `yue`"), so it makes a new family instead of
    finding this one. Nothing is lost; that is today's behaviour for any language a tag doesn't name.
  - `languagesAgree` compares stored tags (`zh` and `zh`), so profiles still agree.
- **`originalLanguages` on a work's metadata** (Task 5).
  - Convex's validator (`metadataModel.ts`) gains it as optional, and `normalizeEntity` runs inside Convex
    (`convex/metadata.ts`), so a work identified after the push has it.
  - Works and cached entities stored before keep their metadata without it, until they are identified again. A new
    tab reading them falls back to titles, where the new rule takes `zh` and `yue` together.
  - An old tab ignores the field. A new tab on an old Convex can only happen through a hand `./deploy web` out of
    order. Then the field is absent, as for old works.
- **The Cantonese rendering of a simplified `yue` layer** (Task 6) is pipeline only; the layer's shape is unchanged.
  An old pipeline renders such a translation with plain `s2tw` (系 for 係 "to be"): valid, and worse. Layers made
  before keep their rendering (the design: no rewriting of stored layers).

## Review Focus

1. **The title words** (Task 1). Their riskiest entries: "Cantonese" as an English whole word ("Cantonese Chinese", "Chinese
   (Cantonese)"); 中文(粤语) "Chinese (Cantonese)", which holds 中文 "Chinese" too, so Chinese's own names must not count
   as Mandarin words; a title naming both ("粤语/国语"), which must stay `zh`; `cmn`, which says Mandarin; and 广东话
   and 普通話/华语/華语, beyond the design's lists. Every entry but 粤语 and 国语 occurs 0 times in the library. Task 1
   pins a named case for each.
2. **Every place an audio track's language meets a recording's** (Task 1): `chooseTracks` (spoken language, audio
   track, the dub test's audio set), `defaultAudio` (the player, cowatch's next film, /watch), `compareTracks`
   (your copy), `findArchiveMatch`, and the Get page's `followTrack` and `followLanguage` (Task 4). Miss one and a copy
   of The Last Dance is never compared with its Cantonese family, or plays its Mandarin track. Task 1 tests each but
   the Get page's, which Task 4's e2e covers.
3. **Written Chinese read as Cantonese now that tagged tracks are read by text** (Task 2). A written-Chinese track with
   two distinct markers in its first 400 lines becomes a spoken-line candidate of a Cantonese film. The 關係 guard is
   4a's, and nothing else guards it. Task 2 pins the cases. Task 7 Step 2 reads every 400-line window of both real
   Last Dance tracks, and the genuine written Cantonese of UD and HKCanCor, and says how many windows go each way.
4. **The written-Chinese translation** (Tasks 3 and 4). It is selected only for a Cantonese film with no track in the
   viewer's language, the traditional one of a pair, and never as the spoken line. Written Cantonese is not written
   Chinese. The viewer's choice stands when the texts arrive later and the form picks again. Task 3 pins the rule,
   Task 4 the page.
5. **Dubs** (Task 5): a stated original language decides over titles; titles alone take `zh` and `yue` together; every
   other language's dub test is exactly as before (the existing `likelyDub` cases stay).
6. **The Cantonese rendering** (Task 6): only a `yue` layer from simplified takes the rules. Mandarin, a traditional
   `yue` layer, and every length are as before. Task 6 pins them; its round trip says how much the rules help on
   genuine text.

---

### Task 1: An audio track tagged Chinese is Cantonese when its title says so

**Files:**
- Modify: `learnsubs/langs/languages.json` (`yue.names`)
- Modify: `web/src/lib/render/track-choice.ts` (`MANDARIN_WORDS`, `namedVariety`, `audioTrackLanguage`,
  `defaultAudio`, `chooseTracks`)
- Modify: `web/src/lib/library/your-copy.ts` (`compareTracks`), `web/src/lib/media/archive-match.ts` (the track filter
  at line 91)
- Modify: `docs/source-selection.md` (### 1. Spoken language, ### 2. Audio track)
- Test: `web/src/lib/render/track-choice.spec.ts`, `web/src/lib/languages.spec.ts`,
  `web/src/lib/library/your-copy.spec.ts`, `web/src/lib/media/archive-match.spec.ts`

**Interfaces:**
- Produces: `languageNames('yue')` and `languageFromName` know 粵語, 粤语, 廣東話, 广东话 (the registry's `names`).
  `languageFromName('中文(粤语)')` is `yue`: `yue` comes before `zh` in the registry, so its names are tried first.
  Consumed by everything that reads a track's name.
- Produces, in `track-choice.ts`:
  - `MANDARIN_WORDS: readonly string[]` (Global Constraints).
  - `namedVariety(name: string): 'yue' | 'zh' | undefined`: `'yue'` when the title holds one of
    `languageNames('yue')` and no `MANDARIN_WORDS`; `'zh'` for the reverse; else undefined.
  - `audioTrackLanguage(t: { language: string; name?: string }): string`: `trackLanguage(t)`; where that is `'zh'` and
    the tag's primary subtag isn't `cmn`, `namedVariety(t.name ?? '') ?? 'zh'`.
  - `defaultAudio` scores by `audioTrackLanguage` (the player, `cowatch/next-film.ts`, `/watch`, `archive-match`).
  - `chooseTracks`: an audio track's language is `audioTrackLanguage(a)` for a tagged track. Untagged ones stay
    untagged, as now: the rule `untagged-learning` is unchanged. This goes into `defaultSpoken`, the audio track
    `in-language`, and the audio set `likelyDub` counts. A track whose title changed its language has the `considered`
    note `in yue, by its title`.
- Produces: `compareTracks` matches a recording's `lang` by `audioTrackLanguage`; `findArchiveMatch` tries a track
  where `audioTrackLanguage(t) === c.lang`.
- Consumed by: Task 4 (the Get page's `followTrack`, `followLanguage`), Task 7 (the real lists).

- [ ] **Step 1: Write the failing tests.** In `track-choice.spec.ts`:

```ts
describe('an audio track tagged only Chinese, by its title', () => {
	const lang = (language: string, name: string) => audioTrackLanguage({ language, name });
	it('is Cantonese when its title names Cantonese and not Mandarin', () => {
		// "Cantonese" in both scripts, formal and everyday; "Chinese (Cantonese)"
		for (const name of ['粤语', '粵語', '廣東話', '广东话', 'Cantonese', 'Chinese (Cantonese)', '中文(粤语)', '中文（粵語）'])
			expect(lang('chi', name), name).toBe('yue');
		for (const tag of ['zh', 'zho', 'zh-HK', 'zh-Hant']) expect(lang(tag, '粤语'), tag).toBe('yue');
	});
	it('stays Chinese for a Mandarin title, no title, a plain Chinese one, or both varieties', () => {
		// "Mandarin" (several spellings), "Chinese", "Cantonese/Mandarin"
		for (const name of ['国语', '國語', '普通话', '普通話', '华语', '華語', 'Mandarin', '', '中文', 'Chinese', '粤语/国语', 'Mandarin & Cantonese'])
			expect(lang('chi', name), name).toBe('zh');
	});
	it('reads no title over a tag that names the variety, or another language', () => {
		expect(lang('cmn', '粤语')).toBe('zh');          // cmn says Mandarin
		expect(lang('yue', '国语')).toBe('yue');
		expect(lang('zh-yue', '')).toBe('yue');
		expect(lang('jpn', 'Cantonese')).toBe('ja');
		expect(lang('und', '粤语')).toBe('yue');          // untagged: its name, as trackLanguage reads names
	});
	it('chooses The Last Dance\'s Cantonese track as Cantonese, and its Mandarin one when Chinese is chosen', () => {
		const audio = [{ number: 1, language: 'zh', name: '国语' }, { number: 2, language: 'zh', name: '粤语' }]; // Mandarin first
		const c = chooseTracks({ audio, text: [], spoken: ['zh', 'yue'], native: 'en', learning: null });
		expect([c.lang.value, c.audioTrack.value]).toEqual(['zh', 1]); // first-foreign: the first track's language
		expect(chooseTracks({ audio, text: [], spoken: ['zh', 'yue'], native: 'en', learning: 'yue' }).audioTrack)
			.toMatchObject({ value: 2, rule: 'in-language' });
		expect(c.lang.considered.map((x) => x.note)).toEqual(['in zh', 'in yue, by its title']);
		expect(defaultAudio([track(1, 'zh', '国语', { isDefault: true }), track(2, 'zh', '粤语')], 'yue')).toBe(2);
	});
	it('counts two Chinese tracks of different titles as two languages for the dub test', () => {
		const audio = [{ number: 1, language: 'zh', name: '粤语' }, { number: 2, language: 'zh', name: '国语' }];
		expect(chooseTracks({ audio, text: [], spoken: ['zh', 'yue'], native: 'en', learning: null }).dub).toBe(true); // no originals known
	});
});
```

  `languages.spec.ts`: `languageNames('yue')` contains `粤语`, `粵語`, `廣東話`, `广东话` and `cantonese`;
  `languageFromName('广东话')` and `languageFromName('中文(粤语)')` are `yue`; `languageFromName('国语')` is still
  `zh`. `your-copy.spec.ts`: `compareTracks([{ _id: 'r', lang: 'yue' }], new Set(), [国语 track 1, 粤语 track 2])`
  is `Map { r → 2 }`, and a `zh` recording takes track 1. `archive-match.spec.ts`, beside the case at line 102
  ("checks only candidates in a language one of the tracks is in, with that track"): a `yue` candidate is checked with
  the `zh` track titled 粤语, and a `zh` candidate with the one titled 国语.
- [ ] **Step 2: Run them and see them fail** (`npx vitest run src/lib/render/track-choice.spec.ts src/lib/languages.spec.ts src/lib/library/your-copy.spec.ts src/lib/media/archive-match.spec.ts`
  with the env prefix). Expected: FAIL. `audioTrackLanguage` isn't exported, and 广东话 reads `undefined`.
- [ ] **Step 3: Implement.**
  - In `languages.json`, add `"names": ["粵語", "粤语", "廣東話", "广东话"]` to the `yue` entry, before `script`.
    `_comment` already describes `names`.
  - Give `MANDARIN_WORDS` and `audioTrackLanguage` doc comments that name their source: the design's audio rule and
    E0's survey, where 粤语 and 国语 are the only titles seen.
  - In `docs/source-selection.md`, say that a Chinese-tagged audio track's title can make it Cantonese, with the
    words, and that the audio track and the dub test go by it.
- [ ] **Step 4: Run** the four files, then `npx vitest run src/lib/render src/lib/library src/lib/media src/lib/cowatch`
  and `npm run check` (known false errors as Global Constraints say). Also run `-p 'test_languages.py'` and
  `-p 'test_translation_languages.py'`: the registry is read there too. Expected: PASS.
- [ ] **Step 5: Commit** (`learnsubs/langs/languages.json web/src/lib/render/track-choice.ts web/src/lib/library/your-copy.ts web/src/lib/media/archive-match.ts docs/source-selection.md` and the four specs):
  "An audio track tagged Chinese is Cantonese when its title says so (粤语, 粵語, 廣東話, 广东话, Cantonese), wherever an audio track's language is compared".

---

### Task 2: A Chinese subtitle track is written Chinese or written Cantonese by its text

**Files:**
- Modify: `web/src/lib/render/track-choice.ts` (`TrackChoice`, `trackLanguage`, `simplifiedCantonese`, the
  `srcConsidered` note)
- Modify: `web/src/lib/subs/text-language.ts` (`subtitleLanguage`, new `textTraits`)
- Modify: `docs/source-selection.md` (### 3, "A label only rules a track out…" and the Chinese paragraphs)
- Test: `web/src/lib/render/track-choice.spec.ts`, `web/src/lib/subs/text-language.spec.ts`

**Interfaces:**
- Consumes: `languageFromText` with 4a's 關係 guard; `hanScript` (`web/src/lib/render/han-script.ts`).
- Produces: `TrackChoice` gains `textLanguage?: string` and `textScript?: HanScript`: what the track's dialogue was
  read as, set by whoever has read it (the Get page, Task 4). Without them everything is as now.
- Produces: `trackLanguage(t)`: the tag's language, else the name's, as now; then, where that is `zh` or `yue`
  (`isChinese`) and `t.textLanguage` is `zh` or `yue`, `t.textLanguage`.
  - `hasScriptPair`, `defaultSubtitles`, `spokenCandidates`, `versionRows` and `trackLabel` follow by themselves.
  - Where the text changed a track's language, its `srcConsidered` note is `in zh, by its text` (or `yue`).
- Produces: `simplifiedCantonese(t, language)` is `language === 'yue' && (trackScript(t) ?? t.textScript) === 'Hans'`:
  a track whose tag and name say no script is judged by its text (D8).
- Produces, in `text-language.ts`:
  - `textTraits(text: string): { textLanguage?: string; textScript?: HanScript }`: `languageFromText(dialogueTexts(text))`
    and `hanScript` of the same lines, each left out when null. Consumed by Task 4.
  - `subtitleLanguage(source, lines, fallback)`: as now. Where the tag's or name's language is `zh` or `yue` and
    `languageFromText(lines)` is `zh` or `yue`, it is the text's. This is the translation's `trLanguage` on the Get page
    (Task 4), which makes a supplied `yue` translation reach Task 6's rendering.

- [ ] **Step 1: Write the failing tests.** `track-choice.spec.ts`:

```ts
describe('a Chinese subtitle track, by its text', () => {
	const choose = (text: TrackChoice[]) => chooseTracks({ audio: [{ number: 1, language: 'zh', name: '粤语' }], text, spoken: ['zh', 'yue'], native: 'en', learning: null }).srcSubs;
	it('is written Cantonese or written Chinese whatever its tag says, between those two only', () => {
		expect(trackLanguage(track(3, 'zh', '', { textLanguage: 'yue' }))).toBe('yue');
		expect(trackLanguage(track(3, 'chi', '中文', { textLanguage: 'yue' }))).toBe('yue');  // "Chinese"
		expect(trackLanguage(track(3, 'und', '中文', { textLanguage: 'yue' }))).toBe('yue');  // named Chinese
		expect(trackLanguage(track(3, 'yue', '', { textLanguage: 'zh' }))).toBe('zh');         // tagged Cantonese, written Chinese
		expect(trackLanguage(track(3, 'zh', '', { textLanguage: 'ja' }))).toBe('zh');
		expect(trackLanguage(track(3, 'eng', '', { textLanguage: 'yue' }))).toBe('en');
		expect(trackLanguage(track(3, 'zh', ''))).toBe('zh');                                   // not read yet
	});
	it('is a Cantonese film\'s spoken line when its text is written Cantonese in traditional characters', () => {
		expect(choose([track(3, 'zh', '', { textLanguage: 'yue', textScript: 'Hant' })])).toMatchObject({ value: 3, rule: 'only-plain' });
		expect(choose([track(3, 'zh', '')]).considered[0].note).toBe('in zh');
		expect(choose([track(3, 'yue', '', { textLanguage: 'zh' })]).considered[0].note).toBe('in zh, by its text');
	});
	it('is not, in simplified characters, even when only its text says so (D8)', () => {
		expect(choose([track(3, 'zh', '', { textLanguage: 'yue', textScript: 'Hans' })])).toMatchObject({ value: null, rule: 'none' });
		expect(choose([track(3, 'zh', '繁體', { textLanguage: 'yue', textScript: 'Hans' })])).toMatchObject({ value: 3 }); // its label says traditional
	});
});
```

  `text-language.spec.ts`. The written-Cantonese line is the file's existing one: 我唔知你想點，但係而家唔係時候，佢哋都喺度。
  "I don't know what you want, but now isn't the time; they're all here". The written-Chinese line is
  我不知道你想要什么，但现在不是时候。 "I don't know what you want, but now isn't the time".
  - `subtitleLanguage({ tag: 'zh' }, cantonese, 'en')` is `yue`.
  - `subtitleLanguage({ tag: 'yue' }, writtenChinese, 'en')` is `zh`.
  - `subtitleLanguage({ name: '中文' }, cantonese, 'en')` is `yue`.
  - `subtitleLanguage({ tag: 'zh' }, undefined, 'en')` is `zh`.
  - `subtitleLanguage({ tag: 'en' }, cantonese, 'de')` is `en`.
  - `textTraits` of an SRT of 30 such Cantonese cues is `{ textLanguage: 'yue', textScript: 'Hant' }`.
  - `textTraits` of 30 cues of 我唔知你想点，但系而家唔系时候，佢哋都喺度。 (the same line in simplified characters) is
    `{ textLanguage: 'yue', textScript: 'Hans' }`.
  - `textTraits('')` is `{}`.

  (On 2026-11-24 the site's `languageFromText` and `hanScript` read the four lines used here and in Task 4, 30 copies
  each: written Cantonese, traditional, is `yue`/`Hant`; the same in simplified is `yue`/`Hans`; written Chinese,
  simplified, is `zh`/`Hans`; written Chinese, traditional, is `zh`/`Hant`.)
- [ ] **Step 2: Run them and see them fail.**
- [ ] **Step 3: Implement.** The `TrackChoice` comment says who sets the two fields and that they decide only between
  Chinese and Cantonese. In `docs/source-selection.md`, say that a Chinese track's text decides, once the form has read
  it, and that written Cantonese in simplified characters is never the spoken line, however its script is known.
- [ ] **Step 4: Run** `npx vitest run src/lib/render src/lib/subs src/lib/learnsub` and `npm run check`. Expected: PASS
  (every existing Chinese case unchanged: none sets the new fields).
- [ ] **Step 5: Commit**: "A subtitle track tagged or named Chinese is written Chinese or written Cantonese by its text, and simplified written Cantonese is never the spoken line however its script is known".

---

### Task 3: On a Cantonese film, written Chinese is the translation selected

**Files:**
- Modify: `web/src/lib/render/track-choice.ts` (`chooseSubtitles`: `trSubs`, `trConsidered`, its doc comment)
- Modify: `docs/source-selection.md` (the translation default)
- Test: `web/src/lib/render/track-choice.spec.ts`

**Interfaces:**
- Consumes: `trackLanguage` with text (Task 2), `defaultSubtitles(tracks, language, 'Hant')` (2a).
- Produces: in `chooseSubtitles`, the translation:
  - The viewer's own language's fullest track, as now (rules `fullest`, `native-spoken`, `none`).
  - When there is none, the spoken language is `yue` and the viewer's own language isn't `yue`:
    `defaultSubtitles(text, 'zh', 'Hant')`, rule `written-chinese`. Of a simplified and a traditional track that is the
    traditional one, wherever the film was made. A `zh` track whose text was read as `yue` is not one.
  - `trConsidered` scores a `zh` track and notes it `written Chinese` when this rule is looked at.
- Produces: `srcSubs` unchanged: a `zh` track is never a `yue` candidate (`trackLanguage`).
- Consumed by: Task 4 (`pickSubtitles`), the debugger (`scripts/choose-tracks.ts` unchanged), Task 7.

- [ ] **Step 1: Write the failing tests.** `track-choice.spec.ts`:

```ts
describe('written Chinese on a Cantonese film', () => {
	const pair = [track(4, 'zh', '简体'), track(5, 'zh', '繁体')];                       // "simplified", "traditional"
	const audio = [{ number: 1, language: 'zh', name: '粤语' }];                          // "Cantonese"
	const subs = (native: string, text: TrackChoice[], lang = 'yue') =>
		chooseSubtitles({ text, audio, spoken: ['zh', 'yue'], native, learning: null, lang });
	it('is the translation selected when the file has none in the viewer\'s language: the traditional one of a pair', () => {
		expect(subs('en', pair).trSubs).toMatchObject({ value: 5, rule: 'written-chinese' });
		expect(subs('en', pair, 'yue').trSubs.considered.map((c) => c.note)).toEqual(['written Chinese', 'written Chinese']);
		expect(subs('ja', [track(4, 'zh', '简体')]).trSubs).toMatchObject({ value: 4, rule: 'written-chinese' });
	});
	it('gives way to a track in the viewer\'s own language', () => {
		expect(subs('en', [...pair, track(6, 'eng', 'English')]).trSubs).toMatchObject({ value: 6, rule: 'fullest' });
		expect(subs('zh', pair).trSubs).toMatchObject({ value: 5, rule: 'fullest' });
	});
	it('is never the spoken line, and is not taken for a Mandarin film or for a Cantonese viewer', () => {
		expect(subs('en', pair).srcSubs.value).toBeNull();
		expect(subs('en', pair, 'zh').trSubs).toMatchObject({ value: null, rule: 'none' });
		expect(subs('yue', pair).trSubs).toMatchObject({ value: null, rule: 'native-spoken' });
	});
	it('is not written Cantonese', () => {
		const cantonese = track(4, 'zh', '', { textLanguage: 'yue', textScript: 'Hant' });
		expect(subs('en', [cantonese]).trSubs).toMatchObject({ value: null, rule: 'none' });
		expect(subs('en', [cantonese]).srcSubs).toMatchObject({ value: 4 });
	});
});
```

- [ ] **Step 2: Run them and see them fail** (the first gives `{ value: null, rule: 'none' }`).
- [ ] **Step 3: Implement.** In `chooseSubtitles`' doc comment, name the rule. In `docs/source-selection.md`, under
  the translation default: on a Cantonese film with no track in the viewer's language, the written-Chinese track
  (traditional of a pair), because the film's Chinese subtitles are written Chinese and differ from the speech in 95.4%
  of windows (E5, the results report's "The Cantonese path as measured" 2).
- [ ] **Step 4: Run** `npx vitest run src/lib/render src/lib/learnsub` and `npm run check`. Expected: PASS.
- [ ] **Step 5: Commit**: "On a Cantonese film with no subtitles in the viewer's language, the written-Chinese track is the translation selected, the traditional one of a pair".

---

### Task 4: The Get page: audio titles, subtitles read for their language, choices that stand

**Files:**
- Modify: `web/src/routes/get/+page.svelte` (`audioSelect`, `choiceInput`, `followTrack`, `followLanguage`,
  `pickSubtitles`, `setSub`, `setSubFile`, the re-pick effect at 378-379)
- Modify: `web/src/lib/render/track-choice.ts` (`audioTitle`)
- Create: `web/e2e/cantonese-tracks.spec.ts`
- Test: `web/src/lib/render/track-choice.spec.ts`, `web/e2e/cantonese-tracks.spec.ts`

**Interfaces:**
- Consumes: `audioTrackLanguage` (Task 1), `textTraits` and the text-aware `subtitleLanguage` (Task 2), the
  `written-chinese` rule (Task 3).
- Produces: `audioTitle(track: { language: string; name?: string }, audio: readonly { language: string; name?: string }[]): string | undefined`
  in `track-choice.ts`: the track's name when it isn't empty and another track of `audio` has the same
  `normalizeLanguage(language)`, the language the label shows; else undefined.
- Produces, on the Get page:
  - Each audio option is `{t('make.get.audioTrack', …)}` followed by ` · {audioTitle(a, audio)}` where there is one.
    The Last Dance reads "#1 · zh · 6 ch · 粤语" and "#2 · zh · 6 ch · 国语". The Found view's select is the same
    snippet.
  - `choiceInput().text` carries `textTraits` of each track once the file's subtitles are read (`tracksRead`).
  - `followTrack` takes `audioTrackLanguage` of the chosen track. `followLanguage` takes the first track where
    `audioTrackLanguage(a) === lang`.
  - When the texts arrive, the spoken subtitles are picked again unless `spokenChosen`. The translation is picked
    again unless `trChosen`, which `setSub('tr', …)` and `setSubFile('tr', …)` set, `pickSubtitles` clears, and
    `trLanguagePick` also counts as. The same `$effect` keyed on `dub` and `madeInScript` gains the read texts' traits.
  - `trLanguage` follows the text by itself, through `subtitleLanguage` (Task 2).
- Produces: `e2e/cantonese-tracks.spec.ts`, whose real-file test (skipped unless `CANTONESE_FILM` is set) Task 7 runs.

- [ ] **Step 1: Write the failing tests.**
  - In `track-choice.spec.ts`, The Last Dance's audio:
    - `audioTitle` of its 粤语 track is `粤语`;
    - Another World's one untitled `yue` track has none;
    - `[{1,'eng','English'}, {2,'jpn','日本語'}]` give none;
    - two `jpn` tracks titled `Main` and `Commentary` give each its title.
  - `e2e/cantonese-tracks.spec.ts`, in the way of `e2e/audio.spec.ts` (files made with ffmpeg under the test's output
    directory) and `e2e/spoken-languages.spec.ts` (against `PLAYWRIGHT_TEST_BASE_URL`). An init script sets
    `native-language` to `en` and removes `learning-language` (`native-language.svelte.ts`). Each test drops a file
    on `/get`, waits for the form (`#lang`), and reads the selects; nothing presses Make. The three films:
    - **A, The Last Dance's shape.**
      - Video: 4 s of `color=s=160x90:r=24`.
      - Two audio tracks, each a 4 s `sine` encoded AAC: `-metadata:s:a:0 language=chi -metadata:s:a:0 title=粤语`
        and `-metadata:s:a:1 language=chi -metadata:s:a:1 title=国语`.
      - Two SRT tracks, `language=chi`, titled `简体` and `繁体`. Each has 30 cues, 0.1 s apart, of
        我不知道你想要什么，但现在不是时候。 and 我不知道你想要什麼，但現在不是時候。 ("I don't know what you want, but now
        isn't the time").
      - Expected: `#lang` is `yue`; the `#audio` options' texts end ` · 粤语` and ` · 国语` and the first is selected;
        `#subs-src` is `none`; the selected `#subs-tr` option's text contains `繁体`; `#tr-language` is `zh`.
      - Then choosing the 国语 track sets `#lang` to `zh`, and choosing Cantonese in `#lang` selects the 粤语 track
        again.
    - **B, written Cantonese tagged Chinese.**
      - One audio track `language=chi`, `title=Cantonese`.
      - One untitled SRT `language=chi` of 30 cues of 我唔知你想點，但係而家唔係時候，佢哋都喺度。 ("I don't know what you
        want, but now isn't the time; they're all here").
      - Expected: `#lang` is `yue`, and once the text is read, `#subs-src` is that track (`expect.poll`).
    - **C, the same in simplified characters.** 我唔知你想点，但系而家唔系时候，佢哋都喺度。 Expected: `#subs-src` stays `none`
      after the text is read (D8).
    - **The real film.** Skipped unless `CANTONESE_FILM` names a file, with `test.setTimeout(180_000)`. It expects
      what A expects, and saves a screenshot of the form to
      `test-results/cantonese-tracks/last-dance-form.png`.
- [ ] **Step 2: Run them and see them fail.**
  - `audioTitle` isn't exported.
  - In the e2e, film A's `#lang` is `zh`. Start the local Convex backend and the dev server as Global Constraints say,
    then run `PLAYWRIGHT_TEST_BASE_URL=http://127.0.0.1:5173 npx playwright test e2e/cantonese-tracks.spec.ts`.
- [ ] **Step 3: Implement** the page's changes as Interfaces say.
  - Keep the probe-time defaults as they are: texts aren't read until the form shows.
  - Before writing the re-pick, check that a re-pick can't loop: it runs once per file, when `tracksRead` first holds
    that file's texts.
- [ ] **Step 4: Run** the e2e spec (about a minute with the servers up: say so), `npx vitest run src/lib/render`,
  `npm run check`, and `git diff --stat d4fcedb4 -- web/src/lib/i18n` (expected: no output). Stop the dev server, and
  leave the local Convex backend as it is.
- [ ] **Step 5: Commit** (`web/src/routes/get/+page.svelte web/src/lib/render/track-choice.ts web/src/lib/render/track-choice.spec.ts web/e2e/cantonese-tracks.spec.ts`):
  "The Get page shows the titles of two audio tracks of one language, follows an audio track's title, and reads the subtitles' text for their language, keeping the viewer's choices".

---

### Task 5: Dubs: Wikidata's original language decides, and Chinese titles take both varieties

**Files:**
- Modify: `web/src/lib/library/wikidata.ts` (`normalizeEntity`), `web/src/lib/library/metadata.ts` (`WorkMetadata`),
  `web/convex/metadataModel.ts` (`metadataValue`)
- Modify: `web/src/lib/render/track-choice.ts` (`likelyDub`, `ChoiceInput.stated`, `chooseSubtitles`)
- Modify: `web/src/routes/get/+page.svelte` (`stated`, `choiceInput`), `web/src/lib/library/IdentityPicker.svelte:18`
  and the page's `selectedWork` type at line 82 (`Pick<WorkMetadata, 'titles' | 'countries' | 'originalLanguages'>`)
- Modify: `docs/source-selection.md` ("Original language" under ### 3)
- Test: `web/src/lib/library/wikidata.spec.ts`, `web/src/lib/render/track-choice.spec.ts`

**Interfaces:**
- Produces: `WorkMetadata.originalLanguages?: string[]`.
  - It holds the languages Wikidata states the work was made in (P364): each one's ISO codes (P218, P220, as
    `normalizeEntity` already reads them), normalised by `normalizeLanguage` and deduplicated, with one exception
    (coordinator's ruling): a statement of Mandarin (P220 `cmn`) is kept as `cmn`, not folded into `zh`, so that the
    macrolanguage "Chinese" (P218 `zh`, P220 `zho`), which says nothing about the variety, can be told from it.
  - It is left out when P364 has none.
  - The Last Dance gives `['yue']` (Yue Chinese has P220 `yue`).
  - Convex's `metadataValue` gains `originalLanguages: v.optional(v.array(v.string()))`.
- Produces: `likelyDub(language: string, originals: readonly string[], audio: readonly string[], stated: readonly string[] = []): boolean`:
  - With `stated`: for a `zh` or `yue` language, the variety stated decides: `cmn` makes `zh` original and `yue` a
    dub; `yue` makes `yue` original and `zh` a dub; plain `zh` (the macrolanguage) makes both original; with none of
    the three stated, both are dubs. For any other language, `!isOriginalLanguage(language, stated)` with `cmn`
    read as `zh`.
  - Else, with `originals` (native titles), as now, except that a `zh` or `yue` language is original when
    `originals` hold `zh` or `yue`: a title tagged Chinese (`zh-hant`) can't tell the varieties apart.
  - Else, the audio set, as now.
- Produces: `ChoiceInput.stated?: readonly string[]`, passed to `likelyDub` by `chooseSubtitles`. `better-version.ts`
  passes none: a family's `entry.media` keeps titles only, and the title rule then applies.
- Produces: the Get page's `stated` comes from `selectedWork?.metadata?.originalLanguages`, else
  `series?.metadata?.originalLanguages`, else `[]`. It is passed in `choiceInput`, and the existing `dub` re-pick
  covers it.
- Consumed by: Task 7 (The Last Dance's fixture with `stated: ['yue']`).

- [ ] **Step 1: Write the failing tests.** `track-choice.spec.ts`, in `describe('likelyDub')`:

```ts
it('takes Chinese and Cantonese together when only titles say, and a stated original language over titles', () => {
	// The Last Dance: its Chinese title 破·地獄 is tagged zh-hant, and Wikidata states Yue Chinese (P364)
	expect(likelyDub('yue', ['zh-hant', 'en'], ['zh', 'zh'])).toBe(false);
	expect(likelyDub('zh', ['yue'], ['yue'])).toBe(false);
	expect(likelyDub('yue', ['zh-hant', 'en'], ['yue', 'zh'], ['yue'])).toBe(false);
	expect(likelyDub('zh', ['zh-hant', 'en'], ['yue', 'zh'], ['yue'])).toBe(true);  // its Mandarin track is a dub
	expect(likelyDub('en', ['zh-hant', 'en'], ['yue', 'en'], ['yue'])).toBe(true);  // the stated language over an English title
	expect(likelyDub('ja', ['zh'], ['jpn'])).toBe(true);                             // other languages as before
	expect(likelyDub('yue', ['zh-hant'], ['yue', 'zh'], ['zh'])).toBe(false);         // "Chinese" stated: neither variety is a dub
	expect(likelyDub('zh', ['zh-hant'], ['yue', 'zh'], ['zh'])).toBe(false);
	expect(likelyDub('yue', ['zh-hant'], ['yue', 'zh'], ['cmn'])).toBe(true);         // Mandarin stated: the Cantonese track is a dub
	expect(likelyDub('zh', ['zh-hant'], ['yue', 'zh'], ['cmn'])).toBe(false);
	expect(likelyDub('zh', ['ja'], ['ja', 'zh'], ['ja'])).toBe(true);
});
```

  `wikidata.spec.ts`, built as the case at line 39 builds its entities:
  - A work with P364 → an entity with P220 `yue` gives `originalLanguages: ['yue']`.
  - One with P218 `zh` and P220 `zho` gives `['zh']`.
  - One with P220 `cmn` gives `['cmn']`.
  - A work without P364 has no `originalLanguages` key.
- [ ] **Step 2: Run them and see them fail.**
- [ ] **Step 3: Implement.**
  - In `docs/source-selection.md`, "Original language" becomes: Wikidata's stated original language (P364) where
    there is one; else the native titles' languages, Chinese and Cantonese counted together.
  - Run `npx convex codegen` only if the generated types need it. The validator's field is optional, so stored works
    stay valid.
- [ ] **Step 4: Run** `npx vitest run src/lib/library src/lib/render src/lib/learnsub convex` and `npm run check`.
  Expected: PASS, every existing `likelyDub` case unchanged.
- [ ] **Step 5: Commit**: "A work keeps Wikidata's stated original languages, which decide whether a track is a dub; Chinese titles alone count Mandarin and Cantonese as one".

---

### Task 6: A simplified Cantonese layer's traditional rendering uses the Cantonese rules

**Files:**
- Modify: `learnsubs/langs/han.py` (`rendering`), `learnsubs/layers.py` (`_han_rendering`, `_han_script`,
  `source_layer`)
- Test: `tests/test_han.py`, `tests/test_layers.py`
- Scratch: `work/chinese-varieties-4c/rendering/round_trip.py`, `work/chinese-varieties-4c/rendering/result.md`

**Interfaces:**
- Consumes: `han.to_hant(text, cantonese=True)` (4a).
- Produces: `han.rendering(lines: list[str], script: str, cantonese: bool = False) -> tuple[str, list[str]] | None`.
  From `"Hans"`, each line goes through `to_hant(line, cantonese=cantonese)`. From `"Hant"` it is as now. The length
  rule is unchanged.
- Produces: `layers._han_rendering(layer, script, what, cantonese=False)`. In `_han_script` (translations),
  `cantonese = layer["language"] == "yue"`, for the lines and for each gloss's `to_hant`. In `source_layer`,
  `cantonese = lang.code == "yue"`: a supplied simplified source, which only the debugger can make.
- Consumed by: the pipeline's translation layers. A supplied `yue` translation arrives as `trLanguage` `yue`, by its
  tag, name or text (Task 2).

- [ ] **Step 1: Write the failing tests.** `tests/test_han.py`, class `Rendering`:

```python
    def test_simplified_cantonese_is_rendered_with_the_cantonese_rules(self):
        lines = ["佢系学生", "你咧？", "呢只狗"]  # "he is a student", "and you?", "this dog"
        self.assertEqual(han.rendering(lines, "Hans", cantonese=True), ("Hant", ["佢係學生", "你呢？", "呢隻狗"]))
        self.assertEqual(han.rendering(lines, "Hans"), ("Hant", ["佢系學生", "你咧？", "呢只狗"]))  # Mandarin: s2tw alone
        self.assertEqual(han.rendering(["佢係學生"], "Hant", cantonese=True), han.rendering(["佢係學生"], "Hant"))
```

  (Every value above was printed by OpenCC 1.4.2 through `han.py` on 2026-11-24. 我系学生 "I am a student" is no test
  of the rules: `s2tw`'s phrase table already gives 我係學生.)
  `tests/test_layers.py`, class `HanScripts`, in the way of its existing translation case:
  - A supplied `yue` translation of 12 lines of 佢系学生，佢哋喺边度？ ("he's a student; where are they?") records
    `script` `Hans`. It has 24 simplified-only characters (学, 边; 2 a line), over `JUDGED_ONLY` (20).
  - Its `scripts.Hant.texts` are 佢係學生，佢哋喺邊度？, and a unit gloss 佢系学生 renders 佢係學生.
  - The same lines as a `zh` translation render 佢系學生，佢哋喺邊度？.
  - Every rendered line keeps its length.
- [ ] **Step 2: Run them and see them fail** (`-p 'test_han.py'`, `-p 'test_layers.py'`).
- [ ] **Step 3: Implement.** In `rendering`'s docstring, say why: simplified Cantonese sent through `s2tw` alone loses
  Cantonese words at 29.8 and 59.2 per 1,000 characters (E4 table 4).
- [ ] **Step 4: Measure, free, once, not in CI.**
  - `work/chinese-varieties-4c/rendering/round_trip.py` reads
    `/Users/jmz/git/learnsubs/work/chinese-support/experiments/e4-conversion/out/corpus.jsonl`. It takes the lines
    whose `src` is `ud-yue` (1,004) and `hkcancor` (16,162), native traditional written Cantonese.
  - For each line it makes `han.to_hans(line)`, then `han.to_hant(…)` with and without `cantonese`.
  - For each set and each arm it counts:
    - Han characters that differ from the native line, per 1,000 Han characters;
    - lines with any difference;
    - the 15 commonest (native, got) pairs with counts, each glossed in English;
    - for the rules arm, the characters the rules made right and the ones they made wrong (against the native
      line).
  - Base rate: E4 table 4's `t2s` then `s2tw`, which differed from the native text at (a)+(b)+(d) = 516 of 15,428
    characters (UD, 33.4 per 1,000) and 10,628 of 161,138 (HKCanCor, 66.0). `to_hans` keeps 嗰 "that" and reads 著 as
    着, so the plain arm will be close to E4's, not equal: say how close.
  - HKCanCor spells as the 1990s did (揾 for 搵 "find"), which inflates variant pairs; say so beside its figure.
  - Write `result.md` with the table and the pairs. Don't change a rule because of what it shows: report it, and Task
    7's report carries it to the coordinator.
- [ ] **Step 5: Run** `-p 'test_han.py'`, `-p 'test_layers.py'`, `-p 'test_yue.py'`, `-p 'test_zh.py'`, then
  `./deploy --test` (about 2 minutes: say so). Expected: PASS, `OK`.
- [ ] **Step 6: Commit** (`learnsubs/langs/han.py learnsubs/layers.py tests/test_han.py tests/test_layers.py`):
  "A Cantonese layer stored in simplified characters is rendered in traditional ones with the Cantonese rules".

---

### Task 7: The real track lists, and one Last Dance excerpt made from the form's own defaults

No product code unless a defect is found. If one is, write a test, the fix and its own commit, and say so in the report.

**Files:**
- Modify: `web/src/lib/render/track-choice.spec.ts` (the real track lists; committed)
- Scratch: `work/chinese-varieties-4c/` (`windows.ts`, runs, logs, screenshots, `report.md`)

**Interfaces:**
- Consumes: everything above; the debugger (`uv run --env-file /Users/jmz/git/learnsubs/.env python -m learnsubs.debug`,
  its README "Reading a run"); `e2e/cantonese-tracks.spec.ts`'s real-file test (Task 4); 4a's scripts in
  `/Users/jmz/git/learnsubs/work/chinese-varieties-4a/scripts/` (`analyse.py`, `side.py`), copied, not edited in place.
- Reference data, read only:
  - the silver transcript `EXP/e1-transcription/reference/ld2.json` (clip `ld2`, The Last Dance 2153 to 2453 s);
  - MAI's character times `EXP/e1-transcription/transcripts/mai-yue/ld2.json`;
  - E0's subtitle tracks `EXP/e0-survey/data/last-dance/s0-jianti.srt` and `s1-fanti.srt`;
  - E4's `out/corpus.jsonl`.

**Budget:** $0.25 in all; stop at $0.20 and report. Expected $0.06 (Global Constraints). Align on this machine's
CPU (`--local-align`: free, about 18 s for 300 s).

- [ ] **Step 1: The real track lists, as tests (free).** In `track-choice.spec.ts`. The expected values are what the
  design asks for; if one differs once the code runs, find out which side is wrong before changing the test.

```ts
describe('the real track lists of The Last Dance and Another World', () => {
	// As the browser reads the media server's files (work/tekapo-zh-subs/mkv.jsonl, 2026-11-23): audio numbered from 1
	// among audio tracks, with BCP 47's primary subtag (mediabunny); subtitles by Matroska track number (mkv.ts).
	const lastDance = {
		audio: [{ number: 1, language: 'zh', name: '粤语' }, { number: 2, language: 'zh', name: '国语' }],       // "Cantonese", "Mandarin"
		text: [track(4, 'zh', '简体', { isDefault: true }), track(5, 'zh', '繁体', { isDefault: true })],       // "simplified", "traditional"
	};
	const anotherWorld = {
		audio: [{ number: 1, language: 'yue', name: '' }],
		text: [track(3, 'en-US', '', { isDefault: true }), track(4, 'es-419', ''), track(5, 'fr-FR', '')],
	};
	const viewer = { spoken: SPOKEN, native: 'en', learning: null };
	// Wikidata (2026-11-23): The Last Dance's titles 破·地獄 (zh-hant) and The Last Dance (en), P364 Yue Chinese, P495 Hong Kong.
	const work = { originals: ['zh-hant', 'en'], madeIn: ['Q8646'], stated: ['yue'] };
	const rules = (c: ReturnType<typeof chooseTracks>) => [c.lang, c.audioTrack, c.srcSubs, c.trSubs].map((d) => [d.value, d.rule]);
	it('takes The Last Dance as Cantonese, on its Cantonese track, transcribed, with its traditional track as the translation', () => {
		const c = chooseTracks({ ...lastDance, ...viewer, ...work });
		expect(rules(c)).toEqual([['yue', 'first-foreign'], [1, 'in-language'], [null, 'none'], [5, 'written-chinese']]);
		expect(c.dub).toBe(false);
	});
	it('does the same before its work is chosen, when two audio languages may mean a dub', () => {
		const c = chooseTracks({ ...lastDance, ...viewer });
		expect(rules(c)).toEqual([['yue', 'first-foreign'], [1, 'in-language'], [null, 'dub'], [5, 'written-chinese']]);
	});
	it('takes its Mandarin track, when Chinese is chosen, as the dub Wikidata says it is', () => {
		const c = chooseTracks({ ...lastDance, ...viewer, ...work, lang: 'zh' });
		expect(rules(c)).toEqual([['zh', 'given'], [2, 'in-language'], [null, 'dub'], [null, 'none']]);
	});
	it('takes Another World as Cantonese, transcribed, with its English subtitles as the translation', () => {
		const c = chooseTracks({ ...anotherWorld, ...viewer, madeIn: ['Q8646'] });
		expect(rules(c)).toEqual([['yue', 'first-foreign'], [1, 'in-language'], [null, 'none'], [3, 'fullest']]);
	});
	it('reads the local copies as the debugger does (ffprobe: from 0, no BCP 47)', () => {
		const ld = { audio: [{ number: 0, language: 'chi', name: '粤语' }, { number: 1, language: 'chi', name: '国语' }],
			text: [track(0, 'chi', '简体', { isDefault: true }), track(1, 'chi', '繁体', { isDefault: true })] };
		expect(rules(chooseTracks({ ...ld, ...viewer }))).toEqual([['yue', 'first-foreign'], [0, 'in-language'], [null, 'dub'], [1, 'written-chinese']]);
		// Another World's copy lost its yue tag (E0 "Limits"): only the viewer's choice makes it Cantonese.
		const aw = { audio: [{ number: 0, language: 'chi', name: '' }], text: [track(0, 'eng', '', { isDefault: true })] };
		expect(chooseTracks({ ...aw, ...viewer }).lang.value).toBe('zh');
	});
});
```

  Run, then commit: "The real track lists of The Last Dance and Another World are tests of the Get form's choice".
- [ ] **Step 2: The text test on real text (free).** `work/chinese-varieties-4c/windows.ts`, run with
  `node --import tsx` from `web/`, applies the site's `languageFromText` to windows of 400 lines starting every 200
  lines (E0's method):
  - each of E0's two Last Dance tracks: `s0-jianti.srt` is the simplified track, `s1-fanti.srt` the traditional one;
  - UD Cantonese-HK, `src` `ud-yue` in E4's `corpus.jsonl`;
  - HKCanCor, `src` `hkcancor`.

  Report, for each, how many windows read `zh`, `yue` and nothing.
  - Expected for The Last Dance: every window `zh`. Base rate: 4 of 8 traditional windows read `yue` before 4a's
    guard.
  - A Last Dance window read `yue` is a defect of the design's test. Report its markers, and don't change the test.
  - UD and HKCanCor are conversation and student-film speech written down, not subtitles: say so beside their counts.
- [ ] **Step 3: The debugger's choice (free).** Run
  `uv run python -m learnsubs.debug /Users/jmz/git/learnsubs/work/chinese-support/media/last-dance.mka --from 2153 --to 2453 --local-align --confirm`
  with no `--lang`, `--audio-track`, `--src-subs`, `--tr-subs` or `--tr-language`. Expected:
  - `lang` `yue` (`first-foreign`), `audioTrack` 0 (`in-language`);
  - `srcSubs` none (`dub`: no originals given), `trSubs` 1 (`written-chinese`);
  - source `transcript`, `trLanguage` `zh`.

  Run it also on `another-world.mka` and record that its copy reads `zh`.
- [ ] **Step 4: The Get form's choice on the real file (free).** With the local Convex backend and a dev server up,
  run `CANTONESE_FILM=/Users/jmz/git/learnsubs/work/chinese-support/media/last-dance.mka PLAYWRIGHT_TEST_BASE_URL=http://127.0.0.1:5173 npx playwright test e2e/cantonese-tracks.spec.ts -g 'real'`
  (about 2 minutes, most of it reading 1.2 GB: say so).
  - Record each select's value and its option's text.
  - Map the form's numbers to the debugger's by title (粤语 is audio 1 in the form and 0 in the debugger; 繁体 is
    subtitle track 4 in the copy's Matroska numbering and 1 in the debugger's).
  - Say whether the two choose the same tracks. Copy the screenshot to `work/chinese-varieties-4c/shots/`.
  - Stop the dev server; leave the local Convex backend.
- [ ] **Step 5: The paid excerpt.** If Steps 3 and 4 agree, run the Step 3 command without `--confirm`, with
  `--run ld2-4c --yes` (about 2 minutes; expected $0.06). If they disagree, stop and report: the run must be made from
  the form's own defaults.
- [ ] **Step 6: Check the run, against the design's success line** (the film taken as Cantonese, transcribed, its
  written-Chinese subtitles stored as a `zh` translation):
  - every stage done and the bundle valid;
  - the job's `lang` `yue`, `audioTrack` 0, `trLanguage` `zh`;
  - the source layer's `lang` `yue`, `script` `Hant`, `scripts.Hans` with every line its stored length;
  - the subtitles translation layer's `language` `zh`, `script` `Hant`, with a `Hans` rendering;
  - the gloss in `en`;
  - the spend events.
- [ ] **Step 7: Measure the transcript and timing** with 4a's `analyse.py` (copied), as 4a's report did. These figures
  are secondary here, and each is stated with its condition:
  - error rate against `ld2`'s silver reference, against the pooled 19.5 for six Last Dance clips
    (`EXP/e1b-merge/tables/film_silver.md`, Qwen usable; the silver is uncertain at about 15%);
  - word starts within 100 and 300 ms of MAI's character times, against E2's 94.2% and 97.5% (gpt-transcribe's text)
    and 4a's 89.1% and 94.0% on `ld1`;
  - words without a time of their own, against 3.1%;
  - the longest line, against the 7 s invariant.
- [ ] **Step 8: Write `work/chinese-varieties-4c/report.md`.** Put the answer first, and anything worse than its base
  rate next. Then:
  - Steps 2 to 4's tables;
  - Task 6's round-trip result;
  - ten lines side by side: transcript, the film's written-Chinese subtitle, the English gloss, each Chinese line
    glossed in English;
  - what the runs showed that tests could not;
  - what this could not check: no fluent listener, one excerpt, the copies' lost tags, Another World only through its
    header fixture;
  - the spend.
- [ ] **Step 9: Tell the user** stage 4c is finished and tested, and ready to commit and push (the user pushes; CI
  deploys `web` and `pipeline`). Name the one Convex change, the optional `originalLanguages` metadata field, which
  ships with `web`.

---

## Plans to follow

Stage 5 (the design's): the remaining real runs (Another World from its own file's `yue` tag, Link Click from its
traditional track, a Taiwan gloss), `docs/language-support.md`'s prose and DESIGN.md brought up to date.
