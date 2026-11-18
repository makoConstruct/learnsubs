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
        self.answers = {}  # (line 1, line 2) translated texts: {"e1j2": .., "e2j1": ..}, how likely each answer is

        async def post(_, body):
            self.posted.append(body)
            self.in_flight += 1
            self.most_in_flight = max(self.most_in_flight, self.in_flight)
            await asyncio.sleep(0)  # the others asked at the same time go out meanwhile
            self.in_flight -= 1
            state, questions = body["state"], body["questions"]
            lines = (state.get("english_line_1"), state.get("english_line_2"))
            said = self.answers.get(lines, {})  # by question, where a test says; else yes to both or no to both
            return {"answers": {k: {"noul": said.get(k, float(lines in self.crossing))} if q["type"] == "noul"
                                else {"score": 3} for k, q in questions.items()},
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
        """Two alike pairs of lines (a pair said twice over, as a chorus is) make the same question, which asked one
        at a time came from the cache the second time. (Three alike lines in a row once did too; the second line
        opens by repeating the first, which is no longer asked about.)"""
        units = [unit(i, 10.0 * (i // 2) + 1.5 * (i % 2), 10.0 * (i // 2) + 1.5 * (i % 2) + 1, *said)
                 for i, said in enumerate([("Oui", "Yes"), ("Non", "No")] * 2)]
        merged, j = self.merge(units)
        self.assertEqual((len(merged), self.merge_questions(), self.spent), (4, [("Yes", "No")], [0.001]))

    def test_one_answer_barely_yes_and_the_other_no_is_not_a_crossing(self):
        """Ghost in the Shell S01E02's two longest units (8.9 s; 8.2 s with the gloss) were one such merge: "part of
        line 2's English translates something said only in line 1's Japanese" 0.59, the other way 0.10, where each
        English line translates its own ("before then" is それまでに). Crossings that are one have both answers
        likely, or one of them surely: 0.66 and 0.47 ("tomorrow morning at 6" moved to the second line), 0.12 and
        0.79 ("Let's do it!" shown with the next line's "Huh?")."""
        worry = unit(0, 860.78, 866.2, "心配ないわ。HA3が彼女のゴーストに到達する前に回線は遮断する。",
                     "Don't worry. We'll cut the line before the HA-3 can reach her Ghost.")
        then = unit(1, 866.32, 869.7, "それまでに逆探で星を見つけとかないとね。", "We have to locate the perp before then.")
        six = unit(2, 1000.0, 1003.0, "明朝6時、その誓約書に目を通し、", "Go over those contracts and bring them signed,")
        sign = unit(3, 1003.0, 1004.0, "サインして持ってこい。", "tomorrow morning at 6 sharp.")
        togusa = unit(4, 1187.94, 1190.0, "トグサ 分かった？　行くわよ", "Togusa, did you get that?")
        huh = unit(5, 1190.0, 1191.5, "はあ？", "- Let's do it! - Huh?")
        self.answers = {(worry["tr_text"], then["tr_text"]): {"e1j2": 0.1, "e2j1": 0.59},
                        (six["tr_text"], sign["tr_text"]): {"e1j2": 0.66, "e2j1": 0.47},
                        (togusa["tr_text"], huh["tr_text"]): {"e1j2": 0.12, "e2j1": 0.79}}
        from learnsubs import trace
        with trace.recording(self.temp):
            merged, _ = self.merge([worry, then, six, sign, togusa, huh])
        self.assertEqual([u.get("merged") for u in merged], [None, None, [2, 3], [4, 5]])
        notes = [json.loads(l) for l in (self.temp / "trace.jsonl").read_text().splitlines()]
        self.assertEqual([{k: v for k, v in n.items() if k not in ("kind", "at", "dir")} for n in notes
                          if n["kind"] == "influence.merge" and n["why"] != "gap"],
                         [{"a": 0, "b": 1, "why": "one-sided", "answers": [0.1, 0.59]},
                          {"into": 2, "from": [2, 3], "why": "crossed", "answers": [[0.66, 0.47]]},
                          {"into": 3, "from": [4, 5], "why": "crossed", "answers": [[0.12, 0.79]]}])

    def merge_noted(self, units, lang=FR):
        """merge_crossed's units, and its influence.merge notes (without kind, at and dir)."""
        from learnsubs import trace

        async def go():
            j = jev.Jev(spend=self.spent.append)
            try:
                return await influence.merge_crossed(j, units, lang)
            finally:
                await j.close()
        with trace.recording(self.temp):
            merged = asyncio.run(go())
        notes = [json.loads(l) for l in (self.temp / "trace.jsonl").read_text().splitlines()]
        return merged, [{k: v for k, v in n.items() if k not in ("kind", "at", "dir")} for n in notes
                        if n["kind"] == "influence.merge"]

    def test_a_gloss_is_never_merged_nor_asked_about(self):
        """A gloss is written a line for each source line (gloss.PROMPT), so nothing can cross between its lines. On
        the 2026-11-18 corpus all 13 gloss merges were each line translating its own: Jev took a repeated phrase for a
        crossing, as in TEDx Yanai (Hebrew) 0:11.6, 0.54 and 0.39 (sum 0.93): "Hard to me to know what passes in her
        head, if comfortable to her and good to her." | "Hard to me," the start of the next sentence."""
        he = langs.get("he")
        know = dict(unit(0, 11.6, 15.9, "קשה לי לדעת מה עובר לה בראש, אם נוח לה וטוב לה.",
                         "Hard to me to know what passes in her head, if comfortable to her and good to her."),
                    gloss=True)
        hard = dict(unit(1, 15.9, 17.0, "קשה לי,", "Hard to me,"), gloss=True)
        self.answers = {(know["tr_text"], hard["tr_text"]): {"e1j2": 0.54, "e2j1": 0.39}}
        merged, notes = self.merge_noted([know, hard], he)
        self.assertEqual(([u.get("merged") for u in merged], self.posted), ([None, None], []))
        self.assertEqual(notes, [{"why": "gloss"}])  # one note for the translation, none a pair

    def test_a_line_opening_with_what_the_line_before_said_is_not_asked_about(self):
        """Words repeated across a boundary aren't evidence of a crossing: each line's translation has its own copy.
        Merged before on Jev's answers: Federmesser (Russian TEDx) 8:15.4, a line that opens with the words the one
        before ended on ("…and very loving music. | Loving music — I grew up in that music all my life,"), 0.54 and
        0.29; and Link Click S01E03's chant, lines that open with the same two words or more ("Longyang Longyang,
        dominate the court | Longyang Longyang, unstoppable"), 0.15 and 0.67, merged four times over."""
        ru = langs.get("ru")
        humour = unit(0, 495.4, 498.5, "с прекрасным чувством юмора и очень любивший музыку.",
                      "with a splendid sense of humor and a love for music.")
        music = unit(1, 498.5, 501.5, "Любивший музыку — я всю жизнь росла в этой музыке,",
                     "He loved music, my whole life I was growing up with that music,")
        music["src_words"] = [{"core": w, "surface": w} for w in "Любивший музыку я всю жизнь росла в этой музыке".split()]
        self.answers = {(humour["tr_text"], music["tr_text"]): {"e1j2": 0.54, "e2j1": 0.29}}
        merged, notes = self.merge_noted([humour, music], ru)
        self.assertEqual(([u.get("merged") for u in merged], self.posted), ([None, None], []))
        self.assertEqual(notes, [{"a": 0, "b": 1, "why": "echo"}])

        zh = langs.get("zh")
        chant = [unit(0, 280.68, 284.27, "龙阳龙阳 称霸球场", "Longyang, Longyang! Dominate the ball!"),
                 unit(1, 284.27, 287.85, "龙阳龙阳 势不可挡", "Longyang, Longyang! Win it for us all!")]
        for u, words in zip(chant, (["龙阳", "龙阳", "称霸", "球场"], ["龙阳", "龙阳", "势不可挡"])):
            u.update(src_words=[{"core": w, "surface": w} for w in words],
                     allowed=[[1] * len(words) for _ in u["tr_words"]])
        self.answers = {tuple(u["tr_text"] for u in chant): {"e1j2": 0.15, "e2j1": 0.67}}
        self.temp = Path(self.enterContext(tempfile.TemporaryDirectory()))
        merged, notes = self.merge_noted(chant, zh)
        self.assertEqual(([u.get("merged") for u in merged], self.posted), ([None, None], []))
        self.assertEqual(notes, [{"a": 0, "b": 1, "why": "echo"}])

    def test_words_repeated_elsewhere_in_the_lines_are_still_asked_about(self):
        """Lines that repeat words but don't open with them are asked, and merged on the answers as before. Right
        merges of Sebasi (Korean talk) whose English reorders the clauses: 4:18.0 "This small piece of chance will be
        asleep in you | I don't know if I'll remember you, but this chance will be asleep" (English: "I do not know
        if I will remember you | but this will be in you"), and 1:49.4, two lines that open with one word alike, 그래서
        ("so"): "So, ah, if I stay like this it'll keep going up | So I said I won't sell" ("I said I am not selling |
        as I thought the price would keep going up")."""
        ko = langs.get("ko")
        chance = unit(0, 258.0, 261.0, "이 작은 우연의 조각이 너 안에 잠들어 있을 거야", "I do not know if I will remember you")
        asleep = unit(1, 261.0, 265.5, "나도 너를 기억할지 못할지 모르겠지만 이 우연이 잠들어 있을 거야",
                      "but this will be in you")
        up = unit(2, 300.0, 302.5, "그래서 아 이렇게 있으면 계속 올라가겠구나", "I said I am not selling")
        sell = unit(3, 302.5, 305.0, "그래서 안 판다고 했어요", "as I thought the price would keep going up")
        self.answers = {(chance["tr_text"], asleep["tr_text"]): {"e1j2": 0.64, "e2j1": 0.34},
                        (up["tr_text"], sell["tr_text"]): {"e1j2": 0.52, "e2j1": 0.88}}
        merged, notes = self.merge_noted([chance, asleep, up, sell], ko)
        self.assertEqual([u.get("merged") for u in merged], [[0, 1], [2, 3]])
        self.assertEqual([n["why"] for n in notes if n["why"] != "gap"], ["crossed", "crossed"])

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
