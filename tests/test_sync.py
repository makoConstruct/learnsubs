"""Coarse sync: subtitles far off the audio are found by their on/off pattern against the audio's speech energy, and a
translation far off its source by its line starts against the source's."""
import json
import os
import tempfile
import unittest
import unittest.mock
from pathlib import Path

import numpy as np

from learnsubs import sync

SECONDS = 300
N = int(SECONDS / sync.FRAME_S)


def bursts(seed, seconds=SECONDS):
    """Speech: 1-4 s bursts with random gaps, as (start, end) in seconds."""
    rng, t, spans = np.random.default_rng(seed), 0.8, []
    while t < seconds:
        d = rng.uniform(1, 4)
        spans.append((t, min(t + d, seconds)))
        t += d + rng.uniform(0.5, 4)
    return spans


def levels(spans, seed=0, n=N):
    """Speech-band log energy per frame of audio that is loud in spans (each frame its own level, as syllables are) and
    quiet with noise elsewhere."""
    rng = np.random.default_rng(seed)
    speech = sync.cue_mask([(round(start * 1000), round(end * 1000)) for start, end in spans], n).astype(bool)
    return np.where(speech, np.log(1e-2) + rng.normal(0, 1.0, n), np.log(1e-5) + rng.normal(0, 0.5, n))


def activity(spans, seed=0):
    """The activity of audio that is loud in spans and quiet (with noise) elsewhere."""
    return sync.activity_from_levels(levels(spans, seed))


def loop_offset(act, mask, max_s=90.0):
    """coarse_offset as first written, one dot product per lag: the reference the FFT version must equal."""
    n = min(len(act), len(mask))
    if not n:
        return 0.0, 0.0, 0.0
    v, s = act[:n] - act[:n].mean(), mask[:n] - mask[:n].mean()
    k_max = min(int(round(max_s / sync.FRAME_S)), n // 3)
    lags = np.arange(-k_max, k_max + 1)
    c = np.array([np.dot(v[:n - k], s[k:]) / (n - k) if k >= 0 else np.dot(v[-k:], s[:n + k]) / (n + k) for k in lags])
    spread = c.std()
    if not spread > 1e-12:
        return 0.0, 0.0, 0.0
    i = int(np.argmax(c))
    return round(float(lags[i]) * sync.FRAME_S, 3), float((c[i] - c.mean()) / spread), float((c[k_max] - c.mean()) / spread)


def aged(path):
    """Sets path's mtime far in the past and returns it: a rewrite, however quick, changes it."""
    os.utime(path, ns=(1_000_000_000, 1_000_000_000))
    return path.stat().st_mtime_ns


def cues(spans, shift=0.0, jitter=0.2, seed=1):
    """Subtitle cues (ms) for spans, `shift` s late, each edge off by up to `jitter` s as a subtitler's would be."""
    rng = np.random.default_rng(seed)
    return [(round((s + shift + rng.uniform(-jitter, jitter)) * 1000), round((e + shift + rng.uniform(-jitter, jitter)) * 1000))
            for s, e in spans]


def srt(spans_ms):
    stamp = lambda ms: f"{ms // 3600000:02d}:{ms // 60000 % 60:02d}:{ms // 1000 % 60:02d},{ms % 1000:03d}"
    return "".join(f"{i}\n{stamp(s)} --> {stamp(e)}\nline {i}\n\n" for i, (s, e) in enumerate(spans_ms, 1))


class CoarseOffsetTest(unittest.TestCase):
    def test_late_and_early_subtitles_are_found_and_moved(self):
        speech = bursts(0)
        act = activity(speech)
        for shift in (35.2, -20.0, 4.0, 60.0):
            with self.subTest(shift=shift):
                lag, z, z0 = sync.coarse_offset(act, sync.cue_mask(cues(speech, shift), N))
                self.assertAlmostEqual(lag, shift, delta=0.1)
                self.assertEqual(sync.decide(lag, z, z0), lag)

    def test_synced_subtitles_are_left_alone(self):
        for seed in range(5):
            speech = bursts(seed)
            with self.subTest(seed=seed):
                lag, z, z0 = sync.coarse_offset(activity(speech, seed), sync.cue_mask(cues(speech, seed=seed), N))
                self.assertLess(abs(lag), 0.2)
                self.assertEqual(sync.decide(lag, z, z0), 0.0)

    def test_a_translation_missing_lines_and_loosely_timed_is_left_alone(self):
        """A translation's timing follows the speech too (GITS English subtitles on the Japanese audio)."""
        speech = bursts(3)
        kept = [span for i, span in enumerate(speech) if i % 3]  # merged or dropped lines
        lag, z, z0 = sync.coarse_offset(activity(speech), sync.cue_mask(cues(kept, jitter=0.5), N))
        self.assertEqual(sync.decide(lag, z, z0), 0.0)

    def test_unrelated_subtitles_are_not_moved(self):
        for seed in range(10):
            with self.subTest(seed=seed):
                lag, z, z0 = sync.coarse_offset(activity(bursts(100 + seed)), sync.cue_mask(cues(bursts(200 + seed)), N))
                self.assertEqual(sync.decide(lag, z, z0), 0.0)

    def test_decide_needs_a_large_lag_a_clear_peak_and_a_poor_zero(self):
        self.assertEqual(sync.decide(35.2, 8.8, 0.8), 35.2)
        self.assertEqual(sync.decide(-20.1, 7.9, 1.2), -20.1)
        self.assertEqual(sync.decide(2.4, 8.8, 0.8), 0.0)  # within what the per-cue search (±3 s) handles
        self.assertEqual(sync.decide(35.2, 4.9, 0.8), 0.0)
        self.assertEqual(sync.decide(35.2, 8.8, 5.9), 0.0)  # zero lag nearly as good
        self.assertEqual(sync.decide(0.1, 9.5, 8.4), 0.0)

    def test_nothing_to_go_on_is_no_shift(self):
        speech = bursts(0)
        for act, mask in ((activity(speech), np.zeros(N)),  # no cues, or all beyond the audio
                          (np.zeros(N), sync.cue_mask(cues(speech, 35.2), N)),  # silence
                          (activity(speech)[:5], sync.cue_mask(cues(speech), 5)),  # half a second of audio
                          (np.zeros(0), np.zeros(0))):
            with self.subTest(n=len(act)):
                self.assertEqual(sync.decide(*sync.coarse_offset(act, mask)), 0.0)

    def test_audio_shorter_than_the_search_window_searches_a_third_of_it(self):
        speech = bursts(0, seconds=60)
        n = int(60 / sync.FRAME_S)
        act = activity(speech)[:n]
        lag, z, z0 = sync.coarse_offset(act, sync.cue_mask(cues(speech, 15.0), n))
        self.assertAlmostEqual(lag, 15.0, delta=0.1)
        lag, *_ = sync.coarse_offset(act, sync.cue_mask(cues(speech, 35.0), n))
        self.assertLessEqual(abs(lag), 20.0)

    def test_cue_mask(self):
        mask = sync.cue_mask([(-500, 300), (1000, 1250), (2950, 9000)], 30)
        self.assertEqual(mask.tolist(), [1, 1, 1] + [0] * 7 + [1, 1] + [0] * 17 + [1])

    def test_cue_mask_marks_the_frames_whose_centre_the_cue_covers(self):
        mask = sync.cue_mask([(1060, 1240), (2040, 2160), (500, 549)], 30)
        self.assertEqual(np.flatnonzero(mask).tolist(), [11, 20, 21])

    def test_cue_mask_is_centred_on_its_cues(self):
        """Flooring both edges put the mask 0.05 s early on average: a bias in every lag."""
        rng = np.random.default_rng(0)
        starts = rng.uniform(0, 1000, 2000)
        spans = [(round(s * 1000), round((s + d) * 1000)) for s, d in zip(starts, rng.uniform(0.5, 4, 2000))]
        error = [np.mean(np.flatnonzero(sync.cue_mask([span], 10100)) + 0.5) * sync.FRAME_S - (span[0] + span[1]) / 2000
                 for span in spans]
        self.assertLess(abs(np.mean(error)), 0.005)

    def test_the_fft_gives_what_one_dot_product_per_lag_gave(self):
        rng = np.random.default_rng(0)
        speech = bursts(0)
        cases = [(activity(speech), sync.cue_mask(cues(speech, shift), N)) for shift in (0.0, 35.2, -20.0)]
        cases += [(activity(bursts(100 + seed)), sync.cue_mask(cues(bursts(200 + seed)), N)) for seed in range(3)]
        cases += [(rng.random(n), rng.random(m)) for n, m in ((N, N), (N, N - 700), (2000, 2500), (600, 600), (7, 7))]
        cases += [((rng.random(N) < 0.5).astype(float), (rng.random(N) < 0.3).astype(float)) for _ in range(5)]
        for i, (act, mask) in enumerate(cases):
            for max_s in (90.0, 10.0, 0.3):
                with self.subTest(case=i, max_s=max_s):
                    want, got = loop_offset(act, mask, max_s), sync.coarse_offset(act, mask, max_s)
                    self.assertEqual(got[0], want[0])
                    np.testing.assert_allclose(got[1:], want[1:], rtol=0, atol=1e-9)

    def test_decide_takes_a_higher_bar_when_asked(self):
        self.assertEqual(sync.decide(35.2, 5.9, 0.8, min_z=sync.ONSET_MIN_Z), 0.0)
        self.assertEqual(sync.decide(35.2, 6.0, 0.8, min_z=sync.ONSET_MIN_Z), 35.2)
        self.assertEqual(sync.decide(35.2, 6.0, 3.1, min_z=sync.ONSET_MIN_Z), 0.0)
        self.assertEqual(sync.decide(35.2, 5.0, 0.8), 35.2)


class ActivityTest(unittest.TestCase):
    def test_frames_louder_than_their_surroundings_are_active(self):
        rng = np.random.default_rng(0)
        loud = rng.random(N) < 0.3
        level = np.where(loud, np.log(1e-2), np.log(1e-5)) + rng.normal(0, 0.3, N)
        act = sync.activity_from_levels(level)
        self.assertTrue(act[loud].all())
        self.assertAlmostEqual(act.mean(), 0.5, delta=0.02)  # above the median of the 10 s around each frame
        self.assertFalse(act[level <= np.percentile(level, 25)].any())

    def test_a_loud_stretch_of_noise_does_not_make_everything_active(self):
        """A score or effects louder than the speech, for a minute: a level over the whole film marked it all active."""
        speech = bursts(0)
        level = levels(speech)
        noise = slice(int(100 / sync.FRAME_S), int(160 / sync.FRAME_S))
        level[noise] = np.log(1.0) + np.random.default_rng(1).normal(0, 0.3, noise.stop - noise.start)
        act = sync.activity_from_levels(level)
        self.assertLess(act[noise].mean(), 0.6)
        mask = sync.cue_mask([(round(start * 1000), round(end * 1000)) for start, end in speech], N).astype(bool)
        away = np.ones(N, bool)
        away[noise.start - 60:noise.stop + 60] = False  # the frames whose 10 s around reach the noise
        self.assertGreater(act[mask & away].mean(), 0.75)
        self.assertLess(act[~mask & away].mean(), 0.35)
        lag, z, z0 = sync.coarse_offset(act, sync.cue_mask(cues(speech, 35.2), N))
        self.assertEqual(sync.decide(lag, z, z0), lag)
        self.assertAlmostEqual(lag, 35.2, delta=0.1)

    def test_flat_levels_are_inactive(self):
        self.assertEqual(sync.activity_from_levels(np.full(50, -3.0)).tolist(), [0.0] * 50)
        self.assertEqual(len(sync.activity_from_levels(np.zeros(0))), 0)

    def wav(self, tmp, name, data, sr=16000):
        import soundfile as sf
        sf.write(Path(tmp) / f"{name}.wav", data, sr)
        return Path(tmp) / f"{name}.wav"

    def test_a_wav_is_read_in_blocks_mono_or_stereo(self):
        try:
            import soundfile  # noqa: F401
        except ImportError:
            self.skipTest("soundfile")
        sr = 16000
        rng = np.random.default_rng(0)
        loud = rng.random(1300) < 0.3  # 130 s, 100 ms frames: more than one block
        loud[:5] = loud[-5:] = False
        samples = np.repeat(loud, sr // 10)
        audio = (np.where(samples, 0.3, 0.003) * rng.standard_normal(len(samples))).astype("float32")
        with tempfile.TemporaryDirectory() as tmp:
            for name, data in (("mono", audio), ("stereo", np.stack([audio, audio * 0.5], axis=1))):
                with self.subTest(name):
                    act = sync.activity(self.wav(tmp, name, data, sr))
                    self.assertEqual(len(act), 1300)
                    self.assertTrue(act[loud].all())
                    self.assertLess(act[~loud].mean(), 0.35)

    def test_only_the_speech_band_counts(self):
        """A loud 6 kHz tone throughout changes nothing; bursts of a 1 kHz tone are what is active."""
        try:
            import soundfile  # noqa: F401
        except ImportError:
            self.skipTest("soundfile")
        sr = 16000
        rng = np.random.default_rng(0)
        loud = rng.random(300) < 0.3
        loud[:5] = loud[-5:] = False
        t = np.arange(300 * sr // 10) / sr
        tone = 0.05 * np.sin(2 * np.pi * 1000 * t)
        speech = np.where(np.repeat(loud, sr // 10), tone, 0) + 0.002 * rng.standard_normal(len(t))
        with tempfile.TemporaryDirectory() as tmp:
            plain = sync.activity(self.wav(tmp, "plain", speech.astype("float32"), sr))
            hiss = speech + 0.5 * np.sin(2 * np.pi * 6000 * t)
            hiss = sync.activity(self.wav(tmp, "hiss", hiss.astype("float32"), sr))
        self.assertTrue(plain[loud].all())
        self.assertGreater((plain == hiss).mean(), 0.95)


class TranslationAgainstSourceTest(unittest.TestCase):
    """A translation is lined up with its source by their line starts: it may follow the speech too loosely to find on
    the audio, and its lines can end anywhere (merged, or run into the next)."""

    def source(self, seed=0):
        speech = bursts(seed)
        return speech, sync.onset_mask(cues(speech, seed=seed), N)

    def translation(self, speech, shift=0.0):
        merged = [span for i, span in enumerate(speech) if i % 3]  # merged or dropped lines, timed loosely
        return cues(merged, shift, jitter=0.5, seed=7)

    def offset(self, source, spans):
        lag, z, z0 = sync.coarse_offset(source, sync.onset_mask(spans, N))
        return lag, sync.decide(lag, z, z0, min_z=sync.ONSET_MIN_Z)

    def test_onset_mask(self):
        mask = sync.onset_mask([(1000, 3000), (1240, 1500), (-500, 200), (2960, 4000), (3150, 3200)], 32)
        self.assertEqual(mask.shape, (32,))
        self.assertEqual(np.flatnonzero(mask).tolist(), [8, 9, 10, 11, 12, 13, 14, 27, 28, 29, 30, 31])
        self.assertEqual(set(mask.tolist()), {0.0, 1.0})
        self.assertEqual(sync.onset_mask([], 10).tolist(), [0.0] * 10)

    def test_a_translation_off_its_source_is_found(self):
        speech, source = self.source()
        for shift in (35.2, -20.0, 4.0, 60.0):
            with self.subTest(shift=shift):
                lag, moved = self.offset(source, self.translation(speech, shift))
                self.assertAlmostEqual(lag, shift, delta=0.2)
                self.assertEqual(moved, lag)

    def test_a_translation_in_step_with_its_source_is_left_alone(self):
        for seed in range(5):
            speech, source = self.source(seed)
            with self.subTest(seed=seed):
                lag, moved = self.offset(source, self.translation(speech))
                self.assertLess(abs(lag), 0.3)
                self.assertEqual(moved, 0.0)

    def test_an_unrelated_translation_is_not_moved(self):
        for seed in range(10):
            with self.subTest(seed=seed):
                _, source = self.source(100 + seed)
                self.assertEqual(self.offset(source, self.translation(bursts(200 + seed)))[1], 0.0)

    def test_a_translation_whose_lines_run_into_each_other_is_found_by_their_starts(self):
        """No gaps between its lines: its cue mask is one long block, its line starts still the source's."""
        speech, source = self.source()
        spans = cues(speech, 35.2, jitter=0.0)
        gapless = [(start, next_start) for (start, _), (next_start, _) in zip(spans, spans[1:])]
        lag, moved = self.offset(source, gapless)
        self.assertAlmostEqual(moved, 35.2, delta=0.1)
        by_cues = sync.coarse_offset(sync.cue_mask(cues(speech), N), sync.cue_mask(gapless, N))
        self.assertEqual(sync.decide(*by_cues), 0.0)

    def test_srt_mask_is_the_dialogue_cues_mask_or_their_onsets(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "src.srt"
            path.write_text(srt([(100, 300), (1000, 1250)]) + "3\n00:00:02,000 --> 00:00:02,500\n\n\n", encoding="utf-8")
            self.assertEqual(sync.srt_mask(path, 30).tolist(), sync.cue_mask([(100, 300), (1000, 1250)], 30).tolist())
            self.assertEqual(sync.srt_mask(path, 30, onsets=True).tolist(),
                             sync.onset_mask([(100, 300), (1000, 1250)], 30).tolist())

    def file(self, spans_ms):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        path = Path(tmp.name) / "tr.srt"
        path.write_text(srt(spans_ms), encoding="utf-8")
        return path

    def test_a_late_translation_file_is_moved_onto_its_source(self):
        speech, source = self.source()
        spans = cues(speech, 35.2, jitter=0.0)
        path = self.file(spans)
        moved = sync.sync_srt(path, source, onsets=True)
        self.assertAlmostEqual(moved["lag"], 35.2, delta=0.2)
        self.assertGreaterEqual(moved["z"], sync.ONSET_MIN_Z)
        import pysubs2
        ms = round(moved["lag"] * 1000)
        self.assertEqual([(e.start, e.end) for e in pysubs2.load(str(path))], [(s - ms, e - ms) for s, e in spans])

    def test_an_unrelated_translation_file_is_untouched(self):
        """Line starts match by chance more often than cue masks do: seed 1 peaks at z 5.1, past MIN_Z."""
        for seed in range(10):
            with self.subTest(seed=seed):
                _, source = self.source(100 + seed)
                path = self.file(self.translation(bursts(200 + seed)))
                before, mtime = path.read_bytes(), aged(path)
                self.assertIsNone(sync.sync_srt(path, source, onsets=True))
                self.assertEqual((path.read_bytes(), path.stat().st_mtime_ns), (before, mtime))

    def test_a_translation_file_in_step_with_its_source_is_untouched(self):
        speech, source = self.source()
        path = self.file(self.translation(speech))
        before, mtime = path.read_bytes(), aged(path)
        self.assertIsNone(sync.sync_srt(path, source, onsets=True))
        self.assertEqual((path.read_bytes(), path.stat().st_mtime_ns), (before, mtime))


class SyncSrtTest(unittest.TestCase):
    def write(self, spans_ms):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        path = Path(tmp.name) / "src.srt"
        path.write_text(srt(spans_ms), encoding="utf-8")
        return path

    def test_a_late_file_is_moved_dropping_what_ends_before_the_start_and_clamping_what_straddles_it(self):
        import pysubs2
        speech = bursts(0)
        self.assertEqual(speech[0][0], 0.8)
        late = [(36000, 37000)] + cues(speech[1:], 35.2)  # the first burst's cue, 35.2 s late
        path = self.write([(500, 1000), (35000, 35500)] + late)
        moved = sync.sync_srt(path, activity(speech))
        self.assertEqual(moved["lag"], 35.2)
        self.assertGreaterEqual(moved["z"], 5.0)
        self.assertLessEqual(moved["z0"], moved["z"] - 3.0)
        events = pysubs2.load(str(path))
        self.assertEqual([(e.start, e.end, e.text) for e in events[:2]], [(0, 300, "line 2"), (800, 1800, "line 3")])
        self.assertEqual([(e.start, e.end) for e in events[2:]], [(s - 35200, e - 35200) for s, e in late[1:]])

    def test_a_line_mostly_before_the_audio_starts_is_dropped_and_every_dropped_line_traced(self):
        """Link Click S01E01's Bilibili file opens with a 35 s promo the film lacks (moved 35.3 s). Its last promo
        line, 追番 拜托了 ("Please follow the show"), raw 0:34.30-0:35.90, maps to -1.00..+0.60 s: 62% before 0. Clamped
        it was a line over silence at the film's start, every word scored 0.00. Its midpoint is before 0: dropped, as
        are the three promo lines wholly before it, each traced with its text and why. The first line of the film,
        第一 ("First"), stays where it goes."""
        import json

        from learnsubs import trace
        rows = [(26500, 27650, "小店新开"),  # "Our shop has just opened"
                (27650, 30200, "各位走过路过 还请点个追番 拜托了"),  # "Passers-by, please follow the show"
                (31150, 32670, "陆光 你说句话啊"),  # "Lu Guang, say something"
                (34300, 35900, "追番 拜托了"),  # "Please follow the show"
                (47920, 48670, "第一")]  # "First"
        stamp = lambda ms: f"{ms // 3600000:02d}:{ms // 60000 % 60:02d}:{ms // 1000 % 60:02d},{ms % 1000:03d}"
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        path = Path(tmp.name) / "src.srt"
        path.write_text("".join(f"{i}\n{stamp(s)} --> {stamp(e)}\n{t}\n\n" for i, (s, e, t) in enumerate(rows, 1)),
                        encoding="utf-8")
        m = sync.TimeMap([sync.Segment(-INF, INF, 1.0, 35300)], z=15.6, z0=0.4)
        with unittest.mock.patch.object(sync, "time_map", return_value=m), trace.recording(Path(tmp.name)):
            moved = sync.sync_srt(path, np.zeros(10))
        import pysubs2
        self.assertEqual([(e.start, e.end, e.text) for e in pysubs2.load(str(path))], [(12620, 13370, "第一")])
        self.assertEqual(moved["dropped"], 4)
        notes = [json.loads(x) for x in (Path(tmp.name) / "trace.jsonl").read_text(encoding="utf-8").splitlines()]
        [note] = [n for n in notes if n["kind"] == "sync.map"]
        self.assertEqual([(d["t0"], d["t1"], d["text"], d["why"], d["at"]) for d in note["dropped"]],
                         [(26500, 27650, "小店新开", "before the audio", [-8800, -7650]),
                          (27650, 30200, "各位走过路过 还请点个追番 拜托了", "before the audio", [-7650, -5100]),
                          (31150, 32670, "陆光 你说句话啊", "before the audio", [-4150, -2630]),
                          (34300, 35900, "追番 拜托了", "before the audio", [-1000, 600])])

    def test_a_synced_file_is_untouched(self):
        for seed in range(5):
            with self.subTest(seed=seed):
                speech = bursts(seed)
                path = self.write(cues(speech, seed=seed))
                before, mtime = path.read_bytes(), aged(path)
                self.assertIsNone(sync.sync_srt(path, activity(speech, seed)))
                self.assertEqual((path.read_bytes(), path.stat().st_mtime_ns), (before, mtime))

    def test_a_file_without_cues_is_untouched(self):
        path = self.write([])
        mtime = aged(path)
        self.assertIsNone(sync.sync_srt(path, activity(bursts(0))))
        self.assertEqual((path.read_text(), path.stat().st_mtime_ns), ("", mtime))


LONG = 1200  # s: a full episode's worth
NL = int(LONG / sync.FRAME_S)
FILM = 24000 / 1001  # "23.976"
INF = float("inf")


def long_audio(seed=0):
    """Speech over LONG seconds and the activity of audio that is loud in it."""
    speech = bursts(seed, LONG)
    return speech, sync.activity_from_levels(levels(speech, seed, NL))


def film(seed, seconds=5400):
    """Speech over `seconds` (a feature film's 90 minutes) and the activity of audio less plain than speech alone: two
    lines in five too quiet to register, and six loud bursts a minute that are no one's line (effects, music)."""
    rng = np.random.default_rng(1000 + seed)
    speech = bursts(seed, seconds)
    heard = [span for span in speech if rng.random() >= 0.4]
    effects = [(t, t + rng.uniform(0.5, 3)) for t in rng.uniform(0, seconds, 6 * seconds // 60)]
    return speech, sync.activity_from_levels(levels(heard + effects, seed, int(seconds / sync.FRAME_S)))


def rescaled(spans, rate, shift=0.0):
    """Spans (s) as a release made for another frame rate times them: each time x rate, then `shift` s late."""
    return [(start * rate + shift, end * rate + shift) for start, end in spans]


def step_pairs(spans, t0, d):
    """(true span, subtitle span) in s for a release cut differently from t0 s of the audio: d > 0, the subtitles'
    release has d s more there (every line from t0 is d s late); d < 0, the audio has -d s the subtitles lack (the
    lines in it are gone, every later one is -d s early)."""
    return [((start, end), (start, end) if start < t0 else (start + d, end + d)) for start, end in spans
            if start < t0 or d >= 0 or start >= t0 - d]


class TimeMapTest(unittest.TestCase):
    """Subtitles made for another frame rate run slower or faster than the audio (25/23.976 is 4%: a minute off by the
    end of a film): one lag can't fit them, a rate and a lag can."""

    def write(self, spans_ms):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        path = Path(tmp.name) / "src.srt"
        path.write_text(srt(spans_ms), encoding="utf-8")
        return path

    def assertMappedBack(self, m, spans_ms, rate, shift):
        """Every cue of spans_ms (made `rate` times slower and `shift` s late) back where it came from, within 0.2 s."""
        for start, end in spans_ms:
            want = [t / rate - shift * 1000 / rate for t in (start, end)]
            got = m.apply(start, end)
            self.assertIsNotNone(got)
            self.assertLessEqual(max(abs(g - max(0, w)) for g, w in zip(got, want)), 200, (start, end, got, want))

    def test_the_ratios(self):
        self.assertEqual(sync.RATIOS[0], 1.0)
        self.assertEqual([sync.rate_name(r) for r in sync.RATIOS[1:]],
                         ["25/23.976", "23.976/25", "25/24", "24/25", "24/23.976", "23.976/24"])

    def test_subtitles_made_for_another_frame_rate_are_mapped_back(self):
        speech, act = long_audio()
        for rate in (25 / FILM, FILM / 25, 25 / 24):
            for shift in (12.0, 0.0):
                with self.subTest(rate=sync.rate_name(rate), shift=shift):
                    spans = cues(rescaled(speech, rate, shift))
                    m = sync.time_map(act, spans)
                    self.assertIsNotNone(m)
                    [segment] = m.segments
                    self.assertAlmostEqual(segment.rate, rate, places=12)
                    self.assertGreaterEqual(m.z, sync.MIN_Z)
                    self.assertMappedBack(m, spans, rate, shift)

    def test_a_file_made_for_another_frame_rate_is_rewritten_onto_the_audio(self):
        import pysubs2
        speech, act = long_audio()
        rate = 25 / FILM
        spans = cues(rescaled(speech, rate, 12.0))
        path = self.write(spans)
        moved = sync.sync_srt(path, act)
        self.assertAlmostEqual(moved["rate"], rate, places=12)
        [(start, end, seg_rate, lag)] = moved["segments"]
        self.assertEqual((start, end, seg_rate), (-INF, INF, moved["rate"]))
        self.assertAlmostEqual(lag * rate, 12.0, delta=0.15)  # the subtitles' time at the audio's start
        self.assertEqual(moved["dropped"], 0)
        shifts = [(s - moved["map"].apply(s, e)[0]) / 1000 for s, e in spans]
        self.assertAlmostEqual(moved["lag"], float(np.median(shifts)), places=3)
        events = pysubs2.load(str(path))
        self.assertEqual([(e.start, e.end) for e in events], [moved["map"].apply(s, e) for s, e in spans])
        self.assertMappedBack(moved["map"], spans, rate, 12.0)

    def test_a_tenth_of_a_percent_is_left_to_the_aligner(self):
        """24/23.976 over 20 minutes is 1.2 s at the end: within the aligner's per-cue search."""
        speech, act = long_audio()
        for rate in (24 / FILM, FILM / 24):
            with self.subTest(rate=sync.rate_name(rate)):
                spans = cues(rescaled(speech, rate))
                self.assertIsNone(sync.time_map(act, spans))
                path = self.write(spans)
                before, mtime = path.read_bytes(), aged(path)
                self.assertIsNone(sync.sync_srt(path, act))
                self.assertEqual((path.read_bytes(), path.stat().st_mtime_ns), (before, mtime))

    def test_a_constant_offset_is_one_lag_at_the_identity_rate(self):
        speech, act = long_audio()
        for shift in (35.2, -20.0):
            with self.subTest(shift=shift):
                spans = cues(speech, shift)
                m = sync.time_map(act, spans)
                lag, z, z0 = sync.coarse_offset(act, sync.cue_mask(spans, NL))
                self.assertAlmostEqual(lag, shift, delta=0.1)
                self.assertEqual(m.segments, [sync.Segment(-INF, INF, 1.0, round(lag * 1000))])
                self.assertEqual((m.z, m.z0, m.drop), (z, z0, set()))
                path = self.write(spans)
                moved = sync.sync_srt(path, act)
                self.assertEqual((moved["lag"], moved["rate"], moved["segments"]), (lag, 1.0, [(-INF, INF, 1.0, lag)]))

    def test_synced_files_are_untouched(self):
        for seed in range(5):
            with self.subTest(seed=seed):
                speech, act = long_audio(seed)
                spans = cues(speech, seed=seed)
                self.assertIsNone(sync.time_map(act, spans))
                path = self.write(spans)
                before, mtime = path.read_bytes(), aged(path)
                self.assertIsNone(sync.sync_srt(path, act))
                self.assertEqual((path.read_bytes(), path.stat().st_mtime_ns), (before, mtime))

    def test_unrelated_files_are_untouched(self):
        for seed in range(10):
            with self.subTest(seed=seed):
                _, act = long_audio(100 + seed)
                spans = cues(bursts(200 + seed, LONG))
                self.assertIsNone(sync.time_map(act, spans))
                path = self.write(spans)
                before, mtime = path.read_bytes(), aged(path)
                self.assertIsNone(sync.sync_srt(path, act))
                self.assertEqual((path.read_bytes(), path.stat().st_mtime_ns), (before, mtime))

    def test_a_short_file_gets_what_one_lag_gave(self):
        """300 s: the global fit, as decide() had it, a step half way included (too little audio either side of it)."""
        for seed in range(3):
            speech = bursts(seed)
            act = activity(speech, seed)
            spans_list = [cues(speech, shift, seed=seed) for shift in (0.0, 35.2, -20.0, 4.0, 60.0)]
            spans_list += [cues(bursts(200 + seed))]
            spans_list += [cues([sub for _, sub in step_pairs(speech, 150, d)], seed=seed) for d in (8.0, -20.0)]
            for spans in spans_list:
                with self.subTest(seed=seed, first=spans[0]):
                    lag, z, z0 = sync.coarse_offset(act, sync.cue_mask(spans, N))
                    m = sync.time_map(act, spans)
                    if shift := sync.decide(lag, z, z0):
                        self.assertEqual(m.segments, [sync.Segment(-INF, INF, 1.0, round(shift * 1000))])
                    else:
                        self.assertIsNone(m)

    def test_a_ratio_is_taken_only_when_clearly_better_than_one_lag(self):
        """The fits come in RATIOS order: (lag, z, z0) per ratio. A ratio needs MIN_Z (ONSET_MIN_Z for onsets) and
        RATIO_GAIN over the identity's z; otherwise decide() on the identity."""
        spans = [(t * 1000, t * 1000 + 1500) for t in range(10, 1100, 7)]
        r = 25 / FILM

        def fit(identity, ratio, onsets=False):
            fits = [identity] + [(0.0, 1.0, 0.5)] * 6
            fits[1] = ratio
            with unittest.mock.patch.object(sync, "coarse_offset", side_effect=fits):
                return sync.time_map(np.zeros(NL), spans, onsets=onsets)

        def rate_lag(m):
            return None if m is None else (m.segments[0].rate, m.segments[0].lag_ms)

        self.assertEqual(rate_lag(fit((35.2, 8.0, 0.5), (11.5, 9.9, 0.1))), (1.0, 35200))  # gain 1.9
        self.assertEqual(rate_lag(fit((35.2, 8.0, 0.5), (11.5, 10.0, 0.1))), (r, 11500))
        self.assertIsNone(rate_lag(fit((0.0, 1.0, 1.0), (11.5, 4.9, 0.1))))
        self.assertEqual(rate_lag(fit((0.0, 1.0, 1.0), (11.5, 5.0, 0.1))), (r, 11500))
        # a translation's ratio needs ONSET_RATIO_Z and ONSET_RATIO_GAIN: line starts fit a wrong ratio by chance more
        # often
        self.assertIsNone(rate_lag(fit((0.0, 1.0, 1.0), (11.5, 6.9, 0.1), onsets=True)))
        self.assertEqual(rate_lag(fit((0.0, 1.0, 1.0), (11.5, 7.0, 0.1), onsets=True)), (r, 11500))
        self.assertIsNone(rate_lag(fit((0.0, 3.6, 1.0), (11.5, 7.5, 0.1), onsets=True)))  # gain 3.9
        self.assertEqual(rate_lag(fit((0.0, 3.5, 1.0), (11.5, 7.5, 0.1), onsets=True)), (r, 11500))  # gain 4.0
        self.assertEqual(rate_lag(fit((0.0, 3.6, 1.0), (11.5, 7.5, 0.1))), (r, 11500))  # the audio: RATIO_GAIN
        self.assertIsNone(rate_lag(fit((35.2, 5.9, 0.5), (11.5, 6.9, 0.1), onsets=True)))  # identity below ONSET_MIN_Z
        self.assertEqual(rate_lag(fit((35.2, 6.0, 0.5), (11.5, 6.9, 0.1), onsets=True)), (1.0, 35200))  # as before
        self.assertIsNone(rate_lag(fit((2.4, 9.0, 0.5), (0.0, 3.0, 0.1))))  # decide: within the aligner's search
        # the best ratio, not the first that passes; z and z0 are the chosen fit's
        fits = [(0.0, 1.0, 1.0), (11.5, 6.0, 0.1), (3.0, 9.0, 0.2)] + [(0.0, 1.0, 0.5)] * 4
        with unittest.mock.patch.object(sync, "coarse_offset", side_effect=fits):
            m = sync.time_map(np.zeros(NL), spans)
        self.assertEqual((m.segments[0].rate, m.segments[0].lag_ms, m.z, m.z0), (FILM / 25, 3000, 9.0, 0.2))

    def test_a_ratio_that_moves_nothing_far_is_no_map(self):
        """MIN_SHIFT_S holds for the map as a whole: a ratio and lag that move no cue 2.5 s leave the file alone."""
        spans = [(t * 1000, t * 1000 + 1500) for t in range(10, 50, 7)]  # 50 s: 4% is 2 s at most
        fits = [(0.0, 1.0, 1.0), (0.0, 9.0, 0.1)] + [(0.0, 1.0, 0.5)] * 5
        with unittest.mock.patch.object(sync, "coarse_offset", side_effect=fits):
            self.assertIsNone(sync.time_map(np.zeros(NL), spans))

    def test_apply_maps_by_the_segment_holding_the_start(self):
        m = sync.TimeMap([sync.Segment(-INF, 10_000, 1.0, 0), sync.Segment(10_000, 20_000, 2.0, 1000),
                          sync.Segment(30_000, INF, 1.0, -500)], drop={4})
        self.assertEqual(m.apply(9_000, 11_000), (9_000, 11_000))
        self.assertEqual(m.apply(10_000, 12_000), (4_000, 5_000))  # audio = subtitles / rate - lag
        self.assertIsNone(m.apply(25_000, 26_000))  # in no segment: a stretch the audio lacks
        self.assertEqual(m.apply(30_000, 31_000), (30_500, 31_500))
        self.assertEqual(m.apply(30_000, 31_000, index=3), (30_500, 31_500))
        self.assertIsNone(m.apply(30_000, 31_000, index=4))
        # drop and clamp go by the cue's own segment
        m = sync.TimeMap([sync.Segment(-INF, 10_000, 1.0, 0), sync.Segment(10_000, INF, 1.0, 10_500)], drop={1})
        self.assertEqual(m.apply(10_000, 11_000), (0, 500))
        self.assertIsNone(m.apply(10_000, 10_400))
        self.assertEqual(m.apply(5_000, 6_000, index=0), (5_000, 6_000))
        self.assertIsNone(m.apply(5_000, 6_000, index=1))

    def test_apply_drops_what_ends_before_the_start_and_clamps_what_straddles_it(self):
        """SyncSrtTest's late file through a one-segment map: what sync_srt did with one lag."""
        speech = bursts(0)
        late = [(36000, 37000)] + cues(speech[1:], 35.2)
        m = sync.TimeMap([sync.Segment(-INF, INF, 1.0, 35200)], drop=set())
        self.assertEqual([m.apply(*span) for span in [(500, 1000), (35000, 35200), (35000, 35500)] + late],
                         [None, None, (0, 300), (800, 1800)] + [(s - 35200, e - 35200) for s, e in late[1:]])

    def test_a_cue_whose_midpoint_maps_before_the_audio_starts_is_dropped(self):
        """The promo's last line on Link Click's two Bilibili files, 追番 拜托了 ("Please follow the show"): E01 raw
        34.30-35.90 s moved 35.3 s (-1.00..+0.60, 62% before 0), E02 raw 34.22-36.22 s moved 35.5 s (-1.28..+0.72,
        64%). A real first line with a sync a little early keeps its midpoint after 0 and is clamped: Hanamaru's
        おはよう！ ("Good morning!", 0.28-1.72 s) through a map 0.3 s early, or 1.0 s early (its midpoint at 0 to the
        millisecond). Song windows keep the old clamp (TimeMap.window)."""
        e01 = sync.TimeMap([sync.Segment(-INF, INF, 1.0, 35300)])
        e02 = sync.TimeMap([sync.Segment(-INF, INF, 1.0, 35500)])
        self.assertIsNone(e01.apply(34300, 35900))
        self.assertEqual(e01.why_dropped(34300, 35900), "before the audio")
        self.assertIsNone(e02.apply(34220, 36220))
        self.assertEqual(e01.window(34300, 35900), (0, 600))
        self.assertEqual(e02.window(34220, 36220), (0, 720))
        self.assertEqual(e01.apply(47920, 48670), (12620, 13370))  # 第一 "First"
        self.assertIsNone(e01.why_dropped(47920, 48670))
        self.assertEqual(sync.TimeMap([sync.Segment(-INF, INF, 1.0, 300)]).apply(280, 1720), (0, 1420))
        self.assertEqual(sync.TimeMap([sync.Segment(-INF, INF, 1.0, 1000)]).apply(280, 1720), (0, 720))
        self.assertIsNone(sync.TimeMap([sync.Segment(-INF, INF, 1.0, 1001)]).apply(280, 1720))
        # why, for each way a cue is dropped
        m = sync.TimeMap([sync.Segment(-INF, 10_000, 1.0, 0), sync.Segment(30_000, INF, 1.0, -500)], drop={1})
        self.assertEqual(m.why_dropped(5_000, 6_000, index=1), "a stretch the audio lacks")
        self.assertEqual(m.why_dropped(25_000, 26_000), "a stretch the audio lacks")

    def test_an_unrelated_short_translation_is_not_given_a_frame_rate(self):
        """250 s, merged lines timed loosely, unrelated to its source: its line starts fit x25/23.976 at z 6.25 by
        chance, past ONSET_MIN_Z but not ONSET_RATIO_Z (best ratio of 400 such: p99 5.9)."""
        n = int(250 / sync.FRAME_S)
        source = sync.onset_mask(cues(bursts(1000 + 309, 250), seed=309), n)
        spans = cues([span for i, span in enumerate(bursts(5000 + 309, 250)) if i % 3], jitter=0.5, seed=7)
        fits = [sync.coarse_offset(source, sync.onset_mask([(s / r, e / r) for s, e in spans], n)) for r in sync.RATIOS]
        self.assertGreater(fits[1][1], sync.ONSET_MIN_Z)  # x25/23.976
        self.assertIsNone(sync.time_map(source, spans, onsets=True))
        path = self.write(spans)
        before, mtime = path.read_bytes(), aged(path)
        self.assertIsNone(sync.sync_srt(path, source, onsets=True))
        self.assertEqual((path.read_bytes(), path.stat().st_mtime_ns), (before, mtime))

    def test_unrelated_short_translations_are_not_given_a_frame_rate_on_a_peak_without_gain(self):
        """250 s, unrelated: line starts that fit a ratio at z 7.10-7.23 by chance, but only 2.3-3.5 over the identity
        (real translations at another frame rate: 4.4 and more)."""
        n = int(250 / sync.FRAME_S)
        for seed, keep, jitter in ((232, lambda i: i % 3, 0.5), (281, lambda i: i % 5 == 0, 0.5),
                                   (544, lambda i: i % 5 == 0, 0.8), (617, lambda i: i % 5 == 0, 0.8)):
            with self.subTest(seed=seed):
                source = sync.onset_mask(cues(bursts(150000 + seed, 250), seed=seed), n)
                lines = [s for i, s in enumerate(bursts(170000 + seed, 250)) if keep(i)]
                spans = cues(lines, jitter=jitter, seed=seed + 1)
                fits = [sync.coarse_offset(source, sync.onset_mask([(s / r, e / r) for s, e in spans], n))
                        for r in sync.RATIOS]
                self.assertGreaterEqual(max(z for _, z, _ in fits[1:]), sync.ONSET_RATIO_Z)
                path = self.write(spans)
                before, mtime = path.read_bytes(), aged(path)
                self.assertIsNone(sync.sync_srt(path, source, onsets=True))
                self.assertEqual((path.read_bytes(), path.stat().st_mtime_ns), (before, mtime))

    def test_a_translation_made_for_another_frame_rate_is_mapped_onto_its_sources_line_starts(self):
        speech, _ = long_audio()
        source = sync.onset_mask(cues(speech), NL)
        merged = [span for i, span in enumerate(speech) if i % 3]  # merged or dropped lines, timed loosely
        rate = 25 / FILM
        spans = cues(rescaled(merged, rate, 12.0), jitter=0.5, seed=7)
        m = sync.time_map(source, spans, onsets=True)
        self.assertAlmostEqual(m.segments[0].rate, rate, places=12)
        self.assertGreaterEqual(m.z, sync.ONSET_RATIO_Z)  # 11.7 (real translations: 11.3-20.0)
        self.assertMappedBack(m, spans, rate, 12.0)
        path = self.write(spans)
        self.assertAlmostEqual(sync.sync_srt(path, source, onsets=True)["rate"], rate, places=12)
        in_step = self.write(cues(merged, jitter=0.5, seed=7))
        before, mtime = in_step.read_bytes(), aged(in_step)
        self.assertIsNone(sync.sync_srt(in_step, source, onsets=True))
        self.assertEqual((in_step.read_bytes(), in_step.stat().st_mtime_ns), (before, mtime))


class DriftAndStepTest(unittest.TestCase):
    """Subtitles whose timing drifts (a non-standard rate) or steps (another cut: a scene or a promo more or less) are
    followed by four-minute windows of the audio: their lags make lines, and each cue goes to one line."""

    def write(self, spans_ms):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        path = Path(tmp.name) / "src.srt"
        path.write_text(srt(spans_ms), encoding="utf-8")
        return path

    def stepped(self, t0, d, seed=0):
        """The audio, the cues (ms) of a release cut differently from t0 (step_pairs), and each cue's step (s)."""
        speech, act = long_audio(seed)
        pairs = step_pairs(speech, t0, d)
        return act, cues([sub for _, sub in pairs], seed=seed), [sub[0] - true[0] for true, sub in pairs]

    def assertWithin(self, m, spans_ms, shifts, tol_ms, rate=1.0, only=None):
        """Every cue (made `rate` times slower, then stepped `shift` s; or those whose indices are in `only`) back where
        it came from, within tol_ms."""
        for i, ((start, end), shift) in enumerate(zip(spans_ms, shifts)):
            if only is not None and i not in only:
                continue
            got = m.apply(start, end, i)
            self.assertIsNotNone(got, (i, start))
            want = [t / rate - shift * 1000 for t in (start, end)]
            self.assertLessEqual(max(abs(g - w) for g, w in zip(got, want)), tol_ms, (i, start, got, want))

    def test_the_settings(self):
        self.assertEqual((sync.WIN_S, sync.HOP_S, sync.WIN_Z, sync.LINE_TOL, sync.SWITCH_COST, sync.MIN_SHIFT_S),
                         (240.0, 60.0, 5.0, 1.0, 3.0, 2.5))

    def test_window_lags_follow_a_step(self):
        act, spans, _ = self.stepped(600, 8.0)
        w = sync.window_lags(act, sync.cue_mask(spans, NL))
        self.assertEqual(w.shape, (17, 3))  # 240 s every 60 s over 1200 s
        np.testing.assert_allclose(w[:, 0], np.arange(120, 1081, 60))
        before, after = w[w[:, 0] <= 480], w[w[:, 0] >= 720]  # windows wholly on one side
        np.testing.assert_allclose(before[:, 1], 0.0, atol=0.15)
        np.testing.assert_allclose(after[:, 1], 8.0, atol=0.15)
        self.assertTrue((before[:, 2] >= sync.WIN_Z).all() and (after[:, 2] >= sync.WIN_Z).all())
        self.assertEqual(sync.window_lags(act[:2000], sync.cue_mask(spans, 2000)).shape, (0, 3))  # 200 s: no window

    def test_the_assignment_is_what_one_step_per_cue_gave(self):
        """The dynamic programme one line at a time over all cues is the design's one cue at a time over all lines."""
        def loop(evidence, cost):
            n, lines = evidence.shape
            best, back = evidence[0].copy(), np.zeros((n, lines), int)
            for i in range(1, n):
                new = best.copy()
                for j in range(lines):
                    move = np.max(best[:j]) - cost if j else -np.inf
                    if best[j] >= move:
                        new[j], back[i, j] = best[j] + evidence[i, j], j
                    else:
                        new[j], back[i, j] = move + evidence[i, j], int(np.argmax(best[:j]))
                best = new
            assign, j = np.zeros(n, int), int(np.argmax(best))
            for i in range(n - 1, -1, -1):
                assign[i], j = j, back[i, j]
            return assign

        rng = np.random.default_rng(0)
        for trial in range(300):
            n, lines = rng.integers(1, 60), rng.integers(1, 5)
            evidence = rng.normal(0, 1, (n, lines)) + 2 * (rng.random((n, lines)) < 0.3)
            cost = rng.uniform(0, 5)
            with self.subTest(trial=trial):
                self.assertEqual(sync._assign(evidence, cost).tolist(), loop(evidence, cost).tolist())

    def test_a_drifting_file_is_one_sloped_segment(self):
        """0.35 s/min: 7 s by the end of 20 minutes, no standard frame-rate ratio."""
        speech, act = long_audio()
        rate = 1 + 0.35 / 60
        spans = cues(rescaled(speech, rate))
        m = sync.time_map(act, spans)
        self.assertIsNotNone(m)
        [segment] = m.segments
        self.assertAlmostEqual(segment.rate, rate, delta=5e-4)
        self.assertEqual(m.drop, set())
        self.assertWithin(m, spans, [0.0] * len(spans), 500, rate)
        # Its confidence (the log's) is the whole file's where the line puts it, not one lag's (2.8 here).
        moved = [m.apply(start, end) for start, end in spans]
        self.assertAlmostEqual(m.z, sync.coarse_offset(act, sync.cue_mask(moved, NL))[2], delta=0.5)
        self.assertGreaterEqual(m.z, sync.MIN_Z)

    def test_a_drift_across_a_long_silence_is_still_one_line(self):
        """Five minutes without speech: the windows either side are 1.75 s apart, more than LINE_TOL, on one line."""
        speech = [span for span in bursts(0, LONG) if not 450 <= span[0] < 750]
        act = sync.activity_from_levels(levels(speech, 0, NL))
        rate = 1 + 0.35 / 60
        spans = cues(rescaled(speech, rate))
        w = sync.window_lags(act, sync.cue_mask(spans, NL))
        confident = w[w[:, 2] >= sync.WIN_Z]
        self.assertGreater(np.abs(np.diff(confident[:, 1])).max(), sync.LINE_TOL)  # the gap breaks the run
        m = sync.time_map(act, spans)
        [segment] = m.segments
        self.assertAlmostEqual(segment.rate, rate, delta=5e-4)
        self.assertWithin(m, spans, [0.0] * len(spans), 500, rate)

    def test_a_synced_film_with_a_long_stretch_without_lines_is_untouched(self):
        """Eight minutes without a line (an action scene) a few minutes from either end: the windows inside see only
        lines 70-100 s away and peak there by chance (z 6-12); without MIN_COVER two of them made a line and the lines
        next to it, or elsewhere, moved."""
        for seed, start in ((0, 360), (7, 600), (2, 4500)):
            with self.subTest(seed=seed, start=start):
                speech, act = film(seed)
                spans = [c for c in cues(speech, seed=seed) if not start * 1000 <= c[0] < (start + 480) * 1000]
                self.assertIsNone(sync.time_map(act, spans))
                with unittest.mock.patch.object(sync, "MIN_COVER", 0.0):
                    self.assertIsNotNone(sync.time_map(act, spans))

    def test_a_step_is_two_segments_split_between_the_right_cues(self):
        act, spans, shifts = self.stepped(600, 8.0)
        assign = sync._assign
        costs = []

        def assign_and_note(evidence, cost):
            costs.append(cost / evidence.std())
            return assign(evidence, cost)

        with unittest.mock.patch.object(sync, "_assign", side_effect=assign_and_note):
            m = sync.time_map(act, spans)
        self.assertEqual(len(costs), 1)
        self.assertAlmostEqual(costs[0], sync.SWITCH_COST)  # a move costs SWITCH_COST sd of the cues' evidence
        self.assertIsNotNone(m)
        first, second = m.segments
        last = max(i for i, shift in enumerate(shifts) if shift == 0)  # the last line before the cut
        self.assertLess(spans[last][0], first.sub_to_ms)
        self.assertLessEqual(first.sub_to_ms, spans[last + 1][0])
        self.assertEqual((first.sub_from_ms, second.sub_from_ms, second.sub_to_ms), (-INF, first.sub_to_ms, INF))
        self.assertEqual(m.drop, set())
        self.assertWithin(m, spans, shifts, 200)

    def test_audio_the_subtitles_lack_drops_nothing(self):
        """The audio has 90 s the subtitles' release cut: every line after it is 90 s early."""
        act, spans, shifts = self.stepped(600, -90.0)
        m = sync.time_map(act, spans)
        self.assertIsNotNone(m)
        self.assertEqual(len(m.segments), 2)
        self.assertEqual(m.drop, set())
        self.assertWithin(m, spans, shifts, 200)

    def inserted(self):
        """The subtitles' release has 90 s more from 600 s, with 20 lines of its own in it (a promo): the audio, the
        cues (ms), and each cue's step (s; None for the promo's lines)."""
        speech, act = long_audio()
        pairs = step_pairs(speech, 600, 90.0)
        rng = np.random.default_rng(5)
        promo = [(t, t + rng.uniform(1, 3)) for t in np.sort(rng.uniform(601, 686, 20))]
        timed = sorted([(sub, sub[0] - true[0]) for true, sub in pairs] + [(span, None) for span in promo])
        return act, cues([sub for sub, _ in timed]), [shift for _, shift in timed]

    def test_lines_inserted_into_the_subtitles_leave_the_real_ones_in_place(self):
        act, spans, shifts = self.inserted()
        m = sync.time_map(act, spans)
        self.assertIsNotNone(m)
        self.assertEqual(len(m.segments), 2)
        real = {i for i, shift in enumerate(shifts) if shift is not None}
        self.assertWithin(m, spans, shifts, 200, only=real)  # none of them dropped either
        self.assertTrue(m.drop and not m.drop & real)

    def test_a_file_with_several_segments_is_rewritten_through_apply(self):
        import pysubs2
        act, spans, _ = self.inserted()
        path = self.write(spans)
        moved = sync.sync_srt(path, act)
        m = moved["map"]
        self.assertEqual(len(moved["segments"]), 2)
        mapped = [m.apply(start, end, i) for i, (start, end) in enumerate(spans)]
        self.assertEqual([(e.start, e.end) for e in pysubs2.load(str(path))], [span for span in mapped if span])
        self.assertEqual(moved["dropped"], sum(span is None for span in mapped))
        self.assertGreater(moved["dropped"], 0)  # some of the promo's lines

    def test_a_translation_late_and_stepped_against_its_source_is_mapped(self):
        speech, _ = long_audio()
        source = sync.onset_mask(cues(speech), NL)
        merged = [span for i, span in enumerate(speech) if i % 3]  # merged or dropped lines, timed loosely
        pairs = step_pairs(merged, 600, 8.0)
        spans = cues([(start + 35.2, end + 35.2) for _, (start, end) in pairs], jitter=0.5, seed=7)
        m = sync.time_map(source, spans, onsets=True)
        self.assertIsNotNone(m)
        self.assertEqual(len(m.segments), 2)
        # A line start is little evidence (0.5 s): at the cut one line can land on another of the source's under the
        # wrong line, and the lines of a loosely timed translation's windows come out a little sloped (their lags here
        # 43.4 to 42.9 s: the last lines 0.6 s off, within the aligner's search).
        cut = [i for i, (true, sub) in enumerate(pairs) if sub[0] > true[0]][0]
        shifts = [35.2 + sub[0] - true[0] for true, sub in pairs]
        off = [i for i, ((start, end), shift) in enumerate(zip(spans, shifts))
               if abs(m.apply(start, end, i)[0] - (start - shift * 1000)) > 750]
        self.assertLessEqual(len(off), 1)
        self.assertTrue(set(off) <= {cut - 1, cut}, (off, cut))
        in_step = self.write(cues(merged, jitter=0.5, seed=7))
        before, mtime = in_step.read_bytes(), aged(in_step)
        self.assertIsNone(sync.sync_srt(in_step, source, onsets=True))
        self.assertEqual((in_step.read_bytes(), in_step.stat().st_mtime_ns), (before, mtime))

    def test_a_rate_and_a_step_together_are_followed(self):
        """25/23.976 with a step: the global fit takes the rate and one lag (half the file 8 s off); the windows split
        it at the step."""
        speech, act = long_audio()
        rate = 25 / FILM
        pairs = step_pairs(speech, 600, 8.0)
        spans = cues(rescaled([sub for _, sub in pairs], rate))

        def errors(m):  # audio = subtitles / rate - the step
            return [abs(m.apply(s, e, i)[0] - (s / rate - (sub[0] - true[0]) * 1000))
                    for i, ((s, e), (true, sub)) in enumerate(zip(spans, pairs))]

        m = sync.time_map(act, spans)
        with unittest.mock.patch.object(sync, "window_lags", return_value=np.zeros((0, 3))):
            global_fit = sync.time_map(act, spans)
        self.assertAlmostEqual(global_fit.segments[0].rate, rate, places=12)
        self.assertGreater(np.median(errors(global_fit)), 4000)
        self.assertEqual(len(m.segments), 2)
        self.assertLessEqual(max(errors(m)), 200)

    def test_the_last_window_is_not_crowded_onto_the_one_before(self):
        """The window ending at the file's end is added only HOP_S / 2 or more after the last regular one: two windows
        a frame apart would make one chance peak a run of two."""
        rng = np.random.default_rng(0)
        for n, centres in ((2401, [120.0]), (3299, [120.0, 180.0]), (3300, [120.0, 180.0, 210.0]),
                           (12000, list(np.arange(120.0, 1081.0, 60.0)))):
            with self.subTest(n=n):
                ref, mask = (rng.random(n) < 0.4).astype(float), (rng.random(n) < 0.3).astype(float)
                np.testing.assert_allclose(sync.window_lags(ref, mask)[:, 0], centres)

    def test_a_file_later_than_the_global_search_is_found_by_its_windows(self):
        """90.8 or 95 s late: past the ±90 s the global fit searches (90.8 s: it takes its edge, 90.0 s, which is
        within LINE_TOL of the line but does not count as agreeing with it), within the windows' ±100 s; the whole
        file's peak at that lag is clear (MIN_Z, MIN_GAIN over not moving), so the line is taken."""
        speech, act = long_audio()
        for late in (90.8, 95.0):
            with self.subTest(late=late):
                spans = cues(speech, late)
                self.assertLessEqual(abs(sync.coarse_offset(act, sync.cue_mask(spans, NL))[0]), 90.0)
                m = sync.time_map(act, spans)
                self.assertIsNotNone(m)
                [segment] = m.segments
                self.assertAlmostEqual(segment.lag_ms, late * 1000, delta=150)
                self.assertWithin(m, spans, [late] * len(spans), 200)

    def windows(self, n_s, lags, z):
        """window_lags rows over n_s seconds: (centre, lag(centre), z)."""
        centres = np.arange(120.0, n_s - 119.0, 60.0)
        return np.stack([centres, [lags(c) for c in centres], np.full(len(centres), z)], axis=1)

    def test_one_line_the_global_fit_did_not_take_needs_a_clear_peak_over_the_whole_file(self):
        """Windows that agree on a lag (here made to) move the file only when the whole file peaks there: MIN_Z (or
        ONSET_MIN_Z) and MIN_GAIN over not moving. Unrelated cues don't, a file really that late does."""
        speech, act = long_audio()
        source = sync.onset_mask(cues(speech), NL)
        merged = [span for i, span in enumerate(speech) if i % 3]
        mixed_speech, mixed_act = long_audio(1)
        rng = np.random.default_rng(1)
        mixed = [(s + 30, e + 30) if rng.random() < 0.44 else (s, e) for s, e in mixed_speech]  # 44% of lines 30 s late
        sparse_speech = bursts(5, LONG)
        sparse_source = sync.onset_mask(cues(sparse_speech), NL)
        sparse = cues([span for i, span in enumerate(sparse_speech) if i % 4 == 0], 95.0, jitter=0.8, seed=7)
        cases = [  # (reference, cues, onsets, the windows' lag, the lag wanted or None)
            (act, cues(bursts(200, LONG)), False, 30.0, None),
            (act, cues(speech, 30.0), False, 30.0, 30.0),
            (mixed_act, cues(mixed, seed=1), False, 30.0, None),  # 30 s peaks at z 5.8, but not 3 over 0 (7.1)
            (source, cues(merged, jitter=0.5, seed=7), True, 30.0, None),  # in step: windows at 30 s are wrong
            (source, cues([s for i, s in enumerate(bursts(300, LONG)) if i % 3], jitter=0.5, seed=7), True, 30.0, None),
            (source, cues(merged, 30.0, jitter=0.5, seed=7), True, 30.0, 30.0),
            (sparse_source, sparse, True, 95.0, None),  # a quarter of the lines, loosely: z 5.8 < ONSET_MIN_Z at 95 s
        ]
        for i, (ref, spans, onsets, line, want) in enumerate(cases):
            with self.subTest(case=i), unittest.mock.patch.object(
                    sync, "window_lags", return_value=self.windows(LONG, lambda c: line, 9.0)):
                m = sync.time_map(ref, spans, onsets=onsets)
                if want is None:
                    self.assertIsNone(m)
                else:
                    self.assertAlmostEqual(m.segments[0].lag_ms / 1000, want, delta=0.2)

    def test_onset_windows_need_a_higher_peak_than_audio_windows(self):
        """The windows of two onset masks peak higher by chance (unrelated pairs' best window: up to 6.4) than the
        audio's (4.8): a line from onsets needs WIN_Z_ONSET, from the audio WIN_Z."""
        self.assertEqual((sync.WIN_Z, sync.WIN_Z_ONSET), (5.0, 7.0))
        steps = lambda c: 35.2 if c <= 540 else 43.2 if c >= 660 else 0.0  # noqa: E731
        speech, act = long_audio()
        source = sync.onset_mask(cues(speech), NL)
        pairs = step_pairs([span for i, span in enumerate(speech) if i % 3], 600, 8.0)
        tr = cues([(start + 35.2, end + 35.2) for _, (start, end) in pairs], jitter=0.5, seed=7)
        audio_pairs = step_pairs(speech, 600, 8.0)
        sub = cues([(start + 35.2, end + 35.2) for _, (start, end) in audio_pairs])
        for z, onset_segments, audio_segments in ((6.9, 1, 2), (7.0, 2, 2), (4.9, 1, 1)):
            with self.subTest(z=z), unittest.mock.patch.object(sync, "window_lags",
                                                               return_value=self.windows(LONG, steps, z)):
                self.assertEqual(len(sync.time_map(source, tr, onsets=True).segments), onset_segments)
                self.assertEqual(len(sync.time_map(act, sub).segments), audio_segments)

    def onset_null(self, seconds, seed, generators=(20000, 40000)):
        """A source's onset mask and an unrelated translation (merged lines, loosely timed), seconds long."""
        n = int(seconds / sync.FRAME_S)
        source = sync.onset_mask(cues(bursts(generators[0] + seed, seconds), seed=seed), n)
        other = [span for i, span in enumerate(bursts(generators[1] + seed, seconds)) if i % 3]
        return source, cues(other, jitter=0.5, seed=7)

    def test_unrelated_translations_are_not_moved_by_chance_windows(self):
        """Seeds whose windows once made a chance line (two windows at z 5-6 moved the whole file, its own global
        peak z 2.9-5.0), and others."""
        cases = [(1200, seed) for seed in (139, 144, 211, 226, 254, 255, 272, 299, 302, 319, 335, 351, 0, 1, 2, 3)]
        cases += [(2700, 23), (2700, 52), (250, 180)]
        for seconds, seed in cases:
            with self.subTest(seconds=seconds, seed=seed):
                source, spans = self.onset_null(seconds, seed, (1000, 5000) if seconds == 250 else (20000, 40000))
                self.assertIsNone(sync.time_map(source, spans, onsets=True))
        source, spans = self.onset_null(1200, 5, (1000, 5000))
        path = self.write(spans)
        before, mtime = path.read_bytes(), aged(path)
        self.assertIsNone(sync.sync_srt(path, source, onsets=True))
        self.assertEqual((path.read_bytes(), path.stat().st_mtime_ns), (before, mtime))


class AfterAudioTest(unittest.TestCase):
    """Te Karere 2022-03-02's English captions as supplied run to 32:16.9 on 24:52.7 of audio (they keep the broadcast's
    ad breaks): what is shown after the audio ends is over nothing."""

    LINES = [(1485760, 1491600, "Awesome, it’s awesome to hear what\nyou’ve just explained, Te Okiwa."),
             (1491600, 1496720, "I’m glad that you weren’t impacted\nby the abusive language,"),
             (1496720, 1500200, "that you weren’t insulted\nor assaulted."),
             (1922320, 1923880, "Kia ora tātou."),
             (1928000, 1934600, "Captions were made possible\nwith funding from Te Māngai Pāho."),
             (1934600, 1936920, "Copyright TVNZ 2020.")]
    END_S = 1492.73

    def written(self, temp, lines):
        path = Path(temp) / "tr.srt"
        stamp = lambda ms: f"{ms // 3600000:02d}:{ms // 60000 % 60:02d}:{ms // 1000 % 60:02d},{ms % 1000:03d}"
        path.write_text("".join(f"{i}\n{stamp(a)} --> {stamp(b)}\n{t}\n\n" for i, (a, b, t) in enumerate(lines, 1)),
                        encoding="utf-8")
        return path

    def test_lines_whose_middle_is_after_the_audios_end_are_dropped_traced_and_checked(self):
        """The line across the end (24:51.6-24:56.7, its middle 1.4 s after it) goes with the four after it; the check
        fails, as more than MAX_AFTER lines were past the end."""
        from learnsubs import trace
        with tempfile.TemporaryDirectory() as temp:
            path = self.written(temp, self.LINES)
            with trace.recording(Path(temp)):
                self.assertEqual(sync.drop_after(path, self.END_S), 5)
            self.assertEqual(sync._dialogue(sync._load(path)), [(1485760, 1491600)])
            notes = [json.loads(l) for l in (Path(temp) / "trace.jsonl").read_text().splitlines()]
        dropped = [n for n in notes if n["kind"] == "sync.after"]
        self.assertEqual([(n["t0"], n["text"]) for n in dropped][-1], (1934600, "Copyright TVNZ 2020."))
        self.assertTrue(all(n["why"] == "after the audio's end (24:52.7)" for n in dropped))
        [check] = [n for n in notes if n["kind"] == "check"]
        self.assertEqual((check["name"], check["value"], check["threshold"], check["pass"]),
                         ("translation.after_audio", 5, sync.MAX_AFTER, False))

    def test_a_file_within_the_audio_is_untouched(self):
        with tempfile.TemporaryDirectory() as temp:
            path = self.written(temp, self.LINES[:1])
            before = path.read_bytes()
            self.assertEqual(sync.drop_after(path, self.END_S), 0)
            self.assertEqual(path.read_bytes(), before)

    def test_without_the_audio_nothing_is_dropped(self):
        """A translation added to a stored source has no audio to measure: its lines are kept."""
        with tempfile.TemporaryDirectory() as temp:
            path = self.written(temp, self.LINES)
            self.assertEqual(sync.drop_after(path, 0.0), 0)
            self.assertEqual(len(sync._dialogue(sync._load(path))), 6)


if __name__ == "__main__":
    unittest.main()
