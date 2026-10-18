# Simple library identity

User-approved replacement for provider metadata: an editable film/TV choice, title, and TV season/episode, populated from filename hints and explicitly confirmed. Unknown season/episode values stay blank. No provider API or year field is required.

## Implementation

- Extend filename parsing to return season and episode hints without guessing a missing season.
- Replace provider resolution with local title suggestions and confirmation. Reuse exact normalized title identities; retain existing work IDs for old entries. TV episodes are distinguished by parent series, season, and episode.
- Replace creation and admin pickers with the same editable confirmation form. Editing any identity field invalidates confirmation.
- Browse by title, film/TV, and learnsub language. Keep series/season/episode navigation and version links; remove provider metadata, attribution, and filters.
- Preserve old database fields as optional compatibility data so schema deployment and existing links remain valid. Retire provider actions and cache usage. Existing unidentified entries can be linked through the console.
- Keep fingerprint checks as the authority for compatibility; local identity only selects candidate entries.
- Update setup documentation and cover parser, identity persistence, legacy records, creation, grouping, and reuse with unit and browser tests. Verify full unit suite, type checks, production build, and affected browser suites before committing.

## Identity rules

Titles are trimmed and whitespace collapsed; lookup uses Unicode normalization and case folding, without removing punctuation or translating names. Ambiguous existing titles require choosing an existing suggestion. Season zero is allowed for specials; episodes start at one. Films reject TV numbering. Confirmation returns a playable work ID and display title; TV display titles include the confirmed series and S/E numbers.

No production data migration or secret changes are necessary for the schema extension. Rich legacy fields are retained only for compatibility and are not displayed or required by the new workflow.

## Completed verification

Implemented the above on `feat/simple-library-identity`. Validation: 222 unit tests, 22 relevant browser tests (identity, creation, browse, audio fingerprinting, selected-media playback), Svelte/service-worker and Convex TypeScript checks, and production build pass. Review found an ambiguity in duplicate legacy titles; the picker now shows their existing edition/entry details and inspection links, with regression tests for selection of the correct identity. No external provider credentials were used.
