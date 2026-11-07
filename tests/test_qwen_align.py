"""Routing between Qwen and MMS, and grouping cues into Qwen's audio windows."""
import os
import unittest
from types import SimpleNamespace
from unittest.mock import patch

from learnsubs import qwen_align
from learnsubs.qwen_align import backend, windows


class BackendTest(unittest.TestCase):
    def test_backend_routes_nine_languages_to_qwen_and_the_rest_to_mms(self):
        with patch.dict(os.environ):
            os.environ.pop("LEARNSUBS_ALIGNER", None)
            for code in "zh ru en es ko pt ja fr de".split():
                self.assertEqual(backend(SimpleNamespace(code=code)), "qwen", code)
            for code in "ar hi ur fa tr he uk id sw mi".split():
                self.assertEqual(backend(SimpleNamespace(code=code)), "mms", code)
        self.assertEqual(set(qwen_align.QWEN_LANGUAGES), set("zh ru en es ko pt ja fr de".split()))

    def test_environment_forces_mms(self):
        with patch.dict(os.environ, {"LEARNSUBS_ALIGNER": "mms"}):
            self.assertEqual(backend(SimpleNamespace(code="fr")), "mms")


class WindowsTest(unittest.TestCase):
    def test_cues_group_into_windows_of_at_most_240_seconds_including_margins(self):
        spans = [(10.0 * i, 10.0 * i + 5) for i in range(100)]
        ws = windows(spans, 1100.0)
        self.assertGreater(len(ws), 1)
        for a, b, _ in ws:
            self.assertLessEqual(b - a, 240.0)
        indices = [i for _, _, idx in ws for i in idx]
        self.assertEqual(indices, list(range(100)))
        self.assertEqual([a for a, _, _ in ws], sorted(a for a, _, _ in ws))
        for a, b, idx in ws:
            self.assertEqual(a, max(0.0, spans[idx[0]][0] - 4))
            self.assertEqual(b, spans[idx[-1]][1] + 4)

    def test_a_cue_longer_than_the_cap_gets_its_own_window_clamped_to_the_audio(self):
        ws = windows([(0, 5), (10, 406), (405, 410)], 408.0)
        self.assertEqual(ws, [(0.0, 9.0, [0]), (6.0, 408.0, [1]), (401.0, 408.0, [2])])

    def test_cues_starting_after_the_audio_get_no_window(self):
        ws = windows([(0, 5), (500, 505)], 100.0)
        self.assertEqual(ws, [(0.0, 9.0, [0])])

    def test_overlapping_cues_stay_together_and_nothing_is_lost(self):
        ws = windows([(0, 5), (0, 5), (3, 8)], 100.0)
        self.assertEqual(ws, [(0.0, 12.0, [0, 1, 2])])


if __name__ == "__main__":
    unittest.main()
