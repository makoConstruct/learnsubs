"""ASR timestamps are inherited, never acoustically refined or interpolated."""
import json
import os
import sys
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

from learnsubs import langs, source_timing
from learnsubs.ctc import models
from learnsubs.text import Cue, Word


def word(text):
    return Word(text, text, "", "", "")


class SourceTimingTests(unittest.TestCase):
    def test_default_section_runner_routes_by_supplied_subtitles_not_cached_transcripts(self):
        from learnsubs import extract, __main__ as runner
        cfg = {"sources": {"asr": {"lang": "fr", "src_sub_stream": None},
                           "native": {"lang": "fr", "src_subs": "native.srt"}},
               "sections": [{"name": "generated", "source": "asr"}, {"name": "provided", "source": "native"}]}
        with patch.object(extract, "load_config", return_value=cfg), \
                patch("sys.argv", ["learnsubs", "--only=align"]), \
                patch.object(source_timing, "asr_section") as asr, \
                patch.dict("sys.modules", {"learnsubs.align": SimpleNamespace(
                    make_aligner=lambda lang, remote=True, force=None: "mms",
                    align_section=lambda *args: native.append(args))}):
            native = []
            runner.main()
        self.assertEqual(asr.call_args.args[0], Path("work/generated"))
        self.assertEqual(len(native), 1)
        self.assertEqual(native[0][1], Path("work/provided"))

    def test_a_transcript_the_aligner_timed_is_timed_by_the_section_runner_as_any_transcript(self):
        # Cantonese's (Lang.times "aligner"): its words were timed as it was transcribed (transcribe_section), and its
        # lines are timed from them as a French transcript's are, with no aligner made
        from learnsubs import extract, __main__ as runner
        cfg = {"sources": {"yue": {"lang": "yue", "src_sub_stream": None}, "fr": {"lang": "fr", "src_sub_stream": None}},
               "sections": [{"name": "cantonese", "source": "yue"}, {"name": "french", "source": "fr"}]}
        timed = []
        with patch.object(extract, "load_config", return_value=cfg), \
                patch("sys.argv", ["learnsubs", "--only=align"]), \
                patch.object(source_timing, "asr_section", lambda d, lang: timed.append(("asr_section", d.name))), \
                patch.dict("sys.modules", {"learnsubs.align": SimpleNamespace(
                    make_aligner=lambda lang, remote=True, force=None: timed.append("make_aligner"))}):
            runner.main()
        self.assertEqual(timed, [("asr_section", "cantonese"), ("asr_section", "french")])

    def test_local_makes_the_section_runner_time_a_transcript_s_words_on_this_machine(self):
        # Cantonese's words are timed by the aligner as it is transcribed (extract's transcript_srt, transcribe's
        # transcribe_section): with --local, on the CPU, as supplied subtitles are; else by the CTC app, made when
        # needed. A French transcript has its transcriber's times: no aligner either way.
        from learnsubs import extract, transcribe, __main__ as runner
        cfg = {"sources": {"yue": {"lang": "yue", "src_sub_stream": None, "movie": "m.mkv", "src_audio_stream": 1},
                           "fr": {"lang": "fr", "src_sub_stream": None, "movie": "m.mkv", "src_audio_stream": 1}},
               "sections": [{"name": "cantonese", "source": "yue", "start": 0, "end": 10},
                            {"name": "french", "source": "fr", "start": 0, "end": 10}]}
        for flags, want in (([], [None, None]), (["--local"], ["mms on the CPU", None])):
            for stage in ("extract", "transcribe"):
                with self.subTest(flags=flags, stage=stage), tempfile.TemporaryDirectory() as temp:
                    given = []
                    stub = SimpleNamespace(make_aligner=lambda lang, remote=True, force=None:
                                           "mms on the CPU" if not remote else "mms on the CTC app")
                    with patch.object(extract, "load_config", return_value=cfg), \
                            patch.object(transcribe, "load_config", return_value=cfg), \
                            patch.object(extract, "WORK", Path(temp)), patch.object(transcribe, "WORK", Path(temp)), \
                            patch.object(extract, "sh"), patch("sys.argv", ["learnsubs", f"--only={stage}", *flags]), \
                            patch.object(transcribe, "transcript_srt",
                                         lambda d, lang, prompt=None, aligner=None: given.append(aligner)), \
                            patch.object(transcribe, "transcribe_section",
                                         lambda d, lang, cues, aligner=None: given.append(aligner) or
                                         {"audio": "src_full.wav", "cost": 0.0}), \
                            patch.dict("sys.modules", {"learnsubs.align": stub}), patch("builtins.print"):
                        runner.main()
                    self.assertEqual(given, want)

    def test_model_flag_sets_the_environment_switch(self):
        from learnsubs import __main__ as runner
        seen = []
        with patch("sys.argv", ["learnsubs", "--only=align", "--model=reazon-ja"]), patch.dict("os.environ"), \
                patch.object(source_timing, "main", lambda: seen.append(os.environ.get(models.ENV))):
            runner.main()
        self.assertEqual(seen, ["reazon-ja"])

    def test_a_model_flag_without_equals_exits_instead_of_naming_a_section(self):
        from learnsubs import __main__ as runner
        seen = []
        with patch("sys.argv", ["learnsubs", "--only=align", "--model", "reazon-ja"]), patch.dict("os.environ"), \
                patch.object(source_timing, "main", lambda: seen.append(sys.argv)), \
                self.assertRaises(SystemExit) as exit:
            runner.main()
        self.assertEqual(exit.exception.code, "use --model=KEY")
        self.assertEqual(seen, [])

    def test_split_and_joined_learner_words_inherit_complete_provider_intervals(self):
        units = [(Cue(1000, 4000, "ありがとうございます"), [word("ありがとう"), word("ございます")]),
                 (Cue(5000, 6000, "C'est"), [word("C'est")])]
        provider = [
            {"word": "ありがとうございます", "start": 1.1234, "end": 3.8765},
            {"word": "C'", "start": 5.1, "end": 5.2},
            {"word": "est", "start": 5.3, "end": 5.8},
        ]
        stats = source_timing.inherit_timestamps(units, provider)
        self.assertEqual([(w.start, w.end) for _, ws in units for w in ws],
                         [(1.1234, 3.8765), (1.1234, 3.8765), (5.1, 5.8)])
        self.assertEqual(stats["timed_words"], 3)

    def test_repeated_occurrences_and_split_provider_words_keep_their_owners(self):
        units = [(Cue(1000, 2000, "oui"), [word("oui")]),
                 (Cue(2000, 3000, "oui"), [word("oui")]),
                 (Cue(4000, 4500, "日本"), [word("日本")]),
                 (Cue(4500, 5000, "語"), [word("語")])]
        source_timing.inherit_timestamps(units, [
            {"word": "oui", "start": 1.1, "end": 1.8},
            {"word": "oui", "start": 2.1, "end": 2.8},
            {"word": "日本語", "start": 4., "end": 5.},
        ])
        self.assertEqual([(w.start, w.end) for _, ws in units for w in ws],
                         [(1.1, 1.8), (2.1, 2.8), (4., 5.), (4., 5.)])

    def test_ambiguous_missing_or_different_text_stays_untimed(self):
        units = [(Cue(0, 2000, "oui"), [word("oui")]),
                 (Cue(3000, 4000, "cat"), [word("cat")]),
                 (Cue(5000, 6000, "missing"), [word("missing")])]
        stats = source_timing.inherit_timestamps(units, [
            {"word": "oui", "start": .1, "end": .5},
            {"word": "oui", "start": 1., "end": 1.5},
            {"word": "dog", "start": 3., "end": 4.},
            {"word": "missing", "start": None, "end": None},
        ])
        self.assertTrue(all(w.start is None and w.end is None for _, ws in units for w in ws))
        self.assertEqual(stats["untimed_words"], 3)
        self.assertEqual(stats["invalid_provider_words"], 1)

    def test_letters_inside_another_asr_word_are_not_a_matching_occurrence(self):
        for cue_text, provider_text in (("he", "the"), ("oui", "fouine"), ("the", "there")):
            with self.subTest(cue=cue_text, provider=provider_text):
                units = [(Cue(0, 1000, cue_text), [word(cue_text)])]
                stats = source_timing.inherit_timestamps(units, [
                    {"word": provider_text, "start": .1, "end": .9}])
                self.assertEqual(stats["timed_words"], 0)
                self.assertIsNone(units[0][1][0].start)

    def test_unrelated_later_text_cannot_justify_a_partial_provider_token(self):
        units = [(Cue(0, 1000, "the"), [word("the")]), (Cue(5000, 6000, "re"), [word("re")])]
        stats = source_timing.inherit_timestamps(units, [{"word": "there", "start": .1, "end": .9}])
        self.assertEqual(stats["timed_words"], 0)

    def test_partial_match_inside_an_invalid_provider_interval_stays_untimed(self):
        units = [(Cue(0, 1000, "the"), [word("the")]), (Cue(0, 1000, "re"), [word("re")])]
        stats = source_timing.inherit_timestamps(units, [
            {"word": "start", "start": .1, "end": .2},
            {"word": "there", "start": None, "end": None},
            {"word": "end", "start": .8, "end": .9},
        ])
        self.assertEqual(stats["timed_words"], 0)
        self.assertEqual(stats["invalid_provider_words"], 1)

    def test_a_mismatched_continuation_cannot_justify_a_partial_token(self):
        units = [(Cue(0, 1000, "the"), [word("the")]), (Cue(0, 1000, "red"), [word("red")])]
        stats = source_timing.inherit_timestamps(units, [{"word": "there", "start": .1, "end": .9}])
        self.assertEqual(stats["timed_words"], 0)

    def test_events_are_not_speech_and_invalid_times_are_never_written(self):
        for bad in (float("nan"), float("inf"), -1, None):
            units = [(Cue(0, 1000, "bonjour"), [word("bonjour")])]
            stats = source_timing.inherit_timestamps(units, [
                {"word": "bonjour", "start": bad, "end": .8},
                {"word": "bonjour", "type": "audio_event", "start": .1, "end": .8},
            ])
            self.assertIsNone(units[0][1][0].start)
            self.assertEqual(stats["timed_words"], 0)

    def test_file_output_preserves_cues_readings_and_provenance_without_the_aligner(self):
        with tempfile.TemporaryDirectory() as tmp:
            d = Path(tmp)
            (d / "src.srt").write_text("1\n00:00:01,000 --> 00:00:02,000\nBonjour\n", encoding="utf-8")
            (d / "transcript.json").write_text(json.dumps({
                "model": "elevenlabs/scribe-v2", "words": [{"word": "Bonjour", "start": 1.12, "end": 1.83}],
                "segments": [{"text": "Bonjour", "start": 1, "end": 2}],
            }))
            with patch.dict("sys.modules", {"learnsubs.align": None, "learnsubs.ctc.engine": None}):
                source_timing.asr_section(d, langs.get("fr"))
            result = json.loads((d / "src_aligned.json").read_text())
            self.assertEqual(result["timing"]["method"], "asr")
            self.assertEqual(result["timing"]["model"], "elevenlabs/scribe-v2")
            self.assertEqual(len(result["timing"]["transcript_sha256"]), 64)
            self.assertEqual(result["cues"][0]["offset"], 0)
            # The line runs from its first word to its last (frames.by_words), where its segment ran from 1 s to 2 s.
            self.assertEqual((result["cues"][0]["start"], result["cues"][0]["end"]), (1.12, 1.83))
            self.assertEqual(result["cues"][0]["words"][0]["start"], 1.12)
            self.assertEqual(result["cues"][0]["words"][0]["end"], 1.83)
            from learnsubs.transcribe import compare
            summary, _ = compare(d, langs.get("fr"))
            self.assertIsNone(summary["mean_align_conf"])
            json.dumps(summary, allow_nan=False)


def heard(text, start, step=0.2):
    """The transcriber's words for `text`, a character each (as it gives Chinese), `step` s apart; marks have none."""
    letters = [c for c in text if c.isalnum()]
    return [{"word": c, "start": round(start + k * step, 3), "end": round(start + k * step + 0.08, 3)}
            for k, c in enumerate(letters)]


class RespellTests(unittest.TestCase):
    """A transcript line whose name is written another way (vocab.py): the transcriber's words under it are rewritten
    with it, so the line's words still find their times. Lines of Link Click S01E02's transcript: the transcriber
    wrote Lin Zhen as 林真, 林震, 林珍 and 林臻."""

    def test_the_words_under_the_line_are_rewritten_and_keep_their_times(self):
        words = heard("林震，可真有你的。", 1082.4) + heard("林震", 1090.0)  # You're a genius, Lin Zhen!
        before = [(w["start"], w["end"]) for w in words]
        self.assertTrue(source_timing.respell(words, 1082395, 1087033, "林震，可真有你的。", "林真，可真有你的。"))
        self.assertEqual("".join(w["word"] for w in words), "林真可真有你的林震")  # the later line's 林震 is its own
        self.assertEqual([(w["start"], w["end"]) for w in words], before)
        units = [(Cue(1082395, 1087033, "林真，可真有你的。"), [word("林真，"), word("可"), word("真"), word("有"), word("你"), word("的。")])]
        stats = source_timing.inherit_timestamps(units, words)
        self.assertEqual((stats["timed_words"], stats["untimed_words"]), (6, 0))
        self.assertEqual((units[0][1][0].start, units[0][1][0].end), (1082.4, 1082.68))

    def test_a_word_of_several_letters_is_rewritten_in_place(self):
        words = [{"word": "林震，", "start": 712.76, "end": 713.0}]
        self.assertTrue(source_timing.respell(words, 712760, 713040, "林震，", "林真，"))
        self.assertEqual(words, [{"word": "林真，", "start": 712.76, "end": 713.0}])

    def test_a_line_not_written_once_in_the_words_under_it_changes_nothing(self):
        twice = heard("林震", 712.76, step=0.05) + heard("林震", 712.9, step=0.05)
        missing = heard("林真", 712.76)
        for words in (twice, missing, []):
            was = json.dumps(words)
            self.assertFalse(source_timing.respell(words, 712760, 713040, "林震，", "林真，"))
            self.assertEqual(json.dumps(words), was)

    def test_only_a_text_of_as_many_letters_can_take_its_place(self):
        words = heard("林震", 712.76)
        self.assertFalse(source_timing.respell(words, 712760, 713040, "林震，", "林真真，"))
        self.assertFalse(source_timing.respell(words, 712760, 713040, "林震，", "林震。"))  # nothing to rewrite
        self.assertEqual("".join(w["word"] for w in words), "林震")


if __name__ == "__main__":
    unittest.main()
