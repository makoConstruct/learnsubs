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

SPEC = REGISTRY["mms"]
VOCAB = {"<blank>": 0, **{ch: i + 1 for i, ch in enumerate(string.ascii_lowercase)}}
BLANK, OTHER = VOCAB["<blank>"], VOCAB["z"]  # no cue below uses z
FRAME_S = 0.02


def word(roman):
    return Word(roman, roman, "", roman, "")


def cue(*romans):
    return [word(r) for r in romans]


def aligner(spec=SPEC, vocab=VOCAB):
    return engine.CtcAligner(spec, vocab, remote=True)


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


def with_star(em):
    import torch
    return torch.cat([em, torch.full((em.shape[0], 1), SPEC.star_lp)], dim=1)


def spoken(f0, words, n_frames=40):
    """Speech of n_frames starting at frame f0, with one peak every 4 frames from f0 + 3 for each letter.
    Returns (speech span, peaks, each word's first and last peak frame)."""
    peaks, spans, f = {}, [], f0 + 3
    for w in words:
        first = f
        for ch in w.roman:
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
        em = with_star(film(150, [span], peaks))
        aligner().align_cue(em, FRAME_S, 1.0, 1.6, words)
        self.assertEqual(frames, [(53, 57), (61, 65)])
        for w, (first, last) in zip(words, frames):
            self.assertEqual((w.start, w.end, w.score), (round(first * FRAME_S, 3), round((last + 1) * FRAME_S, 3), 0.9))

    def test_estimate_offsets_recovers_a_one_second_shift(self):
        em, cues_words = self.shifted_film()
        offsets, stats = aligner().estimate_offsets(with_star(em), FRAME_S, cues_words)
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
        offsets, stats = aligner().estimate_offsets(with_star(uneven(film(900, speech, peaks))), FRAME_S, cues_words)
        for off in offsets:
            self.assertAlmostEqual(off, 0.1, delta=0.03)
        self.assertEqual((stats["cues_used"], stats["within_0.3s"]), (3, 1.0))

    def test_a_line_exactly_0_3_s_from_its_neighbours_fits(self):
        # 0.3 - 0.0 and -0.2 - -0.5 differ in the last bit: "within 0.3 s" doesn't hang on that
        with patch.object(engine, "plateau_middle", side_effect=[0.0, 0.0, 0.3, 0.0, 0.0]):
            em, cues_words = self.shifted_film()
            cues_words = (cues_words * 2)[:5]
            _, stats = aligner().estimate_offsets(with_star(em), FRAME_S, cues_words)
        self.assertEqual(stats["within_0.3s"], 1.0)
        with patch.object(engine, "plateau_middle", side_effect=[-0.5, -0.5, -0.2, -0.5, -0.5]):
            _, stats = aligner().estimate_offsets(with_star(em), FRAME_S, cues_words)
        self.assertEqual(stats["within_0.3s"], 1.0)

    def test_the_least_share_that_fits_in_a_stretch_of_lines(self):
        # A part of a file for another cut, past what the shifts follow, fits nowhere: each of its lines' own shifts
        # is wherever its words best matched something else. (Ghost in the Shell S01E01 with its last quarter put 5 s
        # late: 77% of the lines fit as their neighbours do, and 8 of 40 lines in a row at worst.)
        em, cues_words = self.shifted_film()
        cues_words = (cues_words * 3)[:12]
        with patch.object(engine, "LOCAL_CUES", 4), \
                patch.object(engine, "plateau_middle", side_effect=[0.0] * 8 + [2.0, -2.0, 0.0, 2.0]):
            _, stats = aligner().estimate_offsets(with_star(em), FRAME_S, cues_words)
        self.assertEqual((stats["within_0.3s"], stats["within_0.3s_least"]), (0.75, 0.25))
        with patch.object(engine, "plateau_middle", side_effect=[0.0] * 8 + [2.0, -2.0, 0.0, 2.0]):
            _, stats = aligner().estimate_offsets(with_star(em), FRAME_S, cues_words)
        self.assertEqual(stats["within_0.3s_least"], 0.75)  # fewer lines than a stretch: the whole file's

    # Where a line's words may be looked for (align_lines). The films are quiet (blank) but for `said`: a frame's
    # letter and how sure the model is of it.

    def quiet(self, n_frames, said):
        em = uneven(film(n_frames, [(0, n_frames)], {}))
        for f, (ch, p) in said.items():
            em[f, VOCAB[ch]] = math.log(p)
            if p > 0.5:
                em[f, BLANK] = math.log((1 - p) / 2)
        return with_star(em)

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

        full = run(aligner(), with_star(em))
        pruned_aligner = aligner()
        cols = pruned_aligner.plan_columns(cues_words)
        self.assertLess(len(cols), len(VOCAB))
        pruned_aligner.set_columns(cols)
        pruned = run(pruned_aligner, with_star(em[:, cols]))
        self.assertEqual(pruned, full)
        self.assertTrue(all(w[0] is not None and w[2] is not None for ws in full[1] for w in ws))
        self.assertTrue(torch.equal(with_star(em[:, cols])[:, -1], with_star(em)[:, -1]))

    def test_a_target_outside_the_kept_columns_raises(self):
        a = aligner()
        a.set_columns([0, 1, 2])
        self.assertEqual(a.targets(cue("ab", "ba"))[0], [3, 1, 2, 2, 1, 3])
        with self.assertRaisesRegex(ValueError, r"\b11\b"):
            a.targets(cue("ab", "k"))

    def test_words_with_no_targets_are_skipped_and_interpolated_by_finish(self):
        a = aligner()
        words = cue("", "'-", "")
        self.assertEqual(len(a.targets(words)[0]), 2)
        em = with_star(film(150, [(40, 80)], {}))
        a.align_cue(em, FRAME_S, 1.0, 1.4, words)
        self.assertTrue(all(w.start is None and w.score is None for w in words))
        engine.CtcAligner.finish(words, 1.0, 1.4)
        self.assertEqual([(w.start, w.end) for w in words], [(1.0, 1.4)] * 3)

        words = cue("ab", "", "ko")
        span, peaks, _ = spoken(50, [words[0], words[2]], n_frames=30)
        a.align_cue(with_star(film(150, [span], peaks)), FRAME_S, 1.0, 1.6, words)
        self.assertIsNone(words[1].start)
        engine.CtcAligner.finish(words, 1.0, 1.6)
        self.assertEqual((words[1].start, words[1].end), (words[0].end, words[2].start))
        self.assertIsNone(words[1].score)

    def test_borrow_copies_the_readings_span(self):
        def reading_borrows(words, vocab, blank):
            t = streams.STREAMS["mms_roman"](words, vocab, blank)
            return Targets([t.ids[0], [], t.ids[2]], {1: 0})

        words = cue("ab", "", "ko")
        span, peaks, _ = spoken(50, [words[0], words[2]], n_frames=30)
        with patch.dict(streams.STREAMS, {"reading_borrows": reading_borrows}):
            a = aligner(replace(SPEC, stream="reading_borrows"))
            self.assertEqual(a.targets(words)[2], {1: 0})
            a.align_cue(with_star(film(150, [span], peaks)), FRAME_S, 1.0, 1.6, words)
        self.assertIsNotNone(words[0].start)
        self.assertEqual((words[1].start, words[1].end, words[1].score),
                         (words[0].start, words[0].end, words[0].score))

    def test_a_cue_too_short_for_its_tokens_is_left_unaligned(self):
        words = cue("abcdef")
        em = with_star(film(6, [(0, 6)], {}))
        aligner().align_cue(em, FRAME_S, 0.0, 0.12, words)
        self.assertIsNone(words[0].start)
        offsets, stats = aligner().estimate_offsets(em, FRAME_S, [((0.0, 0.12), words)])
        self.assertEqual((offsets, stats), ([0.0], {"cues_used": 0}))

    def test_local_emissions_keep_the_columns_and_append_the_star(self):
        import numpy as np
        import torch
        def model(x):
            """A stand-in with MMS's 20 ms frames: logits depend only on the input's length."""
            gen = torch.Generator().manual_seed(x.shape[1])
            return SimpleNamespace(logits=torch.randn(1, x.shape[1] // 320, len(VOCAB), generator=gen))

        a = engine.CtcAligner(SPEC, VOCAB, remote=False, model=model)
        cols = [0, 1, 11, 15]
        sr = pieces.SR
        audio = np.random.default_rng(0).standard_normal(65 * sr).astype(np.float32)
        em, frame_s = a.emissions(audio, cols)
        self.assertEqual(tuple(em.shape), (65 * 50, len(cols) + 1))
        self.assertEqual(em.dtype, torch.float32)
        self.assertAlmostEqual(frame_s, 0.02)
        self.assertTrue(torch.all(em[:, -1] == SPEC.star_lp))
        self.assertEqual(a.gpu_seconds, 0.0)
        self.assertEqual(a.targets(cue("ko"))[0], [4, 2, 3, 4])

        # the middle piece, run with its context and trimmed back, normalised over the full vocabulary
        full = pieces.piece_logprobs(model, audio[28 * sr:62 * sr], 2 * sr, 30 * sr, None)
        self.assertEqual(tuple(full.shape), (1500, len(VOCAB)))
        self.assertTrue(torch.allclose(full.exp().sum(1), torch.ones(1500)))
        self.assertTrue(torch.equal(em[1500:3000, :-1], full[:, cols]))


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


def concatenated(parts, star_lp):
    """The table as Task 3 built it: the pieces concatenated, then a second concatenation for the <star> column."""
    import torch
    em = torch.cat(list(parts))
    return torch.cat([em, torch.full((em.shape[0], 1), star_lp)], dim=1)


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
        for cols in ([0, 1, 11, 15], None):
            with self.subTest(columns=cols):
                em, frame_s = engine.CtcAligner(SPEC, VOCAB, remote=False, model=model).emissions(audio, cols)
                with torch.inference_mode():
                    old = concatenated([pieces.piece_logprobs(model, audio[a:b], pre, keep, cols)
                                        for a, b, pre, keep in ps], SPEC.star_lp)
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
                                for r in res["pieces"]], SPEC.star_lp)
        self.assert_identical(em, old)
        # the container's 20 s startup and its idle wait, once, and the calls' own seconds
        self.assertGreater(a.gpu_seconds, 20 + SPEC.scaledown_s)
        self.assertLess(a.gpu_seconds, 30 + SPEC.scaledown_s)
        self.assertRegex(out.getvalue(), r"mms on Modal: 95 s of audio in \d+\.\d s; 3\d s of GPU billed "
                                         r"\(20 s startup, 10 s idle\), \$0\.00\d\d\n")

    # A model that writes less the longer its input (reazon-ja: in the 30 s of plain speech Hanamaru Morning Radio E01
    # starts with, a character in 1 frame of 1,499 when given the 32 s the pipeline cut, in 70 when given 5 s pieces
    # with 2 s of context) is given short pieces, each with silence either side as its makers recommend.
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
                                for a, b, pre, keep in ps], SPEC.star_lp)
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
        self.assert_identical(engine._table(iter(parts), ps, -2.0), concatenated(parts, -2.0))

    def test_the_full_table_is_refused_when_the_model_has_outputs_beyond_the_vocab(self):
        def model(x):
            raise AssertionError("the model ran")

        a = engine.CtcAligner(REGISTRY["reazon-ja"], VOCAB, remote=False, model=model)
        with self.assertRaisesRegex(ValueError, "planned columns"):
            a.set_columns(None)
        with self.assertRaisesRegex(ValueError, "planned columns"):
            a.emissions(self.audio(), None)
        a.set_columns([0, 11, 15])
        self.assertEqual(a.targets(cue("ko"))[0], [3, 1, 2, 3])
        self.assertEqual(engine.CtcAligner(SPEC, VOCAB).targets(cue("ko"))[0], [len(VOCAB), 11, 15, len(VOCAB)])


if __name__ == "__main__":
    unittest.main()
