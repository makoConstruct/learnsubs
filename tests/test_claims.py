"""The claims rule: which pairs of a unit's two choice questions' answers are kept, and with what score. Most tests
give the scores themselves (shown: one direction's probabilities, the other's zero), so a test reads as the rule
sees it."""
import unittest

from learnsubs import claims


def shown(S, offered=None):
    """The matrix the rule keeps when S is what it scores: S as one direction's answers and zeros as the other's,
    with every pair offered unless `offered` says otherwise."""
    zeros = [[0.0] * len(row) for row in S]
    return claims.matrix(S, zeros, offered or [[1] * len(row) for row in S])


class ClaimsTest(unittest.TestCase):
    def test_two_words_that_choose_each_other_are_connected(self):
        a, b = [[0.9, 0.05], [0.1, 0.8]], [[0.8, 0.0], [0.1, 0.9]]
        self.assertEqual(claims.matrix(a, b, [[1, 1], [1, 1]]), [[0.98, 0.0], [0.0, 0.98]])

    def test_a_word_claims_a_second_counterpart_within_TUPLE_of_its_best(self):
        self.assertEqual(shown([[0.95], [0.91]]), [[0.95], [0.91]])                  # one spoken word, two translated
        self.assertEqual(shown([[0.9, 0.5], [0.1, 0.9]]), [[0.9, 0.0], [0.0, 0.9]])  # 0.5 is under 0.8 of 0.9

    def test_a_one_sided_claim_is_kept(self):
        self.assertEqual(shown([[0.9], [0.4]]), [[0.9], [0.4]])  # "the" onto its noun's source, which chose the noun

    def test_a_weak_mutual_pair_is_dropped(self):
        # Two leftovers that chose each other.
        self.assertEqual(shown([[0.9, 0.0], [0.0, 0.4]]), [[0.9, 0.0], [0.0, 0.0]])
        self.assertEqual(shown([[0.5]]), [[0.5]])
        self.assertEqual(shown([[0.49]]), [[0.0]])

    def test_a_pair_is_kept_when_either_of_its_words_shows_it(self):
        self.assertEqual(shown([[0.6], [0.49]]), [[0.6], [0.49]])  # the spoken word's best is 0.6: it shows both

    def test_a_claim_needs_CLAIM(self):
        self.assertEqual(shown([[0.9], [0.3]]), [[0.9], [0.3]])
        self.assertEqual(shown([[0.9], [0.29]]), [[0.9], [0.0]])

    def test_a_word_claims_two_at_most(self):
        self.assertEqual(shown([[0.9, 0.85, 0.75], [0.0, 0.0, 1.0]]), [[0.9, 0.85, 0.0], [0.0, 0.0, 1.0]])

    def test_of_equal_scores_the_earlier_word_is_the_best_claim(self):
        # The first translated word's best claim is the first spoken word, which chose the other: a one-sided claim,
        # kept. Were its best the second spoken word, a mutual pair, the first cell would be dark.
        self.assertEqual(shown([[0.7, 0.7], [1.0, 0.0]]), [[0.7, 0.7], [1.0, 0.0]])

    def test_only_words_offered_to_each_other_are_claimed(self):
        self.assertEqual(shown([[0.9, 0.9], [0.9, 0.9]], [[1, 0], [0, 0]]), [[0.9, 0.0], [0.0, 0.0]])

    def test_a_unit_without_words_on_a_side_has_an_empty_matrix(self):
        self.assertEqual(claims.matrix([], [], []), [])
        self.assertEqual(claims.matrix([[], []], [[], []], [[], []]), [[], []])


if __name__ == "__main__":
    unittest.main()
