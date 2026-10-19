# Wikidata regression corpus

`coverage-cases.json` contains the 18 Japanese, Chinese and French screen works and 49 title variants from the research
summarized in [wikidata-lookup-findings.md](../../../../../docs/wikidata-lookup-findings.md).
`collisions.json` preserves the original collision searches and URLs for reference.

`entities.json` is a read-only Wikidata snapshot recorded on 2026-10-19 using
`node --import tsx scripts/metadata-smoke.ts --record` from `web/`. It includes 26 target/collision entities and their
supporting types, languages, countries, genres and creators (189 entities total). Only consumed claims and the corpus
languages are retained to keep the fixture reviewable. Wikidata structured data is CC0.

`benchmark.spec.ts` normalizes these entities offline and ranks each title variant with the recorded year against the
hydrated target pool. It currently makes 41 suggestions from 49 variants, all correct; the remainder require explicit
selection. This is a ranking/classification check, not a measurement of live search recall or a guarantee for arbitrary
media. Collision tests keep ERASED, The Returned and Three-Body adaptations separate until evidence distinguishes them.

The optional live smoke script verifies classification of all 26 targets, native-title search for Spirited Away, and its
runtime-supported suggestion. Ordinary unit and browser tests do not contact Wikidata.
