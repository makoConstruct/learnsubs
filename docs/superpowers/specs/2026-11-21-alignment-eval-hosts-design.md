# Evaluation sets, second part: hosts and harder units

2026-11-21. Extends [the alignment evaluation sets](2026-11-21-alignment-eval-sets-design.md). The owner chose, the
same day, to develop the two-direction influence method (one Jev choice question a translated word, one a spoken
word, combined) and asked that it handle word tuples reliably, light fewer added words, light more sure links, and
that particles be handled in a principled way: when a particle no translated word renders is spoken, the viewer should
understand its host word or word group. The deeper UX is deferred; the algorithm must collect what it needs.

## The model

Every word, on both sides, is one of:

- **linked**: it has a counterpart across the languages (a sure link in the gold);
- **attached**: it has no counterpart of its own and belongs with a **host** word of its own line (a case particle
  with its noun, "the" with its noun, "is" with its predicate, を with 要件);
- **alone**: it has no counterpart and no host (an interjection, a filler, a word the other side left out).

Words joined by attachment and by links form groups, and groups align. A tuple is a group with several members. The
owner chose how a method gets the host: by one more question for each word its own answers leave without a
counterpart (B), with a positional rule (A: the neighbouring word, by the language's direction) scored beside it.

## What the sets gain

**Host labels**, on every unit of every set: for each word, on either side, that is in no sure link of the settled
links, the word or words of its own line it attaches to, or none (alone). Annotated twice, as the links were (the
session's model and Opus, independently; they see the settled links' glosses and which words need a host, never a
method's output). Settled without a judge: `host` is what both passes named; `host_alt` is what only one named;
`alone_ok` says that at least one pass called it alone. A method's host for a word is right when it is in `host` or
`host_alt`, or is none where `alone_ok`.

**Harder units**: four new sets, `<main set>-x` for each of the four main sets, 36 tune and 24 unseen units each
(240 in all), from the same films as the main set's parts. Drawn at random with the recorded seed among units that
pass a mechanical test on their text, never chosen by eye, and that overlap no unit of the main set in time. Half of
each part by each test, the test recorded on the unit (`why`):

- `particles`: at least three spoken words that are particles of the language (a fixed list a language: Japanese は
  が を に で と も の へ か ね よ な ぞ わ から まで より って; Chinese 的 了 着 过 吧 吗 呢 啊 把 被 在 个 得 地), two for
  Chinese.
- `tuples`: the translation holds a verb followed by up, out, off, down, away, over, back or through; or a spoken
  word is four or more Han characters, or (Japanese) is followed by a form of する.

**Scorer**: beside the rows it prints now, for a method that gives hosts (`"hosts": {"<id>": {"src": {"<j>": k |
null}, "tr": {"<i>": k | null}}}` in its score file):

- host right, of the words that need one: spoken side and translated side apart, and the two passes against each
  other as the ceiling;
- sure links lit **directly or through a group**: a sure link (i, j) also counts when j's host is lit for i, or i's
  host is lit for j, by the method's own hosts; printed beside the direct figure;
- sure links lit, split by whether the translated word has one sure source or several, and whether the spoken word
  is the source of one translated word or several (the tuple readout).

Everything else stands: units frozen, two blind passes, tune fitted and unseen confirmed, both passes kept.

## Not in this part

The method itself (developed in scratch first, against these sets), the pipeline change, the stored format for hosts,
and the UX.
