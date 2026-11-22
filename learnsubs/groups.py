"""The groups rule: which words of a unit go together, from the claims mode's matrix and the hosts of its unclaimed
words.

A word shows a cell when its row (a translated word) or its column (a spoken word) of the stored matrix holds a
nonzero score. Each word that shows none has a host: a word of its own side it serves, or none. From such a word,
hosts are followed (its host, that word's host while that word shows no cell too, and so on) to the first word that
shows a cell, the word it reaches; at most HOPS hosts are followed, and a word met twice or a missing host reaches
nothing. The word is kept, joining the word it reached, when that word's best score (the largest of the claims
scores over its row or column, the scores the claims rule worked from before any were dropped) is at least HOST, and
the word's own host was given by rule or by an answer of probability at least ANSWER. The words between are not
tested.

Every pair of words that share a nonzero cell is joined, and so is every kept word to the word it reached. Each
connected set with at least one word a side and at least three words is a group.

See docs/superpowers/specs/2026-11-22-influence-groups-design.md.
"""

HOST = 0.7  # the least best score of the word reached that a word joins
ANSWER = 0.7  # the least probability of a host question's answer that a word joins by
HOPS = 4  # the most hosts followed from a word: the word, at most three words that show no cell, the word reached

Hosts = dict[int, tuple[int | None, float | None]]  # a side's words that show no cell -> (host, probability)


def _shown(m: list[list[float]]) -> tuple[set[int], set[int]]:
    """The translated and the spoken words that show a cell of m."""
    cells = [(i, k) for i, row in enumerate(m) for k, v in enumerate(row) if v > 0]
    return {i for i, _ in cells}, {k for _, k in cells}


def _reached(word: int, entries: Hosts, shown: set[int]) -> int | None:
    """The first word that shows a cell, following hosts from `word`; None when a host is None or has no entry, a word
    comes twice, or more than HOPS hosts would be followed."""
    seen = {word}
    for _ in range(HOPS):
        entry = entries.get(word)
        if entry is None or entry[0] is None or entry[0] in seen:
            return None
        word = entry[0]
        if word in shown:
            return word
        seen.add(word)
    return None


def joined(m: list[list[float]], s: list[list[float]],
           hosts: dict[str, Hosts]) -> dict[tuple[str, int], tuple[int | None, bool]]:
    """For each word of `hosts`, (side, word) -> (the word it reaches, whether it is kept). m is the stored matrix and s
    the claims scores (`claims.scores`) of the same unit, both [translated word][spoken word]; hosts["tr"] and
    hosts["src"] map a word that shows no cell to (its host, a word of the same side or None; the probability of the
    answer that gave it, or None when it came by rule or there is none)."""
    tr_shown, src_shown = _shown(m)
    best = {"tr": lambda i: max(s[i], default=0.0), "src": lambda k: max((row[k] for row in s), default=0.0)}
    found = {}
    for side, shown in (("tr", tr_shown), ("src", src_shown)):
        entries = hosts.get(side, {})
        for word, (_, p) in entries.items():
            reached = _reached(word, entries, shown)
            kept = reached is not None and best[side](reached) >= HOST and (p is None or p >= ANSWER)
            found[(side, word)] = (reached, kept)
    return found


def groups(m: list[list[float]], joins: list[tuple[str, int, int]]) -> list[list[list[int]]]:
    """The unit's groups, [spoken words, translated words], each ascending, ordered by their first spoken word. m is the
    stored matrix [translated word][spoken word]; joins holds (side, word, the word it reached) for each kept word."""
    parent = {}

    def find(x):
        parent.setdefault(x, x)
        while parent[x] != x:
            parent[x] = parent[parent[x]]
            x = parent[x]
        return x

    def join(x, y):
        parent[find(x)] = find(y)

    for i, row in enumerate(m):
        for k, v in enumerate(row):
            if v > 0:
                join(("tr", i), ("src", k))
    for side, word, reached in joins:
        join((side, word), (side, reached))
    sets = {}
    for x in list(parent):
        sets.setdefault(find(x), []).append(x)
    found = []
    for members in sets.values():
        spoken = sorted(w for side, w in members if side == "src")
        translated = sorted(w for side, w in members if side == "tr")
        if spoken and translated and len(members) >= 3:
            found.append([spoken, translated])
    return sorted(found)
