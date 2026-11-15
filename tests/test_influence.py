"""Influence scoring, offline: the merge questions go out together and come back the same, and scoring says how far
it has got. Jev's requests are answered here (Jev._post), with its on-disk cache in a temporary directory."""
import asyncio
import contextlib
import io
import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from learnsubs import influence, jev, langs

FR = langs.get("fr")


def unit(i, start, end, src, tr):
    src_words, tr_words = src.split(), tr.split()
    return {"id": i, "start": start, "end": end, "src_text": src, "tr_text": tr,
            "allowed": [[1] * len(src_words) for _ in tr_words],
            "src_words": [{"core": w, "surface": w} for w in src_words],
            "tr_words": [{"core": w, "surface": w} for w in tr_words]}


class InfluenceTest(unittest.TestCase):
    def setUp(self):
        self.temp = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.posted, self.spent, self.in_flight, self.most_in_flight = [], [], 0, 0
        self.crossing = set()  # (line 1, line 2) translated texts whose merge question is answered yes

        async def post(_, body):
            self.posted.append(body)
            self.in_flight += 1
            self.most_in_flight = max(self.most_in_flight, self.in_flight)
            await asyncio.sleep(0)  # the others asked at the same time go out meanwhile
            self.in_flight -= 1
            state, questions = body["state"], body["questions"]
            yes = (state.get("english_line_1"), state.get("english_line_2")) in self.crossing
            return {"answers": {k: {"noul": float(yes)} if q["type"] == "noul" else {"score": 3}
                                for k, q in questions.items()},
                    "usage": {"cost": 0.001}}

        self.enterContext(patch.object(jev, "CACHE", self.temp / "cache"))
        self.enterContext(patch.object(jev, "provider", return_value=("https://provider.invalid", "offline")))
        self.enterContext(patch.object(jev.Jev, "_post", post))

    def merge(self, units):
        async def go():
            j = jev.Jev(spend=self.spent.append)
            try:
                return await influence.merge_crossed(j, units, FR), j
            finally:
                await j.close()
        return asyncio.run(go())

    def merge_questions(self):
        return [(b["state"]["english_line_1"], b["state"]["english_line_2"]) for b in self.posted]

    def test_merge_questions_are_asked_at_once(self):
        """One merge, of the second and third units. The fourth is asked about twice: with the third, ahead, and with
        the merged unit, in the walk. Pairs the walk would never ask about aren't asked ahead either: one too far apart,
        one without a translation."""
        units = [unit(0, 0.0, 1.0, "Bonjour", "Hello"), unit(1, 1.5, 2.5, "Tu viens", "Are you coming"),
                 unit(2, 3.0, 4.0, "demain ?", "tomorrow?"), unit(3, 4.5, 5.5, "Oui", "Yes"),
                 unit(4, 20.0, 21.0, "Non", "No"), unit(5, 21.5, 22.5, "Ah", "")]
        self.crossing = {("Are you coming", "tomorrow?")}
        merged, j = self.merge(json.loads(json.dumps(units)))

        self.assertGreater(self.most_in_flight, 1)
        self.assertEqual(self.merge_questions(), [
            ("Hello", "Are you coming"), ("Are you coming", "tomorrow?"), ("tomorrow?", "Yes"),  # at once
            ("Are you coming tomorrow?", "Yes")])  # after the merge; ("tomorrow?", "Yes") was paid for and not used
        self.assertEqual((j.calls, j.cached, self.spent), (4, 2, [0.001] * 4))  # the walk's cached answers cost nothing
        # What asking one at a time made: the merged unit, the others as they were, numbered again.
        a, b = units[1], units[2]
        both = dict(a, end=4.0, src_text="Tu viens demain ?", tr_text="Are you coming tomorrow?",
                    src_words=a["src_words"][:-1] + [{"core": "viens", "surface": "viens" + FR.cue_sep}] + b["src_words"],
                    tr_words=a["tr_words"] + b["tr_words"], merged=[1, 2],
                    allowed=[[1, 1, 1, 1]] * 4)
        self.assertEqual(merged, [units[0], both, dict(units[3], id=2), dict(units[4], id=3), dict(units[5], id=4)])

    def test_a_question_asked_ahead_twice_over_is_paid_for_once(self):
        """Three alike lines in a row make the same question of both their pairs, which asked one at a time came from
        the cache the second time."""
        units = [unit(i, 1.5 * i, 1.5 * i + 1, "Oui", "Yes") for i in range(3)]
        merged, j = self.merge(units)
        self.assertEqual((len(merged), self.merge_questions(), self.spent), (3, [("Yes", "Yes")], [0.001]))

    def test_scoring_reports_word_pairs_as_it_goes(self):
        d = self.temp / "gloss-de"
        d.mkdir()
        units = [unit(0, 0.0, 1.0, "Tu viens", "Are you coming"), unit(1, 5.0, 6.0, "Oui", "Yes"),
                 unit(2, 10.0, 11.0, "Ah", ""), unit(3, 15.0, 16.0, "Non merci", "No thanks")]
        (d / "units.json").write_text(json.dumps(units))
        reports, out = [], io.StringIO()
        with contextlib.redirect_stdout(out):
            asyncio.run(influence.run_section(d, FR, spend=self.spent.append,
                                              progress=lambda done, total: reports.append((done, total))))
        total = 2 * 3 + 1 + 2 * 2
        self.assertEqual({t for _, t in reports}, {total})
        done = [n for n, _ in reports]
        self.assertEqual((done[0], done[-1]), (0, total))
        self.assertEqual(done, sorted(done))  # never falls
        self.assertEqual(len(reports), 4)  # before, and as each of the three units with both sides comes back
        # Two translations are scored together, so each line says which it is about.
        lines = [line for line in out.getvalue().splitlines() if line.strip()]
        self.assertEqual(len(lines), 3)
        for line in lines:
            self.assertTrue(line.strip().startswith("gloss-de: "), line)


if __name__ == "__main__":
    unittest.main()
