"""The groups rule: which unclaimed words join the word their hosts reach, and the groups the stored matrix and those
joins make. Every case is hand-worked; `m` is the stored matrix and `s` the claims scores, both [translated][spoken]."""
import unittest

from learnsubs import claims, groups


def src(m, s, entries):
    """`joined` for spoken hosts alone."""
    return groups.joined(m, s, {"tr": {}, "src": entries})


class ScoresTest(unittest.TestCase):
    def test_a_pair_scores_what_either_answer_gives_it(self):
        self.assertEqual(claims.scores([[0.5]], [[0.5]], [[1]]), [[0.75]])

    def test_a_pair_not_offered_scores_nothing(self):
        self.assertEqual(claims.scores([[0.5, 0.9]], [[0.5, 0.9]], [[1, 0]]), [[0.75, 0.0]])

    def test_scores_are_not_rounded(self):
        self.assertEqual(claims.scores([[0.1234]], [[0.0]], [[1]]), [[0.1234]])


class JoinedTest(unittest.TestCase):
    def test_a_host_given_by_rule_is_kept(self):
        m = [[0.9, 0.0]]
        self.assertEqual(src(m, [[0.9, 0.0]], {1: (0, None)}), {("src", 1): (0, True)})

    def test_the_reached_word_needs_HOST(self):
        self.assertEqual(src([[0.7, 0.0]], [[0.7, 0.0]], {1: (0, None)}), {("src", 1): (0, True)})
        self.assertEqual(src([[0.69, 0.0]], [[0.69, 0.0]], {1: (0, None)}), {("src", 1): (0, False)})

    def test_an_answer_needs_ANSWER(self):
        m = [[0.9, 0.0]]
        self.assertEqual(src(m, m, {1: (0, 0.7)}), {("src", 1): (0, True)})
        self.assertEqual(src(m, m, {1: (0, 0.69)}), {("src", 1): (0, False)})

    def test_the_best_score_is_read_from_the_scores_not_the_matrix(self):
        # Translated word 0's row holds 0.8, a cell the claims rule dropped: it still counts.
        hosts = {"tr": {1: (0, 0.9)}, "src": {1: (None, None)}}
        self.assertEqual(groups.joined([[0.5, 0.0], [0.0, 0.0]], [[0.5, 0.8], [0.0, 0.0]], hosts),
                         {("tr", 1): (0, True), ("src", 1): (None, False)})
        # Spoken word 0's column holds only 0.5; the 0.8 is spoken word 1's own.
        self.assertEqual(src([[0.5, 0.0]], [[0.5, 0.8]], {1: (0, None)}), {("src", 1): (0, False)})

    def test_a_chain_reaches_the_first_word_that_shows_a_cell_and_tests_only_the_first_hop(self):
        m = [[0.9, 0.0, 0.0]]
        self.assertEqual(src(m, m, {1: (0, 0.2), 2: (1, 0.9)}), {("src", 1): (0, False), ("src", 2): (0, True)})

    def test_a_loop_reaches_nothing(self):
        m = [[0.9, 0.0, 0.0]]
        self.assertEqual(src(m, m, {1: (2, None), 2: (1, None)}),
                         {("src", 1): (None, False), ("src", 2): (None, False)})

    def test_a_word_without_a_host_reaches_nothing(self):
        m = [[0.9, 0.0]]
        self.assertEqual(src(m, m, {1: (None, None)}), {("src", 1): (None, False)})

    def test_a_host_without_an_entry_or_a_cell_reaches_nothing(self):
        m = [[0.9, 0.0, 0.0]]
        self.assertEqual(src(m, m, {2: (1, None)}), {("src", 2): (None, False)})

    def test_four_hosts_are_followed_at_most(self):
        m = [[0.9] + [0.0] * 5]
        entries = {k: (k - 1, None) for k in range(1, 6)}
        found = src(m, m, entries)
        self.assertEqual(found[("src", 4)], (0, True))       # 3, 2, 1 show no cell, then 0: four hosts
        self.assertEqual(found[("src", 5)], (None, False))   # a fifth would be followed


class GroupsTest(unittest.TestCase):
    def test_a_single_pair_is_no_group(self):
        self.assertEqual(groups.groups([[0.9]], []), [])

    def test_a_translated_word_with_two_spoken_cells_is_a_group(self):
        self.assertEqual(groups.groups([[0.9, 0.8]], []), [[[0, 1], [0]]])

    def test_a_kept_word_joins_the_word_it_reached(self):
        self.assertEqual(groups.groups([[0.9, 0.0]], [("src", 1, 0)]), [[[0, 1], [0]]])

    def test_a_chain_joins_only_its_kept_words(self):
        self.assertEqual(groups.groups([[0.9, 0.0, 0.0]], [("src", 2, 0)]), [[[0, 2], [0]]])

    def test_groups_come_ordered_by_first_spoken_index_and_a_word_in_neither_is_in_neither(self):
        m = [[0.0, 0.0, 0.9, 0.8, 0.0],
             [0.9, 0.8, 0.0, 0.0, 0.0],
             [0.0, 0.0, 0.0, 0.0, 0.9]]
        self.assertEqual(groups.groups(m, []), [[[0, 1], [1]], [[2, 3], [0]]])


if __name__ == "__main__":
    unittest.main()
