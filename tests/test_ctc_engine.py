"""The generic CTC engine: audio pieces, column planning, emissions and per-cue alignment on synthetic log-probs."""
import copy
import importlib.util
import io
import math
import string
import time
import unittest
from contextlib import redirect_stdout
from dataclasses import replace
from types import SimpleNamespace
from unittest.mock import patch

from learnsubs.ctc import engine, pieces, streams
from learnsubs.ctc.models import REGISTRY
from learnsubs.ctc.streams import Targets
from learnsubs.text import Word

HAS_TORCH = importlib.util.find_spec("torch") is not None

# The one spec, as these tests were written for it: its letters' probabilities as the model gives them, no tail, a
# character of any width weighing 1. The tests that need those turn them on (replace).
SPEC = replace(REGISTRY["omniasr-300m-v2"], renorm=False, tail_s=0.0, wide=1.0, stream="written")
VOCAB = {"<blank>": 0, **{ch: i + 1 for i, ch in enumerate(string.ascii_lowercase)}}
BLANK, OTHER = VOCAB["<blank>"], VOCAB["z"]  # no cue below uses z
FRAME_S = 0.02
SHIFTS = [round(-3.0 + 0.05 * i, 2) for i in range(121)]  # estimate_offsets' candidate shifts


def word(letters):
    return Word(letters, letters, "", letters, "", written=letters)


def cue(*words):
    return [word(w) for w in words]


def aligner(spec=SPEC, vocab=VOCAB):
    """An aligner whose table holds every column of `vocab`."""
    a = engine.CtcAligner(spec, vocab, remote=True)
    a.set_columns(list(range(len(vocab))))
    return a


def hiding(words, vocab, blank):
    """The written stream's targets, but a word of question marks is a word whose characters the vocabulary lacks:
    one any-letter token for each."""
    t = streams.STREAMS["written"](words, vocab, blank)
    return Targets([[streams.ANY] * len(w.written) if set(w.written) == {"?"} else ids for w, ids in zip(words, t.ids)])


HIDING = replace(SPEC, stream="hiding")


class PiecesTest(unittest.TestCase):
    def test_pieces_cover_the_audio_with_context_either_side(self):
        sr = pieces.SR
        self.assertEqual(pieces.pieces(0, 30.0, 2.0), [])
        self.assertEqual(pieces.pieces(10 * sr, 30.0, 2.0), [(0, 10 * sr, 0, 10 * sr)])
        self.assertEqual(pieces.pieces(30 * sr, 30.0, 2.0), [(0, 30 * sr, 0, 30 * sr)])
        self.assertEqual(pieces.pieces(65 * sr, 30.0, 2.0),
                         [(0, 32 * sr, 0, 30 * sr), (28 * sr, 62 * sr, 2 * sr, 30 * sr), (58 * sr, 65 * sr, 2 * sr, 5 * sr)])
        self.assertEqual(pieces.pieces(25 * sr, 10.0, 1.0),
                         [(0, 11 * sr, 0, 10 * sr), (9 * sr, 21 * sr, sr, 10 * sr), (19 * sr, 25 * sr, sr, 5 * sr)])


class PlanColumnsTest(unittest.TestCase):
    def test_columns_are_the_blank_then_every_target_id_sorted(self):
        cues_words = [((0.0, 1.0), cue("kob", "a")), ((1.0, 2.0), cue("ba", "'-")), ((2.0, 3.0), cue(""))]
        self.assertEqual(aligner().plan_columns(cues_words), [0, 1, 2, 11, 15])

    def test_the_blank_comes_first_whatever_its_id(self):
        vocab = {"a": 0, "b": 1, "<blank>": 2, "c": 3}
        cols = aligner(replace(SPEC, blank=2), vocab).plan_columns([((0.0, 1.0), cue("cab"))])
        self.assertEqual(cols, [2, 0, 1, 3])

    def test_planning_needs_no_columns_set(self):
        a = aligner()
        a.set_columns([0, 1])
        self.assertEqual(a.plan_columns([((0.0, 1.0), cue("ko"))]), [0, 11, 15])

    def test_plan_columns_leaves_any_out(self):
        with patch.dict(streams.STREAMS, {"hiding": hiding}):
            self.assertEqual(aligner(HIDING).plan_columns([((0.0, 1.0), cue("ko", "???"))]), [0, 11, 15])


class PlateauTest(unittest.TestCase):
    """A line's score over the candidate shifts is flat wherever its window holds its speech and nothing else's (a cue
    is longer than its speech): on Chainsmoker Cat S01E01 that stretch is a median 0.9 s wide."""
    OFFSETS = [round(-0.5 + 0.05 * i, 2) for i in range(21)]  # -0.5 to +0.5 s

    def at(self, lps):
        return engine.plateau_middle(self.OFFSETS, lps)

    def test_the_middle_of_the_shifts_that_fit_as_well_as_the_best(self):
        # the window holds the speech from -0.35 to +0.15 s: the first maximum is -0.35, the stretch's middle -0.1
        self.assertEqual(self.at([-40.0] * 3 + [-12.0] * 11 + [-40.0] * 7), -0.1)

    def test_a_shift_within_the_margin_of_the_best_fits_as_well(self):
        self.assertLess(engine.PLATEAU, 2.0)  # less than one frame of somebody else's speech costs (the <star>)
        lps = [-40.0] * 21
        lps[8:13] = [-12.6, -12.3, -12.0, -12.4, -14.0]  # -0.1 .. +0.1; the best at 0.0
        self.assertEqual(self.at(lps), 0.0)  # from -0.05 (-12.3) to +0.05 (-12.4): -12.6 and -14.0 are out

    def test_only_the_stretch_around_the_best(self):
        lps = [-40.0] * 21
        lps[2:5] = [-12.2] * 3  # as good, but apart from the best's stretch: somewhere else the text fits
        lps[10:15] = [-12.0] * 5  # 0.0 .. +0.2
        self.assertEqual(self.at(lps), 0.1)

    def test_a_single_best_shift_is_itself(self):
        lps = [-40.0] * 21
        lps[14] = -3.0
        self.assertEqual(self.at(lps), 0.2)


def film(n_frames, speech, peaks):
    """Log-probs at 20 ms frames over VOCAB, without the <star> column, shaped like a peaky CTC model's.

    Every frame puts 0.9 of its mass on one column and spreads the rest evenly over the others. That column is the
    blank inside the `speech` frame ranges, except at `peaks` (frame -> token id), and OTHER outside them: speech the
    subtitles don't cover, which only the <star> absorbs cheaply. A word's tokens therefore align to exactly their
    peak frames, one frame each with probability 0.9.
    """
    import torch
    top = torch.full((n_frames,), OTHER)
    for a, b in speech:
        top[a:b] = BLANK
    for f, tok in peaks.items():
        top[f] = tok
    em = torch.full((n_frames, len(VOCAB)), math.log(0.1 / (len(VOCAB) - 1)))
    em[torch.arange(n_frames), top] = math.log(0.9)
    return em


def uneven(em):
    """`em` with every log-prob off by about a ten-thousandth, as no two of a model's are equal: between paths that
    score exactly the same, torchaudio's forced_align (2.11) can return one that scores worse than either."""
    import torch
    return em + 1e-4 * torch.randn(em.shape, generator=torch.Generator().manual_seed(0))


def with_synthetic(em, spec=SPEC, blank=BLANK):
    """The table engine._table makes for `spec` of `em`, the kept columns with the blank's at `blank`: renormalised
    where the spec says so, then two any-letter columns of log(1 - p_blank), p_blank held just below 1, and the
    <star>."""
    import torch
    if spec.renorm:
        em = engine.renormalised(em, blank)
    any_letter = torch.log1p(-em[:, blank:blank + 1].exp().clamp(max=engine.BLANK_AT_MOST))
    return torch.cat([em, any_letter, any_letter, torch.full((em.shape[0], 1), spec.star_lp)], dim=1)


def spoken(f0, words, n_frames=40):
    """Speech of n_frames starting at frame f0, with one peak every 4 frames from f0 + 3 for each letter.
    Returns (speech span, peaks, each word's first and last peak frame)."""
    peaks, spans, f = {}, [], f0 + 3
    for w in words:
        first = f
        for ch in w.written:
            peaks[f] = VOCAB[ch]
            f += 4
        spans.append((first, f - 4))
    assert f < f0 + n_frames
    return (f0, f0 + n_frames), peaks, spans


@unittest.skipUnless(HAS_TORCH, "needs torch")
class EngineTest(unittest.TestCase):
    TEXTS = (("bad", "cog"), ("fish", "hen"), ("jump", "log"), ("map", "nut"))
    TRUE_F0 = (250, 450, 650, 850)  # 5, 9, 13 and 17 s

    def shifted_film(self):
        """Four cues of 0.8 s speech, listed 1.0 s early and 0.15 s short at each end, so that the offset search's
        window (the cue plus 0.15 s either side) matches the speech exactly at a shift of +1.0 s."""
        speech, peaks, cues_words = [], {}, []
        for f0, texts in zip(self.TRUE_F0, self.TEXTS):
            words = cue(*texts)
            span, p, _ = spoken(f0, words)
            speech.append(span)
            peaks.update(p)
            s, e = span[0] * FRAME_S, span[1] * FRAME_S
            cues_words.append(((round(s + 0.15 - 1.0, 3), round(e - 0.15 - 1.0, 3)), words))
        return film(1100, speech, peaks), cues_words

    def test_align_cue_places_words_at_the_frames_their_tokens_peak(self):
        words = cue("ab", "ko")
        span, peaks, frames = spoken(50, words, n_frames=30)
        em = with_synthetic(film(150, [span], peaks))
        aligner().align_cue(em, FRAME_S, 1.0, 1.6, words)
        self.assertEqual(frames, [(53, 57), (61, 65)])
        for w, (first, last) in zip(words, frames):
            self.assertEqual((w.start, w.end, w.score), (round(first * FRAME_S, 3), round((last + 1) * FRAME_S, 3), 0.9))

    def test_estimate_offsets_recovers_a_one_second_shift(self):
        em, cues_words = self.shifted_film()
        offsets, stats = aligner().estimate_offsets(with_synthetic(em), FRAME_S, cues_words)
        self.assertEqual(offsets, [1.0] * 4)
        self.assertEqual(stats["cues_used"], 4)

    def test_estimate_offsets_takes_the_middle_of_where_a_line_fits(self):
        # Three lines in sync, each alone in 3 s of quiet, shown from 0.4 s before their half second of speech until 0.2 s
        # after it: the search's window (the cue and 0.15 s either side) holds the speech at any shift from -0.35 to
        # +0.55 s. The first of those, which the estimate took, moved the cue 0.35 s early for no reason.
        speech, peaks, cues_words = [], {}, []
        for f0, texts in zip((250, 450, 650), self.TEXTS):
            words = cue(*texts)
            _, p, spans = spoken(f0, words)
            speech.append((f0 - 50, f0 + 100))
            peaks.update(p)
            first, last = spans[0][0] * FRAME_S, (spans[-1][1] + 1) * FRAME_S
            cues_words.append(((round(first - 0.4, 3), round(last + 0.2, 3)), words))
        em = with_synthetic(uneven(film(900, speech, peaks)))
        offsets, stats = aligner().estimate_offsets(em, FRAME_S, cues_words)
        for off in offsets:
            self.assertAlmostEqual(off, 0.1, delta=0.03)
        self.assertEqual((stats["cues_used"], stats["within_0.3s"]), (3, 1.0))

    def test_a_line_exactly_0_3_s_from_its_neighbours_fits(self):
        # 0.3 - 0.0 and -0.2 - -0.5 differ in the last bit: "within 0.3 s" doesn't hang on that
        with patch.object(engine, "plateau_middle", side_effect=[0.0, 0.0, 0.3, 0.0, 0.0]):
            em, cues_words = self.shifted_film()
            cues_words = (cues_words * 2)[:5]
            _, stats = aligner().estimate_offsets(with_synthetic(em), FRAME_S, cues_words)
        self.assertEqual(stats["within_0.3s"], 1.0)
        with patch.object(engine, "plateau_middle", side_effect=[-0.5, -0.5, -0.2, -0.5, -0.5]):
            _, stats = aligner().estimate_offsets(with_synthetic(em), FRAME_S, cues_words)
        self.assertEqual(stats["within_0.3s"], 1.0)

    def test_the_least_share_that_fits_in_a_stretch_of_lines(self):
        # A part of a file for another cut, past what the shifts follow, fits nowhere: each of its lines' own shifts
        # is wherever its words best matched something else. (Ghost in the Shell S01E01 with its last quarter put 5 s
        # late: 77% of the lines fit as their neighbours do, and 8 of 40 lines in a row at worst.)
        em, cues_words = self.shifted_film()
        cues_words = (cues_words * 3)[:12]
        with patch.object(engine, "LOCAL_CUES", 4), \
                patch.object(engine, "plateau_middle", side_effect=[0.0] * 8 + [2.0, -2.0, 0.0, 2.0]):
            _, stats = aligner().estimate_offsets(with_synthetic(em), FRAME_S, cues_words)
        self.assertEqual((stats["within_0.3s"], stats["within_0.3s_least"]), (0.75, 0.25))
        with patch.object(engine, "plateau_middle", side_effect=[0.0] * 8 + [2.0, -2.0, 0.0, 2.0]):
            _, stats = aligner().estimate_offsets(with_synthetic(em), FRAME_S, cues_words)
        self.assertEqual(stats["within_0.3s_least"], 0.75)  # fewer lines than a stretch: the whole file's

    # Where a line's words may be looked for (align_lines). The films are quiet (blank) but for `said`: a frame's
    # letter and how sure the model is of it.

    def quiet(self, n_frames, said):
        em = uneven(film(n_frames, [(0, n_frames)], {}))
        for f, (ch, p) in said.items():
            em[f, VOCAB[ch]] = math.log(p)
            if p > 0.5:
                em[f, BLANK] = math.log((1 - p) / 2)
        return with_synthetic(em)

    def say(self, said, f, text, p=0.9, step=3):
        """`text`'s letters from frame f, one every `step` frames. Returns the frame after the last."""
        for ch in text:
            said[f] = (ch, p)
            f += step
        return f - step + 1

    def test_a_line_is_not_given_the_audio_heard_as_the_line_before(self):
        # Ghost in the Shell S01E01, 14:49 and 14:52: いつの時代も 我々のような部隊は必要だ ("A unit like ours is needed in
        # any era") and だから 失うものはない ("So we have nothing to lose"). The second line's だ was found, at 0.996, on
        # the first line's last だ, 0.38 s before its own cue; its own, 0.6 s later, the model hardly wrote (0.01).
        said = {}
        self.say(said, 60, "hitsuyo")
        end = self.say(said, 122, "da")  # 2.44 s: the first line's, heard
        self.say(said, 152, "da", p=0.01)  # 3.04 s: the second line's own
        self.say(said, 180, "ushinau")
        em = self.quiet(300, said)
        cues_words = [((0.9, 2.8), cue("hitsuyo", "da")), ((2.89, 4.5), cue("da", "kara", "ushinau"))]
        a = aligner()
        a.align_cue(em, FRAME_S, 2.89, 4.5, cues_words[1][1])
        self.assertEqual(cues_words[1][1][0].start, 2.44)  # as it was: on the line before's
        guard = a.align_lines(em, FRAME_S, cues_words, [0.0, 0.0])
        first, second = (words for _, words in cues_words)
        self.assertEqual((first[1].start, first[1].end), (2.44, round(end * FRAME_S, 3)))
        self.assertEqual(second[0].start, 3.04)
        self.assertEqual(second[2].start, 3.6)
        self.assertEqual([(m["line"], m["why"], m["was"][0]) for m in guard["moved"]], [(1, "earlier-line", 2.44)])
        self.assertEqual((guard["lines"], guard["before_cue"]), (2, 1))

    def test_a_line_found_after_the_line_befores_cue_ended_stays_and_that_lines_last_word_gives_way(self):
        # Link Click S01E01, 0:12 and 0:13: 第一 ("First,") and 你只有12个小时 ("you only have 12 hours"). The model
        # wrote d and i at 0:12.87 and 0:12.95 and no more of 第一 (diyi), whose last i was matched on the i of 你 (ni)
        # at 0:13.73: a word of 0.88 s scoring 0.67, heard, that ran 0.33 s past its cue's end (0:13.42). 你, found at
        # 0:13.67 (0.95; the transcript has it at 0:13.64), was held off that word, to 0:13.77.
        said = {}
        self.say(said, 60, "di")  # 1.2 s
        end = self.say(said, 100, "ni")  # 2.0 s: 0.3 s after the first line's cue ended
        self.say(said, 120, "zhiyou")
        em = self.quiet(300, said)
        cues_words = [((1.0, 1.7), cue("diyi")), ((2.0, 3.2), cue("ni", "zhiyou"))]
        a = aligner()
        a.align_cue(em, FRAME_S, 1.0, 1.7, cues_words[0][1])
        first = cues_words[0][1][0]
        self.assertEqual((first.start, first.end), (1.2, round(end * FRAME_S, 3)))  # as it was: to the end of 你
        self.assertGreaterEqual(first.score, engine.HEARD)
        guard = a.align_lines(em, FRAME_S, cues_words, [0.0, 0.0])
        second = cues_words[1][1]
        self.assertEqual((second[0].start, second[0].score), (2.0, 0.9))
        self.assertEqual(first.start, 1.2)
        self.assertLessEqual(first.end, 1.7)
        self.assertEqual([(m["line"], m["why"], m["was"][0]) for m in guard["moved"]],
                         [(0, "next-line", 1.2), (1, "after-earlier-cue", 2.0)])

    def test_a_line_on_an_earlier_lines_words_is_looked_for_again_from_that_lines_cue_end(self):
        # Link Click S01E01, 2:23 and 2:24: 你要敢撵我走 ("If you dare throw me out") and 我就原地上吊 ("I'll hang myself
        # right here"). The second line's 我 (wo) was found at 2:24.06 (0.985) on the first line's 我, 0.28 s before
        # that line's cue ended (2:24.34). The first line's last word 走 (zou) took its u from the second line's own
        # 我, which the model wrote "wu" at 2:24.70, and so ran to 2:24.78, 0.44 s past its cue: looked for again from
        # there, the second line started at 2:24.80 (0.08 s late by the transcript); from the cue's end, at 2:24.70.
        said = {}
        self.say(said, 70, "wo")  # 1.4 s: the first line's
        self.say(said, 78, "zou", p=0.85)
        self.say(said, 115, "wu", p=0.95)  # 2.3 s: the second line's own 我, as the model wrote it
        self.say(said, 122, "jiu")
        em = self.quiet(300, said)
        cues_words = [((1.0, 1.9), cue("wo", "zou")), ((1.96, 3.0), cue("wo", "jiu"))]
        a = aligner()
        for (s, e), words in cues_words:
            a.align_cue(em, FRAME_S, s, e, words)
        self.assertEqual(cues_words[0][1][1].end, 2.38)  # as they were: 走 to the u of the second line's 我,
        self.assertEqual(cues_words[1][1][0].start, 1.4)  # which was found on the first line's
        guard = a.align_lines(em, FRAME_S, cues_words, [0.0, 0.0])
        first, second = (words for _, words in cues_words)
        self.assertEqual(second[0].start, 2.3)
        self.assertEqual((first[1].start, first[1].end), (1.56, 1.7))
        self.assertEqual([(m["line"], m["why"], m["was"][0]) for m in guard["moved"]],
                         [(0, "next-line", 1.4), (1, "earlier-line", 1.4)])

    def test_a_line_unheard_before_its_cue_is_looked_for_from_its_cue(self):
        # Chainsmoker Cat S01E01, 7:30: バイトオオオッ！ ("You temp!!!"), shown from 7:30.72. Its words scored 0.000
        # to 0.001 and were put at 7:30.24-7:30.66, on the sound before it (the model wrote う at 7:30.30, 0.47).
        said = {}
        self.say(said, 76, "baito", p=0.03)  # 1.52 s: something that isn't it, 0.48 s before its cue
        em = self.quiet(400, said)
        cues_words = [((2.0, 5.4), cue("baito", "ooo"))]
        a = aligner()
        a.align_cue(em, FRAME_S, 2.0, 5.4, cues_words[0][1])
        self.assertEqual(cues_words[0][1][0].start, 1.52)
        self.assertLess(cues_words[0][1][0].score, engine.HEARD)
        guard = a.align_lines(em, FRAME_S, cues_words, [0.0])
        self.assertGreaterEqual(cues_words[0][1][0].start, 2.0)
        self.assertEqual([(m["line"], m["why"], m["was"][0]) for m in guard["moved"]], [(0, "before-cue", 1.52)])
        self.assertEqual((guard["lines"], guard["before_cue"]), (1, 1))

    def test_a_line_heard_before_its_cue_stays_there(self):
        # a file timed late, or a shift that lags a drift: the line really starts 0.3 s before its cue, and nothing
        # else was heard there
        said = {}
        self.say(said, 85, "baito")  # 1.7 s
        cues_words = [((2.0, 3.0), cue("baito"))]
        guard = aligner().align_lines(self.quiet(400, said), FRAME_S, cues_words, [0.0])
        self.assertEqual(cues_words[0][1][0].start, 1.7)
        self.assertEqual((guard["moved"], guard["lines"], guard["before_cue"]), ([], 1, 1))

    def test_within_a_twentieth_of_a_second_of_its_cue_is_not_before_it(self):
        said = {}
        self.say(said, 98, "baito", p=0.03)  # 1.96 s, unheard
        cues_words = [((2.0, 3.0), cue("baito"))]
        guard = aligner().align_lines(self.quiet(400, said), FRAME_S, cues_words, [0.0])
        self.assertEqual(cues_words[0][1][0].start, 1.96)
        self.assertEqual((guard["moved"], guard["before_cue"]), ([], 0))

    def test_a_line_unheard_and_all_after_its_cue_is_looked_for_inside_it(self):
        # Link Click S01E01, 21:00: 出来接客了 ("Come out and see the customer"), shown 21:00.62 to 21:01.67. Its words
        # scored 0.01 and were put from 21:01.82, after its cue had ended; the transcript heard it at 21:00.6. (And
        # Ghost in the Shell S01E01, 12:06: もう イヤだ！, "I've had enough!", 0.00, put at 12:08.64 after a cue that
        # ends 12:08.5; the transcript heard its 嫌だ at 12:07.25.)
        said = {}
        self.say(said, 155, "chulaijieke", p=0.03, step=2)  # 3.1 s: something that isn't it, after its cue's end
        em = self.quiet(400, said)
        cues_words = [((2.0, 3.0), cue("chulai", "jieke"))]
        a = aligner()
        a.align_cue(em, FRAME_S, 2.0, 3.0, cues_words[0][1])
        self.assertEqual(cues_words[0][1][0].start, 3.1)  # as it was
        guard = a.align_lines(em, FRAME_S, cues_words, [0.0])
        first, last = cues_words[0][1]
        self.assertGreaterEqual(first.start, 2.0)
        self.assertLessEqual(last.end, 3.0)
        self.assertEqual([(m["line"], m["why"], m["was"][0]) for m in guard["moved"]], [(0, "after-cue", 3.1)])

    def test_a_line_heard_after_its_cue_stays_there(self):
        # a file timed early: the line is said 0.1 s after its cue ends, and nothing else was heard there
        said = {}
        self.say(said, 155, "chulaijieke", step=2)  # 3.1 s
        cues_words = [((2.0, 3.0), cue("chulai", "jieke"))]
        guard = aligner().align_lines(self.quiet(400, said), FRAME_S, cues_words, [0.0])
        self.assertEqual(cues_words[0][1][0].start, 3.1)
        self.assertEqual(guard["moved"], [])

    def test_a_shift_moves_the_cue_the_line_is_held_to(self):
        said = {}
        self.say(said, 76, "baito", p=0.03)  # 1.52 s
        self.say(said, 105, "baito", p=0.02)  # 2.1 s
        cues_words = [((2.5, 5.9), cue("baito", "ooo"))]
        guard = aligner().align_lines(self.quiet(400, said), FRAME_S, cues_words, [-0.5])  # the cue is at 2.0 s
        self.assertEqual(cues_words[0][1][0].start, 2.1)
        self.assertEqual([m["why"] for m in guard["moved"]], ["before-cue"])

    def test_lines_the_file_shows_together_may_share_their_audio(self):
        # two cues over each other in the file: two people at once, or a line shown again; nothing is taken from either
        said = {}
        self.say(said, 100, "dakara")
        cues_words = [((1.8, 2.6), cue("dakara")), ((1.9, 2.7), cue("dakara"))]
        guard = aligner().align_lines(self.quiet(300, said), FRAME_S, cues_words, [0.0, 0.0])
        self.assertEqual([words[0].start for _, words in cues_words], [2.0, 2.0])
        self.assertEqual(guard["moved"], [])

    def test_an_unheard_end_past_its_cue_gives_way_to_the_next_lines_words(self):
        # Ghost in the Shell S01E02, 10:58 and 11:00: では 秘密会談というのは？ ("Then what about the secret talks?") and
        # 空回りのＯＤＡだ ("ODA spinning its wheels"). The first line's last は scored 0.000 and was put 0.29 s after
        # its cue's end, on the frame where the next line's 空回り was heard (0.939).
        said = {}
        self.say(said, 60, "himitsu")
        self.say(said, 120, "karamawari")  # 2.4 s
        said[119] = ("n", 0.03)
        em = self.quiet(300, said)
        em[120, VOCAB["e"]] = math.log(0.03)  # where the next line's k is
        cues_words = [((1.0, 2.1), cue("himitsu", "ne")), ((2.1, 3.4), cue("karamawari"))]
        a = aligner()
        a.align_cue(em, FRAME_S, 1.0, 2.1, cues_words[0][1])
        self.assertGreater(cues_words[0][1][1].end, 2.4)  # as it was: into the next line's first word
        guard = a.align_lines(em, FRAME_S, cues_words, [0.0, 0.0])
        self.assertLessEqual(cues_words[0][1][1].end, 2.1)
        self.assertEqual(cues_words[1][1][0].start, 2.4)
        self.assertEqual([(m["line"], m["why"]) for m in guard["moved"]], [(0, "next-line")])

    def test_a_line_held_back_into_its_cue_is_not_put_on_the_line_befores_unheard_end(self):
        # Link Click S01E01, 9:05: 你赶紧忙吧 ("Hurry and get on with your work") and 拜拜 ("bye-bye"). The first line's
        # 吧 scored 0.00 and was put at 9:06.30-9:06.38, after its cue's end (9:06.03); 拜拜 was first found at 9:06.92,
        # past its own cue (9:06.20-9:06.42) in the line after's words, and held back into it: on top of the 吧, which
        # had been checked while 拜拜 was still after it. The two lines overlapped by 0.18 s.
        said = {}
        self.say(said, 60, "mang")
        self.say(said, 115, "ba", p=0.03)  # 2.3 s: something that isn't the 吧, 0.3 s after its cue's end
        self.say(said, 136, "baibai", p=0.05, step=2)  # 2.72 s: nor this the 拜拜, 0.28 s after its cue's end
        self.say(said, 145, "wode")  # 2.9 s: the line after
        cues_words = [((1.0, 2.0), cue("mang", "ba")), ((2.2, 2.44), cue("baibai")), ((2.9, 4.0), cue("wode"))]
        a = aligner()
        em = self.quiet(300, said)
        for (s, e), words in cues_words[:2]:
            a.align_cue(em, FRAME_S, s, e, words)
        self.assertEqual((cues_words[0][1][1].start, cues_words[1][1][0].start), (2.3, 2.72))  # as they were
        guard = a.align_lines(em, FRAME_S, cues_words, [0.0] * 3)
        first, second, third = (words for _, words in cues_words)
        self.assertLessEqual(first[1].end, 2.0)
        self.assertGreaterEqual(second[0].start, 2.2 - engine.BEFORE_S)
        self.assertLessEqual(second[0].end, 2.44)
        self.assertEqual(third[0].start, 2.9)
        self.assertEqual([(m["line"], m["why"]) for m in guard["moved"]], [(0, "next-line"), (1, "next-line")])

    def test_a_line_held_back_from_the_next_lines_words_is_not_looked_for_before_its_own_cue(self):
        # Link Click S01E03, 8:27 to 8:30: 放马过来吧 ("Bring it on"), 可恶 ("Damn it") and 都认真做好防守 ("Tighten your
        # defense"). 可恶 was first found at 8:29.54, past its cue (8:28.30-8:29.20, shifted) in the third line's words,
        # and looked for again up to its cue's end: it came back at 8:27.84 (0.14), 0.46 s before its cue started, in
        # the first line's words, and the two overlapped by 0.46 s. The transcript heard it at 8:28.53, in its cue.
        said = {}
        self.say(said, 50, "fangma")  # 1.0 s: the first line, heard
        self.say(said, 77, "kewu", p=0.15)  # 1.54 s: something faint that reads as the second line, in the first's
        self.say(said, 118, "ba", p=0.03)  # 2.36 s: not the 吧, after its cue's end
        self.say(said, 150, "dourenzhen")  # 3.0 s: the third line
        self.say(said, 151, "kewu", p=0.3)  # 3.02 s: and what the second line was first found on, among its words
        cues_words = [((1.0, 2.0), cue("fangma", "ba")), ((2.0, 2.9), cue("kewu")), ((2.9, 4.0), cue("dourenzhen"))]
        a = aligner()
        em = self.quiet(300, said)
        a.align_cue(em, FRAME_S, 2.0, 2.9, cues_words[1][1])
        self.assertGreater(cues_words[1][1][0].start, 2.9)  # as it was first found: after its cue, in the third line
        guard = a.align_lines(em, FRAME_S, cues_words, [0.0] * 3)
        first, second, third = (words for _, words in cues_words)
        self.assertGreaterEqual(second[0].start, 2.0)  # not back at 1.54 s, before its cue
        self.assertLessEqual(second[0].end, 2.9)
        self.assertLessEqual(first[1].end, second[0].start)  # and the first line ends before it
        self.assertEqual(third[0].start, 3.0)
        # the third line was found in what the second was first heard as, after the second's cue: left where it was
        self.assertEqual([(m["line"], m["why"]) for m in guard["moved"]],
                         [(0, "next-line"), (1, "next-line"), (2, "after-earlier-cue")])

    def test_a_last_word_just_past_its_cue_gives_way_to_the_next_lines_first(self):
        # Sebasi (Korean), 7:58: 그래서 책을 읽는 거 독서하는 거는 사실은 자기가 좋아야 하는 거고 ("So reading books, reading,
        # is really something you have to like yourself") and 운명적으로 어느 순간은... ("At some fated moment..."). The
        # first line's 거고 (0.79) ran 34 ms past its cue's end, and the second line's 운명적으로 was found 14 ms after
        # its own cue's start, 20 ms before 거고 ended: under the twentieth of a second a last word may run past its
        # cue, the two lines the file keeps apart overlapped.
        said = {}
        self.say(said, 60, "geureoseo")
        self.say(said, 88, "geog")  # 1.76 s
        self.say(said, 132, "nmyeong")  # 2.64 s: past where the first line is looked for
        em = self.quiet(300, said)
        em[100, VOCAB["o"]] = em[100, VOCAB["u"]] = math.log(0.4)  # 2.0 s: 거고's o, and where 운명 was found
        cues_words = [((1.0, 1.99), cue("geureoseo", "geogo")), ((1.99, 3.5), cue("unmyeong"))]
        a = aligner()
        a.align_cue(em, FRAME_S, 1.0, 1.99, cues_words[0][1])
        a.align_cue(em, FRAME_S, 1.99, 3.5, cues_words[1][1])
        self.assertEqual((cues_words[0][1][1].end, cues_words[1][1][0].start), (2.02, 2.0))  # as they were
        guard = a.align_lines(em, FRAME_S, cues_words, [0.0, 0.0])
        first, second = (words for _, words in cues_words)
        self.assertEqual(second[0].start, 2.0)
        self.assertLessEqual(first[1].end, 1.99)
        self.assertEqual([(m["line"], m["why"]) for m in guard["moved"]], [(0, "next-line"), (1, "after-earlier-cue")])

    def test_a_line_over_the_line_before_and_before_its_cue_is_looked_for_from_its_cue(self):
        # Underground Mossad E01 (Kan, Hebrew), 1:15 and 1:16: מה זה, הדבר הזה?! ("What is this thing?!", its last word
        # 0.03, put to 76.41) and שייגעץ! ("Shaygetz!"), shown from 76.73 (shifted). The model wrote a little of
        # שייגעץ 0.38 s before its cue (0.13: heard), over the end of the line before, which the file ends before
        # this one starts; the transcript has it at 77.03.
        said = {}
        self.say(said, 55, "ma")
        self.say(said, 64, "hadavar")
        self.say(said, 95, "hahe", p=0.03)  # 1.9 s: the line's last word, unheard, to 2.1 s
        said[102] = ("s", 0.15)  # 2.04 s: the s of shaygets, faintly, in it
        self.say(said, 146, "haygets", p=0.5)  # 2.92 s: the rest, in its cue
        em = self.quiet(300, said)
        cues_words = [((1.0, 2.2), cue("ma", "hadavar", "hahe")), ((2.5, 3.5), cue("shaygets"))]
        a = aligner()
        for (s, e), words in cues_words:
            a.align_cue(em, FRAME_S, s, e, words)
        first, second = (words for _, words in cues_words)
        self.assertEqual((first[2].end, second[0].start), (2.1, 2.04))  # as they were: over the line before's end
        self.assertGreaterEqual(second[0].score, engine.HEARD)
        guard = a.align_lines(em, FRAME_S, cues_words, [0.0, 0.0])
        self.assertGreaterEqual(second[0].start, 2.5)
        self.assertEqual(first[2].end, 2.1)  # the line before stays as it was
        self.assertEqual([(m["line"], m["why"], m["was"][0]) for m in guard["moved"]], [(1, "overlap", 2.04)])

    def test_an_unheard_end_past_its_cue_into_the_next_lines_cue_is_looked_for_inside_its_own(self):
        # Alice and Steve S01E01, 0:24.7 to 0:31, here 20 s earlier: ♪ Oh, rollin' and ridin' / And slippin' and
        # slidin' ♪ (24.708 to 29.000) and -Do you think we're meant to go up? -Don't know. (29.083 to 31.042). Every
        # word of the lyric scored 0.00, and its last four were put at 29.08 to 29.58: past its cue's end and 0.5 s
        # into the next line's cue. That line was found at 30.02 (its first three words 0.14 to 0.18), so the lines'
        # words didn't overlap and the lyric stayed; its unit showed the question's translation, 你覺得我們應該上去嗎？
        # ("Do you think we should go up?"), from 0:24.4.
        said = {}
        self.say(said, 237, "ohrollinandridin", p=0.03, step=2)  # 4.74 s
        self.say(said, 454, "andslippinandslidin", p=0.03, step=1)  # 9.08 s
        f = self.say(said, 501, "doyouthink")  # 10.02 s
        self.say(said, f + 2, "weremeanttogoupdontknow", p=0.03, step=2)
        em = self.quiet(700, said)
        lyric = ((4.708, 9.0), cue("oh", "rollin", "and", "ridin", "and", "slippin", "and", "slidin"))
        question = ((9.083, 11.042), cue("do", "you", "think", "were", "meant", "to", "go", "up", "dont", "know"))
        a = aligner()
        a.align_cue(em, FRAME_S, *lyric[0], lyric[1])
        a.align_cue(em, FRAME_S, *question[0], question[1])
        self.assertGreater(lyric[1][-1].end, 9.083)  # as it was: into the next line's cue
        self.assertGreater(question[1][0].start, lyric[1][-1].end)  # but not its words
        guard = a.align_lines(em, FRAME_S, [lyric, question], [0.0, 0.0])
        self.assertLessEqual(lyric[1][-1].end, 9.0)
        self.assertEqual(question[1][0].start, 10.02)
        self.assertEqual([(m["line"], m["why"]) for m in guard["moved"]], [(0, "next-cue")])

    def test_an_unheard_end_past_its_cue_short_of_the_next_lines_cue_stays(self):
        # as above, with the next line's cue from 9.6 s: what the lyric's end ran into is no line's
        said = {}
        self.say(said, 237, "ohrollinandridin", p=0.03, step=2)
        self.say(said, 454, "andslippinandslidin", p=0.03, step=1)
        f = self.say(said, 501, "doyouthink")
        self.say(said, f + 2, "weremeanttogoupdontknow", p=0.03, step=2)
        lyric = ((4.708, 9.0), cue("oh", "rollin", "and", "ridin", "and", "slippin", "and", "slidin"))
        question = ((9.6, 11.042), cue("do", "you", "think", "were", "meant", "to", "go", "up", "dont", "know"))
        guard = aligner().align_lines(self.quiet(700, said), FRAME_S, [lyric, question], [0.0, 0.0])
        self.assertGreater(lyric[1][-1].end, 9.0)
        self.assertEqual(guard["moved"], [])

    def test_a_heard_end_past_its_cue_stays(self):
        # speech does run past its cue's end: of the lines that ended after their cue, the transcript agreed with most
        said = {}
        self.say(said, 60, "himitsu")
        self.say(said, 112, "ne")  # 2.24 s, 0.14 s after the cue's end, heard
        self.say(said, 120, "karamawari")
        cues_words = [((1.0, 2.1), cue("himitsu", "ne")), ((2.1, 3.4), cue("karamawari"))]
        guard = aligner().align_lines(self.quiet(300, said), FRAME_S, cues_words, [0.0, 0.0])
        self.assertEqual(cues_words[0][1][1].start, 2.24)
        self.assertEqual(guard["moved"], [])

    def test_bounds_that_leave_no_room_for_the_words_are_not_kept(self):
        words = cue("abcdef")
        said = {}
        self.say(said, 50, "abcdef", step=1)
        aligner().align_cue(self.quiet(100, said), FRAME_S, 1.0, 1.2, words, not_before=1.75, not_after=1.8)
        self.assertEqual(words[0].start, 1.0)

    def test_pruned_columns_give_the_same_alignment_as_the_full_table(self):
        import torch
        em, cues_words = self.shifted_film()

        def run(a, table):
            cw = copy.deepcopy(cues_words)
            offsets, _ = a.estimate_offsets(table, FRAME_S, cw)
            for ((s, e), words), off in zip(cw, offsets):
                a.align_cue(table, FRAME_S, s + off, e + off, words)
                engine.CtcAligner.finish(words, s + off, e + off)
            return offsets, [[(w.start, w.end, w.score) for w in words] for _, words in cw]

        full = run(aligner(), with_synthetic(em))
        pruned_aligner = aligner()
        cols = pruned_aligner.plan_columns(cues_words)
        self.assertLess(len(cols), len(VOCAB))
        pruned_aligner.set_columns(cols)
        pruned = run(pruned_aligner, with_synthetic(em[:, cols]))
        self.assertEqual(pruned, full)
        self.assertTrue(all(w[0] is not None and w[2] is not None for ws in full[1] for w in ws))
        self.assertTrue(torch.equal(with_synthetic(em[:, cols])[:, -1], with_synthetic(em)[:, -1]))

    def test_a_target_outside_the_kept_columns_raises(self):
        a = aligner()
        a.set_columns([0, 1, 2])
        self.assertEqual(a.targets(cue("ab", "ba"))[0], [5, 1, 2, 2, 1, 5])  # the <star> after the any-letter columns
        with self.assertRaisesRegex(ValueError, r"\b11\b"):
            a.targets(cue("ab", "k"))

    def test_words_with_no_targets_are_skipped_and_interpolated_by_finish(self):
        a = aligner()
        words = cue("", "-", "")
        self.assertEqual(len(a.targets(words)[0]), 2)
        em = with_synthetic(film(150, [(40, 80)], {}))
        a.align_cue(em, FRAME_S, 1.0, 1.4, words)
        self.assertTrue(all(w.start is None and w.score is None for w in words))
        engine.CtcAligner.finish(words, 1.0, 1.4)
        self.assertEqual([(w.start, w.end) for w in words], [(1.0, 1.4)] * 3)

        words = cue("ab", "", "ko")
        span, peaks, _ = spoken(50, [words[0], words[2]], n_frames=30)
        a.align_cue(with_synthetic(film(150, [span], peaks)), FRAME_S, 1.0, 1.6, words)
        self.assertIsNone(words[1].start)
        engine.CtcAligner.finish(words, 1.0, 1.6)
        self.assertEqual((words[1].start, words[1].end), (words[0].end, words[2].start))
        self.assertIsNone(words[1].score)

    def test_borrow_copies_the_readings_span(self):
        def reading_borrows(words, vocab, blank):
            t = streams.STREAMS["written"](words, vocab, blank)
            return Targets([t.ids[0], [], t.ids[2]], {1: 0})

        words = cue("ab", "", "ko")
        span, peaks, _ = spoken(50, [words[0], words[2]], n_frames=30)
        with patch.dict(streams.STREAMS, {"reading_borrows": reading_borrows}):
            a = aligner(replace(SPEC, stream="reading_borrows"))
            self.assertEqual(a.targets(words)[2], {1: 0})
            a.align_cue(with_synthetic(film(150, [span], peaks)), FRAME_S, 1.0, 1.6, words)
        self.assertIsNotNone(words[0].start)
        self.assertEqual((words[1].start, words[1].end, words[1].score),
                         (words[0].start, words[0].end, words[0].score))

    def test_a_cue_too_short_for_its_tokens_is_left_unaligned(self):
        words = cue("abcdef")
        em = with_synthetic(film(6, [(0, 6)], {}))
        aligner().align_cue(em, FRAME_S, 0.0, 0.12, words)
        self.assertIsNone(words[0].start)
        offsets, stats = aligner().estimate_offsets(em, FRAME_S, [((0.0, 0.12), words)])
        self.assertEqual((offsets, stats), ([0.0], {"cues_used": 0, "left_out": {}}))

    def test_local_emissions_keep_the_columns_and_append_the_any_letter_columns_and_the_star(self):
        import numpy as np
        import torch
        def model(x):
            """A stand-in with 20 ms frames: logits depend only on the input's length."""
            gen = torch.Generator().manual_seed(x.shape[1])
            return SimpleNamespace(logits=torch.randn(1, x.shape[1] // 320, len(VOCAB), generator=gen))

        a = engine.CtcAligner(SPEC, VOCAB, remote=False, model=model)
        cols = [0, 1, 11, 15]
        sr = pieces.SR
        audio = np.random.default_rng(0).standard_normal(65 * sr).astype(np.float32)
        em, frame_s = a.emissions(audio, cols)
        self.assertEqual(tuple(em.shape), (65 * 50, len(cols) + 3))
        self.assertEqual(em.dtype, torch.float32)
        self.assertAlmostEqual(frame_s, 0.02)
        self.assertTrue(torch.all(em[:, -1] == SPEC.star_lp))
        self.assertEqual(a.gpu_seconds, 0.0)
        self.assertEqual((a.any, a.star), ((4, 5), 6))
        self.assertEqual(a.targets(cue("ko"))[0], [6, 2, 3, 6])

        # the middle piece, run with its context and trimmed back, normalised over the full vocabulary
        full = pieces.piece_logprobs(model, audio[28 * sr:62 * sr], 2 * sr, 30 * sr, None)
        self.assertEqual(tuple(full.shape), (1500, len(VOCAB)))
        self.assertTrue(torch.allclose(full.exp().sum(1), torch.ones(1500)))
        self.assertTrue(torch.equal(em[1500:3000, :len(cols)], full[:, cols]))


def letters(text):
    """`text` as the test VOCAB's words: its letters a-z, z taken out (OTHER), one word per word of the text."""
    return cue(*filter(None, ("".join(ch for ch in w.lower() if "a" <= ch < "z") for w in text.split())))


# Alice and Steve S01E01, lines 84 to 112 (5:38 to 6:17): each line's times in the file (s), its text, the shift that
# best explained its words (plateau_middle) and the best word score on its path at the best-scoring shift (None: too
# short to judge). Before 2026-11-18 the shifts were fitted to every judged line: lines 97 to 99 were moved +0.525 s,
# from the unheard 96, 98 and 101, which put "Mum." outside its Chinese cue (媽, "Mum").
QUIET = [
    (278.167, 280.375, "I'll be fine. It won't be a big one.", -0.075, 0.957),  # 84
    (282.0, 285.583, "Steve is… is, like, really upset.", 0.1, 0.634),
    (285.667, 288.667, "I just feel like I should be there for him.", 0.35, 0.921),
    (288.75, 291.292, "Mmm. You're such a good friend.", 0.425, 0.903),
    (292.292, 294.208, "I know, right?", 0.15, 0.631),
    (294.75, 297.167, "And you're the best husband.", 0.125, 0.2),
    (301.292, 307.042, "Maybe if we wake up early, we can have sex in the morning.", -0.125, 0.623),  # 90
    (308.125, 309.125, "Sounds good.", -0.2, 0.215),
    (322.208, 323.708, "Love you. Love you.", 2.85, 0.203),
    (325.583, 328.25, "Oh, Al, could you close the door please?", -0.0, 0.593),
    (333.417, 334.75, "What are you doing up?", 2.125, 0.665),
    (334.833, 337.458, "Getting a glass of water. You woke me up.", -0.15, 0.843),
    (337.542, 341.875, "Oh, look at you in your pyjamas and your sweet hair.", 0.6, 0.083),  # 96
    (341.958, 343.25, "Mum.", None, None),
    (344.625, 345.833, "Sorry. Sorry.", -2.7, 0.013),
    (345.917, 347.833, "Go back to bed, you got school tomorrow.", -0.125, 0.003),
    (348.417, 349.75, "Love you.", 2.625, 0.011),  # 100
    (349.833, 351.708, "If you only want one marshmallow and you…", 0.525, 0.04),
    (351.792, 353.542, "Found it.", 1.875, 0.104),
    (355.167, 356.625, "Found what?", 0.175, 0.594),
    (356.708, 359.083, "What are you doing here? What's happened?", -0.225, 0.93),
    (359.167, 360.417, "Uh, Janis and I broke up.", 0.05, 0.567),
    (362.333, 363.583, "Yeah, I'm fine.", -0.15, 0.555),
    (363.667, 367.292, "I feel absolutely no urges to rip his head off and shit in his neck.", -0.525, 0.95),
    (368.0, 369.375, "Oh. Great.", -0.275, 0.115),
    (370.0, 372.167, "I've decided he has Borderline Personality Disorder.", 0.05, 0.985),
    (372.917, 375.417, "Sounds right. So, would it be okay", -0.075, 0.786),  # 110
    (375.5, 377.583, "if I move back in just for a couple of weeks?", 0.1, 0.906),
    (377.667, 379.458, "Of course! Yay!", 0.1, 0.378),
]
# Alice and Steve S01E01, lines 210 to 232 (11:12 to 12:02), as QUIET, and whether the line is sung (♪): a club song
# (218 to 226, 230), every word of it scoring 0.00 where the shifts were tried but for "So don't call me up" and the
# last "Don't call me up", which the model "heard" at shifts of +0.95 and -2.525 s. Fitted to every judged line, 219 and
# 220 were moved -1.875 s, 218 -0.2 s: the cues crossed, and 219 was held to its cue over the start of 218.
CLUB = [
    (667.917, 669.25, "Camila, hi.", -0.125, 0.373, False),  # 210
    (669.875, 670.875, "So, you cut hair?", 0.025, 0.398, False),
    (670.958, 672.833, "Uh, well, I'm a… I'm a hairstylist.", -0.05, 0.53, False),
    (672.917, 675.625, "I st… I style hair. I-I-I don't cut hair. Oh.", 0.55, 0.548, False),
    (675.708, 678.292, "I style hair with scissors. Sorry, I don't know what I'm doing.", 0.025, 0.361, False),
    (678.375, 681.167, "I don't know why I'm doing a voice. It's not my voice. This is my voice.", -0.2, 0.301, False),
    (681.25, 682.292, "You have a nice voice. Yeah.", -1.875, 0.181, False),
    (682.375, 684.125, "Oh, thank you. You too. Thank you.", -0.025, 0.631, False),
    (687.042, 688.167, "Don't call me up", -2.975, 0.0, True),  # 218
    (688.25, 691.25, "I'm going out tonight Feeling good now you're outta my life", -3.0, 0.0, True),
    (693.208, 694.375, "Gotta leave it behind", 1.525, 0.001, True),  # 220
    (694.458, 696.167, "One drink And you're out of my mind", 0.1, 0.0, True),
    (696.875, 698.0, "Take it up", -2.075, 0.001, True),
    (698.083, 700.958, "Baby, I'm on a high And you're alone, going out of your mind", -3.0, 0.0, True),
    (701.042, 702.75, "But I'm here up in the club", 2.1, 0.0, True),
    (703.667, 705.042, "And I don't wanna talk", 2.975, 0.053, True),
    (706.167, 707.542, "So don't call me up", 0.95, 0.149, True),
    (707.625, 708.792, "Hello.", None, None, False),
    (710.125, 712.708, "How may I help you?", -0.075, 0.764, False),
    (713.292, 715.125, "Are you Izzy's mum?", -0.125, 0.325, False),
    (716.125, 717.25, "Don't call me up", -2.525, 0.434, True),  # 230
    (718.917, 722.25, "Yes. Ye… Yes. I am indeed.", -0.05, 0.852, False),
    (722.333, 725.167, "I'm Mawaan. I-I went to sixth form with her.", 0.275, 0.872, False),
]


# Underground Mossad E01 (Kan, Hebrew), lines 14 to 37 (0:41 to 1:18), as QUIET; an English translation beside each.
CROWD = [
    (41.52, 43.92, "נו, קטנה, מה יש לו, זה? נו.", -0.2, 0.554),  # 14 Come on, a little one, what's with him? Come on.
    (44.039, 46.52, "חברים יקרים, רוצים להיות בשמחה? -כן.", 0.05, 0.751),  # Dear friends, want to be happy? -Yes.
    (46.52, 47.679, "קחו את הסמרטפון,", -0.225, 0.741),  # Take your smartphone,
    (47.679, 48.719, "תטבלו במקווה.", -0.125, 0.911),  # dip it in the mikveh.
    (48.719, 50.719, "ככה יהיה לכם טלפון גם כשר וגם טהור.", 0.025, 0.97),  # So your phone is kosher and pure too.
    (51.079, 52.32, "מה זה, החרטא הזאת?", 1.625, 0.518),  # 19 What is this rubbish?
    (52.32, 53.32, "נו, תן משהו נורמלי.", -2.85, 0.625),  # Come on, give us something normal.
    (53.32, 54.759, "עזוב אותי. נו, בנדא, תסגור את זה,", -0.025, 0.913),  # Leave me alone. Come on, Banda, shut it,
    (54.759, 55.84, "די, חלאס. -מה \"סגור את זה\"?!", -0.95, 0.698),  # Enough, that's it. -What "shut it"?!
    (55.84, 57.24, "מה זה? מה אתה עושה, אתה?", -1.125, 0.698),  # What is this? What are you doing, you?
    (57.24, 59.159, "תסתלק מפה, לא לצלם פה. -עזוב. די, די...", -2.9, 0.361),  # Get out, no filming. -Leave it. Enough...
    (59.159, 60.56, "די, לא מתאים. -מה קרה? -לא לצלם פה!", 2.9, 0.009),  # 25 Enough, not right. -What? -No filming!
    (60.56, 61.92, "למה, איפה הבן שלך? שימי! -חלאס, בנדא!", 2.475, 0.023),  # Why, where's your son? Shimi! -Enough, Banda!
    (61.92, 63.479, "לא מתאים. -חצוף!", 2.65, 0.128),  # Not right. -Cheeky!
    (63.479, 64.959, "בגלל אנשים כמוך", 2.35, 0.074),  # Because of people like you
    (64.959, 66.719, "הילדים שלנו נופלים! -יאללה, יאללה!", 0.2, 0.089),  # our children fall away! -Come on, come on!
    (66.719, 68.359, "אתם רק יודעים להטיף מוסר, נכון?", 0.05, 0.134),  # 30 All you can do is preach, right?
    (68.359, 69.719, "אני מבטל לך את המינוי של המקווה,", -0.05, 0.266),  # I'm cancelling your mikveh membership,
    (69.719, 70.879, "תעוף מפה! -בסדר. -סליחה, סליחה.", -1.575, 0.104),  # Get lost! -Fine. -Sorry, sorry.
    (70.879, 71.719, "אחת, שתיים.", -0.375, 0.183),  # One, two.
    (71.76, 73.0, "זה החברים שלכם, אה?", -0.125, 0.616),  # These are your friends, huh?
    (73.319, 74.719, "תתביישו לכם.", -0.15, 0.656),  # Shame on you.
    (75.439, 76.599, "מה זה, הדבר הזה?!", -0.1, 0.277),  # What is this thing?!
    (76.879, 77.84, "שייגעץ!", -0.075, 0.121),  # 37 Shaygetz! (Yiddish: an impious boy)
]


class FittedShiftsTest(unittest.TestCase):
    """estimate_offsets fits the shifts to the lines the model heard where they fit best, and not to sung ones, each
    line's own shift and best word score as CtcAligner.own_shift measured them on the real film."""

    def estimate(self, rows, sung=()):
        cues_words = [((s, e), letters(text)) for s, e, text, *_ in rows]
        own = [None if shift is None else (shift, score) for _, _, _, shift, score, *_ in rows]
        with patch.object(engine.CtcAligner, "own_shift", side_effect=own):
            return aligner().estimate_offsets(None, FRAME_S, cues_words, sung=sung)

    def test_lines_the_model_did_not_hear_are_not_what_the_shifts_follow(self):
        offsets, stats = self.estimate(QUIET)
        mum = 97 - 84
        self.assertEqual(offsets[mum - 1:mum + 3], [0.05, 0.05, 0.05, 0.05])  # were 0.0, 0.525, 0.525, 0.525
        left = stats.pop("left_out")
        self.assertEqual(left, {k - 84: "unheard" for k in (96, 98, 99, 100, 101)})
        self.assertEqual(stats["cues_used"], 28)  # every line judged, Mum. too short
        self.assertEqual(stats["cues_fitted"], 23)

    def test_sung_lines_are_not_what_the_shifts_follow_however_they_scored(self):
        sung = {k for k, row in enumerate(CLUB) if row[-1]}
        offsets, stats = self.estimate(CLUB, sung)
        self.assertEqual(set(offsets), {-0.05})  # 218 to 220 were -0.2, -1.875 and -1.875
        self.assertEqual(stats.pop("left_out"), {k: "sung" for k in sung})
        self.assertEqual((stats["cues_used"], stats["cues_fitted"]), (22, 12))  # Hello. too short to judge

    def test_unheard_lines_vote_as_the_heard_lines_around_them(self):
        # Underground Mossad 0:51 to 0:57, a crowd shouting: five lines heard at shifts of -2.9 to +1.6 s. Fitted to
        # the heard lines alone, lines 25 to 28 were moved -0.95 to -0.375 s, and 26 started 0.85 s before the
        # transcript has it; fitted to every judged line, +0.2 s (0.17 to 0.29 s late). Voting as the heard lines
        # around them, the unheard ones keep the median near what the lines either side of the crowd have.
        offsets, stats = self.estimate(CROWD)
        self.assertEqual(offsets[25 - 14:29 - 14], [-0.125] * 4)
        self.assertEqual(stats.pop("left_out"), {k - 14: "unheard" for k in (25, 26, 28, 29)})

    def test_with_no_line_heard_the_files_times_are_kept(self):
        offsets, stats = self.estimate([row for row in QUIET if row[4] is not None and row[4] < 0.1])
        self.assertEqual(offsets, [0.0] * 5)
        self.assertEqual((stats["cues_used"], stats["cues_fitted"]), (5, 0))
        self.assertEqual(stats["within_0.3s"], 0.2)  # their own shifts against the file's times: only -0.125 is near


@unittest.skipUnless(HAS_TORCH, "needs torch")
class OwnShiftTest(unittest.TestCase):
    def test_a_line_is_heard_where_a_word_on_its_best_path_scores_heard_or_more(self):
        # 10 s of quiet with the line's letters said from 5.0 to 5.32 s: as the model writes them (0.9), and as it
        # doesn't (0.05, under HEARD). The line's cue, 4.75 to 5.05 s, is about 0.25 s early.
        for p, heard in ((0.9, True), (0.05, False)):
            said = {}
            EngineTest.say(None, said, 250, "badcog", p=p)
            em = EngineTest.quiet(None, 500, said)
            shift, score = aligner().own_shift(em, FRAME_S, 4.75, 5.05, cue("bad", "cog"), SHIFTS)
            self.assertEqual(score >= engine.HEARD, heard)
            if heard:
                self.assertAlmostEqual(shift, 0.25, delta=0.15)

    def test_a_line_whose_best_word_scores_just_under_heard_is_unheard(self):
        # One line alone at 5 s, every letter on its path at p: its best word scores p.
        words = cue("bad", "cog")
        span, peaks, _ = spoken(250, words)
        for p, left_out in ((0.09, {0: "unheard"}), (0.1, {})):
            with self.subTest(p=p):
                em = film(500, [span], peaks)
                for f, tok in peaks.items():
                    em[f, tok] = math.log(p)
                cues_words = [((span[0] * FRAME_S + 0.15, span[1] * FRAME_S - 0.15), cue("bad", "cog"))]
                _, stats = aligner().estimate_offsets(with_synthetic(em), FRAME_S, cues_words)
                self.assertEqual(stats["cues_used"], 1)
                self.assertEqual(stats["left_out"], left_out)

    def test_a_line_too_short_for_its_tokens_or_too_near_the_start_is_not_judged(self):
        em = EngineTest.quiet(None, 500, {})
        self.assertIsNone(aligner().own_shift(em, FRAME_S, 4.0, 4.12, cue("badcoghen"), SHIFTS))
        self.assertIsNone(aligner().own_shift(em, FRAME_S, 0.2, 0.6, cue("bad", "cog"), SHIFTS))  # no -3 s before it


@unittest.skipUnless(HAS_TORCH, "needs torch")
class PeakyModelTest(unittest.TestCase):
    """What a spec for a peaky model asks of the engine: letters renormalised among the film's own, any-letter tokens
    for characters the vocabulary lacks, and wide characters weighed as more (the tail: FinishTailTest)."""

    def test_renormalised_takes_each_letter_among_the_letters(self):
        import torch
        lp = torch.tensor([[0.90, 0.08, 0.02], [0.45, 0.04, 0.01]]).log()  # the second sums to 0.5 over the columns
        want = torch.tensor([0.90, 0.8, 0.2]).log()
        self.assertTrue(torch.allclose(engine.renormalised(lp, 0), want.expand(2, 3)))
        lp = torch.tensor([[0.08, 0.02, 0.90]]).log()  # the blank wherever its column is
        self.assertTrue(torch.allclose(engine.renormalised(lp, 2), torch.tensor([[0.8, 0.2, 0.90]]).log()))

    def test_the_any_letter_columns_are_one_minus_the_blank(self):
        import torch
        em = film(60, [(10, 50)], {20: VOCAB["a"], 21: VOCAB["b"]})
        for spec in (SPEC, replace(SPEC, renorm=True)):
            with self.subTest(renorm=spec.renorm):
                table = engine._table([em], [(0, 0, 0, 60)], spec, BLANK)
                self.assertEqual(tuple(table.shape), (60, len(VOCAB) + 3))
                one_minus = torch.log(1 - em[:, BLANK].exp())
                self.assertTrue(torch.allclose(table[:, len(VOCAB)], one_minus))
                self.assertTrue(torch.equal(table[:, len(VOCAB) + 1], table[:, len(VOCAB)]))
                self.assertTrue(torch.all(table[:, -1] == spec.star_lp))
        # a frame where the model is sure of the blank: as near 1 as float32 holds, not -inf
        em[30] = torch.full((len(VOCAB),), -40.0).index_fill(0, torch.tensor([BLANK]), 0.0)
        self.assertTrue(torch.isfinite(engine._table([em], [(0, 0, 0, 60)], SPEC, BLANK)[30, len(VOCAB)]))

    def test_renormalised_the_any_letter_columns_are_made_of_the_renormalised_blank(self):
        import torch
        em = film(60, [(10, 50)], {20: VOCAB["a"], 21: VOCAB["b"]})
        em[30] += math.log(0.5)  # a frame whose kept columns hold half of the model's mass: the blank's 0.9 is 0.45
        table = engine._table([em], [(0, 0, 0, 60)], replace(SPEC, renorm=True), BLANK)
        renormalised = engine.renormalised(em, BLANK)
        self.assertTrue(torch.allclose(table[:, len(VOCAB)], torch.log(1 - renormalised[:, BLANK].exp())))
        # not the model's own blank: on frame 30, log(1 - 0.9) and not log(1 - 0.45)
        self.assertAlmostEqual(table[30, len(VOCAB)].item(), math.log(0.1), places=5)
        self.assertNotAlmostEqual(table[30, len(VOCAB)].item(), math.log(1 - em[30, BLANK].exp().item()), places=2)

    def hidden_film(self, f0=50, n_frames=150):
        """`bad ??? cog` said from frame f0, its middle word's letters x y z where the vocabulary has no character for
        them, in a film the blank has but for its letters: an any-letter token costs what the blank leaves, and on a
        frame of somebody else's letters costs less than the <star>. Returns (the film, each word's first and last
        peak frame)."""
        _, peaks, frames = spoken(f0, cue("bad", "xyz", "cog"))
        return uneven(film(n_frames, [(0, n_frames)], peaks)), frames

    def test_a_word_of_only_any_letter_tokens_is_timed_and_scores_nothing(self):
        em, frames = self.hidden_film()
        with patch.dict(streams.STREAMS, {"hiding": hiding}):
            a = aligner(HIDING)
            words = cue("bad", "???", "cog")
            self.assertEqual(a.targets(words)[3], [False] * 4 + [True] * 3 + [False] * 4)
            a.align_cue(with_synthetic(em), FRAME_S, 1.0, 1.8, words)
        (x, z) = frames[1]
        self.assertEqual((words[1].start, words[1].end, words[1].score),
                         (round(x * FRAME_S, 3), round((z + 1) * FRAME_S, 3), 0.0))
        without = cue("bad", "cog")
        aligner().align_cue(with_synthetic(em), FRAME_S, 1.0, 1.8, without)
        self.assertEqual([(w.start, w.end, w.score) for w in (words[0], words[2])],
                         [(w.start, w.end, w.score) for w in without])
        self.assertEqual(words[0].score, 0.9)

    def test_two_any_letter_tokens_in_a_row_need_no_blank_between(self):
        peaks = {53: VOCAB["a"], 57: VOCAB["b"], 61: VOCAB["x"], 62: VOCAB["y"], 66: VOCAB["k"], 70: VOCAB["o"]}
        em = with_synthetic(uneven(film(150, [(0, 150)], peaks)))
        with patch.dict(streams.STREAMS, {"hiding": hiding}):
            a = aligner(HIDING)
            words = cue("ab", "??", "ko")
            self.assertEqual(a.targets(words)[0][3:5], list(a.any))
            a.align_cue(em, FRAME_S, 1.0, 1.4, words)
        self.assertEqual((words[1].start, words[1].end), (round(61 * FRAME_S, 3), round(63 * FRAME_S, 3)))

    def test_a_line_of_only_any_letter_tokens_is_never_heard(self):
        em, _ = self.hidden_film(200, 500)
        em = with_synthetic(em)
        with patch.dict(streams.STREAMS, {"hiding": hiding}):
            a = aligner(HIDING)
            words = cue("??????", "???")
            self.assertIsNotNone(a.own_shift(em, FRAME_S, 4.0, 5.0, words, SHIFTS))
            _, stats = a.estimate_offsets(em, FRAME_S, [((4.0, 5.0), words)])
        self.assertEqual(stats["left_out"], {0: "unheard"})

    def test_a_wide_character_counts_for_more_when_a_line_is_judged(self):
        import torch
        vocab = {**VOCAB, "你": len(VOCAB), "好": len(VOCAB) + 1}

        def han(words, vocab, blank):
            return Targets([[vocab[ch] for ch in w.core if ch in vocab] for w in words])

        em = torch.full((500, len(vocab)), math.log(0.1 / (len(vocab) - 1)))
        top = torch.full((500,), BLANK)
        top[255], top[262] = vocab["你"], vocab["好"]
        em[torch.arange(500), top] = math.log(0.9)
        em = with_synthetic(em)
        with patch.dict(streams.STREAMS, {"han": han}):
            for wide, judged in ((3.0, True), (1.0, False)):
                with self.subTest(wide=wide):
                    a = aligner(replace(SPEC, stream="han", wide=wide), vocab)
                    own = a.own_shift(em, FRAME_S, 4.9, 5.4, [Word("你好", "你好", "", "", "")], SHIFTS)
                    self.assertEqual(own is not None, judged)


class FinishTailTest(unittest.TestCase):
    """finish runs a timed word's end the spec's tail past where its path ended it, at its last letter's start."""

    def timed(self, *spans):
        words = cue(*"abcdefg"[:len(spans)])
        for w, span in zip(words, spans):
            if span is not None:
                w.start, w.end, w.score = *span, 0.9
        return words

    def test_the_tail_is_added_where_the_next_word_starts_later(self):
        words = self.timed((1.0, 1.16), (1.6, 1.78))
        engine.CtcAligner.finish(words, 1.0, 2.5, tail_s=0.08)
        self.assertEqual([w.end for w in words], [1.24, 1.86])

    def test_the_tail_stops_at_the_next_timed_words_start(self):
        words = self.timed((1.0, 1.16), None, (1.2, 1.4))
        engine.CtcAligner.finish(words, 1.0, 2.5, tail_s=0.08)
        self.assertEqual([(w.start, w.end) for w in words], [(1.0, 1.2), (1.2, 1.2), (1.2, 1.48)])

    def test_the_tail_stops_at_until(self):
        words = self.timed((1.0, 1.16), (1.6, 1.78))
        engine.CtcAligner.finish(words, 1.0, 2.5, tail_s=0.08, until=1.8)
        self.assertEqual([w.end for w in words], [1.24, 1.8])

    def test_an_end_is_never_pulled_before_where_the_path_ended_it(self):
        # a reading that borrows its word's span (Targets.borrow) starts where that word does, before it ends; and a
        # bound before the last word's end
        words = self.timed((1.0, 1.16), (1.0, 1.16), (1.6, 1.78))
        engine.CtcAligner.finish(words, 1.0, 2.5, tail_s=0.08, until=1.7)
        self.assertEqual([(w.start, w.end) for w in words], [(1.0, 1.16), (1.0, 1.24), (1.6, 1.78)])

    def test_with_no_tail_until_changes_nothing(self):
        words, again = self.timed((1.0, 1.16), (1.6, 1.78)), self.timed((1.0, 1.16), (1.6, 1.78))
        engine.CtcAligner.finish(words, 1.0, 2.5)
        engine.CtcAligner.finish(again, 1.0, 2.5, until=1.1)
        self.assertEqual([(w.start, w.end) for w in again], [(w.start, w.end) for w in words])
        self.assertEqual([w.end for w in words], [1.16, 1.78])


class BilledTest(unittest.TestCase):
    def test_runs_startups_and_one_idle_wait_per_container(self):
        calls = [{"container": "a", "seconds": 2.0, "startup": 15.0}, {"container": "b", "seconds": 3.0, "startup": 14.0},
                 {"container": "a", "seconds": 1.5, "startup": None}]
        self.assertEqual(engine.billed(calls, 10), (6.5, 29.0, 20))

    def test_a_warm_container_has_no_startup(self):
        self.assertEqual(engine.billed([{"container": "a", "seconds": 2.0, "startup": None}], 10), (2.0, 0.0, 10))

    def test_no_calls_bill_nothing(self):
        self.assertEqual(engine.billed([], 10), (0, 0.0, 0))


def wav2vec2_like(n_out):
    """A stand-in model with wav2vec2's frame count ((L - 400) // 320 + 1, so pieces of different lengths have slightly
    different frame rates); its logits depend only on the input's length."""
    import torch

    def model(x):
        gen = torch.Generator().manual_seed(x.shape[1])
        return SimpleNamespace(logits=torch.randn(1, (x.shape[1] - 400) // 320 + 1, n_out, generator=gen))
    return model


def concatenated(parts, spec=SPEC):
    """The table as Task 3 built it: the pieces concatenated, then a second concatenation for the columns the client
    adds (with_synthetic)."""
    import torch
    return with_synthetic(torch.cat(list(parts)), spec)


@unittest.skipUnless(HAS_TORCH, "needs torch")
class EmissionTableTest(unittest.TestCase):
    def audio(self):
        import numpy as np
        return np.random.default_rng(0).standard_normal(95 * pieces.SR + 1234).astype(np.float32)

    def assert_identical(self, em, old):
        import torch
        self.assertEqual((tuple(em.shape), em.dtype), (tuple(old.shape), old.dtype))
        self.assertTrue(torch.equal(em, old))

    def test_local_emissions_equal_the_concatenated_pieces(self):
        import torch
        model, audio = wav2vec2_like(len(VOCAB)), self.audio()
        ps = pieces.pieces(len(audio), SPEC.chunk_s, SPEC.context_s)
        for cols in ([0, 1, 11, 15], list(range(len(VOCAB)))):
            with self.subTest(columns=cols):
                em, frame_s = engine.CtcAligner(SPEC, VOCAB, remote=False, model=model).emissions(audio, cols)
                with torch.inference_mode():
                    old = concatenated([pieces.piece_logprobs(model, audio[a:b], pre, keep, cols)
                                        for a, b, pre, keep in ps])
                self.assert_identical(em, old)
                self.assertEqual(frame_s, len(audio) / pieces.SR / old.shape[0])
                self.assertFalse(em.is_inference())

    def test_remote_emissions_equal_the_concatenated_pieces(self):
        from learnsubs.ctc import remote
        model, audio, cols = wav2vec2_like(len(VOCAB)), self.audio(), [0, 1, 11, 15]
        calls = []

        class Fn:
            """The deployed method's stand-in: the container's own code, one record per batch, on a fresh container."""
            def map(self, batches, columns):
                calls.append(len(batches))
                ctc = SimpleNamespace(model=model, device="cpu", container="c1", started=time.time() - 20)
                return [remote._call(ctc, b, c) for b, c in zip(batches, columns)]

        with patch.object(remote, "_remote_fn", lambda spec: Fn()):
            a = engine.CtcAligner(SPEC, VOCAB, remote=True)
            out = io.StringIO()
            with redirect_stdout(out):
                em, _ = a.emissions(audio, cols)
            ps = pieces.pieces(len(audio), SPEC.chunk_s, SPEC.context_s)
            n = engine.per_call(SPEC)
            self.assertEqual(n, 20)  # 10 minutes of audio a call
            batches = [[(pieces.flac(audio[a:b]), pre, keep) for a, b, pre, keep in ps[i:i + n]]
                       for i in range(0, len(ps), n)]
            old = concatenated([pieces.decode(r) for res in Fn().map(batches, [cols] * len(batches))
                                for r in res["pieces"]])
        self.assert_identical(em, old)
        # the container's 20 s startup and its idle wait, once, and the calls' own seconds
        self.assertGreater(a.gpu_seconds, 20 + SPEC.scaledown_s)
        self.assertLess(a.gpu_seconds, 30 + SPEC.scaledown_s)
        self.assertRegex(out.getvalue(), r"omniasr-300m-v2 on Modal: 95 s of audio in \d+\.\d s; 3\d s of GPU billed "
                                         r"\(20 s startup, 10 s idle\), \$0\.00\d\d\n")

    # A model that writes less the longer its input (as reazon-ja, then the aligner for Japanese, did in 2026-11: in the
    # 30 s of plain speech Hanamaru Morning Radio E01 starts with, a character in 1 frame of 1,499 when given the 32 s
    # the pipeline cut, in 70 when given 5 s pieces with 2 s of context) is given short pieces, each with silence either
    # side as its makers recommend.
    SHORT = replace(SPEC, chunk_s=5.0, context_s=2.0, pad_s=0.5)

    def test_a_piece_is_run_with_its_specs_silence_either_side(self):
        import numpy as np
        import torch
        inner, audio, cols, seen = wav2vec2_like(len(VOCAB)), self.audio(), [0, 1, 11, 15], []

        def model(x):
            seen.append(x[0].clone())
            return inner(x)

        em, frame_s = engine.CtcAligner(self.SHORT, VOCAB, remote=False, model=model).emissions(audio, cols)
        sr = pieces.SR
        ps = pieces.pieces(len(audio), 5.0, 2.0)
        self.assertEqual((len(ps), len(seen), ps[1]), (20, 20, (3 * sr, 12 * sr, 2 * sr, 5 * sr)))
        x = seen[1]  # 3 to 12 s of the film, and half a second of nothing before and after
        self.assertEqual(len(x), 10 * sr)
        self.assertTrue(torch.all(x[:sr // 2] == x[0]) and torch.all(x[-(sr // 2):] == x[0]))
        self.assertFalse(torch.all(x[sr // 2:sr] == x[0]))
        with torch.inference_mode():
            old = concatenated([pieces.piece_logprobs(inner, np.pad(audio[a:b], sr // 2), pre + sr // 2, keep, cols)
                                for a, b, pre, keep in ps])
        self.assert_identical(em, old)
        # 250 frames for a 5 s piece with its context whole; the first, with none before it, gives 249
        self.assertLessEqual(abs(em.shape[0] - (95 * 50 + 4)), 2)
        self.assertAlmostEqual(frame_s, 0.02, places=4)

    def test_remote_pieces_carry_their_silence_and_a_call_still_holds_ten_minutes(self):
        import soundfile as sf
        from learnsubs.ctc import remote
        model, cols = wav2vec2_like(len(VOCAB)), [0, 1, 11, 15]
        import numpy as np
        audio = np.random.default_rng(0).standard_normal(605 * pieces.SR).astype(np.float32) * 0.1
        sent = []

        class Fn:
            def map(self, batches, columns):
                sent.extend(batches)
                ctc = SimpleNamespace(model=model, device="cpu", container="c1", started=None)
                return [remote._call(ctc, b, c) for b, c in zip(batches, columns)]

        self.assertEqual(engine.per_call(self.SHORT), 120)
        with patch.object(remote, "_remote_fn", lambda spec: Fn()), redirect_stdout(io.StringIO()):
            em, _ = engine.CtcAligner(self.SHORT, VOCAB, remote=True).emissions(audio, cols)
        self.assertEqual([len(b) for b in sent], [120, 1])
        flac, pre, keep = sent[0][1]
        x, sr = sf.read(io.BytesIO(flac), dtype="float32")
        self.assertEqual((len(x) / sr, pre / sr, keep / sr), (10.0, 2.5, 5.0))
        self.assertTrue((x[:sr // 2] == 0).all() and (x[-(sr // 2):] == 0).all())
        local, _ = engine.CtcAligner(self.SHORT, VOCAB, remote=False, model=model).emissions(audio, cols)
        self.assertEqual(em.shape, local.shape)  # the same frames either way (the stand-in's depend only on length)

    def test_the_table_grows_when_the_first_piece_underestimates_the_rest(self):
        import torch
        gen = torch.Generator().manual_seed(1)
        parts = [torch.randn(n, 3, generator=gen) for n in (1, 50, 50, 7)]
        ps = [(0, 0, 0, 100)] * 4
        for spec in (SPEC, replace(SPEC, renorm=True)):  # renormalised piece by piece as it arrives: the same
            with self.subTest(renorm=spec.renorm):
                self.assert_identical(engine._table(iter(parts), ps, spec, BLANK), concatenated(parts, spec))

    def test_the_full_table_is_refused(self):
        def model(x):
            raise AssertionError("the model ran")

        a = engine.CtcAligner(SPEC, VOCAB, remote=False, model=model)
        self.assertIsNone(a.columns)  # none until planned
        with self.assertRaisesRegex(ValueError, "planned columns"):
            a.set_columns(None)
        with self.assertRaisesRegex(ValueError, "planned columns"):
            a.emissions(self.audio(), None)
        a.set_columns([0, 11, 15])
        self.assertEqual(a.targets(cue("ko"))[0], [5, 1, 2, 5])


if __name__ == "__main__":
    unittest.main()
