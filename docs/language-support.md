# Transcribing the primary languages

How each of the 19 spoken languages (`spoken` in `learnsubs/langs/languages.json`) should be transcribed, timed and scored. Measured on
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
- Aligner input is the spelling with macrons removed (ā → a), and numbers are spelled by `spaced.maori_number`
  (num2words has no Māori). For example, 1984 is "kotahi mano iwa rau waru tekau mā whā".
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
- **Aligner input:** non-Latin scripts go through uroman; Chinese goes through toneless pinyin (jieba words, cn2an
  for digits).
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

`work/langeval/align/`: 8 FLEURS clips per language. Our aligner's word starts were compared with MAI's word
times.

- **Every language aligns as well as ja and fr:** median error 17–33 ms, and 95–100% of words within 100 ms. No
  word was left unaligned. This is clean read speech, so films will be harder.
- **The LLM's vowels and romanizations don't help the aligner.** Plain uroman of the unvowelled text did as well
  or better in ar, he, fa and ur. With the vowelled form, uroman adds case endings that speakers don't say, and the
  romanizations sometimes give a different word. The aligner therefore always reads the tokenizer's romanization;
  readings are only for learners.
- **MAI's times were 80 ms late:** `transcribe_clip` sent MP3, whose encoder delay MAI doesn't skip. It now sends
  WAV. Checked against WAV references, the agreement is 26–29 ms, with 98–99% of words within 100 ms.
- **Japanese numbers are read wrongly** for the aligner: 1分間 becomes "ichi bunken" and 2つ "ni tsu". This
  predates this work and is harmless here, but should be fixed.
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

## Per language

What each spoken language uses and what was checked for it, as its record in `learnsubs/langs/languages.json` says
(`spoken`; the file's `_comment` explains each field and level). The table is generated: after changing a record, run
`python -m learnsubs.langs` and paste its output between the two markers. A test fails while they differ.

<!-- generated by: python -m learnsubs.langs -->
| language | transcriber | aligner | aligner reads | numbers | aid above | aid below | transcription checked on | alignment | influence | aids |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Chinese (`zh`) | microsoft/mai-transcribe-2 | mms | `langs/zh.py` | `langs/zh.py` | pinyin (ruby, by its module) | – | unscripted | read | set | library |
| Cantonese (`yue`) | qwen/qwen3-asr-1.7b | mms | `langs/yue.py` | `langs/yue.py` | jyutping (ruby, by its module) | – | unscripted | none | none | library |
| Russian (`ru`) | microsoft/mai-transcribe-2 | mms | uroman (rus) | num2words | stress (inline, by an LLM) | – | unscripted | read | set | unmeasured |
| Arabic (`ar`) | microsoft/mai-transcribe-2 | mms | uroman (ara) | num2words | vowels (inline, by an LLM) | transliteration (by an LLM) | unscripted | read | set | unmeasured |
| English (`en`) | microsoft/mai-transcribe-2 | mms | its spelling, accents removed | num2words | – | – | unscripted | read | set | – |
| Hindi (`hi`) | microsoft/mai-transcribe-2 | mms | uroman (hin) | left to the aligner | – | romanization (by an LLM) | unscripted | read | set | unmeasured |
| Urdu (`ur`) | microsoft/mai-transcribe-2 | mms | uroman (urd) | left to the aligner | – | romanUrdu (by an LLM) | unscripted | read | set | unmeasured |
| Persian (`fa`) | elevenlabs/scribe-v2 | mms | uroman (fas) | num2words | vowels (inline, by an LLM) | transliteration (by an LLM) | unscripted | read | set | unmeasured |
| Spanish (`es`) | microsoft/mai-transcribe-2 | mms | its spelling, accents removed | num2words | – | – | unscripted | read | set | – |
| Korean (`ko`) | microsoft/mai-transcribe-2 | mms | uroman (kor) | num2words | – | romanization (by a library) | unscripted | read | set | library |
| Turkish (`tr`) | microsoft/mai-transcribe-2 | mms | its spelling, accents removed | num2words | – | – | unscripted | read | set | – |
| Hebrew (`he`) | microsoft/mai-transcribe-2 | mms | uroman (heb) | num2words | vowels (inline, by an LLM) | transliteration (by an LLM) | unscripted | read | set | unmeasured |
| Ukrainian (`uk`) | microsoft/mai-transcribe-2 | mms | uroman (ukr) | num2words | stress (inline, by an LLM) | – | read | read | set | unmeasured |
| Indonesian (`id`) | microsoft/mai-transcribe-2 | mms | its spelling, accents removed | num2words | – | – | read | read | set | – |
| Portuguese (`pt`) | microsoft/mai-transcribe-2 | mms | its spelling, accents removed | num2words | – | – | unscripted | read | set | – |
| Japanese (`ja`) | microsoft/mai-transcribe-2 | reazon-ja | `langs/ja.py` | `langs/ja.py` | furigana (ruby, by its module) | romaji (by its module) | film | film | set | library |
| French (`fr`) | microsoft/mai-transcribe-2 | mms | its spelling, accents removed | num2words | – | – | unscripted | read | set | – |
| German (`de`) | microsoft/mai-transcribe-2 | mms | its spelling, accents removed | num2words | – | – | unscripted | read | set | – |
| Swahili (`sw`) | microsoft/mai-transcribe-2 | mms | its spelling, accents removed | our speller | – | – | unscripted | read | set | – |
| Māori (`mi`) | elevenlabs/scribe-v2 | mms | its spelling, accents removed | our speller | – | – | read | none | set | – |
<!-- end generated -->

The levels come from the runs above: transcription on twelve stretches of a film against its native subtitles
(Japanese only, about half an hour in all), on
about twenty clips of unscripted speech, or on read speech only; alignment on the held-out film excerpt (Japanese,
`docs/superpowers/specs/2026-11-07-ctc-handler-design.md`), on eight read FLEURS clips, or not measured (Māori);
influence on the 14-pair sets; reading aids written by code (`library`) or by a model and never compared with a
reference (`unmeasured`: Persian vowelling is known to make mistakes).
