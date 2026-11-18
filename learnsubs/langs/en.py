"""English helpers. The language is spaced.py's (its words are split by spaces); this module only knows what a
transcript's punctuation doesn't say.

A transcript of English speech runs a sentence's clauses together with no comma between them: "You know, they could
just hang upside down on the monkey bars with their hoo-has hanging out." The English captions start a line at "with
their hoo-has…", and so does the translation, but a cut at no mark with the speech running straight on is declined as a
phrase cut in two (transcribe.sentence_cues, RUN_ON_S) unless the language's grammar ends a clause there. In English
the word after the cut tells it, not the one before: a clause opens with a conjunction or a relative ("and", "if",
"who"), and the word before it can be anything.
"""
import re

# Words that open what follows them, by the cuts a translation suggested at no mark before them and the transcript
# declined as running on, where Alice and Steve S01E01 and S01E02's English captions (SDH, the only English films so
# far) start a line too: "and" 7 ("I have worked with some celebrities | and I've seen firsthand how the press can
# distort a story", one more after a lone word: below); "with" 1 ("on the monkey bars | with their hoo-has hanging
# out"); "whether" 1 ("I was just wondering | whether you wanted to come on the Antwerp orchestra trip"); "if" 1 ("You
# would be nervous | if you'd fucked your girlfriend's mum?"); "who" 1 ("for the homeless people | who are helped out on
# the weekends"); "that" 1 ("A little bit of self-respect | that the world is constantly trying to take from them",
# and only before what a clause starts with: THAT_OPENS). Of the 24 such cuts on the two films, the 9 declined
# rightly, where the captions don't cut, are before none of these: "very, very | boring.", "out | of her.", "the whole |
# time?", "I should never | have.", "this was a | bit too brown", "an inspiring | woman.", "more to do with | the fact",
# "that's | fine." (the captions cut after it) and "Richmond and | going to bed" (they cut before the "and"). Two the
# captions do cut at stay declined: "in a dungeon | chained to the wall" and "in my head | a little bit". The gaps
# either side overlap (0.02 to 0.32 s), so the next word decides. The margin is thin: one or two cases a word for all
# but "and", and "with" is a preposition, not a clause's opener ("out | of her" is a preposition the captions keep).
OPENERS = ("and", "with", "whether", "if", "who", "that")
# "that" opens a clause before these ("that the world is…", "that I…", "that is…"), or contracted ("that's"), but not as
# a determiner ("that man in the foyer"): a closed list, from the grammar; only "the" has a case (above).
THAT_OPENS = frozenset("""the a an this these those my your his her its our their some no every all any i you he she it
we they there one is was are were has have had will would can could should might may must does did do""".split())
WORD = re.compile(r"[\w'’-]+")


def _words(text: str) -> list[str]:
    return [w.casefold().replace("’", "'") for w in WORD.findall(text)]


def ends_clause(before: str, after: str = "") -> str:
    """The word what follows a cut opens with (OPENERS), when `before` (a line's text up to the cut) is more than a
    word, else "". A lone word before it is the end of a sentence begun before (the transcriber's segment started
    inside it): "body | and use it as a canoe to get you to safety", which would leave "body" a line of its own, the
    English captions holding "I would husk out my own mother's body" as one. "that" opens a clause before THAT_OPENS
    or contracted, not as a determiner."""
    if len(_words(before)) < 2:
        return ""
    following = _words(after)
    if not following:
        return ""
    head, _, contracted = following[0].partition("'")
    if head not in OPENERS:
        return ""
    if head == "that" and not contracted and (len(following) < 2 or following[1] not in THAT_OPENS):
        return ""
    return head
