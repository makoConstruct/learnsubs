# Taiwan wording as a viewer's preference

Design, 2026-11-25. Follows `2026-11-25-chinese-names-and-choices-design.md`, which left "a control for Taiwan wording"
out. Builds on "Chinese glosses: two wordings, each in its own script" in `2026-11-23-chinese-varieties-design.md`.

## What this is for

A Chinese gloss comes in two wordings: the mainland one (出租车 "taxi"), and Taiwan's (計程車), a second gloss with
`region: "TW"`. Today:

- The site decides who reads Taiwan's wording from the browser's language tag alone (`zh-TW`). Nobody can opt in or
  out, and the profile page doesn't show that it is happening.
- That decision reaches only one thing: which gloss is shown first where a film has both.
- A new learnsub is always glossed in mainland wording. A Taiwan reader pays for that, then pays again to add Taiwan's.

## Goals

1. A viewer says once, on the profile page, that they read Chinese in Taiwan's wording, or that they don't. It is kept
   in the browser with their other language choices, and rarely touched.
2. The choice reaches what is made for them, not only what is shown: a new learnsub's gloss, and the gloss the player
   offers to add, are in their wording (decided with the owner: "2").
3. What the site already does for a `zh-TW` browser becomes visible, and can be turned off.

## Not goals

- No new catalogue message and no reworded one. The option is named by the browser (`Intl`), as the two Chinese
  options are.
- No second region, and no region for any other language; the code names no region, it reads the registry's
  `regions`.
- No change to prices, to the pipeline's prompts, or to what an existing learnsub holds.
- The archive's "Translated into" filter and its "can add" links stay by language: a film with either Chinese gloss
  has Chinese.

## Anti-goals

- A hidden state: a wording in force that the profile page doesn't show.
- A viewer charged for a gloss in a wording other than the one the form named.

## Constraints

- `CLAUDE.md`: real money (never charge without what the person was shown); 77 catalogues, prefer no text.
- Preferences live in `localStorage`; a browser with none of the new key behaves as today.
- The server already stores, dispatches and checks a gloss's region for an *added* gloss (`jobs.addTranslation`,
  `dispatch`, `publishTranslation`), and the pipeline reads `targetRegion` for every kind of job
  (`learnsubs/job.py` `target_region`, `add_translations`). Only `jobs.create` doesn't take it.

## Approaches

**Where the viewer chooses.**

- *A third option in the profile's native-language list* (chosen): beside 简体中文 "Simplified Chinese" and 繁體中文
  "Traditional Chinese", 中文（繁體，台灣） "Chinese (Traditional, Taiwan)". One control, where the script is already
  chosen, named by the browser in every site language.
- *A separate switch on the profile page.* The only browser-given label for it is the region's name, "Taiwan": a bare
  checkbox saying "Taiwan" explains nothing without a new sentence.
- *A switch in the player*, like the script's. The owner asked for something rarely changed, in the browser's
  preferences; and it would decide what is made on the Get form, far from the player.

**How far it reaches** (decided with the owner).

- *Display only.* No server change, but the double payment stays.
- *Also what is made* (chosen): the Get form asks for the gloss in the reader's wording.

## The design

### The preference

`web/src/lib/native-language.svelte.ts`, beside the native and learning languages. `localStorage` key
`native-region`, three states:

| Kept | Means |
|---|---|
| a region code (`TW`) | the viewer chose that region's wording |
| `none` | the viewer chose their language without a region |
| nothing | follow the browser, as today |

Anything else kept there reads as nothing.

`readerRegion()` (today: the browser's tag only) becomes: the region chosen; none if `none` was chosen; else the
browser tag's, as today. Whichever it is, it counts only when it is a region of the native language (`isRegion`) **and**
the viewer reads the region's script (`regions[region].script === readerScript()`): a Taiwan reader who switches to
simplified characters reads the mainland gloss, which is the one written in them. So the wording in force is always the
one the profile's list shows selected.

### The profile's list

`nativeOptions()` gives, for a language with a catalogue per script and `regions` (Chinese), one more option per
region after its script options: value and tag `zh-Hant-TW` (the region's script, then the region), named as the
others are (its own name and the site-language name, from `Intl` for that tag: 中文（繁體，台灣）, "Chinese (Traditional,
Taiwan)"). The three Chinese options stay together wherever the list puts Chinese.

As built: the name is `Intl`'s for the tag `zh-Hant-TW`, "Chinese (Traditional, Taiwan)", the same form in every site
language; building "Traditional Chinese (Taiwan)" from parts would need a bracket pattern per language.

- `nativeOption()`, the option shown selected: the region's option when `readerRegion()` gives one, else the script's.
  A `zh-TW` browser that has chosen nothing therefore shows 中文（繁體，台灣） selected, which is what the site already
  does for it.
- `chooseNative(option)`: a region's option sets the language, the script and the region. A script option of a
  language that has regions sets the language, the script and `none`. Any other language's option leaves the region
  alone.
- "Use your browser's language preference instead" (`resetNativeLanguage`) forgets the region with the script.
- `nativeChosen()` counts a chosen region as a choice, so that link is offered.

The player's script switch on a film in another language still sets the reader's script only. A Taiwan reader who
presses it to simplified is then shown 简体中文 on the profile page and reads mainland wording, by the rule above;
pressing it back restores Taiwan's. `readerRegion()` therefore now changes when the reader's script does, and what
reads it follows at once: on a film that has both Chinese glosses, the press also changes which gloss is shown, on the
player, the watch page and the job page. The translation is chosen again by the same rule as when the film opened
(the viewer's kept preference for subtitles or gloss stands; a translation picked by hand in another language for
this viewing does not). On any other film the press changes nothing but the script, as today.

### What reads it

1. **Shown first** (unchanged code): `defaultTranslation` and `upperTranslation` already take `readerRegion()` in the
   player, the watch page, the job page and a watching session's next film.
2. **Offered in the player** (`web/src/routes/watch/+page.svelte`): when a film has no translation in the viewer's
   language at all (`offeredUnasked`, unchanged), the gloss offered unasked is the one in the reader's region
   (`translationTag(native, readerRegion())`, "Add a gloss in Chinese (Taiwan)") where the list has it, else the
   language's. A film that already has the other wording is not nagged about, as today; the reader's is at the top of
   the list.
3. **Made on the Get form** (`web/src/routes/get/+page.svelte`): the job is created with `targetRegion: readerRegion()`
   beside `target`, for a new film and for a new version in a family alike. The form's sentence about the gloss
   (`make.get.glossExplain`: "Since no {language} subtitles were provided, we'll generate a gloss … in {link}.") names
   the gloss with its region in `{link}` alone (`languageName(native, region)`, "Chinese (Taiwan)"); `{language}` stays
   the language, since subtitles have no region. An argument's value, the message unchanged. The region is read once
   when Make is pressed, with the language, so what is sent is what the sentence said. The form sends only a region
   that `isRegion(target, region)` holds for, so the server's refusal below cannot come after a card top-up.

   Every new job makes a gloss in the viewer's language, also when they supply subtitles in it (the pipeline's `run`
   wants both; the estimate counts both), and the form shows no gloss row then. That gloss is in the reader's region
   too: it is their language's gloss, made and priced as today, and named nowhere on the form today either.

### The server

`jobs.create` (`web/convex/jobs.ts`) takes `targetRegion: v.optional(v.string())`, refuses one that is not a region of
`target` (`isRegion`; the existing `make.reloadLanguage`), and stores it on the job. Nothing else changes: `dispatch`
already sends a job's `targetRegion`, `publishTranslation` already requires a gloss's region to equal the job's and
subtitles to have none, and the price doesn't depend on wording. The comments there that say only an added gloss has a
region are corrected.

### What follows from it

- A film can have Taiwan's as its only Chinese gloss. A mainland reader is shown it, in simplified characters by its
  rendering, with Taiwan's words; the mainland gloss is in the add-a-gloss list for them, named "Chinese". This is the
  mirror of what a Taiwan reader meets today.
- Free generations, the day's allowance and the estimate are untouched.

## Errors

A region the target doesn't have is refused by `jobs.create` before anything is charged or uploaded, and by the
pipeline (`target_region`) as now. A stale tab that sends none makes the mainland gloss, as today.

## Testing

- `native-language.spec.ts`: `readerRegion()` for each state of the key under a `zh-TW`, a `zh-CN` and an `en-US`
  browser; the region dropped while the reader's script is simplified and back when traditional; junk reads as nothing;
  `nativeOptions()` holds the three Chinese options together, the third named by `Intl`; `nativeOption()` for each
  state; `chooseNative` of each option sets what the design says; `resetNativeLanguage` forgets the region; another
  language's option leaves it.
- Convex (`jobs` tests): `create` stores a valid region, refuses `targetRegion: 'TW'` with `target: 'en'` and an
  unknown region with `target: 'zh'`; a gloss event with the job's region publishes and one without it is refused, for
  a new job as for an added one.
- Pipeline (offline): a new job (`kind: entry`) with `targetRegion: "TW"` asks for the gloss in Taiwan's wording and
  reports its region, from cached requests where the corpus has them; else `target_region` on a new job's dict.
- The player: a Taiwan reader on a film with both Chinese glosses is shown Taiwan's; pressing the script switch to
  simplified shows the mainland one, and back, Taiwan's (`taiwan-gloss.spec`); the kept subtitles-or-gloss preference
  survives the press.
- e2e: on the Get form as a Taiwan reader, the gloss sentence names "Chinese (Taiwan)" and `jobs:create` is called
  with `targetRegion: 'TW'`; as a `zh-TW` browser that chose 繁體中文, no region is sent; `traditional-site.spec`'s
  profile tests gain the third option and its selection for a `zh-TW` browser; the player offers "Add a gloss in
  Chinese (Taiwan)" unasked to a Taiwan reader on a film with nothing in Chinese (`taiwan-gloss.spec`).
- Screenshots of the profile list as `zh-TW`, `zh-CN` and `en-US`.

## Order of work

The preference and the profile list; then the player's offer; then the server's argument with the Get form. The first
two ship without the server change.

## Shipping

This changes a Convex function, so it deploys with the `web` target. The pipeline needs no deploy.

## Left to the builder

- Where the three-state value is parsed and whether `readerRegion` keeps its `string | undefined` shape.
- How the Get form reads the region at Make (with `target`, in the same statement).
- The exact e2e fixtures.
