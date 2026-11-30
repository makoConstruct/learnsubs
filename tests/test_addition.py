"""Adding a translation to a source layer: the timed source is rebuilt from it, it stays as it is, and only the new
translation is paid for (job.add_translations, in a job of kind "gloss" or "subtitles")."""
import json
import re
import tempfile
import unittest
from dataclasses import asdict
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

import numpy as np
import pysubs2

from learnsubs import addition, gloss, idiom, influence, ingest, job, langs, report, serve, wordgloss
from learnsubs.layers import source_layer, translation_layer
from learnsubs.pair import pair_section
from learnsubs.sealed import seal, unseal
from learnsubs.text import Word, load_cues
from learnsubs.timings import crc, export, rebuild

RENDER = Path(__file__).parent.parent / "web" / "src" / "lib" / "render" / "fixtures"
SRT = "1\n00:00:01,000 --> 00:00:02,000\n{}\n"
KEY = "12" * 32


def stored(lang, texts, words, shifts=None):
    """A stored source of these lines, a second each from 0:01, with these words."""
    return {"format": "learnsub-source", "version": 5, "lang": lang,
            "cues": [[1000 * (i + 1), 1000 * (i + 2), crc(text)] for i, text in enumerate(texts)],
            "shifts": shifts or [0] * len(texts), "texts": texts, "words": words}


def base():
    return stored("fr", ["Bonjour"], [word(0, [0, 7], 1, 2)])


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
        self.assertEqual(ingest.subtitle_overlap(self.SOURCE, self.SOURCE), 1)
        self.assertEqual(ingest.subtitle_overlap([(0, 20000)], self.SOURCE), 1)
        self.assertEqual(ingest.subtitle_overlap([(2000, 5000)], self.SOURCE), 0.5)
        self.assertAlmostEqual(ingest.subtitle_overlap([(3000, 4000), (3500, 4500)], self.SOURCE), 1.5 / 6)
        self.assertEqual(ingest.subtitle_overlap([(5000, 7000), (11000, 12000)], self.SOURCE), 0)
        self.assertEqual(ingest.subtitle_overlap([], self.SOURCE), 0)
        self.assertEqual(ingest.subtitle_overlap(self.SOURCE, []), 0)

    def test_overlapping_source_cues_count_once_in_any_order(self):
        self.assertEqual(ingest.subtitle_overlap([(0, 3000)], [(2000, 4000), (0, 3000)]), 0.75)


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
        self.assertEqual(translation_layer(source, out, asked=None)["units"][0]["src"],
                         list(range(len(source["words"]))))

    def test_a_real_film_can_have_a_gloss_added(self):
        # The site's fixture, whose shifts are 0, as a transcript's are.
        source, ja = json.loads((RENDER / "B_kaworu.layers.json").read_text())["source"], langs.get("ja")
        addition.rebuild_source(source, ja, self.d)
        (self.d / "tr.srt").write_text((RENDER / "B_kaworu.en.srt").read_text())
        units = pair_section(self.d, ja)
        out, _ = export(self.d, ja, units, {}, with_text=True, kind="gloss", language="de")
        used = {i for unit in translation_layer(source, out, asked=None)["units"] for i in unit["src"]}
        self.assertEqual(used, {i for i, w in enumerate(source["words"]) if w["runs"]})

    def test_a_line_is_at_its_own_time_plus_its_shift_not_widened_to_its_words_and_readings_carry_over(self):
        # The word starts 0.2 s before its line, moved, and ends 0.6 s after it.
        source = {**base(), "shifts": [-0.2], "words": [word(0, [0, 7], 0.6, 2.4, read=["bon·jour", "bonjour"])]}
        addition.rebuild_source(source, self.fr, self.d)
        [cue] = json.loads((self.d / "src_aligned.json").read_text())["cues"]
        self.assertEqual((cue["start"], cue["end"], cue["offset"]), (0.8, 1.8, -0.2))
        self.assertEqual([(w["surface"], w["core"], w["above"], w["below"], w["start"], w["end"]) for w in cue["words"]],
                         [("Bonjour", "Bonjour", "bon·jour", "bonjour", 0.6, 2.4)])
        self.assertEqual([(c.start, c.end) for c in load_cues(self.d / "src.srt", self.fr.clean)], [(1000, 2000)])

    def test_rebuilding_an_aligned_source_gives_back_what_alignment_wrote(self):
        # Lines found 0.2 s late and 1.5 s early; the first one's last word ends 0.4 s after its line does (the
        # aligner's padding), and the second has a core that isn't its text without punctuation.
        ja = langs.get("ja")
        aligned_word = lambda surface, core, start, end, **read: asdict(Word(surface, core, "", "", "", start=start, end=end, **read))
        aligned = {"lang": "ja", "cues": [
            {"start": 1.2, "end": 2.2, "offset": 0.2, "text": "猫です", "words": [
                aligned_word("猫", "猫", 1.2, 1.7, above="ねこ", below="neko"), aligned_word("です", "です", 1.7, 2.6)]},
            {"start": 2.5, "end": 3.5, "offset": -1.5, "text": "確率は５０％、", "words": [
                aligned_word("確率は", "確率は", 2.5, 3.0, above="かくりつは"), aligned_word("５０％、", "５０％", 3.0, 3.5)]}]}
        with tempfile.TemporaryDirectory() as tmp:
            (Path(tmp) / "src.srt").write_text("1\n00:00:01,000 --> 00:00:02,000\n猫です\n\n"
                                               "2\n00:00:04,000 --> 00:00:05,000\n確率は５０％、\n")
            source = source_layer(Path(tmp), ja, aligned)
        self.assertEqual((source["shifts"], [w.get("core") for w in source["words"]]), ([0.2, -1.5], [None, None, None, "５０％"]))
        addition.rebuild_source(json.loads(json.dumps(source)), ja, self.d)
        rebuilt = json.loads((self.d / "src_aligned.json").read_text())
        for key in ("start", "end", "offset", "text"):
            self.assertEqual([c[key] for c in rebuilt["cues"]], [c[key] for c in aligned["cues"]])
        for key in ("surface", "core", "start", "end", "above", "below"):
            self.assertEqual([[w[key] for w in c["words"]] for c in rebuilt["cues"]],
                             [[w[key] for w in c["words"]] for c in aligned["cues"]])
        self.assertEqual([(c.start, c.end) for c in load_cues(self.d / "src.srt", ja.clean)], [(1000, 2000), (4000, 5000)])

    def test_a_format_4_source_is_refused(self):
        for version in ({"version": 4}, {"version": 6}, {}):
            source = {**{k: v for k, v in base().items() if k != "version"}, **version}
            with self.subTest(**version), self.assertRaisesRegex(ValueError, "format 5"):
                addition.rebuild_source(source, self.fr, self.d)
            self.assertEqual(list(self.d.iterdir()), [])

    def test_a_source_without_a_shift_for_each_line_is_refused(self):
        for shifts in ([], [0, 0]):
            with self.subTest(shifts=shifts), self.assertRaisesRegex(ValueError, "shift"):
                addition.rebuild_source({**base(), "shifts": shifts}, self.fr, self.d)

    def test_words_with_readings_export_as_the_stored_words(self):
        source = {**base(), "words": [word(0, [0, 3], 1, 1.4, read=["bon", "bon"]), word(0, [3, 7], 1.4, 2)]}
        addition.rebuild_source(source, self.fr, self.d)
        (self.d / "tr.srt").write_text(SRT.format("Guten Tag"))
        units = pair_section(self.d, self.fr, tr=langs.translation("de"))
        out, _ = export(self.d, self.fr, units, {}, with_text=True, kind="gloss", language="de")
        layer = translation_layer(source, out, asked=None)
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
        source = stored("ja", ["５０％の確率だ"], [
            word(0, [0, 2], 1.0, 1.2), word(0, [2, 3], 1.2, 1.4), word(0, [3, 4], 1.4, 1.5), word(0, [4, 7], 1.5, 2.0)])
        addition.rebuild_source(source, langs.get("ja"), self.d)
        [cue] = json.loads((self.d / "src_aligned.json").read_text())["cues"]
        self.assertEqual([w["core"] for w in cue["words"]], ["５０", "％", "の", "確率だ"])

    def test_a_stored_core_is_the_words_core(self):
        source = stored("ja", ["確率は５０％、"], [word(0, [0, 3], 1.0, 1.5), word(0, [3, 7], 1.5, 2.0, core="５０％")])
        addition.rebuild_source(source, langs.get("ja"), self.d)
        [cue] = json.loads((self.d / "src_aligned.json").read_text())["cues"]
        self.assertEqual([(w["surface"], w["core"]) for w in cue["words"]], [("確率は", "確率は"), ("５０％、", "５０％")])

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
        return [i for unit in translation_layer(source, out, asked=None)["units"] for i in unit["src"]]

    def made(self, lang, lines):
        """The source layer a job would store for these cues, with the real tokenizer and evenly spread word times, the
        words it couldn't find in their line, and the aligned lines it was made from."""
        with tempfile.TemporaryDirectory() as tmp:
            d = Path(tmp)
            subs = pysubs2.SSAFile()
            for i, text in enumerate(lines):
                subs.append(pysubs2.SSAEvent(start=1000 + i * 3000, end=3000 + i * 3000, text=text.replace("\n", "\\N")))
            subs.save(str(d / "src.srt"), format_="srt")
            cues = []
            for c in load_cues(d / "src.srt", lang.clean):
                ws = lang.tokenize(c.text)
                step = (c.end - c.start) / 1000 / max(1, len(ws))
                for k, w in enumerate(ws):
                    w.start, w.end = round(c.start / 1000 + k * step, 3), round(c.start / 1000 + (k + 1) * step, 3)
                cues.append({"start": c.start / 1000, "end": c.end / 1000, "offset": 0, "text": c.text,
                             "words": [asdict(w) for w in ws]})
            source = source_layer(d, lang, {"lang": lang.code, "cues": cues})
        surfaces = [w["surface"] for c in cues for w in c["words"]]
        return source, [surface for surface, w in zip(surfaces, source["words"], strict=True) if not w["runs"]], cues

    def test_every_word_comes_back_with_the_core_its_tokenizer_gave_it(self):
        # What Jev is asked about. The layer stores the one core here that the word's text doesn't give: MeCab's ％,
        # with the comma after it.
        cases = {"ja": ["確率は５０％、高い", "５０％の確率だ", "「はい」と言った", "何？\u3000お前", "3.5秒…"],
                 "fr": ["Tu vas\u00a0? avec moi", "- Oui... - Non !", "C'est 50 % sûr"],
                 "en": ["rock 'n' roll", "#1 fan", "50% sure"], "zh": ["你好，世界！", "百分之50%的"]}
        kept = []
        for code, lines in cases.items():
            with self.subTest(code=code), tempfile.TemporaryDirectory() as tmp:
                lang = langs.get(code)
                source, misses, aligned = self.made(lang, lines)
                self.assertEqual(misses, [])
                kept += [w["core"] for w in source["words"] if "core" in w]
                addition.rebuild_source(source, lang, Path(tmp))
                rebuilt = json.loads((Path(tmp) / "src_aligned.json").read_text())["cues"]
                self.assertEqual([[w["core"] for w in c["words"]] for c in rebuilt],
                                 [[w["core"] for w in c["words"]] for c in aligned])
        self.assertEqual(kept, ["％"])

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
                    source, misses, _ = self.made(lang, [text])
                    self.assertEqual([m for m in misses if re.search(r"[\u00a0\u3000]", m)], [])  # they are found now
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
        # A learnsub from before layers: its addition found "o" at another place, which its source keeps after the
        # line's words, for that translation to refer to.
        source = stored("fr", ["Bonjour"], [word(0, [0, 1], 1, 1.2), word(0, [4, 5], 1.2, 1.5), word(0, [6, 7], 1.5, 2),
                                            word(0, [1, 2], 1.2, 1.5)])
        addition.rebuild_source(source, self.fr, self.d)
        [cue] = json.loads((self.d / "src_aligned.json").read_text())["cues"]
        self.assertEqual([w["runs"] for w in cue["words"]], [[0, 1], [4, 5], [6, 7]])
        self.assertEqual(self.add_gloss(source, self.fr), [0, 1, 2])

    def test_a_source_without_its_text_is_refused(self):
        source = base()
        del source["texts"]
        with self.assertRaisesRegex(ValueError, "text"):
            addition.rebuild_source(source, self.fr, self.d)

    def test_a_cantonese_layer_made_before_a_film_s_own_words_comes_back_as_it_was_stored(self):
        """A Cantonese source layer made by plan 4a's code (the first 8 lines of its Last Dance replay, cut by
        work/chinese-varieties-4b/task6/cut_fixture.py) is reopened from its stored words, their runs and their
        readings, never split again: with the tokenizer, its splitting and the film's own words (yue.knowing) all
        made to raise, its lines and every word come back exactly. This held before plan 4b too: it pins that nothing
        4b changes reaches a stored layer. The lines: 好聽啲嘅就食食方飯， "to put it nicely, we eat 'food from all
        quarters'," / 唔好聽啲嘅就發死人財。 "to put it badly, we profit from the dead." / 我哋要人尊重啊， "we want
        people's respect," / 首先都要尊重自己先得㗎， "but first we have to respect ourselves," / 係咪？係，係咪啊？知道。
        "Right? Yes, right? Understood." / 係咪啊？係。 "Right? Yes." / 係咪啊？知道。 "Right? Understood." /
        咩事咁火啊？ "What are you so angry about?" (食食方飯 is Qwen's hearing of 食四方飯)"""
        from learnsubs.langs import yue
        source = json.loads((Path(__file__).parent / "fixtures" / "yue_layer_4a.json").read_text(encoding="utf-8"))
        lang = langs.in_script(langs.get("yue"), "Hant")  # made first: a Lang made under the patches would keep them
        raise_ = lambda *a, **k: self.fail("split again")
        with patch.object(yue, "tokenize", raise_), patch.object(yue, "_words", raise_), \
                patch.object(yue, "knowing", raise_), patch.object(yue, "_knowing", raise_):
            for split in (lambda: lang.tokenize("好聽"), lambda: lang.knowing({}, {})("好聽")):
                with self.assertRaises(AssertionError):  # the patches reach the Lang it is given
                    split()
            addition.rebuild_source(source, lang, self.d)
        cues = json.loads((self.d / "src_aligned.json").read_text(encoding="utf-8"))["cues"]
        self.assertEqual([line["text"] for line in cues], source["texts"])
        self.assertEqual(len(cues), 8)
        got = [(k, w["surface"], w["start"], w["end"], w["above"])
               for k, line in enumerate(cues) for w in line["words"]]
        self.assertEqual(got, [(w["cue"], rebuild(source["texts"][w["cue"]], w["runs"]), w["start"], w["end"],
                                w["read"][0]) for w in source["words"]])
        self.assertEqual(len(got), 47)
        self.assertEqual(got[:3], [(0, "好聽", 0.68, 1.041, "hou2 teng1"), (0, "啲", 1.041, 1.201, "di1"),
                                   (0, "嘅", 1.201, 1.361, "ge3")])  # "nice-sounding", a plural particle, "'s"


class AddedTranslationTest(unittest.TestCase):
    def run_job(self, key=KEY, target="de", stored=None, tamper=None, tr_subs=None, scoring=None,
                published=None, groups=None, glosses=None, glossing=None, **more):
        """A job of kind "gloss", or "subtitles" with tr_subs, on base() or `stored`: the layers it uploaded, by role, and
        its events. tamper: what is done to the units before they are scored; scoring: the exception scoring raises;
        groups: each unit's groups, which scoring writes beside the matrices (default: no groups file);
        glosses: the gloss of every spoken word of each unit, which the influence stage's word glosses give
        (wordgloss.gloss_units, which answers here; default: none); glossing: what stands for gloss_units instead
        (wordgloss.gloss_units itself, to run it); self.glossing: the units, spoken language and translation's language
        it was given;
        published: what the callback says the job has published (default: nothing), self.asked the times it was asked.
        self.uploaded and self.events are there also when the job fails."""
        self.glossed, self.scored, self.spent, events, uploaded = [], [], [], [], {}
        self.fetched, self.logs, self.events, self.uploaded, self.stages = [], [], events, uploaded, []
        self.tracebacks = []  # the exceptions whose traceback went to the container's log
        self.asked, self.glossing = 0, []

        def asked():
            self.asked += 1
            return published or {"source": None, "translations": []}

        def fetch(url, path, limit=None):
            self.fetched.append(url)
            if url == "signed-subtitles":
                path.write_text(tr_subs)
                return
            self.assertEqual(url, "signed-source")
            path.write_bytes(seal(stored or base(), KEY))

        async def generate(directory, lang, progress, target="en", spend=None, region=None, vocabulary=None, spelt_in=None):
            self.glossed.append(target)
            spend(0.01)
            (directory / "gloss.srt").write_text(SRT.format("Guten Tag"))
            return 0.01

        async def influences(directory, lang, tr=None, spend=None, max_questions=None, progress=None):
            self.scored.append(tr.code)
            if scoring:
                raise scoring
            units = json.loads((directory / "units.json").read_text())
            if tamper:
                tamper(units)
            (directory / "units_merged.json").write_text(json.dumps(units))
            (directory / f"influence_jev_{influence.DEFAULT_MODE}.json").write_text(json.dumps(
                {str(u["id"]): [[0.9] * len(u["src_words"]) for _ in u["tr_words"]] for u in units}))
            if groups is not None:
                (directory / f"groups_jev_{influence.DEFAULT_MODE}.json").write_text(json.dumps(
                    {str(u["id"]): groups for u in units}))

        async def gloss_units(units, lang, tr, spend=lambda usd: None, directory=None):
            self.glossing.append((units, lang.code, tr.code))
            made = {str(u["id"]): [glosses] * len(u["src_words"]) for u in units} if glosses is not None else {}
            return made, 0.0, 0

        def upload(url, *, content, **kwargs):
            uploaded[url] = unseal(content, KEY)
            return SimpleNamespace(status_code=200, raise_for_status=lambda: None)

        rep = SimpleNamespace(send=lambda *b, **kw: events.extend(b) or True,
                              stage=lambda id, state="active", **counts: self.stages.append((id, state)),
                              spend=lambda *a, **kw: self.spent.append(a), log=lambda *a: self.logs.append(a),
                              # as a site that signs no debug artefact (tests/test_artefact.py has one that does)
                              upload_urls=lambda roles: {r: {"url": r, "key": f"stored/{r}"} for r in roles if r != "debug"},
                              published=asked)
        the_job = {"job_id": "j", "lang": "fr", "key": key, "formatVersion": 5, "target": target, "base": "signed-source",
                   "kind": "gloss"}
        if tr_subs:  # as Convex sends them: the subtitles' language, trLanguage, is the job's target
            the_job |= {"kind": "subtitles", "trLanguage": target, "inputs": {"tr_subs": "signed-subtitles"}}
        the_job = {k: v for k, v in (the_job | more).items() if v is not None}  # None: the job doesn't say it
        with patch.object(job, "fetch", fetch), patch.object(gloss, "gloss_srt", generate), \
                patch.object(influence, "run_section", influences), patch("httpx.put", upload), \
                patch.object(wordgloss, "gloss_units", glossing or gloss_units), \
                patch.object(idiom, "run", AsyncMock(return_value={})), \
                patch.object(job.traceback, "print_exception", lambda e, *args, **kwargs: self.tracebacks.append(e)):
            job.run(the_job, rep)
        return uploaded, events

    def reported(self, *types):
        return [e for e in self.events if e["type"] in types]

    def test_builds_from_a_source_object_alone_and_pays_only_for_the_gloss(self):
        uploaded, events = self.run_job()
        self.assertEqual(self.asked, 1)  # whether a run before this one published it
        self.assertEqual((self.glossed, self.scored), (["de"], ["de"]))
        self.assertEqual(set(uploaded), {"gloss"})  # the stored source isn't uploaded again
        layer = uploaded["gloss"]
        self.assertEqual((layer["format"], layer["version"], layer["kind"], layer["language"], layer["texts"]),
                         ("learnsub-translation", 5, "gloss", "de", ["Guten Tag"]))
        self.assertNotIn("provenance", layer)
        self.assertEqual(layer["units"][0]["src"], list(range(len(base()["words"]))))
        self.assertEqual(events, [
            {"type": "generated", "sides": ["gloss"]},
            {"type": "translation", "key": "stored/gloss", "kind": "gloss", "language": "de",
             "engine": {"gloss": f"{gloss.MODEL} {serve.ENGINES['gloss']}",
                        "idioms": f"jev {gloss.MODEL} {serve.ENGINES['idioms']}", "pair": serve.ENGINES["pair"],
                        "influence": serve.ENGINES["influence"], "glosses": f"{gloss.MODEL} {serve.ENGINES['glosses']}"},
             "cues": 1, "units": 1},
            {"type": "done"}])

    def test_supplied_subtitles_are_only_paired_and_scored_and_publish_as_subtitles(self):
        uploaded, events = self.run_job(tr_subs=full_track(), trChars=9)
        self.assertEqual((self.glossed, self.scored), ([], ["de"]))
        self.assertEqual(set(uploaded), {"subtitles"})
        layer = uploaded["subtitles"]
        self.assertEqual((layer["format"], layer["version"], layer["kind"], layer["language"], layer["texts"]),
                         ("learnsub-translation", 5, "subtitles", "de", ["Guten Tag"]))
        self.assertNotIn("provenance", layer)
        self.assertEqual(layer["units"][0]["src"], list(range(len(base()["words"]))))
        self.assertEqual(events, [  # no `generated`: nothing of its text is ours
            {"type": "translation", "key": "stored/subtitles", "kind": "subtitles", "language": "de",
             "engine": {"pair": serve.ENGINES["pair"], "influence": serve.ENGINES["influence"], "glosses": f"{gloss.MODEL} {serve.ENGINES['glosses']}"}, "cues": 1, "units": 1},
            {"type": "done"}])

    def test_a_unit_has_the_groups_scoring_wrote_and_none_when_it_wrote_none(self):
        uploaded, _ = self.run_job(groups=[[[0], [0, 1]]])
        self.assertEqual(uploaded["gloss"]["units"][0]["groups"], [[[0], [0, 1]]])
        uploaded, _ = self.run_job()
        self.assertNotIn("groups", uploaded["gloss"]["units"][0])

    def test_a_unit_has_the_glosses_made_for_it_and_none_without(self):
        uploaded, _ = self.run_job(glosses="Hallo")
        self.assertEqual(uploaded["gloss"]["units"][0]["glosses"], ["Hallo"] * len(base()["words"]))
        [(units, spoken, target)] = self.glossing  # the merged units, once scored
        self.assertEqual(([u["src_text"] for u in units], spoken, target), (["Bonjour"], "fr", "de"))
        uploaded, _ = self.run_job()
        self.assertNotIn("glosses", uploaded["gloss"]["units"][0])

    def test_word_glosses_are_paid_for_as_influence_and_a_line_without_them_is_a_warning(self):
        async def some(units, lang, tr, spend=lambda usd: None, directory=None):
            spend(0.003)
            return {}, 0.003, 1
        uploaded, events = self.run_job(glossing=some)
        self.assertEqual(self.spent, [("gloss", 0.01), ("influence", 0.003)])
        self.assertIn(("influence", "gloss (de): 1 of 1 lines without word glosses", "warn"), self.logs)
        self.assertNotIn("glosses", uploaded["gloss"]["units"][0])
        self.assertEqual([e["kind"] for e in events if e["type"] == "translation"], ["gloss"])

    def test_a_translation_is_published_without_glosses_when_every_request_fails(self):
        async def refuse(client, sem, body, what):
            raise RuntimeError(f"{what}: 400 refused")
        with patch.object(wordgloss, "post", refuse), \
                patch.object(wordgloss, "provider", return_value=("https://provider.invalid", "t")):
            uploaded, events = self.run_job(glossing=wordgloss.gloss_units)
        self.assertNotIn("glosses", uploaded["gloss"]["units"][0])
        self.assertEqual([e["kind"] for e in events if e["type"] == "translation"], ["gloss"])
        self.assertEqual(events[-1], {"type": "done"})
        self.assertIn(("influence", "gloss (de): 1 of 1 lines without word glosses", "warn"), self.logs)

    def test_chinese_subtitles_word_glosses_are_asked_for_in_the_script_their_lines_are_in_and_stored_as_they_came(self):
        # A made-up line, "this country's economy grew fast and learning languages makes us clever, cars and phones
        # are everywhere": 23 characters only traditional writes. Its word gloss 后 "queen" is a traditional
        # character too, which s2tw would make 後 "after". The same line simplified is asked for and stored as before.
        traditional = "這個國家的經濟發展得很快，學習語言讓我們變得聰明，車輛與電話隨處可見"
        start, end, _ = base()["cues"][0]
        stamp = lambda ms: f"00:00:{ms // 1000:02},{ms % 1000:03}"
        asked = []

        async def glossing(units, lang, tr, spend=lambda usd: None, directory=None):
            asked.append(tr)
            return {str(u["id"]): ["后"] * len(u["src_words"]) for u in units}, 0.0, 0

        for line, script in ((traditional, "Hant"), (langs.han.to_hans(traditional), "Hans")):
            with self.subTest(script=script):
                asked.clear()
                uploaded, _ = self.run_job(tr_subs=f"1\n{stamp(start)} --> {stamp(end)}\n{line}\n", target="zh",
                                           glossing=glossing)
                [tr] = asked
                self.assertEqual(tr, langs.translation("zh", lines=[line]))
                self.assertEqual((tr.code, tr.region, tr.script), ("zh", None, script))
                layer = uploaded["subtitles"]
                self.assertEqual((layer["script"], layer["units"][0]["glosses"]), (script, ["后"]))

    def test_a_short_traditional_track_s_layer_is_in_the_script_its_glosses_were_asked_for_in(self):
        # Made-up lines, "does this country's economy make learning languages simple?" (14 characters only
        # traditional writes) and "there is no door here" (4), shown twice, overlapping: the track has 22, which
        # judges it traditional (han.JUDGED_ONLY 20); the layer's texts have the repeated line once (load_cues), 18,
        # which alone would leave it in Chinese's default, simplified, with traditional glosses under it.
        question, door = "這個國家的經濟發展讓學習語言變得簡單嗎", "這裡沒有門"
        track = (f"1\n00:00:01,000 --> 00:00:01,600\n{question}\n\n2\n00:00:01,500 --> 00:00:01,800\n{door}\n\n"
                 f"3\n00:00:01,700 --> 00:00:02,000\n{door}\n")
        self.assertEqual(langs.han.script_of([question, door, door], "Hans"), "Hant")
        self.assertEqual(langs.han.script_of([question, door], "Hans"), "Hans")
        asked = []

        async def glossing(units, lang, tr, spend=lambda usd: None, directory=None):
            asked.append(tr.script)
            return {str(u["id"]): ["后"] * len(u["src_words"]) for u in units}, 0.0, 0

        uploaded, _ = self.run_job(tr_subs=track, target="zh", glossing=glossing)
        layer = uploaded["subtitles"]
        self.assertEqual(len(layer["texts"]), 2)  # the repeated line once
        self.assertEqual((asked, layer["script"], layer["units"][0]["glosses"]), (["Hant"], "Hant", ["后"]))

    def test_the_trace_counts_the_units_word_glosses_were_asked_for_and_none_for_a_translation_not_glossed(self):
        for trLanguage, units, words in (("de", 1, len(base()["words"])), ("und", 0, 0)):
            with self.subTest(trLanguage=trLanguage):
                notes = []
                with patch.object(job.trace, "note", lambda kind, **data: notes.append((kind, data))):
                    self.run_job(tr_subs=full_track(), trLanguage=trLanguage)
                [written] = [data for kind, data in notes if kind == "wordgloss.written"]
                self.assertEqual((written["units"], written["words"]), (units, words))

    def test_a_translation_is_published_without_glosses_when_making_them_raises(self):
        async def broken(units, lang, tr, spend=lambda usd: None, directory=None):
            raise KeyError("src_words")
        uploaded, events = self.run_job(glossing=broken)
        self.assertNotIn("glosses", uploaded["gloss"]["units"][0])
        self.assertEqual([e["kind"] for e in events if e["type"] == "translation"], ["gloss"])
        self.assertIn(("influence", "gloss (de): no word glosses: KeyError: 'src_words'", "warn"), self.logs)

    def test_an_added_translation_reports_only_the_stages_it_runs(self):
        self.run_job()
        self.assertEqual(self.stages, [("gloss", "active"), ("gloss", "done"), ("pair", "active"), ("pair", "done"),
                                       ("influence", "active"), ("influence", "done")])
        self.run_job(tr_subs=full_track())
        self.assertEqual(self.stages, [("pair", "active"), ("pair", "done"), ("influence", "active"), ("influence", "done")])

    def test_added_subtitles_are_in_the_language_the_job_says_they_are(self):
        uploaded, _ = self.run_job(tr_subs=full_track(), trLanguage="und")
        self.assertEqual((uploaded["subtitles"]["language"], self.reported("translation")[0]["language"]), ("und", "und"))

    def test_added_subtitles_without_a_language_are_in_the_jobs_target(self):
        uploaded, _ = self.run_job(tr_subs=full_track(), target="es", trLanguage=None)
        self.assertEqual((uploaded["subtitles"]["language"], self.reported("translation")[0]["language"]), ("es", "es"))

    def test_added_subtitles_35_s_late_are_moved_onto_their_source(self):
        """The lines of test_pipeline's test_a_late_translation_is_found_by_its_line_starts_against_the_sources: a
        source line per burst of speech, and a translation that merges or drops every fourth, each running until the
        next starts, 35.2 s late."""
        rng, t, spans = np.random.default_rng(0), 800, []
        while t < 300_000:
            d = int(rng.uniform(1000, 4000))
            spans.append((t, t + d))
            t += d + int(rng.uniform(500, 4000))
        tr_spans = [span for i, span in enumerate(spans) if i % 4]
        tr_spans = [(start, next_start) for (start, _), (next_start, _) in zip(tr_spans, tr_spans[1:])]
        texts = [f"Ligne {i}" for i in range(len(spans))]
        source = {"format": "learnsub-source", "version": 5, "lang": "fr", "texts": texts, "shifts": [0] * len(spans),
                  "cues": [[start, end, crc(text)] for (start, end), text in zip(spans, texts)],
                  "words": [word(i, [0, len(text)], start / 1000, end / 1000)
                            for i, ((start, end), text) in enumerate(zip(spans, texts))]}
        stamp = lambda ms: f"{ms // 3600000:02d}:{ms // 60000 % 60:02d}:{ms // 1000 % 60:02d},{ms % 1000:03d}"
        late = "".join(f"{i}\n{stamp(s + 35_200)} --> {stamp(e + 35_200)}\nLine {i}\n\n" for i, (s, e) in enumerate(tr_spans, 1))
        uploaded, _ = self.run_job(stored=source, tr_subs=late)
        [line] = [text for _, text, *_ in self.logs if " off the " in text]
        self.assertRegex(line, r"^tr: subtitles off the source \(\+35\.2 s\), moved \(confidence \d+\.\d\)$")
        self.assertEqual([cue[:2] for cue in uploaded["subtitles"]["cues"]], [list(span) for span in tr_spans])

    def test_supplied_subtitles_assemble_with_their_source_as_the_shared_fixture_does(self):
        # layers.spec.ts assembles this fixture with assembleTimings.
        uploaded, _ = self.run_job(tr_subs=full_track(), trChars=9)
        shared = json.loads((RENDER / "layers-added-subtitles.json").read_text())
        self.assertEqual({"source": base(), "translation": uploaded["subtitles"]}, shared)

    def test_a_wrong_key_fails_before_anything_is_paid_for_with_supplied_subtitles_too(self):
        with self.assertRaisesRegex(ValueError, "key"):
            self.run_job(key="34" * 32, tr_subs=full_track(), trChars=9)
        self.assertEqual((self.scored, self.spent, self.fetched), ([], [], ["signed-source"]))

    def failed(self, kind, code=None):
        """The job failed on its one translation: that was reported as skipped, with nothing stored or said to be done.
        Its traceback is the failed job's to print (report_job)."""
        [skipped] = self.reported("skipped", "translation", "done")
        self.assertEqual(self.tracebacks, [])
        self.assertEqual((skipped["type"], skipped["kind"], skipped["language"], skipped.get("code")), ("skipped", kind, "de", code))
        self.assertEqual(self.uploaded, {})
        return skipped["error"]

    def test_supplied_subtitles_with_more_dialogue_than_claimed_fail_before_anything_is_paid_for(self):
        with self.assertRaisesRegex(ValueError, "translation subtitles have"):
            self.run_job(tr_subs=SRT.format("x" * 300), trChars=9)
        self.assertEqual((self.scored, self.spent), ([], []))
        self.assertRegex(self.failed("subtitles"), "^ValueError: the translation subtitles have 300 characters")

    def test_supplied_subtitles_with_no_dialogue_fail_before_anything_is_paid_for(self):
        with self.assertRaisesRegex(report.Refused, "no dialogue") as caught:
            self.run_job(tr_subs=SIGNS, trChars=9)
        self.assertEqual(caught.exception.code, "noDialogue")
        self.assertEqual((self.scored, self.spent), ([], []))
        self.failed("subtitles", "noDialogue")

    def test_supplied_subtitles_covering_too_little_of_the_source_fail_before_anything_is_paid_for(self):
        late = "1\n01:00:00,000 --> 01:00:01,000\nGuten Tag\n"
        with self.assertRaisesRegex(report.Refused, "cover") as caught:
            self.run_job(tr_subs=late, trChars=9)
        self.assertEqual(caught.exception.code, "subsCoverage")
        self.assertEqual((self.scored, self.spent), ([], []))
        self.failed("subtitles", "subsCoverage")

    def test_added_subtitles_that_fail_fail_their_job(self):
        # While scoring, as before it: skipped, and with nothing else to make the job fails with the error.
        with self.assertRaisesRegex(RuntimeError, "no answer"):
            self.run_job(tr_subs=full_track(), scoring=RuntimeError("no answer"))
        self.assertEqual(self.failed("subtitles"), "RuntimeError: no answer")
        self.assertTrue(any(kind == ["warn"] and "subtitles (de) skipped" in text for _, text, *kind in self.logs))

    def test_a_rerun_of_an_addition_whose_translation_is_published_makes_nothing_and_is_done(self):
        # Modal's rerun of a preempted job: anything it made would be paid for again and then refused its upload.
        for tr_subs, kind in ((None, "gloss"), (full_track(), "subtitles")):
            with self.subTest(kind=kind):
                uploaded, events = self.run_job(tr_subs=tr_subs, trChars=9, published={"source": None, "translations": [kind]})
                self.assertEqual(self.asked, 1)
                self.assertEqual(events, [{"type": "done"}])
                self.assertEqual((uploaded, self.fetched, self.glossed, self.scored, self.spent, self.stages),
                                 ({}, [], [], [], [], []))

    def test_a_rerun_of_an_addition_whose_translation_was_skipped_tries_again(self):
        # A skipped translation isn't published: the callback doesn't list it.
        for tr_subs, kind in ((None, "gloss"), (full_track(), "subtitles")):
            with self.subTest(kind=kind):
                uploaded, events = self.run_job(tr_subs=tr_subs, trChars=9, published={"source": None, "translations": []})
                self.assertEqual((self.asked, set(uploaded), events[-1]), (1, {kind}, {"type": "done"}))

    def test_an_added_gloss_that_fails_fails_its_job(self):
        # Whatever else the callback says was published: an addition has its one translation to make.
        for published in (None, {"source": "signed-source", "translations": ["subtitles"]}):
            with self.subTest(published=published), self.assertRaisesRegex(RuntimeError, "no answer"):
                self.run_job(scoring=RuntimeError("no answer"), published=published)
            self.assertEqual(self.failed("gloss"), "RuntimeError: no answer")

    def test_a_count_that_is_no_count_is_refused(self):
        with self.assertRaisesRegex(ValueError, "trChars"):
            self.run_job(tr_subs=full_track(), trChars="many")

    def test_a_wrong_key_fails_before_anything_is_paid_for(self):
        with self.assertRaisesRegex(report.Refused, "key") as caught:
            self.run_job(key="34" * 32)
        self.assertEqual(caught.exception.code, "keyMismatch")
        self.assertEqual((self.glossed, self.spent, self.events), ([], [], []))

    def test_a_free_gloss_on_a_source_past_the_free_dialogue_fails_before_anything_is_paid_for(self):
        with patch.object(job, "FREE_MAX_CHARS", 3), self.assertRaisesRegex(report.Refused, "free job") as caught:
            self.run_job(free=True)
        self.assertEqual(caught.exception.code, "freeLimit")
        self.assertEqual((self.glossed, self.spent, self.events), ([], [], []))
        with patch.object(job, "FREE_MAX_CHARS", 3):
            self.run_job()  # a paid one goes by its size

    def test_a_source_in_another_spoken_language_is_refused(self):
        with self.assertRaisesRegex(ValueError, "spoken"):
            self.run_job(stored={**base(), "lang": "de"})
        self.assertEqual(self.glossed, [])

    def test_what_is_not_a_source_layer_is_refused(self):
        with self.assertRaisesRegex(ValueError, "source"):
            self.run_job(stored={**base(), "format": "learnsub-translation"})
        self.assertEqual(self.glossed, [])

    def test_only_format_5_adds(self):
        for version in (3, 4, None):
            with self.subTest(version=version), patch.object(job, "fetch", lambda *a: self.fail("fetched")), \
                    self.assertRaisesRegex(ValueError, "version"):
                job.run({"job_id": "j", "lang": "fr", "key": KEY, "formatVersion": version, "target": "de", "base": "x",
                         "kind": "gloss"}, SimpleNamespace())

    def test_subtitles_cannot_be_added_without_the_subtitles(self):
        with patch.object(job, "fetch", lambda *a: self.fail("fetched")), self.assertRaisesRegex(ValueError, "no subtitles to add"):
            job.run({"job_id": "j", "lang": "fr", "key": KEY, "formatVersion": 5, "target": "de", "base": "x",
                     "kind": "subtitles"}, SimpleNamespace())

    def test_a_stored_source_of_another_format_fails_before_anything_is_paid_for(self):
        for tr_subs in (None, full_track()):
            with self.subTest(subtitles=bool(tr_subs)), self.assertRaisesRegex(ValueError, "format 5"):
                self.run_job(stored={**base(), "version": 4}, tr_subs=tr_subs)
            self.assertEqual((self.glossed, self.scored, self.spent, self.events), ([], [], [], []))

    def test_a_word_the_source_does_not_have_publishes_nothing(self):
        def another_time(units):
            units[0]["src_words"][0]["start"] += 0.5
        with self.assertRaisesRegex(ValueError, "word in cue 0"):
            self.run_job(tamper=another_time)
        self.assertEqual(self.scored, ["de"])
        self.assertIn("word in cue 0", self.failed("gloss"))


if __name__ == "__main__":
    unittest.main()
