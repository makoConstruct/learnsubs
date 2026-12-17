# Design

Decisions about the Learnsubs Archive (learnsubs.dreamshrine.org) and why. The pipeline itself is described in
README.md.

## Stack

- **Site**: SvelteKit single-page app (`web/`), built to static files, served by a Cloudflare Worker: static assets,
  and the few paths `web/src/worker.ts` answers.
- **Backend**: Convex for the database, live queries, server functions and (later) accounts. Production deployment
  `usable-guineapig-437`.
- **Files**: Cloudflare R2, through the Convex R2 component (signed upload and download URLs).
- **Sample films** (`/samples`, `web/src/lib/samples.ts`): a few public-domain films we host, so a visitor can watch one
  at once. Each is an ordinary entry, opened with its key, which `samples.ts` publishes, and played from our copy in R2's
  `samples/`, which the site's Worker serves (`web/src/worker.ts`, with Range). The copy is the entry's file remuxed
  or re-encoded to H.264/AAC MP4 on the same timeline, its audio at the entry's track number.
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

The archive holds layers and nothing else: format 5 (`LAYERS_VERSION`), the only one a job can ask for or the pipeline
makes. A source layer keeps each line's own times and text, every word of it with its times and reading, and each line's
shift: how far the aligner found the file's timing off the audio around that line (`shifts`, in seconds; 0 for every
line of a transcript). A line is shown at its own times plus its shift, and its own times are where it is shown less its
shift: that is where its words are, not the file's cue or the transcriber's segment, which aren't stored ("A source line
is framed by its words", below). A translation layer keeps its text, its units and their influences, and refers to the source's words by
their place; one in a language with a second script also keeps its lines and its words' places in that script
(`scripts`, an optional field: "Languages", below). A unit may keep which of its words go together (`groups`, an
optional field): lists of its spoken and translated words. A unit may also keep a short gloss of each of its spoken
words, in the translation's language (`glosses`, an optional field), which a second script keeps too. The shift is stored so that a translation made later is paired as one made with the source was: until
format 5 a job used the shifts while it ran and dropped them, so a translation added afterwards paired without them. The
browser makes no use of the shifts: the player and the `.ass` export draw from word and unit times. The loader
assembles a source and its translations into one in-memory learnsub (`web/src/lib/learnsub/layers.ts`), which the
player, the `.ass` export and cowatch read, and refuses a layer of any other version. `validateV3` and
`learnsubs/timings.py`'s `validate_v3` keep the two languages to the same contract.

A format change is a hard cutover: bump the version and move the archive in one release. No older readers or writers stay
behind. Entries from before layers were split in 2026-10 with their retained keys, for free, and their layers say
`engine: { unknown: 'migrated' }`. Their old files have since been deleted, so that way back is gone. The release that
brought format 5 (2026-11-10) rewrote every stored layer, current or not, with its entry's retained key: a source of supplied
subtitles got each line's shift from its stored word times (the median, over the line's nine nearest lines, of how far
the middle of a line's words is from the middle of the line), a transcript's are 0, and a translation dropped
`provenance`, which repeated its kind. The format 4 objects were deleted as that release's last step, once the new site
was live, because deleting is the one step that can't be undone; the code that did the rewrite has since been removed.
Each web release opens every entry from its layers before the site goes live, and any it can't open stops the release.
See `web/README.md`.

## Archive identity and compatible copies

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

**A gloss is written in its language's script.** The prompt names it for every language ("Write the Serbian in Cyrillic
script"; `languages.json`'s `scripts`), and each batch of answers is checked (`langs.wrong_script`): a line mostly in
another script that isn't Latin, or a batch mostly in Latin letters for a language with its own script, is asked for
again and never cached, and a batch still wrong after four answers fails the gloss. Latin letters are otherwise
allowed, for names. Measured on 2026-11-10 with DeepSeek V4 Flash: unasked, Serbian came back in Latin letters 28 lines
of 28; and one of two identical Georgian requests was answered in Russian, the failure that spoiled the Georgian site
catalogue. Naming the script doesn't prevent that one, so the check is what catches it. Simplified and traditional
Chinese are told apart a batch at a time, by the characters only one of them writes (`han_scripts.json`), so a stray
character in a batch of the right script passes; a Taiwan gloss, the one Chinese gloss asked for in traditional, has
each character only simplified writes made traditional after the checks, in its lines and its word glosses, as
traditional subtitles' word glosses have (`han.mend_simplified`: the line made simplified and back gives that
character's form, and nothing else changes), since converting whole lines changed good ones. Otherwise the check says nothing about a wrong language in the right
script, with one exception: a gloss into Cantonese, which the model often writes as standard written Chinese in the
same characters, is also checked by cantonesedetect (`langs.judge_variety`), which passes the labels `cantonese` and
`neutral`; a batch that fails is asked again, and when the tries run out the last answer in the right script is kept,
since the check errs on short lines. A gloss in Latin script with a Han character in a line (a particle or a word of
the source copied, which a line mostly in Latin letters lets through) is asked again the same way, and the answer with
the fewest such lines is kept; a word gloss of Han characters alone is asked again too (2026-11-24). A gloss of
Cantonese or Mandarin lines, except one into Chinese, is told that a sentence particle is grammar, never a filler to keep
romanised (`gloss.GRAMMAR`): told only to keep fillers, the model wrote "We made a promise, gaa maa" for 8.7% of
Another World's subtitle lines; every other source's request is as it was. An English gloss of Cantonese lines that
still writes one in a spelling no English word has (`yue.romanised`: "gaa", "laa", "zaa3" at a clause's end), or in
one English has ("ah", "la", "lo") only where the line has that very particle and the gloss sets it off with a comma
or after a name called ("Kenji ah"), is asked again as one with a Han character is, the answer with the fewest such
lines kept. A Cantonese
film's word glosses in Chinese are asked for in standard written Chinese (書面語), with the rule that a word only
Cantonese writes is glossed with the written word for it, never itself (`wordgloss._prompt`): asked for "Chinese" in
traditional, the model copied the Cantonese words in 9 of 12 batches of Another World's subtitles, and asked so in 1
of 12 (in simplified, 0 of 11; work/another-world-cc/fix2/t1, scratch that may not last). Every other pair's request
is as it was. They are also asked again when an answer with 3 or more words only Cantonese writes (`yue.marked`,
but for those standard Chinese writes too: 關係 "relation", 嘛, 咪; 咪 is a known blind spot, Cantonese's every time
in Another World) glosses half or more of them as themselves, 咗 "(done)" glossed 咗 (`wordgloss._copying`). On
Another World's saved answers the 38 full batches that copied copied 57.5 to 100% of such words, and the first run's
104 taken at most 32%, 1.4% in all. The minimum comes from whole answers either side of it: small answers copying
every such word had 3, 6, 7, 8 and 9 of them, and the wrongly judged ones 1 and 2 (an answer of one line, "1 of 1",
cost three requests and its good glosses). The last answer, whichever check it failed, is taken without its lines in
another script and those copying 2 or more such words, half or more of theirs (one copied word, 咗 alone, was 37 of
the 50 such lines in answers taken), and the log says which it lost lines for. In the third paid run of the film,
with all of this, 0 of 1,061 and 1 of 1,148 lines were left without word glosses, nothing was asked again, and 3 of
1,736 and 8 of 1,610 such words were copied.
`docs/language-support.md`, "Mandarin and Cantonese in both scripts", has the figures for all three.

**A gloss writes the film's names one way** (2026-11-25, `gloss.names_table`). Told nothing of them, the model wrote
each name a batch at a time: on Another World's English gloss 77.7% of the places of its names (the human subtitles'
lines) and 83.9% (the transcript's) were in the name's commonest form, with 68 and 52 in a Mandarin reading ("Jiang
Shan" for Keung Shan) and the coined term 人鬼 "human-ghost" also as "people and ghosts". So a gloss of Chinese or
Cantonese lines into a language in Latin letters first asks once, three times over, for a table of the form each of
the film's names takes (the job's `vocabulary.json`, keyed by what the lines hold), choosing in order: a foreign name
by its own spelling, a nickname, place, title or term of ordinary words by its meaning, any other name romanised as
names of the film's language are (Cantonese as Hong Kong names are spelt, never Jyutping's letters or pinyin). A name
takes the form two of the three askings agree on (a leading "the" kept, in lower case), else the first's; one a Latin
translation spells in the gloss's language takes that spelling. The forms are model output pasted into later prompts,
so one that can't be a name's (anything but Latin letters, digits, spaces and a few marks; the name itself; over 40
characters) counts for
nothing, and an ordinary word a transcript line was rewritten to gets no row. Each batch is then told the rows of the
names in its lines and context lines, to be written in that form with or without its article and in the plural as the
sentence needs, and a batch with none, every other source and every gloss in another script are asked as before. On
the experiment's batches every name place came out in the table's form (all 132, 50 and 12 places). A failure of the
table never fails the gloss: it is asked as before. The table is in the job's `translations/gloss.names.json` and its
trace (`decisions`: `gloss-name`). Only a job that made its source in the same run has `vocabulary.json`: a job
resumed after preemption and a gloss added to a stored source get no names (open; `docs/language-support.md`, "Names
in the gloss", which also has the limits: a name is told wherever its characters stand, inside a longer name too, and
a compound or title no list holds has no row). The forms are the model's choices, one way within a film but not the
same from one wording or asking to another: a line asking for each form as it stands mid-sentence was tried and
withdrawn (2026-11-25), since it romanised names that mean something ("Fa Shing" for Flower City), so the measured
request is pinned.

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
(`learnsubs/serve.py`), which runs it (`learnsubs/job.py`) and reports stages, log lines and spend to Convex. The inputs are
deleted from R2 when the job ends; the sealed layers are kept. Anyone can start a job; each one's spend is recorded and shown on /console.

**A chosen video is looked up by its fingerprint at once** on the Get and Watch pages (decided 2026-11-11): with an
exact copy's learnsub its entry opens, and without one it plays as it is and the player says none matches, with the
link to Get a learnsub. The slower search, by the file's titles and audio for a learnsub made from another copy, sends
more about the file and stays behind a click. A watching session's controller is still asked first, since what goes on
is for everyone, and a video the browser only remembered from last time isn't looked up.

**Nothing a visitor has chosen is lost to signing in or to a closed tab.** Where an offer needs an account, the
sign-in form is there (`web/src/lib/SignIn.svelte`, the same as on `/you`): the emailed link opens in a tab of its
own, or on another device, and the page that asked is signed in with it. While a job's files are being read and sent,
the browser asks before the tab is closed or reloaded and the screen is kept on (`web/src/lib/keep-open.ts`); a link
inside the site still leaves and cancels the upload, as the making page says.

**A job makes its source first, then each translation from the stored source** (decided 2026-11-10). A family is one
audio recording of a work, an `entries` row: it holds every source made for that recording (a transcript, or supplied
subtitles), each with its translations. A job's kind is set when it is made: `entry` (a new entry), `source` (one more
source in an entry's family), or `gloss` or `subtitles` (one translation added to a stored source).

1. The source. A job of kind `entry` or `source` transcribes the audio or aligns the supplied spoken-language
   subtitles, writes the source layer, checks that the timed source can be rebuilt from that layer exactly (step 2
   starts from it, so a layer that fails the check could never have a translation, and fails the job unpublished),
   uploads it and reports it. Convex publishes the entry, or the new source in its family, at once. The transcription
   and alignment are paid for by then, and a transcription can't be made again the same: once the source is
   published, a failure later in the job no longer throws them away. Supplied translation subtitles are only evidence
   here (their line starts tell typeset dialogue from signs, their songs keep lyrics out of a transcript), and the
   source never fails because of them.
2. The translations. Each starts from the source layer, not from what step 1 held in memory: the timed source is
   rebuilt from the layer, the same way a job of kind `gloss` or `subtitles` rebuilds it from a stored source. A new
   job and an added translation therefore run one translation step and can't drift apart. Supplied subtitles come
   before the gloss. Each is paired with the source, and the influences of all of a job's translations are scored
   together. Only then is each layer written, uploaded and published, one after the other, subtitles first.

A translation that fails is skipped, and the others go on. The done job's page says why supplied subtitles were
skipped for four refusals only, each by its code: `subsCoverage` (too little of the source's dialogue), `subsTooLong`,
`noDialogue` and `freeLimit`. Subtitles skipped for any other error (a file that can't be read, more dialogue than the
job was started for, a failure while scoring) get no such line: the reason is only in the job's log, as a warning in
English. A skipped gloss has no words of its own on the job page: the entry's Watch page offers it. A job that
published its source and at least one translation is done and charged, whichever translation failed, also when it then
stops with a failure or goes silent and is ended by the stuck-job sweep: what it published is what was paid
for. (The sweep runs every ten minutes: it ends a job still going 6.5 hours after it started, and after 20 minutes
one the pipeline never took: its dispatch never ran or got no answer, and it has reported nothing.) The page of a job that ended done this way says its learnsub is ready, and the failure is only in its log, as a
warning. A job that published only its source fails and isn't charged; its source stays, and an entry whose source has
no translation opens on the Watch page as the plain video, with the gloss on offer. A failure of the source itself,
such as spoken-language subtitles that don't fit the audio (`subsMismatch`), fails the job before any translation is
made.

Modal reruns a job from the start when it is preempted. A rerun must not make a second source, because transcription
isn't repeatable and translations refer to a source's words by their place, so every job first asks Convex what it
has published (`/pipeline/resume`) and builds on that: a rerun whose source is published opens it and makes only the
translations still missing. A rerun of a job that has already ended is refused at that first request, before anything
is paid for. While the job that made a source is still queued or running, no other job can add a gloss or subtitles to
that source, and the Watch page says its translation is missing without offering to add one: the translation on offer
may be on its way, already paid for. An open Watch page is told when that job ends or a translation of the source it
shows is published (it subscribes to the entry's layers). It then opens the layers again and swaps them in under the
player, so a viewer who opened the entry before its translations existed gets them without reloading.

**Supplied translation subtitles are put on the source's timeline** in the translation step, wherever they are added:
in a new job, in a new source's job, or from the Watch page.

1. From the Watch page, the browser first moves the track by the compatible copy's offset.
2. Coarse sync against the source's own line starts (`ingest.sync_translation`, `sync.sync_srt`): a lag of 2.5 s or
   more, another frame rate, drift, cuts. It needs no audio, so an added translation gets it as a new job's does. It
   is left out when either side has fewer than 20 dialogue lines: a correlation of a handful of line starts has no
   meaningful peak, and on a one-line source it moved a translation by 87.7 s.
3. Coverage: subtitles that cover less than half of the source's dialogue (`MIN_SOURCE_OVERLAP`) are skipped.
4. Placement (`pair.choose_placement`). Supplied subtitles may share the source subtitles' timing (one release's two
   tracks), and then move with the shifts the aligner found; or they may be timed to the speech on their own, and then
   moving them puts them off it. Two placements are scored, every line moved by its nearest source line's shift or
   left as it is, by how well their line starts match the spoken source lines'. The score is `sync.coarse_offset`'s z
   at zero lag. It measures how much the two tracks' line starts coincide as they stand, and compares that with the
   same measure taken with one track slid against the other by every lag up to 90 s: z is how many standard deviations
   the value at no lag is above the average over all those lags. The better placement is kept; equal scores keep the
   moved one. The job's log says which and gives both scores (`placement:`). On one test clip whose subtitles were
   timed on their own, moving every line paired 4–6 of 105 lines correctly, and keeping the better placement 80–92%.
   Subtitles off the speech by less than 2.5 s beside a source that is on it are not caught by either step. A
   transcript's shifts are all 0, so the step does nothing there.

A gloss is written on the source's own lines, so it always moves with them, and it is paired a line for each source
line: two source lines glossed alike stay two lines, and a line glossed without a letter or digit is shown and never
asked about (supplied subtitles lose such a line, and lines alike that overlap are one). A supplied line of two speakers
is given to the gloss model with a dash before each turn, which it is told to translate on its own (`gloss.turns`):
glossed as one, the turns ran into one sentence. Chinese takes its speaker dashes out of the line shown, so the turns
they marked are kept beside the source's text for the gloss (2026-11-24, `ingest.given_turns`); they aren't in the
layer, so a gloss added to a stored source later gives such a line as one. The rebuilt source has each line at its
own times plus its shift, which is where the job that wrote the layer had it.

**A source line is framed by its words** (decided 2026-11-15; `learnsubs/frames.py`), the same whether the source is a
transcript or supplied subtitles: it is shown from its first timed word's start to its last one's end. A line of
supplied subtitles is no longer at its cue. A cue is its author's frame: its lead-in
differs by line, and moved by a shift smoothed over nine lines it doesn't always hold the line's words. On one episode
(341 lines) a cue started a median 0.40 s before its line's first word and 0.72 s at the 90th percentile; 25 lines' first
word was more than 0.1 s before the line, 59 lines' last word ended more than 0.1 s after it, and 43 lines overlapped the
next, 17 of them where the words don't. Framed by words, a line holds its words, and two lines overlap only where their
words do: people speaking at once stay at once. No lead-in or hold is added, because the player adds its own around the
words it shows (`web/src/lib/render/plan.ts`: 0.38 s before the first and 0.65 s after the last, cut short where a
neighbour is close), the same for every source. Pairing then joins lines by where they are spoken, and supplied
translation subtitles are placed against the lines' spoken starts ("Placement", above).

- A word's score doesn't choose between the words and the cue. Where a transcript of that episode heard a line's first
  word (219 lines), the aligned word's start was nearer to it than the cue's in 202, and in 54 of the 61 whose word
  scored under 0.05 (a median 0.06 s from it, the cue 0.42 s; measured with the aligners of 2026-11-15, MMS and
  `reazon-ja`). The cue still bounds every line: a word is looked for no further than 0.6 s outside it.
- A word's score is the mean of its letters' probabilities on its path, each letter's taken among the film's own
  letters with the blank left out (`ctc/engine.py` `renormalised`; decided 2026-11-25), and the path is found on the
  same table. The Omnilingual model is peaky: it gives a letter it writes a small share of a frame the blank mostly
  takes, so on its raw table 47% of an English episode's judged lines were heard. A word scoring `HEARD` (0.1) or more
  is one the model itself wrote where the word was put: 86.1 to 99.8% of a film's words on 14 films. It says whose the
  audio is, not how good the time is: on four episodes words under 0.01 were as near a transcript's times as words
  over 0.9 (2026-11, with the aligners then in use, which wrote おとな "adult" for 大人 and nothing for cat-speech), so
  no warning is made of it (`alignment.unwritten` is only noted). Wrong text is still heard in the alphabetic
  languages: with each line given the text of the line 7 places on, 63 to 67% of words score `HEARD` or more in
  English, 66 to 72% in Russian and 75 to 78% in Hebrew, against 17 to 26% in Korean, 12 to 13% in Chinese and 17 to 29%
  in Japanese (the aligner before it: 27% in English, 63% in Russian, 71% in Hebrew, 72% in Korean, 48% in Chinese).
- A character the model's vocabulary lacks is an any-letter token (decided 2026-11-25; `ctc/streams/written.py`,
  `ctc/engine.py`): a column of log(1 - p_blank), any letter the model writes there, two such columns taken in turn so
  that two in a row are not a repeat. A Han character is first tried in the other script (学 for 學). The word is timed
  from the audio, not put between its neighbours, and its any-letter tokens are left out of its score, so a word of
  only those scores 0.0. With a tenth of the words hidden from the model this way, 84.6% (Alice and Steve S01E01),
  93.3% (Link Click S01E01) and 92.9% (Sebasi Talk) of their starts were within 100 ms of the transcriber's, where the
  same words unhidden were 94.9, 94.0 and 97.9%, and the other words moved by 0.3 points at most; given no tokens, a
  word started where the one before it ended, and 55.5, 18.2 and 15.8% of those words' starts were within 100 ms of
  the transcriber's.
- A line's shift is the middle of the shifts that fit it equally well (`ctc/engine.py` `plateau_middle`; decided
  2026-11-16). A cue is longer than its speech, so its text fits over a stretch of shifts a median 0.7 to 0.9 s wide;
  the first of them, which was taken until then, made the shifts of files in sync wander from -0.8 to +0.25 s. The
  search runs on the renormalised table (2026-11-25): on the raw one it sat late on films whose cues are as short as
  their speech (+0.146 s on a Hebrew talk, +0.095 and +0.056 s on the Russian films, with 80%, 41% and 36% of lines
  first found before their cue), and on the renormalised one it does not (-0.024, -0.024 and -0.025 s; 0.6%, 13.5% and
  15.3%). The median of a line's shift less the shift that centres the transcriber's words in its cue is within
  0.045 s on 13 of 14 films and -0.085 s on Replay E01 (the aligner before it: within 0.036 s, and -0.076 s).
- A line is held to its cue where what put it outside is no evidence (`CtcAligner.align_lines`; decided 2026-11-16).
  A subtitle doesn't start after its speech: of the lines found before their own cue on three episodes, 17 of the 18
  a transcript could check were wrong. So a line whose first word was found in audio the model heard (0.1 or more) as
  an earlier line's words, before that line's cue ended, is looked for again after them (from that cue's end, if they
  run past it); one whose first word was found before its cue unheard, again from its cue's start; one whose last
  word ran past its cue into the next line's words, heard or not, again up to its cue's end; one found wholly after
  its cue, none of it heard, again inside it. An earlier line's words count only up to its own cue's end (decided
  2026-11-16 on two Mandarin episodes, with the four Japanese): a last word that runs past its cue into the next
  line has taken a letter from it (第一 "First," ending on the i of 你, which starts the next line), and of the 69
  lines held off such a word a transcript had 56 nearer where they were first found and 2 farther, where of the 57
  found before the earlier cue's end it had 34 nearer held and 5 farther. A heard word outside its cue that is
  nobody else's stays (speech does run on past a cue's end, and a late-timed file's starts before it), and lines the
  file shows together may share audio. The share of lines first found before their cue is the alignment's warning
  (`job.check_alignment`, above 40% since 2026-11-18): 0.6% (TEDx, Sunny Yanai) to 26.4% (Underground Mea Shearim
  E01) on 14 films as they are (2026-11-25), and 46 to 61% when half a file is put 4 s late (2026-11-18).
- Subtitles for other speech fail the job when under a quarter of their judged lines fit as their neighbours do and
  their words' mean score is under 0.46 (`job.MIN_CONFIDENCE`, set on the renormalised score 2026-11-25; 0.30 before).
  On 14 films as they are the mean is 0.575 (Replay E01) to 0.929 (TEDx, Nyuta Federmesser); another film's or
  episode's subtitles on a film's audio gave 0.047 (Link Click S01E02's on S01E01) to 0.340 (Russian), each with under
  22% of lines fitting, and at 0.30 the Hebrew (0.308) and Russian ones passed with a warning. With a quarter of a
  film's lines put 5 s late, the least share of 40 lines in a row that fit is 0.05 to 0.15 on six films, which warns.
- An aligned line lasts at least as long as its last word takes to say, 30 ms a letter of its a-z pronunciation,
  within its cue and short of the next line's first found word (`frames.shortest`): the aligner times a word the
  model writes as one token at one 20 ms frame, so a line ended with its last word's start. Words keep their times.
- A word ends 0.08 s after its path end (the spec's `tail_s`; decided 2026-11-25), added when its line is finished, no
  later than the next timed word starts, the bound `align_lines` held the line to, or the next line's first found word
  where that starts at or after this line's words end (`align.tails_until`: lines the file shows together may share
  audio, and a next line found before this one ends is no cap): a CTC spike sits where a letter starts, so the path
  ends a word at its last letter's start. On average over 14 films the last words of lines end within 100 ms of
  the transcriber's ends 84.1% of the time, from 62.7% with the aligners before it, and word ends as stored 79.0%, from
  74.2%.
- A line none of whose words was found keeps the time it has. An end whose own word wasn't found (the line's first, or
  last) keeps the cue's, unless a found word is past it.
- Two lines in a row that read the same keep their cues if their words would overlap: `load_cues` reads such a pair as
  one line, and the source couldn't be rebuilt from its layer.
- The shift stays the aligner's, so a translation that shares the file's timing is moved as before. A line found
  before 0 s by its shift has its shift lowered to its start: a subtitle file has no time before 0.
- Lines the file shows together (cues that overlap in it: two people at once, a line the file repeats) can still
  claim the same audio. Their words overlap, so the lines do, and pairing may join them.
- A layer written before this keeps its lines at their cues, and a translation added to it is paired with those.
- A transcript's line is framed from the times its words came with, with a shift of 0. Until then it was at the times
  its segment and the cuts in it gave it (`transcribe.sentence_cues`), and a segment's ends aren't its words': on that
  episode 37 of 338 lines appeared more than 0.38 s before their first word and 42 stayed more than 0.65 s after their
  last (an "Oh!" was shown for 6.3 s). Of the supplied subtitles' lines, 26% started within 0.3 s of a transcript
  line's start before both were framed, and 74% after, which is the share of their first words that do.

Leaving creation cancels the uploading job with its original file key and removes its temporary keys and references.
New uploading jobs expire after 24 hours if the browser never starts them. Input cleanup runs immediately and again
after one hour to catch late completion of a previously signed upload. Queued and running pipeline jobs continue normally.

## Languages

One list of languages (`learnsubs/langs/languages.json`) serves the pipeline, the site and Convex: names, other
codes, script, direction, how a language splits into words (the same splitter on the spoken and the translated
side: MeCab, jieba, PyCantonese for Cantonese, ICU for Thai, Lao, Khmer and Burmese, spaces for the rest), the
Noto font for each script, and which characters are drawn two columns wide for line wrapping.

**One record per language** (2026-11-11). Everything about a language is written once, in its entry there, and the
three runtimes read it. A spoken language's `spoken` record holds what the pipeline needs: its tags and quote marks,
its transcriber where it isn't the usual one and whether the aligner times its transcript, how its numbers are
spelled, the stock phrases an ASR model invents over music, and its reading aids. A language written with spaces
between words needs nothing else (`langs/spaced.py` reads the record); Japanese, Chinese and Cantonese also bring a
module with their tokenizer and cleaning.
The cost estimate and the player's reading switches are derived from the same
record, and a fixture for each spoken language (`tests/langs/<code>.json`) holds what it does. Adding a spaced
language is a record, its place in the `spoken` list and a fixture.

**A Chinese film's lines are split into words knowing the film's own** (2026-11-16; `learnsubs/vocab.py`, with the
language's part in `langs/zh.py` behind optional `Lang` fields, so a language without them is split as before).
jieba knows a dictionary: it cuts a name made of a dictionary word (程小时, Cheng Xiaoshi, as 程|小时, "Cheng,
hours"), and where no word fits it guesses, which keeps an unknown name whole and finds slang (床戏, "bed scene"),
and glues neighbours into words that don't exist (问乔苓, "ask" and the name Qiao Ling; 这新, "this" and "new"). So
once a source's lines exist, and before they are split, the job finds, each feeding the next: the names a supplied
translation in Latin letters spells in pinyin near the line that writes them (free; the two files needn't be lined
up, since the matches pile up at their offset); the names the gloss model lists, told those; and the model's verdict
on each word jieba still guesses, one word or its parts. The model doesn't give the same verdicts twice, so it is
asked twice, and a word is split when two of three say so: its two answers and a free rule (a very common character
at the word's edge), which alone decides a guess with no verdict. A name is read as its translation spells it (单 as
Shàn), and in a transcript a name the transcriber wrote several ways is written as it wrote it most often, in the
lines and in the transcriber's words together. The tokenizer is the film's own (jieba's dictionary is never written
to), the model's three answers cost about a tenth of a cent a film and are spent as reading aids are, a model that
fails leaves the free rules, and what was found is in the job's `vocabulary.json` and its trace (`decisions`:
`names-offset`, `name`, `respelt`, `word`). A translation added later is made from the stored words, so the
vocabulary is needed once. The lines a transcript is cut into are made before, by the plain tokenizer.
`docs/language-support.md` has the numbers. A Cantonese film's lines go through the same step, with Cantonese's part
in `langs/yue.py`: PyCantonese's guesses are asked about each alone, as Mandarin's are (showing each between its
neighbours was built and measured no better, and many of its answers could not be read: `docs/language-support.md`);
names PyCantonese's lexicon knows stay whole and a surname joins its given name; the parts either side of two
neighbouring guesses that are each cut in parts are one word where together they are a lexicon word, unless a common
character or a measure word is at the join (正|仆 and 街|嚟|㗎 give 仆街 "bastard"; measured 2026-11-24: no line got
worse, joins at 5 places in 4 lines, 3 right and 2 unsure; both conditions were chosen after seeing two wrong joins on
these same texts); and a name a Latin translation spells is matched by Hong Kong's spellings (陳 Chan, 志 Chi:
`langs/yue_names.py`, a table Claude wrote) and each character's usual Jyutping reading, not by pinyin. A translation
in written Chinese (a Hong Kong film's standard-Chinese subtitles) writes the film's names and terms right: those the
model lists from its lines and those two or more of its lines quote in 「」 are words of the film, and in a transcript a
stretch near a line of it that sounds like one of them (toneless Jyutping, n and l one, codas by manner) and is no
dictionary word is written as the line writes it (鬼之牙 "ghost's fang" as 鬼之芽 "ghost's sprout").
A word the film's own tokenizer cuts out of a word the aligner timed takes its
characters' share of that word's time.

**The two reading aids are named for where they are drawn**: `above` is attached to each word, over it (furigana,
pinyin) or in its place (the word with its vowel or stress marks), and `below` is the words romanised in a line of
their own under the spoken line. What each is called for a language is its `id` (the label in the catalogue), and
`by` says who writes it: the language's module, the aligner, or an LLM asked in the record's own words.

**Each role a language plays says what was checked for it**: for a spoken language, what transcription, alignment,
influence and the aids were measured on (`checked`); for a gloss target, whether a sample was read; for a site
language, whether its catalogue is kept in step. `docs/language-support.md` holds the runs and a table generated from
the records. Readiness is recorded, and drives nothing a visitor sees.

Any spoken language can be read in any of them. An entry holds every translation made for it, each one of a kind
(gloss or subtitles), a language and, for a gloss whose language has regions, the region whose words it is in (Chinese:
Taiwan, `TW`, in traditional characters; a Chinese gloss without one is the mainland's), so a Taiwan gloss stands
beside a mainland one. Its prompt asks, in place of the script's name, for the region's `ask`: Taiwan's asks for
traditional characters, Taiwan's words, and every person's name in Chinese characters as Taiwan transliterates it,
never in Latin letters (`docs/language-support.md` has what the names clause changed, measured on one excerpt). A
viewer whose language it lacks can add a gloss in it from the Watch page (`jobs.addTranslation`, with `targetRegion`
for a region), or subtitles in it from the video they have open: the
pipeline opens the source layer with their video's key and runs the translation step a new job runs (above) for that
one translation, which is published beside the others. The Watch page lists every language a gloss can be made in, and
every region of one, that the source has no translation in, as tags (`zh-TW`) named by `Intl` ("Chinese (Taiwan)");
unasked, it offers the viewer's own language, in the words of the region they read it in where the list has it
(`readerRegion`: "Chinese (Taiwan)" for a Taiwan reader), only when the source has no translation in that language of
any kind or region (a Chinese reader with only a Taiwan gloss finds the mainland one in the list). A tag carried from
the listings (`gloss=zh-TW`) goes through the title and entry pages to the Watch page and starts chosen there; a bare
own language carried (`gloss=zh`, as the archive's "can add" links give it) is taken as the reader's region's until
they pick from the list. The title page's column is still its language's, and named so. A new learnsub's gloss is in
the reader's wording too: the Get form sends `jobs.create` the same `targetRegion`. A source may have no translation at all (its
job's translations were all skipped, or one was taken out by hand): it plays as the plain video, and the Watch page
offers a gloss in the viewer's language. Glossing a film into its own language is allowed, after an "are you sure?",
which a Taiwan gloss of a Chinese film is asked too.

The site is shown in the viewer's own language, the same one glosses are written in (`/you`): `t()` reads the
catalogue for it (`web/src/lib/i18n/`), English underneath. English is written by hand by area
(`messages/en/*.json`); the other languages are written and reviewed by Claude message by message, never by a
translation service (CLAUDE.md), and `web/scripts/check-catalogue.ts` checks each parses, takes the same arguments as
its English, is in its catalogue's language and script (a Chinese catalogue has no character only the other script
writes) and, for the languages kept in step, was written from the current English. The
unit tests run the same check on every catalogue (`web/scripts/catalogue.spec.ts`), so CI stops a change that breaks
one; a translated message that still can't be read shows its English. Server errors a
person sees are codes, shown in their language. Arabic, Hebrew, Persian, Pashto and Urdu readers get the site right to
left. The console and archive admin stay English.

**A fault nobody can act on is a code, not a message** (2026-11-11). What stopped a connection when watching
together, what was wrong with a peer's film details, and a server error the site's own pages can't cause (a bad
argument, a failed background registration) have a stable code in no language (`web/src/lib/fault.ts`,
`web/src/lib/cowatch/webrtc.ts` `FailureCode`, `web/convex/errors.ts` `fault`). The viewer reads a sentence the site
already has: the paragraph for the failed stage when watching together, elsewhere the general "Something went wrong"
with the code after it. The code goes to Connection diagnostics and problem reports, so a report reads the same
whatever the viewer's language. This took 81 of 785 messages out of all 77 catalogues. A message is for something
the viewer can do something about.

**The catalogues are brought up to date in batches** (decided 2026-11-10; from 2026-11-16 with no language kept in
step with every change). A change to English changes English only: until the next batch a new message shows in English
and a reworded one keeps its older translation, and the checker counts both as behind, not as problems. Keeping 77
catalogues in step with every change was 29% of all lines inserted in the repository from 2026-10-25 to 2026-11-10;
twenty of them kept in step still made a one-word change in English a change in 20 languages.

**Serbian is written in Latin script** (decided 2026-11-10): it is the more common script for general and web use.
Both scripts are kept, and the viewer chooses. A language's registry entry can name a `second` script that text in its
stored `script` converts to exactly, letter for letter, and the table that does it (`languages.json` `conversions`;
`learnsubs/langs/scripts.py` and `web/src/lib/scripts.ts` apply the same rule and are held to `tests/scripts.json`).
Serbian is the one such language: stored in Cyrillic, which a gloss is asked for in, with Latin made by machine.
Cyrillic to Latin is exact; Latin to Cyrillic has to tell the letters lj, nj and dž from the pairs l+j, n+j and d+ž
(nadživeti, injekcija), which is why the stored text is the Cyrillic.

- **Translations.** When a translation layer is written, its lines are converted and each scored word's place in the
  converted line is stored beside the Cyrillic (`scripts`), for a gloss and for supplied Cyrillic subtitles alike.
  Times, source words and influences are stored once. Subtitles supplied in Latin are kept as they are, in one script.
- **The player.** Each drawn word carries both forms, also to cowatch guests, and each viewer's player reads in theirs
  (`inScript`): one browser-kept switch, "Latin script", on until touched, shown when the translation on screen has
  both. A saved `.ass` is in the script the viewer reads, from the player and from a job's page.
- **The site.** The Serbian catalogue is one Cyrillic file, converted as it loads when the switch is on; the browser is
  told `sr-Latn`, and the language names itself in the script being read. The switch is also on `/you`.

Left for later (found in the final review of 2026-11-10, none blocking):

- The sign-in email is written in Convex in the catalogue's language (`sr`), so a viewer who reads Latin gets it in
  Cyrillic. Convex knows the catalogue, not the script.
- The two converters differ in case, never in positions, when the letter beside Љ, Њ or Џ is a capital with no
  lower-case form (ℝ): LJ in Python, Lj in TypeScript. A capital followed by a combining stress mark (Љ́У) gives Lj in
  both. Neither occurs in subtitles or the catalogue.
- `validateV3` accepts a few shapes of `scripts` the pipeline never writes: empty Latin runs for a word that has stored
  runs (it would draw blank), and an empty field; `assembleTimings` drops a null one without refusing. Python's
  `validate_v3` doesn't check `scripts` at all (an export never carries it), and `layers.py`'s refusal of a word
  outside its line has no test, because `validate_v3` refuses such a word first.
- "Latin script" in Hindi, Korean and Arabic (`लैटिन लिपि`, `라틴 문자`, `الخط اللاتيني`) is correct, but those catalogues
  call Latin letters something else in their romanization labels (`रोमन`, `로마자`, `الحروف اللاتينية`); nobody fluent has read
  the Persian, Hebrew, Thai, Vietnamese or Hindi.
- A new entry glossed into Serbian hasn't been run end to end: the real check was a gloss added to a stored source,
  which writes its layer by the same code.

Not built: translations made before this have one script and are not rewritten; a language whose second script is not
Latin would need a switch of its own.

**Traditional Chinese has a catalogue of its own** (2026-11-23, `zh-Hant.json`, in Taiwan's wording). Simplified and
traditional differ in words as well as characters, so the site's traditional text is a catalogue, not a conversion as
Serbian's Latin is. A language's registry entry can name a catalogue for a script (`catalogues`; Chinese's `Hant` is
`zh-Hant`), and the site loads the one for the script its reader reads (`catalogueOf`, from the reader's script below),
else the language's own. The code stays `zh` everywhere inside: `nativeLanguage.code`, `i18n.locale` and every
`display` sent to Convex. `i18n.catalogue` is the file loaded (`zh-Hant`), and `i18n.tag` what the browser and `Intl`
are told the page is in: the script for Chinese and Cantonese (`zh-Hans`, `zh-Hant`, `yue-Hant`), a second script read
(`sr-Latn`), else the code. `app.css` picks the script's fonts from that tag. Dates, numbers, lists and names read
`displayLocales()`, the tag and, for Cantonese, Hong Kong's traditional Chinese after it, which a runtime without
Cantonese data (Chromium) falls back to rather than to its own default; a change of script alone changes the tag, so
they follow it. Cantonese has one catalogue, `yue.json`, whatever script its reader chose. The sign-in email is
written in the catalogue's language, so a traditional reader gets it in `zh-Hant`. `/you` lists Chinese twice in the
viewer's own language, as "Simplified Chinese" and "Traditional Chinese", named by `Intl` for `zh-Hans` and `zh-Hant`
in English and in themselves; choosing one sets the language and the script, and following the browser again forgets
both. It is offered too to a Chinese or Cantonese reader who chose only the script, in the player; a viewer whose
language is another keeps, when they follow the browser, the script they chose for Chinese films. Every other
language, Cantonese too, is listed once, and the learning language lists Chinese once.

**A Chinese layer records its script and carries the other** (2026-11-23, in the pipeline;
`docs/superpowers/specs/2026-11-23-chinese-varieties-design.md`). A layer in a language whose entry lists `scripts`
(Mandarin, Cantonese) stores its text as written and says which script that is (`script`, `Hans` or `Hant`), decided
once for the whole layer by counting the characters only one script writes, with the language's default under 20 of
them. A source's is decided before its lines are split into words, and `langs/zh.py` reads every line by it. The other
script is stored beside it (`scripts`), every line as long in code points as its stored one, so words' runs and readings
apply to both (`learnsubs/langs/han.py`, OpenCC 1.4.2). Traditional to simplified is `t2s` with 著 as the particle 着
where it is one, which `t2s` leaves: 27 of its 29 differences from Link Click's official simplified track in 7,041
characters. Simplified to traditional is one to many (发 is 發 or 髮), and is `s2tw` alone, Taiwan's forms, wrong at
0.88 characters in 1,000 against the official traditional tracks, always at a character with several forms. A pass in
which the gloss model chose among the forms at each such character, given its line, was built and removed: on a whole
film (Link Click S01E01) it fixed 2 characters and broke 7, and `s2tw` matched the official track at 197 of 199
positions to its 193. Cantonese in simplified characters is made traditional by `s2tw` and then its spelling rules
(below). A word's gloss is converted on its own, as the lines are, and no conversion asks a model. A
conversion that fails, or would change a line's length, leaves the layer in one script (neither changed one on all
23,375 film and corpus lines measured, traditional and simplified, by every configuration): neither fails a job.
Layers made before this record no script and are read as they always were. Supplied Chinese subtitles' word glosses
are asked for, and checked, in the script the job finds their lines in (`langs.translation` with their lines), and
the layer is told that script (`translation_layer`'s `asked`), is in it where its own texts don't tell, and stores
the glosses as they came; a gloss's are asked for in its language's own script (a region's for its gloss), as a
supplied Cantonese track's are in Cantonese's traditional, and a layer whose lines came in the other stores them
converted to its own. Until
2026-11-24 a film's traditional Chinese subtitles had theirs asked for in simplified, stored simplified under
traditional lines and then converted; and since the model mostly answered in traditional, the script check dropped
whole batches (Another World: 140 of 1,061 lines without word glosses in one job, 40 of 1,148 in the other).

**The reader's script** (2026-11-23, on the site; the same design). The assembled and drawn learnsub carry each Chinese
layer's `script`, and every word its form in each rendering of its line (`scripts`; a spoken word's gloss in each, in
`glosses`). One preference, kept in this browser (`chineseScript`), or else the browser's tag for the viewer's language
(traditional for Taiwan, Hong Kong, Macau or `Hant`; Cantonese unless the tag says `Hans`; nothing for a viewer who
reads neither), joins the Latin one in the scripts the player and the job page's `.ass` read in (`scriptsRead`,
`inScript`): each line in the first of them it has a rendering in, else as written. Each side's `lang` tag and font are
the script drawn, not the language's default (`render/han-script.ts sideScript`: `zh-Hans`, `zh-Hant`, `yue-Hant`,
`yue-Hans`); signs have no rendering and are drawn as written, tagged by their own text, else by their translation's
script. The switch, in the player's row of reading switches after Latin's, is labelled with `Intl`'s name for `Hant` in
the site's language ("Traditional", "繁體"), so it adds no message, and shows what is drawn, never the preference alone:
on where every Chinese line on screen is traditional, off where every one is simplified, and mixed where they differ, as
for a viewer who reads no Chinese under a traditional spoken line and a simplified gloss. Pressing it sets the
preference: on, traditional; off, simplified; mixed, the script other than the one the viewer reads now, and traditional
for a viewer who reads neither. Mixed for a viewer who reads a script, chosen or from the browser's tag, means a line
has no rendering in it (an older layer beside a new one), so pressing for that same script again would change nothing,
as often as it was pressed. It is offered only where a line on screen has a rendering in another script: with the spoken
words hidden under a translation in another language, or under an older Chinese one with none, it is gone. A film with
no rendering (every one made before the pipeline change) has no switch and is drawn as before. The same preference
chooses the site's catalogue (above), so the switch changes the site's words too, and `/you` sets it with the language.
Beside it, `native-region` (2026-11-25, `docs/superpowers/specs/2026-11-25-taiwan-wording-preference-design.md`) keeps
the region whose words the viewer reads their language in: a region code, `none`, or nothing (follow the browser's tag),
set by the profile's native-language list (中文（繁體，台灣） "Chinese (Traditional, Taiwan)" beside the two scripts) and
counted only while the viewer reads the region's script.
A cowatch guest reads in
its own script, from the words the host sends on, and an older peer in the stored one. Open: a Serbian line drawn in
Latin is still tagged `sr`, not `sr-Latn`; the plain player's choice between two Chinese subtitle tracks of a film
without a learnsub stays simplified.

**Two scripts** (2026-11-25; `docs/superpowers/specs/2026-11-25-chinese-names-and-choices-design.md`, part 7). The one
preference above became two, since a Mandarin reader learning Cantonese who pressed 繁体 "Traditional" to read the
Cantonese line as Hong Kong writes it also turned their Chinese translation and the whole site traditional.
`chineseScript` is still the script the viewer reads their own language in: the site's catalogue, every Chinese
translation line and the word glosses under spoken words (`scriptsRead`). `spokenChineseScript` is the script a film's
spoken Chinese or Cantonese line is drawn in (`spokenLineScript`, `spokenScriptsRead`); unset, it follows the reader's,
so a browser that kept only `chineseScript` draws every line as it did. `inScript(units, reader, spoken)` takes the two
lists, and the player, its `sideScript` tags and fonts, and the saved `.ass` (player and job page) all pass both, so a
saved file matches the screen. On a film in Chinese or Cantonese the player's switch is the spoken line's alone: shown
while the spoken line is shown and has a rendering, drawn from that line's script only (so never mixed), and it sets
`spokenChineseScript`; the translations and the site do not move, and with the spoken line hidden there is no switch,
whatever the translations have. On any other film it is the reader's, as above. The reader's script is chosen on `/you`:
a Chinese reader by the list's two Chinese, a Cantonese reader (one catalogue, no such pair) by the same switch under
the list, where a Serbian reader's Latin one is. Following the browser again forgets `chineseScript` as before and
leaves `spokenChineseScript`. A cowatch host still sends every rendering (nothing on that path calls `inScript`), and
each viewer draws with their own two.

**Cantonese is a spoken language** (2026-11-24; `yue` in `languages.json`, `learnsubs/langs/yue.py`; the same design).
Its source layer is always traditional, with a simplified rendering; a supplied simplified Cantonese translation is
stored as written and rendered traditional the same way as a transcript is made traditional.

- **Transcribed** by Qwen3-ASR in the pipeline's chunks of at most 25 s (`transcriber` in its record), each chunk's
  text through three guards (`yue.heard`: a unit repeated 4 or more times cut to two copies, a run of another script
  removed, a chunk too dense to be speech dropped), then made traditional by `s2tw` and fourteen Cantonese spelling rules
  (`han.CANTONESE`: 系 to 係 "to be" outside 系統 "system", the particles 㗎 and 呢, 隻 the measure word after 呢
  "this", 嗰 "that", 揾 "look for" and the like; and 返 "back" and 噉 "like this, then", which Qwen writes 翻 and 咁: 返
  but in the words of 翻 "turn over, translate", 噉 by its place and neighbours (before 樣, a particle or a verb, at a clause's edges), never by the reader's tone), then the
  CantoCaptions conventions' one-for-one spellings
  (`han.SPELLINGS`, 2026-11-24: 畀 "give", 唔使 "no need", 傾偈 "chat", 淨係 "only" and nine more; a Cantonese gloss's
  lines and word glosses get these and 揾 after their checks). 畀 is written but read as 俾 by the splitter and the
  reader in a transcript (`yue._analysis`; PyCantonese glues 畀 to its neighbours), so no word, reading or aligner's
  letter moves; it was right at 101 of 102 places in two human texts (CantoCaptions' Another World, UD Cantonese-HK),
  which was judged enough though one film has only 26. Measured and left out: Hong Kong's character forms (説 裏 着, the owner's to decide) and the conventions' punctuation
  (`docs/language-support.md`). Then a fourth guard: a chunk with a word only Mandarin writes (了 closing a clause, 別 "don't",
  過來 "come over"...) and none only Cantonese writes is dropped whole, as a too dense one is (Qwen wrote invented
  Mandarin over crying and shouting: `yue._MANDARIN`).
- **Timed by the aligner**, since the transcriber gives no word times (`times: aligner`): each chunk's words are aligned
  inside its span before any line is cut (`align.chunk_words`), each word as written (its characters, its numbers as
  Hong Kong speech says them), a character the model lacks an any-letter token. On two 300 s excerpts 98.8% (Another
  World) and 91.8% (The Last Dance) of word starts were within 100 ms of MAI's character times, every word
  timed, where MMS, given toneless pinyin until 2026-11-25, had 98.3% and 89.1%, with 0.9% and 3.5% untimed. A word
  still found outside its chunk, or with nothing written (a number span's words after its first), is put beside its
  timed neighbours, and no word lasts over 1.0 s plus 0.3 s for each further character. The transcript's lines are then
  cut and timed as any transcript's; one that no line of the translation overlaps, inside the dialogue of a whole
  translation, is left out when it is sounds alone (`yue.cry`: 嗯 "mm", 啊 "ah", repeated or mixed; not a call, 喂 or 嘿
  "hey", nor a sound that asks, 啊？) or all in Latin letters ("Yes.", which Qwen invents) where the translation is not:
  `transcribe.stray_lines`, 2026-11-24, 104 of the 1,251 lines of Another World's transcript. Mandarin leaves out its
  sounds alone too (`zh.cry`), and every language not written in Latin letters its lines all in them.
- **Split** by PyCantonese, Latin words and numbers kept whole, and then knowing the film's own words (above).
- **Read** in Jyutping by ToJyutping, with overrides for words it reads wrong (返 "back" faan1, 下 "a bit" haa5 after a
  verb, the particle 咯 lo3, four particles closing a clause as CantoCaptions' table reads them: 嚕 lu3; and in a
  supplied file that writes its particles as the table does, which tells their tone, every particle of the table
  closing a clause as the table reads it: 呀 aa4, 嗎 maa5; decided once for the film, `job.source_table`), and digits
  read as Hong Kong speech says them (`langs/yue_numbers.py`: 2個 "two of them" as 兩個) for the reading and the
  aligner, the text keeping its digits.
- **A film's tracks**: an audio track tagged only Chinese is Cantonese when its title says so (粤语), and, when its
  title says neither, for a viewer learning Cantonese or a series in Cantonese and not Mandarin, the form cautioning
  that the audio doesn't say until the viewer chooses; a Chinese subtitle track is written Chinese or written Cantonese, simplified or
  traditional, by its text; written Chinese is the default translation of a Cantonese film, never its spoken line;
  Wikidata's stated language decides a dub (`docs/source-selection.md`, decisions 1 and 3).

What each step was measured on, with every figure and what was not checked, is in `docs/language-support.md`
("Mandarin and Cantonese in both scripts"); no fluent speaker has checked any of it.

## Debugger

`python -m learnsubs.debug` runs a job's own code on a local film and keeps every stage's output as a bundle the
admin-only /debug page reads (`docs/superpowers/specs/2026-11-15-learnsub-debugger-design.md`). With `--relay` its paid
calls are made with the deployed site's provider key, through the relay (`learnsubs/relay.py`, `serve.relay`), as built:

- The provider key never leaves Modal: the relay adds it to what it forwards, and the local run holds only a grant's
  token, which isn't written to its environment, files or logs.
- A grant can be minted only with the deployment's admin key (`internal.debug.grant`, from `web/scripts/debug-grant.ts`).
- Its token is signed, short-lived (60 minutes by default, at most 240) and capped ($5 by default, at most $50). Only
  three provider paths (`chat/completions`, `audio/transcriptions`, `systemone`) and the CTC aligner can be called
  with it, and every request is checked field by field against what the pipeline sends, and refused unsent otherwise: a
  chat or Jev request only with the pipeline's model and fields (so no streaming, models to fall back on or plugins),
  a chat's messages only text from the user (no files, images or audio for the provider to fetch), and at most the
  max_tokens or questions it asks for; a transcription only by a transcriber the languages name, in the
  form the pipeline sends (rebuilt from the fields checked); a CTC call's pieces and columns within the model's bounds.
- Relayed spend is recorded as the site's (a spend row with no job), so it counts toward the hourly cap and its alerts,
  and the grant stops at the site's locks as jobs do.
- An answer that comes without its cost locks the grant, so a call that can't be counted can't be repeated.
- The relay is a Modal function of its own, apart from the site's endpoint, so its calls can't delay real jobs.

## Not built yet

- Accounts (Convex Auth), and per-viewer themes stored in Convex.
- MP4 subtitle tracks, image subtitles (PGS/VobSub).
- Backfilling cleanup for uploads abandoned before the 24-hour expiry mechanism was introduced.
- Hardening which audio track a film plays and is matched on. The choice is made in several places from the same
  heuristics (`web/src/lib/render/track-choice.ts` `defaultAudio`: the watch page's track and a compatible copy's, the
  next film of a watch-together session, the archive match), and has not been validated across editions of one film:
  releases that number, name and language-tag their tracks differently, carry commentary and dubs in other orders, or
  start their audio at other times. To do: a set of such editions as fixtures, one place that decides the track for
  every caller, and better heuristics where those fixtures show them wrong. Until then the watch page keeps its audio
  selector under a learnsub, as the viewer's way to correct a wrong choice.
- Switching learnsub from the player. Under a learnsub, the watch page's audio selector changes only what is heard: the
  learnsub stays the one made from its own track and is timed by that track's offset, so on another track the words on
  screen are not the words spoken and nothing corrects their timing. What a viewer changing language there wants is the
  other learnsub this file opens, where the archive has one for another of its audio tracks: offer those from the
  player and switch to one, taking its audio track, offset and translations together. That flow (finding the file's
  other entries, access to each, what a watch-together session does) is more than a track switch, and isn't built.
