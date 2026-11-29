# Transcribing the primary languages

How each of the 28 spoken languages (`spoken` in `learnsubs/langs/languages.json`) should be transcribed, timed and scored. Measured on
2026-10-20. Data, scripts and cached API responses are in `work/langeval/` (git-ignored):

- `whisper/`: transcription on FLEURS
- `jev/`: influence scoring
- `research.md`: alternatives, aligners, tokenizers and reading aids, with sources

## Two problems found in production

1. **The OpenRouter account ran nearly empty** ($9.73 of $10 used; topped up to $60 on 2026-10-20). The account
   balance, not the key's own $50 limit, is what binds, and audio requests need at least $0.50 of it (HTTP 402
   otherwise).
2. **Whisper on OpenRouter mostly runs on a broken provider.**
   - About 90% of `openai/whisper-large-v3-turbo` calls are served by DeepInfra. Its output silently drops words
     and phrases: "boiling water for a minute is  and other several minutes", where the speaker said "is enough,
     in others".
   - It returns empty text for some clips, and adds made-up subtitle-credit phrases ("Altyazı M.K.", "Продолжение
     следует…") that were never spoken.
   - Groq serves the same model correctly. OpenRouter ignores provider routing for transcription, so this can't be
     fixed by pinning a provider.
   - Today's Japanese and French transcripts are affected: 11% WER as routed, against 6% when Groq serves the same
     model.

## Transcription

Each model got 25 FLEURS clips per language (clean read speech, so film dialogue will score worse), sent with the
pipeline's own request parameters. Figures are WER %, except CER % for zh and ja; lower is better.

| lang | Whisper turbo, as the pipeline gets it | turbo on Groq | gpt-4o-transcribe | Scribe v2 | MAI-Transcribe-2 |
|---|---|---|---|---|---|
| zh | 4.4 | – | 1.8 | – | **1.1** |
| ru | 6.1 | – | 4.6 | – | **2.2** |
| ar | 9.9 | – | 6.4 | – | **4.7** |
| en | 20.5 | 6.2 | 2.7 | – | **2.1** |
| hi | 49.7 | 31.3 | 21.4 | 14.2 | **7.4** |
| ur | 21.5 | – | 13.6 | 14.5 | **8.9** |
| fa | 31.3 | – | 10.4 | 48.2 (7.5 without one clip of gibberish) | **7.7** |
| es | 3.8 | – | 1.0 | – | **1.0** |
| ko | 12.0 | – | 6.6 | – | **3.9** |
| tr | 15.0 | 13.0 | 3.1 | – | **1.6** |
| he | 27.5 | 27.0 | 18.5 | 12.1 | **9.0** |
| uk | 26.9 | 10.1 | 4.5 | 3.1 | **4.3** |
| id | 9.6 | – | 4.7 | – | **0.9** |
| pt | 5.3 | – | 2.2 | – | **2.4** |
| ja | 11.4 | 6.4 | 2.8 | – | **2.2** |
| fr | 11.0 | 5.4 | 1.4 | – | **1.2** |
| de | 5.6 | – | 3.0 | – | **1.5** |
| sw | 42.7 | 41.2 | 14.2 | 8.5 | **9.0** |

How to read the columns:

- **Whisper turbo, as the pipeline gets it:** OpenRouter mixes providers, mostly DeepInfra.
- **turbo on Groq:** the same clips, limited to the 14–21 per language that Groq happened to serve.
- **MAI-Transcribe-2:** all 25 clips per language. No empty outputs and no invented phrases. Microsoft serves it
  itself (Azure is its only OpenRouter provider), and our scores are no worse than Microsoft's published FLEURS
  figures (for example 2.8% WER for French, 4.5% for Chinese), so OpenRouter isn't serving a degraded version.

Timestamps matter because `transcribe.py` asks for `verbose_json` with word and segment times. Through OpenRouter:

| model | timestamps through OpenRouter |
|---|---|
| MAI-Transcribe-2 | words and segments (tested on Hebrew) |
| Qwen3-ASR | words and segments, but it doesn't support Hebrew, Ukrainian, Urdu or Swahili |
| Scribe v2 | words and segments, but it answered "[müzik]" to a clear Hebrew clip in the timestamp test |
| gpt-4o-transcribe, gpt-transcribe | text only, no timestamps |

Prices per hour of audio: Whisper turbo about $0.01, MAI $0.10, Scribe v2 $0.22. A film costs at most $0.45 even
with the dearest of these, which is small next to Jev's ~$0.5 per film.

**Decision (2026-10-20): every language uses MAI-Transcribe-2** (`learnsubs/transcribe.py`).

- It was the most accurate model tried in almost every language, with no empty or invented output, and it returns
  the word and segment timestamps the pipeline uses.
- OpenRouter can't pin a transcription request to a provider. Every routing field tried, in form data and in a JSON
  body, was ignored, so Whisper there means mostly DeepInfra.
- MAI gives Japanese word times per character and writes no spaces. Cue splitting therefore moves a break to a word
  boundary from the language's tokenizer.
- Still to do: check it on real film dialogue with `transcribe.compare()` against films that have native subtitles.

Exceptions to evaluate:

- **Hebrew:** compare MAI with `ivrit-ai/whisper-large-v3-turbo` on Modal, and with Scribe v2 (12.1% WER).
- **Arabic:** films are mostly in dialect, which FLEURS doesn't cover. Cohere Transcribe Arabic (open, can run on
  Modal) leads the dialect leaderboard at 25.9% WER against Whisper's 36.9%.
- **Urdu:** MAI writes the Arabic forms of ي and ك. Normalize them to the Urdu letters.

## Transcription beyond FLEURS (2026-10-20)

FLEURS is clean read speech, and the models may have been tuned on it, so two independent checks followed.

**Real film audio:** `work/langeval/film/`, Evangelion 3.33 only. The reference is its Japanese subtitle track
for deaf and hard-of-hearing viewers, which follows the speech almost word for word. Twelve stretches of 2–3
minutes, each sent whole, in pieces of up to 25 s cut at quiet points. Character error:

| | CER | ignoring kanji/kana spelling |
|---|---|---|
| MAI-Transcribe-2 | **11.3%** | **6.1%** |
| Scribe v2 | 14.8% | 10.3% |
| Qwen3-ASR | 21.8% | 13.4% |
| Whisper turbo, as routed | 35.3% | 25.2% |
| gpt-4o-transcribe | 44.2% | 41.9% |

- Whisper put "ご視聴ありがとうございました" over music 38 times.
- gpt-4o-transcribe drops whole lines.
- The pipeline's speech detection (Silero) misses speech under music: in the loudest stretch it found 15% of the
  subtitled speech. With the pipeline's own chunking, MAI's CER is 28.6%. See "Next" below.

**Unscripted speech in every language:** `work/langeval/spontaneous/`. About 20 clips per language, from podcasts,
TV, films and parliament (WenetSpeech, Casablanca dialect TV, Filimo Persian films, mTEDx, KsponSpeech, KAN and
others). Ukrainian and Indonesian had only read speech (Common Voice). Differences under 2–3 points are noise.

- MAI is first or tied in about 12 of 18 languages, and clearly best in dialectal Arabic (CER 12.6 against 15.3 for
  Scribe and 30.7 for Whisper) and Hindi (WER 9.9 against 16.9).
- Its error is 2–5 times its FLEURS figure.
- **Persian is the exception.** On Filimo film dialogue, Scribe v2 scores WER 38 / CER 19 against MAI's 57 / 27.
  When Persian becomes a spoken language, use Scribe for it, and strip Scribe's audio-event tags ("[music]",
  "[outro jingle]").
- Swahili leans to Scribe too (WER 14.6 against 19.2), but within noise of MAI on FLEURS. Re-check on real films.
- gpt-4o-transcribe deletes 18–59% of conversational audio in every language. It isn't a candidate anywhere.

**Speech detection replaced (2026-10-20).** Silero VAD is gone. Everything louder than -60 dBFS is sent to the
transcriber (`transcribe.detect_sound`), and only segments over silence are dropped. On the Evangelion windows that
sends 98% of the audio, every subtitled line falls inside a chunk, and none of MAI's segments are rejected. Cost:
about $0.06 more per 90-minute film.

## Influence (Jev)

**Jev is good in every language, so no alternative is needed.**

- **Test sets:** 14 subtitle-like pairs per language, the same English meanings in each. 11 are taken from Tatoeba
  where it had them; the 3 idiomatic, non-literal ones were written for this.
- **Answer key:** written by the evaluating agent. Its Japanese key gives Jev 92.6%, close to Jev's 93% on the human
  Japanese gold, so the key looks comparable to a human one.

Top-1 is how often the source word Jev scores highest for an English word is the right one:

| lang | top-1 | lang | top-1 | lang | top-1 |
|---|---|---|---|---|---|
| zh | 98.9 | ko | 96.2 | id | lost |
| ru | 97.8 | tr | 95.8 | pt | lost |
| ar | 95.1 | he | 99.0 | ja | lost |
| en→es | 98.8 | uk | 98.9 | fr | 99.0 |
| hi | 100 | ur | 100 | de | lost |
| fa | 100 | es | 97.1 | sw | lost |

- The figures for id, pt, ja, de and sw are lost: from this table's first commit those five cells held MAI's FLEURS
  error rates from the transcription table above (1.1, 2.2, 4.7, 7.4, 7.7), and the run's output wasn't kept. The
  Japanese key gave Jev 92.6%, as said above.
- Clitics (ar, he, fa), agglutination (tr, ko, sw) and German compounds were scored right almost every time.
- The usual miss is two English words, such as both "I"s in "I swear I'll kill you", given to the one explicit
  pronoun rather than to the verb that carries the person. It looks fine on screen.
- Chinese needs real word segmentation (jieba). One word per character gives the same top-1 but blurrier scores
  (Pearson correlation with the key 0.92 → 0.82), and a mix-up between 车 in 火车站 and 车钥匙.
- The run cost $0.15.

## The site in every language (2026-10-24)

The site's 697 messages were translated into all 76 other languages by DeepSeek V4 Flash
(`web/scripts/translate-catalogue.ts`) for $0.35 in total. Every message kept is checked to parse and to take the
same arguments as its English (plural forms follow each language's rules: Arabic gets zero/one/two/few/many/other).
Spot checks of Arabic, Chinese, German, Hebrew, Japanese, Russian and Thai read naturally; language names inside
sentences ("перевода на {language}") can come out in the wrong grammatical case.

- **Georgian** was written by hand (by Claude, 2026-10-24): DeepSeek answered 422 of its messages in Russian or
  another script and others in garbled Georgian, so none of its output was kept. `messages/sources/ka.json` records
  the English each message was written from, so the script leaves them alone until the English changes.
- A script check over every catalogue (each message's letters against its language's script) found three more stray
  characters, fixed by hand: a Cyrillic е in Bosnian and Croatian "aliase", a Han character in a Lao sentence.
  It can't see a wrong language written in the right script, or garbled text in it.
- **All 76 were then read message by message and corrected by Claude (2026-10-24).** None was clean; most needed
  150–300 messages rewritten, and Albanian, Irish, Mongolian, Lao, Khmer and Burmese were rewritten in full (Serbian
  had been in Latin script). The generator was removed: translations are written and reviewed by hand (CLAUDE.md).
  Least sure: Burmese, Lao, Pashto and Basque, then Zulu, Albanian, Irish, Mongolian, Amharic, Kyrgyz and the South
  Indian languages. Nobody fluent has reviewed them yet.
- **Māori** (`mi.json`) was written by hand by Claude (2026-10-25), 726 messages. Its least sure terms, for a fluent
  reviewer: "whakawhitinga ā-kupu" for gloss (a coinage; it also makes the label "{language} ā-kupu"), "wātū" for
  session, "kaupeka" for season, "kua herea" for forced subtitles, and the cowatch technical coinages (anga matua,
  mihimihi kiriata, arawhiti hoa). Some of CLDR's Māori language names, which Intl supplies to these sentences, look
  doubtful (af "Awherikāna", hi "Hīni").
- **Traditional Chinese** (`zh-Hant.json`, 2026-11-23), in Taiwan's wording, is the one catalogue for a script rather
  than a language. It was converted from `zh.json` with OpenCC's `s2tw` (`learnsubs.langs.han.to_hant`), Taiwan's terms
  were applied from a fixed list, and Claude read every message against its English; then another Claude agent read all
  725 a second time. No fluent reader has reviewed it.

## Māori as a spoken language (2026-10-25)

`work/langeval/mi/`: the first 25 FLEURS `mi_nz` test sentences, with the pipeline's request (WAV, `verbose_json`,
word and segment times).

| model | WER | WER, macrons folded | word times |
|---|---|---|---|
| Scribe v2 | **14.1** | **12.5** | 25/25 |
| Whisper large-v3 | 41.2 | 34.0 | 21/25 |
| MAI-Transcribe-2, no language given | 64.4 | 54.5 | 25/25 |

- MAI-Transcribe-2 refuses `language=mi` (HTTP 400). Without a language it writes Māori as English-like sounds
  ("Hiri hiev na paura baruki").
- Scribe keeps macrons and English loanwords ("Easter Vigil", "South African National Parks") as the speaker said
  them. **Māori is transcribed by Scribe v2** (its `transcriber` in `langs/languages.json`), at $0.22 an hour of audio.
- Aligner input was then the spelling with macrons removed (ā → a); since 2026-11-25 it is the word as written,
  macrons kept ("One aligner for every language", below). Numbers are spelled by `spaced.maori_number` (num2words has
  no Māori). For example, 1984 is "kotahi mano iwa rau waru tekau mā whā".
- **Jev:** a Māori set was written for the same 14 meanings (`work/langeval/jev/sets`, `gold/mi.txt`, all
  "self"). Top-1 is **95.8%** (easy 95.4%, hard 96.8%), at a cost of $0.011.
  - The four misses are near-ties: "I'll" was given to the tense marker *ka* rather than to *au*, "doing" to *ana*
    rather than to *aha*, and "what" to *e*.
- Still to check, on real films: dialect and fast speech, which FLEURS doesn't cover.

## Influence into languages other than English (2026-10-23)

Every earlier figure scored translations into English. `learnsubs/evaluate_targets.py` scores Jev, as the pipeline
asks it (`ctx_srconly_aligned`, questions worded in English and naming both languages), on ten subtitle-like pairs
in each of five directions with no English on either side but one, two of them idiomatic ("猫の手も借りたい" →
"Ich habe alle Hände voll zu tun"), against an answer key in `learnsubs/evaluate_targets.json`:

| direction | top-1 |
|---|---|
| ja→de | 100% (28/28) |
| ko→zh | 100% (26/26) |
| ar→fr | 100% (27/27) |
| en→ja | 100% (27/27) |
| es→ru | 100% (27/27) |

- The sentences are short and plain, so this shows the question templates hold for any pair of languages; it
  doesn't measure the fine distinctions the English evaluation above does.
- Chinese translations are now split by jieba and Thai, Lao, Khmer and Burmese by ICU (`text.tokenize_tr`), so
  multi-character words (车站, 有意思) are scored as words.
- The run cost $0.0074 (186 requests).

## What was built (2026-10-20)

All 18 languages are spoken languages. Each was then a module, `learnsubs/langs/<code>.py`; since 2026-11-11 each is
a `spoken` record in `learnsubs/langs/languages.json`, and only Japanese and Chinese keep a module ("Per language"
below).

- **Spaced languages** share `langs/spaced.py`, which reads the record. Its tokenizer keeps combining marks (Hindi vowel
  signs, harakat). Turkish ı is read as i. Numbers are spelled out with num2words, or with our own Swahili speller;
  Hindi and Urdu numbers are left to interpolation.
- **Aligner input** (until 2026-11-25, for MMS): non-Latin scripts went through uroman; Chinese through toneless pinyin
  (jieba words, cn2an for digits). The aligner now reads each word as written ("One aligner for every language",
  below); uroman and pinyin still give `Word.roman`.
- **Reading aids** (`learnsubs/readings.py`): DeepSeek V4 Flash writes vowel marks, stress marks and romanizations
  per word before alignment. The cost is about $0.001 per 12 lines, so a few cents a film. A rewritten word must be
  the same word once its marks are removed, and a romanization must be Latin letters; anything else is dropped.
  The aligner doesn't use them; see below.

| lang | reading aids shown |
|---|---|
| ja | furigana over the word, romaji line |
| zh | pinyin over the word (pypinyin; neutral tones from CC-CEDICT) |
| ko, hi | romanization line (for ko the Revised Romanization as pronounced, by ko_pron: `langs/ko_roman.py`; the LLM for hi) |
| ru, uk | stress marks in the word |
| ar, fa, he | vowel marks in the word, transliteration line |
| ur | Roman Urdu line |

- **Transcription:** Persian uses Scribe v2 (`Lang.transcriber`), and its "[music]" tags are removed. Urdu's Arabic
  letter forms are normalized.
- **Right to left:** ar, fa, ur and he, for both spoken and translation lines, on screen and in `.ass` files
  (Encoding -1, so libass takes the direction from the text).
- **Quality caveat:** in samples the LLM's Persian vowelling made mistakes (شد as "shad" instead of "shod").
  Measuring the vowelling against vowelled reference texts is still to do.

## Alignment in every language (2026-10-20)

`work/langeval/align/`: 8 FLEURS clips per language. Our aligner's (then MMS's) word starts were compared with MAI's
word times.

- **Every language aligns as well as ja and fr:** median error 17–33 ms, and 95–100% of words within 100 ms. No
  word was left unaligned. This is clean read speech, so films will be harder.
- **The LLM's vowels and romanizations don't help the aligner.** Plain uroman of the unvowelled text did as well
  or better in ar, he, fa and ur. With the vowelled form, uroman adds case endings that speakers don't say, and the
  romanizations sometimes give a different word. The aligner therefore read the tokenizer's romanization (until
  2026-11-25; it now reads the word as written, its points removed); readings are only for learners.
- **MAI's times were 80 ms late:** `transcribe_clip` sent MP3, whose encoder delay MAI doesn't skip. It now sends
  WAV. Checked against WAV references, the agreement is 26–29 ms, with 98–99% of words within 100 ms.
- **Japanese numbers were read wrongly** for the aligner: 1分間 became "ichi bunken" and 2つ "ni tsu". This
  predated this work and was harmless here. (Japanese was aligned by `reazon-ja` from 2026-11-07, and is given to the
  aligner as written since 2026-11-25.)
- **Alignment scores can't be compared across languages:** ja averages 0.64 and fr 0.94 with equally good timing.
  The 0.15 cutoff for realigning on separated vocals (`LOW_CONF`) may need setting per script.

## Bugs that blocked new spoken languages (fixed)

- **Indic and Arabic words lose their endings:** `langs/spaced.tokenize` strips with `[^\w]`, which cuts off
  trailing vowel signs (Hindi पता → पत). Final Arabic vowel marks go the same way. This cost Hindi 5.5 points of
  top-1. `text._core` already keeps these marks.
- **Turkish ı is dropped:** `langs/spaced.romanize` removes it, so "Anlamıyorum" becomes `anlamyorum`.
- **Non-Latin scripts can't be aligned:** `spaced.romanize` keeps only a–z, so the aligner gets empty input.
  Use uroman, the romanizer the MMS aligner was trained on. It works for ru, uk, hi, ko and zh (via pinyin).
- **Unwritten vowels:** Arabic, Persian, Urdu and Hebrew text needs its vowels written in before alignment, or
  uroman gives only consonants. Tools:
  - Hebrew: Phonikud
  - Persian: Homo-GE2PE
  - Arabic: CATT or Sadeed, or the LLM
  - Urdu: the LLM writing Roman Urdu
- **Numbers aren't spelled out:** `num2words` lacks Hindi, Urdu, Swahili and Chinese (use `cn2an` for Chinese).

## Glosses read in ten languages (2026-11-10)

The gloss model (DeepSeek V4 Flash, the same for all 78 targets) had no check on what it wrote. 24 English film lines
were glossed into ten targets with the pipeline's own `gloss_srt`, each line's script was measured against the
registry, and Claude read the lines. Cost: $0.002.

| target | lines in the registry's script | what was read |
|---|---|---|
| Serbian | 0 of 24 | fluent Serbian, all in Latin script |
| Georgian, Albanian, Irish, Lao, Khmer, Burmese, German | 24 of 24 | the right language; literal, as designed |
| Amharic | 24 of 24 | "I told you not to come back here" came out as "I told you I won't return" |
| Mongolian | 24 of 24 | the same line lost its command |

- Claude's command of Amharic and Mongolian is moderate: those two readings are a prompt to check, not a verdict.
- Since then a gloss is asked for in its language's script and each batch is checked for it (`langs.wrong_script`),
  and Serbian is stored in Cyrillic with Latin made from it.
- These ten are the gloss targets marked `"gloss": "sample"` in `languages.json`. Nothing was checked for the other 68.
  (Chinese and Cantonese glosses were read later, in other ways, and are not marked: "Mandarin and Cantonese in both
  scripts", below.)

## Chinese words: a film's own (2026-11-16)

jieba splits a Chinese line into the words a learner sees, and knows only its dictionary. On Link Click S01E01 and
S01E02 (Bilibili's simplified subtitles and the transcript of the same audio, 1468 lines) it guessed 147 different
words that are in no dictionary. Claude labelled each: a name (陆光, Lu Guang: 65 places in the lines), a name glued
to a neighbour (问乔苓, "ask" and Qiao Ling: 8), a real word (床戏, "bed scene"; 财报, "financial report": 35), two
words glued (这新, "this" and "new": 175), or either way (not counted). And it cut 程小时 (Cheng Xiaoshi, the lead)
as 程|小时, "Cheng, hours". `learnsubs/vocab.py` now finds a film's own words before its lines are split
(DESIGN.md, "Languages"). Against those labels:

| | names kept | glued names set right | real words kept | glues split |
|---|---|---|---|---|
| jieba alone | 65 of 65 | 2 of 8 | 35 of 35 | 0 of 175 |
| the names the English spells, and the free rule (no model) | 65 | 6 | 33 | 132 |
| with the model's names and its verdicts, as the runs of that day paid for them | 65 | 8 | 34 | 170 |

- **Names from the translation.** A run of 2 to 4 characters is a name when a capitalised word of an English line
  within 3 s of it (or two or three in a row) is its toneless pinyin by any reading of each character, and the English
  never writes that word in lower case. Found: 程小时 乔苓 陆光 雀德, and 乔苓 予夏 夏林 林贞 襄庄 陆光, nothing
  else; in the transcripts also the transcriber's spellings (程笑时, 乔玲, 林真, 林震, 林珍, 林臻, 香庄, 乡庄, 雨夏,
  确德, and 缺德, "wicked", for Quede). The files needn't be lined up: Bilibili's raw file against the English gave 16
  matches at +35.33 s and 23 at +35.45 s, against 2 and 3 in the next densest 2 s. Tested on English only: a language
  that capitalises every noun (German) has not been tried, and a dubbed film's Western names that are also pinyin
  ("Nina", ni na; "Lena", le na) could make a name of 你那 or 了那 where the line and the name happen to meet.
- **The model's names** (DeepSeek V4 Flash, one request a film, about $0.00015): 朱总 (Boss Zhu, 12 lines) and 香花草
  (a herb, 5), 艾玛 (Emma), and in the transcripts what the transcriber made of things (祝总, 巧玲, 乔琳, 卢光; also
  池春菊, which is 吃春卷, "eating spring rolls", misheard). Declined: 乔苓姐, 雀德游戏, 夏林面馆 (they hold a name
  already known), 光光 and 缺德 (dictionary words), 女寝那一碗 (five characters).
- **The model's verdicts are not the same twice.** The same request, asked 5 times, kept 26, 28, 32, 31 and 32 of the
  35 real words and split 171, 166, 165, 162 and 168 of the 175 glues: 财报 is one word in one answer and 财|报 in the
  next. So each word is asked about twice ($0.0003 to $0.0006 an asking) and split when two of three say so: the two
  answers and the free rule (the commoner of the word's first and last characters is in jieba's dictionary over 30000
  times). By any two of the five answers that kept 31 to 34 and split 165 to 171. Still wrong in the runs: 等会 ("in
  a while") is split, 别慌, 太贼, 太忙 and 带厚 stay glued, and a set phrase is cut into single characters (其|义|自|现).
- **A transcript's names are written one way**: 林震 (twice), 林珍 and 林臻 became 林真, 乡庄 became 香庄 and 程笑时
  became 程小时, 6 lines, each character keeping the time the transcriber gave it.
- The words of 219 of the 1468 lines changed (60 of 451, 58 of 335, 47 of 352, 54 of 330). The four Japanese films of
  the corpus came out file for file as before. Cost: $0.004 for the runs' answers and $0.007 for asking again, with
  and without the names told, to see how the verdicts vary.

## Mandarin and Cantonese in both scripts (2026-11-24)

What was built (`docs/superpowers/specs/2026-11-23-chinese-varieties-design.md`, amended where building departed from
it; DESIGN.md, "Languages"): every Chinese layer records whether it is written in simplified or traditional characters
and carries a rendering in the other; the viewer chooses the script; a Chinese gloss comes in the mainland's wording
or, on request, Taiwan's; the site has a traditional catalogue; and Cantonese (`yue`) is a spoken language. Each
stage's runs, readings and rulings are in `work/chinese-varieties-{1,2a,2b,3,4a,4b,4c,5}/` (git-ignored); every figure
below has a row, with its condition, in `work/chinese-varieties-5/figures.md` or is in that folder's
`linkclick/report.md` or `tw-names/adopted.md` (whose last section has the mend's error rate), or, for the name
table's false matches, in `learnsubs/langs/yue_names.py` and `tests/test_yue.py`.

What all of it rests on:

- **Few films, short excerpts.** Cantonese: two films, in three five-minute excerpts: The Last Dance 550–850 s and
  Another World 760–1060 s (the experiment's clips, on which the later timing fixes were judged), and The Last Dance
  2153–2453 s (made from the Get form's defaults; no timing change was judged on it, though two reading overrides and
  the scorecard's untimed-words count and longest-line measure were fixed from its run). Mandarin: Link Click S01E01,
  the whole episode for the conversions and one five-minute excerpt (12–312 s) made from each of its two subtitle
  tracks. Glosses into Chinese: the first ten minutes of Alice and Steve S01E01, 187 English lines.
- **No fluent reader or listener.** Every judgement below of a Cantonese transcript, split, reading or gloss, and of
  Taiwan usage, is Claude's, a non-native reader's. So are the Mandarin ones: the 29 conversion differences judged
  wording or a typo, the tone faults, and the 43 gloss differences read on Link Click. The Hong Kong name table and the
  traditional catalogue were written and reviewed by Claude.
- **No hand reference on film.** Cantonese transcription is scored against the experiment's model-built reference
  (itself uncertain at about 15%), and its timing against another recogniser's (MAI's) character times.
- **Nothing looked at in the player.** The Link Click learnsub was drawn in both scripts through the site's rendering
  code only; no Cantonese job went through the real site and Convex; Jyutping was drawn in a browser only for three
  lines served from a fixture.

Building departed from the design in 22 places (`work/chinese-varieties-5/figures.md`, (a)). The design's dated "As
built" notes record those that changed what the design says, where each applies (among them the reader's switch, the
traditional catalogue's terms, the Taiwan grammar notes, the number readings, the Jyutping overrides and rule 12's
guard); of the rest, two were written into the design's own text while building and three changed nothing it says.
Among them these nine: the vocabulary step asks about each Cantonese guess alone; names in a Latin translation are
matched by Hong Kong spellings and a character's usual reading only; the Cantonese gloss check passes `neutral` and
keeps the last answer; Cantonese words are timed inside each transcribed chunk, capped, before lines are cut; the
Taiwan gloss asks for names in characters and has stray simplified characters mended; a film's tracks are judged by
their text and Wikidata's statement as below; Make refuses a translation in the spoken language before a card top-up;
the Cantonese spelling rules were narrowed and extended; and written Cantonese in simplified characters is rendered
traditional with those rules. Most were decided by a measurement; two of the track rules by reasoning about what a
rule would do (Wikidata's plain "Chinese" would make every Cantonese film's own audio a dub; a track's measured script
should win over its label's, as its measured language already does); and Make's check by a defect found: the card was
topped up for a job the server then refused.

**Converting between the scripts.** Link Click S01E01's traditional track (483 lines), rendered simplified, kept every
line's length, and 439 of the 483 lines are, word for word, lines of the official simplified track; the rest differ in
Taiwan wording (駭客 against 黑客, "hacker"). The traditional rendering is OpenCC's `s2tw` alone: at the positions where
a character has more than one traditional form it matched the official traditional track at 197 of 199. A pass in
which the gloss model chose the form fixed 2 characters on that episode and broke 7, and was removed. Checked again
free in stage 5 on the same episode: `to_hans` made no error (each of the 29 single-character differences from the
official simplified track is wording, or that track's own typo), and `to_hant` made 3 in the 2,275 characters of lines
the two tracks share (1.3 per 1,000, where the experiment measured 0.66 to 1.19 on 18,248 characters of The Last Dance's
and Link Click's subtitles): 惡心 for 噁心 "nauseous", a known error, and two forms Taiwan's standard allows (唸 in 唸叨
"nag", 汙 in 汙點 "stain"), so 1 genuine error in 2,275 characters.

Written Cantonese in simplified characters is rendered traditional with `s2tw` and then the Cantonese spelling rules
(`han.CANTONESE`). Measured free on two corpora of transcribed Hong Kong speech, UD Cantonese-HK (1,004 sentences) and
HKCanCor (16,162 utterances), their own traditional text made simplified and back: Cantonese words lost per 1,000 Han
characters were 29.8 with `s2tw` alone and 0.19 with the rules (UD), 59.2 and 0.11 (HKCanCor); lines with a wrong
character 315 and 11 of 1,004, and 7,055 and 216 of 16,162; and every wrong character counted was 0.84 per 1,000 on
UD, inside the range of `s2tw` on Mandarin subtitles (above), and 1.46 on HKCanCor, above it. No line of the 17,166
changed length. Two limits: this is native traditional text sent round, not genuine simplified Cantonese subtitles,
none of which was found to test (their sound-alike spellings, 系 for 喺 "at", 左 for 咗 "done", were never met); and
rules 9 to 11 are barely exercised by it. Those figures were taken before rules 6 and 12 changed (the design's
"Transcription" note lists the rules as they stand) and were not taken again; on the same round trip the rules' right
and wrong characters went from 10,261 and 14 to 10,296 and 14.

**A traditional Mandarin source (stage 5).** Two paid runs of the Link Click excerpt with the same options, one from
the traditional subtitle track and one from the simplified, $0.0311 and $0.0294 (+6%, for 100 lines against 97):

- On the 87 lines the two runs store alike once the traditional is made simplified (303 words): 0 cut into other
  words, 0 read with other pinyin, 293 words starting within 20 ms of the other run and 300 within 100 ms. No line's
  simplified rendering changed length (0 of 100; 0 of the file's 551).
- The vocabulary step found the same 4 names (程小時 Cheng Xiaoshi, the lead) and gave the same 5 guessed words the same
  verdicts (奶狗 "puppy-boy" kept whole, 這張 "this (photo)" split). It is asked in the text as written, so a
  traditional and a simplified job of one film share no vocabulary, gloss or word-gloss request; they do share about a
  fifth of their word-alignment questions (99 of about 480 requests identical in the two runs).
- Worse from the traditional track: the aligner fitted it a little worse (local fit 0.875 against 0.925; 14 of 98
  lines first found before their cue, against 7 of 95). The two official tracks are timed separately (over the
  excerpt's 85 lines alike, the traditional starts a median 50 ms earlier), which is the likely cause; no run separated
  the two. One word moved: 你 "you" lasts 0.80 s in the traditional run, which suggests that time is the wrong one.
  Nobody listened.
- Taiwan wording stays in the simplified rendering, since conversion is character by character: 被駭 "hacked" becomes
  被骇, where the mainland track has 被黑; over the episode, 29 such differences in 2,771 characters. This is why the
  Get form selects the simplified track of a mainland show; here the traditional one was picked by hand.
- The traditional track's 20 lyric rows and 4 sign-only lines were taken out as lines with no words, and 3 signs above
  spoken lines out of the shown text.
- Drawn in both scripts through the site's own rendering code only: units, words, times, readings and influences are
  identical, and 124 of the 360 words change form. It was never opened in the player, and there is no screenshot.
- Wrong in both runs alike: 不問 "don't ask" is read bùwèn where the pipeline's own tone change for 不 gives búwèn;
  一 "one" never takes its tone change (一次 yīcì "once", 一下 yīxià "a moment"); and 懂事|比你早 "sensible |
  earlier-than-you" is cut wrongly, where it should be 比|你|早 "than | you | early".

**The site.** The traditional catalogue (`zh-Hant.json`, 725 messages) was read whole a second time by another Claude
agent, who corrected 57 messages, most of them for two faults repeated: the generic "film" written 電影 "cinema film"
(29) and the mainland's 會話 for "session" (21). Its least sure terms are listed in
`work/chinese-varieties-3/second-reading.md`; no fluent reader has seen it. The reader's script, its switch and the
`/you` list were checked by browser tests and screenshots of fixtures, a 390 px phone width included, but not in Noto
Sans TC (not installed), and the Get page's Found view with a found family was not tried. Since 2026-11-25 there are
two scripts (DESIGN.md, "Two scripts"): the one the viewer reads their own language in (`chineseScript`: the site, the
translations, the word glosses) and the one a film's spoken Chinese or Cantonese line is drawn in
(`spokenChineseScript`, which follows the first until the player's switch on such a film sets it), so a Mandarin reader
can read a Cantonese line in traditional under a simplified translation.

**The Taiwan gloss.** On the 187 Alice and Steve lines:

- The first run (stage 2b): both glosses passed the script check at their first asking. Of the experiment's list of
  words the two places say differently, the Taiwan gloss used Taiwan's form 15 times and the mainland's never, and the
  mainland gloss the mainland's 17 times and Taiwan's never. 37 of the 187 Taiwan lines are the mainland line
  converted. All 187 pairs read: the Taiwan gloss worse on 7 lines (one ungrammatical, 去回去 "go go-back"), the
  mainland gloss on 4 (one typo, 明友 for 朋友 "friend").
- Names in Latin letters (stage 5). With the first run's phrase a mean of 5.0 lines a run held a character's name in
  Latin letters (6 runs, never 0). Asked also to write every person's name in Chinese characters, as the product now
  asks, 1.1 lines a run (8 runs: 0 in 5, 3 lines in 3, each time the same 30-line batch with Al, Janis and Mike); the
  mainland gloss, 0 in 3 runs. Eight runs are too few to pin the rate down. Taiwan's wording and the script check were
  unchanged. The phrase also writes names in characters in word glosses where the line kept them in Latin letters,
  which gave Richie as 瑞奇 "Ruìqí", in both runs with the new phrase, where the line glosses write 李奇 "Lǐqí".
- Stray simplified characters. In 12 of 18 Taiwan runs a line held a character only simplified writes (难 for 難
  "hard", 见 for 見 "see"), which a batch's script check lets through. Converting each line whole would have mended 15
  lines of the 3,553 saved and changed 76 good ones (發明了 "invented" into 發明瞭, 傢伙 "guy" into 傢夥, 台 "stage"
  into 臺), so it was not built. Built instead (`han.mend_simplified`): each such character takes the form the line,
  made simplified and back, has at its place, and nothing else changes. On the 3,553 lines it changed exactly the 15;
  on The Last Dance's and Link Click's traditional tracks, the traditional catalogue and 4,968 saved word glosses,
  nothing. One stray put at every eligible place of The Last Dance's and Link Click's real traditional tracks (2,071
  lines, 3,446 trials): 3,433 restored exactly, and no other character changed; of the 13 not restored, 7 are Taiwan's
  standard form and 6 are errors (about 0.15 to 0.17% of single strays). What it gets wrong by design: a character
  both scripts write is never touched (然后 "then" stays as written); a listed character in a person's own name is
  changed (李慧琼, a Hong Kong legislator, becomes 李慧瓊: 1 line in about 21,000 real traditional lines); Japanese
  kanji in a quoted title are made traditional.
- Not checked: another film, or a source language whose names a Taiwan gloss would write in kanji (Japanese).

**Cantonese transcription** (Qwen3-ASR, in the pipeline's chunks, against the experiment's model-built reference):

| excerpt | characters wrong | base rate |
|---|---|---|
| The Last Dance 550–850 s | **24.5%** | 19.5% over six of its clips; this clip 23.7% in the experiment |
| Another World 760–1060 s | 9.3% | 14.3% over three of its clips; this clip 10.1% |
| The Last Dance 2153–2453 s | 11.2% | this clip 11.2% in the experiment |

- The first excerpt is worse than both its base rates.
- Every character the spelling rules wrote on the first two excerpts was read by one non-fluent reader and was right
  (23 and 31), before rules 6 and 12 changed; on the third, all but one, where the transcriber had written 佢 "her" as
  系 and the rule left it no worse. The rule for 嚇 "scare" and 吓 "a bit, huh?" never met either on film.
- On The Last Dance 97.6–98.4 s, where nobody speaks, the transcriber wrote 打飛機打到 "jerked off until…". It passes
  every guard, and the English gloss repeats it.
- Mishearings the gloss then follows: 父王 "Father King" as 富翁 "rich man", 溫哥華 "Vancouver" as 威哥話 "Brother
  Wai says", a negative 唔 "not" lost twice (one gloss said the opposite of the line).
- The price was exactly the listed one: $0.00225 for each excerpt's 300 s ($0.027 an audio hour).

**Cantonese timing** (MMS on toneless pinyin, each transcribed chunk's words timed inside it before lines are cut;
word starts against MAI's character times, counting only words whose first character sits in a run of two or more
characters the two recognisers agree on). The first two rows are free replays of the paid runs with stage 4a's final
timing code; the third is the paid run of stage 4c. All three were measured before stage 4b gave a Cantonese film its
own tokenizer, which re-times words cut out of a timed word without moving any line's edges: 4b's runs showed no line
over 7 s, no zero-length word, no two words of a line sharing a start, the same untimed words and the same longest
lines, but the within-100 ms and within-300 ms figures were not measured again after that change.

| excerpt | within 100 ms | within 300 ms | words with no time of their own | longest line |
|---|---|---|---|---|
| The Last Dance 550–850 s | **89.1%** of 285 | 94.0% | 19 of 545 (3.5%) | 4.28 s |
| Another World 760–1060 s | 98.3% of 404 | 99.8% | 5 of 557 (0.9%) | 3.76 s |
| The Last Dance 2153–2453 s | 94.0% of 414 | 98.8% | 22 of 615 (3.6%) | 4.70 s |
| the experiment (another recogniser's text, 9 clips, 2,732 words) | 94.2% | 97.5% | 3.1% | |

- The first excerpt is worse than the experiment. The third is about equal within 100 ms (94.0% of 414 against 94.2%:
  one word; 94.2% of 413 without one pairing artefact) and worse on words with no time. No timing change was judged on
  the third, and it is what the registry's `align: film` rests on.
- Words with no time of their own were English words, which MMS had no letters for; each was put beside its timed
  neighbours (since 2026-11-25 every word but a number span's later words has targets: "One aligner for every language",
  below). Until 2026-11-24 so were the particle 㗎 and 嗰 "that", which pypinyin can't read; they then got pinyin's
  letters (`yue._unread`: 嗰 ge, 㗎 ga, 𠸏 as 嘅 kai). On Another World 10:00–40:00 re-aligned offline from both sources
  (CantoCaptions' hand-timed subtitles and Qwen's transcript), untimed words fell from 58 of 2,587 to 0 and from 36 of
  2,418 to 1 ("Oh."), both lines that ran into the next (526 and 115 ms) were gone, and transcript line starts against
  the hand-timed cues stayed at a median +57 ms, 96.6% to 97.2% within 200 ms; on The Last Dance 2153–2453 s, 22 untimed
  words became 10, all English, and the 39 of 615 words that moved were all in the 10 of 30 chunks holding 㗎 or 嗰.
- As first built (lines cut before alignment, by character share), one line spanned a 7.6 s silence. Timed inside the
  chunk first, no line of the first two excerpts holds a step over 2.5 s between its words (a free replay). A word
  lasts at most 1.0 s plus 0.3 s for each further character: three words in Another World it shortened may really be
  that long (嗬啊！ "huh!"), and nobody listened.
- Real misses on the third excerpt: a 你 "you" timed 4.0 s early across a pause, taking its line's cut with it; three
  lines of 20 to 40 ms, two of them words neither the film's subtitles nor the reference has (possibly invented).
- A word the film's own tokenizer cuts out of a timed word takes its characters' share of the time: 87 of 592 and 73 of
  591 words were re-timed on the first two excerpts, and no two words of a line start together.

**Cantonese words.** The vocabulary step (DESIGN.md, "Languages") asks the model about each word PyCantonese guessed.
The design had each guess shown between its neighbours, so that a verdict could re-cut three words. That was built,
measured on real lines and removed:

| | before the step | with neighbours (removed) | each word alone (ships) |
|---|---|---|---|
| Lines with a split wrong for study, of 199 written film-like lines, strict (lenient), two askings | 87 (78) | 36 (28) and 31 (23) | 38 (22) and 33 (19) |
| Word-boundary F1, 80 hand-segmented lines (UD) | 82.6 | 88.0 | 88.7 and 88.9 |
| The Last Dance lines 0–39 wrong, strict (lenient), one reader | 14 (11) | 5 (2) | 3 (0) |
| Answers the step could not read, of about 320 | | 132 to 146 | 5 |
| Guesses only the free rule decided, of about 160 | | 96 to 98 | 7 to 13 |

- The experiment's simulation promised 28 (21) on the written lines: the step as shipped is **worse than promised** on
  the strict count. Two askings of one way differ by 5 lines, so the two ways are equal within noise; asking alone
  sends about 27% fewer input tokens.
- Of 7 three-word re-cuts, 3 were right and 3 wrong, and the one on real film made a non-word (老鼠翻 "mouse-turn",
  inside a mishearing). Asking alone gives up 3 right repairs seen on the written lines (嗌交 "quarrel" kept whole).
- The written lines' reference is Claude's, and the free rule's threshold was tuned on those same lines.
- A word across two neighbouring guesses that are each cut in parts is joined (2026-11-24): each guess was cut alone,
  so 正|仆 and 街|嚟|㗎 of 啲正仆街嚟㗎 "they're real bastards" could never give 仆街 "bastard". Free and offline, on
  the same two askings' cached answers: lines wrong 38 (22) and 33 (19) unchanged, F1 88.8 and 89.0 (from 88.7 and
  88.9), The Last Dance lines 0–39 unchanged. The last part of one guess and the first of the next are joined only
  where together they are exactly a lexicon word (no part is cut again), the rarer character at the join is a word
  alone in HKCanCor at most 28 times (GLUED), and the first character is not mostly a measure word there (HKCanCor
  also tags 日 "day", 年 "year", 家 "home" so, so the rule errs toward leaving parts apart). Joining every lexicon
  word across the boundary made 間房 "a room" and 下人 "servant" (for 逗下人 "tease someone a bit") and cost a line in
  each count. On every text with saved verdicts it joins at 5 places in 4 lines, and the two askings join the same
  places: 圓規 "compasses", 婚禮 "wedding" and 仆街 (the case that prompted the change) right, and 候選 twice in one
  line unsure, where the study word is 候選人 "candidate" (one part from each side can't make it); none wrong. Four
  rules were tried, and both conditions were chosen after seeing those two wrong joins on these same texts
  (work/cantonese-followups/cuts). A doubled word (正正經經 "properly" from 正經) was not made one: only one such word
  not in the lexicon occurs in the measured lines.
- Names. Full names PyCantonese's lexicon knows stay whole (李嘉誠 "Li Ka-shing"). Names a Latin-script translation
  spells are matched by Hong Kong spellings (陳 Chan, 張 Cheung) from a table of 207 surnames and 284 given-name
  characters that Claude wrote from its own knowledge, and by each character's usual Jyutping reading. False matches
  were counted on 19,087 real Cantonese lines (The Last Dance's subtitles, the excerpts' transcripts, the experiment's
  written sets, HKCanCor), with no time window. With keys from the capitalised words of real English subtitles
  (Another World, Link Click), the model's English glosses of the excerpts and 252 common English words, taken whether
  or not the subtitles also write them in lower case: every reading the library knows gave 96 false matches ("Lie"
  over 呢係 "this is"), the usual reading with the table 10 ("Since" over 單車 "bicycle" 7 of them). With the keys a
  translation really gives (a word the file writes in lower case is never a key; 386 keys): 3 ("Mama" over 麻麻
  "so-so" twice, "Taiwan" once), and the same 3 on HKCanCor's 16,162 lines alone (`tests/test_yue.py`). Of 173 real
  Hong Kong public figures' given names the table found 141 as first written, 144 with a reviewer's additions (the
  nearly independent figure), and 160 after it was extended from that same set. On real film it never fired: Another
  World's English subtitles gave 0 right and 0 false matches, and The Last Dance has no translation in Latin letters.
  Nor did a surname standing alone ever join its given name on real film: the model listed full names whole.
- The model lists ordinary words or mishearings as names on a misheard or fantasy film: 5 of Another World's 16, such
  as 公主 "princess". It does not change the split.
- Names a Chinese translation writes (2026-11-24, `vocab.as_translated`, `yue.sounds`). A Hong Kong film's
  standard-Chinese subtitles translate the speech but write its names in the film's own characters; the recogniser
  writes what it hears. On Another World 10:00–40:00 (our transcript against CantoCaptions' human Cantonese text and
  their standard-Chinese subtitles, used for offline analysis only) the film's 24 names and terms stand at 192 places;
  the transcript wrote 67 otherwise: 涅爾國 "Nyer kingdom" five ways, 鬼之芽 "ghost's sprout" as 鬼之牙 "ghost's fang"
  11 times, 父王 "father king" as 鳳凰 "phoenix". Every one of the 67 stands within a Chinese line that writes the
  name; 23 are as long and sound alike (toneless Jyutping: 18; with n and l one: 19; with codas by manner too: 23),
  39 sound otherwise (好難 "so hard" and 烏蘭 for 古蘭), 6 are of another length or not written. Now, in a transcript
  whose translation is written Chinese in its script, each place of a name the vocabulary step decided is written as
  a line of the translation within 3 s writes a stretch as long that sounds the same and could be a name (no
  dictionary word), when there is exactly one such stretch, after the model has answered about the lines as heard.
  On the clip: 21 places put right (鬼之牙 11, 靈手 for 靈守 "soul keeper" 2, 劍翅 "sword wing" for 健次 "Kenji" 2, 涅爾國
  for 獵耳國, 聶耳國 and 列爾國, 小貴 for 小鬼, 燕叔叔 for 賢叔叔 "Uncle Yin", 姜生 for 姜山), 1 half right (嚴叔 made 賢叔:
  the person right, a 叔 still missing), none wrong; window 0–5 s the same. The bar was set before building: 20 places
  and 5 right for each wrong. It passes by 1 place, and only with codas by manner (-m -n -ng one, -p -t -k one), which
  were chosen after seeing these places: with tones dropped and n and l one, 17. Taking every sound-alike stretch of
  the two files instead of names put 39 right and 18 wrong (你 "you" as 您, 冇 as 無, 俾 as 被: each language's own
  words), and was not built. Names taken from the English track (Goran, Kenji, Nyer, Gudo) can't do it: a loose
  sound match of the spellings put 1 or 2 right and 2 to 4 wrong; perfect grouping by them would put at most 14 right
  (古蘭 7, 小鬼 4) and left 涅爾國's five spellings and 健次's at a tie. The clip made again with the standard-Chinese
  file as its translation (paid, $0.21): the translation's line times cut the audio into chunks of their own, so the
  transcript is a new one (179 of 186 chunks asked again; 429 lines for 436, 301 the same text; 255 cuts at a
  translation line for 260), and without the rule it was no better or worse: 14.3% of characters wrong without
  punctuation against 14.2%, names written right at 125 of 192 places both times. The rule wrote 23 lines (24
  places: also 望雲 for 亡魂 "departed soul" twice and 九公 for 狗官 "corrupt officials", which the model had listed
  as names): 23 right, 嚴叔 half right, none wrong; 13.5% of characters wrong, names right at 145 of 192. The English
  gloss follows: "Sword-Wing" became Kenji, "ghost's fang" the ghost's sprout, "spirit hand" a spirit guardian; the
  kingdom is still romanised three ways (Nell, Nel, Nier). On The Last Dance 2153–2453 s with its own Chinese track
  (its names as the earlier run's vocabulary step decided them: the names request for this commit's lines isn't
  cached) it writes 殷小姐 as the track's 甄小姐 "Miss Yan" twice (jan1 both: right by the track, unconfirmed by a
  speaker); its other spelling 欣小姐 stays, where the track names no one.
  On the whole of Another World the rule did little, because it starts from the names the model lists from the
  transcript: 62 of its 79 were mishearings, and it no longer listed 鬼之牙, so the film's second commonest term was
  right at 0 of its 33 places; names right at 308 of the answer key's 483 places, from 286. Every rewrite it made was
  right (24). So the names and terms now come from the translation too, which writes them right (`vocab.quoted`,
  `vocab.heard_as`, 2026-11-24): the names the model lists from its lines (a second names request) and what it
  quotes in 「」, 『』 or ｢｣ in two lines or more (人鬼 "human-ghost" in 60, 鬼之芽 31, 鬼公主 6, 靈守 5, 大地之母 2;
  quoted in one line each, and never a name: 累 "tired", 掛念 "miss", 捨不得 "can't bear to part", 肚子餓 "hungry", a line of a
  poem), each taken as Chinese takes a name; each is a word of the film where the lines write it, in both sources. In
  a transcript, at each line of the translation that writes one, the one stretch within 3 s that sounds the same and
  could be a name is written as the line writes it, listed or not. Estimated offline with the audit's hand-made list
  of the translation's names standing in for the model's answer: 53 places rewritten, 52 right and 1 the
  translation's own word (父皇 "Father Emperor" where the speaker said 父王 "Father King"); names right at 334 of 483;
  人鬼 a word at all its places in both sources (71 and 65, 6 of the transcript's inside the name 人鬼大神), from 41
  and 35. Left as heard, as dictionary words: 堅持 "persist" for 健次 3 times and 阿姨 "auntie" for 雅兒 twice, all
  five the name. The paid run (job.4, the model's own list: 9 of its names the transcript writes) rewrote 48 lines,
  every pair one the hand table judged right (父王 was not on its list), with names right at 335 of 483 and 人鬼 a
  word at its 71 and 65 places. Since a review, the stretch rewritten is never a word the splitter knows nor cuts
  into one (零售 "retail" and the 零收 of 零|收入 "zero income" stay beside a line writing 靈守; none of the 48 lost),
  and a name of the translation's list holding another of it is declined only where one character remains (人鬼大神
  "Human-Ghost Great God" a name like 小鬼大神; no change on job.4's lists). A known blind spot (`yue._named`): a name or term is a word wherever its characters stand unless
  PyCantonese's own cut has a lexicon word across its edge, so a review's made-up lines 呢個人鬼咁衰 "this person is
  damn nasty" (cut 呢|個|人|鬼|咁|衰) give 人鬼|咁, and 心靈守護 "guardian of the soul" (one guess) gives 心|靈守|護.
  Guarding every lexicon word across a name's edge would also keep out 變成|人鬼 "become a human-ghost" (成人
  "adult" is a word), so there is no cheap general fix; on Another World every place 人鬼 was made a word is the
  term.

**Readings and numbers.** 30 lines of the first two excerpts read: 1 sure and 1 doubtful wrong Jyutping in 244 Han
characters (0.4 per 100, 0.8 with the doubtful one), where the experiment expected about 1.3; a small sample, one
non-fluent reader, and readings changed after it. No test says whether a reading is right: every wrong one was found by
reading. Fixed since: the particle 咯 lo3 (read gok1 at all 6 places on the excerpts), 行 hong4 "trade" in 行內人 and
行外人 "insider, outsider", 逗下 "tease a bit" haa5. Still wrong: 會 "will" read wui6 in 生意會 ("business will…",
taken as 意會 "grasp"), 同行街 "go shopping with" and 一行人 "a party of travellers". Numbers: the 221 measured number
forms read as before after every fix; a digit was never met on film (the transcriber writes numbers in characters).

**Glosses into Cantonese.** An English episode (Alice and Steve S01E01, 495 lines glossed) into Cantonese: 16 of 17
batches passed the Cantonese check (`langs.judge_variety`) first time; one natural batch was labelled `mixed` four
times and kept. That is 1 false alarm in 17, **worse** than the experiment's 1 in 48. 30 lines read (every 16th): 0 in
written Chinese, 27 natural, 3 stiff. The check passes the detector's `neutral` (no marker of either variety) as well
as `cantonese`: without it, 41 of 109 single transcript lines were asked again for nothing; the cost is that written
Chinese with no telling word passes in short batches (41 of 123 single lines, 5 of 61 pairs, none at 6 lines or more).

**Two speakers in one Chinese line** (2026-11-24, offline replays in `work/another-world-cc/p2/`). The gloss keeps two
speakers' turns apart by their dialogue dashes (`gloss.turns`), but a supplied Chinese or Cantonese line has its speaker
dashes taken out of the line shown (`zh.shown`), and so out of src.srt, before the gloss reads it: on Another World
600–2400 s, made from CantoCaptions' file, each of its 10 two-speaker cues was glossed as one sentence ("I think…" /
"Kenji" as "I think... Kenji."; "Must find Kenji…" / "Kenji!" as "Must find Kenji... Kenji, a."). The turns the dashes
marked are now kept beside src.srt (`zh.turns`, `ingest.given_turns`) and the gloss is given each after a dash, as in
other languages; the line shown, src.srt and the source layer are byte for byte as before (both sources of that clip,
and Link Click S01E01 12–312 s). Lines given turns: Another World 10 of 423 supplied lines, changing 10 of its 15 gloss
batch requests (a line is also context to the batches beside it), and none of its transcript; Bilibili's simplified
Link Click track, whole episodes, S01E01 4 of 451 (4 of 16 batches) and S01E03 3 of 290 (2 of 10); the 12–312 s
excerpts none. Three of Another World's changed batches, asked again: "- I think… - Kenji", "- need to find Kenji… -
Kenji ah", and three more cues each glossed as two speakers (where the turn had been a comma or a dash inside one
sentence before). Only the job that read the file has the turns: a gloss added later to a stored source is given
such a line as one, as before.

**Han characters in a gloss in Latin letters** (2026-11-24, `work/another-world-cc/p2/`, every saved gloss of
`work/debug/`, `work/chinese-varieties-*/`, `work/cantonese-followups/` and the Another World clip above, each distinct
line or word gloss once). Two English lines of Another World's ended in a particle copied from CantoCaptions' file
("She said this means hungry𡁜"): the script check passes a line mostly in Latin letters. Of 7,921 line glosses into
English of Japanese, Mandarin and Cantonese lines, 10 held a Han character, every one a fault: those 2 particles, and
8 words left untranslated by older models in 3 Japanese and Mandarin films (腐海 "sea of decay", 审议会 "council",
written in simplified Chinese for a Japanese 審議会, 默契 "tacit understanding"); no name and no title. Of 5,096 of Korean, Russian and Hebrew
lines, none held its source's letters but one rightly naming a letter (Ш). So a line gloss in Latin script with a Han
character is asked for again, and when every answer has one, the one with the fewest such lines is kept; never a
Chinese, Japanese or Korean gloss. Another World's batch held both particles again at seed 1 and neither at seed 2.
Expected cost: at most 10 of about 264 batches of those lines fire (3.8%), 1 to 3 more
requests each; on the Another World clip under today's model, 1 batch of 30 (both sources), 2 more requests; none on
films whose lines aren't in Han characters. Word glosses into English: 40 of 15,227 held a Han character, 37 of them
beside a label or a meaning (着 [continuous], 部屋 [room]: a noted word's is mended to its label), readable; 3 were the
word alone (𡁜, 𠸏, 腐海). Those are asked for again with the labels in English: Another World's batch, asked again,
gave both particles labels; 1 of its 22 batches fires. Asking again whenever a gloss beside its label held one would
have made Link Click's 着 [continuous] 着 alone.

**Romanised particles in a gloss** (2026-11-24, `work/another-world-cc/fix2/t3/`, scratch that may not last). The
line gloss's prompt asks it to keep a speaker's fillers and tics, romanised where the gloss's language has no word for
them, and the model took Chinese sentence particles for fillers: "I already said it, aa, there's more than one human
ghost here, gaa", "We made a promise, gaa maa". Counted on every saved English gloss (each distinct line once; a line
counts when its gloss holds the Jyutping or Pinyin of a particle its own source line ends a clause with, an English
word such as "a" or "me" only standing alone between commas, an interjection such as "ah" only at a clause's end and
never first): Cantonese 2.4% to 16% of a run's lines (Another World's subtitles 108 of 1,241, its transcript 32 of
1,251, The Last Dance's transcript up to 19 of 118), Mandarin 0.7% to 2.4% (Link Click, nearly all "ah" for 啊),
Japanese 4 of 7,925 (ねえ as "nee", よー as "yoo"), Korean 0 of 4,627. A gloss of Cantonese or Mandarin lines is now
told that a particle closing a sentence or clause is grammar, to be put into the wording or left out, never romanised
(`gloss.GRAMMAR`); not one into Chinese, whose own particles are right there. Every other source's requests are byte
for byte as before. Asked once each on 20 fixed batches (12 of Another World's subtitles, 4 of its transcript, 4 of
Link Click S01E01's): lines with one went from 85, 12 and 6 to 5, 1 and 1 (the 5 one batch, in Jyutping with tone
digits); the same sentence with three examples gave 10, 0 and 0 (one other batch), and as a paragraph of its own 5, 6
and 0, so the one sentence was kept. The 24 lines that are an interjection alone (嗯, 喂, 哎吔) were kept as
interjections in every wording; about half the clean batches' lines were reworded, as any change to the prompt does.
What is left clustered in one batch each time, so an English gloss of Cantonese lines is also checked, as for Han
characters: a line that writes a particle as a syllable of the table with a tone digit, or as one of gaa, ga, aa, laa,
zaa, maa, wo, wor, ge, gwa, gwaa, lok, zek, je (and ze, gaak, laak) at a clause's end, never a line's, turn's or
sentence's first word nor capitalised, in a line whose source has a particle, makes the batch asked again, and the
answer with the fewest such lines is kept (`gloss.particles`, noted `gloss.particles`). Those spellings were chosen
from the tokens of the 4,046 saved English glosses of Cantonese lines: none stood at a clause's end in a line without
a particle, and none appeared in 26,838 English glosses of other languages; all of Mandarin is left to the prompt,
as its Pinyin particles are English words or sounds. On
every saved English gloss of Cantonese lines it fired on no line without a romanised particle; on the 20 experiment
batches, on none of the 8 clean ones in any wording, and under the committed sentence on one batch (9 lines in
Jyutping with tone digits). One line asks again: none of the cases fired wrongly, and a batch costs about $0.0003.
On the whole film under both (job.4's two sources, $0.025) 7 and 10 lines still held one, all in spellings English
has: "Kenji ah", "..., lo.", "..., ha!", "So strong, wa!". So those count too, narrowly (`yue._SET_OFF`): ah, ha,
hah, la, lo, lor, wa, ja and meh, each only where the line has the particle it spells (from the table: 啊 吖 呀 for
"ah", 吓 for "ha", 啦 喇 for "la", 咯 囉 囖 for "lo") closing a clause after a word, and none of that sound as a cry
(走啊！啊！); in the gloss in lower case, closing a clause, set off by a comma or right after a name called and closing
the line or turn ("Kenji ah"), never first, nor after a sound ("Oh, ah, ah.", "Ahh, ah"). On every saved English
gloss of Cantonese lines (5,196 by then) it fires on 132 lines, every one a romanised particle (ah 93, la 17, lo 9, ha
8, meh 4, hah 2, ja 2, wa 1); "the King, he" is no spelling of it, and "Mm, Kinji la. Aai," (a name mid-line) is
taken by no rule here. Run on the whole film again with it (2026-11-24, `film_gloss.out`): by `yue.romanised` the
check fires on 4 of 1,241 subtitle lines and 6 of 1,251 transcript lines, against 95 and 20 of job.4's glosses; by the
line-by-line count, 108 lines became 3 and 32 became 7 (not counting cries glossed as cries, "Ah, oh, oh, ah, go!"),
for 25 more requests, 3 batches in each source kept after 4 asks (the transcript's 7 lines all "..., ah"). A tone
digit counts only on a syllable in lower case that closes a clause or stands before another ("gaa3 laa3"): all 66
such tokens in the saved glosses do (11 distinct; 54 closing a clause, 12 before another), and a code or name that
spells one ("LO3", "Bo3") does not. As a
base rate, the same test with every particle granted fires on 101 of the 26,838 English glosses of other languages:
81 Mandarin lines, its own romanised particles ("Daughter, ah"), and 20 with "ah" set off as a speaker's filler in
Korean and Russian talks ("So, ah, ..."); none in Japanese.

**Cantonese word glosses** (2026-11-24, `work/cantonese-followups/notes/`). Without notes, the word-gloss model gave
Cantonese particles a bare "mood" or "particle" whatever they were: on The Last Dance 550–850 s, 54 and 61 of 93
particle tokens in two askings into Chinese, 34 and 26 of 78 into English; on 2153–2453 s, 73 of 105 and 40 of 114
in one asking each. 嘅 had five labels in one clip. Cantonese now has notes (`yue.py`, `docs/word-gloss-notes.md`) for
嘅 㗎 啊 啦 咯 喎 啫 嘛 呢 嚟, every role a label, with the other spellings of each told the same note (喇 啦's, 呀 吖
啊's and so on); 畀 "give, let, by" was tried and dropped (its glosses as right without a note). With them, 0 bare
labels in every asking (Japanese, told the labels as the fallback gives them: 9 of 78 before, 0 after). Tokens
judged right / wrong / unsure, before → after (two askings each on the first excerpt, one on the second; the first
notes, before the fix below): into Chinese 32/2/4 and 29/2/1 → 79/8/6 and 78/9/6 of 93, and 30/2/0 of 105 → 92/8/14
of 114 (a unit unglossed before); into English 36/8/0 and 42/10/0 → 73/2/3 and 73/3/2 of 78, and 54/13/7 → 94/5/15
of 114. The rest before were bare labels or the particle repeated; a gloss that is the Mandarin or English word for
the use (的, 吧, 罢了 "that's all") counts as right. Still wrong after: 嘅 closing a line labelled a modifier
(左右佢嘅喎 "can't sway him, you know"), 啊 after a topic labelled an exclamation.

A review found the first notes told 呢 "this" (呢|個 "this one", 呢|度 "here") the particle's note, which made three
right glosses of it wrong on the second excerpt; such a 呢, and a noted character inside a word the tokenizer splits
(喇|叭 "horn"), now gets no note (`_plain`). Of the review's rewordings, each tried in two askings into Chinese on the
first excerpt alone and with the others in two into English and one each on the second, right / wrong per asking
(Chinese, then English) with the first note → with the new one: 喎 with hearsay only for words given as someone
else's, 2/2 and 2/2 → 3/0 and 3/0, 4/0 and 4/0 → 4/0 and 4/0 (on the second excerpt into English 2/0 → 1/1); 嘅 with
a noun straight after it for possessive and modifier, 15/1 and 13/3 → 15/2 and 15/2, 15/0 and 16/0 → 16/0 and 15/0
(second excerpt into Chinese 12/1 → 10/3); 啫's only for a statement not a question, plus a role for gladness, 2/1 and
3/0 → 2/1 and 3/0; 咯 with a friendly request, 3/0 throughout; 啊 with 吖嘛 "you see", 15/4 and 17/2 → 15/4 and 17/2,
19/1 and 18/2 → 20/0 and 19/1. Kept. 啦 with obviousness only after 㗎, a change of state never after it and a role
for listing, 9/0 and 7/2 → 8/1 and 8/1, which made 梗係...啦 "of course ..." a change of state: dropped. The Chinese
label for assertion is [断言] "assertion" in place of [肯定], which reads as "affirmative" under a negative line.

Glosses of the words without notes changed 7.9% (Chinese) and 18.6% (English) between before and after, against
8.3% and 14.7% between the two askings before. The two English askings with the notes also differ from each other by
18.1%, so the English before-to-after change is not plainly noise. No unit was left without glosses after (1 of 633
before). The requests cost about 14% more ($0.021 to $0.024 per 1,000 units), which is inside the 35% spread between
the two askings before. **Worse**: in 9 of 28 askings into Chinese with notes, one batch of about 20 lines answered
with a fault of form (的[修饰] "of [modifier]", or a label without its brackets), against 0 of 3 before; nothing
checks for it. The judgements are Claude's, a non-fluent reader's; no fluent speaker checked the notes or the
glosses. Notes written in English and Chinese only: the other 76 translation languages are told the labels the
fallback asks for.

**Labels in another form** (2026-11-24, on the saved answers only, no new asking: `work/cantonese-followups/notes/
formcheck.py`). With notes, a batch now and then writes a noted word's label in another form. On every asking of the
work above into Chinese (2,572 noted tokens, both excerpts, every wording tried) 7.0% were: 117 a label with the
particle or a word glued to it (啊[感叹] "ah [exclamation]", 的[修饰] "of [modifier]") and 62 a label without its
brackets (断言 "assertion"); into Japanese 25 of 152 (の[断定], ［断定］ in full-width brackets); into English none of 753.
In the other spoken languages with notes: Mandarin into English 3 of 158 (Link Click), Japanese into Korean 43 of 386
(의 [소유] "of [possessive]", an evaluation film). A label the request was told, in any of those forms, is now mended
to the label as told (`wordgloss._mended`) as the answer is read: 179 into Chinese (62 without brackets, 117 with text
glued), 18 into Japanese (7 brackets, 11 glued), 3 Mandarin, 29 Korean; none of a told label is left. Of 43 mended
glosses read, none was made worse; what is lost is the particle repeated, or the Mandarin word (的) or Korean particle
(의) beside the label. Left as written: a label the note doesn't list, often a fine gloss (喎 [question] on a question,
と [Absicht] "intention"), and a word glued to such a label (14 Korean, 도 [덧붙임]; 7 into Japanese, whose told labels
were inferred from the answers' commonest, as Japanese has no notes written). Asking again whenever a label is not a
told one would have fired on up to 57% of a language's batches, mostly over fine glosses. The judgements are Claude's.

**CantoCaptions' conventions** (2026-11-24, `work/cantonese-followups/conventions/`, its `report.md` for every table).
The conventions of the CantoCaptions subtitle project (ATTRIBUTIONS.md) were measured, each candidate on the three
transcripts (The Last Dance 550–850 s and 2153–2453 s, Another World 760–1060 s; 2,433 Han characters), HKCanCor, UD
Cantonese-HK and, for hazards, WSYue-eval, Tatoeba, HKEval and rime-cantonese's word lists, every hit read up to 50 a
rule. A rule was kept only where it replaced no different word, changed no reading, and left word splitting no worse
on the film-like lines (lines cut wrong 38 and 33 in two askings, leniently 22 and 19, UD F1 88.8 and 89.0, all
unchanged). That splitting was measured with the film's own words (the vocabulary step's answers) taken from the lines
before respelling, the cached answers of two askings, the lines then respelt and cut; in production the step is asked
about the respelt transcript, which was not measured (it would be paid). There 揾 changed three film-like lines' cuts
and no count: 揾到 "found", 揾人 "find someone" and 揾吓 "look a bit" are now cut in two, as the reference allows. Adopted:

- In a transcript (`yue.heard`) and wherever simplified Cantonese is made traditional (`han.to_hant(...,
  cantonese=True)`: a simplified Cantonese source's or translation's traditional rendering, a simplified Cantonese
  translation's word glosses), and in a Cantonese gloss's lines and word glosses after their checks, the word glosses'
  labels mended first (`han.cantonese_spellings`; no label the notes tell holds a character it changes): 揾 "look for",
  where rule 4 wrote 搵, the one Hong Kong form of the conventions' "Character Variants" table adopted (the rest of
  that table is left to the owner, below), and 12 rules of one-for-one spellings from their "Other Required" table
  (`han.SPELLINGS`): 唔使 "no need", 淨係 "only", 傾偈 "chat", 攰 "tired", 郁 "move", 撳 "press", 爹哋 "daddy", 唔止 and 唔單止 "not
  only", 只係 "only", 證, 唯有 "can only", 打攪 "disturb", each only in its word (not in 駕駛 "drive", 剩低 "left over", 地祇
  "earth god", 惟妙惟肖 "lifelike", 搞掂 "sorted", nor 傾計劃 "discuss the plan", 神祇係 "a deity is", and, guarded with no real
  case seen, 過剩係 "surplus is", 思惟有 "thinking has", 打搞笑牌 "play the comedy card", 傾計策 "discuss a stratagem"). On the
  three transcripts they change 0, 2.3 and 2.4 characters per 1,000 (only 揾, 4 times); 0.13 per 1,000 on HKCanCor,
  0.97 on UD; no reading, no line's length, no character the site's text-language check counts for Cantonese. (One
  reading does change where it fires: `s2tw` makes 唔单只 唔單隻, the measure word zek3, which the rule makes 唔單止 zi2; it
  occurs in none of those texts, twice in WSYue-eval.) The pinyin letters MMS was given until 2026-11-25 change for
  some pairs (剩 sheng to 淨 jing, 地 and 啲 di to 哋 die, 搞 gao to 攪 jiao, 祇 qi to 只 zhi, and 攰 gets gui where 癐 had
  none): rare, and not measured.
- Readings: 㗇 gaa5, 嚱 he2, 嚛 lok3, 嚕 lu3 where one closes a clause and no lexicon word holds it (ToJyutping read
  another syllable: 嚛 huk1, 嚕 lou1). None of the four occurs in E7's references or the three transcripts, so E7's
  accuracy is unchanged (0 of its readings changed). 哩 le5 (ToJyutping li1) was measured and withdrawn: HKCanCor
  writes 哩 for 呢 "this" (921 of 923 read ni1), and "this" closes a clause too (最後哩， "the last... this,", 哩吓點算？ "what
  now?"); of 161,045 HKCanCor characters it changed 4 readings, 2 made right and 2 made wrong (with n and l taken as
  one), so it gained nothing. The table's other 22 disagreements with ToJyutping (嗎 maa1 for maa5, 呀 aa3 for aa4, 呢
  ne1 for le1...) differ by tone or by n and l, or are 哩, and are left: a recogniser writes no tone.

Left out, and why: 俾 to 畀 "give", 10 of the 14 changes the candidates would have made on the transcripts.
PyCantonese glues 畀 to its neighbours (畀張紙巾 "give a tissue" one word): 2 more film-like lines cut wrong in
each asking. (Adopted later, read as 俾 by the splitter and reader: "Three spellings against a human text", below.) 咁 read gam2 to 噉: our reader says gam2 at 939 HKCanCor places and the corpus writes 噉 at 882 (93.9%,
below the 95% asked), and it reads gam3 at 2,613 of 3,495 places HKCanCor writes 噉 "like this" (a reading fault in its
own right; see "Three spellings against a human text" below for the rule by place that replaced this one). 吓 read
haa5 to 下: right at 45 of 66 places HKCanCor writes 吓 (68%; 啊吓, 喇吓 are haa2). 翻 to 返 "back": ToJyutping reads
both faan1, and a word list still left 翻閱 "leaf through", 翻咗 "capsized" changed (HKCanCor 73% where nothing fires;
judged then on both ways, it was adopted later with a list of 翻's words, below). 依家 to 而家 "now" and 姐係, 啫係, 唧係 to 即係 "that is" change the reading (ji1 to
ji4, ze1 to zik1: what was said); 啫係 is also the particle then 係嘛 "right?", 姐係 "sister is". 宜家 is also IKEA;
她 and 妳, 您 stand in shop names (宜妳內衣); 渠 is 渠道 "channel"; 攪, 抖, 便, 督 and the like depend on the word.

Not built, for the owner: Hong Kong character forms (説 牀 裏 麪 着 衞 啓 against Taiwan's 說 床 裡 麵 著 衛 啟). They
would change 0, 2.3 and 1.2 characters per 1,000 on the three transcripts once 揾 is counted out (著 read zoek twice,
裡 once; `s2hk` in place of `s2tw` on Qwen's own answers gives the same 3). HKCanCor writes 裏 82 to 0, 着 59 to 4,
揾 260 to 0, but 說 15 to 0 and 床, 麵, 衛, 啟; UD writes 裏 29 to 0 and 說 4 to 0; The Last Dance's published
traditional track writes Taiwan's forms throughout (說 55, 裡 19, 著 read zoek 25, none of the Hong Kong ones) but 污.
On E4's official tracks `s2hk` makes no more wrong characters than `s2tw` (9 and 7) but 146 and 125 variant
differences against 18 and 29, and `s2hk` writes 羣, 户, 脱, 温, which CantoCaptions does not. Every Hong Kong form
keeps its length through simplified and back, but comes back as Taiwan's under `s2tw`, 麪 as 面 "face" under either,
and `t2s` leaves 衞 unsimplified. Noto Sans CJK has every form; Google Fonts' Noto Sans TC lacks only rejected ones
(爲 㨂 敎). Nor the style guide (no 。 at a line's end, one-character ellipses, a comma after every particle, few
lines of sounds alone): of 316 transcript lines, 126 end in 。, 2 hold a two-character ellipsis, 2 a particle with no
comma after it, 11 are a sound alone (嗯, 哦); the line cutter (`transcribe.sentence_cues`) and the stock-line filter
cut at sentence marks, so 。 can't be dropped before them.

The judgements of which hits were wrong are Claude's, a non-fluent reader's; no fluent speaker checked them.

**The debugger's comparison of two Cantonese sources** (2026-11-24, `yue.compare_words`, `debug/compare.py`; figures
and scripts in `work/another-world-cc/p4/`, from aw30: Another World 10:00–40:00 made from both sources, the
transcript and CantoCaptions' hand-made subtitles, against the audit of that run, `work/another-world-cc/audit/
report.md` section 2). Cantonese had no comparison of its own, so its words were compared by toneless Jyutping alone:
no interjection was a sound, particles in another tone were equal and other particles disagreements, and different
words alike without tone were equal. Now: a word of the conventions' interjections (嗯 唉 哦 咦 誒 哎 and the rest,
not 喂 "hey") is a sound, and so is 啊, 呀, 吖, 哇, 嗱 or 吓 opening a clause or after a sound (a scream, 哎|呀
"ouch"); two words alike without tone are one word where they are the same characters in simplified form with the
conventions' spellings as one (返 翻 "back", 畀 俾 "give", 噉 咁, 而家 宜家 "now", 説 說, 飯 饭), else a homophone, a
disagreement (牙 "tooth" and 芽 "sprout"); a sentence-final particle closing a clause, alone or at a word's end (走啦
"go, then"), is compared by its character, so a particle written for another tone is spelling (喇 啦, 吖 啊, 𠸏 嘅) and
another particle different (㗎 嘅), and a pair that differs only in its particles, or a particle alone, is noted
`particle` and counted apart on the scorecard. On aw30 (both compares re-run offline on the same job's words; its
layers and every other file of the job unchanged): disagreements 354 (different 119, only written 121, only heard
114), equal 2,357, spelling 0, sound 0, homophones 0 before; 331 (different 163, only written 119, only heard 49),
equal 2,269, spelling 45, sound 65, homophones 40 after, of the disagreements 53 particles alone (different 12, only
written 36, only heard 5) and 278 words, and all 45 spelling particles in another tone. Against the audit's reading:
interjections only heard 58 of 59 sounds (the miss, 我啊！, a cry or "me!", has its 啊 read as a particle); spellings 57
of 57 equal; words alike without tone 37 of 37 homophones; particles in another tone 42 of 43 spelling (the other's 吖
was paired with a far 啊！ before and is now with its own line's 啦, another particle); another particle 11 of 11;
particles dropped or added 39 of 47 noted (of the 8, three 啊 opening a clause, 啊！陛下 "ah! Your Majesty", are now
sounds, 呢個 "this" and two 嘅 "'s" inside a clause are no particles, and two are now paired). Not mended: a word the
two sides cut differently still counts each of its words (得人驚 "frightening" against 俾|人|驚 is three
disagreements), which belongs to the comparison of every language; letting a stretch's runs pair words one character
apart and counting such a run once would take aw30's disagreements from 331 to 315 and change Mandarin's and
Japanese's too (Link Click S01E01 158 to 146, S01E02 144 to 136; Ghost in the Shell S01E01 136 to 133, Chainsmoker
S01E01 134 to 127), so it was only measured. Mandarin's, Japanese's, English's and Korean's comparisons are byte for
byte as they were. **Counts from before and after this change are not comparable**: a job made before it against one
made after mixes the measure's change with the pipeline's; re-run the older job's compare step first
(`run.compare_sources` on its job directory, then `bundle.build`: `work/another-world-cc/p4/scripts/rerun_compare.py`). The
readings of which pairs are interjections, particles or homophones are a non-fluent reader's, Claude's.

**Three spellings against a human text** (2026-11-24, `work/another-world-cc/p3/c1/` of the Another World fix round). CantoCaptions'
written-Cantonese subtitles of Another World are the first human text of a film we transcribed (aw30: film 10:00 to
40:00, 3,634 characters). Qwen never writes 返 "back", 噉 "like this, then" or 畀 "give": it writes 翻 27 times (26 are
返 in the human text, the 27th 推翻 "overthrow"), 咁 26 times (19 are 噉, 13 of them read gam3 where gam2 is said) and
俾 11 times. Rules that don't read the tone were measured on text that writes each pair apart, merged first as Qwen
writes it (is the rule's character the text's where it fires?), and where aw30's transcript and the human text have the
same word (the audit's token alignment). A rule was kept only if right at 95% of 30 places or more on the human text
and on HKCanCor, wrong on no word of its exceptions, keeping every line's length and word splitting no worse.

| rule | human film text | HKCanCor | UD Cantonese-HK | aw30, same word both sides | kept |
|---|---|---|---|---|---|
| 翻 to 返, but in 翻譯 "translate", 推翻 "overthrow", 翻版 "pirated" and 55 more (`han._TURN`) | 56 of 56 | 500 of 502 | 56 of 56 | 26 of 26 | yes |
| 咁 to 噉 before 樣 or a sentence-final particle, closing a clause, or opening one before a pronoun or a joining word (`han._GAM_FOLLOWED`, from HKCanCor; extended later, "噉 before a verb" below) | 44 of 44 | 2,426 of 2,432 | 137 of 138 | 15 of 15 (and none of the 6 咁 "so") | yes |
| 俾 to 畀 | 26 of 26 | writes 俾 (476, all bei2 "give, let, by") | 75 of 76 | 10 of 10 | yes, later (below) |

Both kept rules are in `han.CANTONESE` (rules 13 and 14), so they reach a transcript (`yue.heard`) and a simplified
Cantonese line made traditional, not a Cantonese gloss (whose writing was not measured). They leave 翻 for 返 at 1 of
57 places of the human film ("turn round", 翻轉 "flip" being kept) and left 咁 for 噉 at 14 of 58 (inside a clause
before a verb, as "sincerely believe", or before 先 "only then"); with its extension ("噉 before a verb", below) 51 of
the 58 are written 噉 and 7 are left. Wrong where they fire: HKCanCor's two are a broken-off 翻-
before 翻版 and 推得翻 "can be overturned"; UD's one is 係咪需要咁，誒 "is it needed so, er", cut off mid-clause; Tatoeba
and HKEval (which write 返 and 翻 both for "back") add 翻咗 "capsized" and 翻做 "translate into", which no list can tell
from 返咗 "went back". In aw30 the rules change 9 of the 13 wrong gam3 to gam2 (the other 4, as the transcript writes
them: 咁富翁, misheard; 真誠咁相信 "sincerely believe" and 好好咁照顧 "look after well", inside a clause; 咁先可以 "only
then can") and no
other reading; on the four transcripts 21 readings change, all 咁 gam3 to 噉 gam2. Characters wrong against the human
text, the audit's levels (the rules on the stored lines): 14.2% to 13.1% without punctuation, 12.7% and 11.2% with
the pairs folded and with particles as one class, unchanged. Word splitting on the film-like lines, the film's own
words from two askings' cached answers: 38 and 33 lines wrong (leniently 22 and 19, UD F1 88.8 and 89.0) as written,
unchanged with the rules; written as Qwen writes (返 as 翻, 噉 as 咁) 39 and 34, and 38 and 33 again with the rules.

**噉 before a verb** (2026-11-24, `work/another-world-cc/fix2/t6/`, scratch that may not last). On the full film's
transcript, where it and the human text have the same word, rule 14 left 咁 at 16 places the human text writes 噉 and
wrote 噉 at none where it writes 咁 (14). Each extension was counted at the HKCanCor places the rule did not reach
(merged, with HKCanCor's 𠻺 𡃉 𠸏 taken as particles, as Qwen writes them 嘅 or 啊), and built only if right at 97% of 30
such places or more, wrong at none of the film's 14 咁 "so" and mending one of the 16:

| extension | HKCanCor, new places (噉 to 咁) | UD Cantonese-HK | the film's 16 mended / 14 broken | built |
|---|---|---|---|---|
| 咁 before 做 "do", 講 "say", 話, 諗 "think", 問 "ask", 睇 "look", 去, 行, 寫, 叫, 玩, but after 亂 "recklessly" or 猛 "incessantly" (`han._GAM_VERB`) | 85 to 0 (85 to 3 without the guard) | 2 to 1 | 5 / 0 | yes |
| 咁 opening a clause before 先 "only then", 要 "need", 可能 "maybe", 可以 "can" (`han._GAM_OPENS`) | 34 to 0 | none | 3 / 0 | yes |
| 咁 after a doubled word (好好咁照顧 "look after properly") | 7 to 0 | 1 to 0 | 1 / 0 | no: too few |
| 咁 after a sentence-final particle with no mark between | 19 to 2 | 1 to 1 | 0 / 2 | no |
| 咁 after 因為 "because" or 原來 "it turns out" | 1 to 1 | none | 2 / 0 | no |
| 咁 opening a clause before anything | 447 to 90 (83%) | 15 to 4 | 7 / 0 | no |

Per verb: 講 39, 睇 9, 問 8, 做 7, 話 6, 諗 4, 去 4, 行 3, 寫 2, 叫 2, 玩 1; 搞 is left out (咁搞笑 "so funny", 2 to 7).
The guards after 亂 and 猛 come from the data (HKCanCor writes 亂咁 and 猛咁 5 times each, and the human film 亂咁殺人
"kill recklessly"); eighteen come from meaning alone, adjectives and set phrases that start with the verb, with no
place in the corpora the rule would reach: 咁做作 "so affected", 咁講究 or 講求 "so fussy", 咁講義氣 "so loyal", 咁講道理
or 講理 "so reasonable", 咁寫意 "so carefree", 咁寫實 "so realistic", 咁睇得開 "so easy-going", 咁睇得起 "think so highly
of", 咁睇唔開 "can't let it go so", 咁睇重 "value so", 咁行運 "so lucky", and opening a clause 咁先進 "so advanced",
咁要緊 "so important", 咁要好 "so close", 咁要命 "that bad", 咁要強 "so competitive" (ten of them added on review,
2026-11-25, changing no count).
可 alone is left out though HKCanCor writes 噉 before it 28 times to none, for 咁可怕 "so scary!", 咁可愛 "so cute!". The
whole rule: HKCanCor 2,545 of 2,551 right (was 2,426 of 2,432), UD 139 of 141 (was 137 of 138; the new wrong one is
做賊咁做 "act like a thief", 噉 by meaning, written 咁), the human film text 51 of 51 (was 44 of 44); the full film's
transcript has 8 of the 16 mended and none of its 14 咁 "so" changed. Left: two before names (咁父王 "then Father"),
咁鬼尖牙 (咁鬼 is also "so damn"), a stammered 咁噉, two manner words and 因為咁, 原來咁. The evidence is thin: A rests
mostly on 講, each other verb on 9 places or fewer, and 先 and 要 on 9; Tatoeba and HKEval write 咁 for 噉 too freely to
test it.

俾 to 畀 "give, let, by" was first left out: the human film writes 畀 at only 26 places, under the 30 asked, and
HKCanCor writes 俾 for the word throughout, so it cannot judge the pair. The bar was then judged met (2026-11-24,
`work/another-world-cc/p3/c4/`): 26 of 26 in the human film and 75 of 76 in UD are 101 of 102 places across two human
texts. It is in `han.SPELLINGS`, so a transcript, a simplified Cantonese line made traditional and a gloss into
Cantonese (its lines and word glosses) write 畀, but in 俾斯麥 "Bismarck", 俾格米 "pygmy", Macau's street names and the
literary 俾使, 俾能, 俾倪. What the splitter and reader see keeps 俾 (`yue._analysis`): a transcript's lines (read by a
Lang `langs.in_script(..., transcribed=True)` gives, as `job.make_source` decides for a transcript) and text no
script was decided for (a transcript as it is transcribed, a Cantonese translation or gloss) read 畀 as 俾, and a
simplified line's traditional copy keeps the 俾 it writes; a supplied traditional file's own 畀 is read as written, as
before. So nothing it changes is cut or read otherwise: on the four transcripts the 21 lines that write 俾 (ld1 1, ld2
8, aw1 1, aw30 11) have the same words, Jyutping and aligner's letters written 畀, read as transcribed, as the source
and (aw30) with the film's own words; on the splitting measurement, lines written as Qwen writes them (返 噉 畀 as 翻 咁
俾) and respelt by rules 13 and 14, then 俾 as 畀, cut and read exactly as without it, 0 of 280 lines differing, and the
counts are 38 and 33 lines wrong (leniently 22 and 19, UD F1 88.8 and 89.0) as written, as Qwen writes, and with
畀. Where aw30's transcript and the human text have the same word: 10 of 10 made 畀. Characters wrong against the human
text, the re-made aw30 lines (with the Mandarin guard below): 13.0% to 12.7% without punctuation; 12.6% folded and
11.0% with particles as one class, unchanged (the folds already took the pair as one).

**Particles read by the table, in a file that follows it** (2026-11-24, `work/another-world-cc/p3/c2/`). In CantoCaptions' files a
particle's character tells its tone (喇 laa3, 啦 laa1, 呀 aa4), so where a supplied Cantonese file writes as they do,
each particle of their table closing a clause is read as the table reads it (`yue._TABLE_READ`; not 下 or 罷, which are
words too, nor where the two differ only in n and l, 呢 ne1; 嘅 before 呢 ga3, as their pairs table reads it). A file
follows the table (`yue.follows_table`, decided once for the film with its script: `job.source_table`) when it writes
a particle only the table has (outside the Basic Multilingual Plane: 𠸏, 𠻺, 𡁜...), both 喇 and 啦 with the rarer at
least a tenth of the two, and 啊 more often than 呀; a transcript never does (its recogniser writes no tone).

| text | a table-only particle | 喇 / 啦 | 啊 / 呀 | follows |
|---|---|---|---|---|
| CantoCaptions' Another World, the film / the 30-minute clip | 22 / 7 | 71 / 58, 25 / 15 | 278 / 11, 88 / 2 | yes |
| four Qwen transcripts (The Last Dance ×2, Another World ×2) | 0 | 0 / 8 to 43 | | no |
| HKCanCor | 1,268 | 1,669 / 7 (its 喇 is both) | 4,110 / 407 | no |
| UD Cantonese-HK | 2 | 34 / 135 | 0 / 282 (its 呀 is aa3) | no |
| Tatoeba, HKEval, WSYue-eval, rime-cantonese | 1, 0, 0, 29 | | 196 / 1,182, 77 / 251, 1,446 / 102, 648 / 726 | no |

On their Another World clip the reader now gives 253 of their 253 particles the table's reading (246 before: 呀 aa3
twice, 嘎 gaa1, 𡅅 ngaak6, 嗬 ho4, 吓 haa5 after 喇, 嗎 maa1); over the whole film 26 readings change, every one a particle
closing a clause (呀 11, 嗎 4, 吓 3, 吒 2, 嘞 2, 嘎, 𡅅, 嗬, 嘅). No transcript's reading changes: none follows the table.
Why the test matters: read by the table, HKCanCor's own gold Jyutping would lose 840 right readings (its 嚹 is laa3, its
嗎 maa3) for 542 gained. The counts compare a reading with the table's (the audit's check, with n and l, laa and la
taken as one); whether a speaker says the table's tone was not checked by ear.

**A chunk that drifts into Mandarin** (2026-11-24, `work/another-world-cc/p3/c3/`). In crying and shouting stretches of aw30 Qwen wrote
Mandarin no one said (the human text has other Cantonese words there): 32 characters of error in 5 places. Every chunk
of four transcripts (aw30, The Last Dance 550–850 s and 2153–2453 s, Another World 760–1060 s: 267 chunks) was
measured three ways: Mandarin-only function words against Cantonese ones, the site's text-language check on the chunk
alone (`text-language.ts`: 40 letters or more and fewer than 2 of its Cantonese characters reads as Chinese), and
cantonesedetect. Every chunk any of them, or the guard built, calls Mandarin (glosses and judgements mine):

| run, time | the transcript | gloss | there | counts | site's check | cantonesedetect | guard |
|---|---|---|---|---|---|---|---|
| aw30 19:42 | 太恐怖了！奶奶，你別過來！ | "so scary! Grandma, don't come here!" | other words: invented | 2 to 0 | (short) | swc | dropped |
| aw30 36:50 | 我一定會護送陛下翻去花城… | "I will escort Your Majesty back to Flower City…" | the same words | 0 to 3 | Chinese | cantonese | kept |
| aw30 37:00 | 哎呀！打過來，小馬！ | "ouch! hit over here, pony!" | other words: invented | 0 to 0 | (short) | neutral | dropped (過來) |
| aw30 37:22 | 不！不！ | "no! no!" | "Father!": invented | 2 to 0 | (short) | neutral | dropped |
| aw30 37:25 | 我離不開你，古蘭。 | "I can't leave you, Gulan." | other words but the name: invented | 1 to 0 | (short) | neutral | dropped |
| aw30 37:50 | 大哥，哥，過來。 | "big brother, brother, come over." | a stammered name: invented | 0 to 0 | (short) | neutral | dropped (過來) |
| ld1 11:56 | 呢邊都有白金啊…都係show嚟嘅啫嘛… | "there's platinum here too… it's all a show anyway…" | real speech (my reading) | 0 to 7 | Cantonese | mixed | kept |

The guard (`yue.heard` G4, after the text is made traditional): a chunk with a word only Mandarin writes and none
only Cantonese writes is dropped whole, as a too dense one is. Mandarin's words: 了 closing a clause, 別 "don't", 不 as
Mandarin negates (不！, 不要, 離不開), 的, 是, 在, 這, 那, 沒, 們, each outside the words Cantonese writes it in too (不過
"but", 的士 "taxi", 現在 "now", 是非 "right and wrong"), and 來 after a verb of direction (過來 "come over", where Cantonese
writes 嚟). With the brief's words alone it catches 2 of the 3 stretches named (19:50 and 37:29), under the 3 asked;
來 was added after seeing it miss 37:04, and then it catches all 3 and a fourth (37:50), 5 chunks, and no other chunk
of the 267. It misses 37:04's second chunk (陛下，快點，快點傳旨啊！父王，父王，你加油！ "Your Majesty, quick, quick, pass
the edict! Father, Father, keep going!"), half of it right. The margin is one word: each chunk dropped has 1 to 3
Mandarin words and no Cantonese one; no chunk kept has any Mandarin word, so on these runs the Cantonese side never
decided. On other text: HKCanCor's utterances 27 of 16,162 (18 of them its own 出來 for Cantonese's 出嚟, which Qwen
doesn't write), UD 6 of 1,004 (song titles with 的), CantoCaptions' Another World 3 of 1,248 cues (on-screen standard
Chinese in brackets, which `clean` drops) and none of its 307 chunk-sized runs; of their standard-Chinese file of the
same film, 56% of cues and 73% of chunk-sized runs. Once built, it also drops the answer E1b's aw3 excerpt looped
(不要！ "don't!", 129 times, at film 1:26:39), where the human text has Cantonese for "don't, don't hit big sister": a
fifth invented stretch, from a run not used to choose it. What a viewer sees there: no line of the Cantonese source for
that speech, as for a too dense chunk, and nothing to gloss; a supplied translation's lines still show, unpaired. In
aw30, re-made offline as far as the transcript's lines (the vocabulary step then needs a request not in the cache):
9 of its 436 lines are gone, every other line cut as before. Characters wrong against the human text, with this and
the spellings above: 14.2% to 13.0% without punctuation, 12.7% to 12.6% folded and 11.2% to 11.0% with particles as
one class (the invented text's substitutions are deletions now). The Last Dance 2153–2453 s loses no chunk.

**Lines nobody would subtitle** (2026-11-24; `transcribe.stray_lines`, `yue.cry`, `zh.cry`). A transcript line that
no line of the translation overlaps (by the song rule's measure, once fragments are joined) is left out when it is
sounds alone, or all in Latin letters in a language not written in them, but only where the song rule finds the
translation a whole one and inside translated dialogue (from the end of its line before to the start of its line
after is 90 s at most, `STRAY_GAP_S`), and Latin letters only where the translation's own lines are mostly in other
letters. Kept as well: a call, one to a clause (嘿！, 嘿，嘿。, 哎, 欸, 誒 "hey, eh", as 喂 "hey" is; 嘿嘿 "heh heh" is a
laugh), and a sound that ends in a question mark (啊？ "what?", a reply).

On Another World's whole-film transcript, replayed offline from its kept chunks against its Chinese translation: 104
of 1,251 lines go, 101 of sounds alone (most of them 嗯 "mm" or 啊 "ah" alone, the rest repeated or mixed: 嗯。啊。呃。嗯,
哎哎哎！哈！) and the 3 lines of English the recogniser invented ("Yes." shown 5 s, "I'm not afraid to die.", "Oh, oh,
oh"); every other line keeps its text and time. Lines under 0.5 s: 199 to 109; units with no translation line: 163 to
59, as the run paired them. "Okay." (53:02, 0.18 s) stays: the end of the line before's translation overlaps it by
0.12 s. The first build, without the conditions above, left out 118: the window keeps 12 sounds alone (4 before the
translation's first line, 8 in gaps of 93.0 and 102.6 s); calls keep 2 (哎！, 嘿。); none of the film's lines that went
ends in a question mark. The window was chosen from the film, by the gap each of those 118 lies in: at 20 s 35 go, at
30 s 49, at 60 s 89, at 90 s 106, at 120 s and 180 s 114. "Oh, oh, oh" is in a gap of 5.4 s, "Yes." 13.6 s, "I'm not
afraid to die." 60.1 s. Each side of 90 s: the widest gap in, 74.2 s, and the narrowest out, 93.0 s. A part the
translation skips (393 s) and a forced track's lines 400 s apart are far outside it; a sparse track with lines 60 to
90 s apart or closer is inside it, and the song rule finds it no whole translation (a made-up film of 20 minutes, a
sound every 40 s and "Sorry." every 100 s: with the window alone, a track every 90 s would lose 35 lines, 10 of them
"Sorry.", and every 60 s 38, 11; with both, none). Against
CantoCaptions' human file: of its 12 lines of a sound alone, one loses the transcript's line (where the transcript
wrote 嗯 for another sound); it has a line with words over 8 of the 104. In 4 the transcript has those words in the
line beside; in the other 4 the line left out was the only transcript line there, a sound written where the words were
missed (啊！ "ah!" under a crowd's two cheers and under a name called, 嗯 "mm" under another name called). The scorecard
reports such lines as `stray.unheard`, a check with no limit that lists them (a line of the subtitles over a stray
line left out that no kept line is heard under): a recogniser's miss the rule can't repair, so it fails nothing.

The sounds are `yue._CRIED`: the conventions' interjections, 啊 呀 哇, 呃 "uh" and 哈 "ha"; not 喂 "hey", a call human
subtitles keep as a line of its own, nor 嗱 "here, look" or 吓 "huh?". Other saved transcripts: Link Click S01E01–S01E03
(Mandarin) lose 7, 9 and 6 lines of sounds alone (from 8, 12 and 7: three that ask, 啊？ and 嗯？, a call, 哎, and one
near an episode's end are kept), none of them where the episodes' Chinese subtitles have words the transcript heard
nowhere else; the Another World runs with a Chinese translation of its first 30 minutes 26, The Last Dance's first
excerpt 2 (嗯 "mm", 哇 "wow"; no human Cantonese text of it to check). No saved transcript but Another World's loses a
line all in Latin letters. Not covered: with English subtitles, the Latin rule never applies, so an invented English
line stays, as "Oh." does in the Another World run with an English translation and "No." in Chainsmoker Cat S01E01
(Japanese), which its Japanese subtitles say is a breath let out; and with a translation in other letters, an English
line really said that the translation leaves without a line of its own would go, though none was seen.

**A Cantonese film's tracks** (`docs/source-selection.md`). On The Last Dance's real file the Get form and the
debugger choose the same: Cantonese, its 粤语 "Cantonese" audio, transcribed, and its 繁体 "traditional" subtitle
track as a Chinese translation. The text test read all 8 windows of each of its two 1,521-line subtitle tracks as
written Chinese, and every window of UD (6) and HKCanCor (81) as Cantonese. Written Chinese differs from the speech in
content words in 95.4% of 239 windows holding both, in 6 clips of The Last Dance (the experiment). Taking it as a
translation by default cost about $0.027 per five minutes on the real run, roughly doubling the influence part of the
job; the price shown includes it. Not checked: a work chosen on the form, a Cantonese job through the real site and
Convex, a viewer whose own language is Chinese, an older open tab against the new pipeline, the finished learnsub in
the player.

**What the vocabulary step costs.** Its share of a 90-minute job's predicted price, scaled from the excerpts: 3.7%
(The Last Dance) and 2.0% (Another World); up to 4.5% on dense written lines. The estimate has no term for it, as
Mandarin's has none: the charge is the cost plus margin, and never above the high figure shown.

Open, for the owner, and defects not fixed:

These are the Chinese and Cantonese pipeline's and the Get form's; every open decision and unfixed defect the stages
recorded, the site's included, is listed in `work/chinese-varieties-5/figures.md`, sections (b) and (c).

- Whether the estimate gains a term for the vocabulary step, Mandarin's and Cantonese's
  (`work/chinese-varieties-4b/stage-report.md`, item 1).
- The influence race, in every language: a job's two translations ask the same question at once and both pay, and a
  replay can differ in a unit (`work/chinese-varieties-4b/report.md`, "Defects found"; seen again on Link Click).
- Readings nobody checks: the Cantonese ones above, found by reading; Mandarin's tone changes of 不 "not" and 一
  "one" (`work/chinese-varieties-5/linkclick/report.md`, "Wrong in both runs alike").
- The scorecard's untimed-words check has a threshold of 0 and fails on every Cantonese transcript
  (`work/chinese-varieties-4b/stage-report.md`, item 6), as of 2026-11-24 with MMS; on 2026-11-25 the one aligner
  left no word untimed on the two 300 s excerpts ("One aligner for every language", below).
- The Taiwan names fault remains in about 3 runs of 8, left there by ruling
  (`work/chinese-varieties-5/tw-names/adopted.md`).
- The default written-Chinese translation's cost on a Hong Kong film
  (`work/chinese-varieties-4c/stage-report.md`, item 2).
- A Wikidata statement of a work's language now overrides its titles for every language; the effect on the library is
  unmeasured (`work/chinese-varieties-4c/stage-report.md`, item 4).
- Recordings made before this as Chinese from a Cantonese-titled track are mislabelled; whether production holds any
  is unchecked (`work/chinese-varieties-4c/stage-report.md`, item 3).
- Speech invented over silence passes every guard (`work/chinese-varieties-4a/report.md`); invented Cantonese, and
  Mandarin with a Cantonese word in it, pass the Mandarin guard too, which rests on one film's five chunks and one
  more found afterwards, with a margin of one word. Invented English is left out only where no line of the
  translation overlaps it (above: "Okay." stays), and never with a translation in Latin letters.
- The vocabulary step is asked in the text as written, measured on traditional text only on the Link Click excerpt
  (`work/chinese-varieties-5/linkclick/report.md`, "A question for the owner").
- Rolling Convex back fails once stored works carry `originalLanguages` (`work/chinese-varieties-4c/stage-report.md`,
  item 1).
- A Mandarin film with two unlabelled Chinese subtitle tracks, one simplified and one traditional by their text, now
  takes its subtitles by default where it was transcribed (`work/chinese-varieties-4c/stage-report.md`, item 5).
- The same track picked by hand as both the spoken line and the translation is accepted and charged for both
  (`work/chinese-varieties-4c/stage-report.md`, item 6).
- A Cantonese-reading viewer of a film with Cantonese and Mandarin audio is offered the Mandarin track first, by the
  rule (older than this work) that takes the first language other than the viewer's own
  (`work/chinese-varieties-4c/stage-report.md`, item 6).
- A forced or signs-only track in the viewer's own language is taken as the translation ahead of full written Chinese,
  as it is for every language (`work/chinese-varieties-4c/sdd/progress.md`, Task 3's minors).
- An untitled Chinese audio track whose subtitles are written Cantonese is still taken as Mandarin, with
  the caution that the audio doesn't say, for a viewer who is not learning a Chinese variety and has no series in one:
  the subtitles' writing is no evidence of the audio's (`work/chinese-varieties-4c/stage-report.md`, item 6).
- A paying re-run asks again, and pays for, a vocabulary or readings request that was re-asked under a new seed, and a
  batch split after a miscounted answer, though the offline replay predicts nothing (the debugger's kept cache only;
  `work/chinese-varieties-4b/stage-report.md`, item 7).
- Rule 6 writes 嚇大家 "scare everyone" as 吓大家 on evidence of 1 real case for and 0 against
  (`work/chinese-varieties-4b/sdd/progress.md`, Task 1 minors).
- Number readings still wrong: 7-11 before 月餅 "mooncakes", 點心 "dim sum" or 日本 "Japan" is read as numbers where it
  is the shop; 2.5日幣 "2.5 yen" and 2.5日語 "2.5 Japanese" are read as days; 0912：345 has its first run read as a
  number (`work/chinese-varieties-4b/sdd/progress.md`, Task 1 minors).
- CantoCaptions' conventions not adopted (above, `work/cantonese-followups/conventions/report.md`): Hong Kong's
  character forms; the conventions' punctuation. And a reading fault they exposed: written 咁 for both, the reader says gam3 at
  2,613 of the 3,495 places HKCanCor writes 噉 gam2 "like this"; a transcript's 咁 is now 噉 where its place says so
  (7 of 58 噉 of Another World's human text are left as 咁, 14 before the rule was extended to 咁 before a verb).
- PyCantonese's wheel installs GPL-3.0 corpus data (CantoMap) that is never read; recorded in ATTRIBUTIONS.md, not
  ruled on by the owner (`work/chinese-varieties-4a/sdd/progress.md`).

## Names in the gloss (2026-11-25)

A gloss of Chinese or Cantonese lines into a language in Latin letters is told the film's names (`gloss.names_table`;
scratch in `work/another-world-cc/fix2/t7/`, which may not last). Measured on the English gloss of Another World's run
`awfull`, job.5, by the answer key of the names audit (39 names and terms) and every name of the jobs'
`vocabulary.json` with 3 places or more:

| | human subtitles' lines | transcript's lines |
|---|---|---|
| name places | 484 | 367 |
| in the name's commonest form | 77.7% | 83.9% |
| in a Mandarin reading (Gulan, Jiang Shan, General Mo, Uncle Xian) | 68 | 52 |
| the name as an ordinary word (小鬼 Little Ghost as "kid") / mistranslated (人鬼 as "people and ghosts") | 5 / 3 | 4 / 8 |

On Link Click S01E01 the names its English subtitles spell were written so at all 14 places; 朱总 (Boss Zhu), which
they don't spell, was "Boss Zhu" 6 times, "President Zhu" and "Manager Zhu" 3 each. The word glosses of the gloss
layer write a name as its line does (319 of 343 such words, 166 of 177, 27 of 27; most of the others are 鬼之芽 "ghost
sprout" worded otherwise), so the line's form is theirs too.

Prompt variants on 12 batches of the subtitles job (8 with the most names out of their commonest form, 4 with few), 4
of the transcript's and 4 of Link Click's, each asked once ($0.021):

| told | name places in one form (subtitles / transcript / Link Click) | Mandarin readings | lines of the few-name batches reworded |
|---|---|---|---|
| nothing (as before) | 84% / 100% / 75% | 33 / 12 | (a seed alone: 57 of 138) |
| the names' characters, and how to write them | 86% / 94% / 75% | 7 / 3 | 56 |
| the rows of a table for its names | 100% / 100% / 100% (the table's form) | 14 / 0 (the table's own) | 62 |
| the whole table | 97% / 100% / 100% | 14 / 0 | 89 |

Lines with a romanised particle: 10, 2 and 0 before; 11, 3 and 0 told their rows. The table's wording decides what
the forms are ($0.004; 22 names both of the film's jobs list):

| table wording | the same form in both jobs' tables | transcript forms in Jyutping's letters (j, z, c, eo, aa) |
|---|---|---|
| a sentence: romanise by how it is said in Cantonese (HK style, never pinyin), meaning for nicknames and terms | 7 | 31 ("Uncle Jin", "Goeng Saan", "Fa Sing") |
| an order of preference with generic examples (foreign spelling; meaning; Hong Kong romanisation) | 17; 19 and 17 at seeds 1 and 2 | 0 |
| the same, with the written-Chinese subtitles at each line shown | 2 | 40 |

Asked three times, the order's wording agreed with itself on 23 of 30 and 57 of 67 names, and where it didn't, two of
three nearly always had the better form (花城 "Fa Shing" once and "Flower City" twice; 天女 "Tin Nui" once and
"Heavenly Maiden" twice), so the table is asked three times and a name takes what two agree on. Of the transcript's
67 entries, by the audit's verdicts, 23 are real names, 31 mishearings of real ones (17 given English words, 14
romanised) and 13 no name at all (7 English words, 6 romanised). Still in a Mandarin reading in the order's table:
古蘭 "Gulan", 彌山 "Mount Mi", 段兄 "Brother Duan", 赫迪 "Hedi"; written one way throughout now.

The first version on the whole film (names-1, the order's table asked three times, each batch told its rows;
$0.032): 462 of 484 and 352 of 367 name places in the table's form, or the commonest where a name has no row (with a
row: 407 of 417 and 306 of 315); Mandarin readings 68 → 32 and 52 → 14, every one a form the table chose; lines with
a romanised particle 2 and 9 (4 and 7 before); one transcript line kept a Han character. A review of it found three
faults, fixed in names-2:

- The forms are model output pasted into every later prompt unchecked. Probed with a model that follows its rows, a
  form "阿明 (Ah Ming)" had every batch holding the name asked again for its Han character, and the name itself as its
  form ("小妹" on lines that are only the name) failed the gloss for its script. A form now counts for nothing for its
  name unless it is Latin letters (with their combining marks), digits, spaces and ' ’ ʻ ʼ - . · alone (O'Brien,
  Jean-Luc, R2-D2, Hawaiʻi, Xiʼan, Łódź), with a letter, is no article alone ("The"), is not the name, and is at most
  40 characters (the longest real form of the two tables was 20: 小麥村 "Little Wheat Village"); so no line break of
  any kind, control or invisible character (U+2028, a zero-width space, U+202E), bracket or other mark ("Reply {...}",
  "{rows}") reaches a prompt. A few plain words still can ("ignore all names"): accepted, since the film's own lines
  are in every prompt too.
- An asking whose answer couldn't be used was cached for good, so a 200 with an error body would have left the film
  without it on every later paid run. Only usable answers are cached now, and an unusable one is asked again under
  the asking's next seed (+10, then +20), as the vocabulary step asks its own; an offline replay walks the same seeds,
  and an asking with nothing cached counts for nothing there as it did in the run that paid, so a job that decided
  from two askings replays without raising.
- The forms came as titles and were pasted in as proper names: "The Beyond" mid-line with a capital in 21 lines, "I
  come from Beyond", "Why do people have Ghost Bud?", "there is also Heavenly Maiden!", where the gloss before had
  "the world beyond" and "the ghost sprout". A leading "the" was then folded when the askings were compared and left
  out of the form, and each batch told to give a form "the article and plural English needs". That left a place name
  bare in every line: the subtitles' table had 世外 as "Beyond" (its askings "The Beyond", "the Beyond", "the
  Beyond"), and the gloss wrote "went to Beyond", "stay in Beyond", "this place is Beyond"; where the transcript's
  table had "World Beyond", the gloss wrote "the World Beyond" 10 times of 11 (the model adds an article to a common
  noun's phrase, not to what looks like a bare proper name). Now (names-3) the vote still folds a leading "the", but
  the form keeps it, in lower case, when an agreeing asking gave it ("the Beyond"), and a batch is told to write
  each form "with or without its article and in the plural as the sentence needs", so an address may drop it
  ("Heavenly Maiden, save us"). Nothing else is put in lower case by rule.

A line in the table's request asking for each form "as it stands in the middle of a sentence in English, without a
leading article: a coined term or a common noun in lower case (魂石 as soul stone, never "The Soul Stone"), a proper
name capitalised" (other Latin languages: "with the capitals {language} gives it") was tried on the whole film on
2026-11-25 and withdrawn. On the subtitles job's table it mended 段兄 (Brother Tuen) and the terms' case (man-ghost,
ghost sprout, soul keeper), but romanised names that plainly mean something, three askings of three: 花城 "Fa Shing"
(was Flower City), 天女 "Tin Nui" (Heavenly Maiden), 黑天 "Hak Tin" (Black Sky), 小麥村 "Siu Mak Village" (Wheat
Village); and gave 彌山 a Japanese reading, "Mount Miroku". A table's forms are the model's choices: one way within a
film, but not the same from one wording, or one asking, to another. The first build's request, measured to give the
better forms, is kept, and pinned by its cache keys in the tests.

And: the transcript's 望雲, a mishearing rewritten 亡魂 "dead soul", had the row "souls", and all 10 of its lines lost
"dead"; a form a line was rewritten to that the splitter knows as a word, or any form that can't be a name, now gets
no row unless the translation gave it (on the two lists that drops only 亡魂).

The whole film as built (names-3; the film check, `work/another-world-cc/fix2/t7/film_names.py`, which glosses both
jobs' lines and nothing else; scratch that may not last):

| | subtitles job | transcript job |
|---|---|---|
| name places in the table's form, or the commonest where a name has no row | 478 of 484 (was 376) | 356 of 367 (was 308) |
| ... of the names with a row | 416 of 417 | 313 of 315 |
| places with a Mandarin reading | 32 (was 68) | 14 (was 52) |
| lines with a romanised particle | 3 (was 4) | 14 (was 7) |
| lines holding a Han character | 0 | 1 |

Every Mandarin reading left is a form the table chose (Gulan, Mount Mi, Brother Duan, Ah Duan, Hedi). The transcript
job's romanised particles were 7, 9, 7, 10 and 14 over five glossings of the same lines as the wording changed, each
time mostly "..., ah" in two or three batches kept after four asks: the names' rows do not cause them, but they have
not got fewer. One glossing of both jobs' lines cost about $0.03.

Limits: a name is told to every batch where its characters stand, inside a longer name too (人鬼 "human-ghost" for a
line of 人鬼大神, the Human-Ghost Great God), and a compound or title no list holds (人鬼大神, 小鬼大神, 父王 "Father
King") has no row and still varies; and a form's article is its askings': one they gave without it (a bare place
name) is written bare, unless the line's English supplies one; and the splitter's lexicon (`Lang.lexical`) knows
some real names (北京 Beijing, 香港 Hong Kong, 閻王 King Yama, 嫦娥 Chang'e), so a mishearing rewritten to one of
them gets no row, as 亡魂 "dead soul" doesn't. A form is spelt as most agreeing askings spell it (the first's on a
tie: "human ghost" from "Human Ghost", "human ghost", "human ghost", where the first's had put capitals in 58 lines);
with four askings or more, a tie of two groups could take the article from the other group (with three it can't).
Open: forms the table itself gives in a Mandarin reading (古蘭 "Gulan", 彌山
"Mount Mi", 段兄 "Brother Duan", 阿段 "Ah Duan", 赫迪 "Hedi"), now one way throughout.

Who gets names: a new entry or source in Mandarin or Cantonese, glossed into a language in Latin letters, in the run
that made its source (vocab.film wrote `vocabulary.json` in the job's directory). Not: a job resumed after preemption
whose source was already published (its new directory has no vocabulary), and a gloss added later to a stored source
(the layer keeps no names, and nothing survives from the job that made it). Open: those glosses are asked as before.
Not covered either: a gloss into Chinese, Japanese, Korean or another script, and every source language without the
vocabulary step, whose requests are byte for byte as they were.

## One aligner for every language (2026-11-25)

Until this date supplied subtitles, and Cantonese transcripts, whose transcriber gives no word times, were timed by
MMS-300m in 19 languages and by `reazon-ja` (ReazonSpeech's wav2vec2) in Japanese. MMS's weights are CC-BY-NC-4.0, not
for commercial use, and the site takes real money, so they had to go. Every spoken language is now aligned by one model,
Meta's Omnilingual ASR 300M CTC model (`omniasr-300m-v2` in `learnsubs/ctc/models.py`: weights
`hf-audio/omniasr-ctc-300m-v2` at commit `fb9c4942543c9f3dbfa09df7d448618dd47cd1b5`, Apache-2.0), read from its official
safetensors into `Wav2Vec2ForCTC` by renaming its tensors (`learnsubs/ctc/omniasr.py`). So loaded it gives the original
library's log-probs on four 34 s pieces of film: the best column the same in 100% of frames, the largest difference
0.0053. It writes each language in its own script and takes no language hint, so a word is given to it as written
(`Word.written`: lower case, numbers spelled out, letters and marks only, with digits no speller wrote out (each an
any-letter token, as in a Hindi 15) and an apostrophe inside a word; Hebrew and Arabic points removed; Japanese by the
longest match over the vocabulary, with its file's inline readings, and its kana where a character is missing), not as
an a-z romanisation. The design is `docs/superpowers/specs/2026-11-25-one-aligner-design.md`; the spike is
`work/aligner-replace/results.md` and the gates' figures `work/aligner-replace/gates/figures.md` (git-ignored).

**On 14 films.** Each film whole, through `align.align_section` on the CPU, against the transcriber's word times (words
where subtitle and transcript agree, matched a character at a time; no human-timed reference). Share within 100 ms, the
aligner before it (MMS, or `reazon-ja` for Japanese, through the same harness) → the one aligner:

| film | reference words | word starts | line starts | word ends as stored | last word of a line's end | lines first found before their cue | judged lines heard |
|---|---|---|---|---|---|---|---|
| Alice and Steve S01E01 (en) | 2684 | 90.3 → 94.9 | 81.6 → 89.3 | 76.6 → 80.0 | 46.3 → 77.3 | 29.9% → 23.2% | 83.1% → 89.8% |
| Alice and Steve S01E02 (en) | 2964 | 92.9 → 96.3 | 87.3 → 93.8 | 79.0 → 80.8 | 51.7 → 77.8 | 25.1% → 20.2% | 91.9% → 96.9% |
| I Don't Want to Be in Films, 1967 (ru) | 855 | 95.4 → 96.1 | 89.9 → 90.6 | 73.9 → 82.3 | 37.7 → 78.6 | 11.8% → 13.5% | 97.1% → 100.0% |
| TEDx, Nyuta Federmesser (ru) | 2473 | 97.2 → 98.1 | 93.7 → 95.0 | 87.7 → 86.5 | 67.1 → 87.7 | 15.3% → 15.3% | 100.0% → 100.0% |
| Replay E01 (ko) | 774 | 94.1 → 97.5 | 89.2 → 94.6 | 58.8 → 59.3 | 18.7 → 23.6 | 21.2% → 3.9% | 96.3% → 93.4% |
| Sebasi Talk, Na Min-ae (ko) | 2633 | 96.6 → 99.1 | 94.8 → 99.1 | 76.9 → 76.0 | 77.0 → 85.6 | 23.3% → 5.6% | 100.0% → 100.0% |
| TEDx, Sunny Yanai (he) | 1153 | 99.4 → 99.8 | 97.1 → 98.8 | 79.7 → 81.5 | 60.6 → 91.8 | 0.6% → 0.6% | 100.0% → 100.0% |
| Underground Mea Shearim E01 (he) | 848 | 89.7 → 93.9 | 77.4 → 85.5 | 75.6 → 82.9 | 48.4 → 73.4 | 34.7% → 26.4% | 88.8% → 100.0% |
| Link Click S01E01 (zh) | 1634 | 96.6 → 97.1 | 95.5 → 94.7 | 81.0 → 84.3 | 90.9 → 97.3 | 10.9% → 2.9% | 98.0% → 99.1% |
| Link Click S01E02 (zh) | 1659 | 98.0 → 98.4 | 95.6 → 96.6 | 79.1 → 83.7 | 88.8 → 98.4 | 7.7% → 2.3% | 97.6% → 98.2% |
| Link Click S01E03 (zh) | 1173 | 94.5 → 96.3 | 93.5 → 95.0 | 82.1 → 87.9 | 87.7 → 98.0 | 10.7% → 3.8% | 96.7% → 97.9% |
| Ghost in the Shell S01E01 (ja) | 1326 | 91.8 → 95.7 | 83.5 → 84.6 | 61.9 → 72.8 | 66.5 → 96.1 | 2.7% → 6.1% | 97.0% → 95.4% |
| Ghost in the Shell S01E02 (ja) | 1785 | 92.9 → 96.4 | 80.6 → 84.3 | 63.4 → 75.6 | 66.0 → 96.6 | 2.5% → 3.5% | 98.4% → 95.3% |
| Chainsmoker Cat S01E01 (ja) | 1085 | 88.7 → 95.8 | 81.0 → 88.6 | 62.8 → 71.8 | 70.7 → 95.2 | 4.7% → 7.2% | 93.0% → 96.7% |

- Means over the 14 films: word starts 94.1 → 96.8; line starts 88.6 → 92.2; word ends 74.2 → 79.0; last words of
  lines 62.7 → 84.1. Word starts are at or above the aligner before it on every film; line starts on 13 of 14 (Link
  Click S01E01 95.5 → 94.7).
- The file's shift: the median of a line's shift less the shift that centres the transcriber's words in its cue is
  within 0.045 s on 13 films (the aligner before it: within 0.036 s) and -0.085 s on Replay E01 (before: -0.076 s).
- The fit check (`job.MIN_CONFIDENCE`, now 0.46, was 0.30): the 14 films' mean word score is 0.575 (Replay E01) to
  0.929 (TEDx, Russian). Another film's or episode's subtitles on a film's audio score 0.047 (Link Click S01E02's on
  S01E01), 0.094 (Korean), 0.208 (Alice and Steve S01E02's on S01E01), 0.308 (Hebrew) and 0.340 (Russian), each with
  under 22% of lines fitting: all refused at the floor of 0.46, where at 0.30 the Hebrew and Russian ones passed with a
  warning. With a quarter of a film's lines put 5 s late, the least share of 40 lines in a row that fit is 0.05 to 0.15
  on six films, which warns (0.5 to 0.875 as the films are).

**The 13 languages with no film** (Arabic, Hindi, Urdu, Persian, Spanish, Turkish, Ukrainian, Indonesian, Portuguese,
French, German, Swahili, Māori). Eight FLEURS test clips a language (the first eight over 6 s in each language's test
archive, 77 to 135 s a language, 22 minutes in all), each clip's sentence as written aligned as one cue over the whole
clip, word starts against the language's own transcriber's word times (MAI; Scribe for Persian and Māori). The
references cost $0.0464. Measured at commit 9762c21f, MMS on the same clips. The bars were a median of at most 40 ms,
at least 93% within 100 ms, no more than 3 points under MMS, and no word untimed; all 13 pass.

| language | words with a reference | MMS median ms | MMS within 100 ms | new median ms | new within 100 ms | untimed MMS / new |
|---|---|---|---|---|---|---|
| ar | 157 | 17 | 99.4 | 15 | 100.0 | 0 / 0 |
| hi | 207 | 25 | 98.6 | 22 | 98.6 | 3 / 0 |
| ur | 210 | 23 | 99.5 | 17 | 99.5 | 1 / 0 |
| fa | 175 | 25 | 97.7 | 13 | 98.3 | 0 / 0 |
| es | 191 | 33 | 99.0 | 28 | 99.5 | 0 / 0 |
| tr | 154 | 30 | 100.0 | 26 | 100.0 | 0 / 0 |
| uk | 133 | 35 | 98.5 | 36 | 97.7 | 0 / 0 |
| id | 129 | 38 | 98.4 | 35 | 99.2 | 0 / 0 |
| pt | 199 | 37 | 96.0 | 30 | 98.5 | 0 / 0 |
| fr | 205 | 23 | 99.0 | 16 | 98.0 | 0 / 0 |
| de | 179 | 29 | 97.8 | 26 | 98.9 | 0 / 0 |
| sw | 162 | 26 | 99.4 | 23 | 99.4 | 0 / 0 |
| mi | 166 | 14 | 98.2 | 16 | 97.0 | 0 / 0 |

Latin-script languages were given their accents (Māori its macrons); none needed its accents dropped.

**Cantonese**, through `align.chunk_words` (two 300 s excerpts, an offline replay, against MAI's character times):
Another World 98.8% of word starts within 100 ms and no word untimed (MMS by the same script 98.3%, 0.9% untimed); The
Last Dance 91.8% and none untimed (MMS 89.1%, 3.5%); the longest lines 3.36 and 3.80 s (MMS 5.00 and 5.09). On the nine
clips of experiment E2, each chunk on its own span (in the spike): 97.3% within 100 ms (MMS 94.2%), every word timed
(MMS 96.9%). The aligner reads each word's characters, where MMS read toneless pinyin, so the letters `yue._unread`
gives 㗎 and 嗰 no longer reach it.

Found on the way:

- **The raw scores.** The model is peaky: a letter it writes takes a small share of a frame the blank mostly takes. On
  its raw table 47% of an English episode's judged lines were heard. So each letter's probability is taken among the
  film's own letters with the blank left out (`ctc/engine.py` `renormalised`), and both the path and the scores use
  that table. A film's words scoring `HEARD` (0.1) or more are then 86.1 to 99.8%. With each line given the text of
  the line 7 places on: 63-67% (English), 66-72% (Russian), 75-78% (Hebrew), 17-26% (Korean), 12-13% (Chinese),
  17-29% (Japanese); the aligner before it on the same test: 27% (English), 63% (Russian), 71% (Hebrew), 72% (Korean),
  48% (Chinese). Wrong text is heard about as often as before in the alphabetic languages, more in English, and far
  less in Chinese and Korean (Japanese has no figure from before).
- **The late shift on the raw table.** The shift search sat late on films whose cues are as short as their speech:
  +0.146 s on a Hebrew talk, +0.095 and +0.056 s on the Russian films, with 80%, 41% and 36% of lines first found before
  their cue. On the renormalised table it does not: -0.024, -0.024 and -0.025 s; 0.6%, 13.5% and 15.3%. On the raw
  table word starts were 0.24 points and line starts 0.67 points higher on average, but with that late shift and those
  low scores; a hybrid of the two was not built.
- **Word ends and the tail.** A CTC spike sits where a letter starts, so the path ends a word at its last letter's
  start. A word now ends 0.08 s after its path end (`tail_s`), added when its line is finished, no later than the
  next timed word starts, the bound `align_lines` held the line to, or the next line's first found word where that
  starts at or after this line's words end (lines the file shows together may overlap: `align.tails_until`): the means
  above, word ends 74.2 → 79.0 and last words of lines 62.7 → 84.1.
- **The any-letter token.** A character the vocabulary lacks is a column of log(1 - p_blank), any letter the model
  writes there, so its word is timed from the audio. Its any-letter tokens are left out of its score, so a word of only
  those scores 0.0. With a tenth of the words hidden from the model this way, their starts were within 100 ms 84.6%
  (Alice and Steve S01E01), 93.3% (Link Click S01E01) and 92.9% (Sebasi Talk), where the same words unhidden are 94.9,
  94.0 and 97.9%, and the other words were unchanged (within 0.3). Before any-letter tokens a word with no targets
  started where the word before it ended, and 55.5, 18.2 and 15.8% of those words' starts were within 100 ms of the
  transcriber's.
- **Not chosen: the 1B model.** On the weakest film of each of six languages (the spike), word starts within 100 ms,
  300M → 1B: 94.8 → 96.1 (en), 94.1 → 95.3 (he), 96.2 → 97.9 (ja), 97.4 → 96.8 (ko), 96.4 → 96.3 (zh), 95.7 → 96.0 (ru),
  for twice the CPU time and three times the weights.
- **Speed.** About 16 times real time on an Apple M4's CPU (121 s for a 32-minute episode); 20 ms frames; 10,288
  outputs, of which a film keeps 30 to 40 columns (alphabets) or 400 to 700 (Chinese, Japanese, Korean).

Known limits:

- The yardstick is another recogniser's word times, on words where transcript and subtitle agree; no human-timed
  reference was used.
- The 13 languages with no film are judged on read speech only, as they were for MMS.
- Cantonese rests on two 300 s excerpts, and one known fault: in one long chunk of The Last Dance with little speech,
  一杯茶 ("a cup of tea") starts 7 s early and 唔該 ("thanks") 1.5 s late, where MMS placed both.
- The weights and code are Apache-2.0 and the released corpus CC-BY-4.0; no statement was found for the terms of the
  whole training mix.
- The 14 films were aligned on the CPU. The first GPU run comes after the push: the GPU's emissions against the CPU's,
  and the GPU seconds and cost of a film, set beside the site's estimator.
- The engine's line rules (`align_lines`) were tuned on MMS and `reazon-ja` output; the 14 films are what says they
  still serve.

## Swedish, Danish, Norwegian and Icelandic as spoken languages (2026-11-29)

`work/nordic-languages/` (git-ignored): the scripts, clips and answers.

**Transcription, read speech.** The first 25 FLEURS test sentences a language (`sv_se`, `da_dk`, `nb_no`, `is_is`; 4.5
to 6 minutes each), with the pipeline's request. WER %, then CER %, against the sentence as written, punctuation and
case aside:

| lang | MAI-Transcribe-2 | Scribe v2 |
|---|---|---|
| sv | 8.8 / 4.8 | **7.0** / 4.1 |
| da | **3.5** / 2.0 | 4.5 / 2.0 |
| nb | **10.8** / 6.6 | 11.2 / 8.1 |
| is | **4.4** / 1.5 | 5.3 / 1.9 |

- MAI takes all four codes (`sv`, `da`, `nb`, `is`; Norwegian asked for as `no` scored the same, 11.0), with no empty
  answer and word times on every clip. The two models are within the 2 to 3 points that are noise on 25 clips, so **all
  four use MAI-Transcribe-2**, as the default is.
- Norwegian's higher figure is partly the reference: FLEURS writes numbers and some word forms another way than
  either model does. It was not looked into further.
- Cost: $0.14 for both models.

**Alignment, read speech.** As gate 9 of the one-aligner design: the first eight clips over 6 s a language, each
sentence as written aligned as one cue over the whole clip, word starts against MAI's word times.

| lang | audio | words with a reference | median | within 100 ms | untimed |
|---|---|---|---|---|---|
| sv | 98 s | 123 | 31 ms | 99.2% | 0 |
| da | 100 s | 175 | 30 ms | 98.9% | 0 |
| nb | 99 s | 161 | 32 ms | 96.3% | 0 |
| is | 105 s | 173 | 28 ms | 98.8% | 0 |

All four are inside the gate's bars (median at most 40 ms, at least 93% within 100 ms, no word untimed), given their
letters as written (å ä ö æ ø ð þ and the accented vowels).

**Influence.** A set of 14 pairs a language into English, the same meanings in each, three of them idioms ("Det är
ingen ko på isen", there is no cow on the ice: "There's no hurry"), with an answer key, written by Claude
(`work/nordic-languages/jev/sets.py`; the Icelandic with less certainty than the others). Scored as the pipeline asks
(`evaluate_targets.run`): top-1 51/51 in Swedish, Danish and Norwegian and 50/50 in Icelandic, for $0.006. As the
note on other targets says above, sentences this short and plain show the questions hold in the language, not the
finer distinctions.

**The records.**

- Numbers are spelled by num2words, which knows Norwegian as `no` (`spaced._NUM2WORDS`); all four write a decimal
  comma.
- A word's a-z spelling as said (`Word.roman`) reads Icelandic ð as d and þ as th, and now folds a spelled-out
  number's letters too (þrettán "thirteen" is threttan; German dreißig "thirty" was dreiig, Norwegian førti "forty"
  frti).
- Norwegian is the `nb` entry. As the language a film's speech is in the site calls it Norwegian (Norsk), not
  Norwegian Bokmål, from `web/src/lib/spoken-names.json`; the table also names Icelandic, whose name in itself
  Chromium's Intl has no data for. A track named Nynorsk is still not read as `nb`, as before.
- `credits` and `hallucinations` hold the conventional forms (Svensktextning, Undertekster af, Teksting av,
  Skjátextar), not phrases seen from MAI: only UR's "Svensktextning: Per Lundgren" comes from a film here, and MAI
  invented no stock phrase over music or silence in the four films below. The patterns hold credit phrases only, not
  "thanks for watching": a match drops a whole MAI segment, which is a whole chunk of up to 25 s, and a vlog says it
  for real.

**Films.** Eight short films with subtitles in their spoken language were added to the test media (two a language, 4
to 14 minutes, from YouTube; `corpus.json` has each one's source and conventions). The shorter of each pair was made
both ways and audited line by line (round 2026-11-29; the other four are held out, not yet run):

| film | lines, subtitles / transcript | the subtitles' sounds heard | same-word starts, median / 90th percentile | MAI's word error, the audit's estimate | cost |
|---|---|---|---|---|---|
| grannar-staddag-sv (4 min sketch for learners) | 38 / 56 | 98.9% | 30 / 82 ms | 2.5 to 3.5% | $0.02 |
| ali-kriminalitet-da (8 min information film) | 70 / 92 | 99.8% | 22 / 59 ms | 2 to 2.5% (0.2% on the narration, 15 to 20% on street dialogue the subtitles leave out) | $0.12 |
| flink-e01-nb (9 min youth drama) | 148 / 205 | 95.6% | 21 / 59 ms | about 3% | $0.27 |
| whylearn-is (6 min unscripted talk) | 91 / 95 | 98.8% | 21 / 50 ms | about 0.8% (a learner's slow, clear speech) | $0.18 |

- Every film passes the invariants, and every word's letters reached the aligner as written. MAI's usual mistakes:
  names (Thea heard as "tenker jeg", I think; Alis as Alice), English slang in Norwegian (roomie as Romeo), a
  colloquial form written as another word (Swedish "jag" said "ja" written ja, yes), and garbled slang or
  second-language speech in the Danish street scenes.
- The records' levels stay at read speech for transcription and alignment, as the Russian, Korean and Hebrew films of
  2026-11-18 left theirs.
- The reader was changed for three things these films write: two words an ellipsis links with no space are two words
  ("Og...fyrir stuttu síðan", And...a short while ago: 9 in the Icelandic talk; two dots inside a word, as Korean
  writes a stutter, are left); a correction in parentheses that opens with * is not shown ("frá þessa (*þessari)
  könnun"); and a few words under a credit row are the credits' too ("Svensktextning: Per Lundgren / Iyuno för UR").

**MAI masked swear words in Norwegian, Swedish and Danish** (until later the same day: "Azure's profanity filter",
below, turns the masking off), and was kept for them (the owner's decision, 2026-11-29). It wrote "****" for faen and fuck in Flink,
4 of 4 ("Fy **** du er så barnslig", Damn, you're so childish; "**** eksamen.", Fuck the exam), "ska vi ******?" for
Swedish knulla and "så ******* stiv" for Danish fucking; jævla, skit, sgu and dritt pass, and English films keep
"fuck". A token of asterisks has no letters, so the transcript's line loses the word and is glossed without it ("the
exam."). Scribe v2 writes the words on the same clips. Flink made again with Scribe as the transcriber
(`work/nordic-languages/runs-scribe`, $0.17): against the Norwegian subtitles 1,135 words equal (MAI 1,132), 72
different (92), 46 only written (23), 250 only heard (316), 94.4% of the subtitles' sounds heard (95.6%), 158 lines
(205), 16 of them under 0.5 s (29). The two are level on this film as on read speech; Scribe costs $0.22 an hour of
audio against $0.10. Icelandic was not probed: its films have no swearing.

## Italian, Dutch, Vietnamese and Greek as spoken languages (2026-11-29)

`work/four-languages/` (git-ignored): the scripts, clips and answers. Measured as the four languages above were.

**Transcription, read speech.** The first 25 FLEURS test sentences a language (`it_it`, `nl_nl`, `vi_vn`, `el_gr`).
WER %, then CER %:

| lang | MAI-Transcribe-2 | Scribe v2 |
|---|---|---|
| it | **4.2** / 3.2 | 4.3 / 3.5 |
| nl | **4.6** / 1.5 | 6.3 / 2.4 |
| vi | 5.1 / 3.1 | **4.9** / 3.6 |
| el | 5.7 / 3.4 | **5.5** / 3.9 |

MAI takes all four codes, with word times on every clip; the two are level, so **all four use MAI-Transcribe-2**.
Cost: $0.10.

**Alignment, read speech.** Eight clips over 6 s a language, word starts against MAI's word times:

| lang | audio | words with a reference | median | within 100 ms | untimed |
|---|---|---|---|---|---|
| it | 99 s | 164 | 32 ms | 99.4% | 0 |
| nl | 79 s | 169 | 21 ms | 100% | 0 |
| vi | 96 s | 219 | 26 ms | 100% | 0 |
| el | 84 s | 196 | 19 ms | 99.5% | 0 |

Vietnamese is given with its tone marks and đ, Greek in Greek letters with its accents and final sigma.

**Influence.** 14 pairs a language into English with an answer key, written by Claude
(`work/four-languages/jev/sets.py`; the Vietnamese with less certainty): top-1 52/53 in Italian, 53/53 in Dutch, 47/48
in Vietnamese and 52/52 in Greek, for $0.006.

**The records.**

- **Vietnamese is split by spaces, so a syllable is a word** (sinh viên "student" is two). On the first Vietnamese
  talk that works acceptably: each syllable is timed on its own (same-word starts 21 ms apart at the median), the
  gloss model repeats a compound's meaning under each of its syllables (207 adjacent pairs with one gloss; 8 to 10%
  of a sample's compounds glossed literally, có mặt "be present" as present, face), 77% of such pairs end in one
  group, and a line cut split a word three times (Việt | Nam). A segmenter would be a moderate gain; none is used.
- **Numbers.** Italian and Dutch by num2words. Greek by `spaced.greek_number` (num2words has none), in the neuter
  whatever is said. Vietnamese by `spaced.vietnamese_number`, though num2words has Vietnamese: it writes lẻ before
  any group under a hundred (2011 as "hai nghìn lẻ mười một"; the talk's three years aligned at 0.58 to 0.73 where
  its words' median is 0.90) and a decimal's fraction as tens ("3,5" as ba phẩy năm mươi). All four write a decimal
  comma, and Greek and Vietnamese decimals are spelled with their word for it (κόμμα, phẩy).
- **Greek's a-z spelling** (`Word.roman`) is uroman's.
- `credits` and `hallucinations` hold the conventional forms; from the films, TED's Italian "Trascrizione" and
  "Revisore" and Vietnamese "Người ghi lời". MAI invented no stock phrase over music or silence in the eight films.

**Films.** Eight short films with subtitles in their spoken language were added to the test media (two a language, 5
to 14 minutes, from YouTube), all made both ways, and one a language audited line by line (round 2026-11-29b):

| film | lines, subtitles / transcript | the subtitles' sounds heard | same-word starts, 90th percentile | MAI's word error, the audit's estimate | cost |
|---|---|---|---|---|---|
| fiore-it (11 min period short, literary speech over music) | 89 / 85 | 77.2% (91.7% of what is said) | 80 ms | about 7% (2% on clear speech) | $0.07 |
| tedx-siena-it (8 min talk) | 93 / 89 | 99.9% | 79 ms | no error found | $0.07 |
| zetmaar-nl (6 min short film) | 64 / 75 | 96.3% | 55 ms | about 4% | $0.07 |
| rubevantienen-nl (9 min talk) | 109 / 104 | 98.9% | 64 ms | not audited | $0.12 |
| whatieat-vi (5 min slow vlog) | 68 / 70 | 100% | 76 ms | no error left | $0.09 |
| tedx-pewpew-vi (11 min fast talk) | 173 / 159 | 98.7% | 54 ms | 0.3 to 0.7% | $0.53 |
| merokamato-el (14 min comedy short, slang) | 148 / 177 | 95.7% | 72 ms | about 6% | $0.21 |
| kampies-el (7 min narrated documentary) | 71 / 71 | 96.7% | 66 ms | about 2% | $0.11 |

- Fiore's subtitles carry six title cards nobody says (its epigraph, two places and dates, three closing cards: 63
  words), unmarked, which the reader takes for speech; and MAI returned nothing for two noisy scenes (a fight, quiet
  thanks). Three films keep a supplied line over 7 s (the invariant's FAIL): the files' own cues, one of them a title
  card, the others several utterances with pauses and no punctuation.
- The Vietnamese talk cost $0.53 for its density (about 200 syllables a minute against long two-row TED units;
  12,400 influence questions a minute where the round's other films ask 2,500 to 3,400), a fifth of it for
  syllables counted as words.
- MAI's usual mistakes: Italian names in lower case (the great "fiore dei liberi", glossed "flower of the free"),
  Dutch clitics written in full and a regional name made a common one (Ruurd as Ruud), Vietnamese names and English or
  maths terms written as Vietnamese syllables (sin cos as "xin code"), Greek elided fast speech fused into non-words
  (έχω όρεξη as "εχώρεξε") and slang made standard words.
- Greek writes its question mark as ";", which `punctuation` lists among the clause marks for every language. On the
  Greek films that changed no cut (no question was followed by a pause between the two limits), and MAI itself writes
  "?" and ";" by turns; left as it is.
- The records' levels stay at read speech for transcription and alignment, as above.

**Azure's profanity filter.** OpenRouter serves MAI-Transcribe-2 from one provider, Azure's speech service, whose
profanity filter masks listed words with asterisks unless a request says otherwise. The lists are per language and
not only swear words: Norwegian faen and fuck, Swedish knulla, Danish fucking, Dutch godver, Greek βλάκας "idiot",
and in Vietnamese the everyday verb mong "to hope", 6 of 6 times in two films ("Vậy mình **** là bạn đã thích video
này", So I hope you liked this video). A token of asterisks has no letters, so the line lost the word and was glossed
without it. OpenRouter passes a provider's options through in the request's `provider` field: with
`{"options": {"azure": {"profanityFilterMode": "None"}}}` every one of those clips comes back whole, with word
times, and `transcribe_clip` now sends it for MAI (`transcribe.PROVIDER_OPTIONS`; the debugger's relay passes exactly
that and no other `provider`). An answer is kept by what was asked, so MAI's cached answers are asked again when a
film is next made. The Vietnamese talk made with Scribe v2 for comparison, before this was found: 77 of the
subtitles' words different or missing against MAI's 63 with its masks, so MAI stays.

## Per language

What each spoken language uses and what was checked for it, as its record in `learnsubs/langs/languages.json` says
(`spoken`; the file's `_comment` explains each field and level). The table is generated: after changing a record, run
`python -m learnsubs.langs` and paste its output between the two markers. A test fails while they differ.

<!-- generated by: python -m learnsubs.langs -->
| language | transcriber | aligner | aligner reads | numbers | aid above | aid below | transcription checked on | alignment | influence | aids |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Chinese (`zh`) | microsoft/mai-transcribe-2 | omniasr-300m-v2 | the word as written | `langs/zh.py` | pinyin (ruby, by its module) | – | unscripted | read | set | library |
| Cantonese (`yue`) | qwen/qwen3-asr-1.7b | omniasr-300m-v2 | the word as written | `langs/yue.py` | jyutping (ruby, by its module) | – | unscripted | film | none | library |
| Russian (`ru`) | microsoft/mai-transcribe-2 | omniasr-300m-v2 | the word as written | num2words | stress (inline, by an LLM) | – | unscripted | read | set | unmeasured |
| Arabic (`ar`) | microsoft/mai-transcribe-2 | omniasr-300m-v2 | the word as written | num2words | vowels (inline, by an LLM) | transliteration (by an LLM) | unscripted | read | set | unmeasured |
| English (`en`) | microsoft/mai-transcribe-2 | omniasr-300m-v2 | the word as written | num2words | – | – | unscripted | read | set | – |
| Hindi (`hi`) | microsoft/mai-transcribe-2 | omniasr-300m-v2 | the word as written | left to the aligner | – | romanization (by an LLM) | unscripted | read | set | unmeasured |
| Urdu (`ur`) | microsoft/mai-transcribe-2 | omniasr-300m-v2 | the word as written | left to the aligner | – | romanUrdu (by an LLM) | unscripted | read | set | unmeasured |
| Persian (`fa`) | elevenlabs/scribe-v2 | omniasr-300m-v2 | the word as written | num2words | vowels (inline, by an LLM) | transliteration (by an LLM) | unscripted | read | set | unmeasured |
| Spanish (`es`) | microsoft/mai-transcribe-2 | omniasr-300m-v2 | the word as written | num2words | – | – | unscripted | read | set | – |
| Korean (`ko`) | microsoft/mai-transcribe-2 | omniasr-300m-v2 | the word as written | num2words | – | romanization (by a library) | unscripted | read | set | library |
| Turkish (`tr`) | microsoft/mai-transcribe-2 | omniasr-300m-v2 | the word as written | num2words | – | – | unscripted | read | set | – |
| Hebrew (`he`) | microsoft/mai-transcribe-2 | omniasr-300m-v2 | the word as written | num2words | vowels (inline, by an LLM) | transliteration (by an LLM) | unscripted | read | set | unmeasured |
| Ukrainian (`uk`) | microsoft/mai-transcribe-2 | omniasr-300m-v2 | the word as written | num2words | stress (inline, by an LLM) | – | read | read | set | unmeasured |
| Indonesian (`id`) | microsoft/mai-transcribe-2 | omniasr-300m-v2 | the word as written | num2words | – | – | read | read | set | – |
| Portuguese (`pt`) | microsoft/mai-transcribe-2 | omniasr-300m-v2 | the word as written | num2words | – | – | unscripted | read | set | – |
| Japanese (`ja`) | microsoft/mai-transcribe-2 | omniasr-300m-v2 | as written, or its kana | `langs/ja.py` | furigana (ruby, by its module) | romaji (by its module) | film | film | set | library |
| French (`fr`) | microsoft/mai-transcribe-2 | omniasr-300m-v2 | the word as written | num2words | – | – | unscripted | read | set | – |
| German (`de`) | microsoft/mai-transcribe-2 | omniasr-300m-v2 | the word as written | num2words | – | – | unscripted | read | set | – |
| Swahili (`sw`) | microsoft/mai-transcribe-2 | omniasr-300m-v2 | the word as written | our speller | – | – | unscripted | read | set | – |
| Māori (`mi`) | elevenlabs/scribe-v2 | omniasr-300m-v2 | the word as written | our speller | – | – | read | none | set | – |
| Swedish (`sv`) | microsoft/mai-transcribe-2 | omniasr-300m-v2 | the word as written | num2words | – | – | read | read | set | – |
| Danish (`da`) | microsoft/mai-transcribe-2 | omniasr-300m-v2 | the word as written | num2words | – | – | read | read | set | – |
| Norwegian Bokmål (`nb`) | microsoft/mai-transcribe-2 | omniasr-300m-v2 | the word as written | num2words | – | – | read | read | set | – |
| Icelandic (`is`) | microsoft/mai-transcribe-2 | omniasr-300m-v2 | the word as written | num2words | – | – | read | read | set | – |
| Italian (`it`) | microsoft/mai-transcribe-2 | omniasr-300m-v2 | the word as written | num2words | – | – | read | read | set | – |
| Dutch (`nl`) | microsoft/mai-transcribe-2 | omniasr-300m-v2 | the word as written | num2words | – | – | read | read | set | – |
| Vietnamese (`vi`) | microsoft/mai-transcribe-2 | omniasr-300m-v2 | the word as written | our speller | – | – | read | read | set | – |
| Greek (`el`) | microsoft/mai-transcribe-2 | omniasr-300m-v2 | the word as written | our speller | – | – | read | read | set | – |
<!-- end generated -->

The levels come from the runs above: transcription on twelve stretches of a film against its native subtitles
(Japanese only, about half an hour in all), on
about twenty clips of unscripted speech, or on read speech only; alignment, as recorded before 2026-11-25, on the
held-out film excerpt (Japanese, `docs/superpowers/specs/2026-11-07-ctc-handler-design.md`), on eight read FLEURS
clips, or not measured (Māori); influence on the 14-pair sets; reading aids written by code (`library`) or by a model
and never compared with a reference (`unmeasured`: Persian vowelling is known to make mistakes). The one aligner was
measured since on whole films in English, Russian, Korean, Hebrew, Chinese and Japanese, on the Cantonese excerpts, and
on eight read FLEURS clips in each of the other 13, Māori among them ("One aligner for every language", above); the
records' alignment levels were left as they were.

Cantonese's come from its own runs ("Mandarin and Cantonese in both scripts", above, and the design's
"Transcription"): transcription on the experiment's hand-transcribed TV and vlog speech, since on film it was scored
only against a model-built reference, not against native subtitles (a Cantonese film's own subtitles are written
Chinese, a translation); alignment on the held-out excerpt of The Last Dance (2153–2453 s), against MAI's character
times; influence never measured; Jyutping from a library (ToJyutping), with the overrides read by Claude.
