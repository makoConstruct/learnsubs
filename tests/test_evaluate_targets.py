"""evaluate_targets: Jev with translations that aren't English. Offline: the answer key and the scoring."""
import asyncio
import unittest

from learnsubs import evaluate_targets as et


class AnswerKeyTest(unittest.TestCase):
    def test_every_key_names_words_of_its_own_pair(self):
        for direction in et.load():
            for p in direction["pairs"]:
                unit = et.unit(direction["lang"], direction["tr"], p)
                src = {w["core"] for w in unit["src_words"]}
                tr = {w["core"] for w in unit["tr_words"]}
                with self.subTest(pair=p["tr"]):
                    self.assertTrue(set(p["key"]) <= tr, set(p["key"]) - tr)
                    self.assertTrue(all(set(s) <= src for s in p["key"].values()))


class TopOneTest(unittest.TestCase):
    def test_a_word_counts_when_its_brightest_source_is_in_its_key(self):
        unit = {"src_words": [{"core": "le"}, {"core": "chat"}], "tr_words": [{"core": "the"}, {"core": "cat"}]}
        key = {"the": ["le"], "cat": ["chat"]}
        self.assertEqual(et.top1(unit, [[0.9, 0.1], [0.2, 0.8]], key), (2, 2))
        self.assertEqual(et.top1(unit, [[0.1, 0.9], [0.2, 0.8]], key), (1, 2))

    def test_scores_every_direction_with_a_jev(self):
        class Jev:
            async def ask(self, state, questions):
                return {k: {"probabilities": {"none": 1.0}} if q["type"] == "choice" else {"score": 0}
                        for k, q in questions.items()}
        results = asyncio.run(et.run(Jev(), et.load()[:1]))
        self.assertEqual([(r["lang"], r["tr"], r["words"]) for r in results][0][:2], ("ja", "de"))
        self.assertGreater(results[0]["words"], 20)


if __name__ == "__main__":
    unittest.main()
