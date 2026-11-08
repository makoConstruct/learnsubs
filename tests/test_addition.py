"""Adding a translation to a source layer: the timed source is rebuilt from it, it stays as it is, and only the new gloss
is paid for (serve.run_addition)."""
import json
import re
import tempfile
import unittest
from dataclasses import asdict
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

import pysubs2

from learnsubs import addition, gloss, influence, langs, serve
from learnsubs.layers import split, translation_layer
from learnsubs.pair import pair_section
from learnsubs.sealed import seal, unseal
from learnsubs.text import load_cues
from learnsubs.timings import crc, export, rebuild

FIXTURES = Path(__file__).parent / "fixtures"
RENDER = Path(__file__).parent.parent / "web" / "src" / "lib" / "render" / "fixtures"
SRT = "1\n00:00:01,000 --> 00:00:02,000\n{}\n"
KEY = "12" * 32


def base():
    source, _ = split(json.loads((FIXTURES / "learnsub-v3.json").read_text()))
    return source


def full_track():
    """Subtitles covering all of base()'s dialogue."""
    start, end, _ = base()["cues"][0]
    stamp = lambda ms: f"00:00:{ms // 1000:02},{ms % 1000:03}"
    return f"1\n{stamp(start)} --> {stamp(end)}\nGuten Tag\n"


SIGNS = ("[Script Info]\nPlayResY: 360\n\n[V4+ Styles]\nStyle: Signs\n\n[Events]\n"
         + "".join(f"Dialogue: 0,0:00:0{n}.00,0:00:0{n + 1}.00,Signs,,0,0,0,,{{\\pos(1,{n * 50})}}Sign\n" for n in range(1, 6)))


def word(cue, runs, start, end, **more):
    return {"cue": cue, "runs": runs, "start": start, "end": end, **more}


class SubtitleOverlapTest(unittest.TestCase):
    """The same cases as web/src/lib/subs/own-subtitles.spec.ts."""
    SOURCE = [(2000, 5000), (7000, 10000)]

    def test_full_partial_none(self):
        self.assertEqual(serve.subtitle_overlap(self.SOURCE, self.SOURCE), 1)
        self.assertEqual(serve.subtitle_overlap([(0, 20000)], self.SOURCE), 1)
        self.assertEqual(serve.subtitle_overlap([(2000, 5000)], self.SOURCE), 0.5)
        self.assertAlmostEqual(serve.subtitle_overlap([(3000, 4000), (3500, 4500)], self.SOURCE), 1.5 / 6)
        self.assertEqual(serve.subtitle_overlap([(5000, 7000), (11000, 12000)], self.SOURCE), 0)
        self.assertEqual(serve.subtitle_overlap([], self.SOURCE), 0)
        self.assertEqual(serve.subtitle_overlap(self.SOURCE, []), 0)

    def test_overlapping_source_cues_count_once_in_any_order(self):
        self.assertEqual(serve.subtitle_overlap([(0, 3000)], [(2000, 4000), (0, 3000)]), 0.75)


class RebuildSourceTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.d = Path(self.tmp.name)
        self.fr = langs.get("fr")

    def test_a_gloss_paired_with_the_rebuilt_source_refers_to_the_stored_words(self):
        source = base()
        addition.rebuild_source(source, self.fr, self.d)
        (self.d / "tr.srt").write_text(SRT.format("Guten Tag"))
        units = pair_section(self.d, self.fr, tr=langs.translation("de"))
        infl = {str(u["id"]): [[0.5] * len(u["src_words"]) for _ in u["tr_words"]] for u in units}
        out, misses = export(self.d, self.fr, units, infl, with_text=True, kind="gloss", language="de")
        self.assertEqual(misses, [])
        self.assertEqual([out["source"]["cues"], out["source"]["texts"]], [source["cues"], source["texts"]])
        self.assertEqual(translation_layer(source, out)["units"][0]["src"], list(range(len(source["words"]))))

    def test_a_real_film_can_have_a_gloss_added(self):
        layers = json.loads((RENDER / "B_kaworu.layers.json").read_text())
        source, ja = layers["source"], langs.get("ja")
        addition.rebuild_source(source, ja, self.d)
        (self.d / "tr.srt").write_text((RENDER / "B_kaworu.en.srt").read_text())
        units = pair_section(self.d, ja)
        out, _ = export(self.d, ja, units, {}, with_text=True, kind="gloss", language="de")
        used = {i for unit in translation_layer(source, out)["units"] for i in unit["src"]}
        self.assertEqual(used, {i for i, w in enumerate(source["words"]) if w["runs"]})

    def test_cue_spans_cover_their_words_and_readings_carry_over(self):
        source = {**base(), "words": [word(0, [0, 7], 0.6, 2.4, read=["bon·jour", "bonjour"])]}
        addition.rebuild_source(source, self.fr, self.d)
        [cue] = json.loads((self.d / "src_aligned.json").read_text())["cues"]
        self.assertEqual((cue["start"], cue["end"], cue["offset"]), (0.6, 2.4, 0))
        self.assertEqual([(w["surface"], w["core"], w["kana"], w["romaji"]) for w in cue["words"]],
                         [("Bonjour", "Bonjour", "bon·jour", "bonjour")])

    def test_words_with_readings_export_as_the_stored_words(self):
        source = {**base(), "words": [word(0, [0, 3], 1, 1.4, read=["bon", "bon"]), word(0, [3, 7], 1.4, 2)]}
        addition.rebuild_source(source, self.fr, self.d)
        (self.d / "tr.srt").write_text(SRT.format("Guten Tag"))
        units = pair_section(self.d, self.fr, tr=langs.translation("de"))
        out, _ = export(self.d, self.fr, units, {}, with_text=True, kind="gloss", language="de")
        layer = translation_layer(source, out)
        self.assertEqual(layer["units"][0]["src"], [0, 1])
        self.assertNotIn("read", layer["units"][0])

    def test_a_word_without_runs_is_left_out(self):
        source = {**base(), "words": [word(0, [], 1, 1.4), word(0, [0, 7], 1.4, 2)]}
        addition.rebuild_source(source, self.fr, self.d)
        [cue] = json.loads((self.d / "src_aligned.json").read_text())["cues"]
        self.assertEqual([w["surface"] for w in cue["words"]], ["Bonjour"])

    def test_a_symbol_the_tokenizer_reads_as_a_word_keeps_it_as_its_core(self):
        # MeCab makes ％ in ５０％ a word of its own (read パーセント); stripping punctuation would leave it no core,
        # and Jev would be asked about the Japanese word 「」.
        text = "５０％の確率だ"
        source = {"cues": [[1000, 2000, crc(text)]], "texts": [text], "words": [
            word(0, [0, 2], 1.0, 1.2), word(0, [2, 3], 1.2, 1.4), word(0, [3, 4], 1.4, 1.5), word(0, [4, 7], 1.5, 2.0)]}
        addition.rebuild_source(source, langs.get("ja"), self.d)
        [cue] = json.loads((self.d / "src_aligned.json").read_text())["cues"]
        self.assertEqual([w["core"] for w in cue["words"]], ["５０", "％", "の", "確率だ"])

    def test_a_source_the_rebuild_cannot_reproduce_is_refused(self):
        source = base()
        source["cues"][0][2] = "00000000"  # not the crc of its text
        with self.assertRaisesRegex(ValueError, "source"):
            addition.rebuild_source(source, self.fr, self.d)

    def add_gloss(self, source, lang):
        """A gloss paired with the rebuilt source, exported, on the stored source: its units' words, in order."""
        n = len(source["cues"])
        (self.d / "tr.srt").write_text("\n".join(
            f"{i + 1}\n00:00:{1 + i * 3:02},000 --> 00:00:{3 + i * 3:02},000\ngute {i}\n" for i in range(n)))
        units = pair_section(self.d, lang, tr=langs.translation("de"))
        out, _ = export(self.d, lang, units, {}, with_text=True, kind="gloss", language="de")
        return [i for unit in translation_layer(source, out)["units"] for i in unit["src"]]

    def made(self, lang, lines):
        """The source layer a job would store for these cues, with the real tokenizer and evenly spread word times."""
        with tempfile.TemporaryDirectory() as tmp:
            d = Path(tmp)
            subs = pysubs2.SSAFile()
            for i, text in enumerate(lines):
                subs.append(pysubs2.SSAEvent(start=1000 + i * 3000, end=3000 + i * 3000, text=text.replace("\n", "\\N")))
            subs.save(str(d / "src.srt"), format_="srt")
            subs.save(str(d / "tr.srt"), format_="srt")
            cues = []
            for c in load_cues(d / "src.srt", lang.clean):
                ws = lang.tokenize(c.text)
                step = (c.end - c.start) / 1000 / max(1, len(ws))
                for k, w in enumerate(ws):
                    w.start, w.end = round(c.start / 1000 + k * step, 3), round(c.start / 1000 + (k + 1) * step, 3)
                cues.append({"start": c.start / 1000, "end": c.end / 1000, "offset": 0, "text": c.text,
                             "words": [asdict(w) for w in ws]})
            (d / "src_aligned.json").write_text(json.dumps({"lang": lang.code, "cues": cues}, ensure_ascii=False))
            units = pair_section(d, lang, tr=langs.translation("en"))
            timings, misses = export(d, lang, units, {}, with_text=True, kind="gloss", language="en")
        return split(timings)[0], [m for m in misses if m[0] == "src"]

    def test_a_film_with_a_word_holding_an_unusual_space_can_have_a_gloss_added(self):
        # An export before 2026-10-31 took such a word for a miss, though it found it, and was left past it: finding the
        # next words again, from where a rebuilt cue's cursor would be, puts them elsewhere. Stored sources still have those.
        cases = {"fr": ["Tu vas\u00a0? avec moi", "Quoi\u00a0! Non, non", "«\u00a0Bonjour\u00a0»", "Il a dit\u00a0: allons-y",
                        "Oui\u00a0? Où es-tu", "Tu vas ? avec moi", "Quoi ! Non, non"],
                 "ja": ["そうか\u3000…\u3000かなり", "何？\u3000お前", "行くぞ\nはい", "そうだ\u3000！だから", "５０％の確率だ"],
                 "de": ["Was ist das?", "Komm – schnell"], "en": ["I said - wait", "Well... okay", "Hello  there !"]}
        with_miss = 0
        for code, lines in cases.items():
            for text in lines:
                with self.subTest(text=text), tempfile.TemporaryDirectory() as tmp:
                    self.d = Path(tmp)
                    lang = langs.get(code)
                    source, misses = self.made(lang, [text])
                    self.assertEqual([m for m in misses if re.search(r"[\u00a0\u3000]", m[2])], [])  # the export finds them now
                    for w in source["words"]:
                        if re.search(r"[\u00a0\u3000]", rebuild(source["texts"][w["cue"]], w["runs"])):
                            w["runs"] = []
                            with_miss += 1
                    addition.rebuild_source(source, lang, self.d)
                    self.assertEqual(self.add_gloss(source, lang), [i for i, w in enumerate(source["words"]) if w["runs"]])
        self.assertGreaterEqual(with_miss, 4)  # the cases this is about

    def test_a_word_is_carried_where_it_is_stored(self):
        # Bonjour's first o is at 1: a stored word at the second keeps its place, where finding it again wouldn't.
        source = {**base(), "words": [word(0, [4, 5], 1, 2)]}
        addition.rebuild_source(source, self.fr, self.d)
        self.assertEqual(self.add_gloss(source, self.fr), [0])

    def test_times_the_export_would_change_are_refused_before_anything_is_paid_for(self):
        for times in ((1.23456, 2), (1, 2.00001)):
            with self.subTest(times=times), self.assertRaisesRegex(ValueError, "times"):
                addition.rebuild_source({**base(), "words": [word(0, [0, 7], *times)]}, self.fr, self.d)

    def test_other_places_an_earlier_addition_found_a_word_are_not_paired_again(self):
        # A learnsub from before layers: its addition found "o" and "r" at other places, which split keeps after the
        # cue's words, for that translation to refer to.
        text = "Bonjour"
        tr = lambda *src, **more: {"kind": "gloss", "language": "en", "provenance": "generated", "cues": [[1000, 2000, "x"]],
                                   "texts": ["Hi"], "units": [{"start": 1, "end": 2, "src": list(src), "tr": [[0, [0, 2]]],
                                                               "influence": None}], **more}
        b, o, r = [0, [0, 1], 1, 1.2], [0, [4, 5], 1.2, 1.5], [0, [6, 7], 1.5, 2]
        source, _ = split({"format": "learnsub-timings", "version": 3, "lang": "fr",
                           "source": {"cues": [[1000, 2000, crc(text)]], "texts": [text]},
                           "translations": [tr(b, o, r), tr(b, [0, [1, 2], 1.2, 1.5], r, language="de")]})
        self.assertEqual([w["runs"] for w in source["words"]], [[0, 1], [4, 5], [6, 7], [1, 2]])
        addition.rebuild_source(source, self.fr, self.d)
        [cue] = json.loads((self.d / "src_aligned.json").read_text())["cues"]
        self.assertEqual([w["runs"] for w in cue["words"]], [[0, 1], [4, 5], [6, 7]])
        self.assertEqual(self.add_gloss(source, self.fr), [0, 1, 2])

    def test_a_source_without_its_text_is_refused(self):
        source = base()
        del source["texts"]
        with self.assertRaisesRegex(ValueError, "text"):
            addition.rebuild_source(source, self.fr, self.d)


class RunAdditionTest(unittest.TestCase):
    def run_job(self, key=KEY, target="de", stored=None, tamper=None, tr_subs=None, **more):
        self.glossed, self.scored, self.spent, events, uploaded = [], [], [], [], {}
        self.fetched = []

        def fetch(url, path, limit=None):
            self.fetched.append(url)
            if url == "signed-subtitles":
                path.write_text(tr_subs)
                return
            self.assertEqual(url, "signed-source")
            path.write_bytes(seal(stored or base(), KEY))

        async def generate(directory, lang, progress, target="en", spend=None):
            self.glossed.append(target)
            spend(0.01)
            (directory / "gloss.srt").write_text(SRT.format("Guten Tag"))
            return 0.01

        async def influences(directory, lang, tr=None, spend=None, max_questions=None):
            self.scored.append(tr.code)
            units = json.loads((directory / "units.json").read_text())
            if tamper:
                tamper(units)
            (directory / "units_merged.json").write_text(json.dumps(units))
            (directory / f"influence_jev_{influence.DEFAULT_MODE}.json").write_text(json.dumps(
                {str(u["id"]): [[0.9] * len(u["src_words"]) for _ in u["tr_words"]] for u in units}))

        def upload(url, *, content, **kwargs):
            uploaded[url] = unseal(content, KEY)
            return SimpleNamespace(status_code=200, raise_for_status=lambda: None)

        rep = SimpleNamespace(send=lambda *b, **kw: events.extend(b) or True, stage=lambda *a, **kw: None,
                              spend=lambda *a, **kw: self.spent.append(a), log=lambda *a: None,
                              upload_urls=lambda roles: {r: {"url": r, "key": f"stored/{r}"} for r in roles})
        job = {"job_id": "j", "lang": "fr", "key": key, "formatVersion": 4, "target": target, "base": "signed-source",
               **more, **({"inputs": {"tr_subs": "signed-subtitles"}} if tr_subs else {})}
        with patch.object(serve, "fetch", fetch), patch.object(gloss, "gloss_srt", generate), \
                patch.object(influence, "run_section", influences), patch("httpx.put", upload):
            serve.run(job, rep)
        return uploaded, events

    def test_builds_from_a_source_object_alone_and_pays_only_for_the_gloss(self):
        uploaded, events = self.run_job()
        self.assertEqual((self.glossed, self.scored), (["de"], ["de"]))
        self.assertEqual(set(uploaded), {"translation-0"})  # the stored source isn't uploaded again
        layer = uploaded["translation-0"]
        self.assertEqual((layer["format"], layer["kind"], layer["language"], layer["provenance"], layer["texts"]),
                         ("learnsub-translation", "gloss", "de", "generated", ["Guten Tag"]))
        self.assertEqual(layer["units"][0]["src"], list(range(len(base()["words"]))))
        done = next(e for e in events if e["type"] == "done")
        self.assertEqual(done, {
            "type": "done", "formatVersion": 4,
            "translations": [{"key": "stored/translation-0", "kind": "gloss", "language": "de", "provenance": "generated",
                              "engine": {"gloss": f"{gloss.MODEL} {serve.ENGINES['gloss']}", "pair": serve.ENGINES["pair"],
                                         "influence": serve.ENGINES["influence"]},
                              "cues": 1, "units": 1}]})

    def test_supplied_subtitles_are_only_paired_and_scored_and_publish_as_provided(self):
        uploaded, events = self.run_job(tr_subs=full_track(), trChars=9)
        self.assertEqual((self.glossed, self.scored), ([], ["de"]))
        self.assertEqual(set(uploaded), {"translation-0"})
        layer = uploaded["translation-0"]
        self.assertEqual((layer["format"], layer["kind"], layer["language"], layer["provenance"], layer["texts"]),
                         ("learnsub-translation", "subtitles", "de", "provided", ["Guten Tag"]))
        self.assertEqual(layer["units"][0]["src"], list(range(len(base()["words"]))))
        done = next(e for e in events if e["type"] == "done")
        self.assertEqual(done["translations"], [{
            "key": "stored/translation-0", "kind": "subtitles", "language": "de", "provenance": "provided",
            "engine": {"pair": serve.ENGINES["pair"], "influence": serve.ENGINES["influence"]}, "cues": 1, "units": 1}])
        self.assertNotIn("generated", [e["type"] for e in events])  # nothing of its text is ours

    def test_supplied_subtitles_assemble_with_their_source_as_the_shared_fixture_does(self):
        # layers.spec.ts assembles this fixture with assembleTimings.
        uploaded, _ = self.run_job(tr_subs=full_track(), trChars=9)
        shared = json.loads((RENDER / "layers-added-subtitles.json").read_text())
        self.assertEqual({"source": base(), "translation": uploaded["translation-0"]}, shared)

    def test_a_wrong_key_fails_before_anything_is_paid_for_with_supplied_subtitles_too(self):
        with self.assertRaisesRegex(ValueError, "key"):
            self.run_job(key="34" * 32, tr_subs=full_track(), trChars=9)
        self.assertEqual((self.scored, self.spent, self.fetched), ([], [], ["signed-source"]))

    def test_supplied_subtitles_with_more_dialogue_than_claimed_fail_before_anything_is_paid_for(self):
        with self.assertRaisesRegex(ValueError, "translation subtitles have"):
            self.run_job(tr_subs=SRT.format("x" * 300), trChars=9)
        self.assertEqual((self.scored, self.spent), ([], []))

    def test_supplied_subtitles_with_no_dialogue_fail_before_anything_is_paid_for(self):
        with self.assertRaisesRegex(serve.Refused, "no dialogue") as caught:
            self.run_job(tr_subs=SIGNS, trChars=9)
        self.assertEqual(caught.exception.code, "noDialogue")
        self.assertEqual((self.scored, self.spent), ([], []))

    def test_supplied_subtitles_covering_too_little_of_the_source_fail_before_anything_is_paid_for(self):
        late = "1\n01:00:00,000 --> 01:00:01,000\nGuten Tag\n"
        with self.assertRaisesRegex(serve.Refused, "cover") as caught:
            self.run_job(tr_subs=late, trChars=9)
        self.assertEqual(caught.exception.code, "subsCoverage")
        self.assertEqual((self.scored, self.spent), ([], []))

    def test_a_count_that_is_no_count_is_refused(self):
        with self.assertRaisesRegex(ValueError, "trChars"):
            self.run_job(tr_subs=full_track(), trChars="many")

    def test_a_wrong_key_fails_before_anything_is_paid_for(self):
        with self.assertRaisesRegex(serve.Refused, "key") as caught:
            self.run_job(key="34" * 32)
        self.assertEqual(caught.exception.code, "keyMismatch")
        self.assertEqual((self.glossed, self.spent), ([], []))

    def test_a_free_gloss_on_a_source_past_the_free_dialogue_fails_before_anything_is_paid_for(self):
        with patch.object(serve, "FREE_MAX_CHARS", 3), self.assertRaisesRegex(serve.Refused, "free job") as caught:
            self.run_job(free=True)
        self.assertEqual(caught.exception.code, "freeLimit")
        self.assertEqual((self.glossed, self.spent), ([], []))
        with patch.object(serve, "FREE_MAX_CHARS", 3):
            self.run_job()  # a paid one goes by its size

    def test_a_source_in_another_spoken_language_is_refused(self):
        with self.assertRaisesRegex(ValueError, "spoken"):
            self.run_job(stored={**base(), "lang": "de"})
        self.assertEqual(self.glossed, [])

    def test_what_is_not_a_source_layer_is_refused(self):
        with self.assertRaisesRegex(ValueError, "source"):
            self.run_job(stored={**base(), "format": "learnsub-translation"})
        self.assertEqual(self.glossed, [])

    def test_only_format_4_adds(self):
        with patch.object(serve, "fetch", lambda *a: self.fail("fetched")), self.assertRaisesRegex(ValueError, "version"):
            serve.run({"job_id": "j", "lang": "fr", "key": KEY, "formatVersion": 3, "target": "de", "base": "x"},
                      SimpleNamespace())

    def test_a_word_the_source_does_not_have_publishes_nothing(self):
        def another_time(units):
            units[0]["src_words"][0]["start"] += 0.5
        with self.assertRaisesRegex(ValueError, "word in cue 0"):
            self.run_job(tamper=another_time)
        self.assertEqual(self.scored, ["de"])


if __name__ == "__main__":
    unittest.main()
