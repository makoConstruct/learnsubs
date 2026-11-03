# Library discovery

Status: built. Approved in conversation on 2026-11-02.

## Goal

A learner can answer "I'm learning X and I read Y: what can I watch?" from `/listings`. No title is a dead end, because a gloss
can be added to any source.

## Data

Each `libraryItems` row has `pairs`: for each spoken language, how many films or episodes have it, and how many of those have
each current translation (`subtitles`, `gloss`, `any`). It's per recording because a translation belongs to one: German on an
English dub says nothing about the Japanese. `syncGroup` keeps it current, including after a job publishes and when an operator
removes a translation. `library.rebuild`, in the release's cleanup step, brings existing rows up to date. A row without `pairs`
shows nothing, rather than a wrong "Can be added".

## `/listings`

- **Spoken language** starts from the language being learned. **Translated into** starts from the viewer's own. Both only
  filter, through the URL (`lang`, `tr`). Neither writes to `/you`, because the native language is also the site's language.
- **Already translated** (`translated=1`) hides titles without that translation, for the chosen spoken language if any.
- A column named for the chosen language says `Subtitles`, `Gloss`, both, `Can be added`, `3 of 12` for part of a series, or
  `—` where it's the language spoken. With no spoken filter and several recordings, one part per recording.

Everything stays listed by default: filtering by translation would leave most languages nearly empty. Rows can't sort by "has
my language", as the listing pages through a stored order and that would need an index per language.

## Title pages

Versions are ordered by spoken language, each with its sources (kind and date) and their translations. File names keep their own column, and
are no longer what tells versions apart. Series tables get the same column as the listing, in the viewer's language.

## Home

The newest six entries, in the language being learned if any, under the existing "Added" heading.

## Not in this design

Browsing by language as its own page, personal shelves, sorting by newest on `/listings`, and saying on `/entry` whether a
viewer's different release would work.
