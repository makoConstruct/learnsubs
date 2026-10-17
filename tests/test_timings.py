"""The selected original audio track survives export and the sealed archive copy.

Run without the ML pipeline dependencies:
    uv run --no-project --with pysubs2 --with cryptography python -m unittest discover -s tests
"""
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace

from learnsubs.sealed import seal, unseal
from learnsubs.text import clean_en
from learnsubs.timings import export


class AudioTrackTimingsTest(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.directory = Path(self.tmp.name)
        for side, text in (("src", "Bonjour"), ("en", "Hello")):
            (self.directory / f"{side}.srt").write_text(
                f"1\n00:00:01,000 --> 00:00:02,000\n{text}\n", encoding="utf-8"
            )
        self.lang = SimpleNamespace(code="fr", clean=clean_en)
        self.units = [{
            "id": 0, "start": 1, "end": 2,
            "src_words": [{"cue": 0, "surface": "Bonjour", "start": 1, "end": 2}],
            "en_words": [{"cue": 0, "surface": "Hello"}],
        }]

    def test_original_track_is_not_replaced_by_extracted_audio_track(self) -> None:
        for audio_track in (0, 7):
            for with_text in (False, True):
                with self.subTest(audio_track=audio_track, with_text=with_text):
                    timings, misses = export(
                        self.directory, self.lang, self.units, {"0": [[1]]},
                        with_text=with_text, audio_track=audio_track,
                    )
                    self.assertEqual(misses, [])
                    self.assertEqual(timings["audioTrack"], audio_track)
                    self.assertEqual("texts" in timings, with_text)
                    key = "12" * 32
                    opened = unseal(seal(timings, key), key)
                    self.assertEqual(opened, timings)
                    self.assertEqual(opened["audioTrack"], audio_track)

    def test_older_callers_do_not_get_invented_audio_metadata(self) -> None:
        for with_text in (False, True):
            with self.subTest(with_text=with_text):
                timings, misses = export(
                    self.directory, self.lang, self.units, {}, with_text=with_text
                )
                self.assertEqual(misses, [])
                self.assertNotIn("audioTrack", timings)


if __name__ == "__main__":
    unittest.main()
