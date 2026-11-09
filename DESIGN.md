# Design

Decisions about the Learnsubs Archive (learnsubs.dreamshrine.org) and why. The pipeline itself is described in
README.md.

## Stack

- **Site**: SvelteKit single-page app (`web/`), built to static files, served by an assets-only Cloudflare Worker.
- **Backend**: Convex for the database, live queries, server functions and (later) accounts. Production deployment
  `usable-guineapig-437`.
- **Files**: Cloudflare R2, through the Convex R2 component (signed upload and download URLs).
- **Compute**: the Python pipeline on Modal (GPU for alignment). Convex hands a job to it, and it reports progress to
  Convex's `/pipeline` endpoint, so job pages update live.
- **State** is Convex queries and transactional mutations, ordered by the server. Optimistic updates where a viewer's
  own write should show at once (themes); no client-side LWW registers.

## The archive keeps learnsubs sealed to the film

An entry is one edition of a film, and its learnsub is held in layers, each its own R2 object. A source (`sources`) has
the spoken-language text and each word: its character runs, when it's said, its readings. A translation (`translations`)
is built on one source's words: its text, and how strongly each of its words draws on each spoken word. The text is that
of the subtitle cues it was made from, whether the viewer's own or a transcript we generated. Layers don't change: a new
gloss is a new object and row, which becomes the `current` one for its language and kind, and the old one stays stored.

Each layer is sealed (`learnsubs/sealed.py`, `web/src/lib/sealed.ts`): gzipped JSON under AES-256-GCM, with one key per
entry, which the browser makes from the video (`fileKey` in `web/src/lib/fingerprint.ts`): a BLAKE3 hash of the same
samples as the fingerprint under another salt. The public fingerprint doesn't give the key away. The browser sends the key
with the job (`jobKeys`), the pipeline seals the result with it, and the plaintext job key is deleted when the job ends.
New jobs retain a private AES-GCM envelope of that key under `LIBRARY_KEY_SECRET` (`entryKeys`), independently of optional
audio fingerprint registration. Compatible copies open an entry through it, and it lets layers be sealed again later
without anyone's video. Failed jobs discard their temporary keys and references.
The viewer's browser also keeps the key, by fingerprint, so the job page opens the result without reading the video again.

Because the text is sealed with the timings, a film transcribed once is ready for everyone after, and watching needs only
the video. Generated text couldn't be archived when the archive held timings alone: generation isn't repeatable, so the
next viewer had no text the timings fit. Timings files from disk (`out/<name>.timings.json`, written by the CLI) are for
its own rendering and don't open on the site.

The subtitles are drawn in the browser over the viewer's own video file (`web/src/lib/render/`, a port of
`render.py`). Nothing is burned into a video, and the video is never uploaded. The viewer can also save the
learnsub as an animated `.ass` file (both languages, `web/src/lib/render/ass.ts`, a port of `render.py`'s writer) to
play in mpv or VLC.

A video file is recognised by a fingerprint of its size and 16 sampled 64 KB chunks (`web/src/lib/fingerprint.ts`).
It is deliberately not a torrent infohash.

## One current format

The archive holds layers and nothing else: format 4 (`LAYERS_VERSION`), the only one a job can ask for or the pipeline
makes. The loader assembles a source and its translations into one in-memory learnsub (`web/src/lib/learnsub/layers.ts`),
which the player, the `.ass` export and cowatch read. `validateV3` and `learnsubs/timings.py`'s `validate_v3` keep the two
languages to the same contract.

A format change is a hard cutover: bump the version and move the archive in one release. No older readers or writers stay
behind. Entries from before layers were split in 2026-10 with their retained keys, for free, and their layers say
`engine: { unknown: 'migrated' }`. Their old files have since been deleted, so that way back is gone. Each web release
opens every entry from its layers before it deletes anything or the site goes live, and any it can't open stops the release. See `web/README.md`.

## Library identity and compatible copies

`works` identifies films by confirmed title and TV episodes by parent series, season, and episode. `entries` remain
individual learnsub versions; `files` identifies physical copies. Creation parses editable filename hints, then
requires explicit user confirmation. A missing season stays blank until supplied. Existing title suggestions come
from the archive itself; there is no external metadata lookup or API key. Exact normalized title matches reuse
an identity, while ambiguous old titles require an explicit suggestion choice. Season zero supports specials.
`/listings` groups versions by film and episodes by series, with title, kind and language filters. Series pages list
only seasons/episodes with learnsubs. Old provider fields are optional compatibility data; existing work IDs and
entry URLs remain usable. Unidentified legacy entries are searchable, and `/console` can link or correct them.

The original BLAKE3 match stays the fast path, and cowatch still requires the same byte identity. A separate worker
probes the selected video/audio timelines and fingerprints up to six 30-second audio windows with Chromaprint.
PCM is decoded incrementally and discarded. Only compact reference hashes and stream metadata are retained;
matching does not upload audio/video. Creating a new learnsub still uploads temporary audio/subtitles as described below.

The matcher checks language, stream start/end within 250 ms, and distributed distinctive audio. It accepts a unique
constant fingerprint lag across every window within ±40 steps (~4.95 s), saving the inverse lag as the copy's subtitle
offset at ~124 ms granularity. It does not correct speed or edits. **Compatible-copy reuse is enabled** when the
library key is configured and reference audio has been registered. Copies without matching evidence can create
their own learnsubs. See `docs/library-validation.md` for the measurements and sampling limitations.

Private `entryMedia` stores reference hashes and a key envelope under the server's `LIBRARY_KEY_SECRET`.
A successful assessment wraps the original key under the candidate file's own key, binding it to
entry+fingerprint, and record that copy's selected audio track and subtitle offset. Public queries expose only the candidate's wrapper,
never reference hashes or the server-wrapped key. Watch unwraps it locally; LSE1 payloads do not change. Original
file owners can register old sealed entries after proving their key decrypts the stored payload. This is a cooperative
media-matching mechanism, not proof of media ownership: evidence is supplied by the client. Retaining a server
envelope means the server operator with the master key can decrypt registered learnsubs. Keep that key stable.

Browse currently scans the archive and groups before pagination, consistent with existing archive totals. A larger
archive will need materialized facet/group indexes; cursor pagination currently bounds returned results, not database reads.

## Generated text

When a film has no subtitles in the spoken language, the text is a transcript we generate.

**A gloss is always made** (decided 2026-11-10): every new source gets one in the viewer's language, also when the
viewer supplied subtitles in that language. A gloss is a very direct LLM translation of each spoken line on the same
timings (`learnsubs/gloss.py`), and it is the translation that teaches most: it exposes the most literal mapping
between the words heard and the words read, where a subtitler's translation is free to move away from them. Supplied
subtitles are kept beside it as their own translation and never replaced; the two share the source's word timing and
each has its own pairing and influences. This roughly doubles the scoring of a job with supplied subtitles, and that
cost is accepted. Jobs record their `generated` tracks, and transcription and gloss spend is flagged `generated`.

- The console (`/console`) shows spend by kind and lists the generations. It runs only locally
  (`npm run console` in `web/`, using `../env`); the admin functions it calls are internal-only.
- The console lists every job (unfinished first) and holds the switches (`web/convex/settings.ts`): lock
  transcription (jobs without spoken-language subtitles are refused, so Whisper never runs), lock everything, and
  notify on use. Browsers that turn on notifications there get Web Push (shown by `web/src/service-worker.ts`, sent by
  `convex/push.ts` with WebCrypto in `convex/webpush.ts`, keys `VAPID_PUBLIC_KEY`/`VAPID_PRIVATE_KEY`): one when
  anyone starts a job, and one when spend over the last hour reaches $0.20, $0.50, $1, $2, $5 or $10, at most
  once an hour per milestone.

## Making an entry

The browser reads the viewer's file: the spoken-language audio is re-encoded to 24 kbps mono Opus (mediabunny,
about 80x realtime) and text subtitle tracks are read out of MKV files (`web/src/lib/subs/mkv.ts`); external
subtitle files work too. Only those are uploaded to R2. Convex hands the job to the Modal endpoint
(`learnsubs/serve.py`), which runs the stages and reports stages, log lines and spend to Convex. The inputs are
deleted from R2 when the job ends; the sealed learnsub is kept. Anyone can start a job; each one's spend is recorded and shown on /console.

Leaving creation cancels the uploading job with its original file key and removes its temporary keys and references.
New uploading jobs expire after 24 hours if the browser never starts them. Input cleanup runs immediately and again
after one hour to catch late completion of a previously signed upload. Queued and running pipeline jobs continue normally.

## Languages

One list of languages (`learnsubs/langs/languages.json`) serves the pipeline, the site and Convex: names, other
codes, script, direction, how a language splits into words (the same splitter on the spoken and the translated
side: MeCab, jieba, ICU for Thai, Lao, Khmer and Burmese, one Han character for Cantonese, spaces for the rest), the
Noto font for each script, and which characters are drawn two columns wide for line wrapping.

Any spoken language can be read in any of them. An entry holds every translation made for it; a viewer whose
language it lacks can add a gloss in it from the Watch page (`jobs.addTranslation`): the pipeline opens the entry's
learnsub with their video's key, rebuilds the timed source from it, glosses, pairs and scores the new language only,
and the entry's learnsub is replaced if it hasn't changed meanwhile. Glossing a film into its own language is allowed,
after an "are you sure?".

The site is shown in the viewer's own language, the same one glosses are written in (`/you`): `t()` reads the
catalogue for it (`web/src/lib/i18n/`), English underneath. English is written by hand by area
(`messages/en/*.json`); the other languages are written and reviewed by Claude message by message, never by a
translation service (CLAUDE.md), and `web/scripts/check-catalogue.ts` checks each parses, takes the same arguments as
its English, is in its language's script and, for the languages kept in step, was written from the current English. Server errors a
person sees are codes, shown in their language. Arabic, Hebrew, Persian, Pashto and Urdu readers get the site right to
left. The console and library admin stay English.

**The catalogues are in two tiers** (decided 2026-11-10). The languages in `EVERY_CHANGE`
(`web/scripts/catalogue.ts`) are brought up to date in the same change as their English. The others are brought up to
date a whole catalogue at a time, in batches: until then a new message shows in English and a reworded one keeps its
older translation, and the checker counts both as behind, not as problems. Keeping 77 catalogues in step with every
change was 29% of all lines inserted in the repository from 2026-10-25 to 2026-11-10, and a whole-catalogue read keeps a
language's terms more consistent than message-by-message edits.

**Serbian is written in Latin script** (decided 2026-11-10): it is the more common script for general and web use.
Not built yet: the registry still says `Cyrl`, the site's Serbian catalogue is in Cyrillic, and glosses already come
back in Latin. The intended design is a viewer preference between the two scripts, Latin by default, with one stored
text and the other script made from it by the letter-for-letter mapping: matching and scoring are the same for both.
Cyrillic to Latin is exact; Latin to Cyrillic has to tell the letters lj, nj and dž from the pairs l+j, n+j and d+ž
(nadživeti, injekcija), so the stored text should be the Cyrillic. Chinese is not decided: traditional to simplified
is nearly letter for letter (`langs/zh.py` already reads traditional text that way), but simplified to traditional is
one to many (发 is 發 or 髮) and the two also differ in vocabulary.

## Not built yet

- Jobs that make a source first and then add each translation as its own step, as an added gloss is made today
  (decided 2026-11-10). For that the source layer stores each line's shift: how far the aligner found the line's speech
  from the line's own time. A new job uses the shift when it pairs a translation (`pair.pair_section`) and then
  discards it, so a translation added later pairs without it. Storing it is a format change, so a hard cutover;
  sources of supplied subtitles from before get a shift worked out from their stored word times. The translation half of coarse sync (`sync.py`,
  against the source's line starts, no audio needed) moves into the add-a-translation step, which today skips it.
- Accounts (Convex Auth), and per-viewer themes stored in Convex.
- MP4 subtitle tracks, image subtitles (PGS/VobSub).
- Backfilling cleanup for uploads abandoned before the 24-hour expiry mechanism was introduced.
