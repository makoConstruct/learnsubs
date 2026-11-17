"""The signs a job is given (the `signs` input, web/src/lib/subs/signs.ts): read, and put on the timeline their
layer uses."""
import json
import tempfile
import unittest
from pathlib import Path

from learnsubs import sync
from learnsubs.signs import FROMS, MAX_SIGNS_BYTES, placed, read_signs

INF = float("inf")


class ReadSignsTest(unittest.TestCase):
    def setUp(self):
        self.d = Path(self.enterContext(tempfile.TemporaryDirectory()))

    def read(self, value):
        path = self.d / "signs.json"
        path.write_text(json.dumps(value), encoding="utf-8")
        return read_signs(path)

    def test_each_language_s_origin_and_signs(self):
        self.assertEqual(FROMS, ("audio", "src_subs", "tr_subs"))
        self.assertEqual(MAX_SIGNS_BYTES, 2 * 2 ** 20)
        given = {"en": {"from": "tr_subs", "signs": [[1000, 2000.5, "Mom"], [1000, 1000, "Breaking News 🚪"]]},
                 "ja": {"from": "audio", "signs": []}, "yue": {"from": "src_subs", "signs": [[0, 1, "字"]]}}
        self.assertEqual(self.read(given), ({"en": ("tr_subs", [[1000, 2000.5, "Mom"], [1000, 1000, "Breaking News 🚪"]]),
                                             "ja": ("audio", []), "yue": ("src_subs", [[0, 1, "字"]])}, []))
        self.assertEqual(self.read({}), ({}, []))

    def test_a_malformed_set_is_left_out_naming_its_language_the_others_kept(self):
        good, kept = [1000, 2000, "Mom"], {"fr": {"from": "audio", "signs": [[5000, 6000, "Gare"]]}}
        cases = [
            *(({key: {"from": "audio", "signs": [good]}}, repr(key)[:40])
              for key in ("EN", "en-US", "e", "engl", "x" * 10_000)),
            *(({"en": entry}, "en signs aren't from one of audio, src_subs, tr_subs") for entry in (
                [good], {"signs": [good]}, {"from": "subs", "signs": [good]}, {"from": "audio"},
                {"from": "audio", "signs": {}})),
            *(({"en": {"from": "audio", "signs": [good, cue]}}, "en signs aren't each") for cue in (
                [1000, 2000], [1000, 2000, "Mom", 1], "Mom", [2000, 1000, "Mom"],
                [None, 2000, "Mom"], ["1000", 2000, "Mom"], [True, 2000, "Mom"], [1000, INF, "Mom"],
                [float("nan"), 2000, "Mom"], [1000, 2000, ""], [1000, 2000, None], [1000, 2000, ["Mom"]],
                [1000, 2000, "\ud800"], [1000, 2000, "a\udc00"])),
        ]
        for value, why in cases:
            with self.subTest(value=str(value)[:80]):
                sets, left_out = self.read({**value, **kept})
                self.assertEqual(sets, {"fr": ("audio", [[5000, 6000, "Gare"]])})
                [reason] = left_out
                self.assertIn(why, reason)
                self.assertLessEqual(len(reason), 100)

    def test_an_input_not_by_language_raises(self):
        for value in ([], "en", None, 1, [{"en": {"from": "audio", "signs": []}}]):
            with self.subTest(value=value), self.assertRaises(ValueError):
                self.read(value)

    def test_a_file_that_isn_t_json_raises(self):
        path = self.d / "signs.json"
        path.write_bytes(b"\xff{")
        with self.assertRaises(ValueError):
            read_signs(path)
        path.write_text("{", encoding="utf-8")
        with self.assertRaises(ValueError):
            read_signs(path)


class PlacedTest(unittest.TestCase):
    def test_signs_go_as_cues_do_the_ones_mostly_before_the_audio_dropped(self):
        """2 s late: a sign whose middle maps before 0 is dropped, one starting before it clamped (TimeMap.apply)."""
        m = sync.TimeMap([sync.Segment(-INF, INF, 1.0, 2_000)], set(), 0, 0)
        self.assertEqual(placed([[0, 1000, "B"], [1000, 5000, "C"], [3000, 4000, "A"]], m),
                         ([[0, 3000, "C"], [1000, 2000, "A"]], 1))

    def test_the_result_is_in_order_of_start(self):
        """Two parts with a cut between: a later sign can land before an earlier one."""
        m = sync.TimeMap([sync.Segment(-INF, 10_000, 1.0, 0), sync.Segment(10_000, INF, 1.0, 5_000)])
        self.assertEqual(placed([[9_000, 9_500, "A"], [12_000, 13_000, "B"]], m),
                         ([[7_000, 8_000, "B"], [9_000, 9_500, "A"]], 0))

    def test_without_a_map_signs_stay_as_they_are(self):
        self.assertEqual(placed([[3000, 4000, "A"], [1000, 2000.5, "B"]], None),
                         ([[1000, 2000.5, "B"], [3000, 4000, "A"]], 0))
        self.assertEqual(placed([], None), ([], 0))


if __name__ == "__main__":
    unittest.main()
