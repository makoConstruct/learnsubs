"""Adding a translation to a sealed learnsub: the timed source is rebuilt from the file, and only the new gloss is
paid for (serve.run_addition)."""
import asyncio
import copy
import json
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

from learnsubs import addition, gloss, influence, langs, serve
from learnsubs.pair import pair_section
from learnsubs.sealed import seal, unseal
from learnsubs.timings import export

FIXTURES = Path(__file__).parent / "fixtures"
SRT = "1\n00:00:01,000 --> 00:00:02,000\n{}\n"
KEY = "12" * 32


def base():
    return json.loads((FIXTURES / "learnsub-v3.json").read_text())


class RebuildSourceTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.d = Path(self.tmp.name)
        self.fr = langs.get("fr")

    def test_a_gloss_paired_with_the_rebuilt_source_exports_the_stored_source(self):
        timings = base()
        addition.rebuild_source(timings, self.fr, self.d)
        (self.d / "tr.srt").write_text(SRT.format("Guten Tag"))
        units = pair_section(self.d, self.fr, tr=langs.translation("de"))
        infl = {str(u["id"]): [[0.5] * len(u["src_words"]) for _ in u["tr_words"]] for u in units}
        out, misses = export(self.d, self.fr, units, infl, with_text=True, kind="gloss", language="de")
        self.assertEqual(misses, [])
        self.assertEqual(out["source"], timings["source"])
        self.assertEqual(out["translations"][0]["units"][0]["src"], timings["translations"][0]["units"][0]["src"])

    def test_cue_spans_cover_their_words_and_readings_carry_over(self):
        timings = base()
        timings["translations"][0]["units"][0]["src"] = [[0, [0, 7], 0.6, 2.4]]
        timings["translations"][0]["units"][0]["read"] = [["bon·jour", "bonjour"]]
        addition.rebuild_source(timings, self.fr, self.d)
        [cue] = json.loads((self.d / "src_aligned.json").read_text())["cues"]
        self.assertEqual((cue["start"], cue["end"], cue["offset"]), (0.6, 2.4, 0))
        self.assertEqual([(w["surface"], w["core"], w["kana"], w["romaji"]) for w in cue["words"]],
                         [("Bonjour", "Bonjour", "bon·jour", "bonjour")])

    def test_a_symbol_the_tokenizer_reads_as_a_word_keeps_it_as_its_core(self):
        # MeCab makes ％ in ５０％ a word of its own (read パーセント); stripping punctuation would leave it no core,
        # and Jev would be asked about the Japanese word 「」.
        from learnsubs.timings import crc
        text = "５０％の確率だ"
        timings = {"source": {"cues": [[1000, 2000, crc(text)]], "texts": [text]}, "translations": [{"units": [{
            "src": [[0, [0, 2], 1.0, 1.2], [0, [2, 3], 1.2, 1.4], [0, [3, 4], 1.4, 1.5], [0, [4, 7], 1.5, 2.0]]}]}]}
        addition.rebuild_source(timings, langs.get("ja"), self.d)
        [cue] = json.loads((self.d / "src_aligned.json").read_text())["cues"]
        self.assertEqual([w["core"] for w in cue["words"]], ["５０", "％", "の", "確率だ"])

    def test_a_source_the_rebuild_cannot_reproduce_is_refused(self):
        timings = base()
        timings["source"]["cues"][0][2] = "00000000"  # not the crc of its text
        with self.assertRaisesRegex(ValueError, "source"):
            addition.rebuild_source(timings, self.fr, self.d)

    def test_a_learnsub_without_its_text_is_refused(self):
        timings = base()
        del timings["source"]["texts"]
        with self.assertRaisesRegex(ValueError, "text"):
            addition.rebuild_source(timings, self.fr, self.d)


class AppendTest(unittest.TestCase):
    def exported(self, language="de", source=None):
        t = base()
        new = copy.deepcopy(t["translations"][1])
        new["language"] = language
        return {**t, "source": source or t["source"], "translations": [new]}

    def test_the_new_gloss_comes_last(self):
        out = addition.append(base(), self.exported())
        self.assertEqual([(t["kind"], t["language"]) for t in out["translations"]],
                         [("subtitles", "en"), ("gloss", "en"), ("gloss", "de")])
        self.assertEqual(out["audioTrack"], 7)

    def test_a_language_it_already_has_is_refused(self):
        with self.assertRaisesRegex(ValueError, "already"):
            addition.append(base(), self.exported("en"))

    def test_another_source_is_refused(self):
        with self.assertRaisesRegex(ValueError, "source"):
            addition.append(base(), self.exported(source={"cues": [[0, 1, "00000000"]], "texts": ["x"]}))


class RunAdditionTest(unittest.TestCase):
    def run_job(self, key=KEY, target="de", stored=None):
        self.glossed, self.scored, events, uploaded = [], [], [], []

        def fetch(url, path):
            path.write_bytes(seal(stored or base(), KEY))

        async def generate(directory, lang, progress, target="en", spend=None):
            self.glossed.append(target)
            spend(0.01)
            (directory / "gloss.srt").write_text(SRT.format("Guten Tag"))
            return 0.01

        async def influences(directory, lang, tr=None, spend=None):
            self.scored.append(tr.code)
            units = json.loads((directory / "units.json").read_text())
            (directory / "units_merged.json").write_text(json.dumps(units))
            (directory / f"influence_jev_{influence.DEFAULT_MODE}.json").write_text(json.dumps(
                {str(u["id"]): [[0.9] * len(u["src_words"]) for _ in u["tr_words"]] for u in units}))

        def upload(url, *, content, **kwargs):
            uploaded.append(unseal(content, KEY))
            return SimpleNamespace(raise_for_status=lambda: None)

        rep = SimpleNamespace(send=lambda *b, **kw: events.extend(b) or True, stage=lambda *a, **kw: None,
                              spend=lambda *a, **kw: None, log=lambda *a: None,
                              upload_urls=lambda roles: {"learnsub": {"url": "offline", "key": "out"}})
        job = {"job_id": "j", "lang": "fr", "key": key, "formatVersion": 3, "target": target, "base": "signed"}
        with patch.object(serve, "fetch", fetch), patch.object(gloss, "gloss_srt", generate), \
                patch.object(influence, "run_section", influences), patch("httpx.put", upload):
            serve.run(job, rep)
        return uploaded, events

    def test_adds_a_gloss_and_pays_only_for_it(self):
        uploaded, events = self.run_job()
        self.assertEqual((self.glossed, self.scored), (["de"], ["de"]))
        [out] = uploaded
        self.assertEqual([(t["kind"], t["language"]) for t in out["translations"]],
                         [("subtitles", "en"), ("gloss", "en"), ("gloss", "de")])
        self.assertEqual(out["translations"][2]["texts"], ["Guten Tag"])
        self.assertEqual(out["source"], base()["source"])
        done = next(e for e in events if e["type"] == "done")
        self.assertEqual(done["formatVersion"], 3)
        self.assertEqual(done["entry"]["translations"][-1], {"kind": "gloss", "language": "de", "cues": 1})

    def test_a_wrong_key_fails_before_anything_is_paid_for(self):
        with self.assertRaises(ValueError):
            self.run_job(key="34" * 32)
        self.assertEqual(self.glossed, [])

    def test_a_gloss_it_already_has_fails_before_anything_is_paid_for(self):
        with self.assertRaisesRegex(ValueError, "already"):
            self.run_job(target="en")
        self.assertEqual(self.glossed, [])

    def test_a_learnsub_in_another_spoken_language_is_refused(self):
        with self.assertRaisesRegex(ValueError, "spoken"):
            self.run_job(stored={**base(), "lang": "de"})


if __name__ == "__main__":
    unittest.main()
