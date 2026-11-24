"""What an audit looks up in a run (learnsubs/debug/query.py: decisions, disagreements, show) and how a job is read
(reading.py), on jobs written straight to disk (debug_fake.FakeJob)."""
import contextlib
import io
import json
import os
import tempfile
import unittest
from pathlib import Path

from learnsubs.debug import __main__ as cli
from learnsubs.debug import query, reading
from learnsubs.debug.tracks import item

from debug_fake import SUBTITLES, FakeJob, film

SONG = "song: one of 5 lines over 50 s that no line of the translation overlaps"


def rich(run_dir: Path, n: int = 1, **made) -> FakeJob:
    """debug_fake.film's job with what an audit reads: words with their times, scores and readings, the file's cues
    (the first had a speaker's label), a line the guard held and one that kept its cue, the translation's cuts, and
    the boundaries the transcript's making noted."""
    subtitles = [
        (1000, 3000, "今日はいい天気ですね", {"words": [("今日", 1000, 1500, 0.95), ("は", 1500, 1700, 0.9),
                                                   ("いい天気ですね", 1700, 3000, 0.4)]}),
        (3500, 5000, "どこへ行きますか", {"own": [3600, 5200], "shift_ms": -100, "framed": "words",
                                      "held": "before-cue", "found": [3100, 4600]}),
        (6000, 6300, "はい", {"framed": "cue: twin"}), *SUBTITLES[3:]]
    job = film(run_dir, n, subtitles=subtitles, **made)
    raw = [(1000, 3000, "今日はいい天気ですね", {"was": "（男）今日はいい天気ですね", "why": "label"}),
           (3600, 5200, "どこへ行きますか", {}), (6000, 6300, "はい", {}), (7000, 9500, "駅まで歩きます", {}),
           (8800, 10000, "ありがとう", {})]
    job.add(("read", "subtitles"), "subtitles.src.raw",
            [item(k, a, b, text, {"timeline": "file", **attrs}) for k, (a, b, text, attrs) in enumerate(raw)])
    words, lines = (job.put(stage, "subtitles")["tracks"][0]["items"] for stage in ("align", "source"))
    for k, line in enumerate(lines):
        line["from"] = [f"subtitles.src.raw/{k}"]
    words[0]["attrs"]["read"] = ["きょう", "kyou"]
    job.note("subtitles", "align.said", words=[{"cue": 1, "word": "行き", "said": "ゆき", "above": "ゆき"}])
    job.note("transcript", "transcribe.cuts", cuts=[
        {"t": 7000, "cue": 3, "start": 7000, "end": 10000, "text": "I walk there.\nThank you."},
        {"t": 8000, "cue": 4, "start": 8100, "end": 9000, "text": "Thank you."}])
    job.note("transcript", "transcribe.boundary", t=7050, why="translation", cut={"index": 0, "t": 7000})
    job.note("transcript", "transcribe.boundary", t=20000, why="punctuation")  # of a line left out as a song
    return job


class Temp(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.runs = Path(temp.name)
        self.run = self.runs / "film"

    def main(self, command, *args) -> tuple[int, str, str]:
        out, err = io.StringIO(), io.StringIO()
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
            code = cli.main([command, "film", f"--runs={self.runs}", *args])
        return code, out.getvalue(), err.getvalue()

    def read(self, n=None) -> reading.Reading:
        return reading.Reading(self.run, n)


class ReadingTest(Temp):
    def test_times_are_said_and_read_as_clocks(self):
        self.assertEqual([reading.clock(ms) for ms in (0, 950, 61234, 3600000 + 59960, None, -1500)],
                         ["0:00.0", "0:01.0", "1:01.2", "61:00.0", "?", "-0:01.5"])
        self.assertEqual((reading.clock(71820, 2), reading.clock(71820, 0), reading.span(1000, 2500)),
                         ("1:11.82", "1:12", "0:01.0-0:02.5"))
        self.assertEqual([reading.parse_clock(t) for t in ("14:20", "14:20.5", "1:02:03", "90", "0:07.25")],
                         [860000, 860500, 3723000, 90000, 7250])
        for bad in ("", "a:10", "1:2:3:4", "-5", "1:"):
            with self.subTest(bad), self.assertRaises(ValueError):
                reading.parse_clock(bad)

    def test_a_run_is_found_by_its_name_or_its_directory_and_its_newest_job_is_the_one_bundle_points_at(self):
        film(self.run).write()
        film(self.run, 3).write()
        self.assertEqual(reading.find("film", self.runs), self.run.resolve())
        self.assertEqual(reading.find(str(self.run)), self.run.resolve())
        with self.assertRaisesRegex(reading.NoRun, "no run 'other'"):
            reading.find("other", self.runs)
        self.assertEqual((reading.jobs(self.run), reading.newest(self.run), self.read().n), ([1, 3], 3, 3))
        os.remove(self.run / "bundle")
        os.symlink("bundle.1", self.run / "bundle")
        self.assertEqual((reading.newest(self.run), self.read().n, self.read(3).n), (1, 1, 3))
        with self.assertRaisesRegex(reading.NoRun, r"film has no bundle for job 2 \(it has: 1, 3\)"):
            self.read(2)

    def test_what_a_job_does_not_have_reads_as_empty(self):
        FakeJob(self.run, 1, variants=["transcript"]).write()
        r = self.read()
        self.assertEqual((r.items("transcript.src.lines"), r.data("transcribe", "transcript"), r.units("transcript", "gloss"),
                          r.comparison(), r.trace("subtitles"), r.stage("nothing")), ([], {}, [], None, [], None))
        self.assertEqual((query.decisions(r), query.disagreements(r), query.moment(r, 5000)), ([], None, []))
        for command, args in (("decisions", []), ("show", ["--at=0:05"])):
            self.assertEqual(self.main(command, *args)[0], 0, command)


class DecisionsTest(Temp):
    def setUp(self):
        super().setUp()
        rich(self.run).write()
        self.found = query.decisions(self.read())

    def of(self, rule, variant=None) -> list[dict]:
        return [d for d in self.found if d["rule"] == rule and variant in (None, d["variant"])]

    def test_every_rule_s_decisions_are_there_in_the_rules_order(self):
        counted = {}
        for d in self.found:
            key = (d["rule"], "/".join(p for p in (d["variant"], d["translation"]) if p))
            counted[key] = counted.get(key, 0) + 1
        self.assertEqual(counted, {
            ("repeat", "subtitles"): 1, ("sound-line", "subtitles"): 2, ("label", "subtitles"): 1,
            ("song-window", "transcript"): 1, ("song", "transcript"): 2, ("join", "transcript"): 1,
            ("translation-cut", "transcript"): 1, ("declined", "transcript"): 2, ("pause", "transcript"): 1,
            ("punctuation", "transcript"): 1, ("said", "subtitles"): 1, ("guard", "subtitles"): 1,
            ("frame", "subtitles"): 1, ("merge", "subtitles/subtitles"): 1, ("merge-refused", "subtitles/subtitles"): 1,
            ("merge-gap", "subtitles/subtitles"): 1, ("check", "subtitles"): 1})
        order = list(query.RULES)
        self.assertEqual([d["rule"] for d in self.found], sorted((d["rule"] for d in self.found), key=order.index))
        self.assertEqual(set(self.found[0]), {"rule", "reason", "variant", "translation", "t0", "t1", "text", "why",
                                              "values", "english", "side", "timeline"})

    def test_what_the_reader_did_to_a_line_has_the_file_s_text_and_the_english_over_it(self):
        self.assertEqual(self.of("label"), [{
            "rule": "label", "reason": None, "variant": "subtitles", "translation": None, "t0": 1000, "t1": 3000,
            "text": "（男）今日はいい天気ですね", "why": "shown as: 今日はいい天気ですね", "values": {},
            "english": ["Nice weather today."], "line": 0}])
        sounds = self.of("sound-line")
        self.assertEqual([(d["t0"], d["text"], d["english"], d["timeline"]) for d in sounds],
                         [(500, "（笑い声）", [], "file"), (5200, "うっ", [], "file")])
        # a line taken out under a line of the translation has that line as its English
        job = rich(self.run, 2)
        job.put("read", "subtitles")["tracks"][0]["items"].append(
            item(3, 3600, 3900, "ふう", {"side": "src", "why": "sounds", "timeline": "file"}))
        job.write()
        again = [d for d in query.decisions(self.read()) if d["rule"] == "sound-line"]
        self.assertEqual([(d["text"], d["english"]) for d in again][1], ("ふう", ["Where are you going?"]))

    def test_a_line_the_sync_dropped_is_a_sync_decision_with_its_text_where_it_would_have_gone_and_why(self):
        """Link Click S01E01's Bilibili file, moved 35.3 s: its promo's last line, 追番 拜托了 ("Please follow the
        show", raw 0:34.30-0:35.90), would have gone to -1.00..+0.60 s."""
        job = rich(self.run, 2)
        job.put("sync", "subtitles")["data"]["maps"] = [{
            "side": "src", "reference": "audio", "moved": True, "z0": 0.4,
            "segments": [{"t0": None, "t1": None, "lag_s": 35.3, "rate": 1.0, "z": 15.6}],
            "fit": {"rate": 1.0, "lag_s": 35.3, "z": 15.6, "z0": 0.4, "shift_s": 35.3},
            "dropped": [{"t0": 34300, "t1": 35900, "text": "追番 拜托了", "why": "before the audio", "at": [-1000, 600]},
                        {"t0": 20000, "t1": 21000, "text": "x", "why": "a stretch the audio lacks", "at": None}]}]
        job.write()
        found = [d for d in query.decisions(self.read()) if d["rule"] == "sync"]
        self.assertEqual([(d["reason"], d["t0"], d["t1"], d["text"], d["why"], d["values"], d.get("timeline"))
                          for d in found], [
            ("dropped", -1000, 600, "追番 拜托了", "before the audio", {"file": [34300, 35900]}, None),
            ("dropped", 20000, 21000, "x", "a stretch the audio lacks", {"file": [20000, 21000]}, "file"),
            ("moved", None, None, "the src file against the audio", None,
             {"rate": 1.0, "lag_s": 35.3, "z": 15.6, "z0": 0.4, "shift_s": 35.3, "segments": 1}, None)])
        code, out, _ = self.main("decisions", "--rule=sync")
        self.assertIn("== sync, subtitles: 3 (dropped 2, moved 1)\n", out)
        self.assertIn("  -0:01.0-0:00.6      [dropped] 追番 拜托了\n      before the audio\n"
                      "      on: file 0:34.30-0:35.90\n", out)

    def test_what_the_transcript_s_making_decided_has_both_pieces_and_the_values_it_was_made_on(self):
        self.assertEqual([(d["t0"], d["t1"], d["text"], d["why"]) for d in self.of("song")],
                         [(20000, 22000, "ラララ", SONG), (22000, 24000, "ラララ", SONG)])
        self.assertEqual([(d["reason"], d["t0"], d["t1"], d["values"]) for d in self.of("song-window")],
                         [("untranslated", 20000, 24000, {"seconds": 4.0, "lines": 2})])
        (join,) = self.of("join")
        self.assertEqual((join["t0"], join["t1"], join["text"], join["next"], join["why"], join["english"]),
                         (3600, 3800, "どこ", "へ行きますか？", "fragment: 0.20 s", ["line 1"]))
        opener, runs_on = self.of("declined")
        self.assertEqual((opener["reason"], opener["t0"], opener["text"], opener["next"], opener["why"]),
                         ("opener", 7500, "駅まで、", "歩きます。", "opener: 3 letters"))
        # the cut that wasn't made was for this line of the translation, which is its English
        self.assertEqual((opener["values"], opener["english"]),
                         ({"cut_ms": 7400, "cue": "I walk there. / Thank you.", "cue_start_ms": 7000},
                          ["I walk there. / Thank you."]))
        self.assertEqual((runs_on["reason"], runs_on["values"]["cue"]), ("runs on", "Thank you."))
        (pause,) = self.of("pause")  # the heard line at 3.6 s starts after a pause: 0.6 s after the line before's word
        self.assertEqual((pause["t0"], pause["text"], pause["next"], pause["values"], pause["english"], pause["line"]),
                         (3600, "今日はいい天気ですね。", "どこへ行きますか？", {"boundary_ms": 3600, "silence_before_s": 0.6},
                          ["line 1"], 1))
        (cut,) = self.of("translation-cut")
        self.assertEqual((cut["text"], cut["next"], cut["values"]["cue"], cut["values"]["cut_ms"]),
                         ("どこへ行きますか？", "駅まで歩きます。", "I walk there. / Thank you.", 7000))
        (split,) = self.of("punctuation")  # the line it started isn't in the source: it was left out as a song's
        self.assertEqual((split["t0"], split["next"], split["why"], split.get("line")),
                         (20000, "ラララ", "the line it started was left out of the source (song)", None))

    def test_what_alignment_decided_has_where_the_line_was_first_found(self):
        (guard,) = self.of("guard")
        self.assertEqual((guard["reason"], guard["t0"], guard["t1"], guard["text"], guard["english"], guard["values"]),
                         ("before-cue", 3500, 5000, "どこへ行きますか", ["Where are you going?"],
                          {"first_found": [3100, 4600], "own": [3600, 5200], "shift_ms": -100}))
        (frame,) = self.of("frame")
        self.assertEqual((frame["reason"], frame["text"], frame["english"]), ("cue: twin", "はい", ["gloss 2"]))
        (said,) = self.of("said")
        self.assertEqual((said["text"], said["values"], said["line"]), ("どこへ行きますか", {"word": "行き", "said": "ゆき"}, 1))

    def test_a_merge_has_both_units_texts_and_the_answers(self):
        (made,) = self.of("merge")
        self.assertEqual((made["translation"], made["reason"], made["t0"], made["t1"], made["values"]),
                         ("subtitles", "crossed", 7000, 10000, {"units": [3, 4], "into": 3, "answers": [[0.6, 0.9]]}))
        (refused,) = self.of("merge-refused")
        self.assertEqual((refused["reason"], refused["text"], refused["english"], refused["values"]),
                         ("one-sided", "今日はいい天気ですね | どこへ行きますか", ["Nice weather today. | Where are you going?"],
                          {"units": [0, 1], "answers": [0.1, 0.6], "gap_s": 0.5, "together_s": 4.0}))
        (check,) = self.of("check")
        self.assertEqual((check["reason"], check["text"], check["values"]["value"], check["threshold"], check["stage"]),
                         ("pass", "alignment.fit", 0.9, 0.25, "align"))

    def test_the_command_lists_them_by_rule_with_the_english_under_each(self):
        code, out, err = self.main("decisions")
        self.assertEqual((code, err), (0, ""))
        self.assertEqual(out.splitlines()[0], "film job 1: 20 decisions of 17 rules")
        self.assertIn("\n== guard, subtitles: 1 (before-cue 1)\n"
                      "   a supplied line whose words were looked for again, held to its cue or off a neighbour "
                      "(ctc/engine.py)\n"
                      "  0:03.5-0:05.0       [before-cue] どこへ行きますか\n"
                      "      en: Where are you going?\n"
                      "      on: first_found 0:03.10-0:04.60; own 0:03.60-0:05.20; shift_ms -100\n", out)
        self.assertIn("  0:07.5              [opener] 駅まで、  ->  歩きます。\n"
                      "      en: I walk there. / Thank you.\n"
                      "      opener: 3 letters\n"
                      '      on: cut 0:07.40; cue "I walk there. / Thank you."; cue_start 0:07.00\n', out)
        self.assertIn("\n== merge-gap, subtitles/subtitles: 1 (gap 1)\n"
                      "   two units not asked about: too far apart (influence.merge_crossed)\n"
                      "   (--rule=merge-gap lists them)\n", out)
        self.assertIn("  0:00.5-0:00.9 (file) （笑い声）\n", out)

    def test_one_rule_s_or_one_source_s_decisions_can_be_asked_for(self):
        code, out, _ = self.main("decisions", "--rule=merge-gap")
        self.assertEqual(code, 0)
        self.assertIn("  0:03.5-0:06.3       [gap] どこへ行きますか | はい\n      en: Where are you going? | \n", out)
        code, out, _ = self.main("decisions", "--rule=declined", "--json")
        got = json.loads(out)
        self.assertEqual((got["run"], got["job"], [d["reason"] for d in got["decisions"]]),
                         ("film", 1, ["opener", "runs on"]))
        code, out, _ = self.main("decisions", "--variant=transcript", "--json")
        self.assertEqual({d["variant"] for d in json.loads(out)["decisions"]}, {"transcript"})

    def test_a_rule_that_is_not_there_lists_the_rules_there_are(self):
        code, out, err = self.main("decisions", "--rule=songs")
        self.assertEqual((code, out), (1, ""))
        lines = err.splitlines()
        self.assertEqual(lines[0], "film job 1 has no decision of a rule 'songs'. The rules it has:")
        self.assertEqual([line.split()[:2] for line in lines[1:]], [
            ["repeat", "1"], ["sound-line", "2"], ["label", "1"], ["song-window", "1"], ["song", "2"], ["join", "1"],
            ["translation-cut", "1"], ["declined", "2"], ["pause", "1"], ["punctuation", "1"], ["said", "1"],
            ["guard", "1"], ["frame", "1"], ["merge", "1"], ["merge-refused", "1"], ["merge-gap", "1"], ["check", "1"]])

    def test_what_a_rule_measured_and_the_limit_it_met_are_listed_where_the_trace_has_them(self):
        """A line of sounds kept with the translation line that is its own; a pause's own measure; an opener's."""
        job = rich(self.run, 2)
        job.put("read", "subtitles")["data"]["read"] = [{"side": "tr", "lines": 4, "kept": []}, {"side": "src", "lines": 5, "kept": [
            {"t0": 6000, "t1": 6300, "text": "はい", "by": "uncovered", "share": 0.4, "limit": {"share": 0.5},
             "tr": {"t0": 5900, "t1": 6400, "text": "- Go!\n- Yes."}},
            {"t0": 50000, "t1": 51000, "text": "ああ", "by": "not lined up", "share": 0.31, "limit": {"share": 0.5}}]}]
        next(n for n in job.traces["transcript"] if n.get("why") == "pause")["pause"] = {
            "s": 1.2, "after": "sentence", "limit": 1.0}
        job.put("transcribe", "transcript")["data"]["declined"][0].update(
            measured={"letters": 3, "gap_s": 0.4}, limits={"letters": 3, "gap_s": 1.0})
        job.write()
        found = query.decisions(self.read())
        own, apart = [d for d in found if d["rule"] == "sound-kept"]
        self.assertEqual(own, {
            "rule": "sound-kept", "reason": "uncovered", "variant": "subtitles", "translation": None, "t0": 6000,
            "t1": 6300, "text": "はい", "why": None, "values": {"share": 0.4, "translation_at": [5900, 6400]},
            "english": ["- Go! / - Yes."], "threshold": {"share": 0.5}, "line": 2})
        # one that is no line of the source as it is shown has the file's times, and the English over them
        self.assertEqual((apart["reason"], apart["t0"], apart["values"], apart["threshold"], apart["timeline"], apart["english"]),
                         ("not lined up", 50000, {"share": 0.31}, {"share": 0.5}, "file", []))
        (pause,) = [d for d in found if d["rule"] == "pause"]
        self.assertEqual((pause["values"], pause["threshold"]),
                         ({"boundary_ms": 3600, "pause_s": 1.2, "after": "sentence"}, {"pause_s": 1.0}))
        opener = next(d for d in found if d["rule"] == "declined")
        self.assertEqual((opener["values"]["letters"], opener["values"]["gap_s"], opener["threshold"]),
                         (3, 0.4, {"letters": 3, "gap_s": 1.0}))
        code, out, _ = self.main("decisions")
        self.assertIn("\n== sound-kept, subtitles: 2 (uncovered 1, not lined up 1)\n"
                      "   a supplied line of sounds alone that was kept: a translation line is its own, or the "
                      "translation covers too little to tell (ingest.sounds_alone)\n"
                      "  0:06.0-0:06.3       [uncovered] はい\n"
                      "      en: - Go! / - Yes.\n"
                      '      on: share 0.4; translation_at 0:05.90-0:06.40; threshold {"share": 0.5}\n', out)
        self.assertIn('      on: boundary 0:03.60; pause_s 1.2; after "sentence"; threshold {"pause_s": 1.0}\n', out)
        self.assertIn('      on: cut 0:07.40; cue "I walk there. / Thank you."; cue_start 0:07.00; letters 3; gap_s 0.4; '
                      'threshold {"letters": 3, "gap_s": 1.0}\n', out)

    def test_a_note_of_a_kind_no_rule_reads_is_listed_under_its_kind(self):
        job = rich(self.run, 2)
        job.note("transcript", "transcribe.inside", t0=3600, t1=5000, text="どこへ", next="行きますか？",
                 why="a pause inside: 1.20 s", gap_s=1.2, words=list(range(9)))
        job.write()
        (new,) = [d for d in query.decisions(self.read()) if d["rule"] == "transcribe.inside"]
        self.assertEqual(new, {
            "rule": "transcribe.inside", "reason": None, "variant": "transcript", "translation": None, "t0": 3600,
            "t1": 5000, "text": "どこへ", "why": "a pause inside: 1.20 s", "values": {"gap_s": 1.2, "words": "9 items"},
            "english": ["line 1"], "next": "行きますか？"})
        code, out, _ = self.main("decisions", "--rule=transcribe.inside")
        self.assertEqual(code, 0)
        self.assertIn("  0:03.6-0:05.0       どこへ  ->  行きますか？\n      en: line 1\n      a pause inside: 1.20 s\n"
                      '      on: gap_s 1.2; words "9 items"\n', out)
        self.assertEqual(self.main("decisions", "--rule=nothing")[2].splitlines()[-1].split()[:2], ["transcribe.inside", "1"])

    def test_the_reader_s_and_the_pairing_s_newer_rules_are_described(self):
        # Alice and Steve S01E01 0:16.7: a cue of a music tag alone, dropped for having no words; a translation line
        # only of notes in brackets, taken for on-screen text; and one joined to the source line under it
        job = rich(self.run, 2)
        job.put("read", "subtitles")["tracks"][0]["items"].append(
            item(3, 16667, 17667, "[♪ \"Livin' Thing\" playing]", {"side": "src", "why": "no-words", "timeline": "file"}))
        job.put("transcribe", "transcript")["data"]["on_screen"] = [
            {"cue": 4, "start": 30000, "end": 31000, "text": "（來電：麥克）"}]  # "(Caller: Mike)"
        job.note("subtitles", "pair.bracketed", t0=30000, t1=31000, text="（來電：麥克）", why="joined", share=0.8)
        job.write()
        found = {d["rule"]: d for d in query.decisions(self.read())}
        for rule in ("no-words", "on-screen", "pair.bracketed"):
            self.assertTrue(query.RULES.get(rule), rule)
        self.assertIn("only notes in brackets", found["on-screen"]["why"])
        self.assertIn("only notes in brackets", query.RULES["on-screen"])
        self.assertEqual(found["no-words"]["text"], "[♪ \"Livin' Thing\" playing]")

    def test_a_transcript_line_left_out_as_sounds_or_latin_letters_is_described(self):
        # Another World's transcript at 7:44 and 1:16: "Yes." and 嗯 "mm", no line of the translation over either
        job = rich(self.run, 2)
        dropped = next(t for t in job.put("transcribe", "transcript")["tracks"] if t["id"] == "transcript.dropped")
        dropped["items"] += [
            item(2, 464150, 469150, "Yes.", {"why": "latin: all in Latin letters, in a language not written in them, "
                                                    "that no line of the translation overlaps"}),
            item(3, 76151, 76351, "嗯。", {"why": "cry: sounds alone that no line of the translation overlaps"})]
        job.write()
        found = query.decisions(self.read())
        for rule, text in (("latin", "Yes."), ("cry", "嗯。")):
            self.assertTrue(query.RULES.get(rule), rule)
            self.assertEqual([d["text"] for d in found if d["rule"] == rule], [text])
        rows = query.moment(self.read(), 76200, 1000, "transcript")
        self.assertEqual([x["what"] for x in rows if x["text"].endswith("嗯。")], ["dropped"])  # not a decision too

    def test_a_job_whose_trace_is_gone_still_has_what_its_bundle_says(self):
        for v in ("subtitles", "transcript"):
            (self.run / "job.1" / v / "trace.jsonl").unlink()
        rules = {d["rule"] for d in query.decisions(self.read())}
        self.assertEqual(rules & {"pause", "said", "translation-cut"}, set())
        self.assertLessEqual({"label", "guard", "song", "join", "declined", "merge"}, rules)


def changed(run_dir: Path, n: int = 2) -> FakeJob:
    """rich's job after a change to the pipeline, not yet written. Against rich's own: two more lines of sounds are
    taken out (ふう, and a second うっ at 40 s), a cut that ran on is no longer declined, the guard holds its line for
    another reason, the heard line at 3.6 s starts 50 ms later, and the supplied line はい is shown as はい！."""
    job = rich(run_dir, n)
    dropped = job.put("read", "subtitles")["tracks"][0]["items"]
    dropped += [item(3, 3600, 3900, "ふう", {"side": "src", "why": "sounds", "timeline": "file"}),
                item(4, 40000, 40400, "うっ", {"side": "src", "why": "sounds", "timeline": "file"})]
    heard = job.put("transcribe", "transcript")["data"]
    heard["declined"] = heard["declined"][:1]
    lines = job.put("source", "subtitles")["tracks"][0]["items"]
    lines[1]["attrs"]["held"] = "next-line"
    lines[2]["text"] = "はい！"
    for unit in job.put("pair", "subtitles", "subtitles")["tracks"][2]["items"][1:3]:
        unit["attrs"]["src_text"] = unit["attrs"]["src_text"].replace("はい", "はい！")
    line = job.put("source", "transcript")["tracks"][0]["items"][1]
    line["t0"], line["attrs"]["own"] = 3650, [3650, 5000]
    next(n for n in job.traces["transcript"] if n.get("why") == "pause")["t"] = 3650
    return job


class VocabularyTest(Temp):
    """A film's own words as vocab.py notes them (vocab.offset, vocab.names, vocab.respelt, vocab.words), with what
    Link Click S01E01 and S01E02 gave, on the fake film's times: the rules names-offset, name, respelt and word."""

    def setUp(self):
        super().setUp()
        job = rich(self.run)
        job.note("transcript", "vocab.offset", ms=-60, pile=17, rest=3, names=9)
        job.note("transcript", "vocab.names", names=[
            {"name": "林真", "by": "translation", "spelt": "Lin Zhen", "places": 4},
            {"name": "单雨", "by": "translation", "spelt": "Shan Yu", "places": 1, "read": "shànyǔ"},
            {"name": "香花草", "by": "model", "places": 11}],
            declined=[{"name": "夏林面馆", "why": "holds the name 夏林"}])
        job.note("transcript", "vocab.respelt", lines=[
            {"line": 5, "t0": 3600, "t1": 5000, "text": "林震，可真有你的。", "now": "林真，可真有你的。", "names": [["林震", "林真"]]}],
            left=[{"line": 7, "t0": 7050, "t1": 9000, "text": "林震，", "now": "林真，", "names": [["林震", "林真"]],
                   "why": "the transcriber's words don't write the line once"}])
        job.note("transcript", "vocab.words", words=[
            {"word": "床戏", "places": 1, "line": "你说的有戏不会指的是床戏吧", "t0": 1100, "t1": 3000, "parts": ["床戏"], "by": "model",
             "said": ["one", "one"]},
            {"word": "这张", "places": 12, "line": "这张是EMMA前天晚上十点", "t0": 3600, "t1": 5000, "parts": ["这", "张"], "by": "model",
             "said": ["split", "split"]},
            {"word": "这新", "places": 2, "line": "先让我看看这新的夜间模式拍没拍清楚", "t0": 7050, "t1": 9000,
             "parts": ["这", "新"], "by": "frequency", "said": ["split", "one"], "edge": 261791},
            {"word": "剧透", "places": 2, "line": "剧透可耻", "t0": 7050, "t1": 9000, "parts": ["剧透"], "by": "frequency",
             "said": [None, None], "edge": 4703}])
        job.write()
        self.found = [d for d in query.decisions(self.read()) if d["rule"] in ("names-offset", "name", "respelt", "word")]

    def of(self, rule) -> list[dict]:
        return [d for d in self.found if d["rule"] == rule]

    def test_each_is_a_decision_of_its_rule_before_alignments(self):
        self.assertEqual([d["rule"] for d in self.found], ["names-offset"] + ["name"] * 4 + ["respelt"] * 2 + ["word"] * 4)
        self.assertEqual({d["variant"] for d in self.found}, {"transcript"})
        order = list(query.RULES)
        self.assertLess(order.index("punctuation"), order.index("names-offset"))
        self.assertLess(order.index("word"), order.index("said"))
        self.assertNotIn("vocab.names", {d["rule"] for d in query.decisions(self.read())})  # not left to its kind's name

    def test_the_offset_is_said_with_its_pile_and_the_next_densest(self):
        (offset,) = self.of("names-offset")
        self.assertEqual(offset["values"], {"offset_s": -0.06, "pile": 17, "rest": 3, "names": 9})

    def test_a_name_has_its_evidence_and_a_declined_one_why(self):
        self.assertEqual([(d["reason"], d["text"], d["values"], d["english"], d["why"]) for d in self.of("name")], [
            ("translation", "林真", {"spelt": "Lin Zhen", "places": 4, "read": None}, ["Lin Zhen"], None),
            ("translation", "单雨", {"spelt": "Shan Yu", "places": 1, "read": "shànyǔ"}, ["Shan Yu"], None),
            ("model", "香花草", {"spelt": None, "places": 11, "read": None}, [], None),
            ("declined", "夏林面馆", {}, [], "holds the name 夏林")])

    def test_a_line_respelt_has_both_texts_and_the_english_over_it(self):
        made, left = self.of("respelt")
        self.assertEqual((made["reason"], made["t0"], made["t1"], made["text"], made["next"], made["english"],
                          made["values"]),
                         (None, 3600, 5000, "林震，可真有你的。", "林真，可真有你的。", ["line 1"], {"names": [["林震", "林真"]]}))
        self.assertEqual((left["reason"], left["why"]), ("left", "the transcriber's words don't write the line once"))

    def test_a_guessed_word_has_its_verdict_its_parts_and_the_line_it_is_in(self):
        self.assertEqual([(d["reason"], d["text"], d.get("next"), d["why"], d["values"], d["english"]) for d in self.of("word")], [
            ("one word", "床戏", None, "in: 你说的有戏不会指的是床戏吧", {"places": 1, "said": ["one", "one"], "edge": None},
             ["line 0"]),
            ("split", "这张", "这|张", "in: 这张是EMMA前天晚上十点", {"places": 12, "said": ["split", "split"], "edge": None},
             ["line 1"]),
            # the two askings differed, and the free rule decided
            ("split, by frequency", "这新", "这|新", "in: 先让我看看这新的夜间模式拍没拍清楚",
             {"places": 2, "said": ["split", "one"], "edge": 261791}, ["line 2"]),
            ("one word, by frequency", "剧透", None, "in: 剧透可耻", {"places": 2, "said": [None, None], "edge": 4703},
             ["line 2"])])

    def test_they_are_listed_and_counted_under_their_rules(self):
        code, out, _ = self.main("decisions", "--rule=word")
        self.assertEqual(code, 0)
        self.assertIn("== word, transcript: 4 (one word 1, split 1, split, by frequency 1, one word, by frequency 1)\n", out)
        self.assertIn("[split] 这张  ->  这|张\n      en: line 1\n      in: 这张是EMMA前天晚上十点\n      on: places 12; said [\"split\", \"split\"]\n", out)
        code, out, _ = self.main("decisions", "--rule=name")
        self.assertIn("[translation] 单雨\n      en: Shan Yu\n      on: spelt \"Shan Yu\"; places 1; read \"shànyǔ\"\n", out)
        self.assertIn("[declined] 夏林面馆\n      holds the name 夏林\n", out)
        code, out, _ = self.main("decisions", "--rule=respelt")
        self.assertIn("林震，可真有你的。  ->  林真，可真有你的。\n      en: line 1\n      on: names [[\"林震\", \"林真\"]]\n", out)
        code, out, _ = self.main("decisions", "--rule=names-offset")
        self.assertIn("on: offset_s -0.06; pile 17; rest 3; names 9\n", out)
        from learnsubs.debug import score
        counted = score.rules(self.read(), query.decisions(self.read()))["transcript"]
        self.assertEqual({rule: counted[rule]["n"] for rule in ("names-offset", "name", "respelt", "word")},
                         {"names-offset": 1, "name": 4, "respelt": 2, "word": 4})
        self.assertEqual(counted["name"]["by"], {"translation": 2, "model": 1, "declined": 1})
        code, out, _ = self.main("score")
        self.assertIn("name 4 (translation 2, model 1, declined 1)", out.replace("\n" + " " * 24, " "))

    def test_a_word_split_shows_at_its_moment(self):
        rows = [row["text"] for row in query.moment(self.read(), 4000, 1000, "transcript") if row["what"] == "decision"]
        self.assertIn("word [split]: 这张  ->  这|张", rows)
        self.assertIn("respelt: 林震，可真有你的。  ->  林真，可真有你的。", rows)


class GlossNameTest(Temp):
    """The form the gloss gave each of the film's names (gloss.names, gloss._names): one decision of the rule
    gloss-name each, with how it was decided. Made-up names."""

    def test_each_name_is_a_decision_with_its_form(self):
        job = rich(self.run)
        job.note("transcript", "gloss.names", names=[{"name": "阿明", "form": "Ah Ming", "how": "3 of 3"},
                                                     {"name": "大頭", "form": "Big Head", "how": "2 of 3"},
                                                     {"name": "程大文", "form": "Cheng Dawen", "how": "spelt"}])
        job.write()
        found = [d for d in query.decisions(self.read()) if d["rule"] == "gloss-name"]
        self.assertEqual([(d["reason"], d["text"], d["translation"], d["values"], d["english"]) for d in found], [
            ("3 of 3", "阿明", "gloss", {"form": "Ah Ming"}, ["Ah Ming"]),
            ("2 of 3", "大頭", "gloss", {"form": "Big Head"}, ["Big Head"]),
            ("spelt", "程大文", "gloss", {"form": "Cheng Dawen"}, ["Cheng Dawen"])])
        self.assertNotIn("gloss.names", {d["rule"] for d in query.decisions(self.read())})  # not left to its kind's name
        order = list(query.RULES)
        self.assertLess(order.index("word"), order.index("gloss-name"))


class RespeltByTranslationTest(Temp):
    """A Cantonese transcript's name written as its Chinese translation writes it (vocab.as_translated, heard_as), on
    a made-up film: 雲牙村 heard for the village 雲芽村, and 堅持 "persist" for 健次 (Kenji) left as heard; with the
    names and terms the translation writes (人鬼 "human-ghost", which it quotes)."""

    def setUp(self):
        super().setUp()
        job = rich(self.run)
        job.note("transcript", "vocab.names", names=[
            {"name": "人鬼", "by": "translation", "how": ["model", "quotes"], "places": 2}],
            declined=[{"name": "好餓", "by": "translation", "how": ["quotes"], "why": "quoted once"}])
        job.note("transcript", "vocab.respelt", lines=[
            {"line": 0, "t0": 1100, "t1": 3000, "text": "我哋要去雲牙村。", "now": "我哋要去雲芽村。",
             "names": [["雲牙村", "雲芽村"]], "by": "translation", "as": ["我們要去雲芽村。"]}], left=[
            {"line": 2, "t0": 3600, "t1": 5000, "text": "堅持，你喺邊度？", "now": "健次，你喺邊度？",
             "names": [["堅持", "健次"]], "by": "translation", "as": ["健次，你在哪裡？"], "why": "a dictionary word"}])
        job.write()

    def test_a_name_or_term_of_the_translation_says_how_it_gave_it(self):
        found = [(d["reason"], d["text"], d["values"], d["why"])
                 for d in query.decisions(self.read()) if d["rule"] == "name"]
        self.assertEqual(found, [
            ("translation", "人鬼", {"spelt": None, "places": 2, "read": None, "how": ["model", "quotes"]}, None),
            ("declined", "好餓", {"by": "translation", "how": ["quotes"]}, "quoted once")])

    def test_a_place_left_as_heard_says_why(self):
        (d,) = [d for d in query.decisions(self.read()) if d["rule"] == "respelt" and d["reason"] == "left"]
        self.assertEqual((d["text"], d["next"], d["why"], d["values"]),
                         ("堅持，你喺邊度？", "健次，你喺邊度？", "a dictionary word",
                          {"names": [["堅持", "健次"]], "as": ["健次，你在哪裡？"]}))

    def test_it_says_it_followed_the_translation_and_its_line(self):
        (d,) = [d for d in query.decisions(self.read()) if d["rule"] == "respelt" and d["reason"] != "left"]
        self.assertEqual((d["reason"], d["text"], d["next"], d["values"]),
                         ("translation", "我哋要去雲牙村。", "我哋要去雲芽村。",
                          {"names": [["雲牙村", "雲芽村"]], "as": ["我們要去雲芽村。"]}))


class AgainstTest(Temp):
    """decisions RUN --against: what a job decides that the job before didn't, and what it no longer does."""

    def setUp(self):
        super().setUp()
        rich(self.run).write()
        changed(self.run).write()
        self.delta = query.diff(query.decisions(self.read(2)), query.decisions(self.read(1)))

    def said(self, group) -> list[tuple]:
        return [(d["rule"], d["reason"], d["t0"], d["text"]) for d in self.delta[group]]

    def test_a_decision_only_the_newer_job_makes_is_made_and_one_only_the_older_made_is_unmade(self):
        self.assertEqual(self.said("made"), [
            ("sound-line", None, 3600, "ふう"), ("sound-line", None, 40000, "うっ"),
            ("guard", "next-line", 3500, "どこへ行きますか")])
        self.assertEqual(self.said("unmade"), [
            ("declined", "runs on", 8000, "歩き"), ("guard", "before-cue", 3500, "どこへ行きますか")])
        # each is the whole decision, with its English and the values it was made on
        self.assertEqual(self.delta["made"][0]["english"], ["Where are you going?"])
        self.assertEqual(self.delta["unmade"][1]["values"]["first_found"], [3100, 4600])

    def test_a_decision_made_again_is_the_same_however_its_time_moved(self):
        self.assertEqual(self.delta["same"], 16)
        moved = [d for group in ("made", "unmade") for d in self.delta[group] if d["rule"] == "pause"]
        self.assertEqual(moved, [])  # the pause's line starts 50 ms later: the same decision, on the same two texts

    def test_of_a_text_decided_on_more_often_the_one_far_from_any_before_is_the_one_made(self):
        # うっ was taken out once, at 5.2 s, and now twice: the one at 40 s is new, not the one that was there
        self.assertEqual([d["t0"] for d in self.delta["made"] if d["text"] == "うっ"], [40000])

    def test_a_decision_at_the_same_place_on_a_text_that_changed_is_neither_made_nor_unmade(self):
        self.assertEqual([(c["was"]["rule"], c["was"]["text"], c["now"]["text"]) for c in self.delta["changed"]], [
            ("frame", "はい", "はい！"), ("merge-gap", "どこへ行きますか | はい", "どこへ行きますか | はい！")])

    def test_the_counts_are_by_rule(self):
        rows = {(c["rule"], c["variant"], c["translation"]): (c["made"], c["unmade"], c["changed"], c["same"])
                for c in self.delta["counts"]}
        self.assertEqual(rows["sound-line", "subtitles", None], (2, 0, 0, 2))
        self.assertEqual(rows["guard", "subtitles", None], (1, 1, 0, 0))
        self.assertEqual(rows["declined", "transcript", None], (0, 1, 0, 1))
        self.assertEqual(rows["frame", "subtitles", None], (0, 0, 1, 0))
        self.assertEqual(rows["pause", "transcript", None], (0, 0, 0, 1))
        self.assertEqual(sum(made + unmade + text + same for made, unmade, text, same in rows.values()), 3 + 2 + 2 + 16)

    def test_the_same_job_against_itself_makes_and_unmakes_nothing(self):
        found = query.decisions(self.read(1))
        delta = query.diff(found, found)
        self.assertEqual((delta["made"], delta["unmade"], delta["changed"], delta["same"]), ([], [], [], len(found)))

    def test_the_command_says_the_counts_first_and_then_each_decision(self):
        code, out, err = self.main("decisions", "--against=prev")
        self.assertEqual((code, err), (0, ""))
        lines = out.splitlines()
        self.assertEqual(lines[:8], [
            "film job 2 against job 1: 3 decisions made, 2 unmade, 2 the same on a text that changed, 16 the same",
            "",
            "rule              of                      made  unmade  text changed   same",
            "sound-line        subtitles                  2       0             0      2",
            "declined          transcript                 0       1             0      1",
            "guard             subtitles                  1       1             0      0",
            "frame             subtitles                  0       0             1      0",
            "merge-gap         subtitles/subtitles        0       0             1      0"])
        self.assertEqual(lines[8:11], [
            "the same in both: repeat 1, label 1, song-window 1, song 2, join 1, translation-cut 1, pause 1, punctuation 1,",
            "                  said 1, merge 1, merge-refused 1, check 1", ""])
        self.assertIn("\n== guard, subtitles: 1 made, 1 unmade\n"
                      "   a supplied line whose words were looked for again, held to its cue or off a neighbour "
                      "(ctc/engine.py)\n"
                      " made:\n"
                      "  0:03.5-0:05.0       [next-line] どこへ行きますか\n"
                      "      en: Where are you going?\n"
                      "      on: first_found 0:03.10-0:04.60; own 0:03.60-0:05.20; shift_ms -100\n"
                      " unmade:\n"
                      "  0:03.5-0:05.0       [before-cue] どこへ行きますか\n"
                      "      en: Where are you going?\n"
                      "      on: first_found 0:03.10-0:04.60; own 0:03.60-0:05.20; shift_ms -100\n", out)
        self.assertIn("\n== frame, subtitles: 1 the same on a text that changed\n"
                      "   a line that kept its cue's time, not its words' (frames.by_words)\n"
                      " the same, on a text that changed:\n"
                      "  0:06.0-0:06.3       [cue: twin] はい\n"
                      "      now: はい！\n"
                      "      en: gloss 2\n", out)
        self.assertIn("\n== declined, transcript: 0 made, 1 unmade\n", out)
        self.assertNotIn("== pause", out)  # nothing of it changed
        self.assertEqual([line for line in lines[:12] if len(line) > 120], [])

    def test_one_rule_s_changes_or_another_job_can_be_asked_for(self):
        code, out, _ = self.main("decisions", "--against=1", "--rule=sound-line")
        self.assertEqual(code, 0)
        self.assertEqual(out.splitlines()[0], "film job 2 against job 1: 2 decisions made, 0 unmade, 0 the same on a text "
                                              "that changed, 2 the same (rule sound-line)")
        self.assertIn(" made:\n  0:03.6-0:03.9 (file) ふう\n      en: Where are you going?\n  0:40.0-0:40.4 (file) うっ\n", out)
        self.assertNotIn("guard", out)
        code, out, _ = self.main("decisions", "--against=prev", "--variant=transcript", "--json")
        got = json.loads(out)
        self.assertEqual((got["run"], got["job"], got["against"], got["same"], got["differs"]), ("film", 2, 1, 8, []))
        self.assertEqual(([d["rule"] for d in got["made"]], [d["rule"] for d in got["unmade"]], got["changed"]),
                         ([], ["declined"], []))
        self.assertEqual(got["counts"][0], {"rule": "song-window", "variant": "transcript", "translation": None,
                                            "made": 0, "unmade": 0, "changed": 0, "same": 1})
        code, out, err = self.main("decisions", "--against=prev", "--rule=sound-line", "--job=1")
        self.assertEqual((code, out), (1, ""))
        self.assertIn("film job 1 has no job before it to compare with", err)
        code, _, err = self.main("decisions", "--against=prev", "--rule=songs")
        self.assertEqual(code, 1)
        self.assertIn("neither film job 2 nor job 1 has a decision of a rule 'songs'. The rules they have:", err)

    def test_jobs_made_from_different_inputs_are_not_compared(self):
        changed(self.run, 3).write()
        job = rich(self.run, 4, film="/films/b.mkv")
        job.write()
        code, out, err = self.main("decisions", "--against=prev")
        self.assertEqual((code, out), (1, ""))
        self.assertIn("film job 4 and job 3 were made from different inputs, and are not compared:\n"
                      "  the film file: '/films/a.mkv', then '/films/b.mkv'", err)


class DisagreementsTest(Temp):
    def setUp(self):
        super().setUp()
        rich(self.run).write()

    def test_the_real_disagreements_have_both_words_both_lines_and_the_english(self):
        found = query.disagreements(self.read())
        self.assertEqual(found, [
            {"kind": "only-written", "notes": [], "group": None, "t0": 1700, "t1": 3000, "written": "いい天気ですね",
             "heard": None, "dt_ms": None, "score": 0.4, "line": 2, "sung": False, "subtitles_line": "はい",
             "transcript_line": "今日はいい天気ですね。", "english": ["gloss 2"]},
            {"kind": "different", "notes": ["homophone"], "group": None, "t0": 3500, "t1": 9000, "written": "どこへ行きますか",
             "heard": "駅まで歩きます。", "dt_ms": 50, "score": 0.9, "line": 3, "sung": False,
             "subtitles_line": "駅まで歩きます",
             "transcript_line": "駅まで歩きます。", "english": ["I walk there. Thank you."]}])

    def test_a_pair_on_a_lyric_line_says_it_is_sung(self):
        job = rich(self.run, 2)
        job.comparison["lines"] = [{"line": 3, "sung": True}]
        job.write()
        self.assertEqual([(d["line"], d["sung"]) for d in query.disagreements(self.read())], [(2, False), (3, True)])
        code, out, _ = self.main("disagreements")
        self.assertEqual(out.splitlines()[0], "film job 2: 2 pairs (only-written 1, different 1), 1 of them on lyric "
                                              "lines (sung)")
        self.assertIn("dt +50 ms, score 0.9, homophone, sung\n", out)

    def test_pairs_are_asked_for_by_kind_or_by_note(self):
        kinds = lambda **asked: [d["kind"] for d in query.disagreements(self.read(), **asked)]
        self.assertEqual(kinds(kinds=["only-written"]), ["only-written"])
        self.assertEqual(kinds(note="homophone"), ["different"])
        self.assertEqual(kinds(kinds=["only-heard"]), [])
        # an equal pair has a note too (the same word in another script), and is in the job's own comparison
        job = rich(self.run, 2)
        job.comparison["pairs"][0]["notes"] = ["script"]
        job.write()
        self.assertEqual(kinds(note="script"), ["equal"])
        self.assertEqual(kinds(note="script", kinds=["different"]), [])

    def test_the_command_prints_each_pair_under_its_time(self):
        code, out, err = self.main("disagreements")
        self.assertEqual((code, err), (0, ""))
        self.assertEqual(out.splitlines()[0], "film job 1: 2 pairs (only-written 1, different 1)")
        self.assertIn("\n  0:03.5-0:09.0       different    written どこへ行きますか  /  heard 駅まで歩きます。   "
                      "dt +50 ms, score 0.9, homophone\n"
                      "      subtitles : 駅まで歩きます\n"
                      "      transcript: 駅まで歩きます。\n"
                      "      en        : I walk there. Thank you.\n", out)
        code, out, _ = self.main("disagreements", "--kind=only-written", "--json")
        self.assertEqual([d["written"] for d in json.loads(out)["disagreements"]], ["いい天気ですね"])
        code, out, _ = self.main("disagreements", "--note=homophone")
        self.assertEqual(out.splitlines()[0], "film job 1: 1 pairs (different 1)")
        with self.assertRaises(SystemExit), contextlib.redirect_stderr(io.StringIO()):
            self.main("disagreements", "--kind=equal")

    def test_without_the_job_s_own_comparison_the_bundle_s_tracks_are_read(self):
        job = rich(self.run, 2)
        job.add(("compare",), "compare.disagreements", [
            item(0, 3500, 9000, "どこへ行きますか / 駅まで歩きます。",
                 {"kind": "different", "written": "どこへ行きますか", "heard": "駅まで歩きます。", "line": 3, "dt_ms": 50,
                  "score": 0.9, "shift_ms": 0, "notes": ["homophone"]},
                 ["subtitles.src.words/3", "transcript.src.words/2"])])
        job.write()
        (self.run / "job.2" / "compare.json").unlink()
        found = query.disagreements(self.read())
        self.assertEqual([(d["kind"], d["written"], d["heard"], d["notes"], d["subtitles_line"]) for d in found],
                         [("different", "どこへ行きますか", "駅まで歩きます。", ["homophone"], "駅まで歩きます")])

    def test_a_run_whose_sources_were_not_compared_says_so(self):
        job = FakeJob(self.run, 2, variants=["transcript"])
        job.source("transcript", [(1000, 2000, "はい")])
        job.write()
        code, out, err = self.main("disagreements")
        self.assertEqual((code, out), (1, ""))
        self.assertIn("film job 2: its two sources weren't compared", err)


class ShowTest(Temp):
    def setUp(self):
        super().setUp()
        rich(self.run).write()

    def rows(self, at, around=1500, variant=None) -> list[tuple]:
        return [(x["t0"], x["what"], x["variant"], x["text"]) for x in query.moment(self.read(), at, around, variant)]

    def test_everything_within_the_span_is_listed_in_time_order(self):
        rows = self.rows(4000, 600)  # 3.4 to 4.6 s
        self.assertEqual(rows, [
            # a decision about two units is at the first's start, and is listed while the second is in the span
            (1000, "decision", "subtitles", "merge-refused [one-sided] (subtitles): 今日はいい天気ですね | どこへ行きますか"),
            (3500, "line", "subtitles", "どこへ行きますか"),
            (3500, "translation", "subtitles", "Where are you going?"),
            (3500, "translation", "subtitles", "gloss 1"),
            (3500, "unit", "subtitles", "どこへ行きますか  =  Where are you going?"),
            (3500, "unit", "subtitles", "どこへ行きますか  =  gloss 1"),
            (3500, "page", "subtitles", ""), (3500, "page", "subtitles", ""),
            (3500, "compare", None, "different: written どこへ行きますか / heard 駅まで歩きます。"),
            (3500, "decision", "subtitles", "said: どこへ行きますか"),
            (3500, "decision", "subtitles", "guard [before-cue]: どこへ行きますか"),
            (3600, "cue", "subtitles", "どこへ行きますか"),
            (3600, "line", "transcript", "どこへ行きますか？"),
            (3600, "translation", "transcript", "line 1"), (3600, "translation", "transcript", "gloss 1"),
            (3600, "unit", "transcript", "どこへ行きますか？  =  line 1"),
            (3600, "unit", "transcript", "どこへ行きますか？  =  gloss 1"),
            (3600, "page", "transcript", ""), (3600, "page", "transcript", ""),
            (3600, "decision", "transcript", "pause: 今日はいい天気ですね。  ->  どこへ行きますか？"),
            (3600, "decision", "transcript", "join: どこ  ->  へ行きますか？")])
        self.assertEqual(self.rows(40000), [])
        self.assertEqual({v for _, _, v, _ in self.rows(4000, 600, "transcript")}, {"transcript"})

    def test_a_source_line_has_its_words_and_its_english_under_it(self):
        found = {(x["what"], x["variant"], x["t0"]): x for x in query.moment(self.read(), 2000, 1500)}
        line = found["line", "subtitles", 1000]
        self.assertEqual(line["detail"], [
            "words: 今日[1.00-1.50 0.95 きょう]  は[1.50-1.70 0.90]  いい天気ですね[1.70-3.00 0.40]",
            "en (subtitles): Nice weather today.", "en (gloss): gloss 0"])
        self.assertEqual(line["id"], "subtitles.src.lines/0")
        cue = found["cue", "subtitles", 1000]
        self.assertEqual(cue["detail"], ["changed (label): the file has （男）今日はいい天気ですね", "read as line 0"])
        self.assertEqual(found["dropped", "subtitles", 500]["detail"], ["why: sounds"])
        held = {(x["what"], x["variant"], x["t0"]): x for x in query.moment(self.read(), 4000, 600)}["line", "subtitles", 3500]
        self.assertEqual(held["detail"][0], "own cue 0:03.6-0:05.2; shift -100 ms; held (before-cue), first found "
                                            "0:03.1-0:04.6")
        short = {(x["what"], x["variant"], x["t0"]): x for x in query.moment(self.read(), 6000, 200)}["line", "subtitles", 6000]
        self.assertEqual(short["detail"], ["framed by cue: twin", "words: はい[6.00-6.30 0.90]", "en (gloss): gloss 2"])

    def test_a_moved_file_s_cues_are_where_its_sync_put_them_beside_the_lines_they_became(self):
        """Link Click's Bilibili files were moved 35.3 s onto the audio: their cues were listed at their own times, 35 s
        from the lines read from them. A cue the sync dropped is where it would have gone, and says why: the promo's
        last line 追番 拜托了 ("Please follow the show"), raw 0:34.30-0:35.90."""
        job = rich(self.run, 2)
        [raw] = [t for t in job.put("read", "subtitles")["tracks"] if t["id"] == "subtitles.src.raw"]
        for i in raw["items"]:
            i["t0"], i["t1"] = i["t0"] + 35300, i["t1"] + 35300
        raw["items"].append(item(len(raw["items"]), 34300, 35900, "追番 拜托了", {"timeline": "file"}))
        job.put("sync", "subtitles")["data"]["maps"] = [{
            "side": "src", "reference": "audio", "moved": True,
            "segments": [{"t0": None, "t1": None, "lag_s": 35.3, "rate": 1.0, "z": 15.6}],
            "dropped": [{"t0": 34300, "t1": 35900, "text": "追番 拜托了", "why": "before the audio", "at": [-1000, 600]}]}]
        job.write()
        found = {(x["what"], x["t0"]): x for x in query.moment(self.read(), 1000, 1000, "subtitles")}
        self.assertEqual(found["cue", 1000]["detail"], ["changed (label): the file has （男）今日はいい天気ですね",
                                                       "read as line 0", "in the file at 0:36.3-0:38.3"])
        self.assertEqual((found["cue", 1000]["t1"], found["line", 1000]["t1"]), (3000, 3000))
        promo = found["cue", -1000]
        self.assertEqual((promo["t1"], promo["text"], promo["detail"]), (600, "追番 拜托了", [
            "dropped by the sync: before the audio", "in the file at 0:34.3-0:35.9"]))
        self.assertFalse([x for x in found.values() if x["text"].startswith("sync")])  # the cue's row says it
        self.assertEqual([x["t0"] for x in query.moment(self.read(), 36000, 1000, "subtitles") if x["what"] == "cue"], [])

    def test_the_command_prints_the_rows_with_what_is_under_each(self):
        code, out, err = self.main("show", "--at=0:02", "--span=1.5", "--variant=subtitles")
        self.assertEqual((code, err), (0, ""))
        lines = out.splitlines()
        self.assertEqual(lines[0], "film job 1, 0:00.5 to 0:03.5: 19 rows")
        at = lines.index("0:03.5-0:05.0       decision    subtitles             guard [before-cue]: どこへ行きますか")
        self.assertEqual(lines[at + 1], "                    first_found 0:03.10-0:04.60; own 0:03.60-0:05.20; shift_ms -100")
        at = lines.index("0:01.0-0:03.0       line        subtitles             今日はいい天気ですね")
        self.assertEqual(lines[at + 1:at + 4], [
            "                    words: 今日[1.00-1.50 0.95 きょう]  は[1.50-1.70 0.90]  いい天気ですね[1.70-3.00 0.40]",
            "                    en (subtitles): Nice weather today.", "                    en (gloss): gloss 0"])
        self.assertIn("0:01.0-0:03.0       cue         file                  今日はいい天気ですね", lines)
        self.assertIn("0:01.0-0:03.0       translation subtitles/subtitles   Nice weather today.", lines)
        code, out, _ = self.main("show", "--at=0:04", "--span=0.6", "--json")
        got = json.loads(out)
        self.assertEqual((got["at"], got["span_ms"], len(got["rows"])), (4000, 600, 21))
        with self.assertRaises(SystemExit), contextlib.redirect_stderr(io.StringIO()):
            self.main("show", "--at=soon")


if __name__ == "__main__":
    unittest.main()
