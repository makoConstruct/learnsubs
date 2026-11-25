# Source selection

How learnsubs decides what a learnsub is built from and what a viewer sees: which audio, whose spoken text, which
translations and which source opens. This is the one place for the goals and the rules. It describes what the code does as of
2026-11-18. If the two disagree, fix one of them.

Terms come from `docs/superpowers/specs/2026-10-31-learnsub-layers-design.md`:

- **Family:** one audio recording of a work, an `entries` row. Each dub is its own family.
- **Source:** the spoken-language text and word timings in a family: `transcript` (transcribed) or `subtitles` (supplied).
- **Translation:** text under one source: `gloss` (very literal, generated) or `subtitles` (supplied).

## What we're trying to do

A learnsub teaches a language by connecting each word heard to the words that translate it. Everything below follows from that.

## Principles

1. **The audio is the truth.** The source must be what is said in this recording, word for word. Polish, grammar and a
   professional subtitler's skill don't count if the words differ from the audio, because the learner hears one thing and
   reads another.
2. **Supplied spoken subtitles are the best source only when they transcribe this audio.** They spell better than speech
   recognition and carry readings and names. A translation of another recording is worse than a transcript with errors.
   So a dub's subtitles are a translation until shown otherwise, even when tagged with the dub's language.
3. **Translations can be free; sources can't.** A translation is allowed to differ from the words, and human translations
   are welcome. The same subtitles can be wrong as a source and right as a translation.
4. **Nothing is attached without its video, except a gloss.** Text and timing have to be checked against the recording. A
   gloss is made from a source already in the archive. Added later, provided subtitles come only from the video being watched.
   A job can also take a subtitle file, but only alongside its video.
5. **Defaults are conservative, and don't guess between candidates.** Two plausible tracks means choosing neither. Falling
   back to transcribing costs some spelling; a wrong source spoils the whole learnsub.
6. **The viewer decides.** Defaults steer and warnings explain, but an explicit choice stands. We warn rather than block
   unless the track can't work at all, such as a signs-only track as a source.
7. **Say what things are.** Sources are labelled by kind and date, never by uploader or file name (a source the viewer
   made says so, to them alone). Viewers see whether text was transcribed or supplied, and how well it fits the audio.
8. **Layers are immutable, and nothing regenerates by itself.** Money is spent only when someone presses a button. An
   improved engine applies to new layers. A newer gloss replaces an older one for viewers; the older stays stored.

## The decisions, in order

On `/get`, decisions 1 to 3 are taken by `chooseTracks` in `web/src/lib/render/track-choice.ts`, in that order, and by
`chooseSubtitles` (decision 3 alone) once the language is chosen. Each decision names the rule that made it and the tracks
it looked at, so a debugging tool can apply the same rules as the site.

### 1. Spoken language (`/get`)

`defaultSpoken`, through `chooseTracks`, from the audio tracks' language tags. First that applies:

1. A language the series already has, then the one the viewer is learning, if a track is in it.
2. The first tagged language other than the viewer's own. A dual-audio release's dub in their language isn't what they came
   to learn.
3. Their own language.

Untagged audio leaves the language to the one being learned, or to the viewer. Language and track follow each other when
either is changed. An untagged track leaves the language alone.

A track tagged only Chinese (`chi`, `zho`, `zh`, `zh-HK`, `zh-Hant`: not `cmn`, which says Mandarin) is Cantonese when its
title says so (`audioTrackLanguage`): it holds one of Cantonese's names, the registry's `yue.names` and Intl's (粤语 and
粵語 "Cantonese", 廣東話 and 广东话 "Guangdong speech", "Cantonese"), and none of `MANDARIN_WORDS` (国语 and 國語
"national language", 普通话 and 普通話 "common speech", 华语 and 華語 "Chinese speech", "Mandarin"). A title with both,
or neither, leaves it Chinese. A `yue` or `zh-yue` tag is never overridden. The Last Dance's two audio tracks, both tagged
`chi`, are told apart this way: 粤语 "Cantonese" and 国语 "Mandarin". The Get page names each track by what it says
it is (`audioName`): Cantonese or Mandarin where its tag or title says which, Chinese where it says only Chinese. It
shows a track's title after its label where another track has the same language by its tag, normalised (`audioTitle`:
`chi` and `zh` count as one), unless the title only names the language the label names (`repeatsLanguage`), so these
two read `#1 · Cantonese · 6 ch` and `#2 · Mandarin · 6 ch`. The debugger notes such a track as `in yue, by its title`.

A track that says only Chinese (`saysOnlyChinese`: tagged so, its title naming neither) may be either, and many Hong
Kong files tag their Cantonese audio so. Where no track is tagged or titled as a Chinese variety (Cantonese today, any
added later), such a track is that variety's for a series in it and not in Mandarin (rule `series`), else for a viewer
learning it (rule `chinese-learning`), even beside a track titled 国语 "Mandarin", where the untitled one is more
likely the other variety than a second Mandarin track. Anyone else gets Mandarin, as before. Either way the spoken
language list puts the Chinese spoken languages first, and until the viewer chooses from it, or a series said, the
form cautions that the audio doesn't say which language is spoken (`make.get.languageUnknown`). A file the archive
already knows takes the language of the family found on its track, where the track fits it (`followFamily`).

A gloss into the language being spoken gets a confirmation first (`SameLanguage.svelte`), which is rarely what anyone wants.

### 2. Audio track

`chooseTracks` (`audioFor`): the first track whose tag or title names the chosen language, then the first that fits
it (`audioFits`: a track that says only Chinese fits Mandarin and Cantonese), or the first track. Choosing a language
from the list moves to the track that names it from one that only fits it (`trackForChosen`); choosing a track keeps a
language it fits. A known file opens on a track it's known for. Commentary and
description tracks are never compared with a family or used for automatic joining (`isSecondaryTrack`). In the player,
`defaultAudio` scores them down as well.

A track's language here is `audioTrackLanguage`, its title read where its tag says only Chinese (above): the Get page's
audio track (and the language it follows when the viewer picks a track, or the track it follows when they pick a
language; an untagged track is in no language there, as in `chooseTracks`), the player's (`defaultAudio`), the track a copy is compared with a family by (`compareTracks`,
`findArchiveMatch`), and the audio languages the dub test counts (`likelyDub`, where Chinese and Cantonese count as one:
a file with only a 粤语 "Cantonese" and a 国语 "Mandarin" track is not judged a dub, one with English audio beside them
still is).

What the site reports of a track to the archive, in the evidence a copy is matched by (`reportedAudioLanguage`, in
`probeMedia`), keeps what the title said: `yue` for the 粤语 track, `cmn` for the 国语 one, plain `zh` for a Chinese track
whose title says neither. A track reported as plain Chinese agrees with a Cantonese recording as well as a Chinese one
(`languagesAgree`), since the viewer may choose Cantonese for it; one reported `cmn` agrees only with Chinese, one
reported `yue` only with Cantonese.

### 3. Spoken text: subtitles or transcribing

This is the decision that matters most. The form's selector defaults as follows (`chooseSubtitles` in `track-choice.ts`,
from `likelyDub` and `defaultSpokenSubtitles`; `pickSpokenSubtitles` in `web/src/routes/get/+page.svelte` applies it):

| Situation | Default |
|---|---|
| The work's original language is known and isn't the one spoken | Transcribe |
| The work's original language is the one spoken | Its subtitle track, if exactly one plainly labelled full track qualifies |
| No original language known, and the audio has several languages | Transcribe |
| No original language known, one audio language | Its subtitle track, on the same condition |

- **Original language** is Wikidata's stated original language of the work (P364) where there is one; else the native
  titles' languages, Chinese and Cantonese counted together (a Hong Kong film's Chinese title is tagged `zh-hant`). A work
  with several counts each as original. A statement decides between the two varieties: Mandarin (`cmn`) makes Chinese
  original and Cantonese a dub, Cantonese the reverse, and plain Chinese (the macrolanguage) makes both original. A
  stated language is read by its ISO codes (P218, P220). A few that films often state have no ISO code at normal
  rank, and are read from a table in `wikidata.ts` (`CODELESS_LANGUAGES`): "Cantonese" (Q9186, whose `yue` is
  deprecated) as `yue`, and "Standard Taiwanese Mandarin" (Q262828) as `cmn` and "Taiwanese Hokkien" (Q36778) as `nan`,
  which have no ISO code at any rank, only IETF tags (`cmn-TW`, `nan-TW`). Where any stated language still has no code,
  the statement is set aside and the titles decide. A work whose stored metadata predates the statement's keeping
  (2026-11), and a new version in a family, go by titles.
  Choosing the work re-applies the default, unless the viewer has already chosen.
- **Plainly labelled** means no name, or a name that's only the language (`jpn`, `Japanese`, `日本語`). `Japanese SDH` and
  `Japanese 2` don't qualify, and two candidates means neither. Chinese is the exception: a script may stand beside the
  name, or alone (`Chinese (Simplified)`, `中文（繁體）`, `Simplified`, `繁体`), and of a simplified and a traditional track
  (`trackScript`), the default is the one in the script of where the work was made (`spokenScript`, from its countries of
  origin in its metadata, Wikidata's P495): traditional for a work of Taiwan, Hong Kong or Macau, British Hong Kong and
  Portuguese Macau included (`TRADITIONAL_COUNTRIES`), unless it was also made in mainland China (`MAINLAND_COUNTRIES`:
  the People's Republic, mainland China, China); simplified otherwise, and while no country is known. The two tracks
  are not always the same text: Link Click, a mainland show, has a traditional track localised for Taiwan (主管 where
  its speech has 领导, "boss"), so its simplified track is the one that follows what is said. On Wikidata (2026-11-23),
  Cantonese-language films give Hong Kong as their country 1,224 times, British Hong Kong 36 and Taiwan 15. When the
  file is probed, the form knows the country only for `/get?series=` and `/get?work=`, and for a new version in a
  family, whose work it reads (`api.library.work`, since an entry's identity keeps no countries); otherwise it selects
  simplified, and selects again once the work is chosen, unless the viewer has chosen a track.
- **A label only rules a track out by naming another language.** `English (日本語)` on a Japanese track, `Cantonese
  Chinese` on a Chinese one, a Chinese script on anything else or two languages at once (`简日双语`) say the tag is
  wrong. Every other full track in the language is a candidate, in tiers (`labelKind`), and a tier is looked at only
  when every tier before it is empty; two tracks in one tier are ambiguous:
  1. plain (rules `only-plain`, and `simplified` or `traditional` for a Chinese pair);
  2. qualified (`qualified`): the language's names, or none, beside words saying only where it's spoken, that it's
     subtitles, full or primary, its format or its service (`Spanish (Latin America)`, `Brazil`, `English Subtitles
     (CR)`, `Japanese Subtitle`, `German Full`): `QUALIFIERS` and Intl's region names, in English and the spoken
     languages' own;
  3. SDH (`sdh`), qualified or not (`English (UK) [CC]`);
  4. any other label (`other-label`): a group's or a translator's name, a number (`Commie`, `[FBI]`, `Japanese 2`);
  5. secondary (`secondary`): `Secondary`, `Alternative`, honorifics versions, and Chinese from Hong Kong or Macau,
     which may be written Cantonese.

  A track whose tag is wrong and whose label doesn't say so (an English `Commie` track tagged `jpn`, in *My Teen
  Romantic Comedy SNAFU* S02E04) is chosen; the job's fit check then refuses it at alignment. On the 615 files of the
  media server and the test media folder (2026-11-18), the tiers chose a track in 478 more of 1,333 file-and-language
  cases and changed one earlier choice (Terminator Salvation: `Full` over `SDH`).
- **A Chinese track's text decides between Chinese and Cantonese, once the form has read it.** Hong Kong releases tag
  written Cantonese (the spoken words) and standard written Chinese (a translation of them) alike `chi` or `zh`. A
  subtitle track whose tag or name says Chinese or Cantonese is in the one its text reads as (`trackLanguage`, from
  the track's `textLanguage`: `languageFromText` in `text-language.ts`, two distinct characters of written
  Cantonese such as 嘅 "of", 唔 "not", 佢 "he" and 哋 (plural) in its first 400 lines), and only between those two:
  text read as anything else, or not read, leaves the tag's language. The debugger notes such a track as
  `in zh, by its text` (or `yue`), and a translation chosen by rule `written-chinese` as `written Chinese, by its
  text`. It reads every text track's text before choosing, as the form does (`withTextTraits`).

  Where the text decided, a label naming either variety names the track's own language, not another one
  (`ownLanguages`): it makes the same claim as the tag the text overrode. So written Cantonese labelled 中文
  "Chinese", 繁體中文 "traditional Chinese", `Chinese` or `Cantonese Chinese` is plain, and written Chinese labelled
  粵語 "Cantonese" for the audio beside it is not ruled out. A label that says Mandarin and not Cantonese (国语,
  `Mandarin`: `namedVariety`) on text read as Cantonese contradicts the text and still names another language; one
  naming both (粤语/国语 "Cantonese/Mandarin") is plain. A label naming any other language beside Chinese
  (`中文/English`) still rules the track out, and a track whose text wasn't read is judged by its label as before.

  Written Cantonese in simplified characters is never a Cantonese film's spoken line (the design's decision D8: the
  film is transcribed). A track's script for this is the one measured from its text (`textScript`, `hanScript`)
  where its text was read as Chinese or Cantonese and showed one script, else the one its tag or label says
  (`trackScript`): 繁體 "traditional" on simplified text doesn't make it a candidate, and 简体 "simplified" on
  traditional text doesn't rule it out. Every other choice made by a track's script reads it in the same order
  (`scriptOf`): whether a file has a simplified and a traditional track (`hasScriptPair`), which of such a pair is the
  spoken line, and the translation's tie-break. A track whose text wasn't read (the player reads none) goes by its
  label, as before.

  A supplied translation's language (`subtitleLanguage`) is decided by its text the same way, where its tag, its
  track's name or its file's name (`film.zh.srt`) says Chinese or Cantonese.

  The Get page reads every text track of the file once its form shows, in one pass (`tracksRead`; about 0.8 s on a
  1.2 GB copy of The Last Dance), so its first defaults are by the labels. When the texts arrive, the spoken line and
  the translation are each chosen again, unless the viewer has chosen that one by hand (`spokenChosen`, `trChosen`;
  choosing the translation's language counts as choosing it). The same holds when choosing the work settles whether
  this is a dub or where it was made. Not while Make runs: it took the choices as they were when pressed, and what it
  sends goes by those. The spoken line chosen by default never takes the track the viewer chose as the translation.
- **Partial tracks can't be chosen as a source at all** (`isPartialSubtitle`): forced, signs, songs, karaoke, lyrics,
  typesetting, commentary and description, whatever their language tag. Nor can a track with no dialogue left after analysis.
- **Choosing subtitles on a likely dub shows a warning** (`make.get.dubSubtitles`), and the choice stands. The prompt to
  supply a subtitle file is hidden there, because it would push the wrong way.

Why dubs are singled out: on *The Ghost in the Shell* S01E01, the English dub says "Vice Minister Ito will be flying out with
me." The file's own English subtitle track, tagged `eng` and a full 309 lines, says "The Vice-Minister will be joining me on
my flight." Timed against that audio, those words would be wrong.

### 4. Cleaning supplied subtitles

Before a job starts, the browser shows what the pipeline will keep (`web/src/lib/subs/analyse.ts`, ported from
`learnsubs/ingest.py`):

- **Songs are dropped from both sides** (`song_styles`), and where they're sung isn't transcribed.
- **Signs and typesetting are dropped** (`sign_styles`), keeping dialogue that's only typeset.
- **Furigana is dropped, not read:** `ingest.as_srt` takes out furigana styles (`ruby_styles`), and Japanese cleaning
  takes out furigana written inline (`strip_ruby` in `learnsubs/langs/ja.py`). A learnsub's readings come from the
  language's tokenizer and `readings.annotate`, with one exception: a reading an SDH track writes in brackets after a
  word (切れ者(もん), 2007(トゥエンティオーセブン)) is taken out of the shown line (`shown` in the language's module) and
  kept beside `src.srt` (`src.readings.json`, by the line's text: `ingest.given_readings`). Its author wrote it because
  the word isn't said as the dictionary reads it, so it is the word's reading aid, and alignment matches the word as
  said or as written, whichever the audio fits better (`Lang.said`, `align.align_said`).
- **What SDH adds that isn't said isn't shown** (`ingest.spoken_source`, the source's subtitles only): rows shown on
  where a line at the top came or went are one line (`shown_on`); speaker labels at a row's start, and a dash before
  one, are taken out of the text (`shown`); lines of sighs and grunts alone with no translation line of their own are
  dropped (`noise`, `sounds_alone`: one the source's lines with words cover less than half of, or one that starts and
  ends with the sound over a line already on screen). The rules are the language's (Japanese has them); the trace
  records each line dropped or changed, for the debugger.
- **Direction marks are no text** (U+200E, U+200F and the like; Netflix's Japanese starts every row with one):
  `as_srt` takes them out, except from text written right to left, which keeps them on screen and is split into words
  without them.
- **The line count and styles are shown under the selector**, and the cost is estimated on the dialogue that will be kept.

### 5. Timing

- A **transcript** keeps the word timestamps that came with it (`learnsubs/source_timing.py`), except where the
  language's transcriber gives none (Cantonese, `times: aligner` in its record): its words are timed by the aligner
  inside each transcribed chunk before its lines are cut (`align.chunk_words`).
- **Supplied spoken subtitles** are timed against the audio by acoustic alignment (`learnsubs/align.py`), by one CTC
  model for every language, Meta's Omnilingual ASR (`omniasr-300m-v2` in `learnsubs/ctc/models.py`), each word given
  to it as written.
- **Supplied subtitles that are off the audio are re-timed first** (`learnsubs/sync.py`; `coarse_sync` and
  `sync_translation` in `ingest.py`): a constant delay, another frame rate, drift, and steps such as a cut or an inserted
  promo. The spoken side goes by the audio; a translation goes by the source's own lines, in the translation step, so
  subtitles added later are re-timed as a new job's are. A translation is re-timed only when it and the source each have
  at least 20 dialogue lines. The job's log says what was moved.
- **Supplied translation subtitles are then placed** (`pair.choose_placement`). The aligner finds each spoken line's
  speech, and the source layer keeps how far that is from the line's own time (its shift). Subtitles from the same
  release as the spoken ones usually share their timing and must move with those shifts; subtitles timed to the speech
  on their own must stay put. Both placements are scored by how well their line starts match the spoken lines', and the
  better is kept (the moved one on a tie). The job's log says which, with both scores (`placement:`). A gloss is
  written on the source's own lines and always moves with them; a transcript has no shifts, so nothing is chosen.
- **Supplied spoken subtitles that don't fit the audio fail the job** after alignment, before the costly pairing
  (`check_alignment`): with at least 20 lines used, under a quarter within 0.3 s of their speech, and low recognition
  confidence (their words' mean score under 0.46, `MIN_CONFIDENCE`; 0.30 until 2026-11-25). They may be for another
  cut or episode.

Each language's transcriber was chosen by measurement (`docs/language-support.md`). There's no viewer setting for it.

### 6. Translations in a new job

- **Translation subtitles** default to the fullest track in the viewer's language (`defaultSubtitles`): full or dialogue
  names are preferred, forced and signs tracks avoided, SDH slightly avoided. Of two otherwise equal Chinese tracks, the
  traditional one, wherever the film was made: nothing spoken depends on it, and traditional to simplified is the more
  exact conversion, which a reader of simplified reads it in. The plain player, which knows nothing of the film, keeps
  simplified for its own choice of a Chinese track. With none, on a Cantonese film (and a viewer whose language isn't
  Cantonese), the film's written-Chinese track is chosen (rule `written-chinese`), the traditional one of a simplified
  and a traditional pair, wherever the film was made: a Hong Kong film's Chinese subtitles are standard written Chinese,
  a translation of the speech, whose content words differ from it in 95.4% of 239 windows that hold both speech and a
  subtitle, in 6 clips of one film, The Last Dance (E5; the experiment results report's "The Cantonese path as
  measured", item 2). A Chinese track whose text was read as Cantonese is not one; a Chinese track whose text wasn't
  read, or was read as written Chinese whatever its label says (粵語 "Cantonese"), is. A partial track
  (`isPartialSubtitle`: forced, signs, songs, commentary, description) is not: it translates only some of the film,
  and the job's coverage check would drop it after it was priced. A track for the deaf and hard of hearing is full, and
  may be. A partial track in the viewer's own language is still chosen as before, when it is the only one.
  Otherwise the choice is None.
- **One track is never both lines by default.** The default translation is chosen from the tracks other than the
  spoken line's. Whenever the viewer picks the spoken line (a track, a file or none), a default translation is chosen
  again without it: on The Last Dance, picking 繁体 "traditional" as the spoken line makes 简体 "simplified" the
  translation, and picking None again brings back 繁体. A translation the viewer chose by hand stays, even on the
  spoken line's track.
- **A translation in the spoken language isn't one.** Such a track can still be picked by hand (an English track of an
  English film, or a Chinese-tagged track read as Cantonese on a Cantonese film). The translation-language list then
  has no entry selected, as it lists every language but the spoken one. Make then says `make.badSubtitleLanguage`
  before it tops up, creates or uploads anything (`fitsAsTranslation` in `languages.ts`, which `jobs.create` also
  checks).
- **A gloss** in the viewer's language is always made, even when subtitles in that language were
  supplied. This is deliberate: its literalism is useful beside a human translation, though its influence pass was 45% of
  one measured job's cost (`docs/local-debugging/2026-10-30-e2e-apothecary-s01e16.md`). The form only mentions it when no such
  subtitles were supplied.
- Both can be present, and supplied subtitles list first.
- **The source is made and published first**, then each translation from it. Supplied subtitles that cover less than half
  of the source's dialogue, or that can't be read or processed, are skipped and the job goes on with the gloss. The job
  page says why for four refusals (`subsCoverage`, `subsTooLong`, `noDialogue`, `freeLimit`); for any other error the
  reason is only in the job's log, in English. A job that publishes its source and at least one translation ends done.

### 7. Adding to a family later

| Addition | Needs | Rules |
|---|---|---|
| Gloss | Nothing but a source | One current per source and language; a newer one becomes current |
| Translation subtitles from the video | The video open on `/watch` | Text tracks from that file. A compatible copy's offset is applied, then they are re-timed and placed as in a new job (decision 5). Must cover at least half the source's dialogue time (`MIN_SOURCE_OVERLAP`, checked in the browser and the pipeline) |
| New source | The file on `/get`, in the same family | Goes through decisions 3 to 6 again, with language and track locked |

A translation belongs to one source, because its pairing is built on that source's words. Adding the same subtitles to
another source means adding them again. Nothing can be added to a source while the job that made it is still going:
its own translations may be on their way.

A new source is made on `/get`, from its Found view: the file open, matched to the family. Under the matched entry and
its sources (each with its mark and label), Found lists the spoken-language subtitles this file can add a source from,
each only where it could raise the family's best level (`versionRows` in `web/src/lib/learnsub/better-version.ts`):

| Row | Listed when |
|---|---|
| A subtitle track of the file | The family has no source from supplied subtitles (whatever its level, and one still being made counts). One row for each text track `/get` can make a version from (a Matroska file's SRT or ASS, `madeFromTrack` in `web/src/lib/subs/text-tracks.ts`: not an MP4's tx3g, which `/watch` reads) that is in the family's language and isn't partial (`isPartialSubtitle`), SDH and oddly named ones included |
| A subtitle file the viewer has | The family has no source of level 3 |

Neither is listed on a likely dub (decision 3), whose subtitles are most likely a translation, and all of it needs the
selected audio track readable. The track decision 3 would take by default is first and drawn filled, the others follow
by number, then the file. A row carries no mark and no line count: it isn't made yet. Each opens the form for a new
source in the family with that track or file as the spoken text, as if chosen there (the selector stays free, to
transcribing included); Cancel returns to Found. The rows are labelled as the form labels that choice ("{language}
subtitles"). The plain Make another version button, which opens the same form on its defaults, stands among Found's
buttons except while a track's row is listed.

The filled row is the one the notice is about (`betterVersionTrack`, the same file: the family has no source from
supplied subtitles, and decision 3 takes a track by default for the family's language and original languages). A box
with the mark of level 3 and a sentence naming the language (`BetterVersionNotice`) says so:

- on `/get`'s Found view, every time those hold: the sentence heads the rows inside the box, in the label's place, and
  Watch it is drawn outlined, so the track's row is the one filled.
- on `/watch`, under the player, with a button of its own, once per family per browser (`better-version-seen:<entry>`
  in `localStorage`; having seen it on `/get` counts). Whether to show it is decided once each time an entry opens, when
  the file's text tracks have been read; tracks that can't be read show nothing, and a guest watching together never
  sees it. The button goes to `/get?make=<entry no>` with the same file, where the form opens at once if `/get`'s own
  decision finds the track too (else the Found view stays, with what it lists).

A title's page (`/library/<id>`, for a film, an episode or another video) takes the viewer's copy too, with the same
rules. Its input ("Put your copy of this video here") reads nothing until a file is chosen; a file the visit arrived
with (from the player, or back from `/get`) is taken up without being chosen again only when `entries.byFile` knows it
for one of the title's recordings. What the page makes of the file (`copyState` in
`web/src/lib/library/your-copy.ts`):

| The archive knows the file for | The page shows |
|---|---|
| One or more of this title's recordings | Under each, across the table: Watch it (to `/watch?entry=<no>`), the rows above (`versionRows`, from the file's audio track for that recording), the notice's sentence heading them where `betterVersionTrack` gives a track, and the plain Make another version button except while a track's row is listed. A dual-audio file shows each of its recordings its own |
| Only a recording of another title, or one with no title | "Matched entry", linked to that recording. Nothing is offered to be made here |
| Nothing | A link reading Get a learnsub: to `/get?work=<id>` for a film or other video, where the title is then already chosen (the picker starts on it, with no search), or to `/get?series=<id>` for an episode |

A copy the archive hasn't seen is compared with the recordings it isn't known for, each by the file's first full
track in the recording's language (`compareTracks`; a file whose one track is untagged, with each), in one run
(`MatchCandidates` with `tracks` and no list of its own); a match is recorded and arrives through `entries.byFile`.

A row, or the plain button, goes to `/get` with the file and with the choice in the `picked` store (`picked.making`:
the recording's number, the video it was chosen for, and the track or subtitle file chosen, or neither). `/get` takes
it once on arrival, for that video only, starts the file on that recording's audio track, and opens the form for a new
source in the family on that choice when its own Found is that recording's; a file that turns out new, unreadable, or
found for another recording, drops it. A recording the file was matched to by comparing audio, not as the exact file,
has the report of a wrong match under it, as the player has. The page is kept when the address moves to another
title: what it held of the last one's file goes, and the file is considered afresh, as on arrival.

`/entry/<no>` for a recording with a title leads to the title's page, at that recording (`#entry-<no>`), in its own
place in history: the title page is where a recording is watched from and added to. A recording with no title keeps
the entry page, with its own input (straight to the player) and its link below.

Two standing links, each reading Make another version, lead to Found for a family: under the player on `/watch`
whenever a learnsub is open on a file (to `/get?entry=<entry no>`, the file going along; never for a guest, and not
while hosting a room, which leaving the page would leave), and on the entry page of a recording with no title (which
clears any file held, so `/get` asks for the video). With `entry` or `make` in its address, `/get` starts a file known
for that family on the family's audio track, so a file known for two families (a dual-audio file) shows the one asked
for; a file not known for it, or on a track it can't read, goes on as any file does. Both are taken off the address on
arrival, so a reload doesn't act on them again.

Nothing tells the browser of a source whose job hasn't published it yet: for those minutes the same track is offered
again. The form shows the cost and starts nothing by itself.

### 8. Which source opens

Each source has a level (`sourceLevel` in `web/src/lib/learnsub/level.ts`), from its kind and how well it fits the audio,
and a mark of three grey bars draws it wherever sources are listed:

| Level | What it is |
|---|---|
| 3 | Supplied subtitles that fit the audio: `sources.check.fit`, the share of lines within 0.3 s of their neighbours' shift, at or above 0.65 (`FIT_THRESHOLD`); or with no check |
| 2 | A transcript |
| 1 | Supplied subtitles that don't fit |

Supplied subtitles have no check, and so are level 3, when they were made before the check was recorded, when fewer
than 20 of their lines could be judged (`ENOUGH_LINES`), or when their words have no scores (`alignment_check` in
`learnsubs/job.py`). A transcript has no check.

The order of preference (`ranked` in `web/src/lib/learnsub/source-choice.ts`): sources with a translation in the viewer's
language first, then the higher level, then the newer. The family's language no longer matters: the check says of each
source whether it follows this audio, so supplied subtitles that fail it are level 1, under any transcript, in an original
or a dub (a dub's track can still pass it: see Known limits).

What opens (`opening`), first that applies:

1. The only source.
2. With "Always open the best version" on (`bestVersion` in `web/src/lib/picked.svelte.ts`, kept in this browser), the
   first in the order.
3. The viewer's choice for this family, kept in this browser with when it was made, unless a better source is ready
   that wasn't there when it was chosen: one that ranks above it in the order, is of a higher level, was made after the
   choice, and whose job has ended (`making` in `entries.layers`: a source is published before its translations). So a
   higher source still being made doesn't ask yet and asks once it's done, and one with no translation in the viewer's
   language doesn't ask over a choice that has one. A choice is dated by the later of the browser's clock and the newest
   source it was made among (`chosenAt`), so a browser clock running behind the server's doesn't make it look older than
   them. A choice kept before its time was recorded counts as made before every source.
4. Otherwise it asks: `/watch` shows the panel (`VersionPanel`) in the player's place, one row per source in the order,
   the first filled, each with its mark, its label and its translations, and opens nothing until one is picked. A family
   with no sources has nothing to ask of: it opens as before, and says the learnsub isn't available.

A source picked on the panel opens exactly that source, as one chosen from the chooser does (`openEntry`), and is
remembered only once it has opened. One that won't open brings the panel back with the reason, to pick another; nothing
else is tried in its place. Under the rows is "Always open the best version": ticking it keeps the preference and opens
the best. The same switch sits beside the chooser above the player, so it can be turned off once the panel no longer
shows.

When a film opens on a kept choice and it won't open, it gives way, once, to the first in the order, and is forgotten if
that opens (`openForViewer` in `web/src/lib/learnsub/open-entry.ts`). A file whose key opens no layer is told so at once,
with no other source tried.

Watching together, a guest never meets the panel: they are shown what the room has on. A room's next film
(`learnsubFilm` in `web/src/lib/cowatch/next-film.ts`) opens what `/watch` would open, or, where it would ask, the first
it would offer, with nothing asked.

The chooser appears only with more than one source. Each option starts with the mark as bars (`levelGlyphs`), then the
kind and date, then "Made by you" for a source whose job the signed-in viewer started (`mine` in `entries.layers`;
`versionLabel`); a screen reader is given the label without the bars. Switching keeps the playback position and
remembers the choice, dated as above. The design, with what the threshold was measured on, is
`docs/superpowers/specs/2026-11-17-version-quality-design.md` ("The level", "The panel").

## Which file belongs where

The audio fingerprint decides family membership, within the chosen work and language: filenames and tags only narrow what's
compared. Every copy is compared with the family's first file, never through another member. Rules and measurements are in
the layers design and `docs/library-validation.md`.

A reference's six windows are spread across the film. When a new reference finds a window that's mostly repeats, such as a
silent ending, it moves that window to the nearest place with sound (`otherStarts`). Copies read the windows the reference
lists. A browser remembers a refused reference only under the rules that refused it, so raise `REFERENCE_RULES` when these change.

## Known limits

- **A dub-only file with no work chosen looks like an original.** One audio track and no metadata gives nothing to go on. A
  job can't start without a work, but a work added by hand has no original language.
- **Wikidata can be wrong or missing.** A native title in the wrong language gives the wrong default, in either direction.
- **The warning can show on an original.** With several audio languages and no original language known, choosing the true
  original's subtitles still warns. A work from Wikidata normally settles it.
- **SDH of a dub's own language is treated like any other track.** It often does follow the dub, but it isn't chosen by
  default, and choosing it warns.
- **Original-language subtitles aren't always verbatim.** Some are condensed for reading speed. We can't detect that yet.
- **The fit check only catches clear mismatches.** Subtitles that are partly wrong pass, and so does a dub's subtitle
  track translated from the original, because its lines still sit on the dub's speech. Decision 3's defaults and warning
  are what stand against that.

## Changing this

- Any new text the viewer sees needs its exact English approved, then all 77 languages (`CLAUDE.md`).
- `web/e2e/library-creation.spec.ts` and `track-choice.spec.ts` pin decisions 1 to 3 and 6. `source-choice` has its own spec.
- `analyse.ts` and `learnsubs/ingest.py` must keep agreeing, and so must the two `MIN_SOURCE_OVERLAP` values
  (`own-subtitles.ts`, `job.py`).
