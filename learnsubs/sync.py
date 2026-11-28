"""Coarse sync: subtitles made for another release (one that opens with a promo, say) can be tens of seconds off the
audio, past the ±3 s the aligner searches per cue. A file clearly off its reference is rewritten onto the reference's
timeline before anything reads it. The source's reference is the audio: its cues' on/off pattern is cross-correlated
with the audio's speech activity over ±90 s. A translation's is the corrected source (its timing can follow the speech
too loosely to be found on the audio): their line starts are cross-correlated, which holds however its lines end.
Subtitles made for another frame rate (25 fps against 23.976, 4%: a minute by the end of a film) are found by the same
correlation of their times rescaled by each standard ratio, and mapped with a rate as well as a lag. Timing that drifts
(a non-standard rate) or steps (another cut: a scene or a promo more or less) is followed by the same correlation over
four-minute windows: their lags make lines, and each cue goes to one line, a step falling between two cues."""
import itertools
import math
from dataclasses import dataclass, field
from pathlib import Path

import numpy as np

from . import trace

FRAME_S = 0.1
MIN_SHIFT_S = 2.5  # less is left to the aligner's per-cue search
# A clear peak, for cues against the audio's activity: synced and 35 s late tracks measured 5.1-16.0 (one drifting
# excerpt 4.1), cues of no match (rolled, or another film's) at most 3.9 in 147 trials.
MIN_Z = 5.0
# For a translation's line starts against its source's: 35 s late measured 11.4-20.0 (the drifting excerpt 5.8), no
# match at most 4.7 in 136 trials. An accepted limit: at 6.0 the identity fit moved 28 of 7,800 short, sparse unrelated
# synthetic translations (z 6.0-6.6).
ONSET_MIN_Z = 6.0
MIN_GAIN = 3.0  # the peak this much above zero lag: synced tracks peak at zero (within 0.2 s)
BAND_HZ = (300, 3000)  # speech
MEDIAN_S = 5.0  # a frame is active when louder than the median of the frames this far either side
ONSET_S = 0.5  # the box around each line start
FILM = 24000 / 1001  # "23.976" fps
_FPS = {"23.976": FILM, "24": 24.0, "25": 25.0}
# Subtitle time over audio time for a release made at another frame rate: PAL speed-up (23.976 or 24 -> 25), its
# reverse, and 24 against 23.976 (also 30 against 29.97). The identity first.
RATIOS = (1.0, 25 / FILM, FILM / 25, 25 / 24, 24 / 25, 24 / FILM, FILM / 24)
# A ratio's peak must be this much above the identity's: true ratios measured 3.6-5.2 above it, synced tracks at most
# 0.7 (a drifting excerpt).
RATIO_GAIN = 2.0
# A translation's ratio (against its source's onsets) needs this peak and this gain over the identity's: unrelated
# translations fit a ratio by chance at up to z 7.99, gaining at most 3.59 over the identity (about 9,800 files). At
# short lengths a chance fit can pass z 7.0, so there the gain does the work, with about 0.4 either side of 4.0: the
# worst unrelated gain 3.59, the weakest real case 4.41. Real translations at another frame rate measured z 11.3-20.0
# with all their lines (gain 7.3 or more), down to 7.7 with a third of them on a 300 s excerpt (gain 4.4).
ONSET_RATIO_Z, ONSET_RATIO_GAIN = 7.0, 4.0
WIN_S, HOP_S = 240.0, 60.0  # the windows a lag is measured over, and how far apart they start
# A window's peak counts at this z: without a match a 240 s window measured at most 4.8 (1530 windows).
WIN_Z = 5.0
# The same for two onset masks, which peak higher by chance: unrelated pairs' best window measured up to 6.98, with a
# single window at 7.77 (4,468 files): what keeps a chance window from making a line is that a line needs a run of two;
# real late or cut translations' windows 5.9-18.5, median 12.5 (175 windows).
WIN_Z_ONSET = 7.0
# s: a window continues a line when its lag is this close to the previous one (synced windows vary +-0.2 s; a drift of
# 0.35 s/min moves 0.35 s per hop); lines this close to one straight line are one drifting line.
LINE_TOL = 1.0
# A window counts only when the cues cover its own span at least this share as densely as the whole file: one inside a
# long cue-free stretch (an action scene, a montage) sees only cues 70-100 s away, its curve is flat elsewhere and its
# chance peak reaches z 6-12: two such windows made a line that moved a synced track's cues next to the stretch.
MIN_COVER = 1 / 3
SWITCH_COST = 3.0  # moving from one line to a later one costs this many standard deviations of a cue's evidence


def activity(wav: Path) -> np.ndarray:
    """activity_from_levels of the speech band's log energy per FRAME_S (Hann-windowed), read in blocks: a film is
    never in memory at once."""
    import soundfile as sf
    rate = sf.info(str(wav)).samplerate
    hop = round(rate * FRAME_S)
    freqs = np.fft.rfftfreq(hop, 1 / rate)
    band, window = (freqs >= BAND_HZ[0]) & (freqs <= BAND_HZ[1]), np.hanning(hop)
    energy = []
    for block in sf.blocks(str(wav), blocksize=hop * 600, dtype="float32", always_2d=True):
        frames = len(block) // hop
        x = block[:frames * hop].mean(axis=1).reshape(frames, hop) * window
        energy.append((np.abs(np.fft.rfft(x, axis=1)[:, band]) ** 2).sum(axis=1))
    return activity_from_levels(np.log(np.concatenate(energy) + 1e-9) if energy else np.zeros(0))


def activity_from_levels(band_log_energy) -> np.ndarray:
    """1 where a frame is louder than the median of the MEDIAN_S around it (the ends repeated past the edges): local,
    so a stretch of loud score or effects is not all active."""
    level = np.asarray(band_log_energy, dtype=float)
    if not len(level):
        return level
    half = int(round(MEDIAN_S / FRAME_S))
    windows = np.lib.stride_tricks.sliding_window_view(np.pad(level, half, mode="edge"), 2 * half + 1)
    median = np.concatenate([np.median(windows[i:i + 10000], axis=1) for i in range(0, len(level), 10000)])
    return (level > median).astype(float)


def cue_mask(spans_ms, n: int) -> np.ndarray:
    """1 on the frames (of FRAME_S, over n) whose centre a cue (start, end in ms) covers."""
    mask = np.zeros(n)
    per_frame = FRAME_S * 1000
    for start, end in spans_ms:
        first, stop = (int(np.ceil((t - per_frame / 2) / per_frame)) for t in (start, end))
        mask[max(0, first):max(0, stop)] = 1
    return mask


def onset_mask(spans_ms, n: int) -> np.ndarray:
    """1 within ONSET_S centred on the frame (of FRAME_S, over n) each cue (start, end in ms) starts in."""
    mask = np.zeros(n)
    half = int(round(ONSET_S / FRAME_S)) // 2
    for start, _ in spans_ms:
        frame = int(start // (FRAME_S * 1000))
        mask[max(0, frame - half):max(0, frame + half + 1)] = 1
    return mask


def coarse_offset(act: np.ndarray, mask: np.ndarray, max_s: float = 90.0) -> tuple[float, float, float]:
    """(seconds the subtitles are late by, the peak's z over all lags, z at zero lag), searching ±max_s but no more
    than a third of the audio. (0, 0, 0) when either side is flat."""
    n = min(len(act), len(mask))
    if not n:
        return 0.0, 0.0, 0.0
    v, s = act[:n] - act[:n].mean(), mask[:n] - mask[:n].mean()
    k_max = min(int(round(max_s / FRAME_S)), n // 3)
    lags = np.arange(-k_max, k_max + 1)
    # The mean-removed dot product per frame of overlap, with the subtitles moved k frames earlier: sum v[t] s[t + k],
    # every k at once by FFT (zero-padded past n + k_max, so no lag wraps onto another).
    size = 1 << int(np.ceil(np.log2(n + k_max + 1)))
    c = np.fft.irfft(np.conj(np.fft.rfft(v, size)) * np.fft.rfft(s, size), size)[lags % size] / (n - np.abs(lags))
    spread = c.std()
    if not spread > 1e-12:
        return 0.0, 0.0, 0.0
    i = int(np.argmax(c))
    return round(float(lags[i]) * FRAME_S, 3), float((c[i] - c.mean()) / spread), float((c[k_max] - c.mean()) / spread)


def decide(lag: float, z: float, z0: float, min_z: float = MIN_Z) -> float:
    """The shift to apply, else 0.0."""
    return lag if abs(lag) >= MIN_SHIFT_S and z >= min_z and z - z0 >= MIN_GAIN else 0.0


def rate_name(rate: float) -> str:
    """"25/23.976" for a ratio of standard frame rates, else the number."""
    names = [f"{a}/{b}" for a, fa in _FPS.items() for b, fb in _FPS.items() if a != b and abs(rate - fa / fb) < 1e-9]
    return names[0] if names else f"{rate:.4f}"


@dataclass
class Segment:
    """Subtitle times in [sub_from_ms, sub_to_ms) go to audio time = subtitle time / rate - lag_ms."""
    sub_from_ms: float
    sub_to_ms: float
    rate: float
    lag_ms: float

    def to_audio(self, ms: float) -> float:
        return ms / self.rate - self.lag_ms


@dataclass
class TimeMap:
    """Subtitle time to audio time, by segments of subtitle time. drop: indices of cues (in the order time_map was
    given them) to remove. z, z0: the global fit's peak and zero-lag confidence (z, for one line the global fit didn't
    give: the whole file's peak where it puts the cues)."""
    segments: list[Segment]
    drop: set[int] = field(default_factory=set)
    z: float = 0.0
    z0: float = 0.0

    def segment(self, start_ms: float) -> Segment | None:
        return next((s for s in self.segments if s.sub_from_ms <= start_ms < s.sub_to_ms), None)

    def _mapped(self, start_ms: float, end_ms: float) -> tuple[int, int] | None:
        """(start, end) on the audio by the segment holding the start, both ends alike; None in no segment."""
        if (segment := self.segment(start_ms)) is None:
            return None
        start, end = (round(segment.to_audio(t)) for t in (start_ms, end_ms))
        return start, end

    def why_dropped(self, start_ms: float, end_ms: float, index: int | None = None) -> str | None:
        """Why apply drops this cue: "a stretch the audio lacks" (in drop, or in no segment), "before the audio" (its
        midpoint maps before 0: the release the subtitles were made for has more at its start, a promo say, and the
        line is mostly in it); None when it is kept.
        The midpoint, from Link Click's two Bilibili files (a 35 s promo the film lacks): the promo's last line,
        追番 拜托了 "Please follow the show", maps to -1.00..+0.60 s and -1.28..+0.72 s (62% and 64% before 0; midpoints
        -0.20 and -0.28 s). Clamped it was a line over silence at the film's start. A film's real first line keeps its
        midpoint after 0 however a sync errs (by up to 0.2 s): of the corpus's first lines, the nearest the start is
        Hanamaru's おはよう！ "Good morning!" at 0.28-1.72 s, dropped only by a sync 1.0 s early. A rule on the start
        alone (any part before 0) would drop it at 0.28 s early. Thin on the promo's side: a promo line ending 0.2 s
        later would be kept."""
        if index in self.drop or (span := self._mapped(start_ms, end_ms)) is None:
            return "a stretch the audio lacks"
        start, end = span
        return "before the audio" if end <= 0 or start + end < 0 else None

    def apply(self, start_ms: float, end_ms: float, index: int | None = None) -> tuple[int, int] | None:
        """A cue's (start, end) on the audio: by the segment holding its start, both ends alike. None when it is to be
        dropped (why_dropped); a start before 0 is clamped to 0."""
        if self.why_dropped(start_ms, end_ms, index):
            return None
        start, end = self._mapped(start_ms, end_ms)
        return max(0, start), end

    def window(self, start_ms: float, end_ms: float) -> tuple[int, int] | None:
        """A song window's (start, end) on the audio, mapped as a cue is: None in no segment or ending at or before 0;
        a start before 0 clamped to 0, however much of it is before (a song isn't a line: what of it plays is kept)."""
        if (span := self._mapped(start_ms, end_ms)) is None or span[1] <= 0:
            return None
        return max(0, span[0]), span[1]


def window_lags(ref: np.ndarray, mask: np.ndarray, max_s: float = 100.0) -> np.ndarray:
    """Per window of ref (WIN_S, every HOP_S, and one ending at its end if that starts HOP_S / 2 or more after the
    last): (centre s, the lag s the mask is late by there, searched ±max_s, its peak's z over those lags). The mask is
    mean-removed over the whole file and taken as 0 beyond it. No row for a window the mask covers less than MIN_COVER
    as densely as the whole file, and none when ref is shorter than a window."""
    n, win, hop, k = len(ref), round(WIN_S / FRAME_S), round(HOP_S / FRAME_S), round(max_s / FRAME_S)
    if n < win:
        return np.zeros((0, 3))
    starts = np.arange(0, n - win + 1, hop)
    if n - win - starts[-1] >= hop / 2:  # the end too, unless that window is mostly the last one again
        starts = np.append(starts, n - win)
    m = np.zeros(n)
    m[:min(n, len(mask))] = mask[:n]
    s = np.zeros(n + 2 * k)
    s[k:k + n] = m - m.mean()
    view = np.lib.stride_tricks.sliding_window_view
    v = view(np.asarray(ref, dtype=float), win)[starts]
    v = v - v.mean(axis=1, keepdims=True)
    # c[w, j] = sum over t of v[w, t] s[start + t + j], the mask (j - k) frames later; no wrap: t + j < win + 2k <= size
    size = 1 << int(np.ceil(np.log2(win + 2 * k)))
    spectrum = np.conj(np.fft.rfft(v, size)) * np.fft.rfft(view(s, win + 2 * k)[starts], size)
    c = np.fft.irfft(spectrum, size)[:, :2 * k + 1]
    spread = c.std(axis=1)
    own = view(m, win)[starts].mean(axis=1)  # how much of each window the mask covers
    ok = (v.std(axis=1) > 0) & (spread > 1e-12) & (own >= MIN_COVER * m.mean())
    best = np.argmax(c, axis=1)
    z = (c[np.arange(len(c)), best] - c.mean(axis=1)) / np.where(ok, spread, 1.0)
    return np.stack([(starts + win / 2) * FRAME_S, (best - k) * FRAME_S, z], axis=1)[ok]


def _theil_sen(t, lag) -> tuple[float, float]:
    """(intercept, slope) of lag over t: the median of the pairwise slopes, and the median intercept under it."""
    t, lag = np.asarray(t), np.asarray(lag)
    i, j = np.triu_indices(len(t), 1)
    slope = float(np.median((lag[j] - lag[i]) / (t[j] - t[i]))) if len(i) else 0.0
    return float(np.median(lag - slope * t)), slope


def _lines(windows: np.ndarray, min_z: float = WIN_Z) -> list[tuple[float, float]]:
    """Lines lag(t) = a + b t (s, t the audio's time) through the windows: runs of windows with z >= min_z (in time
    order) each within LINE_TOL of the last, of 2 or more; a run starting within LINE_TOL of where the previous one
    ended continues it; runs all within LINE_TOL of one straight line are one (a drift). A run over WIN_S or more is
    a Theil-Sen line, a shorter one its median lag."""
    runs: list[list] = []
    for t, lag, _ in windows[windows[:, 2] >= min_z]:
        if runs and abs(lag - runs[-1][-1][1]) <= LINE_TOL:
            runs[-1].append((t, lag))
        else:
            runs.append([(t, lag)])
    merged: list[list] = []
    for run in (run for run in runs if len(run) >= 2):
        if merged and abs(run[0][1] - merged[-1][-1][1]) <= LINE_TOL:
            merged[-1].extend(run)
        else:
            merged.append(run)
    if len(merged) > 1:
        t, lag = np.array([p for run in merged for p in run]).T
        a, b = _theil_sen(t, lag)
        if np.abs(lag - (a + b * t)).max() <= LINE_TOL:
            merged = [list(zip(t, lag))]
    lines = []
    for run in merged:
        t, lag = np.array(run).T
        lines.append(_theil_sen(t, lag) if t[-1] - t[0] >= WIN_S else (float(np.median(lag)), 0.0))
    return lines


def _assign(evidence: np.ndarray, cost: float) -> np.ndarray:
    """The line (column) each cue (row, in subtitle order) goes on: the most evidence in all, lines taken in order
    (later ones only, any skipped), each move to a later line costing `cost`. By dynamic programming, one line at a
    time over all the cues: best[j][i], the best for the first i cues with the last on line j, starts cue 0 on line j
    for nothing or moves at s from the best earlier line, best[<j][s] - cost; the move is the earliest of the best."""
    n, lines = evidence.shape
    sums = np.vstack([np.zeros(lines), np.cumsum(evidence, axis=0)])  # sums[i, j]: cues before i on line j
    earlier = np.full(n + 1, -np.inf)  # the best on any line before j, and which
    earlier_line = np.zeros(n + 1, int)
    best, start = np.full((lines, n + 1), -np.inf), np.zeros((lines, n + 1), int)
    came_from = np.empty((lines, n + 1), int)  # the earlier line a move onto line j at s comes from
    index = np.arange(n)
    for j in range(lines):
        gain = earlier[:n] - cost - sums[:n, j]  # line j from cue s on (s >= 1), after an earlier line's best
        gain[0] = 0.0  # line j from the first cue
        top = np.maximum.accumulate(gain)
        first = np.maximum.accumulate(np.where(np.r_[True, gain[1:] > top[:-1]], index, 0))  # the earliest such s
        best[j, 1:], start[j, 1:], came_from[j] = sums[1:, j] + top, first, earlier_line
        better = best[j] > earlier
        earlier, earlier_line = np.where(better, best[j], earlier), np.where(better, j, earlier_line)
    assign, i, j = np.empty(n, int), n, int(np.argmax(best[:, n]))
    while i > 0:
        s = start[j, i]
        assign[s:i] = j
        i, j = s, came_from[j, s]
    return assign


def _evidence(ref: np.ndarray, spans_ms: np.ndarray, onsets: bool) -> np.ndarray:
    """Per cue (audio times, ms): ref, mean-removed, summed over the frames the cue's own mask has (its span; or
    onsets, ONSET_S around its start). Frames beyond ref count 0."""
    total = np.concatenate([[0.0], np.cumsum(ref - ref.mean())])
    first = np.floor(spans_ms[:, 0] / (FRAME_S * 1000)).astype(int)
    if onsets:
        half = int(round(ONSET_S / FRAME_S)) // 2
        first, stop = first - half, first + half + 1
    else:
        stop = np.floor(spans_ms[:, 1] / (FRAME_S * 1000)).astype(int)
    return total[np.clip(stop, 0, len(ref))] - total[np.clip(first, 0, len(ref))]


def _clear(ref: np.ndarray, segment: Segment, spans_ms, onsets: bool, still_z0: float) -> float | None:
    """The z the whole file peaks at where one segment puts it, if that is clear: the moved cues' z at zero lag
    (coarse_offset's z0, so wherever the lag is) reaches MIN_Z (ONSET_MIN_Z for onsets) and MIN_GAIN over the unmoved
    cues' (still_z0). Else None."""
    moved = [(segment.to_audio(start), segment.to_audio(end)) for start, end in spans_ms]
    z = coarse_offset(ref, (onset_mask if onsets else cue_mask)(moved, len(ref)))[2]
    return z if z >= (ONSET_MIN_Z if onsets else MIN_Z) and z - still_z0 >= MIN_GAIN else None


def _moves(m: TimeMap, spans_ms) -> bool:
    """Whether the map moves some cue it keeps MIN_SHIFT_S or more."""
    return any((got := m.apply(start, end, i)) and abs(got[0] - start) >= MIN_SHIFT_S * 1000
               for i, (start, end) in enumerate(spans_ms))


def time_map(ref: np.ndarray, spans_ms, onsets: bool = False) -> TimeMap | None:
    """Where the cues (start, end in ms) go on ref's timeline: the audio's activity, or (onsets) a source's onset mask
    against the cues' own onsets.
    The global fit: for each of RATIOS the global lag of the cues' mask with their times divided by it; a ratio other
    than 1 when its peak is clear (MIN_Z, or ONSET_RATIO_Z) and RATIO_GAIN (ONSET_RATIO_GAIN) above the identity's,
    else the identity's lag if decide() takes it.
    Then window_lags on the cues at that rate, and the lines through them (_lines; windows from WIN_Z, or WIN_Z_ONSET
    for onsets). No line, or one line that keeps within LINE_TOL of the global fit's peak (taken or not) and within
    its search: the global fit, held to its own thresholds (the windows only confirm its peak; a 300 s file's two
    windows overlap by three quarters). Otherwise each cue goes to one line
    (_assign, in subtitle order, a move costing SWITCH_COST standard deviations of the cues' evidence): a segment per
    run of cues on one line, starting at its first cue. Where a later line puts its first cue before the previous cue
    ends (the subtitles have a stretch the audio lacks), the cues starting in that overlap without evidence are
    dropped.
    A map of one segment (one line for the whole file) is the global fit's alternative and must be as clear as it would
    have to be (_clear), else the global fit. None when the map moves no cue MIN_SHIFT_S or more."""
    if onsets:
        min_z, ratio_z, ratio_gain = ONSET_MIN_Z, ONSET_RATIO_Z, ONSET_RATIO_GAIN
    else:
        min_z, ratio_z, ratio_gain = MIN_Z, MIN_Z, RATIO_GAIN
    mask = onset_mask if onsets else cue_mask
    fits = [coarse_offset(ref, mask([(start / r, end / r) for start, end in spans_ms], len(ref))) for r in RATIOS]
    best = max(range(1, len(RATIOS)), key=lambda i: fits[i][1])
    (lag, z, z0), rate = fits[0], 1.0
    # The gain over the identity stands in for MIN_GAIN here: a 25/23.976 file with no offset peaks near zero lag too
    # (z0 13.6).
    if fits[best][1] >= ratio_z and fits[best][1] - z >= ratio_gain:
        (lag, z, z0), rate = fits[best], RATIOS[best]
        shift = lag
    else:
        shift = decide(lag, z, z0, min_z)
    whole = TimeMap([Segment(-math.inf, math.inf, rate, round(shift * 1000))], z=z, z0=z0)
    global_fit = whole if (shift or rate != 1.0) and _moves(whole, spans_ms) else None
    # The global fit, whether or not anything moves: the lag found, the shift taken, and what they were held to.
    trace.note("sync.fit", reference="source" if onsets else "audio", rate=rate, lag_s=lag, z=z, z0=z0, shift_s=shift,
               best_ratio=RATIOS[best], best_ratio_z=fits[best][1], identity_z=fits[0][1],
               thresholds={"min_z": min_z, "min_gain": MIN_GAIN, "min_shift_s": MIN_SHIFT_S, "ratio_z": ratio_z,
                           "ratio_gain": ratio_gain})
    if not len(spans_ms):
        return global_fit
    order = np.argsort([start for start, _ in spans_ms], kind="stable")  # subtitle order
    spans = np.asarray(spans_ms, dtype=float)[order]
    windows = window_lags(ref, mask([(start / rate, end / rate) for start, end in spans_ms], len(ref)))
    lines = _lines(windows, WIN_Z_ONSET if onsets else WIN_Z)
    images = [(spans / rate - a * 1000) / (1 + b) for a, b in lines]  # audio = (subtitles / rate - a) / (1 + b)
    if not lines:
        return global_fit
    if len(lines) == 1:
        line_lag = (spans[:, 0] / rate - images[0][:, 0]) / 1000  # at each cue
        searched = min(90.0, len(ref) // 3 * FRAME_S)  # coarse_offset's range
        if np.abs(line_lag - lag).max() <= LINE_TOL and np.abs(line_lag).max() <= searched:
            return global_fit
    evidence = np.stack([_evidence(ref, image, onsets) for image in images], axis=1)
    assign = _assign(evidence, SWITCH_COST * (evidence.std() or 1.0))
    placed = np.stack(images)[assign, np.arange(len(spans))]  # each cue on its line
    switches = np.flatnonzero(assign[1:] != assign[:-1]) + 1  # the first cue of each segment after the first
    unbacked = evidence[np.arange(len(spans)), assign] <= 0
    drop = set()
    for i in switches:
        overlap = (placed[:, 0] >= placed[i, 0]) & (placed[:, 0] < placed[i - 1, 1])
        drop |= {int(order[k]) for k in np.flatnonzero(overlap & unbacked)}
    bounds = [-math.inf] + [float(spans[i, 0]) for i in switches] + [math.inf]
    segments = [Segment(lo, hi, rate * (1 + lines[j][1]), lines[j][0] * 1000 / (1 + lines[j][1]))
                for lo, hi, j in zip(bounds, bounds[1:], assign[np.r_[0, switches]])]
    m = TimeMap(segments, drop, z=z, z0=z0)
    if len(segments) == 1:
        if (clear := _clear(ref, segments[0], spans_ms, onsets, fits[0][2])) is None:
            return global_fit
        m.z = clear
    return m if _moves(m, spans_ms) else None


def _load(srt: Path):
    import pysubs2
    return pysubs2.SSAFile.from_string(srt.read_text(encoding="utf-8"), format_="srt")


def _is_dialogue(e) -> bool:
    return not e.is_comment and bool(e.plaintext.strip())


def _dialogue(subs) -> list[tuple[int, int]]:
    return [(e.start, e.end) for e in subs if _is_dialogue(e)]


def srt_mask(srt: Path, n: int, onsets: bool = False) -> np.ndarray:
    """cue_mask (or onset_mask) of an SRT file's dialogue cues."""
    return (onset_mask if onsets else cue_mask)(_dialogue(_load(srt)), n)


def _note_map(srt: Path, reference: str, m: TimeMap | None, dropped=()) -> None:
    """The trace's sync.map: the segments in subtitle time (ms; null for an open end), each with the map's z (time_map
    has one for the whole map), and the lines the map dropped ({"t0", "t1" in the file's time, "text", "why":
    TimeMap.why_dropped, "at": where the segment holding it puts it, null in none}). Without a move, no segments and
    no z0: the sync.fit time_map noted just before has the scores it was not moved by. reference: what the file was
    put on ("audio", "source"; "words" for anchors.py's map, from the words the file shares with the source)."""
    ms = lambda t: round(t) if math.isfinite(t) else None
    trace.note("sync.map", side=srt.stem, reference=reference, moved=m is not None,
               segments=[{"t0": ms(s.sub_from_ms), "t1": ms(s.sub_to_ms), "lag_s": round(s.lag_ms / 1000, 3),
                          "rate": s.rate, "z": m.z} for s in m.segments] if m else [],
               z0=m.z0 if m else None, dropped=list(dropped))


def sync_srt(srt: Path, reference: np.ndarray, onsets: bool = False) -> dict | None:
    """Rewrites srt onto the reference's timeline by its time_map when it is clearly off it: the audio's activity, or
    (onsets) the onset mask of the source a translation goes with, compared with the translation's own onsets and held
    to ONSET_MIN_Z. Every cue goes through TimeMap.apply (rewrite). Returns rewrite's account when it was moved;
    otherwise the file is untouched."""
    subs = _load(srt)
    m = time_map(reference, _dialogue(subs), onsets)
    if m is None:
        _note_map(srt, "source" if onsets else "audio", m)
        return None
    return rewrite(srt, subs, m, "source" if onsets else "audio")


def rewrite(srt: Path, subs, m: TimeMap, reference: str) -> dict:
    """srt (its subtitles `subs`, as _load read them) rewritten through the map: every cue goes through TimeMap.apply
    (what it drops is removed, and its dialogue traced in sync.map, with the `reference` it was put on). Returns {"lag":
    the median shift (s), "rate", "segments": [(from s, to s, rate, lag s)], "z", "z0", "dropped": cues removed,
    "map"}."""
    dialogue, kept, shifts, lines = itertools.count(), [], [], []  # time_map's cue indices: the dialogue cues in order
    for e in subs:
        index = next(dialogue) if _is_dialogue(e) else None
        if index is not None and (segment := m.segment(e.start)):
            shifts.append(e.start - segment.to_audio(e.start))
        if (span := m.apply(e.start, e.end, index)) is not None:
            e.start, e.end = span
            kept.append(e)
        elif index is not None:
            lines.append({"t0": e.start, "t1": e.end, "text": e.plaintext, "why": m.why_dropped(e.start, e.end, index),
                          "at": m._mapped(e.start, e.end)})
    _note_map(srt, reference, m, lines)
    dropped, subs.events = len(subs) - len(kept), kept
    subs.save(str(srt), format_="srt")
    return {"lag": round(float(np.median(shifts)) / 1000, 3) if shifts else 0.0, "rate": m.segments[0].rate,
            "segments": [(s.sub_from_ms / 1000, s.sub_to_ms / 1000, s.rate, s.lag_ms / 1000) for s in m.segments],
            "z": m.z, "z0": m.z0, "dropped": dropped, "map": m}


# A translation with more of its lines than this after the audio's end, once on its timeline, doesn't fit the audio
# (the check translation.after_audio): none of the corpus's in-sync translations has one, and Te Karere's captions,
# timed with the broadcast's ad breaks in, had 54 (unmoved). Two leave room for a credit or two after the film.
MAX_AFTER = 2


def drop_after(srt: Path, end_s: float) -> int:
    """srt (a translation on the audio's timeline) without the dialogue lines whose middle is at or after the audio's
    end (end_s; 0 for an audio of unknown length, when none is), as TimeMap.why_dropped drops a line mostly before its
    start: each traced (sync.after), and the check translation.after_audio (how many, at most MAX_AFTER). Returns how
    many; the file is rewritten only when there is one."""
    if not end_s:
        return 0
    subs, end = _load(srt), end_s * 1000
    after = [e for e in subs if _is_dialogue(e) and e.start + e.end >= 2 * end]
    clock = f"{int(end_s // 60)}:{end_s % 60:04.1f}"
    for e in after:
        trace.note("sync.after", side=srt.stem, t0=e.start, t1=e.end, text=e.plaintext,
                   why=f"after the audio's end ({clock})")
    trace.note("check", name="translation.after_audio", value=len(after), op="<=", threshold=MAX_AFTER,
               **{"pass": len(after) <= MAX_AFTER})
    if after:
        gone = set(map(id, after))
        subs.events = [e for e in subs if id(e) not in gone]
        subs.save(str(srt), format_="srt")
        print(f"{srt.stem}: {len(after)} line{'s' * (len(after) != 1)} after the audio's end ({clock}) dropped")
    return len(after)
