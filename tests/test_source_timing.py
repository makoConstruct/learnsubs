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


if __name__ == "__main__":
    unittest.main()
