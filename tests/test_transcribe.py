"""Offline transcription checks: subtitle hints never substitute for speech evidence."""
import json
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

import numpy as np

from learnsubs import transcribe
from learnsubs.text import Cue


class SpeechTranscriptionTest(unittest.TestCase):
    def test_dialogue_cues_rescue_quiet_speech_but_not_surrounding_silence(self):
        with patch.object(transcribe, "detect_speech", return_value=(np.zeros(60 * 16000), [])):
            chunks, speech = transcribe.speech_chunks(Path("unused.wav"), 60,
                cues=[Cue(10000, 11000, "A quiet reply"), Cue(20000, 30000, "[music]")])
        self.assertEqual(chunks, [(9.6, 11.4)])
        self.assertEqual(speech, [])

    def test_english_cues_do_not_send_silence_to_whisper(self):
        with tempfile.TemporaryDirectory() as temp:
            d = Path(temp)
            speech = [{"start": 10.0, "end": 11.0}]
            with patch.object(transcribe, "speech_chunks", return_value=([(9.6, 11.4)], speech)), \
                    patch.object(transcribe.subprocess, "run", return_value=SimpleNamespace(stdout="60")), \
                    patch.object(transcribe, "transcribe_clip", return_value={"segments": [], "words": []}) as clip:
                transcribe.transcribe_section(d, SimpleNamespace(code="ja"), [Cue(0, 1000, "Episode title")])
            self.assertEqual([(c.args[2], c.args[3]) for c in clip.call_args_list], [(9.6, 11.4)])

    def test_silence_filter_keeps_real_thanks_and_removes_only_unsupported_cues(self):
        speech = [{"start": 2.0, "end": 3.0}]
        real = {"start": 1.9, "end": 3.1, "text": "ありがとうございました。", "avg_logprob": -0.2}
        fake = {"start": 4.0, "end": 5.0, "text": "ありがとうございました。"}
        result = transcribe.filter_silence({
            "segments": [real, fake],
            "words": [{"start": 2, "end": 3, "word": "thanks"}, {"start": 4, "end": 5, "word": "thanks"}],
            "cost": 0.1,
        }, speech)
        self.assertEqual(result["segments"], [real])
        self.assertEqual(result["words"], [{"start": 2, "end": 3, "word": "thanks"}])
        self.assertEqual(result["filtered_segments"], [fake])
        self.assertEqual(result["cost"], 0.1)

    def test_either_audio_or_provided_dialogue_can_support_a_segment(self):
        segments = [{"start": a, "end": a + 0.5, "text": "はい"} for a in (1, 3, 5)]
        result = transcribe.filter_silence({"segments": segments, "words": []},
            [{"start": 1, "end": 2}], [{"start": 3, "end": 4}])
        self.assertEqual(result["segments"], segments[:2])
        # A cue just after a hallucination must not legitimize the preceding silent gap.
        self.assertFalse(transcribe.supported(2.5, 2.95, [], [{"start": 3, "end": 4}]))

    def test_refiltering_can_restore_original_segments_and_word_timestamps(self):
        original = {"segments": [{"start": 1, "end": 2, "text": "はい"}],
                    "words": [{"start": 1.1, "end": 1.8, "word": "はい"}]}
        filtered = transcribe.filter_silence(original, [])
        restored = transcribe.filter_silence(filtered, [{"start": 1, "end": 2}])
        self.assertEqual(restored["segments"], original["segments"])
        self.assertEqual(restored["words"], original["words"])

    def test_split_cue_in_an_unsupported_gap_is_not_written(self):
        import re
        with tempfile.TemporaryDirectory() as temp:
            d = Path(temp)
            result = {"segments": [{"start": 1, "end": 5, "text": "ありがとう。ありがとうございました。"}],
                      "words": [], "speech": [{"start": 1, "end": 2}], "subtitle_support": [], "cost": 0}
            lang = SimpleNamespace(hallucinations=re.compile("never-match"))
            with patch.object(transcribe, "transcribe_section", return_value=result), \
                    patch.object(transcribe, "sentence_cues", return_value=[
                        (1, 2, "ありがとう。"), (4, 5, "ありがとうございました。")]):
                transcribe.whisper_srt(d, lang)
            text = (d / "src.srt").read_text()
            self.assertIn("ありがとう。", text)
            self.assertNotIn("ありがとうございました。", text)

    def test_old_cached_transcript_is_checked_without_paying_for_transcription_again(self):
        with tempfile.TemporaryDirectory() as temp:
            d = Path(temp)
            (d / "whisper.json").write_text(json.dumps({"segments": [
                {"start": 4, "end": 5, "text": "ありがとうございました。"}], "words": [], "cost": 0.2}))
            with patch.object(transcribe, "speech_chunks", return_value=([], [])), \
                    patch.object(transcribe.subprocess, "run", return_value=SimpleNamespace(stdout="60")), \
                    patch.object(transcribe, "transcribe_clip") as clip:
                result = transcribe.transcribe_section(d, SimpleNamespace(code="ja"), [])
            clip.assert_not_called()
            self.assertEqual(result["segments"], [])
            self.assertEqual(len(result["filtered_segments"]), 1)
            self.assertEqual(json.loads((d / "whisper.json").read_text()), result)

    def test_generated_source_cannot_validate_itself_and_changed_support_rechecks_cache(self):
        with tempfile.TemporaryDirectory() as temp:
            d = Path(temp)
            (d / "src.srt").write_text("1\n00:00:04,000 --> 00:00:05,000\nありがとうございました。\n")
            original = {"segments": [{"start": 4, "end": 5, "text": "ありがとうございました。"}],
                        "words": [{"start": 4.1, "end": 4.9, "word": "ありがとうございました"}], "cost": 0.2}
            (d / "whisper.json").write_text(json.dumps(original))
            lang = SimpleNamespace(code="ja")
            with patch.object(transcribe, "speech_chunks", return_value=([], [])), \
                    patch.object(transcribe.subprocess, "run", return_value=SimpleNamespace(stdout="60")), \
                    patch.object(transcribe, "transcribe_clip") as clip:
                unsupported = transcribe.transcribe_section(d, lang)
                self.assertEqual(unsupported["segments"], [])
                provided = transcribe.transcribe_section(d, lang, [Cue(4000, 5000, "Thank you")])
                self.assertEqual(provided["words"], original["words"])
                unsupported_again = transcribe.transcribe_section(d, lang, [])
                self.assertEqual(unsupported_again["segments"], [])
                self.assertEqual(unsupported_again["raw_words"], original["words"])
            clip.assert_not_called()


if __name__ == "__main__":
    unittest.main()
