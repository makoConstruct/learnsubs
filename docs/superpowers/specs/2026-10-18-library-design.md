# Metadata-driven learnsubs library

Approved in the planning conversation, followed by an explicit instruction to implement on a new branch.

## Outcome

Identify films and TV/anime episodes during creation using TMDB, allow explicit unresolved entries, and browse the archive by film/series, learnsub language, genre, release year/decade, and country. Group versions beneath canonical films/episodes; series lead to seasons and available episodes. Preserve existing entry URLs and playback.

Keep sampled-byte file recognition as the fast path. Different encodes may reuse learnsubs only for the same cut, checked using stream start/end timestamps and sampled audio content. The approved constant-offset follow-up accepts one unique lag across all windows within ±40 fingerprint steps (~4.95 s), at ~124 ms granularity, and applies its inverse as a file/track playback correction. Speed conversion and edit repair remain excluded. Cowatch byte identity stays unchanged. See `../plans/2026-10-18-subtitle-offsets.md`.

## Metadata

Use a provider adapter and backend API token. Confirm film/episode identity in creation; filename guessing is a suggestion. Cache canonical titles, aliases, description, artwork, dates, genres, countries, and episode hierarchy. Provider failures allow explicit unresolved creation. Admin corrections and reviewed backfill must not merge records merely because titles match. Browse available archive content, not the provider catalog. Include TMDB attribution.

## Compatibility

Browser decoding uses Mediabunny, with incremental PCM input to Chromaprint WASM in a worker. Begin with six 30-second windows distributed over the reference timeline; read candidates at the same absolute timestamps. Retain only compact versioned reference fingerprints and timing descriptors, privately on the backend. No stored audio, video, or mandatory browser disk cache. Exact, compatible, incompatible, and unverified outcomes remain distinct. Silence, short content, unsupported decoding, uncertain scores, or missing reference data fail closed to unverified. Map audio track numbers per file.

Retain encrypted server key material under a server-only secret. On validated reuse, wrap the learnsub's key for the candidate file key; keep existing sealed payloads. Never expose reference fingerprints or retained secrets in public queries. Older entries need their original file/key once to establish references and retained key material. Update notices: keys are retained encrypted, inputs are deleted. Fingerprints are compatibility evidence, not cryptographic proof of possession.

## Validation gate

Benchmark existing WASM libraries on dialogue and re-encodes, sample rates/channel layouts, wrong dubs/episodes, repeated openings, silence, offsets, speed differences, and equal-length edits. Measure timing resolution, memory, and elapsed time. Do not enable automatic reuse until fixtures demonstrate adequate word-timing discrimination; document missed edits between sampled windows. If validation fails, ship the working metadata/library and gated reuse infrastructure with an honest report.

## Defaults

TMDB first, existing Japanese/French learnsub support, no accounts, folder scanning, people/studio filters, or deployment. Use uv for Python. User requested branch feat/metadata-library.
