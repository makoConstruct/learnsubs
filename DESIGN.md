# Design

Decisions about the learnsubs Archive (learnsubs.dreamshrine.org) and why. The pipeline itself is described in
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

An entry is a learnsub: when each spoken word is said, and how strongly each English word draws on each spoken word
(`learnsubs/timings.py`), plus the text of every subtitle cue it was made from, whether the viewer's own subtitles or
a Whisper transcript we generated. Words are character spans of their cue.

The file is sealed (`learnsubs/sealed.py`, `web/src/lib/sealed.ts`): gzipped JSON under AES-256-GCM, with a key the
browser makes from the video (`fileKey` in `web/src/lib/fingerprint.ts`): a BLAKE3 hash of the same samples as the
fingerprint under another salt. The public fingerprint doesn't give the key away. The browser sends the key with
the job (`jobKeys`), the pipeline seals the result with it, and the plaintext job key is deleted when the job ends.
New jobs retain a private AES-GCM envelope of that key under `LIBRARY_KEY_SECRET`, independently of optional
audio fingerprint registration. This enables free archive migrations even without compatible-copy evidence.
Failed jobs discard their temporary keys and references.
The viewer's browser also keeps the key, by fingerprint, so the job page opens the result without reading the video again.

This replaced an archive of timings only, where the viewer's browser rebuilt the words from their own subtitle files
(crc32 of each cue's canonical text, nearest start time). That's why generated text couldn't be archived before:
generation isn't repeatable, so the next viewer had no text the timings fit. Sealed, the text is kept, so a film
transcribed once is ready for everyone after, and watching needs only the video. Timings files from disk
(`out/<name>.timings.json`, written by the CLI) still carry no text and are rebuilt the old way.

The subtitles are drawn in the browser over the viewer's own video file (`web/src/lib/render/`, a port of
`render.py`). Nothing is burned into a video, and the video is never uploaded. The viewer can also save the
learnsub as an animated `.ass` file (both languages, `web/src/lib/render/ass.ts`, a port of `render.py`'s writer) to
play in mpv or VLC.

A video file is recognised by a fingerprint of its size and 16 sampled 64 KB chunks (`web/src/lib/fingerprint.ts`).
It is deliberately not a torrent infohash.

Jobs with generated text that finished before sealing were left with unsealed timings and transcript (`outputs`).
Their job and watch pages play them for whoever opens that video (its fingerprint, which `jobs.get` doesn't give out, is
asked for by `jobs.outputUrls`). They stay out of the archive: their subtitle text came from the viewer, so the server
can't check that what a browser would seal is what the pipeline made.

## One current format, permanent migrations

The archive envelope explicitly records `version: 2`. Shared source cues/text and separately named English/Gloss
translations carry word timings, influences and provenance. Browser/admin loading uses the same permanent adjacent
migration registry (`web/src/lib/learnsub/versions.ts`); the player sees only the current normalized representation.
Old downloaded JSON is converted in memory for free. Known generated v1 English becomes gloss, otherwise its
classification is retained without guessing. Unknown newer versions fail rather than being misread.

`entryRevisions` preserves original objects and version-specific URLs; `entryKeys` retains protected keys independent
of `entryMedia`. Bulk upgrades decrypt with the existing key, validate/migrate, write an immutable revision sealed
with the same key, and atomically publish only if the source is unchanged. Missing keys/text block free migration.
CI drains jobs under an owned pause and requires the whole archive to be current before deploying the new pipeline
and player. Old revisions and a negotiated v1 writer make a failed rollout recoverable. See `web/README.md` for the
operator commands and interrupted-release recovery. No paid generation occurs in migrations.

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

When a film has no subtitles in the spoken language, the text is a Whisper transcript we generate. When it has no
English subtitles, a gloss is generated: a very direct LLM translation of each spoken line on the same timings
(`learnsubs/gloss.py`). The viewer may also request gloss alongside supplied English. It is written to `gloss.srt`
and kept as a separate v2 translation, never replacing supplied English. Gloss remains optional; both tracks share
source alignment but retain independent pairing/influence data. Jobs record their `generated` tracks, and Whisper
and gloss spend is flagged `generated`.

- The console (`/console`) shows spend by kind and lists the generations. It alerts when generated text is 25% or more
  of spend (`GENERATED_ALERT` in `web/convex/console.ts`). It runs only locally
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
its English, is in its language's script and was written from the current English. Server errors a
person sees are codes, shown in their language. Arabic, Hebrew, Persian, Pashto and Urdu readers get the site right to
left. The console and library admin stay English.

## Not built yet

- Accounts (Convex Auth), and per-viewer themes stored in Convex.
- MP4 subtitle tracks, image subtitles (PGS/VobSub).
- Backfilling cleanup for uploads abandoned before the 24-hour expiry mechanism was introduced.
