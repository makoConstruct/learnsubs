# Chinese on the site: names, choices and the Get form

Design, 2026-11-25, approved by the owner the same day with the two-form name and the Chinese-first list. Follows the review of the site as a Mandarin-native viewer learning Cantonese (walked locally as
a `zh-CN` browser; screenshots in `work/site-ontology-review/shots`). It amends "The reader's script" in
`2026-11-23-chinese-varieties-design.md`: one script preference becomes two.

## What this is for

Once a Cantonese learnsub exists, the player serves a Mandarin-native learner well. Getting there does not:

- "Chinese" (中文) names three things: Mandarin as a spoken language, standard written Chinese as a translation, and,
  to a Chinese reader, the family that includes Cantonese. The site never says which.
- A film file whose audio is tagged only "Chinese" opens the Get form as Mandarin, even for a viewer whose profile says
  they are learning Cantonese. Nothing warns them, and the job costs money.
- The Get form lists subtitle tracks by their raw tag (`chi`), so written Chinese can be picked as "Cantonese
  subtitles" without a sign that it is not what is spoken.
- A file with a Cantonese and a Mandarin audio track is judged a dub until the film is identified, so real Cantonese
  subtitles get a warning that they are probably a translation.
- A film whose translation is its own Chinese subtitles cannot have a literal Chinese gloss added: the list hides it,
  though the server allows it.
- One switch sets the script of everything Chinese: pressing 繁体 "Traditional" in the player, to read Cantonese as
  Hong Kong writes it, turns the whole site and the translation traditional too.
- The language lists are long, in English order, with English names first on a Chinese page.

## Goals

1. A viewer sees "Mandarin" and "Cantonese" wherever a spoken language is named, in their own language.
2. The Get form's opening choices lead a Cantonese learner to a Cantonese learnsub, and say when the audio doesn't tell
   Mandarin from Cantonese.
3. A subtitle or audio track is named by what it is, not by its tag.
4. A viewer can read the spoken Chinese or Cantonese line in one script and everything in their own language in
   another.
5. A viewer finds their own languages at the top of every long language list.

## Not goals

- No new catalogue message and no reworded one. Every change below uses names from Unicode's data, the browser's names,
  or a message that exists. The two places where a new sentence would help are listed under "Needs the owner's word".
- No change to the pipeline, to layers, to Convex functions or to anything that holds money.
- No change to which languages are spoken languages, or to how a film is identified.

## Anti-goals

- A default that silently makes the wrong learnsub for someone else. Part 1's new default for Cantonese learners is
  wrong for a Cantonese learner who brings a Mandarin film, so it comes with a visible caution (part 1).
- Translated text replaced by English text for any reader.
- Blocking a choice because the site's reading of a subtitle text might be wrong. Tracks are labelled, never disabled,
  by what their text was read as.

## Constraints

- `CLAUDE.md`: 77 catalogues; a new or reworded message needs the owner's yes with its exact English; prefer no text.
- Language names are written by Claude or taken from vetted data, never from a translation service or another model.
- Viewer preferences live in this browser's `localStorage`; a value kept today must keep its meaning.
- `web/src/lib/languages.ts` is imported by Convex, which has no catalogues and names languages in English.

## Approaches

**Naming Mandarin** (decided with the owner: the word is "Mandarin" in English, shipped in every language at once).

- *A new catalogue message, translated 77 times by Claude.* Fits the catalogue rules, but hand-translating a language
  name is what the site avoids everywhere else, and Claude's command of several of the 77 is weak.
- *A new message in English only, translated in a later batch.* Normal for a new feature; here it would swap 中文 for
  the English word "Mandarin" for Chinese readers, a regression for the viewer this work is for.
- *A table of names taken from Unicode's CLDR* (chosen). CLDR is where the browser's language names come from, and it
  has a menu name for Mandarin (`zh-alt-menu`), reviewed per language, in 75 of the site's 77 languages (checked
  2026-11-25; Arabic and traditional Chinese lack one). The browser's `Intl.DisplayNames` does not expose it, so the
  names are copied into a small data file. No catalogue message; Claude writes only the two gaps and reads every name.

**The Cantonese learner's file tagged "Chinese"** (decided: a learner of Cantonese gets Cantonese; anyone else keeps
Mandarin).

- *Leave it unset for everyone and make them choose.* Never wrong, but one more click on every Mandarin film.
- *Guess from the learner's profile, and say the audio doesn't tell* (chosen). The guess is visible because the list
  now says "Mandarin" or "Cantonese", and an existing caution says the audio doesn't say.

**Two scripts** (decided: Cantonese can be drawn in traditional while the translation and glosses stay simplified).

- *Two switches in the player.* Both would carry the same browser-given label ("Traditional"), with nothing to tell
  them apart without new text.
- *One switch in the player for the spoken line; the reader's own script on the profile page* (chosen). A Chinese
  reader already chooses 简体中文 or 繁體中文 as their native language there.

## The design

### 1. A file whose audio says only "Chinese"

`web/src/lib/render/track-choice.ts`, `chooseTracks`.

An audio track "says only Chinese" when `audioIn` reads it as `zh` and neither its tag (`cmn`) nor its title
(`namedVariety`) names Mandarin: `reportedAudioLanguage(track) === 'zh'`.

A *Chinese variety* here is a spoken language whose record is Chinese (`isChinese`) other than Mandarin (`zh`):
Cantonese today, and any added later, with no change to this rule.

When the viewer has not given the spoken language, no track is tagged or titled as the variety (today's rules take
such a track first, for a series or a learner), and some track says only Chinese, that track can be claimed:

- by a series whose languages include a variety and not `zh`: the spoken language is that variety (the series' first),
  rule `series`. A series with `zh` reads the track as `zh` as today;
- else by a viewer learning a variety (`input.learning`): that variety, rule `chinese-learning`. This holds whether
  or not another track is titled Mandarin: beside a track titled 国语 "Mandarin", an untitled Chinese track is more
  likely the other variety than a second Mandarin one (the caution below is shown);
- anyone else: today's result (`zh`, by today's rule).

So `defaultSpoken` needs the tracks, not bare codes. The audio track chosen for `yue` is the first that says only
Chinese, since none is tagged `yue`: `chooseTracks`' audio rule must treat a says-only-Chinese track as in the chosen
language when that language is Chinese (`isChinese`), after any track that names the variety. The Get page's own handlers that
compare a track's language with the chosen one (`followLanguage`, `followTrack`, around
`web/src/routes/get/+page.svelte:410-425`) need the same reading, so that choosing Cantonese by hand on such a file
keeps the track, and choosing the track keeps Cantonese.

The form shows the existing caution `make.get.languageUnknown` ("The audio doesn't say which language is spoken. Choose
it.") under the spoken-language list, as it does today when nothing is chosen, also while the chosen audio track says
only Chinese, the viewer has not yet touched the list, and no series decided the language (a series says what the
audio doesn't). Touching the list, or choosing a track that names its variety, removes it. This holds for the Mandarin
default too: an English viewer with a Hong Kong film is told the same.

While the chosen audio track says only Chinese, the spoken-language list puts the Chinese spoken languages first
(Mandarin, Cantonese, and any added later), then a separator, then the others (part 5's ordering). Every spoken
language stays in the list, so a wrongly tagged file can still be corrected.

A file the archive already knows overrides the guess: where the chosen track belongs to an existing entry in another
Chinese language that the track fits, the form takes that entry's language (found in the whole-branch review: a
Cantonese learner's file known as a Mandarin learnsub showed "Cantonese" beside the Mandarin entry).

The debugger's notes (`considered`) say `says only Chinese` for such a track.

### 2. Tracks named by what they are

`web/src/routes/get/+page.svelte`. The messages `make.get.track` and `make.get.audioTrack` keep their words and
arguments; `{language}` is given a name where it is given a raw tag today.

- Subtitle track: `languageName(trackLanguage(choice))`, the choice being the track with its text traits
  (`textChoices`), so a `chi` track whose text was read as written Cantonese is "Cantonese" and one read as written
  Chinese is "Chinese". Before the texts are read, the tag's and name's language.
- Audio track: `yue` → Cantonese; `cmn` by `reportedAudioLanguage` → the spoken name of `zh` (part 6, "Mandarin");
  says only Chinese → `languageName('zh')`, "Chinese", which is all the file says; untagged → the existing "Unknown
  language".
- A tag the registry doesn't know keeps `languageName`'s own fallback (the browser's name, else the code).

A track's own name or title is left out of its label when it is only the language's name over again ("English" on
an English track, 粤语 "Cantonese" on a Cantonese one): the label already says it. A name that says more ("English
(SDH)", 繁体 "Traditional") stays.

Nothing is disabled that isn't today. Under "Cantonese subtitles", a written-Chinese track now reads "#3 · Chinese ·
繁体", and the default stays "None: transcribe the audio" with the existing `noSpokenTrack` caution.

### 3. Chinese and Cantonese audio together are not a dub

`likelyDub` in `track-choice.ts`. Its last resort, with no stated languages and no native titles, counts the file's
audio languages and calls any language a dub when there is more than one. Chinese and Cantonese count as one there, as
they already do for native titles: a file with Cantonese and Mandarin audio and nothing else is not judged a dub. A
file that also has, say, English audio still is, as any multi-language file is today.

Left alone: holding the judgement until the film is identified. The form already re-chooses the subtitles when the
identity arrives and the viewer hasn't chosen (`get/+page.svelte:405`).

### 4. A gloss beside subtitles in the same language

`glossLanguages` in `web/src/lib/learnsub/gloss-languages.ts` leaves out a language only when the source already has a
*gloss* in it (same language, same region), not when it has subtitles in it. `present` gains `kind`; the caller
(`watch/+page.svelte:234`) already passes translations that have one. `offeredUnasked` is unchanged: a viewer whose
language the film already has subtitles in is not prompted, they find it in the list. The server already allows it
(`refuseAddition`, `convex/jobs.ts`).

The Get form is unchanged: it offers a gloss at creation only when no subtitles in the viewer's language were given.
The Mandarin-native learner adds the literal gloss afterwards, from the player.

### 5. Long lists

No list loses a language. Each puts the viewer's own first, then a separator (`<hr>` inside `<select>`: Chrome 119,
Firefox 122, Safari 17; an older browser shows no line), then the rest in the site language's order.

| List | First | Then |
|---|---|---|
| Profile, native language | the browser's languages, in its order | all, by name in the site's language |
| Profile, learning | the spoken languages | the others (the `notYet` sentence still answers them) |
| "Translated into": archive filter, Get form, add a gloss | native language, then the browser's others | the rest |

A language in the first group is not repeated in the second. A first group that would be the whole list, or empty,
gets no separator.

Profile labels become "name in the site's language · own name" (today "English name · own name", in English order),
one name where the two are equal. A Chinese reader sees "粤语 · 廣東話" (both "Cantonese": the site's word, then
Cantonese's own), which also puts the two names the review found side by side. The home strip keeps each language in
its own name; its tooltip gives the site-language name where it gives the English one today.

Not changed: the words of the Get page's drop-zone sentence, which still lists all twenty spoken languages (shortening
it is a reword). Its list does name Mandarin, as every list of spoken languages does (part 6).

### 6. "Mandarin"

**Two forms.** Long, "Chinese (Mandarin)", where the name stands alone as a choice or a label; short, "Mandarin",
inside a sentence or a joined list (the owner's word, 2026-11-25). The long form also sorts beside "Chinese", where
someone looking for Chinese looks.

**The table.** `web/src/lib/spoken-names.json`: for `zh`, its `long` and `short` name as a spoken language in each
language the site is shown in, keyed by catalogue code (every file in `i18n/messages/`: `de`, `zh`, `zh-Hant`, `yue`, `sr`, …), plus `en`
and `sr-Latn`. The site's display tags carry more (`zh-Hans`, `yue-Hant`); the lookup below resolves them. A sibling
note or key records the CLDR release it was taken from.

- English: long "Chinese (Mandarin)", short "Mandarin".
- Long, from CLDR `zh-alt-menu` for each language. A comma form ("Chinese, Mandarin", about half) is written with the
  language's parentheses instead, "Chinese (Mandarin)": the site joins names into lists, and a comma inside a name
  reads as two languages. A parenthesised or phrase form is kept as CLDR has it (German "Chinesisch (Mandarin)", French
  "chinois mandarin", Russian "севернокитайский" "Northern Chinese"). Where CLDR gives the word for Mandarin alone
  (Dutch "Mandarijn"), the long form is that language's name for Chinese with the word in parentheses.
- Short: the word for Mandarin alone, only where CLDR's own name holds it as a separable word (after the comma, in
  the parentheses, or the whole name), and for Spanish, French and Galician the phrase's own noun ("chino mandarín"
  → "mandarín"), which is ordinary usage in each. Anywhere else the short form is the long one: Claude derives no word of its own
  (the 2026-10 catalogues had invented Albanian and Irish words).
- Arabic and traditional Chinese are written by Claude (traditional Chinese short 普通話 "Putonghua", as CLDR's
  Cantonese data has it). Serbian in Latin script comes from CLDR's `sr-Latn`.
- Claude reads all 77 against the site's use: the same grammatical form as the language's other names, capitalised as
  they are, fitting a list. The build hands the owner the whole table with an English gloss of each name, and says
  where Claude's command of a language is weak.

**The function.** In `languages.ts`: `spokenName(code, form = 'long')` gives the table's name for `code` in the
site's language (full tag, then its catalogue code, then its primary subtag, then English), and `languageName(code)`
for a language with no entry. `languageList` of spoken languages uses the short form. The profile's and home strip's "own name" of `zh` as a
spoken language is the table's `zh` entry.

**Where.** `spokenName` wherever the language named is what a film's speech is in: a job's or entry's `lang`, a member
of `SPOKEN` offered as a spoken or learning language, a list of the spoken languages.

- Long: the lists a spoken language is chosen from: the Get form's spoken-language list, the archive's spoken filter,
  the profile's learning list.
- Short: the Get form's "{language} subtitles" row label and found-entry line; the drop zone's and the series form's
  lists; the `notYet` sentence; the better-version notice; `LanguageName.svelte`, which draws the archive's column and
  the title and entry pages' spoken language (its "{language} (dub)" form would nest parentheses, and its plain and
  bold forms match it, so a column reads one way); the job page; the home strip, where each name is a small button in
  a row of twenty.

`languageName` stays wherever the language is what text is written in: a translation's or gloss's language, a subtitle
track's, the viewer's native language, "Gloss Chinese into Chinese?" (`SameLanguage`), and Convex's notifications of a
gloss's language. The builder classifies each of the about 45 call sites (`languageName`, `languageList`,
`languageNames`) by this rule; one that names a `lang` in an error message's `{language}` (`web/src/lib/errors.ts`)
follows what the error is about.

### 7. Two scripts

**Preferences.**

- `chineseScript` (kept): the script the viewer reads their own language in. It chooses the site's catalogue for a
  Chinese reader, and the rendering of every Chinese translation line and word gloss.
- `spokenChineseScript` (new, `picked.svelte.ts`, same shape and storage as `chineseScript`): the script a film's
  spoken Chinese or Cantonese line is drawn in. Unset, it follows `readerScript()`, so nothing changes for anyone
  until they press the switch, and a viewer of neither language who chose a script before keeps it for spoken lines.

`native-language.svelte.ts` gives the two reading lists: for spoken words, Latin as today then the spoken script; for
translation words and glosses, `scriptsRead()` as today.

**Drawing.** `inScript(units, scripts)` in `render/learnsub.ts` takes the two lists: a spoken word's surface from the
spoken list, its gloss and every translation word from the reader's. Every caller passes both: the player
(`Player.svelte:157-183`, and `sideScript` for each side's tag and font), the saved subtitles (`render/build.ts`), the
job page's export. A watching-together host still sends every rendering; each viewer reads in their own two.

**The player's switch** (`HanScript.svelte`, `Player.svelte:687`).

- On a film in Chinese or Cantonese, the switch is the spoken line's: shown while the spoken line is shown and has a
  rendering in the other script; it is drawn from the spoken line's script alone and sets `spokenChineseScript`.
  Translations and the site do not move.
- On any other film, it is the reader's, as today: shown when a Chinese translation on screen has another rendering,
  drawn from those lines, and sets `chineseScript`.

**The reader's script on the profile page.** A Chinese reader has it already: the native-language list offers 简体中文
and 繁體中文. A Cantonese reader has one catalogue and no such pair, so the profile shows them the script switch
(labelled by the browser, as in the player) under the native-language list, where a Serbian reader's Latin switch is
today; it sets `chineseScript`. "Follow the browser again" forgets `chineseScript` as today and leaves
`spokenChineseScript` alone.

**For the Mandarin-native learner:** a Cantonese film opens with everything simplified, as today. Pressing 繁体 in
the player turns the Cantonese line traditional; the Chinese translation, the Chinese word glosses and the site stay
simplified.

## Errors

None new. A missing table entry falls back to English, then to `languageName`. An unknown value kept in
`spokenChineseScript` reads as unset, as `chineseScript`'s does.

## Testing

- `track-choice.spec.ts`: a says-only-Chinese track with learning `yue`, `zh`, another language and none; with a
  series in `yue`, in `zh` and in both; with a made-up second variety in the spoken list (the rule names no language); beside a track titled 国语 "Mandarin" (a Cantonese learner gets Cantonese on
  the untitled track, in either order; anyone else Mandarin) and beside one titled 粤语 "Cantonese" (the titled track
  is Cantonese for a learner, as today); the audio track chosen for `yue`; `likelyDub` for Cantonese + Mandarin audio, and for those plus English.
- `gloss-languages.spec.ts`: subtitles in a language no longer hide its gloss; a gloss does; regions as before.
- `languages` spec: `spokenName('zh')` per display tag with each fallback; every other spoken language equals
  `languageName`; the table has a long and a short entry for every catalogue file, `en` and `sr-Latn`, and no name
  holds a comma.
- `learnsub`/`han` specs: `inScript` with different spoken and reader lists (traditional spoken words over simplified
  glosses and translation words, and the reverse); equal lists give today's output.
- e2e `han-script.spec`: on a Chinese film the switch changes the spoken line only (`<html lang>` and the translation
  unchanged); on a non-Chinese film with a Chinese translation it behaves as today.
- Screenshots as a `zh-CN` and an `en-US` browser: the Get form on the two stand-in files in
  `work/site-ontology-review`, the profile page's two lists, the archive filter, the player before and after the
  switch.
- `npm run check`, `npm test`.

## Order of work

Each part ships alone. 3 and 4 are one-function changes. 6 before 1, 2 and 5, which name languages with it. 7 last:
it touches the player and the saved subtitles.

## Needs the owner's word

Not built unless asked; each is a new translatable message.

- A caution when the subtitles chosen as the spoken text were read as the other written language (written Chinese
  under Cantonese speech). Part 2 only labels them.
- The drop zone's sentence, which names all twenty spoken languages.

## Left out, and why

- Taiwan wording follows the browser's language only; there is still no control for it.
- Letting an identified film's stated language (Wikidata: Cantonese) choose the spoken language for every viewer. The
  form chooses the language before the film is identified and would have to re-choose it; worth its own change.
- Cantonese's own name differs by browser (廣東話 in Chromium, 粵語 where the browser has Cantonese data).
- `languagesAgree` (`web/src/lib/media/compatibility.ts`) accepts audio reported as plain Chinese against Cantonese by
  the literal `yue`. Convex uses it and it behaves the same today; whoever adds a spoken Chinese language adds it there.
- On the Found view, cancelling a new version after choosing another language by hand can again show that language
  beside the entry; choosing a language by hand there did so before this work, and nothing wrong is sent.
- The player's add-subtitles list still labels tracks by their raw tag; part 2 covers the Get page only.

## Left to the builder

- The exact shape of `inScript`'s two-list argument and of `spoken-names.json`.
- How the Get page tracks "the viewer has not touched the spoken-language list".
- Whether the list-ordering in part 5 is one shared helper.
- Updating `docs/language-support.md` and the "reader's script" comments that describe one preference.
