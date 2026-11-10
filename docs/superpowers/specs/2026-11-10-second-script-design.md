# A language's second script: design

2026-11-10. Decided with the user in conversation; the four numbered decisions at the end are theirs.
Built the same day (plan: `docs/superpowers/plans/2026-11-10-second-script.md`); DESIGN.md, "Languages", says how it works now.

## What this is for

Some languages are written every day in two scripts, and text in one of them converts exactly, letter for letter, into
the other. Serbian is the case in hand: Cyrillic converts exactly to Latin, and Latin is the more common script for
general and web use (DESIGN.md, "Serbian is written in Latin script"). The other direction is not exact (lj, nj and dž
are one letter or two), so the stored text is the Cyrillic.

The pipeline makes the second script by machine when a translation is generated and stores both. The viewer chooses
which they read, with one switch and one piece of text that serves every such language.

Success is: a Serbian viewer reads the site and their translations in Latin by default, can switch both to Cyrillic,
and nothing about matching, scoring or cost differs between the two.

## Scope

In:

- a table in the language registry saying which languages have a second script and how it is made;
- the converter, in Python and TypeScript, held to one shared fixture;
- a second rendering stored in a translation layer (format 5, optional field);
- the viewer's preference, a switch in the player and on `/you`, and the site's own text following it.

Out:

- Chinese. Traditional to simplified is not latinisation and not exact (DESIGN.md); it stays undecided.
- Romanising a language that has one script (a Hindi gloss shown in Latin letters). That is a reading aid, and lossy.
- The existing reading-aid labels (Romaji, Romanization, Transliteration, Roman Urdu), which stay as they are: they
  add a line under the spoken text, and this switch replaces the script of the translation.
- Rewriting stored layers. Translations made before this have one rendering and keep it.

## The registry

`learnsubs/langs/languages.json`, read by the pipeline and the site:

- A language with a second script says so in its entry: `"second": {"script": "Latn", "by": "sr-Cyrl-Latn"}`. Its
  `script` stays the stored one (`Cyrl`). Serbian is the only entry at first.
- A top-level `conversions` table holds each converter's data. `sr-Cyrl-Latn` is the 30 lower-case letters of the
  Serbian Cyrillic alphabet and what each becomes: а б в г д ђ е ж з и ј к л љ м н њ о п р с т ћ у ф х ц ч џ ш
  to a b v g d đ e ž z i j k l lj m n nj o p r s t ć u f h c č dž š.

## The converter

One rule, the same in both languages:

- A lower-case letter in the table becomes its entry. A letter not in the table, and everything that is not a letter,
  stays as it is. Latin text therefore passes through unchanged.
- A capital letter becomes its entry's capital form. Where the entry is two letters (Љ, Њ, Џ), it is all capitals
  (LJ) when the letter beside it is a capital, and otherwise only the first is (Lj). The letter beside it is the
  character right after it if that is a letter, and if not, the character right before it. So Љубав gives Ljubav,
  ЉУБАВ gives LJUBAV, and Љ alone gives Lj.
- The converter returns the converted text and, for each position in the original (counted in Unicode code points, as
  layers count), its position in the converted text, with one more entry for the end. A span `[a, b)` of the original
  is `[at[a], at[b])` of the converted.

Python: `learnsubs/langs/scripts.py`, `convert(by, text) -> (text, at)`, and `langs.second(code)` for a language's
`second` entry or None. TypeScript: `web/src/lib/scripts.ts`, the same function. Both are tested against one fixture,
`tests/scripts.json` (lines, their conversions and position lists, with the capital cases and mixed Latin and
Cyrillic), which is added to both targets' path filters as `tests/events.json` is.

## The layer

A translation layer keeps `texts` and each unit's `tr` in the stored script, as now. It gains one optional field:

```json
"scripts": { "Latn": { "texts": ["..."], "tr": [[[0, [0, 6]], [0, [7, 9]]], "..."] } }
```

- `texts`: every line converted, the same number of lines.
- `tr`: for each unit, in order, its `tr` references with the runs remapped. The line numbers are the same.
- Nothing else is repeated: `cues`, the units' times, `src` and `influence` are shared by both renderings.
- The field is present only when the translation's language has a second script and converting changes at least one
  line. Supplied Serbian subtitles already in Latin are stored with one rendering.
- It applies to every translation in such a language, a gloss or supplied subtitles, in a new entry or added to a
  stored source: `layers.translation_layer` adds it, after pairing and scoring, which never see it.

Format 5 stays format 5. Today's readers take only the fields they know from a layer, so a site from before this
change opens a layer with `scripts` and shows its stored script; no release order or archive rewrite is needed.

## In memory, and what draws from it

The assembled learnsub (`Timings`, `web/src/lib/learnsub/v3.ts`) carries the field on a translation unchanged.
`validateV3` accepts it and checks its shape: as many lines as the translation, as many `tr` lists as units, each with
as many references as its unit, and runs inside their line.

The player does not draw from that but from the drawn learnsub that `rebuild` makes of it
(`web/src/lib/render/timings.ts`): units whose words are text. A cowatch host sends that drawn learnsub to its guests,
so the choice of script can't be made when layers are assembled, or every guest would read in the host's script.
Instead:

- `rebuild` gives each translation word its form in every stored rendering beside its stored form: a word's
  `scripts`, `{ "Latn": { surface, core } }`. The two renderings have the same words in the same order, so this is one
  form per word and nothing else changes.
- `parseLearnsub`, which checks a drawn learnsub from a file or a peer, keeps the field and refuses one of the wrong
  shape. A peer from before this change ignores it and shows the stored script.
- One function, `inScript(units, script)`, gives units as they are read in a script: each translation word that has
  that form shows it, and the others are untouched. The player plans its lines from that, for the lower and the upper
  translation, and its `.ass` download is written from the same units, so what is saved is what is on screen.

So each viewer in a cowatch session reads in their own preference, and switching re-plans the lines at once, without
opening the learnsub again. (Corrected 2026-11-10 while planning: the first version chose the script when layers were
assembled, which cowatch guests never do.)

## The preference

- One browser-kept choice, beside the reading-aid switches (`picked.svelte.ts`): Latin script on or off. Untouched, it
  is on.
- Every second script in view is Latin, so one switch serves them all. A language whose second script is not Latin
  would need a switch of its own, and is not designed here.
- The switch is shown in the player's row of reading switches when the translation on screen has a Latin rendering,
  and on `/you` beside the language choice when the viewer's own language has a second script.
- Its text is one new message, **"Latin script"**, a noun like its neighbours. It is written in the `EVERY_CHANGE`
  languages in the same change; the others show English until their next batch.

## The site's own text

The Serbian catalogue stays one file in Cyrillic, checked as now. When the viewer's language has a second script and
the preference is on:

- each message is passed through the converter as the catalogue loads. Message syntax and arguments are ASCII, which
  the converter leaves alone;
- the tag given to `Intl` and to the page's `lang` attribute is `sr-Latn`, so numbers, lists and language names
  follow; the catalogue's code stays `sr`;
- a language's own name, where the site shows one, is converted the same way.

A test converts the whole Serbian catalogue and holds that no Cyrillic letter is left and that every message still
takes its English's arguments.

## Errors

- A converter named in the registry that has no table, or a table entry that is not a single lower-case letter, fails
  the registry's tests, not a job.
- If the conversion's positions can't be applied to a unit (a run past its line's end), the layer is not written and
  the translation fails as any other layer fault does. That would be a bug in the remapping, and the fixture and the
  layer tests are what keep it from happening.
- A layer whose `scripts` field has the wrong shape is refused by `validateV3`, as any malformed layer is.

## Testing

- The shared fixture in both languages.
- `tests/test_layers.py`: a Serbian translation's layer has the Latin rendering, every unit's Latin runs spell the
  conversion of what its Cyrillic runs spell, and a Latin-only Serbian translation has no field. A new shared layer
  fixture under `web/src/lib/render/fixtures/` holds the site to what the pipeline writes.
- The site: `rebuild` and `inScript` on that fixture, each Latin word checked against the site's own converter; a drawn
  learnsub with the field passes `parseLearnsub` and one of the wrong shape doesn't; the player shows the switch only
  when a rendering exists; the catalogue test above.
- One real gloss of a short clip into Serbian on the local backend, opened in the player in both scripts.

## Decisions made by the user, 2026-11-10

1. The preference also switches the site's own Serbian text.
2. Format 5, with the second rendering as an optional field. No rewrite.
3. The text is "Latin script".
4. The existing per-language reading labels are left as they are.
