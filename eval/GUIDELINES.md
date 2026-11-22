# Annotating word links

These are the rules for the hand-annotated sets in `eval/`. An annotator reads this file and a sheet, and nothing
else.

## The task

A sheet is a list of units. A unit is a line or two of speech in one language (the *spoken* words) and its
translation (the *translated* words), each already split into numbered words. For every translated word, say which
spoken words of the same unit it comes from, and whether each such link is **sure** or **possible**. A translated word
that comes from no spoken word gets no links.

A sheet entry:

```json
{"id": 12, "src_text": "我昨天没去学校", "tr_text": "I skipped school yesterday.",
 "src": ["0: 我", "1: 昨天", "2: 没", "3: 去", "4: 学校"],
 "tr": ["0: I", "1: skipped", "2: school", "3: yesterday"]}
```

Its annotation:

```json
{"12": {"unsure": null,
        "src_gloss": ["I", "yesterday", "not", "go", "school"],
        "tr_gloss": null,
        "links": [{"sure": [0], "possible": []},
                  {"sure": [2, 3], "possible": []},
                  {"sure": [4], "possible": []},
                  {"sure": [1], "possible": []}]}}
```

`links` has one entry for each translated word, in the sheet's order; the numbers are spoken-word numbers.

## Sure, possible, no source, unsure

- **Sure**: any careful reader who knows both languages would draw this link. The translated word is there because
  that spoken word is there, and means what it means here.
- **Possible**: the link is defensible and a careful reader could leave it out. Use it when the translated word
  carries part of a spoken word's meaning loosely, when the translator restructured the sentence and the
  correspondence is by role rather than by word, or when one of the conventions below says so.
- **No source** (both lists empty): the translator added the word. Nothing in the unit's speech stands behind it.
- **Unsure** is for a whole unit you cannot judge: slang, dialect or wordplay beyond your command of the language, a
  translation that is of something else entirely, speech too garbled to read. Set `"unsure"` to a short reason. Still
  write the glosses as far as you can; `links` may be left as empty entries. Do not guess to avoid flagging: a flagged
  unit is kept and shown, a guessed one corrupts the set.

A unit that is not flagged unsure must have at least one link. If you find none to draw (the translation is of
something that was not said in this unit at all), that is a case for unsure, with that reason.

When you hesitate between sure and possible, choose possible. When you hesitate between possible and no source, ask
whether deleting the spoken word would make the translated word wrong or unmotivated: if so, possible.

A free translation is annotated as freely as it was made. Do not force links onto a line whose translation says the
same thing in other words: such a line is mostly possible links and no-source words, and that is the right answer.

## Conventions

These settle the cases two readers would otherwise differ on. Follow them even where your own taste differs.

**1. Words the speech leaves unsaid.** A translated word for something the spoken language implies but does not say
(a dropped subject or object, a tense English must mark) is *possible* to the spoken word that implies it, never sure.
When the predicate that implies it is two sheet words (降参 する, やり すぎた), it is possible to both. If no word
implies it, it has no source.

- 行きます → "I'll go": `I` possible to 行きます (go-[polite]); `'ll`/`go` sure to 行きます.
- 吃了吗 → "Have you eaten?": `you` possible to 吃 (eat); `Have` sure to 了 ([completed]); `eaten` sure to 吃.

**2. Articles and dummy words.** "the", "a", dummy "it" and "there", and other words the spoken language has no
counterpart for: no source, or *possible* to their noun when the noun's definiteness is clearly marked in the speech
(a demonstrative, a counter). Never sure.

- 猫がいる → "There is a cat": `There` no source; `is` sure to いる (exist); `a` no source; `cat` sure to 猫.
- 那只猫 → "that cat": `that` sure to 那 (that); 只 ([counter]) links to nothing unless a translated word renders it.

**3. Particles, endings, auxiliaries and function words.** A translated function word is *sure* to the particle,
ending or function word that does the same job, when the speech has one as a word of its own. When the job is done by
word order, or is fused into a content word that is one sheet word, the translated function word is *possible* to that
word. This covers auxiliaries ("is", "did", "will", "have", "to") whose tense or aspect lives inside a spoken verb,
and "of" or "and" that only word order supplies (possible to the dependent word: 分離独立 → "secession and
independence", `and` possible to 独立). A contraction ("I'll", "don't", "it's") is one word: link it as its parts
would link, the stronger kind winning.

A translated word that carries *meaning* fused inside a spoken word is another matter: negation, a condition, wanting,
ability ("not" ← 認めない, "If" ← 来たら, "can" ← 使える, "want" ← 食べたい) are *sure* to that word. Only tense, aspect,
the copula and agreement are the "possible" kind.

- 学校に行く → "go to school": `to` sure to に ([to]).
- 我在家 → "I'm at home": `at` sure to 在 (at); `I'm` sure to 我 (I).
- 待ってる → "is waiting" (one spoken word): `waiting` sure, `is` possible.
- 吃了 → "did eat": `did` sure to 了 ([completed]), a word of its own.
- 出すな → "Don't make" (出す, な): `Don't` sure to な ([don't]); `make` sure to 出す (put out).

**4. Idioms and fixed phrases.** When a phrase of several spoken words is translated by a phrase whose words do
not correspond one to one, each translated word of the phrase is *possible* to each spoken word of the phrase. Where
a word inside does correspond literally, that link is sure. (A phrase that renders a *single* spoken word is rule 7.)

- お世話になりました → "Thank you for everything": each of `Thank`, `you`, `for`, `everything` possible to each of
  お世話 (care), に ([by]), なりました (became).
- 気をつけて → "Take care": `care` sure to 気 (attention/care); `Take` possible to つけて (attach).
- 谁稀罕 → "Don't care" (谁 who, 稀罕 cares-for): `care` sure to 稀罕; `Don't` possible to 谁, whose rhetorical
  question makes the negative.

**5. Repeated words.** A translated word links to the occurrence it translates, judged by position and sense, not to
every copy of the same word. If the translation merges two occurrences into one word, that word is sure to both.

- 早く、早く → "Hurry, hurry": first `Hurry` sure to the first 早く, second to the second.
- 好的好的 → "Okay" (two spoken words 好的, 好的): `Okay` sure to both.

**6. Names.** A name is sure to the name, whatever the romanisation or word order, and an honorific or title is sure
to its rendering when there is one ("Mr.", "Sensei") and otherwise links to nothing.

- 田中さん → "Mr. Tanaka": `Mr.` sure to さん; `Tanaka` sure to 田中.
- 小时 → "Xiao Shi" (one spoken word): both translated words sure to it.

**7. One from several, several from one.** A translated word that renders several spoken words together is sure to
each (没 去 → "skipped"; 他 的 → "his"). The exception is a helper verb that only makes a noun into a verb (する and its
forms after a noun: 要求 する → "demand"; 追跡 しとる → "tracking"): the noun is sure, the helper *possible*. Several
translated words that together render one spoken word are each sure to it when they carry its meaning (食べたい →
"want", "eat"; 加油 → "Hang", "in", "there"; 没事 → "Don't", "worry"; 碰翻 → "Knock", "over"), and possible when a word
is only there for the grammar of the translation ("to" in "want to eat", "is" in "is waiting": rule 3) or is an
article (rule 2).

**8. Cries, fillers and sounds.** An interjection, filler or cry is sure to the one it renders (つっ → "Tch", むう →
"Mmm", 哼 → "Hmph", 啊 → "Ah"). A spoken filler the translation drops links to nothing.

**9. Only within the unit.** Links join words of the same unit. A translated word whose source was said in another
line (the translation ran two lines together, or borrowed from the next) has no source here, however obvious its
source elsewhere.

- 无论过去 → "Either the past or future...": `or` and `future` have no source; the words for them are in the next unit.

**10. Words the sheet split or joined badly.** The sheet's words are the pipeline's, and some are cut wrongly (a name
in two pieces: エンド, ル for "Endor"). Link to every piece that belongs to the word, each sure, as rule 7. Gloss each
piece as the part it is ("Endo-", "-r"). Do not flag a unit unsure for this alone.

## What you are not shown

You are not shown, and must not look for, any model's scores for these units, another annotator's answers, or which
word pairs the pipeline does or does not consider. Any translated word may link to any spoken word of its unit.

Words marked `(not spoken)` on a sheet (a dialogue dash, a sound label) get empty lists.

## Glosses

- `src_gloss`: one short literal English gloss for each spoken word, in order. Gloss the word as used here, not its
  dictionary headword. A particle or ending is glossed by its function in square brackets: `[topic]`, `[object]`,
  `[question]`, `[completed]`, `[polite]`.
- `tr_gloss`: `null` when the translation is English. Otherwise one short literal English gloss for each translated
  word, in order (not-spoken words: an empty string).
- When the spoken language is English, `src_gloss` repeats each word as it is.

## Output

Write one JSON file for your chunk, and nothing else in it:

```json
{"annotator": "a", "units": {"<id>": {"unsure": null, "src_gloss": [...], "tr_gloss": null, "links": [...]}, ...}}
```

Set `"annotator"` to the letter you were given. Every unit of the chunk must be present, with one `links` entry
for each translated word and one gloss for each spoken word. No number may be both sure and possible for the same translated word. After writing the file, say in
your reply which units were hard and why, and where your command of the language was not enough.

## Settling two passes

Each set is annotated twice, blind, and the two passes are settled into the final links by one rule: a link is
**sure** when both passes call it sure; every other link either pass drew is **possible**; a word neither linked has
no source. "Sure" means any careful reader would draw it, and one of two did not. The rule is overridden only where a
convention above decides the case, and the overrides are listed below. A unit either pass flags unsure is read by the
settler, who decides whether it stays unsure. Both passes are kept beside the settled links.

The overrides, all in `ja-en-gloss`; no other set has any:

- Unit 5: `If` is sure to 来たら (if-[it]-comes): meaning fused in a verb, rule 3.
- Unit 18: `you` and `know` are sure to よ ([emphasis]) and possible to の ([nominalizer]) and に ([though], with の),
  as `you know` is sure to さ ([emphasis]) in unit 26: rule 3.
- Unit 27: `or` is sure to both と ([quote]) and か (or), the two pieces of とか (or the like): one word split, rule 10.
- Unit 45: `By` and `way` are sure to both ところ (place) and で (at), the two pieces of ところで (by the way): one word
  split and rendered by a phrase, rules 10 and 7.

## Hosts

A second annotation, made after a set's links are settled. It is for the words that have no counterpart of their own:
every spoken word that is in no sure link, and every translated word with no sure link. A host sheet lists them
(`need_src`, `need_tr`) beside the unit's words and glosses. For each, say which word of **its own line** it belongs
with, its **host**, or that it stands alone.

```json
{"id": 36, "src_text": "要件を。", "tr_text": "State your business.",
 "src": ["0: 要件 (business/matter)", "1: を ([object])"], "tr": ["0: State", "1: your", "2: business"],
 "need_src": [1], "need_tr": [0, 1]}
```

```json
{"36": {"src_host": {"1": [0]}, "tr_host": {"0": [2], "1": [2]}}}
```

The host is the word the needy word marks, modifies or attaches to: the word a reader would group it with. Name one
word, the head of that group; name two only when it joins two words equally. A host is a word of the same side, never
the word itself, never a not-spoken word. An empty list means it stands alone.

Conventions:

1. **A particle or postposition** belongs with the word it follows and marks (要件 を → 要件; 次官 は → 次官; 他 的 → 他;
   学校 に → 学校). の between two nouns belongs with the noun before it.
2. **A preposition, or a particle that comes first** (把, 被, 在; "to", "of", "with") belongs with the word it governs,
   which follows it ("to school" → school; 在 家 → 家). An infinitive "to" belongs with its verb.
3. **A sentence-final particle** (よ, ね, ぞ, わ, な, か; 吗, 吧, 呢, 啊, sentence-final 了) belongs with the predicate it
   closes, usually the word just before it.
4. **An article or determiner** belongs with its noun, not with an adjective between them ("the red car" → car).
5. **An auxiliary or copula** ("is", "did", "will", "have", "be"; する after a noun, です, だ as a word of its own)
   belongs with the main verb or the predicate word ("is waiting" → waiting; "It's cold" → cold; 降参 する → 降参).
6. **A pronoun the translation adds** for something unsaid ("I", "you", "it") belongs with the verb it is the subject
   or object of. A dummy "it" or "there" likewise.
7. **A conjunction** ("and", "or", "but", "because", "if"; て-forms and し that are words of their own) belongs with
   the word that heads what it introduces: the next conjunct, or the predicate of its clause.
8. **A word of a phrase that renders one word** and has only a possible link ("to" in "want to eat") belongs with the
   phrase's head.
9. **Alone** (an empty list): an interjection, a cry, a filler, a vocative; and a content word the other side simply
   left out (speech the translation dropped; words the translator invented that hang on no word of the line).
10. When the natural host is itself a needy word (a particle after a particle: の か), still name the word it follows;
    chains are fine. Prefer a content word when two readings are equally good.

Write, for your chunk, `{"annotator": "<letter>", "units": {"<id>": {"src_host": {...}, "tr_host": {...}}}}` with an
answer for exactly the words the sheet lists, and nothing else.

The two host passes are settled without a judge: what both named is the host; what only one named is kept as an
alternative, and so is "alone" when either said it. A method's host is right when it is any of these.
