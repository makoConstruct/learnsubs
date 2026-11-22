"""The claims rule: which word pairs of a unit the influence stage's claims mode keeps, from its two choice questions.

Each translated word is asked which spoken word it is aligned with, and each spoken word which translated word; `a`
and `b` hold how likely each answer was. A pair scores what either answer gives it, and each word claims its one or
two best-scoring counterparts. A pair is kept when one of its words shows it. A word whose best claim is mutual (the
other word claims it back) shows its mutual pairs, and only if its best score is MUTUAL or more; a word whose best
claim isn't mutual shows that claim alone (one-sided, as "the" onto the source of its noun, which chose the noun).
The kept pairs carry their scores; every other pair is 0, so the matrix reads as the pair questions' does.

The constants were fitted on the evaluation sets (eval/); see
docs/superpowers/specs/2026-11-21-influence-claims-design.md.
"""

CLAIM = 0.3  # the least score a word claims a counterpart at
TUPLE = 0.8  # a word's second claim scores at least this share of its best
MUTUAL = 0.5  # a word whose connection is mutual pairs shows them only when its best score is at least this


def _claims(scores: list[tuple[int, float]]) -> list[tuple[int, float]]:
    """The (index, score) of the counterparts a word claims, best first, from those of the words it was offered: its
    best if that scores at least CLAIM, and the next best too if it scores at least CLAIM and TUPLE times the best.
    Equal scores go to the earlier word."""
    ranked = sorted(scores, key=lambda c: (-c[1], c[0]))
    if not ranked or ranked[0][1] < CLAIM:
        return []
    return ranked[:1] + [c for c in ranked[1:2] if c[1] >= CLAIM and c[1] >= TUPLE * ranked[0][1]]


def _shown(claims: list[tuple[int, float]], mutual: set[int]) -> list[int]:
    """The counterparts a word shows: its mutual pairs if its best claim is among them (unless its best score is under
    MUTUAL), otherwise its best claim alone; none for a word that claims nothing."""
    if not claims:
        return []
    best, score = claims[0]
    if best in mutual:
        return sorted(mutual) if score >= MUTUAL else []
    return [best]


def scores(a: list[list[float]], b: list[list[float]], offered: list[list[int]]) -> list[list[float]]:
    """What each pair scores, [translated word][spoken word] as the arguments are (see `matrix`): a + b - ab, what
    either answer gives it, where the two words were offered to each other, else 0. Unrounded."""
    n = len(offered)
    m = len(offered[0]) if n else 0
    return [[a[i][k] + b[i][k] - a[i][k] * b[i][k] if offered[i][k] else 0.0 for k in range(m)] for i in range(n)]


def matrix(a: list[list[float]], b: list[list[float]], offered: list[list[int]]) -> list[list[float]]:
    """The claims mode's matrix, [translated word][spoken word] as all three arguments are: a[i][k] the probability
    translated word i's question gave spoken word k, b[i][k] the probability spoken word k's question gave translated
    word i, offered[i][k] truthy where the two were offered to each other. A pair not offered is never claimed,
    whatever a and b hold there. A cell is its score rounded to 3 places where either word shows the other, else 0."""
    n = len(offered)
    m = len(offered[0]) if n else 0
    S = scores(a, b, offered)
    tr = [_claims([(k, S[i][k]) for k in range(m) if offered[i][k]]) for i in range(n)]
    src = [_claims([(i, S[i][k]) for i in range(n) if offered[i][k]]) for k in range(m)]
    tr_claimed = [{k for k, _ in c} for c in tr]
    src_claimed = [{i for i, _ in c} for c in src]
    shows = set()
    for i in range(n):
        shows.update((i, k) for k in _shown(tr[i], {k for k in tr_claimed[i] if i in src_claimed[k]}))
    for k in range(m):
        shows.update((i, k) for i in _shown(src[k], {i for i in src_claimed[k] if k in tr_claimed[i]}))
    return [[round(S[i][k], 3) if (i, k) in shows else 0.0 for k in range(m)] for i in range(n)]
