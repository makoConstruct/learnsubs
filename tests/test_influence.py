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
        # A choice question's {option: probability}, by its key, or by (its request's first state key, its key) where
        # the two sides' host requests share keys, where a test says; else the whole probability on its first option
        self.choices = {}
        self.given = {}  # (first state key, question key): a choice answer returned as it is, or None: left out

        def choose(state, key, q):
            side = (next(iter(state)), key)
            if side in self.given:
                return self.given[side]
            p = (self.choices.get(side) or self.choices.get(key)
                 or {o: float(n == 0) for n, o in enumerate(q["criteria"])})
            return {"choice": max(p, key=p.get), "probabilities": p, "confidence": 1.0}

        async def post(_, body):
            self.posted.append(body)
            self.in_flight += 1
            self.most_in_flight = max(self.most_in_flight, self.in_flight)
            await asyncio.sleep(0)  # the others asked at the same time go out meanwhile
            self.in_flight -= 1
            state, questions = body["state"], body["questions"]
            lines = (state.get("english_line_1"), state.get("english_line_2"))
            said = self.answers.get(lines, {})  # by question, where a test says; else yes to both or no to both
            answers = {k: {"noul": said.get(k, float(lines in self.crossing))} if q["type"] == "noul"
                       else choose(state, k, q) if q["type"] == "choice"
                       else {"score": 3} for k, q in questions.items()}
            return {"answers": {k: a for k, a in answers.items() if a is not None}, "usage": {"cost": 0.001}}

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

    def score(self, units, mode="ctx_claims", lang=FR, tr=None):
        async def go():
            j = jev.Jev()
            try:
                return await influence.score_units(j, units, lang, mode, tr=tr)
            finally:
                await j.close()
        return asyncio.run(go())

    def spoken(self):
        u = unit(0, 0.0, 1.0, "le chat", "- the cat")
        u["tr_words"][0]["core"] = ""             # a dialogue dash: shown, never asked about or offered
        u["allowed"] = [[1, 1], [1, 0], [1, 1]]   # "the" may only come from "le"
        return u

    def test_each_word_is_asked_for_its_counterpart_in_two_requests_sent_together(self):
        self.choices = {"en1": {"j0": 0.9, "none": 0.1}, "en2": {"j0": 0.05, "j1": 0.9, "none": 0.05},
                        "s0": {"e1": 0.8, "e2": 0.1, "none": 0.1}, "s1": {"e2": 0.9, "none": 0.1}}
        from learnsubs import trace
        with trace.recording(self.temp):
            matrix, = self.score([self.spoken()])
        state = {"french": "le chat", "english": "- the cat"}
        le, chat = "«le» (as in «le chat»)", "«chat» (as in «le chat»)"
        the, cat = '"the" (as in "- the cat")', '"cat" (as in "- the cat")'
        which_src = ("In a word-by-word alignment of this translation, which French word is the English word {} "
                     "aligned with?")
        which_tr = ("In a word-by-word alignment of this translation, which English word is the French word {} "
                    "aligned with?")
        no_src = ("none: it aligns with no French word (the translator added it, or it is grammar the French does not "
                  "say)")
        no_tr = ("none: no English word translates it (the translation leaves it out, or it is grammar the English "
                 "does not say)")
        self.assertEqual(self.posted, [
            {"model": "jev-latest", "state": state, "questions": {
                "en1": {"type": "choice", "instructions": which_src.format(the),
                        "criteria": {"j0": le, "none": no_src}},
                "en2": {"type": "choice", "instructions": which_src.format(cat),
                        "criteria": {"j0": le, "j1": chat, "none": no_src}}}},
            {"model": "jev-latest", "state": state, "questions": {
                "s0": {"type": "choice", "instructions": which_tr.format(le),
                       "criteria": {"e1": the, "e2": cat, "none": no_tr}},
                "s1": {"type": "choice", "instructions": which_tr.format(chat),
                       "criteria": {"e2": cat, "none": no_tr}}}}])
        self.assertEqual(list(self.posted[0]["questions"]["en2"]["criteria"]), ["j0", "j1", "none"])  # no word last
        self.assertEqual(self.most_in_flight, 2)
        self.assertEqual(matrix, [[0.0, 0.0], [0.98, 0.0], [0.0, 0.99]])
        notes = [json.loads(l) for l in (self.temp / "trace.jsonl").read_text().splitlines()]
        self.assertEqual([(n["kind"], n["unit"]) for n in notes], [("influence.directions", 0), ("influence.raw", 0)])
        self.assertEqual((notes[0]["a"], notes[0]["b"], notes[1]["scores"]),
                         ([[0.0, 0.0], [0.9, 0.0], [0.05, 0.9]], [[0.0, 0.0], [0.8, 0.0], [0.1, 0.9]], matrix))

    def test_a_word_with_nothing_allowed_is_not_asked(self):
        u = self.spoken()
        u["allowed"] = [[1, 1], [1, 0], [1, 0]]  # nothing may come from "chat"
        self.score([u])
        self.assertEqual([list(b["questions"]) for b in self.posted], [["en1", "en2"], ["s0"]])

    def test_a_unit_without_a_mask_offers_every_pair(self):
        u = self.spoken()
        del u["allowed"]
        self.score([u])
        self.assertEqual(list(self.posted[0]["questions"]["en1"]["criteria"]), ["j0", "j1", "none"])
        self.assertEqual(list(self.posted[1]["questions"]["s1"]["criteria"]), ["e1", "e2", "none"])

    def test_an_option_jev_gives_no_probability_counts_nothing(self):
        self.choices = {"en2": {"j1": 1.0}, "s1": {"e2": 1.0}, "en1": {"none": 1.0}, "s0": {"none": 1.0}}
        matrix, = self.score([self.spoken()])
        self.assertEqual(matrix, [[0.0, 0.0], [0.0, 0.0], [0.0, 1.0]])

    def test_a_unit_with_no_spoken_translated_word_is_never_asked(self):
        u = self.spoken()
        for w in u["tr_words"]:
            w["core"] = ""
        matrix, = self.score([u])
        self.assertEqual((self.posted, matrix), ([], [[0.0, 0.0]] * 3))

    def test_a_word_said_twice_is_asked_and_offered_apart(self):
        self.score([unit(0, 0.0, 1.0, "le chat le chien", "the cat the dog")])
        to_src = self.posted[0]["questions"]
        self.assertEqual(list(to_src), ["en0", "en1", "en2", "en3"])
        self.assertIn('the second occurrence of "the"', to_src["en2"]["instructions"])
        for q in to_src.values():
            les = [o for o in q["criteria"].values() if "«le»" in o]
            self.assertEqual(len(les), 2, q)
            self.assertEqual(sum(o.startswith("the second occurrence of «le»") for o in les), 1, q)

    def test_two_alike_units_are_paid_for_once(self):
        first, second = self.score([self.spoken(), dict(self.spoken(), id=1)])
        self.assertEqual((len(self.posted), first), (2, second))

    def test_a_translation_into_the_spoken_language_names_the_two_apart(self):
        self.score([self.spoken()], tr=langs.translation("fr"))
        self.assertEqual([set(b["state"]) for b in self.posted], [{"original_french", "translated_french"}] * 2)

    def hosted(self, u, m, lang=FR, tr=None):
        async def go():
            j = jev.Jev()
            try:
                return await influence.hosts(j, u, lang, "ctx", m, tr=tr)
            finally:
                await j.close()
        return asyncio.run(go())

    def lone(self):
        """A unit whose matrix leaves «le», "the" and "black" showing no cell."""
        return unit(0, 0.0, 1.0, "le chat", "the black cat"), [[0.0, 0.0], [0.0, 0.0], [0.0, 0.99]]

    def test_each_word_that_shows_no_cell_is_asked_for_its_host_in_one_request_a_side_sent_together(self):
        found = self.hosted(*self.lone())
        which = ("In this {L} line, the {L} word {w} belongs to a phrase. Which word is the head of that phrase: the "
                 "content word it serves? (For a particle, preposition or article: the noun it marks. For an "
                 "auxiliary, copula or subject pronoun: the main verb or predicate word. For a conjunction: the main "
                 "word of what it introduces.)")
        alone = "none: it stands alone (an interjection, a filler, or a word that serves no other word of the line)"
        le, chat = "«le» (as in «le chat»)", "«chat» (as in «le chat»)"
        the, black, cat = ('"the" (as in "the black cat")', '"black" (as in "the black cat")',
                           '"cat" (as in "the black cat")')
        self.assertEqual(self.posted, [
            {"model": "jev-latest", "state": {"french": "le chat"}, "questions": {
                "w0": {"type": "choice", "instructions": which.format(L="French", w=le),
                       "criteria": {"j1": chat, "none": alone}}}},
            {"model": "jev-latest", "state": {"english": "the black cat"}, "questions": {
                "w0": {"type": "choice", "instructions": which.format(L="English", w=the),
                       "criteria": {"j1": black, "j2": cat, "none": alone}},
                "w1": {"type": "choice", "instructions": which.format(L="English", w=black),
                       "criteria": {"j0": the, "j2": cat, "none": alone}}}}])
        self.assertEqual(list(self.posted[1]["questions"]["w1"]["criteria"]), ["j0", "j2", "none"])  # no word last
        self.assertEqual(self.most_in_flight, 2)
        self.assertEqual(found, {"src": {0: (1, 1.0)}, "tr": {0: (1, 1.0), 1: (0, 1.0)}})

    def test_a_host_is_the_chosen_word_or_none_with_the_chosen_options_probability(self):
        self.choices = {("french", "w0"): {"j1": 0.6, "none": 0.4}, ("english", "w0"): {"j1": 0.2, "none": 0.8}}
        self.given = {("english", "w1"): {"choice": "j2", "probabilities": {"j0": 1.0}, "confidence": 1.0}}
        self.assertEqual(self.hosted(*self.lone()), {"src": {0: (1, 0.6)}, "tr": {0: (None, 0.8), 1: (2, 0.0)}})

    def test_a_missing_answer_or_a_choice_not_offered_is_no_host_and_the_other_words_keep_theirs(self):
        """As a none answer with no probability: "black" is still hosted by "cat" and «le» by «chat»."""
        self.choices = {("english", "w1"): {"j2": 0.9, "none": 0.1}}
        for given in (None, "j99", "x", "j0"):  # j0 is "the" itself, not offered to its own question
            with self.subTest(given):
                for cached in (self.temp / "cache").glob("*.json"):  # each reply asked afresh
                    cached.unlink()
                answer = {"choice": given, "probabilities": {given: 1.0}, "confidence": 1.0}
                self.given = {("english", "w0"): None if given is None else answer}
                self.assertEqual(self.hosted(*self.lone()), {"src": {0: (1, 1.0)},
                                                             "tr": {0: (None, 0.0), 1: (2, 0.9)}})

    def test_a_unit_whose_host_answer_is_missing_is_still_scored_and_grouped(self):
        self.choices = {"en0": {"j0": 0.0, "j1": 0.0, "none": 1.0}, "en1": {"j0": 0.9, "j1": 0.0, "none": 0.1},
                        "s0": {"e0": 0.0, "e1": 0.9, "none": 0.1}, "s1": {"e0": 0.0, "e1": 0.0, "none": 1.0}}
        self.given = {("english", "w0"): None}
        mats, made = self.grouped([unit(0, 0.0, 1.0, "猫 が", "the cat")], lang=langs.get("ja"))
        self.assertEqual((mats, made), ([[[0.0, 0.0], [0.99, 0.0]]], {0: [[[0, 1], [1]]]}))

    def test_japanese_words_are_hosted_by_the_word_before_them_and_never_asked(self):
        u = unit(0, 0.0, 1.0, "あの 猫 が 寝る", "that cat sleeps")
        m = [[0.0, 0.9, 0.0, 0.0], [0.0, 0.9, 0.0, 0.0], [0.0, 0.0, 0.0, 0.9]]  # あの and が show no cell
        self.assertEqual((self.hosted(u, m, langs.get("ja")), self.posted),
                         ({"src": {0: (None, None), 2: (1, None)}, "tr": {}}, []))

    def test_chinese_particles_and_prepositions_are_hosted_by_rule_and_other_words_asked(self):
        u = unit(0, 0.0, 1.0, "老师 的 猫 把 鱼 吃", "cat fish ate")
        m = [[0.0, 0.0, 0.9, 0.0, 0.0, 0.0], [0.0, 0.0, 0.0, 0.0, 0.9, 0.0], [0.0, 0.0, 0.0, 0.0, 0.0, 0.9]]
        found = self.hosted(u, m, langs.get("zh"))
        # 的 serves the noun before it and 把 the word after it; 老师 is in neither list, so the first option is chosen
        self.assertEqual(found, {"src": {0: (1, 1.0), 1: (0, None), 3: (4, None)}, "tr": {}})
        self.assertEqual([(b["state"], list(b["questions"])) for b in self.posted],
                         [({"chinese": "老师 的 猫 把 鱼 吃"}, ["w0"])])
        self.assertEqual(list(self.posted[0]["questions"]["w0"]["criteria"]), ["j1", "j2", "j3", "j4", "j5", "none"])

    def test_nothing_is_asked_where_no_word_shows_a_cell_nor_about_a_translation_of_unknown_language(self):
        """A side of one word that shows no cell can only be in a unit where nothing does: no word could join one."""
        self.assertEqual(self.hosted(unit(0, 0.0, 1.0, "Oui", "Yes"), [[0.0]]), {"src": {0: (None, None)},
                                                                                "tr": {0: (None, None)}})
        self.assertEqual(self.hosted(unit(0, 0.0, 1.0, "le chat", "the cat"), [[0.0, 0.0], [0.0, 0.0]]),
                         {"src": {0: (None, None), 1: (None, None)}, "tr": {0: (None, None), 1: (None, None)}})
        self.assertEqual(self.posted, [])
        found = self.hosted(*self.lone(), tr=langs.translation("und", allow_und=True))
        self.assertEqual(found, {"src": {0: (1, 1.0)}, "tr": {0: (None, None), 1: (None, None)}})
        self.assertEqual([list(b["state"]) for b in self.posted], [["french"]])  # the spoken side's alone

    def test_a_translation_into_the_spoken_language_names_each_line_apart(self):
        self.hosted(*self.lone(), tr=langs.translation("fr"))
        self.assertEqual([list(b["state"]) for b in self.posted], [["original_french"], ["translated_french"]])
        self.assertTrue(self.posted[1]["questions"]["w0"]["instructions"].startswith(
            "In this translated French line, the translated French word "))

    def grouped(self, units, mode="ctx_claims", lang=FR):
        async def go():
            j = jev.Jev()
            try:
                return await influence.score_units_grouped(j, units, lang, mode)
            finally:
                await j.close()
        return asyncio.run(go())

    def cat(self):
        """A Japanese unit whose が shows no cell and is hosted by rule to 猫, which shows one at 0.99."""
        self.choices = {"en0": {"j0": 0.9, "j1": 0.0, "none": 0.1}, "s0": {"e0": 0.9, "none": 0.1},
                        "s1": {"e0": 0.0, "none": 1.0}}
        return unit(4, 0.0, 1.0, "猫 が", "cat")

    def test_a_kept_host_makes_a_group_in_the_claims_mode_and_none_in_a_pair_mode(self):
        ja = langs.get("ja")
        mats, made = self.grouped([self.cat()], lang=ja)
        self.assertEqual((mats, made), ([[[0.99, 0.0]]], {4: [[[0, 1], [0]]]}))
        self.assertEqual(self.score([self.cat()], lang=ja), mats)
        self.assertEqual(len(self.posted), 2)  # the directions alone: が's host came by rule
        paired, none = self.grouped([self.cat()], mode="ctx", lang=ja)
        self.assertEqual((paired, none), (self.score([self.cat()], mode="ctx", lang=ja), {}))

    def test_the_trace_has_each_words_host_and_the_groups_after_the_units_scores(self):
        self.choices = {"en0": {"j0": 0.0, "j1": 0.0, "none": 1.0}, "en1": {"j0": 0.9, "j1": 0.0, "none": 0.1},
                        "s0": {"e0": 0.0, "e1": 0.9, "none": 0.1}, "s1": {"e0": 0.0, "e1": 0.0, "none": 1.0},
                        ("english", "w0"): {"j1": 0.9, "none": 0.1}}
        from learnsubs import trace
        with trace.recording(self.temp):
            self.grouped([unit(0, 0.0, 1.0, "猫 が", "the cat"), unit(1, 2.0, 3.0, "Oui", "Yes")], lang=langs.get("ja"))
        notes = [json.loads(l) for l in (self.temp / "trace.jsonl").read_text().splitlines()]
        kinds = [(n["kind"], n["unit"]) for n in notes]
        for k in (0, 1):  # the units are scored at once, so another's notes may come between
            self.assertGreater(kinds.index(("influence.hosts", k)), kinds.index(("influence.raw", k)))
        self.assertEqual(sorted(kinds), sorted((kind, k) for k in (0, 1) for kind in
                                               ("influence.directions", "influence.raw", "influence.hosts")))
        hosted = {n["unit"]: {f: n[f] for f in ("words", "groups")} for n in notes if n["kind"] == "influence.hosts"}
        self.assertEqual(hosted, {
            0: {"words": [{"side": "src", "word": 1, "how": "rule", "host": 0, "p": None, "reached": 0, "kept": True},
                          {"side": "tr", "word": 0, "how": "question", "host": 1, "p": 0.9, "reached": 1,
                           "kept": True}],
                "groups": [[[0, 1], [0, 1]]]},
            1: {"words": [{"side": "src", "word": 0, "how": "none", "host": None, "p": None, "reached": None,
                           "kept": False},
                          {"side": "tr", "word": 0, "how": "none", "host": None, "p": None, "reached": None,
                           "kept": False}],
                "groups": []}})

    def test_a_section_scored_in_claims_mode_writes_its_files_and_counts_word_pairs(self):
        d = self.temp / "gloss-de"
        d.mkdir()
        units = [unit(0, 0.0, 1.0, "Tu viens", "Are you coming"), unit(1, 5.0, 6.0, "Oui", "Yes"),
                 unit(2, 10.0, 11.0, "Ah", ""), unit(3, 15.0, 16.0, "Non merci", "No thanks")]
        (d / "units.json").write_text(json.dumps(units))
        reports = []
        with contextlib.redirect_stdout(io.StringIO()):
            asyncio.run(influence.run_section(d, FR, modes=("ctx_claims",), spend=self.spent.append,
                                              progress=lambda done, total: reports.append((done, total))))
        total = 2 * 3 + 1 + 2 * 2
        self.assertEqual((reports[0], reports[-1], len(reports)), ((0, total), (total, total), 4))  # word pairs alone
        scores = json.loads((d / "influence_jev_ctx_claims.json").read_text())
        self.assertEqual({k: (len(m), len(m[0])) for k, m in scores.items()}, {"0": (3, 2), "1": (1, 1), "3": (2, 2)})
        self.assertIn("cost", json.loads((d / "influence_jev_ctx_claims.cost.json").read_text()))
        # every word claims the first word offered it, so the pairs connect units 0 and 3 whole; unit 1 is two words
        self.assertEqual(json.loads((d / "groups_jev_ctx_claims.json").read_text()),
                         {"0": [[[0, 1], [0, 1, 2]]], "3": [[[0, 1], [0, 1]]]})

        paired = self.temp / "gloss-fr"
        paired.mkdir()
        (paired / "units.json").write_text(json.dumps(units))
        reports = []
        with contextlib.redirect_stdout(io.StringIO()):
            asyncio.run(influence.run_section(paired, FR, modes=("ctx",),
                                              progress=lambda done, total: reports.append((done, total))))
        self.assertEqual((reports[0], reports[-1], len(reports)), ((0, total), (total, total), 4))
        self.assertTrue((paired / "influence_jev_ctx.json").exists())
        self.assertEqual(list(paired.glob("groups_jev_*")), [])


if __name__ == "__main__":
    unittest.main()
