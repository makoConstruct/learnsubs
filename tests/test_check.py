"""How well supplied subtitles fit the audio, as the source event reports it (job.alignment_check)."""
import unittest

from learnsubs.job import alignment_check

ALIGNED = {"offset_stats": {"cues_used": 20, "within_0.3s": 0.48},
           "cues": [{"words": [{"score": 0.2}, {"score": 0.6}, {"score": None}]}]}


class AlignmentCheckTest(unittest.TestCase):
    def test_the_check_is_the_fit_and_the_mean_word_score(self):
        self.assertEqual(alignment_check(ALIGNED), {"fit": 0.48, "confidence": 0.4})

    def test_it_does_not_apply_under_twenty_judged_lines_or_without_scores_or_to_a_transcript(self):
        self.assertIsNone(alignment_check({**ALIGNED, "offset_stats": {"cues_used": 19, "within_0.3s": 0.48}}))
        self.assertIsNone(alignment_check({**ALIGNED, "cues": [{"words": [{"score": None}]}]}))
        self.assertIsNone(alignment_check({"cues": ALIGNED["cues"]}))  # a transcript has no offset_stats


if __name__ == "__main__":
    unittest.main()
