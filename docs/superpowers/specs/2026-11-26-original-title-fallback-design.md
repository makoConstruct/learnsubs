# Original title when Wikidata names none

## Why

`/library/m578gkey883t12p7q9bsygys4n8jwk3n` (Wikidata Q136691804, a Hong Kong Cantonese film) shows "Another World"
and nothing beside it, though Wikidata has its `zh` label 世外. A title is the work's original only when it is marked
`native`, and wikidata.ts marks one only from P1476 (title) or, failing that, a label in a P364 (original language)
language. This item has neither, so `displayTitles` falls back to the viewer's language, and the work's saved title
(`works.title`, copied to its entries) is the English label.

## Goal

When provider metadata marks no title native, the label in the spoken language of the recording it is attached for
becomes the native title. For this film, 世外 becomes the title and "Another World" shows beside it for an English
viewer; Cantonese counts as its original language.

Non-goals: country of origin (P495) as a signal; changing works whose metadata already marks a native title; changing
the cached provider data (`metadataEntities`), which stays as Wikidata gives it.

Accepted risk (chosen 2026-11-26): if the first recording linked to such a work is a dub, the dub's language is marked
the original.

## Approaches

1. **The spoken language of the recording** (chosen): known wherever metadata is attached; decides this film.
2. Country of origin's official language: not fooled by dubs, but Hong Kong lists Chinese and English, so it can't
   decide this film.
3. Display-only fallback: leaves the saved title, search and entries in English, and many call sites to change.

## Design

- **A pure function** in `src/lib/library/metadata.ts`, roughly `withSpokenOriginal(metadata, spoken)`: unchanged if
  any title is native or `spoken` is missing; otherwise the label whose language is `spoken` (by `normalizeLanguage`)
  is marked `native: true`. For a Chinese variety (`isChinese`: `yue`, `cmn`, …) with no label of its own, a `zh` label
  counts, an exact `zh` before a regional `zh-*`. No match leaves it unchanged. Labels with no language (`mul`) never
  count.
- **Where it's applied:** `resolveIdentity` (convex/identity.ts) takes the recording's spoken language and applies the
  function to the provider metadata before the title, search text and snapshot are worked out. Callers pass it: the job
  path (`jobs.ts`, `a.lang`) and admin `applyIdentity` (`entry.lang`, also when enriching). `confirm` (unverified, no
  metadata) needs none. A work reused by a later recording keeps its snapshot as it is.
- **Works already linked:** the library pass (`syncGroup` → `buildRow` in convex/library.ts) applies the function to a
  root work with the language of its first entry by number (for a series, its earliest episode entry), saves the
  metadata and title, and refreshes its entries' copies as it already does. `LIBRARY_VERSION` goes to 2, so the release
  runs the pass over every work (`releaseRebuild`); nothing is run by hand. Changed 2026-11-26 from a hand-run one-off
  mutation while planning, since the pass already exists and runs on release.
- **Enriching again:** an admin enrich saves the provider's metadata as given and the relink's library pass marks the
  original from the work's earliest entry, whichever entry it was enriched through (a dub's, say). An original taken from
  a dub is corrected by moving the dub away and enriching again.
- **Chinese and Cantonese count together as originals** (`isOriginalLanguage`, used by `LanguageName` and
  `originalFirst`), as `likelyDub` already counted them: a Hong Kong film's Chinese title is tagged `zh`, and its
  Cantonese recording would otherwise be labelled a dub. This also fixes films whose P1476 title is `zh-hant`.
- **Tests:** vitest for the function (exact match, Cantonese → `zh`, already native, no match, `mul`) and a convex
  test that a job for a Cantonese recording of a work like this one saves 世外 as its title.

## Left to the builder

Names.
