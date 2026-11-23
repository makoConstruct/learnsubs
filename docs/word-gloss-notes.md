# Word-gloss notes: adding a word, or a spoken language

The word glosses (`learnsubs/wordgloss.py`) are told **notes** for the words of grammar that play several roles: for
each role, the gloss to write and when the word plays it. A spoken language's module holds them in English (`_NOTES`
and `noted` in `learnsubs/langs/ja.py`, `zh.py` and `yue.py`), and `learnsubs/langs/noted/<code>.json` holds them in
each of the 77 translation languages. This is how to add notes for another word or another spoken language without
repeating the mistake the first set made.

## The mistake to avoid

The first notes were grouped by which English word covered a use. Japanese に got one role "by" for the doer of a
passive (犬に噛まれた) and for a time limit (までに), and one role "to" for a place gone to, a receiver and what
something becomes. English says each group with one word, so the notes read well in English. Then each of 76
languages was given one slot a role, and a language that says those uses with different words (German von and
spätestens, Korean -에 and -에게) had to pick one and be wrong for the other. All 76 had to be written again.

**A role is one use of the word, not one English word.**

Splitting the roles by use was not enough. A pilot in Russian, Korean, German and Arabic (below) then found a
dozen more roles that some language says two ways, and things no split can mend: German says um drei, am Montag and
im April for the one use "when", Russian на машине but по телефону for the one use "by", and several languages have
no word at all where に marks what something becomes. The fault was in what the gloss of a particle was taken to
be.

## What the gloss of a particle is for

The line's translation already says what the line means. A word's gloss says what that word brings to it: for a
word with a meaning, its sense in the line; for a particle that marks a case, **what it is doing there**. So such a
particle (Japanese に, で, の, the と of a partner, the が of a subject) is glossed with a label for its use, in
square brackets (`[destination]`, `[recipient]`, `[means]`), and not with a preposition of the translation's
language. A label is a term, which every language can say and which does not change with the noun; and it shows the
learner the difference a borrowed word hides (English "to" for a place gone to and for a receiver).

The uses are those a reference grammar of the spoken language gives, as fine or as coarse as it teaches them: で
with a vehicle, a tool or a language is one use, `[means]`. That is where the list stops, not where 76 languages
happen to draw their lines.

A role that is a word of its own in any language (and, but, or, if, also, still, all) keeps a word.

## Writing the English notes

1. **Start from the word's uses, not from its English glosses.** List what the word does from a reference grammar
   of the spoken language, each use with an example line. For a particle that marks a case, each use gets a label
   that names it; do not reach for the English preposition.
2. **One role for each use.** For any two examples you would put under one role, ask: could some language
   reasonably use a different word, case or ending for these two? If yes, they are two roles. Splits that have come
   up: a place gone to, a receiver, what something becomes; where and when; the doer of a passive and a deadline; a
   small amount and a short time ago; also, even, not even and even if.
   A difference that follows the noun or the tense of the line and not the use is not two roles: all of people and
   of things (Polish wszyscy and wszystko), a "when" told of the past and of what always happens (Dutch toen and
   wanneer), a time that is an hour, a day or a month. A word role's gloss is then the commonest form, and a case
   particle's is a label, which has no forms.
3. **The gloss is the English for that one use.** Two roles may have the same English gloss ("to" twice): that is
   right, and a request is told them as one line. Never widen a description so that it fits an English word.
4. **A description names one context and gives examples of that use only.** A description that lists alternatives
   with "or" is the first place to look for two roles in one.
5. **The form of a note** is `gloss — when (examples); gloss — when (examples)`. A label is in square brackets, a
   plain word is not. No slashes between alternative glosses, no quotation marks round a gloss, no semicolon or
   spaced dash inside a role: each of those was copied into the answers or broke their form when it was tried.
6. **Add a note only for a word whose glosses are wrong or uneven without one.** A note changes the glosses of
   other words in the same request a little, and most words of grammar are glossed rightly without help.

## Cantonese: a character that doesn't say its tone

Cantonese's notes (`_NOTES` in `learnsubs/langs/yue.py`) are for its sentence-final particles, 嘅 and 嚟. Their uses
were written from the model's own knowledge of how the reference grammars account for the particles and from
CantoCaptions' guide to how they differ (github.com/notHulK11/CantoCaptions, which states no licence: its facts are
used, none of its text). No printed grammar was consulted and no fluent speaker checked them. A transcript's particles come from a speech recogniser that writes no tone: it writes 啊 for aa1, aa3 and aa4 alike,
and 啦 for laa1 (a suggestion) and laa3 (a change of state). So:

- **A role is told by its context in the line, never by its tone or its spelling.** "Closing a request, a suggestion
  or a command", not "laa1".
- **A particle's note covers the uses of the characters commonly written for it**, and those spellings are told the
  same note (`_SPELLINGS`: 喇 is told 啦's, 囉 and 囖 咯's, 呀 and 吖 啊's, 唧 啫's, 嘎 㗎's, 噃 喎's). Subtitles that
  do write the tone are read with the same roles. A request whose lines have two spellings of one note tells it once,
  under both (`啦, 喇: ...`).
- **A character can be a particle or part of something else**, once the tokenizer has split the line: 呢 is "this"
  before a measure word or a number (呢個 "this one", 呢度 "here", cut 呢|個), and 喇 is half of 喇叭 "horn". The
  module says where a noted character is no particle (`_plain` in `yue.py`), and such a word is told no note: told
  one, the model gave 呢 "this" a particle's label.
- **Every role is a label.** A note with a word among its glosses is not told to a translation language that hasn't
  written it (`wordgloss._labels`), which is 76 of them. A particle that has a meaning of its own in its line (呢
  "this", 嚟 "come") needs no role for it: the notes' preamble tells the model to gloss that meaning.

## Measuring

Notes are fitted on the tuning parts of the evaluation sets and confirmed on the unseen parts, by reading the
glosses of the noted words line by line with and without the notes (the README's Evaluation section has the
figures). Two things beyond that:

- Judge faults of form (a tag after a gloss, a label without brackets, an answer in another language) on a
  film-sized sample, some 2,000 glosses. Two batches of twenty lines show a fault or hide it by chance.
- Check a translation language other than English end to end before all of them are written: with the notes in
  English, German glosses came back with English labels.

## Writing the notes in the translation languages

Each language's notes are written by Claude, one language at a time, from the description of each role and not from
the English word, and checked by `python -m learnsubs.langs.noted CODE`. The order matters:

1. **Pilot in four languages that differ in how they mark roles**: one with cases (Russian or Finnish), one with
   postpositions or endings (Korean or Turkish), one with prepositions (German or Spanish), one written right to
   left (Arabic). Read each translator's report. **A translator who says one role covers two uses that their
   language says differently has found a fault in the English note.** Split the role in English and run the pilot
   again, before any other language is written.
2. Run the pilot languages through the gloss model on real lines and read the glosses of the noted words.
3. Only then write the remaining languages.

When an English note is reworded, every language's copy of it is behind (the checker says which) and is no longer
told until it is written again; the fallbacks in `wordgloss.py` cover the gap.

### The brief for a translator

One agent a language. Give it the language's name and code, and this:

> Under each spoken word of a film's subtitle (Chinese or Japanese), a learner sees a tiny gloss in their own
> language: one to three words, or for a word of grammar a short label in square brackets. A language model writes
> the glosses, and for the words of grammar that play several roles it is given notes: for each role, the gloss to
> write and when the word plays that role. You are writing those notes in one language. Your text goes into the
> model's prompt, and your glosses are what learners who read your language see under the words.
>
> Run `uv run python -m learnsubs.langs.noted --english` for the English notes: for each spoken language and word,
> its roles as `[gloss, when]`. Run `uv run python -m learnsubs.langs.noted CODE` to see which notes your language's
> file, `learnsubs/langs/noted/CODE.json`, lacks or has from older English (they are listed as behind). Write those,
> in this shape, with a role for each English role in its order, and change nothing else in the file:
>
>     {"zh": {"的": {"roles": [["gloss", "when"], ["gloss", "when"]]}}, "ja": {"の": {"roles": [["gloss", "when"]]}}}
>
> A language that is itself a spoken language writes only the other spoken languages' notes.
>
> For each role:
>
> - **Each role is one use of the word.** Write the word your language uses for exactly that use, chosen from the
>   description and its examples, not from the English word. Where your language has a particle, postposition or
>   ending for the use, write it as your textbooks do (an ending with a hyphen).
> - Where your language really uses one word for two roles, give both the same gloss: do not force them apart.
>   Where it uses different words, give each role its own.
> - An English label in square brackets becomes a label in square brackets: the short term a textbook of the
>   spoken language written in your language would use, one or two words, the same label wherever the role recurs
>   in the file. A plain word stays a plain word, without brackets.
> - The description is the English description put plainly into your language, with your language's own
>   grammatical terms. Keep the examples in round brackets exactly as they are, and the Chinese or Japanese words
>   the description names. Where the English names one of the note's own labels, write your label there.
> - In neither string: a line break, a semicolon followed by a space, or a dash with a space on both sides.
>
> Run `uv run python -m learnsubs.langs.noted --stamp CODE` and fix what it reports until it prints
> `CODE: 0 problems; 0 behind`. Then read your notes once more against the English, role by role.
>
> Change only that file. No commit, no tests, no network or paid calls, no subagents.
>
> Report, and nothing else: the language and the checker's last line; the glosses you wrote, in order, one line a
> word; how sure you are of this language for this work (strong, fair or weak); **any role that covers two uses
> your language says with different words** (name the uses and the words: that is a fault in the English note);
> and any role your language has no good word for, with what you chose.

A file whose translator was weak can be checked against published dictionaries and grammars of the language by a
second agent, which records each term it settles on with its source.
