"""The pipeline as a service, for the web site: a Modal web endpoint takes a job from Convex and runs it (job.py).

POST {job_id, kind, lang, key, audioTrack?, formatVersion, target?, targetRegion?, gloss?, trLanguage?, minutes?, base?,
      inputs: {audio?, src_subs?, tr_subs?, signs?: signed URLs}, callback}
with the shared secret (PIPELINE_SECRET). `kind` is what the job makes: "entry" (a source from `audio`, and its
translations), "source" (the same, in the family of the source at `base`), or "gloss" or "subtitles" (that translation
of the stored source at `base`, with no audio; a "gloss" job given tr_subs adds those subtitles too). `lang` is the spoken language (langs/), `target` the viewer's language,
which the gloss is in (a langs.TRANSLATION_NAMES code, default "en"), `targetRegion` the region of it in whose words
the gloss is written (one of its languages.json `regions`: "TW", of "zh"; never in a "subtitles" job; without it, the
language's own), `gloss: false` on an "entry" or "source" job that makes no gloss (and then has neither of those),
`trLanguage` that of tr_subs (default "en", or `target` in a "subtitles" job; "und" if unknown),
`minutes` the audio's duration as the browser claimed it: audio much longer fails the job before any paid work.
`signs` is the film's signs, by language (signs.py), which go on the layers.
Reports go to <callback> (web/convex/http.ts) in batches {job_id, run, seq, events} (report.Reporter); layers
are uploaded to the signed URLs <callback>/upload gives, by role ("source", "subtitles", "gloss"). A job first asks
<callback>/resume what it has published, which a rerun after preemption builds on; a job that has ended (or not
started) is answered 409, and its late rerun stops there.

formatVersion 5 is the only one made: the layers, each named by an event of its own with what made it (ENGINES, built),
`source` and then a `translation` for each (`skipped` for one that failed), before `done`.

The debugger's relay (relay.py) is a web endpoint of its own in this app, `relay` (web's URL with -relay for -web): its
/relay/... routes forward a local run's provider and CTC calls with the key in the secret, against a grant's token from
Convex.

Deploy:  by CI, or ./deploy pipeline, with the CTC app (ctc/remote.py) the alignment calls
Secrets: the Modal secret "learnsubs" holds OPENROUTER_API_KEY and PIPELINE_SECRET.
"""
import json
import os
from pathlib import Path

import modal

from .ctc import models
from .job import report_job

APP_NAME = "learnsubs-pipeline"
MAX_JOBS = 4  # run_job containers at once, which bounds what a burst of jobs spends at a time; more wait their turn
# What made each stage's output, written to its layer once. Update by hand when a stage's model, prompt or parameters
# change; nothing regenerates because of it. The language's transcriber, gloss.MODEL and the aligner's model key join
# these as a job reports (source_engine, translation_engine): `modal deploy` loads this file without the packages
# gloss.py imports.
ENGINES = {
    # after the language's transcriber. lines-5: a fragment the chunks cut is joined to the next line by the pause
    # between their words (transcribe.join_fragments), and a translation's captions shown as a lyric is (in capitals)
    # are no song, and leave the audio under them to be transcribed (ingest.song_styles). lines-6: a piece still too long
    # with no mark left in it is cut at its widest pause between words (transcribe.sentence_cues, TIE_S). lines-7: with
    # spaces between words, a translation's cut at no mark moves on a word to its mark when the speech runs on (MOVE_S).
    # lines-8: nor does a cut run on after a Korean verb's connective or final ending (langs/ko.py ends_clause).
    # lines-9: nor before a word English opens a clause with, "and", "if", "who"... (langs/en.py ends_clause).
    # lines-10: a translation line of nothing but notes in brackets (a message, a caller) is on-screen text, and no
    # line's cut or hint (text.on_screen_lines, text.bracketed). lines-11: a line no line of the translation overlaps
    # is left out when it is sounds alone (嗯 "mm", 啊 "ah": the language's `cry`, Chinese's) or, in a language not
    # written in Latin letters, all in them ("Yes." in a Cantonese film: transcribe.stray_lines). lines-12: only inside
    # translated dialogue, a line of the translation within STRAY_GAP_S either side; one in Latin letters only where
    # the translation's lines are mostly in other letters; and no call alone (嘿 哎 欸 "hey") or sound that asks (啊？).
    # lines-13: and only of a whole translation (as songs are), inside a gap of its lines of STRAY_GAP_S (90 s) at most;
    # a call doubled in a clause (嘿嘿 "heh heh") is a sound. chunks-2: a chunk is cut in a gap of the translation's
    # lines at the gap's quietest 0.1 s, not its middle, at no gap under 0.3 s (nor where two lines touch), and a piece
    # under 3 s is joined to one it touches (transcribe.chunks_from_cues, joined_pieces): the clips sent change.
    # lines-14: a stretch the translation has no line over is no song when it is said faster than 0.75 of the film's
    # translated lines (transcribe.SONG_RATE: Te Karere's news over its captions' ad-break gap). lines-15: a line cut
    # where a quotation opens starts at the space before its word, so the quote mark (" «) goes with it. lines-16: a
    # song (a stretch the translation has no line over) is left out only when it closes the film (transcribe.CLOSING_S).
    # chunks-3: a window the translation marks as sung (♪, or a song style taken out) is transcribed unless it closes
    # the film, the lines it has no line for there a song (transcribe.closing_songs). capped-1: a transcriber's word
    # stretched over music or a pause ends 1.0 s and 0.3 s a letter after its start at most (transcribe.capped_words).
    # lyrics-1: a song style's lyrics in the translation, where the song doesn't close the film, are its lines and
    # hints (ingest.as_srt closes): the song's audio is transcribed and cut at them. lines-17: a song's first or last
    # line more than 8 s from the rest of it is no part of it (transcribe.apart)
    # anchors-1: a translation off the audio in pieces (a broadcast's, timed with its ad breaks in) is put on it by
    # the words it shares with the transcript before its lines support what is heard, cut the lines or leave a stretch
    # out as a song (anchors.py); a translation in one piece, or sharing too few words, is as it was. retime-1: then
    # each of its captions is put on the speech it translates, by a gloss of the transcript's own sentences in the
    # translation's language (retime.py: one more gloss, paid), before it supports or cuts; one in sync is as it was.
    # retime-2: a translation in Thai, Lao, Khmer or Burmese is matched by its words (ICU), and one in an Indic script by
    # its words whole with their vowel signs (retime.tokens), where neither matched before
    # unmasked-1: MAI-Transcribe-2's provider is asked not to mask swear words (transcribe.PROVIDER_OPTIONS: Azure's
    # profanity filter, which also took Vietnamese mong "to hope"); a word it wrote as asterisks was lost from its line
    "transcribe": "speech-filter-2 chunks-3 lines-17 capped-1 lyrics-1 anchors-1 retime-2 unmasked-1",
    # after "transcribe", where the language has `heard` (Cantonese: langs/yue.py heard). guards-1: each chunk's answer
    # cut where a unit of 1 to 6 characters loops (G1), without runs of another script (G2), and dropped whole with
    # more than 9 tokens a second (G3); 2: and dropped whole with a word only Mandarin writes and none only Cantonese
    # does, once in traditional characters (G4, yue._MANDARIN: 你別過來！ "don't come here!"); hant-yue-1: then in
    # traditional characters, s2tw and the Cantonese rules (langs/han.py to_hant, cantonese=True); 2: with 揾 "look
    # for" and the other CantoCaptions spellings (han.SPELLINGS: 唔使 "no need", 傾偈 "chat"), where 揾 was made 搵; 3:
    # with 返 "back" and 噉 "like this, then" where Qwen writes 翻 and 咁 (han.CANTONESE rules 13 and 14), which changes
    # 咁's reading from gam3 to gam2 there; 4: with 畀 "give" where Qwen writes 俾 (han.SPELLINGS), its words, readings
    # and the aligner's letters as 俾's (langs/yue.py _analysis); 5: and 噉 where Qwen writes 咁 before a verb (做 "do",
    # 講 "say" and nine more) or opening a clause before 先, 要, 可能, 可以 (han._GAM_VERB, _GAM_OPENS), read gam2 there
    "heard": "guards-2 hant-yue-5",
    # a transcript keeps the times its words came with; each line from its first timed word to its last. words-2 (here
    # and for supplied subtitles): a Chinese film's lines are split into words knowing its own (vocab.py: the names its
    # translation spells and gloss.MODEL lists, the model's verdict on each word jieba guessed, a name read as it is
    # spelt, and in a transcript a name written one way); other languages' words are as they were. words-3: a number's
    # thousands are grouped as its language writes them (Hebrew 5,000, German 5.000: spaced.spell_numbers), in the
    # letters the aligner is given and Korean's romanisation shown. han-1 (here and for supplied subtitles): a Chinese
    # source records the script its lines are in and carries them in the other (layers.py, langs/han.py: OpenCC 1.4.2's
    # t2s with 著 as the particle 着, or s2tw alone). transcriber-timestamps-2: a word the transcriber gave no length
    # (start == end: ElevenLabs Scribe's particles, Māori's "e", "i") is timed at that instant, and its line with it,
    # where its line was left untimed (source_timing._timed)
    "align-transcript": "transcriber-timestamps-2 frames-1 words-4 han-1",
    # after the aligner's model key (and marker), for a transcript with no word times of its own (Lang.times "aligner":
    # Cantonese's, one segment of text a chunk). chunks: each chunk's words aligned inside it, its span the path's
    # bounds, with <star> ends; a word found outside it, or with no letters for the model, put beside its neighbours
    # in order; every word, timed or not, ending no later than 1.0 s after it starts and 0.3 s more for each further
    # character it says (align.chunk_words, spread, longest_s). 2: before its lines are cut, which are then cut and
    # timed as a transcriber's words with times of their own would be (1: the lines were cut first, on times shared by
    # letters, and each run of chunks they spanned aligned together). frames, han: as above. words-4 (here and for
    # supplied subtitles): a Cantonese film's lines are split into words knowing its own too (vocab.py with
    # langs/yue.py: its names, and the model's verdict on each word PyCantonese guessed, asked about alone), and here
    # a word so cut out of a word the aligner timed takes its characters' share of that word's time
    # (source_timing.by_character); Mandarin's and every other language's words are as they were. 5: a word lying
    # across two guesses side by side that are each cut in parts is one (正|仆 and 街|嚟|㗎: 仆街 "bastard"), where
    # the rarer character at the join is seldom a word alone and the word starts with no measure word (yue._across).
    # letters-1 (here and for supplied subtitles): a Cantonese character pypinyin has no reading for is given letters
    # in pinyin's (langs/yue.py _unread: 嗰 "that" ge, as pypinyin reads it before t2s makes it 𠮶; 㗎 gaa3 ga, its
    # Jyutping as pinyin spells it; 𠸏 as 嘅 kai), and is timed by the aligner, not put beside its neighbours.
    # words-6 (here only): with a translation into written Chinese, a name of the transcript is written as a line of
    # the translation near it writes a stretch as long that sounds the same, toneless with n and l and codas by manner
    # one (鬼之牙 as 鬼之芽: vocab.as_translated, yue.sounds); for supplied subtitles words-6 is the particle table
    # (below), and their names are as they were. words-7 (here and for supplied subtitles): with a translation into
    # written Chinese, the names the model lists from its lines and the terms it quotes twice or more are words of the
    # film where its lines write them (人鬼 "human-ghost": vocab.quoted, accepted), and here a stretch that sounds like
    # one of them near a line of the translation that writes it is written so, whether or not the transcript's names
    # held it (vocab.heard_as)
    # words-8: such a stretch is never a word the splitter knows, nor cuts into one (零售 "retail" stays, though
    # HKCanCor lacks it: yue.lexical), though it still counts as a way the name may be written near that line, so a
    # same-sounding stretch beside it is not rewritten (零售 keeps 零收 "zero takings" as heard; HKCanCor's dictionary
    # words alone don't count); and (here and for supplied subtitles) a name of the translation's list that
    # holds another of it is a name too where 2 characters or more remain (人鬼大神 "Human-Ghost Great God"); a term is
    # what two lines or more quote, the innermost quote, of either width, without its end's punctuation.
    # chunks-3: a word the aligner timed takes the spec's tail before it is capped, and a word put beside its neighbours
    # takes none and no longer runs on to the next (align.chunk_words; 播緊紅隧, one of The Last Dance's 4 capped words,
    # had ended 0.16 s past its cap). any-1 (here and for supplied subtitles): every language aligned by
    # omniasr-300m-v2, given each word as the model writes it in the language's own script (Word.written: numbers
    # spelled out as said), a character it has no token for and every digit an any-letter token, each letter scored
    # among the film's own with the blank left out and each word ended the spec's tail past its last letter
    # (ctc/models.py, ctc/engine.py); until then MMS, given each word's a-z romanisation, and reazon-ja for Japanese.
    # On 14 films (2026-11-25, against the transcriber's word times) 93.9 to 99.8% of a film's word starts were within
    # 100 ms, where the aligners before it gave 88.7 to 99.4%; a word the model has no characters for, hidden from it
    # in a test of a tenth of the words, started within 100 ms in 84.3% (English), 93.3% (Chinese) and 92.5% (Korean)
    # of cases
    "align-chunks": "chunks-3 frames-1 words-8 han-1 letters-1 any-1",
    # after the aligner's model key. shown: the supplied lines as they are said (no speaker labels, readings, lines of
    # sounds alone or repeats: ingest.spoken_source; 3: nor a line the coarse sync puts mostly before the audio starts,
    # nor Chinese signs in brackets, lyric rows and speaker dashes; 4: nor lines of credits at the file's start or end,
    # ingest.credits, nor in a language written with spaces a note in square brackets or one in parentheses after a
    # row's sentence, spaced.shown; 5: what is left reads as the file writes it, a lone row without its dialogue dash, a
    # dash spaced as the file spaces it where a label went, one ellipsis where a sound broke a row off);
    # frames: each line from its first found word to its last (2: the words looked for around the middle of the shifts
    # that fit the line, not the first; 3: which lines are held to their cues, ctc/engine.py align_lines: a line's end
    # checked against the next line as that one ends up, and an earlier line's words counted up to its own cue's end,
    # and a line unheard after its cue looked for inside it; 4: a line held back from the next line's words is looked
    # for no earlier than its own cue, and the line before it ends where it then starts; 5: two lines the file keeps
    # apart don't overlap as found, the one outside its own cue held; 6: a line the model didn't hear at the shift that
    # fits it best, or a sung one, votes in the shifts' running median as the heard lines around it do, not for its own
    # shift: ctc/engine.py estimate_offsets; 7: a last word the model didn't hear, found past its cue and into the next
    # line's cue, is looked for inside its own); words, han, letters: as for align-chunks (words-6: a supplied Cantonese
    # file that writes its particles as CantoCaptions' table does, job.source_table, has each of the table's particles
    # closing a clause read as the table reads it, langs/yue.py follows_table; words-7: a written-Chinese
    # translation's names and terms are words of the film, but the lines are never rewritten; words-8 as there).
    # Rule 14's extension to 咁 before a verb or opening a clause before 先, 要, 可能, 可以 (han._GAM_VERB, _GAM_OPENS)
    # reaches supplied simplified Cantonese subtitles too, their readings (yue._analysis) and traditional rendering
    # (layers._han_rendering); not bumped, since no run of that extension is on main. any-1: as for align-chunks.
    # shown-6: a WebVTT file's character references are read as the characters they name (ingest.read_subtitles).
    # songs-1: a song style's lyrics in the source are its lines where the song doesn't close the film (ingest.as_srt)
    # shown-7: in a language written with spaces, a correction in parentheses that opens with * is not shown wherever
    # it is in a row ("frá þessa (*þessari) könnun": spaced.shown), and a few words under a row with a credit word are
    # the credits' too ("Svensktextning: Per Lundgren / Iyuno för UR": ingest.credit_line). words-9 (here and, as
    # words-4, for a transcript with its transcriber's times): in a language written with spaces, two words an
    # ellipsis links with no space are two ("Og...fyrir", "Han...är": spaced.tokenize); two dots inside a word stay
    "align-subtitles": "shown-7 songs-1 frames-7 words-9 han-1 letters-1 any-1",
    # after gloss.MODEL: the aids an LLM writes (Lang.asks), during alignment. matres: a Hebrew form that leaves out a
    # vav or yod the subtitle spells has it put back, not dropped (readings._matres); stress: a stress mark is one acute
    # on a vowel of each part of a word of more than one vowel, none beside ё (readings._stress); rr: Korean's line under
    # is the Revised Romanization as said (langs/ko_roman.py), not the aligner's uroman. prompt-2: names read as names;
    # Hebrew's transliteration in one scheme (kh, ts) and its points on the word's own letters
    "readings": "prompt-2 matres-1 stress-1 rr-1",
    # after gloss.MODEL. turns: a supplied line of two speakers is given with a dash before each turn (gloss.turns);
    # 2: a Chinese or Cantonese one too, whose dashes the shown line leaves out, from the turns they marked in the
    # file (zh.turns, kept beside src.srt by ingest.as_srt for the job that read the file: ingest.given_turns).
    # prompt-2: grammatical English in English word order, slang by its sense, names as names (a Taiwan gloss's people's
    # names in Chinese characters, never in Latin letters), a character's tics kept; 8 lines before a batch and 3 after
    # it. prompt-3: a gloss of Cantonese or Mandarin lines, except one into Chinese, is told a sentence particle is
    # grammar, never to be romanised (gloss.GRAMMAR); every other source's requests are as they were. script-1: a
    # Chinese batch with more characters only its other script writes (traditional for simplified) than only its own
    # does is asked for again (langs.wrong_script, langs/han_scripts.json).
    # script-2: and the layer of a Chinese gloss records the script it is in and carries its lines in the other, as a
    # source does (han-1), with its word glosses converted one at a time. variety-1: a Cantonese batch cantonesedetect
    # doesn't label Cantonese is asked again, and the last such answer is kept (langs.judge_variety). spell-yue-1: a
    # Cantonese gloss's lines spelt as CantoCaptions writes them (langs/han.py cantonese_spellings: 揾, 唔使, 傾偈); 2:
    # and 畀 "give" for 俾.
    # han-1: a batch in Latin script with a Han character in a line is asked again, and the answer with the fewest
    # such lines is kept (langs.stray_han). particles-1: an English batch of Cantonese lines with a sentence particle
    # written as a romanised syllable that is no English word (gaa, laa, zaa3) is asked again the same way, the answer
    # with the fewest such lines kept after the fewest Han ones (gloss.particles, langs.yue.romanised). particles-2:
    # and one with ah, ha, la, lo, wa, ja or meh, each only for its own particle in the line, set off by a comma or
    # after a name called. particles-3: a tone digit only on a syllable in lower case closing a clause or before
    # another (not LO3, Bo3), an apostrophe before a letter ends no clause, a sound repeated (la, la, la) is singing,
    # and a particle's character doubled inside a word (啦啦隊 "cheerleaders") closes nothing.
    # names-1: a gloss of Chinese or Cantonese lines into a language in Latin letters writes the film's names one way:
    # a table of their forms, asked three times and taken by two agreeing (gloss.names_table, of the job's
    # vocabulary.json), and each batch told the rows of the names in its lines and context; every other gloss's
    # requests, and a batch with no such name, are as they were. The gloss layer's word glosses follow its lines, so
    # their output changes with them, but their own request ("glosses") does not. names-2: a form that can't be a
    # name's (a letter not Latin, the name itself, a line break, → or ;, over 40 characters) counts for nothing; only
    # usable askings are cached; an ordinary word a transcript line was rewritten to gets no row; a form's leading "the"
    # left out (the table's request is names-1's, its answers the same). names-3: the "the" is kept, in lower case
    # ("the Beyond": left out, "went to Beyond"), and a batch told to write a form "with or without its article and in
    # the plural as the sentence needs"; a form may hold only Latin letters, digits, spaces and ' ’ ʻ ʼ - . ·, and is
    # spelt as most agreeing askings spell it; an unusable asking is asked again under its next seed (+10, +20)
    "gloss": "prompt-3 turns-2 script-2 variety-1 spell-yue-2 han-1 particles-3 names-3",
    # words: a short gloss of each spoken word of a translation's units, in the translation's language, by the line
    # gloss's model (wordgloss.py); supplied subtitles get them as a gloss does. words-2: a Japanese or Chinese word
    # that plays several roles (の, 的, 了) is asked about with the roles to choose between, told as the translation's
    # language has them written (langs/noted.py). script-1: a Chinese translation whose lines are in the script its
    # glosses weren't asked for in (a film's traditional subtitles, glossed in simplified) stores them in its own, as
    # its lines are (layers._han_script); until then they were stored as they came. words-3: Cantonese's words of
    # several roles (嘅, 㗎, 啊, 啦 and the other sentence-final particles) are asked about with their roles too.
    # mend-1: a noted word's label the request was told, written in another form (［断定］, 断言, 的[修饰]), is taken as
    # that label (wordgloss._mended). spell-yue-1: then a Cantonese word gloss is spelt as CantoCaptions writes it,
    # as its line gloss is (langs/han.py cantonese_spellings: 揾, 唔使, 傾偈; 2: and 畀 "give" for 俾). han-1: an answer in Latin script with a
    # gloss of Han characters alone is asked again as one with labels in English is (wordgloss._stray). script-2:
    # supplied Chinese subtitles' word glosses are asked for and checked in the script their lines are in
    # (langs.translation with their lines), stored as they came, and mended as Taiwan's where traditional; until then
    # a traditional track's were asked for in simplified, and the batches the model answered in traditional dropped.
    # copies-1: a Cantonese film's answer in Chinese that glosses half or more of the words only Cantonese writes as
    # themselves (咗 "(done)" as 咗) is asked again as one in another script is (wordgloss._copying); copies-2: only an
    # answer with 7 or more such words, not counting those standard Chinese writes too (關係, 嘛, 咪), and the last
    # answer taken without its lines in another script and those copying 2 or more such words, whichever it failed.
    # copies-3: an answer with 3 or more such words is judged.
    # written-1: a Cantonese film's word glosses in Chinese are asked for in standard written Chinese (書面語), a word
    # only Cantonese writes glossed with the written word, never itself (wordgloss._prompt); other pairs' requests as
    # they were
    "glosses": "words-3 script-2 mend-1 spell-yue-2 han-1 copies-3 written-1",
    # idioms: a gloss's spoken lines Jev judges largely idiomatic or more (idiom.judge, 10 lines a request) get a
    # natural translation beside the gloss, the supplied subtitles' line where it fits the line alone (idiom.fitting,
    # then Jev: idiom.fits), else the gloss's model's, and scored against the line as a translation is (idiom.py).
    # idioms-1: as first calibrated (2026-11-30), but given an idiom line only from a score of 2/3, which flagged 0.6% of
    # the calibration's lines and no textbook idiom; idioms-2: from 0.5, a score that rounds to Largely idiomatic
    "idioms": "idioms-2",
    # credits-1: a translation's lines of credits at its file's start or end are not translations (ingest.credits).
    # overlap-3: a translation line of nothing but notes in brackets (a message, a caller, a sign: text.bracketed) is
    # paired only with a source line said mostly under it, and else stands alone (pair.SAID_UNDER). vtt-1: a WebVTT
    # translation's character references (&nbsp;, &amp;, &#8212;) are the characters they name, not text
    # (ingest.read_subtitles). lyrics-1: a song style's lyrics are translation lines where the source has a line
    # under them (ingest.as_srt, lyrics_without_source): a song the source keeps keeps its translation
    # anchors-1: a supplied translation off the audio in pieces is put on it by the words it shares with the source
    # before it is synced to the source's line starts (anchors.retime_translation). after-1: and its lines whose middle
    # is after the audio's end, once on its timeline, are dropped (sync.drop_after). retime-1: a transcript's supplied
    # translation has each caption put on the speech it translates by the gloss step 1 made of the transcript's
    # sentences, before it is synced and paired (retime.retime_translation). retime-2: as transcribe's
    # linked-1: in a translation written with spaces, two words an ellipsis links with no space are two
    # ("page...not": text.tokenize_tr), as in the source
    "pair": "overlap-3 credits-1 vtt-1 lyrics-1 anchors-1 after-1 retime-2 linked-1",
    # merge: which neighbours are merged as crossed (influence.merge_crossed: 2, both answers weighed; 3, never a gloss's
    # lines, nor a line that opens by repeating the one before it). claims: each word is asked which word of the other
    # side it is aligned with, both ways, and the pairs the answers claim are kept (influence.directions, claims.py).
    # hosts: each word that shows no pair is given a word of its own side it serves, by its language's rule or a
    # question, and the hosts it is sure of join words into the unit's groups (influence.hosts, groups.py)
    "influence": "jev-latest ctx_claims hosts merge-3",
}

# uv.lock's versions (tests/test_pins.py); fastapi isn't in the lock: only the endpoint uses it. certifi is pinned so
# the image is rebuilt when its CA bundle changes.
TORCH = ("torch==2.14.1", "torchaudio==2.11.0")
PACKAGES = ("transformers==5.18.0", "huggingface-hub==1.33.0", "fugashi==1.5.2", "unidic-lite==1.0.8", "pykakasi==2.3.0",
            "pysubs2==1.9.0", "numpy==2.5.3", "soundfile==0.14.0", "httpx==0.28.1", "certifi==2026.10.19",
            "num2words==0.5.14", "uroman==1.3.1.1", "jieba==0.42.1", "icu4py==1.1.0", "pypinyin==0.55.0", "cn2an==0.5.24",
            "OpenCC==1.4.2", "kiwipiepy==0.24.1", "kiwipiepy-model==0.24.0", "ko-pron==1.3",
            "pycantonese==5.0.0", "rustling==0.9.0", "ToJyutping==3.2.0", "cantonesedetect==1.1.2",
            "cryptography==50.0.2", "fastapi[standard]==0.142.2")

app = modal.App(APP_NAME)


def skip_source(path: Path) -> bool:
    """Files of the learnsubs package the images leave out: all but the Python and the language registry
    (langs/languages.json). Modal's default keeps only .py files."""
    return path.suffix not in (".py", ".json") or "__pycache__" in path.parts


image = (modal.Image.debian_slim(python_version="3.12")
         .apt_install("ffmpeg")
         .pip_install(*TORCH, index_url="https://download.pytorch.org/whl/cpu")
         .pip_install(*PACKAGES)
         .add_local_python_source("learnsubs", ignore=skip_source))
secret = modal.Secret.from_name("learnsubs")


BUILD = Path(__file__).with_name("build.json")  # the deploy's (web/scripts/deploy-release.ts), and not in git


def built() -> dict:
    """The commit the deployed code was made from, for each layer's event: {"commit": sha}, with "-dirty" after it when
    the deploy shipped changes not in it (./deploy from a working tree); {} where nothing deployed it (tests, the
    debugger). With ENGINES it says what made a layer: ENGINES what changed, the commit exactly what ran."""
    try:
        return {"commit": json.loads(BUILD.read_text(encoding="utf-8"))["commit"]}
    except FileNotFoundError:
        return {}


def align_engine(lang, how: str = "align-subtitles") -> str:
    """What timed subtitles the viewer supplied (or, how="align-chunks", a transcript with no word times of its own):
    the aligner's model key (and its marker, when the way it hears the audio has changed), and how their lines were
    framed."""
    spec = models.for_language(lang.code)
    return " ".join(filter(None, (spec.key, spec.marker, ENGINES[how])))


def source_engine(lang, transcribed: bool) -> dict:
    """What made a source layer, by stage."""
    from .gloss import MODEL
    if not transcribed:
        align = align_engine(lang)
    elif getattr(lang, "times", None) == "aligner":  # a Lang, or a test's stand-in without it
        align = align_engine(lang, "align-chunks")
    else:
        align = ENGINES["align-transcript"]
    heard = (ENGINES["heard"],) if getattr(lang, "heard", None) else ()  # a Lang, or a test's stand-in without it
    return {**({"transcribe": " ".join((lang.transcriber, ENGINES["transcribe"], *heard))} if transcribed else {}),
            "align": f"{align}; {MODEL} {ENGINES['readings']}" if any(lang.asks) else align}


def translation_engine(kind: str) -> dict:
    """What made a translation layer, by stage: supplied subtitles have no gloss stage; either kind's words are
    glossed."""
    from .gloss import MODEL
    return {**({"gloss": f"{MODEL} {ENGINES['gloss']}", "idioms": f"jev {MODEL} {ENGINES['idioms']}"}
               if kind == "gloss" else {}),
            "pair": ENGINES["pair"], "influence": ENGINES["influence"], "glosses": f"{MODEL} {ENGINES['glosses']}"}


@app.function(image=image, secrets=[secret], timeout=6 * 3600, cpu=4, memory=8192, max_containers=MAX_JOBS)
def run_job(job: dict):
    report_job(job)


@app.function(image=image, secrets=[secret])
@modal.asgi_app()
def web():
    from fastapi import FastAPI, Header, HTTPException
    api = FastAPI()

    @api.post("/")
    def submit(job: dict, authorization: str = Header("")):
        if authorization != f"Bearer {os.environ['PIPELINE_SECRET']}":
            raise HTTPException(status_code=401)
        run_job.spawn(job)
        return {"accepted": job["job_id"]}

    return api


# The relay, apart from web so its traffic never holds up the site's job submissions. It holds a provider call for up to
# relay.PROVIDER_TIMEOUT_S with its spend reports around it: past Modal's default 300 s. Calls run at once (relay.py
# says how many a debugging run makes). Memory for 32 at relay.CAPS: a CTC request at its 64 MB holds about 230 MB at
# its peak (the body, its JSON's strings, the decoded FLAC and Modal's copy of them for the call), a transcription about
# 200 MB (the body, the clip read back from its parsed form, and the body rebuilt from that), a text request a few:
# 32 x 230 MB and the process's own half a GB. At most 2 containers bound what a token can have in flight (64 calls):
# one's 32 inputs hold a debugging run's calls at once, and the second takes the rest if all its stages overlapped.
@app.function(image=image, secrets=[secret], timeout=600, memory=8192, max_containers=2)
@modal.concurrent(max_inputs=32)
@modal.asgi_app()
def relay():
    from fastapi import FastAPI

    from . import relay as routes
    api = FastAPI(docs_url=None, redoc_url=None, openapi_url=None)  # nothing but the routes
    pipeline_secret = os.environ["PIPELINE_SECRET"]
    api.include_router(routes.router(pipeline_secret, os.environ["OPENROUTER_API_KEY"], post=routes.http_post,
                                     report=routes.convex_report(pipeline_secret), spawn=routes.spawn_ctc,
                                     poll=routes.poll_ctc, site=os.environ.get("CONVEX_SITE_URL")))
    return api
