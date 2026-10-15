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
fingerprint under another salt. So only someone with a copy of the file can open it, and the fingerprint the archive
keeps doesn't give the key away. The browser sends the key with the job (`jobKeys`), the pipeline seals the result
with it, and the key is deleted when the job ends. The viewer's browser also keeps it, by fingerprint, so the job page
opens the result without reading the video again.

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
Their job page seals them into an entry in the browser once the viewer opens the video (`jobs.archive`), and the
unsealed files are deleted.

## Generated text

When a film has no subtitles in the spoken language, the text is a Whisper transcript we generate. When it has no
English subtitles, or the viewer asks for one instead, the English is a gloss: a very direct LLM translation of each
spoken line, on the same timings (`learnsubs/gloss.py`). Jobs record their `generated` tracks, and the Whisper and
gloss spend is flagged `generated`.

- The console (`/console`) shows spend by kind and lists the generations. It alerts when generated text is 25% or more
  of spend (`GENERATED_ALERT` in `web/convex/console.ts`). Until there are accounts, it needs the deployment's
  `CONSOLE_KEY`.
- The console lists every job (unfinished first) and holds the switches (`web/convex/settings.ts`): lock
  transcription (jobs without spoken-language subtitles are refused, so Whisper never runs), lock everything, and
  notify on use. Browsers that turn on notifications there get Web Push (`static/push-sw.js`, sent by
  `convex/push.ts` with WebCrypto in `convex/webpush.ts`, keys `VAPID_PUBLIC_KEY`/`VAPID_PRIVATE_KEY`): one when
  anyone starts a job, and one when spend over the last hour reaches $0.20, $0.50, $1, $2, $5 or $10, at most
  once an hour per milestone.

## Making an entry

The browser reads the viewer's file: the spoken-language audio is re-encoded to 24 kbps mono Opus (mediabunny,
about 80x realtime) and text subtitle tracks are read out of MKV files (`web/src/lib/subs/mkv.ts`); external
subtitle files work too. Only those are uploaded to R2. Convex hands the job to the Modal endpoint
(`learnsubs/serve.py`), which runs the stages and reports stages, log lines and spend to Convex. The inputs are
deleted from R2 when the job ends; the sealed learnsub is kept. Anyone can start a job; each one's spend is recorded and shown on /console.

## Not built yet

- Accounts (Convex Auth), and per-viewer themes stored in Convex.
- MP4 subtitle tracks, image subtitles (PGS/VobSub).
- Cleaning up jobs abandoned before they start (their uploads stay in R2).
