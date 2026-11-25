"""The generic CTC forced aligner, for any registered model spec.

Emissions are kept only for the columns a film's targets use (the blank first), then two any-letter columns for the
characters the model's vocabulary lacks, and a free-of-cost <star> column last that absorbs neighbouring speech at cue
edges. Alignment runs per cue inside the cue's time window plus padding.
torch is imported inside the methods so that column planning runs where only the standard library and numpy are.
"""
import math
import time
from typing import TYPE_CHECKING

import numpy as np

from learnsubs.ctc.models import ModelSpec
from learnsubs.ctc.pieces import SR, decode, flac, padded, piece_logprobs, pieces
from learnsubs.ctc.streams import ANY, STREAMS

if TYPE_CHECKING:
    import torch

PAD_S = 0.6
BATCH_S = 600.0  # the audio a remote call holds, in whole pieces (per_call)
# Specs whose model has exactly one output per vocab.json entry, so a full table's columns are the vocab's ids and the
# any-letter columns and the <star> go after them. MMS: 31 and 31. reazon-ja: 3,003 outputs for 3,000 entries (<s>,
# </s>, <pad> are added).
FULL_TABLE = {"mms"}
# A shift fits a line as well as its best one when its path's log-prob is within this of the best's. One frame of
# somebody else's speech inside the window costs the <star>'s 2; between shifts that only move silence in and out of
# it the differences are hundredths.
PLATEAU = 0.5
# A word scoring this or more is one the model itself wrote where the word was put (its score is the mean of its
# tokens' probabilities there). It says whose the audio is, not how good the time is: on four episodes words under
# 0.01 were as near the transcriber's times as words over 0.9. From 0.05 to 0.3 the lines held (align_lines) were the
# same but one. Checked with the spec that renormalises on 14 films (2026-11-25): 86.1 to 99.8% of a film's words score
# 0.1 or more. With each line given the text of the line 7 places on, 63 to 67% of words still score it in English, 66
# to 72% in Russian, 75 to 78% in Hebrew, 17 to 26% in Korean, 12 to 13% in Chinese and 17 to 29% in Japanese, where
# the aligner before it gave 27% (English), 63% (Russian), 71% (Hebrew), 72% (Korean) and 48% (Chinese) on the same
# test: wrong text is heard about as often as before in the alphabetic languages (more in English), far less in
# Chinese, Japanese and Korean. At 0.1, 0.2 and 0.3 no film's word or line starts moved by more than half a point.
HEARD = 0.1
BEFORE_S = 0.05  # a line starts before its cue when its first word does by more than this
# The stretch of judged lines over which estimate_offsets' within_0.3s_least is taken. A part of a file for another
# cut, past what the shifts follow, is a stretch of lines that fit nowhere; noise spreads what doesn't fit over the
# whole file. Over 40 lines in a row, at worst 55 to 93% fit on twelve films that fit (2026-11-18: the least, 55%,
# Underground Mossad's music and crowds), and 8 to 28% with a quarter of each put 5 s late. With unheard and sung
# lines voting as the heard lines around them (estimate_offsets), 47.5 to 95% on fifteen (the least Alice and Steve
# S01E01's, its songs) and 2.5 to 27.5% with a quarter late (Hanamaru's 19 lines too few either way).
LOCAL_CUES = 40
# The heard lines whose shifts' median a line that is no evidence of its own shift votes for (estimate_offsets). On the
# fifteen films of 2026-11-18, as they are, with every cue 1.2 s early and with the second half 1.5 s early, a vote of
# the 21 nearest and of the 41 nearest put the same lines within 0.3 s of the transcript but one or two a film either way.
VOTE_CUES = 41
# The layout of the table _table makes, which align.emissions keeps with a table it caches: a table of another is made
# again. "any-1": the kept columns, two any-letter columns, the <star>.
LAYOUT = "any-1"
# The blank's probability is held to this at most where the any-letter columns are made of it: log(1 - p_blank) is
# then at least log(1e-6) on a frame the model is sure is the blank, not -inf.
BLANK_AT_MOST = 1 - 1e-6


def plateau_middle(offsets, lps) -> float:
    """The shift (s) at the middle of the stretch of candidate `offsets` around the best-scoring one whose path
    log-probs `lps` are within PLATEAU of it.

    A cue is longer than its speech, so the search's window holds the speech, and scores the same, over a stretch of
    shifts (a median 0.7 to 0.9 s wide on four episodes). Its first shift is the one that only just keeps the speech's
    end inside; the middle one puts the speech in the middle of the window, where the words are then looked for with
    the same room either side."""
    lps = np.asarray(lps, dtype=float)
    a = b = int(np.argmax(lps))
    fits = lps >= lps[a] - PLATEAU
    while a > 0 and fits[a - 1]:
        a -= 1
    while b + 1 < len(lps) and fits[b + 1]:
        b += 1
    return round(float(offsets[a] + offsets[b]) / 2, 3)


def word_score(ps) -> float:
    """A word's score from its letters' probabilities on the path (its any-letter tokens' left out): their mean,
    rounded to 3 places; 0.0 for none."""
    return round(float(np.mean(ps)), 3) if ps else 0.0


def per_call(spec: ModelSpec) -> int:
    """The pieces a remote call holds: BATCH_S of audio, whatever the spec's piece length (web/convex/estimator.ts counts
    a container for each ALIGN_BATCH_MINUTES)."""
    return max(1, int(BATCH_S // spec.chunk_s))


def load_model(spec: ModelSpec, device="cpu"):
    """The spec's model at its pinned revision, from safetensors only, in eval mode on `device`."""
    if spec.layout == "omniasr":
        from huggingface_hub import hf_hub_download

        from learnsubs.ctc import omniasr
        return omniasr.load(hf_hub_download(spec.hf_id, "model.safetensors", revision=spec.revision)).to(device)
    from transformers import Wav2Vec2ForCTC
    return Wav2Vec2ForCTC.from_pretrained(spec.hf_id, revision=spec.revision, use_safetensors=True).eval().to(device)


def renormalised(lp: "torch.Tensor", blank: int) -> "torch.Tensor":
    """Log-probs `lp` (frames x the kept columns, the blank's at `blank`) normalised over the kept columns, then each
    letter's taken among the letters, with the blank left out: p / (1 - p_blank). The blank's column is as normalised.
    A peaky model gives a letter it writes a small share of a frame the blank mostly takes; so taken, a word's score
    says whether the model wrote its letters there."""
    import torch
    lp = lp - torch.logsumexp(lp, 1, keepdim=True)
    letters = lp.clone()
    letters[:, blank] = -math.inf
    out = lp - torch.logsumexp(letters, 1, keepdim=True).clamp(max=0.0)  # log(1 - p_blank)
    out[:, blank] = lp[:, blank]
    return out


def _table(parts, ps, spec: ModelSpec, blank: int) -> "torch.Tensor":
    """The emission table, float32 T x (C+3): the kept columns, two any-letter columns and the <star> last, filled as
    the pieces' kept log-probs (`parts`, one T_i x C tensor per piece of `ps`, in order, the blank's column at `blank`)
    arrive, so a film's table is in memory once (a Japanese film keeps about 1,000 columns). Where spec.renorm, each
    piece's columns are renormalised as they arrive. A piece's frame count is the model's and only known once it has
    run: the length is estimated from the first piece's frame rate with two frames of slack per piece, and the table
    grows if that falls short."""
    import torch
    em, t = None, 0
    for (*_, keep), lp in zip(ps, parts):
        n = lp.shape[0]
        if em is None:
            em = torch.empty(math.ceil(sum(k for *_, k in ps) * n / keep) + 2 * len(ps), lp.shape[1] + 3)
        elif t + n > em.shape[0]:
            em = torch.cat([em[:t], torch.empty(n + 2 * len(ps), em.shape[1])])
        em[t:t + n, :-3] = renormalised(lp, blank) if spec.renorm else lp
        t += n
    if em is None:
        raise ValueError("no audio")
    em = em[:t]
    # The any-letter columns: log(1 - p_blank), any letter the model writes, for a character with no column of its own.
    # Two, taken in turn, so that two such characters in a row need no blank between them.
    em[:, -3] = torch.log1p(-em[:, blank].exp().clamp(max=BLANK_AT_MOST))
    em[:, -2] = em[:, -3]
    # <star>: a flat mildly-penalised "anything" token that soaks up neighbouring speech at cue edges.
    em[:, -1] = spec.star_lp
    return em


def billed(calls: list[dict], scaledown_s: float) -> tuple[float, float, float]:
    """What Modal bills for remote calls (remote._call's records), in GPU seconds: the calls' runs, the startup of each
    container they started, and each container's idle wait before it scales down. A container that served an earlier
    job has no startup here; one that serves the next job within its idle wait is billed for less than this says."""
    run = sum(c["seconds"] for c in calls)
    startup = sum(c["startup"] or 0.0 for c in calls)
    return run, startup, scaledown_s * len({c["container"] for c in calls})


class CtcAligner:
    def __init__(self, spec: ModelSpec, vocab: dict[str, int], remote: bool = True, model=None):
        self.spec, self.vocab, self.remote = spec, vocab, remote
        self.usd_per_s = spec.usd_per_s
        self.gpu_seconds = 0.0  # GPU seconds Modal bills for the remote calls (billed), for the spend record
        self.model = None if remote else model if model is not None else load_model(spec)
        # the vocabulary's ids for characters beyond U+2E7F (Han, kana, Hangul), which weigh spec.wide (own_shift)
        self.wide_ids = {i for ch, i in vocab.items() if ch and min(ch) > "\u2e7f"}
        self.columns, self.local, self.blank, self.any, self.star = None, {}, None, None, None  # until planned
        self.wide_columns = set()
        if spec.key in FULL_TABLE:
            self.set_columns(None)

    def set_columns(self, columns: list[int] | None):
        """The model's token ids the emission table holds, in column order; None for the full vocabulary, which only
        FULL_TABLE specs allow."""
        if columns is None and self.spec.key not in FULL_TABLE:
            raise ValueError(f"{self.spec.key}: the model has outputs beyond vocab.json, so the full table's column "
                             f"{len(self.vocab)} is not free for the any-letter columns; pass planned columns")
        self.columns = columns
        self.local = {c: i for i, c in enumerate(range(len(self.vocab)) if columns is None else columns)}
        self.blank = self.local[self.spec.blank]
        self.any = (len(self.local), len(self.local) + 1)
        self.star = len(self.local) + 2
        self.wide_columns = {i for c, i in self.local.items() if c in self.wide_ids}

    def plan_columns(self, cues_words) -> list[int]:
        stream = STREAMS[self.spec.stream]
        ids = {i for _, words in cues_words for w in stream(words, self.vocab, self.spec.blank).ids for i in w}
        return [self.spec.blank] + sorted(ids - {self.spec.blank, ANY})

    def emissions(self, audio: np.ndarray, columns: list[int] | None) -> tuple["torch.Tensor", float]:
        """Log-probs for the whole file over `columns` (on Modal unless remote=False), which become this aligner's
        columns. Returns (T x len(columns)+3, frame seconds)."""
        import torch
        self.set_columns(columns)
        t = time.time()
        ps = pieces(len(audio), self.spec.chunk_s, self.spec.context_s)
        pad, n = int(self.spec.pad_s * SR), per_call(self.spec)  # each piece runs with its silence either side
        if self.remote:
            batches = [[(flac(padded(audio[a:b], pad)), pre + pad, keep) for a, b, pre, keep in ps[i:i + n]]
                       for i in range(0, len(ps), n)]
            calls = []

            def remote():
                for res in self.remote_results(batches, columns):
                    calls.append({k: v for k, v in res.items() if k != "pieces"})
                    yield from map(decode, res["pieces"])
            em = _table(remote(), ps, self.spec, self.blank)
            cost = self.bill(calls)
        else:
            def local():
                for a, b, pre, keep in ps:
                    with torch.inference_mode():
                        lp = piece_logprobs(self.model, padded(audio[a:b], pad), pre + pad, keep, columns)
                    yield lp
            em = _table(local(), ps, self.spec, self.blank)
            cost = ""
        print(f"  {self.spec.key} on {'Modal' if self.remote else 'CPU'}: {len(audio) / SR:.0f} s of audio in "
              f"{time.time() - t:.1f} s{cost}", flush=True)
        frame_s = len(audio) / SR / em.shape[0]
        return em, frame_s

    def remote_results(self, batches: list, columns: list[int] | None):
        """The CTC app's answer to each batch of pieces, in order (remote._call's: pieces, container, seconds,
        startup), called with this machine's Modal client."""
        from learnsubs.ctc.remote import _remote_fn
        return _remote_fn(self.spec).map(batches, [columns] * len(batches))

    def bill(self, calls: list[dict]) -> str:
        """Adds what Modal bills for the remote calls (billed) to gpu_seconds; how emissions' line says it."""
        run, startup, idle = billed(calls, self.spec.scaledown_s)
        gpu = run + startup + idle
        self.gpu_seconds += gpu
        return f"; {gpu:.0f} s of GPU billed ({startup:.0f} s startup, {idle:.0f} s idle), ${gpu * self.usd_per_s:.4f}"

    def targets(self, words) -> tuple[list[int], list[int], dict[int, int], list[bool]]:
        """Column indices with the <star> at both ends, each token's word (-1 for the stars), the borrowing words, and
        which tokens are any-letter ones. A character the vocabulary lacks (ANY) takes the two any-letter columns in
        turn through the cue, so that two in a row are not a repeat, which CTC would part with a blank."""
        t = STREAMS[self.spec.stream](words, self.vocab, self.spec.blank)
        tokens, owner, any_letter, n = [self.star], [-1], [False], 0
        for i, ids in enumerate(t.ids):
            for c in ids:
                if c == ANY:
                    tokens.append(self.any[n % 2])
                    n += 1
                elif c in self.local:
                    tokens.append(self.local[c])
                else:
                    raise ValueError(f"target id {c} is not in the kept columns")
                owner.append(i)
                any_letter.append(c == ANY)
        tokens.append(self.star)
        owner.append(-1)
        any_letter.append(False)
        return tokens, owner, t.borrow, any_letter

    def path_logprob(self, em, frame_s, start_s, end_s, tokens):
        import torch
        import torchaudio.functional as AF
        f0, f1 = max(0, int(start_s / frame_s)), min(em.shape[0], int(end_s / frame_s))
        if f1 - f0 < 2 * len(tokens):
            return None
        _, scores = AF.forced_align(em[None, f0:f1], torch.tensor([tokens], dtype=torch.int32), blank=self.blank)
        return float(scores.sum())

    def own_shift(self, em, frame_s, start_s, end_s, words, offsets) -> tuple[float, float] | None:
        """The shift of `offsets` (s) that best explains a line's words in its cue (the middle of those that do equally
        well: plateau_middle), and the best score a word has (as align_cue gives it) on the path at the best-scoring
        shift; None for a line too short to judge: its tokens, the two <star>s among them, weigh less than
        spec.min_tokens, each one but a character beyond U+2E7F (Han, kana, Hangul), which weighs spec.wide."""
        tokens, owner, _, any_letter = self.targets(words)
        if sum(self.spec.wide if t in self.wide_columns else 1 for t in tokens) < self.spec.min_tokens:
            return None
        lps = [self.path_logprob(em, frame_s, start_s + o - 0.15, end_s + o + 0.15, tokens) for o in offsets]
        if any(lp is None for lp in lps):
            return None
        o = offsets[int(np.argmax(lps))]
        heard = self.best_word(em, frame_s, start_s + o - 0.15, end_s + o + 0.15, tokens, owner, any_letter)
        return plateau_middle(offsets, lps), heard

    def best_word(self, em, frame_s, start_s, end_s, tokens, owner, any_letter) -> float:
        """The best score of a word on the path of `tokens` through start_s to end_s, as align_cue scores it."""
        import torch
        import torchaudio.functional as AF
        f0, f1 = max(0, int(start_s / frame_s)), min(em.shape[0], int(end_s / frame_s))
        path, scores = AF.forced_align(em[None, f0:f1], torch.tensor([tokens], dtype=torch.int32), blank=self.blank)
        per_word: dict[int, list] = {}
        for o, is_any, sp in zip(owner, any_letter, AF.merge_tokens(path[0], scores[0].exp(), blank=self.blank)):
            if o >= 0:
                ps = per_word.setdefault(o, [])
                if not is_any:
                    ps.append(sp.score)
        return max((word_score(ps) for ps in per_word.values()), default=0.0)

    def estimate_offsets(self, em, frame_s, cues_words, sung=(), search=3.0, step=0.05, window=9):
        """Subtitle tracks ripped from other releases are shifted, and the shift drifts (A: +0.25 s,
        B: -1.52 s in Eva 3.33). For each cue find the shift that best explains its text (own_shift), then smooth with
        a running median over the `window` nearest judged cues, each voting for its own shift. Cues too short to judge
        take their neighbours'. These are no evidence of where their speech is, and vote for the median shift of the
        VOTE_CUES nearest heard lines instead of their own:

        - "unheard": no word on the line's path at its best-scoring shift scored HEARD. The model didn't write any of
          it there: a quiet line or a song's is put wherever its letters cost least, as far as the search goes. (Alice
          and Steve S01E01: eight lines of a club song, best at -3.0 to +2.975 s with every word 0.00 there, and a line
          heard at -1.875 s moved two of them -1.875 s, over the line before; five lines at 5:38 to 5:51, best at -2.7
          to +2.625 s, moved three lines +0.525 s, "Mum." out of its Chinese cue.)
        - "sung": the line is a song's (`sung`: indices, transcribe.sung), heard or not. On fifteen films (2026-11-18)
          a heard sung line's own shift was within 0.3 s of what its heard spoken neighbours' made in 7 of 38 (Alice
          and Steve's two episodes, Replay's theme, a Chainsmoker Cat line), a heard spoken line's in 3,567 of 4,008.

        They still vote, so that a stretch of heard lines whose own shifts scatter (Underground Mossad 0:51 to 0:57: a
        crowd shouting, five lines heard at -2.9 to +1.6 s) isn't all the median has. With no line heard, the
        subtitles' own times are kept. cues_used is the count of the judged lines, cues_fitted of those heard.
        within_0.3s is the share of the judged lines whose own shift is no more than 0.3 s from the smoothed one, heard
        or not (a line of another cut is mostly unheard, and fits nowhere), and within_0.3s_least the least such share
        of LOCAL_CUES judged lines in a row (of all of them, when there are fewer). left_out: {line: why} for each
        judged line that voted as the heard lines around it."""
        offsets = np.arange(-search, search + 1e-9, step)
        sung = set(sung)
        best, heard, left_out = np.full(len(cues_words), np.nan), np.zeros(len(cues_words), dtype=bool), {}
        for k, ((s, e), words) in enumerate(cues_words):
            if (own := self.own_shift(em, frame_s, s, e, words, offsets)) is None:
                continue
            best[k] = own[0]
            if k in sung:
                left_out[k] = "sung"
            elif own[1] < HEARD:
                left_out[k] = "unheard"
            else:
                heard[k] = True
        known, fitted = np.flatnonzero(~np.isnan(best)), np.flatnonzero(heard)
        if not len(known):  # no cue long enough to judge: keep the subtitles' own times
            return [0.0] * len(best), {"cues_used": 0, "left_out": left_out}
        vote = np.where(heard, best, 0.0)  # with none heard, the subtitles' own times
        if len(fitted):
            for k in left_out:
                vote[k] = np.median(best[fitted[np.argsort(np.abs(fitted - k))[:VOTE_CUES]]])
        smooth = [round(float(np.median(vote[known[np.argsort(np.abs(known - k))[:window]]])), 3)
                  for k in range(len(best))]
        dev = np.abs(best[known] - np.array(smooth)[known])
        fits = dev < 0.3 + 1e-6
        n = min(LOCAL_CUES, len(fits))
        least = min(float(np.mean(fits[i:i + n])) for i in range(len(fits) - n + 1))
        return smooth, {"cues_used": int(len(known)), "cues_fitted": int(len(fitted)),
                        "median": round(float(np.median(best[known])), 3), "range": [min(smooth), max(smooth)],
                        "mad_after_smoothing": round(float(np.median(dev)), 3),
                        "within_0.3s": round(float(np.mean(fits)), 2), "within_0.3s_least": round(least, 3),
                        "left_out": left_out}

    def align_lines(self, em, frame_s, cues_words, offsets) -> dict:
        """Times every line's words (in place, as align_cue does) inside its cue moved by its shift and PAD_S either
        side, then holds a line to its cue where what put it outside is no evidence:

        - "earlier-line": its first word was found in audio the model heard (HEARD) as the words of a line the file
          ends before this one starts, before that line's cue (moved by its shift) ended. It is looked for again from
          where those words end, or from that cue's end if they run past it. (だから, "so", found at 0.996 on the だ
          that ends the line before.)
        - "after-earlier-cue": its first word was found in such a line's heard words, but after that line's cue had
          ended: in a last word that ran on past its cue. It stays where it was found, and the earlier line's last
          word gives way ("next-line"). Such a word took a letter from this line: of 第一 ("First,", diyi) the model
          wrote d and i, and the last i was matched 0.8 s later on the i of 你 (ni), which starts 你只有12个小时 ("you
          only have 12 hours"); 你 was then held off it, 0.1 s late.
        - "before-cue": its first word was found before its own cue (by more than BEFORE_S) and the model didn't hear
          it there: a word it didn't hear lands anywhere in the window. It is looked for again from its cue's start.
        - "after-cue": all of it was found after its own cue had ended and the model heard none of it there. It is
          looked for again up to its cue's end, after the line's end is checked against the next line. (出来接客了,
          "Come out and see the customer": 0.01, put 0.18 s after its cue ended, 1.25 s after the transcript heard
          it. On six films 4 lines were so, every word of them under 0.03; the transcript has 3 inside their cues and
          not the fourth, 林贞, "Lin Zhen"; no line with a heard word was all after its cue.)
        - "next-line": its last word was found past its cue's end in the next line's words (a line the file starts
          after this one ends), heard or not. It is looked for again up to its cue's end. The lines are checked from
          the last back, each against the next as it ends up (你赶紧忙吧 | 拜拜, "Hurry and get on with your work" |
          "bye-bye": 拜拜 was held back into its cue, onto the unheard 吧 that had been checked while 拜拜 was still
          after it).
        - "next-cue": its last word, unheard, was found past its own cue's end and past the start of the next line's
          cue (a line the file starts after this one ends), short of that line's words. It is looked for again up to
          its cue's end, as for "next-line": where the next line's translation starts is no place for a word the
          model didn't hear. (Alice and Steve S01E01 0:24.7: ♪ …And slippin' and slidin' ♪, every word 0.00, ended
          0.5 s into the cue of "Do you think we're meant to go up?", and the lyric's unit showed that question's
          translation, 你覺得我們應該上去嗎？, "Do you think we should go up?", 4.7 s before it was asked. Of 15
          spoken lines so on fifteen films judged by the transcript's end for the same word, 10 end nearer it held
          (by up to 0.5 s), 2 farther (by 0.1 s each) and 2 the same; of those past their cue but not into the next
          one's, 27 would be nearer and 10 farther, and they are left.)
        - "overlap": two lines the file keeps apart still overlap as found, neither past its own cue by the rules
          above. The later one is looked for again from its cue's start if it was found before that and the earlier
          one ends before it (שייגעץ!, "Shaygetz!", Underground Mossad 1:16: found 0.38 s before its cue at 0.13, over
          the unheard end of the line before; the transcript has it 0.02 s after where it is then found); otherwise
          the earlier one ends where the later one starts. (Of 13 films, 2 such pairs were left overlapping, 20 and
          60 ms; the other, Sebasi 7:58, is a last word 34 ms past its cue: "next-line" holds a word past its cue by
          any amount when it overlaps the next line.)

        A heard word outside its cue that is nobody else's stays where it is: a late-timed file, a shift that lags a
        drift, speech that runs on after its cue. Lines whose cues overlap in the file may share audio.

        The earlier line's cue end is where a line found in its words is held or left, from the 126 such lines of six
        films (four Japanese, two Mandarin, 2026-11-16), each judged by the transcript's start for the same word.
        Found before that cue's end: 34 were nearer it held, 5 farther, 18 not judged. After it: 2 nearer, 56 farther
        (held 0.06 to 1.18 s later), 9 neither, 2 not judged. Nearest the end on either side: 2 ms before it, right
        to hold (你负责给我带路, "you lead the way": its 你 on the n that ends 照片, 0.6 s early), and 26 ms after,
        wrong to (您可算是救了我一命, "you've saved my life": 0.14 s later held). Held from the cue's end rather than
        the end of a word that ran past it, 5 more lines start within 0.1 s of the transcript. And a last word that
        ran past its cue into the next line ended, by the transcript, no more than 0.1 s after its cue's end in 68
        of 71 (a median 0.16 and 0.36 s before it on the two Mandarin films).

        cues_words: [((start_s, end_s) in the file, words)]; offsets: each line's shift. Returns {"lines": lines with a
        found word, "before_cue": how many of those were first found before their own cue (a file that fits has few:
        2 to 5 in 100; lines of another cut, 30 to 50), "moved": every line decided on, held or left, [{"line", "why",
        "was": [start, end] of the words as first found}] (a line left and then held is listed as held), "bounds":
        [(not_before, not_after)] as each line was last aligned}."""
        spans = [(s + off, e + off) for ((s, e), _), off in zip(cues_words, offsets)]
        bounds = [[None, None] for _ in cues_words]
        moved, heard_until, before_cue, lines = {}, [], 0, 0

        def place(k) -> list:
            words = cues_words[k][1]
            for w in words:
                w.start = w.end = w.score = None
            self.align_cue(em, frame_s, *spans[k], words, *bounds[k])
            return [w for w in words if w.score is not None]

        def hold(k, why, found) -> None:
            if moved.get(k, {"why": "after-earlier-cue"})["why"] == "after-earlier-cue":  # a line left, then held
                moved[k] = {"line": k, "why": why, "was": [min(w.start for w in found), max(w.end for w in found)]}

        def from_cue(k, found) -> list:
            """The line again from its cue's start, if its first word is unheard before it."""
            first = min(found, key=lambda w: w.start, default=None)
            if first is None or first.start >= spans[k][0] - BEFORE_S or first.score >= HEARD:
                return found
            hold(k, "before-cue", found)
            bounds[k][0] = max(spans[k][0], bounds[k][0] or 0.0)
            return place(k)

        def to_cue(k, found) -> list:
            """The line again up to its cue's end, if all of it was found after that and none of it heard."""
            if not found or min(w.start for w in found) < spans[k][1] or any(w.score >= HEARD for w in found):
                return found
            hold(k, "after-cue", found)
            bounds[k][1] = spans[k][1]
            bounds[k][0] = max(bounds[k][0] or 0.0, spans[k][0])  # inside its cue: not in the line before's words
            return from_cue(k, place(k))

        def apart(k, found) -> list:
            """Lines k and k + 1, which the file keeps apart, no longer overlap: k + 1 is looked for again from its
            cue's start if its first word is before that and k's words end before it; otherwise k ends where k + 1
            starts."""
            after = [w for w in cues_words[k + 1][1] if w.score is not None]
            if not found or not after:
                return found
            end, nxt = max(w.end for w in found), min(w.start for w in after)
            if end <= nxt:
                return found
            if nxt < spans[k + 1][0] and end <= spans[k + 1][0]:
                hold(k + 1, "overlap", after)
                bounds[k + 1][0] = max(spans[k + 1][0], bounds[k + 1][0] or 0.0)
                after = place(k + 1)
                # as it was checked against the line after it: no later than that line starts
                if k + 2 < len(cues_words) and cues_words[k + 2][0][0] >= cues_words[k + 1][0][1] \
                        and (later := [w.start for w in cues_words[k + 2][1] if w.score is not None]) \
                        and max((w.end for w in after), default=0.0) > min(later):
                    bounds[k + 1][1] = min(later)
                    place(k + 1)
                return found
            hold(k, "overlap", found)
            bounds[k][1] = nxt
            return place(k)

        for k, ((s, _), _) in enumerate(cues_words):
            found = place(k)
            if found:
                lines += 1
                first = min(w.start for w in found)
                before_cue += first < spans[k][0] - BEFORE_S
                earlier = [j for j in range(k) if heard_until[j] is not None and cues_words[j][0][1] <= s]
                taken = max((min(heard_until[j], spans[j][1]) for j in earlier), default=None)
                if taken is not None and first < taken:
                    hold(k, "earlier-line", found)
                    bounds[k][0] = taken
                    found = place(k)
                elif any(first < heard_until[j] for j in earlier):
                    moved[k] = {"line": k, "why": "after-earlier-cue", "was": [first, max(w.end for w in found)]}
                found = from_cue(k, found)
            heard_until.append(max((w.end for w in found if w.score >= HEARD), default=None))
        # From the last line back: a line held back into its cue here starts earlier than it did, which the line
        # before it is then checked against. A line held back is looked for no earlier than it was first found, or
        # than its cue starts: taken off the next line's words, it is not to come back in the line before's (可恶,
        # "Damn it", Link Click S01E03 8:28: first found 0.34 s after its cue ended, in the next line; looked for
        # again up to its cue's end, it came back 0.46 s before its cue started, at 0.14, on 放马过来吧, "Bring it on";
        # the transcript heard it in its cue). And the line before one so held ends where that one now starts, if
        # that is before its own cue's end (the two cues' shifts differ by a few hundredths of a second).
        back = set()  # the lines held back here
        for k in reversed(range(len(cues_words))):
            found = [w for w in cues_words[k][1] if w.score is not None]
            if k + 1 < len(cues_words) and cues_words[k + 1][0][0] >= cues_words[k][0][1]:
                last = max(found, key=lambda w: w.end, default=None)
                after = [w for w in cues_words[k + 1][1] if w.score is not None]
                nxt = min((w.start for w in after), default=None)
                next_line = last is not None and nxt is not None and last.end > nxt \
                    and (last.end > spans[k][1] or k + 1 in back)
                if next_line or (last is not None and last.score < HEARD
                                 and last.end > max(spans[k][1], spans[k + 1][0])):
                    hold(k, "next-line" if next_line else "next-cue", found)
                    bounds[k][1] = min(spans[k][1], nxt) if next_line and nxt > spans[k][0] else spans[k][1]
                    bounds[k][0] = max(bounds[k][0] or 0.0, min(min(w.start for w in found), spans[k][0]))
                    back.add(k)
                    found = from_cue(k, place(k))
                found = apart(k, found)
            if to_cue(k, found) is not found:
                back.add(k)
        return {"lines": lines, "before_cue": int(before_cue), "moved": [moved[k] for k in sorted(moved)],
                "bounds": [tuple(b) for b in bounds]}

    def align_cue(self, em, frame_s, start_s, end_s, words, not_before=None, not_after=None):
        """Times `words` (start, end, score) inside start_s - PAD_S to end_s + PAD_S, and no earlier than not_before
        or later than not_after (s) when given, unless that leaves too few frames for the words. A word's times are
        its path's (finish adds the spec's tail). Its score is the mean of its letters' probabilities, its any-letter
        tokens left out: they say nothing of whose speech it is, and a word of only those scores 0.0."""
        import torch
        import torchaudio.functional as AF
        tokens, owner, borrow, any_letter = self.targets(words)
        if len(tokens) == 2:
            return
        f0 = max(0, int((start_s - PAD_S) / frame_s))
        f1 = min(em.shape[0], int((end_s + PAD_S) / frame_s))
        # CTC needs >= one frame per token plus blanks between repeats.
        need = len(tokens) + sum(a == b for a, b in zip(tokens, tokens[1:]))
        if not_after is not None and (g := int(not_after / frame_s + 1e-6)) - f0 >= need:
            f1 = min(f1, g)
        if not_before is not None and f1 - (g := math.ceil(not_before / frame_s - 1e-6)) >= need:
            f0 = max(f0, g)
        while f1 - f0 < need and (f0 > 0 or f1 < em.shape[0]):
            f0, f1 = max(0, f0 - 5), min(em.shape[0], f1 + 5)
        if f1 - f0 < need:
            return
        seg = em[f0:f1]
        path, scores = AF.forced_align(seg[None], torch.tensor([tokens], dtype=torch.int32), blank=self.blank)
        spans = AF.merge_tokens(path[0], scores[0].exp(), blank=self.blank)
        assert len(spans) == len(tokens)
        per_word: dict[int, list] = {}
        for o, is_any, sp in zip(owner, any_letter, spans):
            if o < 0:
                continue
            w = per_word.setdefault(o, [sp.start, sp.end, []])
            w[0], w[1] = min(w[0], sp.start), max(w[1], sp.end)
            if not is_any:
                w[2].append(sp.score)
        for i, (a, b, ps) in per_word.items():
            words[i].start = round((f0 + a) * frame_s, 3)
            words[i].end = round((f0 + b) * frame_s, 3)
            words[i].score = word_score(ps)
        for k, j in borrow.items():
            if words[j].start is not None:
                words[k].start, words[k].end, words[k].score = words[j].start, words[j].end, words[j].score

    @staticmethod
    def finish(words, start_s, end_s, tail_s=0.0, until=None):
        """Ends each timed word tail_s (the spec's) after its path end, no later than the next timed word starts or
        `until` (s) when given, and never earlier than it ended: the path ends a word where its last letter starts.
        Then interpolates the unaligned words and extends each word's end towards the next word's start.

        A word that borrows another's span (Targets.borrow) is timed as that word, and is tailed and capped as any
        timed word. Where the two are neighbours they share a start, so the first of them keeps its path end (the next
        timed word starts before it ends, and no end is pulled back) and the second takes the tail."""
        timed = [w for w in words if w.start is not None]
        for w, nxt in zip(timed, timed[1:] + [None]):
            caps = [x for x in (None if nxt is None else nxt.start, until) if x is not None]
            if (end := min([w.end + tail_s] + caps)) > w.end:
                w.end = round(end, 3)
        known = [i for i, w in enumerate(words) if w.start is not None]
        for i, w in enumerate(words):
            if w.start is None:
                lo = max((k for k in known if k < i), default=None)
                hi = min((k for k in known if k > i), default=None)
                a = words[lo].end if lo is not None else start_s
                b = words[hi].start if hi is not None else end_s
                w.start, w.end = round(a, 3), round(max(a, b), 3)
        for w, nxt in zip(words, words[1:]):
            gap = nxt.start - w.end
            if 0 < gap < 0.25:
                w.end = nxt.start
