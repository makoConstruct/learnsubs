"""The scorecard (learnsubs/debug/score.py): a job's numbers from its bundle and job directory as they are, the
invariants that fail it outright, and what moved against the job before, on jobs written straight to disk
(debug_fake.FakeJob)."""
import contextlib
import io
import json
import tempfile
import unittest
from pathlib import Path

from learnsubs.debug import __main__ as cli
from learnsubs.debug import score
from learnsubs.debug.tracks import item

from debug_fake import FIT, PAIRS, SUBTITLES, SUMMARY, TRANSCRIPT, FakeJob, film


class Temp(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.runs = Path(temp.name)
        self.run = self.runs / "film"

    def scored(self, n=None, versus="prev") -> dict:
        return score.scored(self.run, n, versus)

    def main(self, *args) -> tuple[int, str, str]:
        out, err = io.StringIO(), io.StringIO()
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
            code = cli.main(["score", "film", f"--runs={self.runs}", *args])
        return code, out.getvalue(), err.getvalue()

    def failed(self, c: dict) -> dict:
        """The invariants a scorecard fails: {name: detail}."""
        return {i["name"]: i["detail"] for i in c["invariants"] if not i["pass"]}


class CardTest(Temp):
    def test_a_source_s_lines_are_counted_with_their_overlaps_told_apart(self):
        film(self.run).write()
        c = self.scored()
        sources = {v: {k: x for k, x in s.items() if k != "detail"} for v, s in c["sources"].items()}
        self.assertEqual(sources["subtitles"], {
            "lines": 5, "words": 5, "over_limit": 0, "under_short": 1, "longest_s": 2.0, "overlaps": 1,
            "overlaps_file": 1, "overlaps_made": 0, "unsaid_lines": 0, "unsaid_words": 0, "unknown_starts": 0,
            "mixed_script": 0})
        self.assertEqual(sources["transcript"], {
            "lines": 3, "words": 3, "over_limit": 0, "under_short": 0, "longest_s": 1.95, "overlaps": 0,
            "overlaps_file": 0, "overlaps_made": 0, "unsaid_lines": 0, "unsaid_words": 0, "unknown_starts": 0,
            "mixed_script": 0})
        self.assertEqual((c["run"], c["job"], c["state"], c["lang"], c["target"], c["source"]),
                         ("film", 1, "done", "ja", "en", "both"))
        self.assertEqual(c["film"], {"path": "/films/a.mkv", "duration_ms": 60000, "clip": None})

    def test_the_sources_table_has_a_heading_over_every_number(self):
        """The overlaps are three numbers (all, those whose cues overlap in the file, those alignment made): each has
        its heading, under one over the three, as the unsaid lines and words are under theirs."""
        film(self.run).write()
        lines = score.text(self.scored()).splitlines()
        at = next(k for k, line in enumerate(lines) if line.startswith("SOURCES "))
        self.assertEqual(lines[at:at + 4], [
            "SOURCES                                             overlap the next:               unsaid:",
            "               lines  words  >7 s  <0.5 s  longest   all  in the file  alignment's   lines  words",
            "  subtitles        5      5     0       1    2.00s     1            1            0       0      0",
            "  transcript       3      3     0       0    1.95s     0            0            0       0      0"])

    def test_lines_whose_start_has_no_reason_are_counted_and_any_more_of_them_is_worse(self):
        """The bundle joins each transcript line to the transcriber's note of why it starts there: a line it finds
        none for says "unknown", which is a fault of the join (or of the trace), and none is expected."""
        film(self.run).write()
        c = self.scored()
        self.assertEqual((c["sources"]["subtitles"]["unknown_starts"], c["sources"]["transcript"]["unknown_starts"]), (0, 0))
        self.assertEqual(score.MEASURES["unknown_starts"], ("lower", 0, 0))
        lost = [(t0, t1, text, {"reason": "unknown"}) for t0, t1, text in TRANSCRIPT[:2]] + [TRANSCRIPT[2]]
        film(self.run, 2, transcript=lost).write()
        c = self.scored()
        self.assertEqual(c["sources"]["transcript"]["unknown_starts"], 2)
        self.assertEqual(c["against"]["worse"], [{"key": "source.transcript.unknown_starts", "before": 0, "now": 2,
                                                  "delta": 2, "better": "lower", "tolerance": 0}])
        self.assertEqual((self.failed(c), c["status"]), ({}, 2))  # not an invariant: the job itself is sound
        self.assertIn("  starts with no reason noted (boundaries.lines \"unknown\"): subtitles 0, transcript 2",
                      score.text(c).splitlines())
        job = film(self.run, 3)  # a bundle without the track doesn't say
        tracks = job.put("source", "transcript")["tracks"]
        tracks[:] = [t for t in tracks if t["id"] != "transcript.boundaries.lines"]
        job.write()
        c = self.scored()
        self.assertIsNone(c["sources"]["transcript"]["unknown_starts"])
        self.assertIn("  starts with no reason noted (boundaries.lines \"unknown\"): subtitles 0, transcript n/a",
                      score.text(c).splitlines())
        self.assertEqual([r["key"] for r in c["against"]["worse"] + c["against"]["better"]], [])

    def test_a_translation_s_units_and_pages_are_counted(self):
        film(self.run).write()
        c = self.scored()
        self.assertEqual(c["translations"]["subtitles/subtitles"], {
            "units": 5, "no_translation": 1, "no_source": 1, "longest_unit_s": 3.0, "pages": 5, "pages_short": 1,
            "pages_long": 1, "gloss_agree": 0.0, "gloss_none": 2, "gloss_crossed": 0})
        self.assertEqual(c["translations"]["subtitles/gloss"], {
            "units": 5, "no_translation": 0, "no_source": 0, "longest_unit_s": 2.0, "pages": 5, "pages_short": 1,
            "pages_long": 0})
        self.assertEqual(list(c["translations"]), ["subtitles/subtitles", "subtitles/gloss", "transcript/subtitles",
                                                   "transcript/gloss"])

    def test_a_translation_is_measured_against_the_gloss_under_it(self):
        """The supplied translation's units against the job's gloss of the source words under them: the share of a
        unit's words its gloss holds, the units sharing none, the units whose source runs on past a gloss sentence's
        end (two words either side). Te Karere's live captions put an answer's end over the next question: "That's
        when I stopped giving them the benefit of the doubt." over Scotty's "Engari Te Okiwa," ("But Te Okiwa,")."""
        words = lambda t0, text: {"words": [(w, t0 + 100 * k, t0 + 100 * k + 90, 0.9)
                                            for k, w in enumerate(text.split())]}
        said = [(1000, 3000, "I reira ka mutu taku tautoko."), (3500, 5000, "Engari Te Okiwa,"),
                (6000, 8000, "ko etahi o tatou e ngana ana ki te whakatairite")]
        job = FakeJob(self.run, variants=("transcript",))
        job.source("transcript", [(t0, t1, text, words(t0, text)) for t0, t1, text in said])
        job.translation("transcript", "gloss", [(1000, 3000, [0], "There my support for the protesters ends."),
                                                (3500, 5000, [1], "But Te Okiwa,"),
                                                (6000, 8000, [2], "some of us are trying to compare")])
        job.translation("transcript", "subtitles", [
            (1000, 5000, [0, 1], "That's when I stopped giving them the benefit of the doubt."),
            (6000, 8000, [2], "Te Okiwa, some of us are trying to compare this protest")])
        job.write()
        u = self.scored()["translations"]["transcript/subtitles"]
        # unit 0 shares none of its tokens, and runs on past "...ends."; unit 1 shares some, tryin, compa of okiwa,
        # some, tryin, compa, this, prote
        self.assertEqual((u["gloss_agree"], u["gloss_none"], u["gloss_crossed"]), (round((0 + 3 / 6) / 2, 3), 1, 1))
        self.assertNotIn("gloss_agree", self.scored()["translations"]["transcript/gloss"])
        self.assertEqual(score.MEASURES["gloss_agree"][0], "higher")

    def test_what_each_rule_decided_is_counted_from_the_trace_and_the_stages_data(self):
        film(self.run).write()
        rules = self.scored()["rules"]
        self.assertEqual(rules["subtitles"], {
            "sound-line": {"n": 2, "by": {}}, "repeat": {"n": 1, "by": {}},
            "first_found_before_cue": {"n": 2, "of": 5}})
        self.assertEqual(rules["transcript"], {
            "song-window": {"n": 1, "by": {"untranslated": 1}}, "song": {"n": 2, "by": {}}, "join": {"n": 1, "by": {}},
            "declined": {"n": 2, "by": {"opener": 1, "runs on": 1}}, "pause": {"n": 1, "by": {}},
            "song_spans": [[20000, 24000]]})
        self.assertEqual(rules["subtitles/subtitles"], {
            "merge": {"n": 1, "by": {"crossed": 1}}, "merge-refused": {"n": 1, "by": {"one-sided": 1}},
            "merge-gap": {"n": 1, "by": {"gap": 1}}})

    def test_the_job_s_checks_the_comparison_and_the_spend_are_reported(self):
        film(self.run).write()
        c = self.scored()
        self.assertEqual(c["checks"], [{"stage": "align", "variant": "subtitles", "translation": None, **FIT},
                                       {"stage": "transcribe", "variant": "transcript", "translation": None,
                                        "name": "stray.unheard", "value": 0, "op": "", "threshold": None,
                                        "applies": False, "pass": True, "detail": []}])
        cmp = c["compare"]
        self.assertEqual({k: cmp[k] for k in ("disagreements", "different", "only-written", "only-heard", "equal",
                                              "homophones", "heard_frac", "dt_abs_p90_ms")},
                         {"disagreements": 2, "different": 1, "only-written": 1, "only-heard": 0, "equal": 2,
                          "homophones": 1, "heard_frac": 0.8, "dt_abs_p90_ms": 400})
        self.assertEqual(cmp["strict"], SUMMARY["strict"])
        self.assertEqual((cmp["apart_share"], cmp["apart"]), (0.5, {"n": 1, "of": 2}))  # 100 and 400 ms apart
        # the supplied lines start at 1.0, 3.5, 6.0, 7.0 and 8.8 s, the heard ones at 1.1, 3.6 and 7.05 s
        self.assertEqual(cmp["starts_agree"], {"subtitles": {"share": 0.6, "n": 3, "of": 5},
                                               "transcript": {"share": 1.0, "n": 3, "of": 3}})
        self.assertEqual(c["spend"], {"total": 0.03, "estimated": False,
                                      "stages": {"influence.subtitles.gloss": 0.02, "transcribe.transcript": 0.01}})

    def test_a_sound_job_passes_every_invariant(self):
        film(self.run).write()
        c = self.scored()
        self.assertEqual(self.failed(c), {})
        self.assertEqual([i["name"] for i in c["invariants"]], [
            "the bundle is valid", "no stage failed", "no source line over 7 s",
            "nothing unsaid in shown text or words", "no overlap alignment made",
            "no translation unit after the audio's end", "no song line dropped over a subtitle's dialogue line"])
        self.assertEqual((c["status"], c["against"]), (0, None))

    def test_a_job_recorded_before_a_number_was_there_reads_as_not_having_it(self):
        # Lines with no cue of their own noted, a comparison without its kinds or pairs, no pages (no node), no trace.
        job = FakeJob(self.run, 1)
        job.source("subtitles", [(1000, 3000, "こんにちは")])
        job.source("transcript", [(1100, 3000, "こんにちは。")])
        for track in job.put("source", "subtitles")["tracks"]:
            for i in track["items"]:
                i["attrs"] = {}
        job.translation("subtitles", "gloss", [(1000, 3000, [0], "Hello")], pages=[])
        job.put("pages", "subtitles", "gloss")["tracks"] = []
        job.put("compare")["data"]["summary"] = {"equal": 1, "different": 0, "only-written": 0, "only-heard": 0,
                                                 "heard_frac": 1.0, "dt_abs_p90_ms": 100}
        job.write()
        for v in ("subtitles", "transcript"):
            (self.run / "job.1" / v / "trace.jsonl").unlink()
        c = self.scored()
        self.assertEqual(self.failed(c), {})
        cmp = c["compare"]
        self.assertEqual((cmp["disagreements"], cmp["different"], cmp["homophones"], cmp["apart_share"]),
                         (None, None, None, None))
        self.assertEqual(cmp["strict"], {"equal": 1, "different": 0, "only-written": 0, "only-heard": 0})
        self.assertEqual(c["translations"]["subtitles/gloss"]["pages"], None)
        code, out, _ = self.main()
        self.assertEqual(code, 0)
        self.assertIn("n/a", out)

    def untimed_job(self, n: int, lang: str, transcript=True):
        """A transcript job in `lang` that noted untimed.words 0, its lines' words all matched (align.offsets), and
        (transcript) a transcript.json of three words, one with no score; returns the check as the scorecard has it."""
        job = FakeJob(self.run, n, variants=["transcript"], options={"lang": lang})
        job.source("transcript", [(1000, 2000, "我哋走啦，OK。")])
        noted = {"name": "untimed.words", "value": 0, "op": "<=", "threshold": 0, "pass": True}
        job.set("align", "transcript", checks=[noted])
        job.note("transcript", "align.offsets", stats={"timed_words": 3, "untimed_words": 0, "unmatched_cues": 0,
                                                       "invalid_provider_words": 0}, offsets_s=[0])
        job.write()
        if transcript:
            (self.run / f"job.{n}" / "transcript" / "transcript.json").write_text(json.dumps({"words": [
                {"word": "我哋", "start": 1.0, "end": 1.3, "score": 0.6},
                {"word": "走啦", "start": 1.3, "end": 1.6, "score": 0.0},
                {"word": "OK。", "start": 1.6, "end": 1.9, "score": None}]}, ensure_ascii=False), encoding="utf-8")
        [check] = [c for c in self.scored(n, "none")["checks"] if c["name"] == "untimed.words"]
        return {k: check[k] for k in ("value", "pass")}

    def test_a_transcript_the_aligner_timed_counts_the_words_it_could_not_time(self):
        """Cantonese's transcript words were timed by the aligner, and one it couldn't time was put beside its
        neighbours with no score (align.chunk_words): every line's words then matched, and a job made before
        source_timing.asr_section counted such words noted 0 (The Last Dance, 2153 s to 2453 s: 0 where 22 of its 615
        words had no time of their own). The scorecard counts them in the job's transcript.json. Other languages, and
        a job whose directory is gone, are as noted."""
        self.assertEqual(self.untimed_job(1, "yue"), {"value": 1, "pass": False})  # OK, a Latin word; 走啦 scored 0.0
        self.assertEqual(self.untimed_job(2, "zh"), {"value": 0, "pass": True})
        self.assertEqual(self.untimed_job(3, "yue", transcript=False), {"value": 0, "pass": True})
        self.assertEqual(self.untimed_job(4, "xx"), {"value": 0, "pass": True})  # a code with no language: as noted

    def test_a_failure_of_the_language_registry_is_not_hidden(self):
        from unittest import mock
        from learnsubs import langs
        with mock.patch.object(langs, "get", side_effect=KeyError("spoken")):
            with self.assertRaises(KeyError):
                self.untimed_job(1, "yue")

    def test_a_run_of_one_source_has_no_comparison_and_its_song_invariant_says_it_is_not_told(self):
        job = FakeJob(self.run, 1, variants=["transcript"])
        job.source("transcript", TRANSCRIPT)
        job.write()
        c = self.scored()
        self.assertIsNone(c["compare"])
        self.assertEqual(c["invariants"][-1], {"name": "no song line dropped over a subtitle's dialogue line",
                                               "pass": True, "detail": ["not told: the run isn't of both sources"]})
        self.assertNotIn("stray.unheard", [ch["name"] for ch in c["checks"]])
        self.assertIn("SOURCES COMPARED: not compared", score.text(c))


class InvariantTest(Temp):
    def test_a_bundle_that_does_not_validate_fails(self):
        job = film(self.run)
        job.add(("source", "subtitles"), "subtitles.extra", [item(0, 0, 1, "", {}, ["subtitles.src.lines/99"])])
        job.write()
        c = self.scored()
        self.assertEqual(list(self.failed(c)), ["the bundle is valid"])
        self.assertIn("refers to subtitles.src.lines/99, which isn't there", self.failed(c)["the bundle is valid"][0])
        self.assertEqual(c["status"], 1)

    def test_a_failed_stage_fails(self):
        job = film(self.run)
        job.set("text", "transcript", "gloss", state="failed", error="Offline: the run is offline, and 2 gloss requests")
        job.write()
        self.assertEqual(self.failed(self.scored()), {"no stage failed": [
            "transcript/gloss/text: Offline: the run is offline, and 2 gloss requests"]})
        film(self.run, 2, state="failed").write()
        self.assertEqual(self.failed(self.scored()), {"no stage failed": ["the run is failed"]})

    def test_a_translation_unit_after_the_audio_s_end_fails(self):
        """Te Karere 2022-03-02's captions, kept in the broadcast's timing, ran 7 minutes past its 24:52.7 of audio
        and the scorecard said nothing: a unit starting at or after the end of the job's audio (src_full.wav) fails.
        The film's last unit, STATION, starts at 0:12.0."""
        import wave
        for seconds, failed in ((12.5, {}), (12.0, {"no translation unit after the audio's end": [
                "subtitles/subtitles 0:12.0 (the audio ends at 0:12.0): STATION"]})):
            with self.subTest(seconds=seconds):
                film(self.run).write()
                d = self.run / "job.1" / "subtitles"
                d.mkdir(parents=True, exist_ok=True)
                with wave.open(str(d / "src_full.wav"), "wb") as w:
                    w.setnchannels(1)
                    w.setsampwidth(2)
                    w.setframerate(16000)
                    w.writeframes(bytes(2 * round(16000 * seconds)))
                self.assertEqual(self.failed(self.scored()), failed)

    def test_a_line_over_the_limit_fails_in_either_source(self):
        from learnsubs.transcribe import MAX_CUE_S
        long = round(MAX_CUE_S * 1000) + 100
        film(self.run, transcript=[*TRANSCRIPT, (30000, 30000 + long, "長い長い")]).write()
        c = self.scored()
        self.assertEqual(self.failed(c), {f"no source line over {MAX_CUE_S:g} s": ["transcript 0:30.0 7.1 s: 長い長い"]})
        self.assertEqual((c["sources"]["transcript"]["over_limit"], c["status"]), (1, 1))
        film(self.run, 2, transcript=[*TRANSCRIPT, (30000, 30000 + long - 100, "長い")]).write()  # at the limit
        self.assertEqual(self.failed(self.scored(versus="none")), {})

    def test_what_is_not_said_fails_in_shown_text_and_in_words(self):
        marked = "‎こんにちは"
        film(self.run, subtitles=[
            (1000, 3000, "（男）今日は"), (3500, 5000, "行く(いく)"), (6000, 6500, "[笑い]"), (7000, 8000, "ＭＡＮ［小声］"),
            (9000, 9900, "MAN: hello"), (11000, 12000, "- 田中：はい"), (13000, 14000, marked),
            (15000, 16000, "Note: he left"), (17000, 18000, "「はい」と３時：ちょうど"),
            (19000, 20000, "一緒に", {"words": [("（一緒", 19000, 19500, 0.9), ("に", 19500, 20000, 0.9)]})]).write()
        c = self.scored()
        s = c["sources"]["subtitles"]
        self.assertEqual([(x["line"], x["what"]) for x in s["detail"]["unsaid_lines"]], [
            (0, ["brackets"]), (1, ["brackets"]), (2, ["brackets"]), (3, ["brackets"]), (4, ["label"]), (5, ["label"]),
            (6, ["invisible"])])
        # each line above is also its one word; the last line's text is clean and its first word isn't
        self.assertEqual([(x["line"], x["what"]) for x in s["detail"]["unsaid_words"]], [
            (0, ["brackets"]), (1, ["brackets"]), (2, ["brackets"]), (3, ["brackets"]), (6, ["invisible"]),
            (9, ["brackets"])])
        self.assertEqual((s["unsaid_lines"], s["unsaid_words"], c["status"]), (7, 6, 1))
        self.assertEqual(len(self.failed(c)["nothing unsaid in shown text or words"]), 13)

    def test_a_label_in_capitals_is_one_in_any_script_that_has_them(self):
        self.assertEqual(score.unsaid("ИВАН: Привет"), ["label"])  # "IVAN: Hi"
        self.assertEqual(score.unsaid("- ΓΙΑΝΝΗΣ: γεια"), ["label"])  # "YANNIS: hi"
        self.assertEqual(score.unsaid("ÉLODIE: oui"), ["label"])
        # TEDx Federmesser 1:52.5, the subtitles' "She: 'You see, we came into the ward." and 18:17.1, the transcript's
        # "Says: 'You know,'", which is said: a capital and small letters tell no label from speech
        self.assertEqual(score.unsaid("Она: «Вы понимаете, мы заехали в палату."), [])
        self.assertEqual(score.unsaid("Говорит: «Знаете,"), [])
        self.assertEqual(score.unsaid("НИР? Это сокращённо"), [])  # "NIR? That's short for"
        # TEDx Yanai 3:56.8, the transcript's "a surprising fact:": Hebrew has no capitals
        self.assertEqual(score.unsaid("נתון מפתיע:"), [])

    def test_a_word_begun_in_one_script_and_ended_in_another_is_counted(self):
        # TEDx Yanai 5:10.0: the transcript's وترשו for ותרשו ("and allow me"), its first letters Arabic
        self.assertTrue(score.mixed_script("وترשו"))
        self.assertTrue(score.mixed_script("кoт"))  # "cat", its o Latin
        for word in ("ל-white", "Ｔシャツ", "CD를", "我々", "ニャー", "ハート型", "ג’ון", "‏مرحبا", "сокращённо"):
            self.assertFalse(score.mixed_script(word), word)
        film(self.run, transcript=[(1000, 2000, "وترשו לי")]).write()
        c = self.scored()
        self.assertEqual(c["sources"]["transcript"]["mixed_script"], 1)
        self.assertEqual(c["sources"]["subtitles"]["mixed_script"], 0)
        self.assertIn("  words of two scripts: subtitles 0, transcript 1 (0:01.0 وترשו לי)", score.text(c).splitlines())

    def test_direction_marks_are_text_where_the_script_is_written_right_to_left(self):
        self.assertEqual(score.unsaid("‏مرحبا", rtl=True), [])
        self.assertEqual(score.unsaid("‏مرحبا", rtl=False), ["invisible"])
        self.assertEqual(score.unsaid("می‌خواهم"), [])  # a zero-width non-joiner is spelling
        self.assertEqual(score.unsaid("﻿hello", rtl=True), ["invisible"])
        self.assertTrue(score.right_to_left("ar"))
        self.assertFalse(score.right_to_left("ja"))
        self.assertFalse(score.right_to_left(None))

    def test_an_overlap_alignment_made_fails_and_one_the_file_has_does_not(self):
        # the second line is shown from 2.9 s, before the first ends, though its cue starts at 3.5 s
        made = [SUBTITLES[0], (2900, 5000, "どこへ行きますか", {"own": [3500, 5000]}), *SUBTITLES[2:]]
        film(self.run, subtitles=made).write()
        c = self.scored()
        s = c["sources"]["subtitles"]
        self.assertEqual((s["overlaps"], s["overlaps_file"], s["overlaps_made"]), (2, 1, 1))
        self.assertEqual(self.failed(c), {"no overlap alignment made": [
            "subtitles 0:01.0 over the next by 100 ms: 今日はいい天気ですね  |  どこへ行きますか"]})

    def test_a_song_line_dropped_over_a_subtitle_s_dialogue_line_fails(self):
        job = film(self.run)
        job.put("transcribe", "transcript")["tracks"][0]["items"].append(
            item(9, 4000, 4800, "どこへ", {"why": "song: one of 5 lines over 50 s that no line of the translation overlaps"}))
        job.put("transcribe", "transcript")["tracks"][0]["items"].append(
            item(10, 4000, 4800, "どこへ", {"why": "unsupported"}))  # dropped, but not as a song
        job.write()
        self.assertEqual(self.failed(self.scored()), {"no song line dropped over a subtitle's dialogue line": [
            "0:04.0 どこへ  |  the subtitles' line 0:03.5: どこへ行きますか"]})

    def test_a_stray_line_dropped_where_nothing_kept_is_heard_under_a_subtitle_s_line_is_counted(self):
        # Another World 55:46: the transcript's 啊！ "ah!" left out as sounds alone, where the human subtitles have a
        # line with words the transcript heard nowhere; 25:14, its 嗯。 "mm." under a line the line before it has
        job = film(self.run)
        dropped = job.put("transcribe", "transcript")["tracks"][0]["items"]
        dropped.append(item(9, 6000, 6020, "啊！", {"why": "cry: sounds alone that no line of the translation overlaps"}))
        dropped.append(item(10, 3500, 3520, "嗯。", {"why": "cry: sounds alone that no line of the translation overlaps"}))
        job.write()
        c = self.scored()
        self.assertEqual(self.failed(c), {})  # reported, not an invariant: the recogniser's miss, not the rule's
        (ch,) = [ch for ch in c["checks"] if ch["name"] == "stray.unheard"]
        self.assertEqual((ch["value"], ch["pass"], ch["detail"]), (1, True, ["0:06.0 啊！  |  the subtitles' line 0:06.0: はい"]))
        self.assertEqual((score.numbers(c)["check.transcript.stray.unheard"],
                          score.measure("check.transcript.stray.unheard")), (1, (None, 0, 0)))
        lines = score.text(c).splitlines()
        at = next(k for k, l in enumerate(lines) if "stray.unheard" in l)
        self.assertTrue(lines[at].endswith("1 (no limit)  (reported only)"), lines[at])
        self.assertEqual(lines[at + 1], "        0:06.0 啊！  |  the subtitles' line 0:06.0: はい")

    def test_a_long_list_of_stray_lines_is_cut_as_an_invariant_s_is(self):
        job = film(self.run)
        dropped = job.put("transcribe", "transcript")["tracks"][0]["items"]
        dropped += [item(9 + k, 6000 + 20 * k, 6020 + 20 * k, "啊！",
                         {"why": "cry: sounds alone that no line of the translation overlaps"}) for k in range(10)]
        job.write()
        lines = score.text(self.scored()).splitlines()
        at = next(k for k, l in enumerate(lines) if "stray.unheard" in l)
        self.assertEqual(lines[at + 8:at + 10], ["        0:06.1 啊！  |  the subtitles' line 0:06.0: はい",
                                                 "        ... and 2 more (--json has them all)"])

    def test_a_song_line_dropped_over_a_subtitle_s_lyric_is_no_lost_dialogue(self):
        # Alice and Steve S01E01 27:33.6-28:00.0: the transcript's lines of the final song, left out as a song, over
        # the subtitles' lyrics of it, which aren't dialogue; and 27:19.7, the transcriber's "Um…" swept into the
        # song's run, over a line said: still lost
        job = film(self.run, subtitles=[
            SUBTITLES[0], (3500, 5000, "♪ Silver and sunshine\nThat's what our love is made of ♪"),
            (6000, 7000, "Oh, that's really funny. Um…"), *SUBTITLES[3:]])
        why = {"why": "song: one of 9 lines over 50 s that no line of the translation overlaps"}
        dropped = job.put("transcribe", "transcript")["tracks"][0]["items"]
        dropped.append(item(9, 4000, 4800, "Sunshine.", why))
        dropped.append(item(10, 6200, 6800, "And...", why))
        job.write()
        self.assertEqual(self.failed(self.scored()), {"no song line dropped over a subtitle's dialogue line": [
            "0:06.2 And...  |  the subtitles' line 0:06.0: Oh, that's really funny. Um…"]})

    def test_the_lyrics_are_counted_apart_where_the_comparison_did(self):
        lyrics = {"lines": 2, "equal": 3, "spelling": 0, "sound": 0, "different": 1, "only-written": 11,
                  "only-heard": 2, "disagreements": 14, "written": 15, "heard": 6, "heard_frac": 0.25}
        film(self.run, summary={**SUMMARY, "sung": lyrics}).write()
        c = self.scored()
        self.assertEqual(c["compare"]["sung"], lyrics)
        self.assertIn("  lyrics (lines in music notes), counted apart: 2 lines, disagreements 14 (different 1, "
                      "only-written 11, only-heard 2), heard 25.0% of their sounds", score.text(c).splitlines())
        self.assertEqual((score.numbers(c)["compare.sung.only-written"], score.measure("compare.sung.only-written")),
                         (11, (None, 0, 0)))
        film(self.run, 2, summary={**SUMMARY, "sung": {**lyrics, "lines": 0}}).write()
        self.assertIn("  lyrics (lines in music notes): none", score.text(self.scored()).splitlines())
        film(self.run, 3).write()  # recorded before the lyrics were counted apart: no line
        self.assertIsNone(self.scored()["compare"]["sung"])
        self.assertNotIn("lyrics", score.text(self.scored()))

    def test_cantonese_particles_are_counted_apart_from_the_words(self):
        # A particle in another tone (spelling), one dropped, and another particle: the comparison notes them
        # "particle" (Cantonese's compare_words names them); a job of another language has no such count.
        noted = [{"sub": 4, "heard": None, "kind": "only-written", "line": 4, "dt_ms": None, "notes": ["particle"]},
                 {"sub": 5, "heard": 3, "kind": "spelling", "line": 4, "dt_ms": 20, "notes": ["particle"]},
                 {"sub": 6, "heard": 4, "kind": "different", "line": 4, "dt_ms": 10, "notes": ["particle"]}]
        summary = {**SUMMARY, "spelling": 1, "different": 2, "only-written": 2, "disagreements": 4,
                   "notes": {**SUMMARY["notes"], "moved": 0, "particle": 3}}
        film(self.run, pairs=[*PAIRS, *noted], summary=summary).write()
        c = self.scored()
        self.assertEqual(c["compare"]["particles"],
                         {"spelling": 1, "sound": 0, "different": 1, "only-written": 1, "only-heard": 0})
        self.assertIn("  particles alone: disagreements 2 (different 1, only-written 1, only-heard 0), words 2; "
                      "another tone: spelling 1", score.text(c).splitlines())
        self.assertEqual((score.numbers(c)["compare.particles.different"],
                          score.measure("compare.particles.different")), (1, (None, 0, 0)))
        film(self.run, 2).write()
        self.assertIsNone(self.scored()["compare"]["particles"])
        self.assertNotIn("particles", score.text(self.scored()))

    def test_failed_invariants_are_listed_first_and_the_exit_status_is_1(self):
        film(self.run, subtitles=[(1000, 3000, "（男）今日は"), *SUBTITLES[1:]]).write()
        code, out, _ = self.main()
        self.assertEqual(code, 1)
        lines = out.splitlines()
        self.assertEqual(lines[1], "SCORE: 1 INVARIANT FAILED")
        at = lines.index("INVARIANTS: 6 pass, 1 fail")
        self.assertEqual(lines[at + 1:at + 4], ["  FAIL  nothing unsaid in shown text or words (2)",
                                                "        subtitles 0:01.0 brackets: '（男）今日は'",
                                                "        subtitles 0:01.0 brackets: '（男）今日は'"])
        self.assertTrue(lines[at + 4].startswith("  pass  "))


class AgainstTest(Temp):
    def test_the_same_job_again_moved_nothing(self):
        film(self.run).write()
        film(self.run, 2).write()
        c = self.scored()
        self.assertEqual(c["against"], {"job": 1, "comparable": True, "why": [], "worse": [], "better": [],
                                        "changed": []})
        self.assertEqual(c["status"], 0)

    def test_a_number_that_moved_the_wrong_way_past_its_tolerance_is_said_and_the_exit_status_is_2(self):
        film(self.run).write()
        short = [(30000 + 1000 * k, 30300 + 1000 * k, "はい") for k in range(4)]  # clear of the song
        film(self.run, 2, subtitles=[*SUBTITLES, *short]).write()  # 1 line under 0.5 s, then 5: its tolerance is 3
        c = self.scored()
        self.assertEqual([r for r in c["against"]["worse"] if r["key"] == "source.subtitles.under_short"], [
            {"key": "source.subtitles.under_short", "before": 1, "now": 5, "delta": 4, "better": "lower",
             "tolerance": 3}])
        self.assertEqual(c["status"], 2)
        code, out, _ = self.main()
        self.assertEqual(code, 2)
        self.assertIn("SCORE: ", out.splitlines()[1])
        self.assertIn("moved the wrong way past tolerance", out.splitlines()[1])
        self.assertRegex(out, r"  worse, past tolerance:\n    source\.subtitles\.under_short +1 -> 5 +"
                              r"\(\+4; lower is better, tolerance 3\)")

    def test_a_number_that_moved_the_wrong_way_within_its_tolerance_is_not_said(self):
        film(self.run).write()
        short = [(30000 + 1000 * k, 30300 + 1000 * k, "はい") for k in range(3)]
        film(self.run, 2, subtitles=[*SUBTITLES, *short]).write()  # 1, then 4
        versus = self.scored()["against"]
        self.assertNotIn("source.subtitles.under_short", [r["key"] for r in versus["worse"] + versus["better"]])
        # the gloss's pages, a page a line, went from 1 flashed to 4: past their tolerance of 2
        self.assertIn("translation.subtitles/gloss.pages_short", [r["key"] for r in versus["worse"]])

    def test_what_moved_the_right_way_is_said_and_what_is_only_reported_is_listed_as_changed(self):
        film(self.run).write()
        apart = [SUBTITLES[0], SUBTITLES[1], SUBTITLES[2], (7000, 8700, "駅まで歩きます"), SUBTITLES[4]]  # no overlap now
        film(self.run, 2, subtitles=apart, summary={**SUMMARY, "heard_frac": 0.9}).write()
        versus = self.scored()["against"]
        self.assertEqual({r["key"]: (r["before"], r["now"]) for r in versus["better"]}, {
            "source.subtitles.overlaps": (1, 0), "compare.heard_frac": (0.8, 0.9)})
        self.assertEqual({r["key"]: (r["before"], r["now"], r["better"]) for r in versus["changed"]}, {
            "source.subtitles.overlaps_file": (1, 0, None)})
        self.assertEqual(versus["worse"], [])

    def test_the_longest_published_line_is_not_compared_with_the_longest_line_as_cut(self):
        """A transcript's longest line was noted as cut (line.longest_s) until 2026-11-24, and then as published, framed
        by its words, which is shorter (The Last Dance 550-850 s: 6.941 s cut, 4.283 s published): under another name,
        so the change of measure is not said to be better. Two jobs that noted the same one compare it."""
        def check(name, value):
            return {"name": name, "value": value, "op": "<=", "threshold": 7.0, "pass": True}
        for n, name, value in ((1, "line.longest_s", 6.941), (2, "line.published_longest_s", 4.283),
                               (3, "line.published_longest_s", 6.0)):
            job = film(self.run, n)
            job.set("align", "transcript", checks=[check(name, value)])
            job.write()
        versus = self.scored(2)["against"]
        self.assertEqual([r["key"] for r in versus["better"] + versus["worse"] + versus["changed"]
                          if "longest_s" in r["key"]], [])
        self.assertEqual([(r["key"], r["before"], r["now"]) for r in self.scored(3)["against"]["worse"]],
                         [("check.transcript.line.published_longest_s", 4.283, 6.0)])

    def test_a_rule_that_decided_nothing_before_counts_as_0(self):
        film(self.run, rules=False).write()
        film(self.run, 2).write()
        changed = {r["key"]: (r["before"], r["now"]) for r in self.scored()["against"]["changed"]}
        self.assertEqual(changed["rule.transcript.song"], (0, 2))
        self.assertEqual(changed["rule.transcript.declined.opener"], (0, 1))
        self.assertEqual(changed["rule.subtitles/subtitles.merge"], (0, 1))
        self.assertNotIn("rule.subtitles/subtitles.merge.crossed", changed)  # a rule with one reason is its count

    def test_a_check_that_fails_now_is_worse_whatever_its_number_did(self):
        film(self.run).write()
        job = film(self.run, 2)
        job.set("align", "subtitles", checks=[{**FIT, "value": 0.2, "pass": False}])
        job.write()
        worse = {r["key"]: (r["before"], r["now"]) for r in self.scored()["against"]["worse"]}
        self.assertEqual(worse, {"check.subtitles.alignment.fit": (0.9, 0.2), "checks_failed": (0, 1)})

    def test_jobs_made_from_different_inputs_are_not_compared(self):
        film(self.run).write()
        short = [(30000 + 1000 * k, 30300 + 1000 * k, "はい") for k in range(9)]
        for n, made, why in (
                (2, {"film": "/films/b.mkv"}, ["the film file: '/films/a.mkv', then '/films/b.mkv'"]),
                (3, {"chosen": {"lang": "ja", "audioTrack": 0, "srcSubs": 2, "trSubs": 0}},
                 ["the spoken-language subtitles: 1, then 2"]),
                (4, {"files": {"audio.wav": 1000, "src.subs": 250, "tr.subs": 100}},
                 ["the extracted src.subs: 200 bytes, then 250"]),
                (5, {"options": {"target": "de"}}, ["the gloss's language: 'en', then 'de'"])):
            with self.subTest(n):
                film(self.run, n, subtitles=[*SUBTITLES, *short], **made).write()
                c = self.scored(n, versus="1")
                self.assertEqual(c["against"], {"job": 1, "comparable": False, "why": why, "worse": [], "better": [],
                                                "changed": []})
                self.assertEqual(c["status"], 0)
                out = score.text(c)
                self.assertIn("AGAINST JOB 1: not compared, the two were made from different inputs\n    " + why[0], out)

    def test_a_taiwan_gloss_is_compared_only_with_another(self):
        film(self.run, options={"target": "zh"}).write()
        for n in (2, 3):
            film(self.run, n, options={"target": "zh", "targetRegion": "TW"}).write()
        mainland = self.scored(2, versus="1")["against"]
        self.assertEqual((mainland["comparable"], mainland["why"]), (False, ["the gloss's region: None, then 'TW'"]))
        c = self.scored(3, versus="2")
        self.assertTrue(c["against"]["comparable"])
        self.assertIn("gloss in zh-TW;", score.text(c))
        self.assertIn("gloss in zh;", score.text(self.scored(1)))

    def test_the_job_compared_with_is_the_one_before_or_the_one_named_or_none(self):
        film(self.run).write()
        film(self.run, 2).write()
        film(self.run, 4).write()
        self.assertEqual(self.scored()["against"]["job"], 2)  # of job 4, the newest: the last before it with a bundle
        self.assertEqual(self.scored(2)["against"]["job"], 1)
        self.assertIsNone(self.scored(1)["against"])
        self.assertEqual(self.scored(versus="1")["against"]["job"], 1)
        self.assertIsNone(self.scored(versus="none")["against"])
        code, out, _ = self.main("--job=2", "--against=none")
        self.assertEqual((code, out.splitlines()[0]), (0, "film job 2 (2026-11-16 10:02 UTC, done), against no job"))

    def test_a_failed_invariant_outweighs_what_moved(self):
        film(self.run).write()
        short = [(30000 + 1000 * k, 30300 + 1000 * k, "（はい）") for k in range(9)]
        film(self.run, 2, subtitles=[*SUBTITLES, *short]).write()
        c = self.scored()
        self.assertTrue(c["against"]["worse"])
        self.assertEqual(c["status"], 1)


class MeasuresTest(Temp):
    def test_every_number_of_a_scorecard_has_its_direction_and_tolerance_in_the_one_table(self):
        film(self.run).write()
        numbers = score.numbers(self.scored())
        self.assertGreater(len(numbers), 60)
        self.assertEqual(sorted({score.measure_name(k) for k in numbers} - set(score.MEASURES)), [])
        for name, (better, amount, share) in score.MEASURES.items():
            with self.subTest(name):
                self.assertIn(better, ("lower", "higher", None))
                self.assertGreaterEqual(amount, 0)
                self.assertTrue(0 <= share < 1)
        self.assertEqual(score.measure("check.subtitles.some.new.check"), (None, 0, 0))  # reported, until it is named

    def test_an_invariant_s_number_has_no_tolerance(self):
        for name in ("over_limit", "overlaps_made", "unsaid_lines", "unsaid_words", "checks_failed"):
            self.assertEqual(score.MEASURES[name], ("lower", 0, 0), name)

    def test_a_tolerance_is_an_amount_or_a_share_of_what_it_was_whichever_is_more(self):
        film(self.run).write()
        before = self.scored()
        now = json.loads(json.dumps(before))
        before["sources"]["subtitles"]["under_short"], now["sources"]["subtitles"]["under_short"] = 30, 41
        self.assertEqual(score.against(now, before)["worse"], [
            {"key": "source.subtitles.under_short", "before": 30, "now": 41, "delta": 11, "better": "lower",
             "tolerance": 9.9}])
        now["sources"]["subtitles"]["under_short"] = 39
        self.assertEqual(score.against(now, before)["worse"], [])


class CommandTest(Temp):
    def test_the_text_says_every_part_within_120_columns(self):
        film(self.run, engines={"pair": "overlap-2"}).write()
        film(self.run, 2).write()
        code, out, err = self.main()
        self.assertEqual((code, err), (0, ""))
        lines = out.splitlines()
        self.assertEqual(lines[0], "film job 2 (2026-11-16 10:02 UTC, done), against job 1")
        self.assertEqual(lines[1], "SCORE: ok")
        for heading in ("INVARIANTS: 7 pass, 0 fail", "AGAINST JOB 1: 0 worse past tolerance, 0 better, 0 changed that "
                        "are only reported", "RULES (what each decided; `decisions RUN --rule=NAME` lists them)",
                        "CHECKS: 2 noted, 0 failed", "SOURCES COMPARED (the subtitles' words against the transcript's)"):
            self.assertIn(heading, lines)
        self.assertEqual([line for line in lines if len(line) > 120], [])
        self.assertIn("  subtitles        5      5     0       1    2.00s     1            1            0       0      0",
                      lines)
        self.assertIn("  subtitles/subtitles        5               1          1    3.00s       5       1      1", lines)
        self.assertIn("  pass  subtitles              alignment.fit                0.9 >= 0.25", lines)
        self.assertIn("  disagreements 2 (different 1, only-written 1, only-heard 0); homophones 1; equal 2, spelling 0, "
                      "sound 0", lines)
        self.assertIn("SPEND: $0.0300: influence.subtitles.gloss $0.0200, transcribe.transcript $0.0100", lines)
        self.assertIn("  engines  the code's: pair = overlap-2", score.text(self.scored(1)).splitlines())
        self.assertIn("  transcript            song-window 1, song 2, join 1, declined 2 (opener 1, runs on 1), pause 1,",
                      lines)

    def test_json_is_the_scorecard(self):
        film(self.run).write()
        film(self.run, 2).write()
        code, out, _ = self.main("--json")
        c = json.loads(out)
        self.assertEqual((code, c["job"], c["against"]["job"], c["status"]), (0, 2, 1, 0))
        self.assertEqual(set(c), {"run", "job", "created", "state", "film", "lang", "target", "tr_language", "source",
                                  "variants", "engines", "git", "inputs", "sources", "translations", "rules", "checks",
                                  "compare", "spend", "invariants", "against", "status"})

    def test_a_run_or_a_job_that_is_not_there_says_so(self):
        film(self.run).write()
        out, err = io.StringIO(), io.StringIO()
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
            code = cli.main(["score", "nothing", f"--runs={self.runs}"])
        self.assertEqual((code, out.getvalue()), (1, ""))
        self.assertIn("no run 'nothing'", err.getvalue())
        code, out, err = self.main("--job=7")
        self.assertEqual((code, out), (1, ""))
        self.assertIn("film has no bundle for job 7 (it has: 1)", err)

    def test_a_run_is_named_or_given_by_its_directory(self):
        film(self.run).write()
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            code = cli.main(["score", str(self.run), "--json"])
        self.assertEqual((code, json.loads(out.getvalue())["run"]), (0, "film"))


if __name__ == "__main__":
    unittest.main()
