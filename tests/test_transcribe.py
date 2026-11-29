"""Offline transcription checks: subtitle hints never substitute for evidence in the audio."""
import json
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

import numpy as np

from learnsubs import langs, trace, transcribe
from learnsubs.text import Cue


class CueSplitTest(unittest.TestCase):
    """Transcripts of unspaced scripts (MAI's Japanese) are split between the language's words, not inside one."""
    text = "いいことなんかないよ"
    words = [{"word": ch, "start": i * 0.2, "end": i * 0.2 + 0.2} for i, ch in enumerate(text)]
    seg = {"text": text, "start": 0.0, "end": 2.0}
    tokenize = staticmethod(lambda text: [SimpleNamespace(surface=s) for s in ("いいこと", "なんか", "ない", "よ")])

    def setUp(self):  # where a cut is put: these words are back to back, and a cut at no mark wouldn't be made at all
        self.enterContext(patch.object(transcribe, "RUN_ON_S", 0))

    def test_a_cut_inside_a_word_moves_to_the_nearest_word_boundary(self):
        cut = 1.3  # inside なんか
        self.assertEqual([c[2] for c in transcribe.sentence_cues(self.seg, self.words, cuts=[cut], tokenize=self.tokenize)],
                         ["いいことなんか", "ないよ"])
        self.assertEqual([c[2] for c in transcribe.sentence_cues(self.seg, self.words, cuts=[cut])],
                         ["いいことなん", "かないよ"])

    def test_a_cut_next_to_the_end_is_dropped_rather_than_leaving_a_scrap(self):
        self.assertEqual([c[2] for c in transcribe.sentence_cues(self.seg, self.words, cuts=[1.85], tokenize=self.tokenize)],
                         [self.text])


class OwnWordsTest(unittest.TestCase):
    """A segment's cuts are placed by its own words (midpoint inside it), not a neighbouring segment's."""
    names = "alpha bravo charlie delta echo foxtrot golf hotel india juliet kilo lima".split()
    words = [{"word": w, "start": 10.0 + i * 0.5, "end": 10.5 + i * 0.5} for i, w in enumerate(names)]
    seg = {"text": " ".join(names), "start": 10.0, "end": 16.0}

    def setUp(self):  # as CueSplitTest's
        self.enterContext(patch.object(transcribe, "RUN_ON_S", 0))

    def test_a_neighbouring_segments_word_in_the_margin_does_not_move_a_cut(self):
        okay = {"word": "okay", "start": 9.8, "end": 10.0}  # the previous segment's last word
        expected = [(10.0, 13.0, "alpha bravo charlie delta echo foxtrot"), (13.0, 16.0, "golf hotel india juliet kilo lima")]
        self.assertEqual(transcribe.sentence_cues(self.seg, self.words, cuts=[13.0]), expected)
        self.assertEqual(transcribe.sentence_cues(self.seg, [okay, *self.words], cuts=[13.0]), expected)

    # one two three four, 0-2 s, cut at 0.6 s: "one two" | "three four" by its own words' times, "one" | "two three
    # four" by letters, as when another segment's word is taken in and the words no longer cover its text
    shared = [{"word": "one", "start": 0.0, "end": 0.3}, {"word": "two", "start": 0.3, "end": 0.6},
              {"word": "three", "start": 0.6, "end": 0.9}, {"word": "four", "start": 0.9, "end": 1.6}]
    first = {"text": "one two three four", "start": 0.0, "end": 2.0}

    def test_a_word_centred_on_a_boundary_two_segments_share_is_the_later_segments(self):
        charlie = {"word": "charlie", "start": 1.8, "end": 2.2}  # the next segment's (2-4 s) first word, centred at 2.0
        later = {"text": "charlie delta", "start": 2.0, "end": 4.0}
        delta = {"word": "delta", "start": 2.2, "end": 4.0}
        words = [*self.shared, charlie, delta]
        self.assertEqual([t for _, _, t in transcribe.sentence_cues(self.first, words, cuts=[0.6])],
                         ["one two", "three four"])
        self.assertEqual([t for _, _, t in transcribe.sentence_cues(later, words, cuts=[3.0])], ["charlie", "delta"])

    def test_the_transcripts_last_segment_keeps_a_word_centred_on_its_end(self):
        words = [*self.shared[:3], {"word": "four", "start": 1.6, "end": 2.4}]
        cues = lambda last: [t for _, _, t in transcribe.sentence_cues(self.first, words, cuts=[0.6], last=last)]
        self.assertEqual(cues(True), ["one two", "three four"])
        self.assertEqual(cues(False), ["one", "two three four"])  # not its word: another segment's

    def test_a_following_segments_word_in_the_margin_does_not_move_a_cut(self):
        next_word = {"word": "right", "start": 16.1, "end": 16.4}
        self.assertEqual(transcribe.sentence_cues(self.seg, [*self.words, next_word], cuts=[13.0]),
                         transcribe.sentence_cues(self.seg, self.words, cuts=[13.0]))


class PunctuationTest(unittest.TestCase):
    """Long lines are cut at the sentence and clause marks of every script the transcriber writes."""

    @staticmethod
    def cues(text, t1=12.0, cuts=()):
        tokens = text.split() if " " in text else list(text)
        step = t1 / len(tokens)
        words = [{"word": w, "start": k * step, "end": (k + 1) * step} for k, w in enumerate(tokens)]
        return transcribe.sentence_cues({"text": text, "start": 0.0, "end": t1}, words, cuts=cuts)

    def assertCutAt(self, cues, marks):
        self.assertGreater(len(cues), 1)
        self.assertTrue(all(b - a <= transcribe.MAX_CUE_S for a, b, _ in cues), cues)
        self.assertTrue(all(t[-1] in marks for _, _, t in cues[:-1]), cues)

    def test_hindi_sentences_end_at_the_danda(self):
        self.assertCutAt(self.cues("मैं कल बाज़ार गया था। वहाँ बहुत भीड़ थी। मैंने कुछ सब्ज़ियाँ खरीदीं और घर वापस आ गया।"), "।")

    def test_urdu_sentences_end_at_its_full_stop(self):
        self.assertCutAt(self.cues("میں کل بازار گیا تھا۔ وہاں بہت بھیڑ تھی۔ میں نے کچھ سبزیاں خریدیں اور گھر واپس آ گیا۔"), "۔")

    def test_arabic_questions_and_commas_end_its_lines(self):
        cues = self.cues("هل ذهبت إلى السوق أمس؟ نعم، ذهبت مع أخي، واشترينا بعض الخضار ثم عدنا إلى البيت.")
        self.assertCutAt(cues, "؟،")
        self.assertEqual(cues[0][2], "هل ذهبت إلى السوق أمس؟")

    def test_a_chinese_sentence_past_max_cue_s_is_cut_at_its_fullwidth_commas(self):
        text = "嗯，快开始吧，两点前一定要写完，不然过去会因你而改变的。"
        cues = self.cues(text, 10.0)
        self.assertCutAt(cues, "，")
        self.assertEqual("".join(t for _, _, t in cues), text)

    def test_pieces_joined_again_keep_what_was_between_them(self):
        """Sentences split out of a long segment and joined again into lines up to MAX_CUE_S: with nothing between
        them in Chinese and Japanese, and a space in English."""
        for text, lines in (("第一你只有十二个小时。第二要完全听从我的指挥。第三不能做出任何改变。",
                             ["第一你只有十二个小时。第二要完全听从我的指挥。", "第三不能做出任何改变。"]),
                            ("この前は遅かったね。今日は早く来たよ。明日も来るの？",
                             ["この前は遅かったね。今日は早く来たよ。", "明日も来るの？"]),
                            ("One two three four. Five six seven eight. Nine ten eleven twelve.",
                             ["One two three four. Five six seven eight.", "Nine ten eleven twelve."])):
            with self.subTest(text=text):
                self.assertEqual([t for _, _, t in self.cues(text, 9.0)], lines)

    def test_a_translation_cut_moves_to_a_fullwidth_comma_nearby(self):
        text = "我从小跟爸妈在这店里长大，他们回来之前我哪都不会去"
        cues = self.cues(text, 5.0, cuts=[5.0 * 14 / len(text)])  # two letters past the comma
        self.assertEqual([t for _, _, t in cues], ["我从小跟爸妈在这店里长大，", "他们回来之前我哪都不会去"])


# He Paki Taonga i a Māui E15 (Māori, Te Papa's English captions): its lines 6 to 9, loosely timed (whole seconds), and
# the audio's loudness from 57.5 s, dB a 0.1 s frame, as transcribe._rms measures it. The narrator says "Nō te rā-
# Ko tōtara tēnei." ("From the …- It is tōtara.", "rā-" 58.76-58.92 s) from 58.44 to 60.14 s, in the captions' gap.
PAKI_CUES = [Cue(50_000, 55_000, "Not as big as my waka – that\nturned into the whole South Island!"),
             Cue(55_000, 57_960, "But it's still beautiful, eh?"), Cue(60_000, 61_000, "It’s made of tōtara,"),
             Cue(61_000, 64_079, "the best carving wood.")]
PAKI_DB = [-42.3, -43.6, -48.4, -44.9, -45.0, -45.8, -43.1, -40.4, -39.5, -29.6, -32.3, -26.6, -22.0, -19.3, -32.1,
           -28.6, -31.1, -30.4, -22.9, -41.7, -31.0, -32.9, -33.7, -29.8, -35.7, -43.7, -43.4, -52.7, -43.0, -43.6]


def loudness(db_from, seconds=70.0, at=57.5, rest=-20.0):
    """A per-0.1 s rms (transcribe._rms's) `seconds` long, `rest` dB but for the frames of `db_from` from `at` s."""
    db = np.full(int(seconds * 10), rest)
    db[int(at * 10):int(at * 10) + len(db_from)] = db_from
    return 10 ** (db / 20)


class ChunkCutTest(unittest.TestCase):
    """A transcription chunk is cut in a gap of the captions at its quietest, not its middle, and not where two
    captions touch; a piece the cut leaves too short is joined to one it touches."""

    def test_a_cut_in_a_captions_gap_is_at_its_quietest(self):
        """The gap's middle, 58.98 s, cut "rā-" off: "Nō te rā-" came back alone. The quietest 0.1 s wholly inside it
        is 58.0-58.1 s (-45.8 dB), before the narrator starts. Where lines 6 and 7 touch (55.0 s) and 8 and 9 (61.0 s)
        no cut is made: the middle of a sentence as often as not."""
        self.assertEqual(transcribe.chunks_from_cues(PAKI_CUES, 70.0, loudness(PAKI_DB)), [(0.0, 58.05), (58.05, 70.0)])

    def test_a_gap_under_cue_gap_s_is_no_cut(self):
        cues = [Cue(50_000, 57_960, "a"), Cue(58_200, 61_000, "b")]  # 0.24 s apart
        self.assertEqual(transcribe.chunks_from_cues(cues, 70.0, loudness(PAKI_DB)), [(0.0, 70.0)])

    def test_a_cue_inside_a_longer_one_leaves_no_gap(self):
        cues = [Cue(50_000, 61_000, "a"), Cue(55_000, 57_960, "b"), Cue(60_000, 64_079, "c")]
        self.assertEqual(transcribe.chunks_from_cues(cues, 70.0, loudness(PAKI_DB)), [(0.0, 70.0)])

    def test_a_cut_too_soon_after_the_last_waits_for_the_next_gap(self):
        """The quietest of a gap that ends after MAX_CHUNK_S * 0.6 s may be before it: that cut isn't made, and the
        next gap's is."""
        cues = [Cue(10_000, 14_900, "a"), Cue(16_000, 20_000, "b"), Cue(21_000, 24_000, "c")]
        rms = loudness([-60.0, -20.0, -20.0, -20.0, -30.0], at=14.9)  # 14.9-15.0 s quietest, 15.3 s next
        self.assertEqual(transcribe.chunks_from_cues(cues, 30.0, rms), [(0.0, 20.45), (20.45, 30.0)])

    def test_the_quietest_frame_nearest_the_gaps_middle_wins_a_tie(self):
        self.assertEqual(transcribe.quietest(np.zeros(100), 2.0, 5.0), 3.45)
        self.assertEqual(transcribe.quietest(np.zeros(100), 2.02, 2.08), 2.05)  # no frame wholly inside: the middle

    # The run's chunks from 2:09.15 (He Paki Taonga i a Māui E15, as sent on 2026-11-28), and the loudness at their
    # cuts: 0.37 and 0.45 s pieces, each sent alone and answered "[outro jingle]"; and a 1.45 s piece at 5:39.0 heard
    # as "Ah whakahau mā" ("ah, command for", likely whakamā "ashamed" cut short).
    PIECES = [(129.15, 129.52), (129.52, 145.0), (145.0, 145.45), (145.45, 161.26), (339.0, 340.45), (340.45, 357.5)]
    PIECE_DB = {129.15: -57.2, 129.52: -54.0, 145.0: -50.1, 145.45: -51.5, 161.26: -50.7, 339.0: -34.9, 340.45: -49.9,
                357.5: -45.7}

    def pieces_rms(self):
        db = np.full(4000, -20.0)
        for t, v in self.PIECE_DB.items():
            db[int(t * 10)] = v
        return 10 ** (db / 20)

    def test_a_piece_under_min_piece_s_is_joined_across_its_louder_cut(self):
        with tempfile.TemporaryDirectory() as temp:
            with trace.recording(Path(temp)):
                joined = transcribe.joined_pieces(self.PIECES, self.pieces_rms())
            notes = [json.loads(l) for l in (Path(temp) / "trace.jsonl").read_text().splitlines()]
        self.assertEqual(joined, [(129.15, 145.45), (145.45, 161.26), (339.0, 357.5)])
        self.assertEqual([(n["kind"], n["t0"], n["t1"]) for n in notes],
                         [("transcribe.piece", 129150, 129520), ("transcribe.piece", 145000, 145450),
                          ("transcribe.piece", 339000, 340450)])
        self.assertIn("0.37 s, under 3 s, to the piece after it, across its cut at 2:09.5 (-54 dB)", notes[0]["why"])
        self.assertIn("to the piece before it, across its cut at 2:25.0 (-50 dB)", notes[1]["why"])  # not -51.5 dB's

    def test_a_piece_is_not_joined_past_max_chunk_s_and_says_so(self):
        with tempfile.TemporaryDirectory() as temp:
            with trace.recording(Path(temp)):
                kept = transcribe.joined_pieces([(100.0, 124.0), (124.0, 126.0), (130.0, 131.0)], self.pieces_rms())
            notes = [json.loads(l) for l in (Path(temp) / "trace.jsonl").read_text().splitlines()]
        self.assertEqual(kept, [(100.0, 124.0), (124.0, 126.0), (130.0, 131.0)])  # 131-130: a sound of its own
        self.assertEqual([(n["t0"], n["t1"]) for n in notes], [(124000, 126000)])
        self.assertIn("kept: 2.00 s, under 3 s, but joined to the piece it touches it would be over 25 s", notes[0]["why"])

    def test_the_chunks_sent_are_cut_in_the_captions_gaps_and_none_is_a_sliver(self):
        """sound_chunks with the captions: 40-70 s of sound, too long for one chunk, cut at its quietest from 15 s in
        (60.2 s, -52.7 dB) and at the captions' gap (58.05 s), which leaves 2.2 s between them, joined across the louder
        cut: nowhere in the narrator's line."""
        rms = loudness(PAKI_DB)
        x = np.repeat(rms, 1600).astype(np.float32)
        with patch.object(transcribe, "detect_sound", return_value=(x, [{"start": 40.0, "end": 70.0}])), \
                patch("builtins.print"):
            chunks, _ = transcribe.sound_chunks(Path("unused.wav"), 70.0, cues=PAKI_CUES)
        self.assertEqual(chunks, [(39.6, 60.25), (60.25, 70.0)])


class SpeechTranscriptionTest(unittest.TestCase):
    def test_everything_louder_than_silence_is_sent_and_short_pauses_are_bridged(self):
        x = np.zeros(60 * 16000, np.float32)
        for a, b in ((5, 8), (8.5, 9), (30, 70)):  # music under speech counts as sound
            x[int(a * 16000):int(min(b, 60) * 16000)] = 0.01 * np.sin(np.arange(int((min(b, 60) - a) * 16000)))
        pcm = (x * 32768).astype(np.int16).tobytes()
        with patch.object(transcribe.subprocess, "run", return_value=SimpleNamespace(stdout=pcm)):
            _, sound = transcribe.detect_sound(Path("unused.wav"))
        self.assertEqual(sound, [{"start": 5.0, "end": 9.0}, {"start": 30.0, "end": 60.0}])
        with patch.object(transcribe, "detect_sound", return_value=(x, sound)):
            chunks, _ = transcribe.sound_chunks(Path("unused.wav"), 60)
        self.assertEqual(chunks[0], (4.6, 9.4))
        self.assertEqual((chunks[1][0], chunks[-1][1]), (29.6, 60))
        self.assertTrue(all(b - a <= transcribe.MAX_CHUNK_S for a, b in chunks))


    def test_dialogue_cues_rescue_quiet_speech_but_not_surrounding_silence(self):
        with patch.object(transcribe, "detect_sound", return_value=(np.zeros(60 * 16000), [])):
            chunks, sound = transcribe.sound_chunks(Path("unused.wav"), 60,
                cues=[Cue(10000, 11000, "A quiet reply"), Cue(20000, 30000, "[music]")])
        self.assertEqual(chunks, [(9.6, 11.4)])
        self.assertEqual(sound, [])

    def test_songs_are_not_sound_unless_a_dialogue_cue_is_in_them(self):
        sound = [{"start": 0.0, "end": 60.0}]
        cue = Cue(30_000, 32_000, "Spoken over the song")
        with patch.object(transcribe, "detect_sound", return_value=(np.zeros(60 * 16000), sound)):
            chunks, kept = transcribe.sound_chunks(Path("unused.wav"), 60, cues=[cue], songs=[(10.0, 50.0)])
        self.assertEqual(kept, [{"start": 0.0, "end": 10.0}, {"start": 50.0, "end": 60.0}])
        self.assertEqual(chunks, [(0.0, 10.4), (29.6, 32.4), (49.6, 60.0)])

    def test_a_syllable_just_inside_a_song_is_rejected_unless_a_dialogue_cue_is_there(self):
        """The OP's first syllable, 0.13 s into the song, within SPEECH_TOLERANCE_S of the cold open's sound."""
        sound, songs = [{"start": 10.0, "end": 16.43}], [(16.43, 76.12)]
        syllable = {"start": 16.56, "end": 16.76, "text": "い"}
        result = transcribe.filter_silence({"segments": [syllable], "words": []}, sound, [], songs)
        self.assertEqual(result["segments"], [])
        result = transcribe.filter_silence({"segments": [syllable], "words": []}, sound, [{"start": 16.5, "end": 17.0}], songs)
        self.assertEqual(result["segments"], [syllable])

    def test_english_cues_do_not_send_silence_to_the_transcriber(self):
        with tempfile.TemporaryDirectory() as temp:
            d = Path(temp)
            speech = [{"start": 10.0, "end": 11.0}]
            with patch.object(transcribe, "sound_chunks", return_value=([(9.6, 11.4)], speech)), \
                    patch.object(transcribe.subprocess, "run", return_value=SimpleNamespace(stdout="60")), \
                    patch.object(transcribe, "transcribe_clip", return_value={"segments": [], "words": []}) as clip:
                transcribe.transcribe_section(d, SimpleNamespace(code="ja", transcriber="m"), [Cue(0, 1000, "Episode title")])
            self.assertEqual([(c.args[2], c.args[3]) for c in clip.call_args_list], [(9.6, 11.4)])

    def test_scribe_word_metadata_survives_and_explicit_events_are_not_speech(self):
        with tempfile.TemporaryDirectory() as temp:
            response = {"segments": [{"text": "hello", "start": 0, "end": 1}],
                        "words": [{"word": "hello", "start": .1, "end": .8, "type": "word", "speaker_id": "speaker_0"},
                                  {"word": "music", "start": .2, "end": .5, "type": "audio_event"}]}
            with patch.object(transcribe, "sound_chunks", return_value=([(0, 1)], [{"start": 0, "end": 1}])), \
                    patch.object(transcribe.subprocess, "run", return_value=SimpleNamespace(stdout="1")), \
                    patch.object(transcribe, "transcribe_clip", return_value=response):
                result = transcribe.transcribe_section(Path(temp), SimpleNamespace(code="en", transcriber="elevenlabs/scribe-v2"))
            self.assertEqual(result["words"], [response["words"][0]])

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
                      "words": [], "sound": [{"start": 1, "end": 2}], "subtitle_support": [], "cost": 0}
            lang = SimpleNamespace(hallucinations=re.compile("never-match"), tokenize=lambda text: [])
            with patch.object(transcribe, "transcribe_section", return_value=result), \
                    patch.object(transcribe, "sentence_cues", return_value=[
                        (1, 2, "ありがとう。"), (4, 5, "ありがとうございました。")]):
                transcribe.transcript_srt(d, lang)
            text = (d / "src.srt").read_text()
            self.assertIn("ありがとう。", text)
            self.assertNotIn("ありがとうございました。", text)

    def test_old_cached_transcript_is_checked_without_paying_for_transcription_again(self):
        with tempfile.TemporaryDirectory() as temp:
            d = Path(temp)
            (d / "transcript.json").write_text(json.dumps({"segments": [
                {"start": 4, "end": 5, "text": "ありがとうございました。"}], "words": [], "cost": 0.2}))
            with patch.object(transcribe, "sound_chunks", return_value=([], [])), \
                    patch.object(transcribe.subprocess, "run", return_value=SimpleNamespace(stdout="60")), \
                    patch.object(transcribe, "transcribe_clip") as clip:
                result = transcribe.transcribe_section(d, SimpleNamespace(code="ja", transcriber="m"), [])
            clip.assert_not_called()
            self.assertEqual(result["segments"], [])
            self.assertEqual(len(result["filtered_segments"]), 1)
            self.assertEqual(json.loads((d / "transcript.json").read_text()), result)

    def test_generated_source_cannot_validate_itself_and_changed_support_rechecks_cache(self):
        with tempfile.TemporaryDirectory() as temp:
            d = Path(temp)
            (d / "src.srt").write_text("1\n00:00:04,000 --> 00:00:05,000\nありがとうございました。\n")
            original = {"segments": [{"start": 4, "end": 5, "text": "ありがとうございました。"}],
                        "words": [{"start": 4.1, "end": 4.9, "word": "ありがとうございました"}], "cost": 0.2}
            (d / "transcript.json").write_text(json.dumps(original))
            lang = SimpleNamespace(code="ja", transcriber="m")
            with patch.object(transcribe, "sound_chunks", return_value=([], [])), \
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


# Qwen3-ASR's answers for four chunks of E1b's clips (work/chinese-support/experiments/e1b-merge/transcripts/
# qwen-chunked, without the segments' token ids), each with the chunk's span: aw1 chunk 0 in its per-character shape,
# aw1 chunk 1 in its one-segment shape (start equal to end, one "word" holding the whole text), aw3 chunk 26 a loop of
# 不要！ "don't!" (389 characters in 9.4 s), ld1 chunk 16 a Thai answer.
QWEN = json.loads((Path(__file__).parent / "fixtures" / "qwen_yue.json").read_text(encoding="utf-8"))


class HeardTranscriptTest(unittest.TestCase):
    """For a language whose times the aligner gives (Lang.times "aligner": Cantonese), each chunk's answer is one
    segment over the chunk's own span, its text as the language's `heard` keeps it, and the transcript's words are
    the aligner's for those segments (align.chunk_words), before any is dropped as silent."""

    def transcribed(self, lang, answers, aligned=None, kind="transcribe.heard"):
        """transcribe_section on chunks answered with `answers` ((start, end, answer) each), and its trace's notes of
        `kind`. aligned: a list given each call of align.chunk_words (aligner, segments) when the aligner times the
        words, each segment's text its one word over its span."""
        spans = [(a, b) for a, b, _ in answers]

        def chunk_words(aligner, d, lang, segments):
            aligned.append((aligner, [dict(s) for s in segments]))
            return [{"word": s["text"], "start": s["start"], "end": s["end"], "score": 0.5} for s in segments]
        stub = SimpleNamespace(chunk_words=chunk_words, make_aligner=lambda lang, remote=True: "the remote aligner")
        with tempfile.TemporaryDirectory() as temp:
            d = Path(temp)
            with trace.recording(d), patch("builtins.print"), patch.dict("sys.modules", {"learnsubs.align": stub}), \
                    patch.object(transcribe, "sound_chunks", return_value=(spans, [{"start": a, "end": b} for a, b in spans])), \
                    patch.object(transcribe.subprocess, "run", return_value=SimpleNamespace(stdout="300")), \
                    patch.object(transcribe, "transcribe_clip", side_effect=[answer for _, _, answer in answers]):
                result = transcribe.transcribe_section(d, lang, aligner="the aligner" if aligned is not None else None)
            trace_file = d / "trace.jsonl"
            notes = [json.loads(l) for l in trace_file.read_text().splitlines()] if trace_file.exists() else []
        return result, [n for n in notes if n["kind"] == kind]

    def test_a_cantonese_chunk_is_one_segment_of_its_guarded_traditional_text(self):
        line = "我唔知你想點但係而家唔係時候佢哋都喺度"  # 19 characters said in 2 s: "I don't know what you want, but..."
        dense = {"text": line, "segments": [{"id": 0, "start": 1.5, "end": 1.5, "text": line}],
                 "words": [{"word": line, "start": 1.5, "end": 1.5}]}
        aligned = []
        result, notes = self.transcribed(langs.get("yue"), [
            (*QWEN["aw1-0"]["span"], QWEN["aw1-0"]["answer"]), (*QWEN["aw1-1"]["span"], QWEN["aw1-1"]["answer"]),
            (*QWEN["aw3-26"]["span"], QWEN["aw3-26"]["answer"]), (*QWEN["ld1-16"]["span"], QWEN["ld1-16"]["answer"]),
            (250.0, 252.0, dense)], aligned)
        # the chunks' spans, not the answers' (aw1 chunk 1's says 6.88 to 6.88 s), and 噶 written 㗎 (a particle)
        self.assertEqual(result["segments"], [
            # "Hard... Princess, are you all right? Princess, how are you? What, I'm not dead yet? Princess, don't talk
            # nonsense, how could you die?"
            {"start": 0.0, "end": 15.3585, "text": "好難，公主，你冇事啊？公主，你點啊？乜我仲未死嘅咩？公主咪亂講嘢咯，你點會死？"},
            # "So the rich man isn't dead yet, huh? Ah! Go, all of you, get out of here!"
            {"start": 15.3585, "end": 22.25, "text": "咁富翁都未死㗎，嗬？啊！你哋走啊，全部同我走啊！"}])
        # The words are the aligner's, for those segments, timed by the aligner it was given
        self.assertEqual([(aligner, len(segments)) for aligner, segments in aligned], [("the aligner", 2)])
        self.assertEqual(aligned[0][1], result["segments"])
        self.assertEqual(result["words"], [{"word": s["text"], "start": s["start"], "end": s["end"], "score": 0.5}
                                           for s in result["segments"]])
        self.assertEqual(result["raw_words"], result["words"])  # kept as a transcriber's are, should it be refiltered
        self.assertEqual([(n["t0"], n["t1"], n["guards"], n["before"], n["after"]) for n in notes], [
            # 不要！ "don't!" looped, cut to two, then dropped whole as Mandarin (where Cantonese was said)
            (236350, 245725, ["repeat", "mandarin"], QWEN["aw3-26"]["answer"]["text"], ""),
            (144050, 150542, ["script"], "ไอ้สร้างอะ", ""),  # Thai alone: nothing left, no segment
            (250000, 252000, ["dense"], line, "")])           # dropped whole, no segment

    def test_a_stock_phrase_in_a_cantonese_chunk_drops_its_sentence_alone(self):
        # "Hello. Thanks for watching! Let's go.": the video sign-off 多謝大家收看 "thanks for watching" is left out of
        # the chunk's text before its words are aligned, and noted over the chunk's span; the sentences either side
        # stay. 订阅 "subscribe" alone (in simplified, as Qwen often writes) leaves a chunk with no speech.
        aligned = []
        answers = [(0.0, 10.0, {"text": "你好。多謝大家收看！走啦。"}), (10.0, 14.0, {"text": "订阅"})]
        result, notes = self.transcribed(langs.get("yue"), answers, aligned, "transcribe.dropped")
        self.assertEqual(result["segments"], [{"start": 0.0, "end": 10.0, "text": "你好。走啦。"}])
        self.assertEqual(aligned[0][1], result["segments"])
        self.assertEqual([(n["t0"], n["t1"], n["text"], n["why"]) for n in notes],
                         [(0, 10000, "多謝大家收看！", "hallucination"), (10000, 14000, "訂閱", "hallucination")])

    def test_a_stock_phrase_across_a_full_stop_drops_only_the_sentences_it_spans(self):
        # "Hello. Subtitles by the Amara.org community. Let's go.": amara.org's full stop ends a sentence, so the stock
        # line spans two of them; those two are left out, as one note, and "hello" and "let's go" stay
        with tempfile.TemporaryDirectory() as temp:
            d = Path(temp)
            with trace.recording(d):
                kept = transcribe._without_stock_lines(langs.get("yue"), "你好。字幕由Amara.org社區提供。走啦。", 0, 10)
            notes = [json.loads(l) for l in (d / "trace.jsonl").read_text().splitlines()]
        self.assertEqual(kept, "你好。走啦。")
        self.assertEqual([(n["kind"], n["t0"], n["t1"], n["text"], n["why"]) for n in notes],
                         [("transcribe.dropped", 0, 10000, "字幕由Amara.org社區提供。", "hallucination")])

    def test_an_answer_whose_text_is_not_a_string_is_a_chunk_with_no_speech(self):
        for answer in ({"text": None}, {"text": 5}, {"text": ["你好"]}, {}):
            with self.subTest(answer=answer):
                self.assertEqual(transcribe._heard_segment(langs.get("yue"), answer, 0.0, 5.0), (None, []))

    def test_the_guards_match_the_characters_e1bs_did(self):
        """yue's G2 and G3 write their ranges as escapes; E1b's qwen_usable.py wrote them as the characters themselves,
        some unassigned and invisible (U+0E00, U+3040). Both match the same code points."""
        import re
        from learnsubs.langs import yue
        ranges = lambda pairs: "".join(f"{chr(a)}-{chr(b)}" for a, b in pairs)
        other = re.compile("[" + ranges(((0x0E00, 0x0E7F), (0x0400, 0x04FF), (0x3040, 0x30FF), (0xAC00, 0xD7AF),
                                         (0x0600, 0x06FF), (0x0900, 0x097F))) + "]")
        said = re.compile(r"[A-Za-z][A-Za-z']*|\d|[" + ranges(((0x3400, 0x9FFF), (0x20000, 0x3FFFF))) + "々〇]")
        differ = [hex(i) for i in [*range(0xD800), *range(0xE000, 0x110000)]
                  if bool(yue._OTHER.match(chr(i))) != bool(other.match(chr(i)))
                  or bool(yue._SAID.match(chr(i))) != bool(said.match(chr(i)))]
        self.assertEqual(differ, [])

    def test_other_languages_keep_their_segments_and_word_times(self):
        from debug_stubs import transcript
        spans = [(1.0, 6.0), (10.0, 14.0)]
        for code in ("zh", "ja", "ru"):
            with self.subTest(code=code):
                answers, aligned = [transcript(a, b) for a, b in spans], []
                result, notes = self.transcribed(langs.get(code), [(a, b, j) for (a, b), j in zip(spans, answers)],
                                                 aligned)
                self.assertEqual(aligned, [])  # nothing aligned
                self.assertEqual(result["segments"], [{**s, "start": a + s["start"], "end": a + s["end"]}
                                                      for (a, _), j in zip(spans, answers) for s in j["segments"]])
                self.assertEqual(result["words"], [{**w, "start": a + w["start"], "end": a + w["end"]}
                                                   for (a, _), j in zip(spans, answers) for w in j["words"]])
                self.assertEqual(len(result["words"]), 26)
                self.assertEqual(notes, [])


class HallucinationTest(unittest.TestCase):
    """MAI's stock lines from video credits, in either Chinese script, are dropped; dialogue is not."""

    def test_chinese_credit_lines_in_both_scripts(self):
        LANG = langs.get("zh")
        for line in ("請不吝點讚 訂閱", "请不吝点赞", "订阅", "請不吝點贊", "明镜与点点栏目", "明鏡與點點欄目", "感谢观看",
                     "感謝觀看", "中文字幕", "Amara.org 社区"):
            self.assertTrue(LANG.hallucinations.search(line), line)
        for line in ("第一，你只有十二个小时。", "謝謝你來看我", "我订了位子"):
            self.assertFalse(LANG.hallucinations.search(line), line)

    def test_a_segment_the_transcriber_timed_is_dropped_whole(self):
        # Mandarin: "Hello. Chinese subtitles. Let's go." in one of the transcriber's own segments
        from learnsubs import trace
        res = {"segments": [{"start": 1.0, "end": 4.0, "text": "你好。中文字幕。走吧。"}], "words": [],
               "sound": [{"start": 0.0, "end": 10.0}], "subtitle_support": []}
        with tempfile.TemporaryDirectory() as temp:
            with trace.recording(Path(temp)), patch("builtins.print"):
                self.assertEqual(transcribe.transcript_lines(res, langs.get("zh")), [])
            notes = [json.loads(l) for l in (Path(temp) / "trace.jsonl").read_text().splitlines()]
        self.assertEqual([(n["t0"], n["t1"], n["text"], n["why"]) for n in notes if n["kind"] == "transcribe.dropped"],
                         [(1000, 4000, "你好。中文字幕。走吧。", "hallucination")])


def words(rows):
    return [{"word": w, "start": a, "end": b} for w, a, b in rows]


# Ghost in the Shell S01E01 (Japanese), as MAI transcribed it: segments and their words, from the run's transcript.json.
OYOI = ({"text": "泳い", "start": 926.39, "end": 926.655}, [["泳", 926.39, 926.47], ["い", 926.53, 926.61]])
YO = ({"text": "よ。", "start": 926.655, "end": 926.915}, [["よ", 926.736, 926.815], ["。", 926.895, 926.915]])
ISHIKAWA = ({"text": "石川、俺はどうも落ち着かねえ。", "start": 764.45, "end": 774.71},
            [["石", 772.29, 772.37], ["川", 772.49, 772.57], ["、", 772.81, 772.89], ["俺", 773.49, 773.57],
             ["は", 773.69, 773.77], ["ど", 773.81, 773.89], ["う", 773.89, 773.93], ["も", 773.93, 774.01],
             ["落", 774.09, 774.17], ["ち", 774.17, 774.25], ["着", 774.25, 774.33], ["か", 774.33, 774.41],
             ["ね", 774.41, 774.49], ["え", 774.53, 774.61], ["。", 774.69, 774.709]])
AA = ({"text": "ああ、こんな腑抜けたことしてらんないわ。", "start": 602.938, "end": 606.749},
      [["あ", 602.938, 603.018], ["あ", 603.218, 603.298], ["、", 603.938, 604.018], ["こ", 604.618, 604.698],
       ["ん", 604.718, 604.798], ["な", 604.818, 604.898], ["腑", 605.098, 605.178], ["抜", 605.218, 605.298],
       ["け", 605.338, 605.418], ["た", 605.458, 605.538], ["こ", 605.578, 605.659], ["と", 605.659, 605.738],
       ["し", 605.778, 605.858], ["て", 605.858, 605.938], ["ら", 605.978, 606.058], ["ん", 606.098, 606.178],
       ["な", 606.178, 606.258], ["い", 606.258, 606.338], ["わ", 606.378, 606.458], ["。", 606.538, 606.618]])
BAKAME = ({"text": "港湾ごときに囲まれたのか、バカめ！", "start": 151.815, "end": 155.649},
          [["港", 151.815, 151.895], ["湾", 152.175, 152.255], ["ご", 152.455, 152.535], ["と", 152.535, 152.615],
           ["き", 152.655, 152.735], ["に", 152.775, 152.855], ["囲", 153.015, 153.095], ["ま", 153.215, 153.295],
           ["れ", 153.295, 153.375], ["た", 153.375, 153.455], ["の", 153.535, 153.615], ["か", 153.615, 153.695],
           ["、", 153.775, 153.855], ["バ", 154.095, 154.175], ["カ", 154.255, 154.335], ["め", 154.455, 154.535],
           ["！", 154.655, 154.735]])


class OpenerTest(unittest.TestCase):
    """A line of the translation doesn't cut an opener off what it opens: the transcriber heard one utterance."""

    def cut(self, heard, at):
        seg, rows = heard
        return [t for _, _, t in transcribe.sentence_cues(seg, words(rows), cuts=[at], tokenize=langs.get("ja").tokenize)]

    def test_a_cut_in_the_silence_before_an_utterance_does_not_cut_its_opener_off(self):
        """"Ishikawa, I just can't calm down.": the segment starts 7.8 s before he speaks, the cut between the
        translation's lines falls 3.65 s in, and moved to the comma. The Japanese subtitles have one line too."""
        self.assertEqual(self.cut(ISHIKAWA, 768.10), ["石川、俺はどうも落ち着かねえ。"])

    def test_an_opener_that_what_follows_waits_for_is_a_line(self):
        """A sigh ("Sheesh!", a line of its own in both subtitle tracks), 1.32 s before "I can't keep doing
        half-assed stuff like this."."""
        self.assertEqual(self.cut(AA, 604.168), ["ああ、", "こんな腑抜けたことしてらんないわ。"])
        self.assertLess(transcribe.OPENER_GAP_S, 604.618 - 603.298)

    def test_a_short_sentence_after_a_comma_is_still_cut_off(self):
        """"You let the likes of Public Security surround us?" / "You fools!": two lines of the translation, and
        the second ends its sentence."""
        self.assertEqual(self.cut(BAKAME, 154.025), ["港湾ごときに囲まれたのか、", "バカめ！"])

    def test_what_a_text_ends_at(self):
        for text, end in (("了解。", "sentence"), ("Roger!", "sentence"), ("石川、", "clause"), ("Well, ", "clause"),
                          ("泳い", ""), ("“Wait.”", "sentence"), ("etc.,", "clause"), ("", "")):
            self.assertEqual(transcribe.ends(text), end, text)


class FragmentTest(unittest.TestCase):
    """The pieces of an utterance the chunks cut apart are one line; a short line that ends its sentence stays one."""

    def lines(self, *given):
        return [tuple(l[:3]) for l in transcribe.join_fragments([list(l) for l in given])]

    def test_a_word_cut_in_two_is_one_line(self):
        """A yelp heard as "swim-" and a sentence-final particle, in two segments 0.00 s apart: before, a page that
        read "Swim" and one of only "." for 0.3 s."""
        self.assertEqual(self.lines((926.39, 926.655, "泳い", "segment"), (926.655, 926.915, "よ。", "segment")),
                         [(926.39, 926.915, "泳いよ。")])

    def test_a_short_line_that_ends_its_sentence_is_never_joined(self):
        """"Don't call me 'rookie, rookie'!" then "Roger." (0.32 s), which the Japanese subtitles put in one line
        for reading speed; and the same two with nothing between them."""
        for gap in (0.44, 0.0):
            given = [(815.441, 817.281, "新米新米って言うなよ。", "segment"),
                     (817.281 + gap, 817.601 + gap, "了解。", "segment"), (818.0 + gap, 819.0 + gap, "少佐。", "segment")]
            self.assertEqual(self.lines(*given), [l[:3] for l in given])

    def test_a_line_cut_off_before_another_speaker_stays(self):
        """The operator's "The central cyber-" (cut off; 0.72 s) and, 0.24 s on, the Major's "Is their plan to bait
        me into attacking and then go after me in court?"."""
        given = [(595.938, 596.659, "ここの中央電", "segment"),
                 (596.898, 600.097, "強引に攻めさせ法廷で私を叩く気かしら。", "segment")]
        self.assertEqual(self.lines(*given), [l[:3] for l in given])
        self.assertLess(transcribe.JOIN_GAP_S, 596.898 - 596.659)

    def test_a_boundary_made_on_purpose_stays(self):
        for why in ("translation", "punctuation", "pause"):
            given = [(926.39, 926.655, "泳い", "segment"), (926.655, 926.915, "よ。", why)]
            self.assertEqual(self.lines(*given), [l[:3] for l in given])

    def test_a_long_unfinished_line_is_not_a_fragment(self):
        """"Public Security currently has the Sacred Citizen Relief Center" (2.8 s) / "under round-the-clock
        surveillance.": two lines of the translation, 0.00 s apart."""
        given = [(559.51, 562.31, "現在公安部は聖庶民救済センターを", "segment"),
                 (562.31, 563.79, "完全監視下に置いています。", "segment")]
        self.assertEqual(self.lines(*given), [l[:3] for l in given])

    def test_a_join_fits_in_max_cue_s(self):
        given = [(10.0, 10.5, "泳い", "segment"), (10.5, 10.5 + transcribe.MAX_CUE_S, "よ。", "segment")]
        self.assertEqual(self.lines(*given), [l[:3] for l in given])

    def test_words_are_joined_as_the_language_joins_them(self):
        given = [[1.0, 1.4, "I was", "segment"], [1.4, 2.2, "going home.", "segment"]]
        self.assertEqual(transcribe.join_fragments(given, " ")[0][:3], [1.0, 2.2, "I was going home."])

    def test_the_transcripts_lines_have_the_fragment_joined_and_say_so(self):
        from learnsubs import trace
        res = {"segments": [OYOI[0], YO[0]], "words": words(OYOI[1] + YO[1]),
               "sound": [{"start": 900.0, "end": 930.0}], "subtitle_support": []}
        with tempfile.TemporaryDirectory() as temp:
            with trace.recording(Path(temp)):
                lines = transcribe.transcript_lines(res, langs.get("ja"))
            notes = [json.loads(l) for l in (Path(temp) / "trace.jsonl").read_text().splitlines()]
        self.assertEqual(lines, [(926.39, 926.915, "泳いよ。")])
        [joined] = [n for n in notes if n["kind"] == "transcribe.joined"]
        self.assertEqual((joined["t"], joined["to"], joined["text"], joined["next"]), (926655, 926390, "泳い", "よ。"))
        self.assertIn("the next word 0.13 s on", joined["why"])


# Pairs of lines join_fragments was given, at a chunk's end (the segments touch, 0.00 s), each with its words (the
# fragment's all, the next line's first), from the runs' transcript.json: Link Click S01E01 and S01E02 (Mandarin),
# Ghost in the Shell S01E01 and S01E02 and Chainsmoker Cat S01E01 (Japanese). The pause is the next line's first word's
# start less the fragment's last word's end.
RAN_ON = {  # one line in the film's Japanese subtitles, and joined
    # "I can't believe those clowns / dove that close to my damn Ghost." (a word cut in two: 揃っ|って), 0.10 s
    "soroi": ([533.447, 534.25, "揃いも揃っ", "segment"],
              [["揃", 533.447, 533.528], ["い", 533.728, 533.808], ["も", 533.808, 533.888], ["揃", 534.008, 534.087],
               ["っ", 534.148, 534.228]],
              [534.25, 536.609, "って、ゴースト近くまで潜ってきやがって。", "segment"],
              [["っ", 534.33, 534.369], ["て", 534.37, 534.45]]),
    # a yelp, "swim-" and its ending, 0.13 s
    "oyoi": ([926.39, 926.655, "泳い", "segment"], OYOI[1], [926.655, 926.915, "よ。", "segment"], YO[1]),
    # "Vacation's over." (終わっちゃっ|た), 0.15 s
    "kyuka": ([573.859, 574.849, "休暇終わっちゃっ", "segment"],
              [["休", 573.859, 573.939], ["暇", 574.059, 574.139], ["終", 574.419, 574.499], ["わ", 574.499, 574.559],
               ["っ", 574.559, 574.618], ["ち", 574.619, 574.659], ["ゃ", 574.659, 574.698], ["っ", 574.699, 574.779]],
              [574.85, 575.05, "た。", "segment"], [["た", 574.93, 575.01]]),
    # "Give me that Ghost infiltration key." (侵入|キー, misheard), 0.17 s
    "shinnyu": ([1306.91, 1307.639, "例の侵入", "segment"],
                [["例", 1306.91, 1306.99], ["の", 1307.11, 1307.19], ["侵", 1307.27, 1307.35], ["入", 1307.47, 1307.55]],
                [1307.639, 1308.3, "きよごぜ。", "segment"], [["き", 1307.719, 1307.8], ["よ", 1307.84, 1307.919]]),
    # "This means that the whole 'orphanage gone rogue' thing was total BS, too.", 0.50 s
    "korewa": ([166.571, 167.149, "これは", "translation"],
               [["こ", 166.571, 166.649], ["れ", 166.691, 166.77], ["は", 166.77, 166.851]],
               [167.15, 169.73, "施設の独走なんてのもでっち上げだぜ。", "segment"],
               [["施", 167.35, 167.43], ["設", 167.47, 167.55]]),
    # "A unit like us is a must in any era.", 0.53 s
    "itsunojidai": ([889.58, 890.549, "いつの時代も", "translation"],
                    [["い", 889.58, 889.66], ["つ", 889.7, 889.78], ["の", 889.78, 889.861], ["時", 889.981, 890.06],
                     ["代", 890.06, 890.14], ["も", 890.221, 890.3]],
                    [890.55, 892.975, "我々のような部隊は必要だ。", "segment"],
                    [["我", 890.83, 890.909], ["々", 891.03, 891.11]]),
}
PAUSED = {  # a line each in the film's Chinese subtitles and in its English, joined before by the segments alone
    # "They're on your mind?" | "Apparently, I'm not the only one." (two speakers), 0.88 s
    "diannian": ([765.85, 767.41, "还惦记呢", "segment"],
                 [["还", 766.29, 766.37], ["惦", 766.57, 766.65], ["记", 766.69, 766.77], ["呢", 766.85, 766.93]],
                 [767.41, 769.53, "惦记他们的不光是我吧？", "segment"], [["惦", 767.81, 767.889], ["记", 768.01, 768.09]]),
    # "I miss you." | "You didn't do anything stupid, did you?", 2.36 s
    "xiangni": ([1176.99, 1178.75, "我想你们了", "segment"],
                [["我", 1177.71, 1177.79], ["想", 1177.95, 1178.03], ["你", 1178.19, 1178.27], ["们", 1178.31, 1178.39],
                 ["了", 1178.47, 1178.55]],
                [1178.75, 1182.43, "你不会真做了什么傻事吧？", "segment"], [["你", 1180.91, 1180.99], ["不", 1181.07, 1181.15]]),
    # "We might end up bothering you with your work." (its last words) | "What's wrong, sweetie?", 1.02 s
    "gongzuo": ([1225.05, 1226.35, "工作嘛", "segment"],
                [["。", 1225.05, 1225.05], ["工", 1225.17, 1225.25], ["作", 1225.33, 1225.409], ["嘛", 1225.57, 1225.649]],
                [1226.35, 1227.189, "怎么了，宝宝，", "segment"], [["怎", 1226.67, 1226.73], ["么", 1226.73, 1226.79]]),
    # "What a surprise, the owner's a woman." | "You're better off finding a decent guy to marry instead.", 0.89 s
    "laoban": ([360.75, 362.68, "原来是女老板啊", "segment"],
               [["原", 360.95, 361.03], ["来", 361.11, 361.19], ["是", 361.23, 361.31], ["女", 361.39, 361.469],
                ["老", 361.63, 361.709], ["板", 361.75, 361.83], ["啊", 361.99, 362.07]],
               [362.68, 364.8, "小姑娘就找个好人嫁了得了，", "segment"], [["小", 362.96, 363.039], ["姑", 363.16, 363.24]]),
    # "you can start looking for clues." | "Ma'am, let's do a live demonstration." (主厨 "chef" heard as 楚楚), 0.77 s
    "xiansuo": ([499.85, 501.859, "找找看有没有秘方的线索", "segment"],
                [["找", 500.05, 500.13], ["找", 500.17, 500.25], ["看", 500.33, 500.41], ["有", 500.49, 500.569],
                 ["没", 500.57, 500.65], ["有", 500.65, 500.729], ["秘", 500.77, 500.849], ["方", 500.93, 501.009],
                 ["的", 501.05, 501.13], ["线", 501.17, 501.25], ["索", 501.29, 501.37]],
                [501.86, 502.5, "楚楚。", "segment"], [["楚", 502.14, 502.219], ["楚", 502.22, 502.3]]),
    # "Yeah." | "But unfortunately, nothing useful comes up in the next twelve hours.", 0.75 s
    "shide": ([706.45, 707.44, "是的", "segment"], [["是", 706.61, 706.689], ["的", 706.77, 706.85]],
              [707.44, 711.58, "但可惜的是，12小时内都没什么有价值的线索。", "segment"],
              [["但", 707.6, 707.679], ["可", 707.8, 707.88]]),
    # "No way!" | "Crap!" (你 "you"), 3.93 s
    "buxing": ([1073.64, 1074.849, "不行，我", "segment"],
               [["不", 1073.64, 1073.72], ["行", 1074.04, 1074.12], ["，", 1074.32, 1074.4], ["我", 1074.56, 1074.64]],
               [1074.85, 1078.89, "你。", "segment"], [["你", 1078.57, 1078.65], ["。", 1078.85, 1078.89]]),
}
# "Um, Pa, I—" | "Why's your computer off?" (Link Click S01E01, two speakers): the transcriber ended it with a dash, 0.45 s
BROKEN = ([535.66, 537.149, "啊，爸，我-", "segment"],
          [["啊", 535.66, 535.74], ["，", 535.82, 535.9], ["爸", 536.06, 536.14], ["，", 536.3, 536.38], ["我", 536.7, 536.78],
           ["-", 536.94, 537.02]],
          [537.15, 538.309, "黑灯瞎火地作妖呢。", "segment"], [["黑", 537.23, 537.31], ["灯", 537.39, 537.47]])
OPENED = {  # a single letter, or an opener: joined to what it opens when that runs on within OPENER_GAP_S
    # "I'm sorry for the delay." (呃 "uh"; no line of its own in either track), 0.80 s
    "e": ([640.475, 641.35, "呃", "segment"], [["呃", 640.595, 640.675]],
          [641.35, 642.229, "抱歉于女士，", "segment"], [["抱", 641.47, 641.55], ["歉", 641.59, 641.67]]),
    # "I guess if it's just a little messy, I'm willing to overlook it." (ま、 "well,"; one line in both tracks), 0.94 s
    "ma_": ([657.072, 658.25, "ま、", "segment"], [["ま", 657.472, 657.552], ["、", 657.793, 657.872]],
            [658.25, 661.8, "ちょっとくらい汚くても遊びに行ってあげようかな。", "segment"],
            [["ち", 658.49, 658.53], ["ょ", 658.53, 658.609]]),
}
UNOPENED = {
    # 嗯 "mm" | "Now! Push him away!" (no line of its own in either track; a 5.1 s line when joined), 3.78 s
    "en": ([445.75, 447.695, "嗯", "segment"], [["嗯", 447.47, 447.55]],
           [447.695, 452.735, "就是现在推开她。", "segment"], [["就", 451.335, 451.415], ["是", 451.415, 451.495]]),
    # "Here." | "Let's eat together, just like old times." (那 "then", perhaps 拿 "take it"; no line of its own in the
    # Chinese subtitles, a line of the English), 1.15 s
    "na": ([404.52, 404.949, "那", "segment"], [["那", 404.52, 404.6]],
           [404.95, 406.99, "老规矩，一起吃。", "segment"], [["老", 405.75, 405.829], ["规", 405.95, 406.03]]),
    # "Well…" | "I guess that means he wasn't lying about that, anyway." (Ghost in the Shell S01E01; ま "well", one line
    # with what follows in the Japanese subtitles, a line of its own in the English), 1.76 s
    "ma": ([473.807, 474.85, "ま", "segment"], [["ま", 474.487, 474.566]],
           [474.85, 479.13, "とりあえず、これは嘘じゃないみたいだし。", "segment"], [["と", 476.33, 476.41], ["り", 476.45, 476.529]]),
}


class FragmentPauseTest(unittest.TestCase):
    """A fragment is joined to the line it runs into by the pause between their words: the transcriber's segments
    touch at a chunk's end whatever was said either side of it."""

    def joined(self, case, joiner=""):
        line, heard, after, then = case
        return [l[:3] for l in transcribe.join_fragments([list(line), list(after)], joiner, words(heard + then))]

    def pause(self, case):
        return round(case[3][0][1] - max(b for w, _, b in case[1] if transcribe._letters(w)), 2)

    def test_the_pieces_of_a_word_or_a_phrase_the_chunks_cut_are_one_line(self):
        for name, case in RAN_ON.items():
            self.assertEqual(self.joined(case), [[case[0][0], case[2][1], case[0][2] + case[2][2]]], name)
            self.assertLessEqual(self.pause(case), transcribe.FRAGMENT_GAP_S, name)

    def test_a_line_the_next_follows_after_a_pause_stays_a_line(self):
        for name, case in PAUSED.items():
            self.assertEqual(self.joined(case), [case[0][:3], case[2][:3]], name)
        self.assertLess(max(self.pause(c) for c in RAN_ON.values()), transcribe.FRAGMENT_GAP_S)
        self.assertGreater(min(self.pause(c) for c in PAUSED.values()), transcribe.FRAGMENT_GAP_S)

    def test_a_line_the_transcriber_ended_broken_off_stays_a_line(self):
        self.assertEqual(self.joined(BROKEN), [BROKEN[0][:3], BROKEN[2][:3]])
        self.assertLess(self.pause(BROKEN), transcribe.FRAGMENT_GAP_S)  # it is the dash that keeps it

    def test_a_filler_or_an_opener_joins_what_it_opens_when_that_runs_on(self):
        for name, case in OPENED.items():
            self.assertEqual(len(self.joined(case)), 1, name)
            self.assertGreater(self.pause(case), transcribe.FRAGMENT_GAP_S, name)
        for name, case in UNOPENED.items():
            self.assertEqual(len(self.joined(case)), 2, name)
            self.assertGreater(self.pause(case), transcribe.OPENER_GAP_S, name)

    def test_without_words_the_segments_gap_is_the_pause(self):
        given = [[1.0, 1.4, "I was", "segment"], [1.4, 2.2, "going home.", "segment"]]
        self.assertEqual(len(transcribe.join_fragments(given, " ")), 1)

    def test_each_fragment_is_noted_joined_or_not_with_the_pause_it_was_decided_on(self):
        from learnsubs import trace

        def notes(case):
            with tempfile.TemporaryDirectory() as temp:
                with trace.recording(Path(temp)):
                    self.joined(case)
                return [json.loads(l) for l in (Path(temp) / "trace.jsonl").read_text().splitlines()]

        [kept] = notes(PAUSED["shide"])
        self.assertEqual(kept["kind"], "transcribe.unjoined")
        self.assertEqual((kept["t0"], kept["t1"], kept["text"], kept["next"]),
                         (706450, 707440, "是的", "但可惜的是，12小时内都没什么有价值的线索。"))
        self.assertEqual((kept["pause_s"], kept["limit_s"], kept["segments_s"]), (0.75, transcribe.FRAGMENT_GAP_S, 0.0))
        self.assertIn("0.75 s", kept["why"])
        [broken] = notes(BROKEN)
        self.assertEqual(broken["kind"], "transcribe.unjoined")
        self.assertIn("broken off", broken["why"])
        [joined] = notes(OPENED["e"])
        self.assertEqual(joined["kind"], "transcribe.joined")
        self.assertIn("the next word 0.80 s on", joined["why"])


# The same episode's opening theme as transcribed (5:41-7:06, Japanese then English, garbled), a line of dialogue
# either side, and the lines of its English subtitles around it: none for the song, a sign at 7:01.96 (during the
# last lyric's last word, which the transcriber stretched to the end of the music), dialogue again at 7:08.72.
OPENING = [(325.40, 331.05, "君と同じくらい。"),
           (341.69, 344.41, "どの私も私を"), (345.40, 350.35, "感だらけのあくとでもかけがえない記憶"),
           (350.39, 355.51, "僕のすべてよ私を私たらしないでよ。"), (369.35, 374.60, "月のその景色、あなたの声、その手のぬくもり。"),
           (375.16, 380.52, "全部全部覚えてるわ。時にうんざりするほどに。"), (381.12, 382.36, "どんな運命だって。"),
           (382.72, 384.48, "どんな運命だって。"), (384.52, 387.52, "すべてこの地にふとなり踊れ。"), (387.72, 388.80, "踊れた。"),
           (389.08, 392.16, "そんな未来を全部僕は研ぎ澄まして。"), (392.72, 393.45, "この私。"),
           (393.45, 399.60, "しも私を明日になれば過ちも抱き"), (399.72, 406.44, "占める奇跡のすべてよ私を私楽しめてよ。"),
           (410.03, 415.75, "That is you success. You have got a broken town."), (416.15, 418.31, "It's not your mistake sound."),
           (418.75, 426.28, "Just you."),
           (426.28, 432.55, "仕事だ、少佐。南新浜4区、スイセンと合流しろ。")]
OPENING_WORDS = [["Just", 418.75, 419.089], ["you.", 419.15, 426.28]]
OPENING_TR = [Cue(325_325, 327_244, "Just like you did."), Cue(421_964, 423_841, "APRIL 10, 2029"),
              Cue(428_720, 432_891, 'Major. We got a job. Meet up with "Suisen"\nin South Niihama Ward 4.')]


class SongTest(unittest.TestCase):
    """Songs are not dialogue: what the subtitles mark as sung, and what the translation leaves untranslated."""

    # The rest of a film: lines the translation has a line for
    # The rest of a film: lines the translation has a line for, said as fast as the episode's (5.4 letters a second;
    # the episode's translated lines are said at 5.5, by their words)
    REST = [(1000.0 + 3 * k, 1002.24 + 3 * k, "気づかれた。トグサ、緊急脱出。") for k in range(60)]
    REST_TR = [Cue(int(a * 1000), int(b * 1000), "They're onto us!\nTogusa, emergency evac!") for a, b, _ in REST]

    def found(self, lines, cues, rows=OPENING_WORDS, rest=True):
        lines, cues = ([*lines, *self.REST], [*cues, *self.REST_TR]) if rest and cues else (lines, cues)
        return transcribe.untranslated_songs([list(l) for l in lines], words(rows), cues)

    def test_a_long_stretch_no_line_of_the_translation_overlaps_is_a_song(self):
        self.assertEqual(self.found(OPENING, OPENING_TR), [(1, 17)])  # not the dialogue either side

    def test_a_lyrics_last_word_stretched_over_a_sign_is_still_the_song(self):
        """"Just you." ends 7.1 s after "you." starts, over the sign's 7:01.96-7:03.84: left in, it was the run's
        one line over MAX_CUE_S once the song was out."""
        self.assertGreater(OPENING[16][1] - OPENING[16][0], transcribe.MAX_CUE_S)
        self.assertEqual(self.found(OPENING, OPENING_TR, rows=[]), [(1, 16)])  # measured to its end: under the sign

    def test_a_few_untranslated_lines_are_not_a_song(self):
        """A yelp the English subtitles have no line for (0.5 s, two lines), between two lines they translate."""
        lines = [(921.87, 924.11, "気づかれた。トグサ、緊急脱出。"), (926.39, 926.655, "泳い"), (926.655, 926.915, "よ。"),
                 (927.42, 929.42, "通信を攻勢防壁モードに切り替える。")]
        cues = [Cue(921_630, 923_970, "They're onto us!\nTogusa, emergency evac!"),
                Cue(927_340, 929_720, "Switching comms\nover to attack barrier mode!")]
        self.assertEqual(self.found(lines, cues, rows=[]), [])
        self.assertEqual(self.found(OPENING[:5], OPENING_TR), [])  # four lines of it: under SONG_LINES
        short = [OPENING[0], *(l for l in OPENING if 381 < l[0] < 400), OPENING[17]]  # eight lines of it, over 25 s
        self.assertEqual(self.found(short, OPENING_TR), [])

    def test_a_translation_line_between_two_untranslated_lines_ends_the_stretch(self):
        """Nothing was heard of what it translates, but the translation isn't silent there."""
        cues = [*OPENING_TR, Cue(388_820, 389_060, "Hey!")]  # between "踊れた。" and the next lyric: 9 lines, then 7
        self.assertEqual(self.found(OPENING, cues), [(1, 10)])  # the 7 after it are over 37 s: under SONG_S

    def test_without_a_translation_or_with_part_of_one_no_song_is_told(self):
        self.assertEqual(self.found(OPENING, []), [])
        film = [(a + k * 200, b + k * 200, t) for k in range(3) for a, b, t in OPENING]  # 45 of 54 lines untranslated
        forced = [Cue(c.start + k * 200_000, c.end + k * 200_000, c.text) for k in range(3) for c in OPENING_TR]
        with patch("builtins.print"):
            self.assertEqual(self.found(film, forced, rows=[], rest=False), [])

    # Te Karere 2022-03-02 (TVNZ's news in Māori), as transcribed: its opening and the translation's English captions
    # over it, and the bulletin's return from its first ad break, which the captions' timing keeps: no caption is
    # over the next 243.5 s of the anchor and a reporter talking. "Hei rā e te iwi hoki mai anō rā ki Te Karere." is
    # "Well everyone, back again to Te Karere."; "Kei Te Whanganui-a-Tara tonu tā tātou kaikawe kōrero tōrangapū, te
    # Ōkiwa McLean" is "Our political reporter, Te Ōkiwa McLean, is still in Wellington".
    KARERE = [(1.06, 8.02, "Kia ora e te iwi. Haere ake nei i Te Karere. E toru wiki ngā kaiporotēhi e tū ana i waho i te Whare Pāremata."),
              (8.50, 14.62, "Me te aha i hō atu ngā pirihimana maha ki te pana i a rātou i te ata nei. Nā tērā te tiro,"),
              (15.08, 18.62, "kua tū te puehu i a ia nei. Nā, ko te marae i te Hika"),
              (18.62, 23.35, "He rua o te ika e whakarato ana i te hauora niho mō te kore utu"),
              (23.35, 24.85, "Me tā tātou"),
              (25.05, 31.53, "tūtaki atu ki tēnei whetū maiangi o te kapa mamaku ara ki a Rene Holmes o Ngāti Porou."),
              (31.93, 33.80, "He uri nō Ngāti Porou, nō Te Tairāwhiti."),
              (33.80, 40.55, "I Rawhiti e tākaro ana mā te kapa o Te Wai Pounamu mā te kapa Matatū i te whakataetae au piki")]
    KARERE_TR = [Cue(1000, 4640, "Coming up on Te Karere..."), Cue(4640, 8200, "A major police operation\noutside Parliament"),
                 Cue(8200, 12880, "leads to clashes with protesters\nwho have been camped there"),
                 Cue(12880, 14920, "for more than three weeks."), Cue(14920, 18240, "You can see the action\nerupting behind me."),
                 Cue(19000, 20800, "And we head to a Far North marae"),
                 Cue(20800, 24840, "where the iwi have made available\nfree dental care to their people."),
                 Cue(24840, 31960, "Plus we meet rising star\nand new Black Fern Renee Holmes"),
                 Cue(31960, 33800, "of Ngāti Porou"),
                 Cue(33800, 41800, "ahead of her new challenge\nin Super Rugby Aupiki with Matatū.")]
    BACK = [(793.34, 798.82, "Hei rā e te iwi hoki mai anō rā ki Te Karere. Otirā he maha ngā kaupapa hei whakapāho atu mā mātou"),
            (799.04, 804.28, "Kei a koutou i tēnei rā, engari aro nui ana ki te upoko o te ika me te kārangirangitanga,"),
            (804.36, 809.26, "te hōkeketanga kua hua ake i reira i te tae ake o ngā pirihimana maha"),
            (809.62, 813.18, "ki te whakaneke neke i te hunga porotū waho o te Whare Paremata."),
            (813.24, 814.36, "Ko te nuinga o ngā"),
            (814.81, 820.97, "Teneti o ngā puruku mēke kua turakina i ināianei i te tahuahi ētahi o ngā kaiporotū,"),
            (821.07, 823.79, "engari kei te tīnei haere te ratonga patu"),
            (824.48, 828.64, "I ngā ahi i tēnei wā nei i mumura ake nei waho atu i te Whare Pāremata."),
            (829.00, 834.04, "Kei Te Whanganui-a-Tara tonu tā tātou kaikawe kōrero tōrangapū, te Ōkiwa McLean"),
            (834.39, 840.15, "Mai rā anō i te timatanga o tēnei take, ā, moho anō nei, kua āta rangahau ia,"),
            (840.25, 842.55, "kua āta whawhai ia i ngā kōrero katoa.")]

    def karere(self):
        """The opening and its captions six times over (the rest of the bulletin), then the return from the break."""
        lines = [(a + 60 * k, b + 60 * k, t) for k in range(6) for a, b, t in self.KARERE]
        cues = [Cue(c.start + 60_000 * k, c.end + 60_000 * k, c.raw) for k in range(6) for c in self.KARERE_TR]
        return [*lines, *self.BACK], cues

    def test_dialogue_said_as_fast_as_the_films_is_no_song_however_long_the_translations_gap(self):
        lines, cues = self.karere()
        with patch("builtins.print"):
            self.assertEqual(self.found(lines, cues, rows=[], rest=False), [])

    def test_dialogue_left_in_says_why(self):
        lines, cues = self.karere()
        with tempfile.TemporaryDirectory() as temp:
            with trace.recording(Path(temp)), patch("builtins.print") as printed:
                transcribe.untranslated_songs([list(l) for l in lines], [], cues)
            notes = [json.loads(l) for l in (Path(temp) / "trace.jsonl").read_text().splitlines()]
        [note] = [n for n in notes if n["kind"] == "transcribe.unsung"]
        self.assertEqual((note["t0"], note["t1"], note["text"]), (793340, 842550, self.BACK[0][2]))
        self.assertEqual(note["limits"], {"share": transcribe.SONG_RATE})
        self.assertGreater(note["measured"]["share"], 0.85)
        self.assertIn("11 lines over 49 s", note["why"])
        self.assertTrue(any("13:13.3-14:02.5: 11 lines no line of the translation overlaps, kept: said" in c.args[0]
                            for c in printed.call_args_list))

    def test_a_song_is_said_slower_than_the_films_dialogue(self):
        """The opening's lyrics, 2.9 letters a second over their span, half the episode's dialogue."""
        self.assertEqual(self.found(OPENING, OPENING_TR), [(1, 17)])
        with patch.object(transcribe, "SONG_RATE", 0.5):
            self.assertEqual(self.found(OPENING, OPENING_TR), [])

    def test_the_songs_lines_are_left_out_and_noted_as_a_song(self):
        from learnsubs import trace
        res = {"segments": [{"start": a, "end": b, "text": t} for a, b, t in [*OPENING, *self.REST]],
               "words": words(OPENING_WORDS), "sound": [{"start": 300.0, "end": 1200.0}], "subtitle_support": []}
        lang = SimpleNamespace(hallucinations=langs.get("ja").hallucinations, tokenize=langs.get("ja").tokenize, joiner="")
        with tempfile.TemporaryDirectory() as temp:
            with trace.recording(Path(temp)), patch("builtins.print"):
                lines = transcribe.transcript_lines(res, lang, [*OPENING_TR, *self.REST_TR])
            notes = [json.loads(l) for l in (Path(temp) / "trace.jsonl").read_text().splitlines()]
        self.assertEqual(lines, [OPENING[0], OPENING[17], *self.REST])
        self.assertLessEqual(max(b - a for a, b, _ in lines), transcribe.MAX_CUE_S)
        dropped = [n for n in notes if n["kind"] == "transcribe.dropped"]
        # The sign under the last lyric is no line of dialogue, so the cut between the two that are falls in the
        # middle of the song (6:17.98), at a sentence's end in the lyric there: 17 lines of it for 16.
        lyrics = [t for _, _, t in OPENING[1:17]]
        self.assertEqual([n["text"] for n in dropped], [*lyrics[:4], "全部全部覚えてるわ。", "時にうんざりするほどに。", *lyrics[5:]])
        self.assertEqual({n["why"] for n in dropped},  # with no film length to tell a closing song by, as before
                         {"song: one of 17 lines over 85 s that no line of the translation overlaps, the film's length "
                          "not known"})
        self.assertEqual([n["songs"] for n in notes if n["kind"] == "transcribe.untranslated"], [[[341690, 426280]]])

    SDH = ("1\n00:05:28,954 --> 00:05:29,955\n（荒巻）うん？\n\n2\n00:05:31,415 --> 00:05:36,420\n♪～\n\n"
           "3\n00:06:55,958 --> 00:07:00,963\n～♪\n\n4\n00:07:08,637 --> 00:07:10,138\n（荒巻）仕事だ 少佐\n\n"
           "5\n00:10:00,000 --> 00:10:04,000\n♪ When did your sweet turn sour? ♪\n\n"
           "6\n00:10:06,000 --> 00:10:09,000\n<i>♪ You used to be so green ♪</i>\n\n"
           "7\n00:12:00,000 --> 00:12:02,000\n- ♪ La la la ♪\n- What is that noise?\n\n"
           "8\n00:15:00,000 --> 00:15:03,000\n[♪ tense music ♪]\n\n9\n00:20:00,000 --> 00:20:05,000\n♪～\n\n"
           "10\n00:40:00,000 --> 00:40:05,000\n～♪\n")

    def test_the_songs_a_subtitle_file_marks_with_notes(self):
        """The episode's Japanese SDH lines around its opening ("♪～" to "～♪", with no lyrics), lyric lines as an
        English track writes them, a line that is half dialogue, a music cue, and an opening mark with no closing
        one within MAX_SONG_S."""
        with tempfile.TemporaryDirectory() as temp:
            path = Path(temp) / "tr.subs"
            path.write_text(self.SDH, encoding="utf-8")
            self.assertEqual(transcribe.marked_songs(path),
                             [[331_415, 420_963], [600_000, 609_000], [900_000, 903_000], [1_200_000, 1_205_000],
                              [2_400_000, 2_405_000]])
            self.assertEqual(path.read_text(encoding="utf-8"), self.SDH)

    def test_a_line_marked_as_sung(self):
        for text in ("♪～", "～♪", "♪ La la ♪", "♫ La la", "[♪ tense music ♪]", "♪ one ♪\\N♪ two ♪", "♪"):
            self.assertTrue(transcribe.sung(text), text)
        for text in ("- ♪ La la la ♪\n- What is that noise?", "La la la", "", "少佐。"):
            self.assertFalse(transcribe.sung(text), text)

    def test_a_translation_line_marked_as_sung_is_no_dialogue_hint(self):
        """Its span is among the songs (marked_songs), so what is heard there is neither sent nor kept for it."""
        import re
        with tempfile.TemporaryDirectory() as temp:
            d = Path(temp)
            (d / "tr.srt").write_text("1\n00:00:01,000 --> 00:00:02,000\nThank you.\n\n"
                                      "2\n00:00:04,000 --> 00:00:05,000\n♪ La la la ♪\n")
            result = {"segments": [], "words": [], "sound": [], "subtitle_support": [], "cost": 0}
            lang = SimpleNamespace(hallucinations=re.compile("never-match"), tokenize=lambda text: [])
            with patch.object(transcribe, "transcribe_section", return_value=result) as section, patch("builtins.print"):
                transcribe.transcript_srt(d, lang, songs=[[4000, 5000]])
            self.assertEqual([(c.start, c.end) for c in section.call_args.args[2]], [(1000, 2000)])
            self.assertEqual(section.call_args.kwargs["songs"], [(4.0, 5.0)])


class SongKeptTest(unittest.TestCase):
    """A song is left out only when it closes the film (transcribe.judged_songs, CLOSING_S): the owner's decision of
    2026-11-28. Elsewhere it is kept, with no test of how well it was heard."""

    REST, REST_TR = SongTest.REST, SongTest.REST_TR
    LENGTH = 1471.0  # Ghost in the Shell S01E01, 24:31

    def run_lines(self, lines, cues, **kw):
        res = {"segments": [{"start": a, "end": b, "text": t} for a, b, t in lines],
               "words": words(OPENING_WORDS), "sound": [{"start": 0.0, "end": 9000.0}], "subtitle_support": []}
        with tempfile.TemporaryDirectory() as temp:
            with trace.recording(Path(temp)), patch("builtins.print"):
                kept = transcribe.transcript_lines(res, langs.get("ja"), cues, **kw)
            notes = [json.loads(l) for l in (Path(temp) / "trace.jsonl").read_text().splitlines()]
        return (kept, [n for n in notes if n["kind"] == "transcribe.dropped"],
                [n for n in notes if n["kind"] == "transcribe.song"])

    def test_an_opening_after_a_cold_open_is_kept(self):
        """Ghost in the Shell S01E01's opening (5:41-7:06), 17 minutes before the episode ends."""
        kept, dropped, [song] = self.run_lines([*OPENING, *self.REST], [*OPENING_TR, *self.REST_TR],
                                               length=self.LENGTH)
        self.assertEqual([l for l in kept if l not in self.REST][:2], [OPENING[0], OPENING[1]])
        self.assertIn((369.35, 374.6, "月のその景色、あなたの声、その手のぬくもり。"), kept)  # "that scene of the moon..."
        self.assertEqual([d for d in dropped if d["why"].startswith("song")], [])
        self.assertTrue(song["kept"])
        self.assertEqual((song["t0"], song["t1"], song["limits"]), (341690, 426280, {"closing_s": transcribe.CLOSING_S}))
        self.assertEqual(song["measured"]["before_end_s"], round(self.LENGTH - 420.15, 1))
        self.assertEqual(song["why"], "kept: 17 lines over 85 s that no line of the translation overlaps, a song said "
                                      "until 1051 s before the film's end (over 60)")

    def test_the_closing_song_is_left_out(self):
        """The same lines as the film's last, said until 37 s before its end, as Ghost in the Shell's ending is; a
        minute and a half before it, they are kept."""
        before = [(a - 1000, b - 1000, t) for a, b, t in self.REST]  # the rest of the film, before it
        cues = [Cue(c.start - 1_000_000, c.end - 1_000_000, c.text) for c in self.REST_TR] + OPENING_TR[:2]
        kept, dropped, [song] = self.run_lines([*before, *OPENING[:17]], cues, length=420.15 + 37)
        self.assertEqual(kept, [*before, OPENING[0]])
        self.assertFalse(song["kept"])
        self.assertEqual(song["measured"]["before_end_s"], 37.0)
        self.assertIn("the film's closing song, said until 37 s before its end (within 60)", dropped[0]["why"])
        kept, _, [song] = self.run_lines([*before, *OPENING[:17]], cues, length=420.15 + 90)
        self.assertTrue(song["kept"])
        # and without the film's length, every song goes, as before
        kept, dropped, [song] = self.run_lines([*before, *OPENING[:17]], cues)
        self.assertFalse(song["kept"])
        self.assertIn("the film's length not known", dropped[0]["why"])

    # Alice and Steve S01E01's last minute, as transcribed: Alice's "And..." under her SDH's "Oh, that's really funny.
    # Um…", then the closing song (its Chinese translation has no line over either), the film ending at 28:14.4.
    ALICE = [(1633.73, 1637.47, "That's pretty funny."), (1639.69, 1640.37, "And..."), (1653.55, 1655.51, "Sunshine."),
             (1656.43, 1658.73, "That's what our love is made of."),
             (1658.73, 1665.05, "So precious and bright, how wonderful is our love."),
             (1666.89, 1669.49, "Cherries and roses,"),
             (1670.33, 1675.25, "that's what our hearts believe in. So sweet and so right."),
             (1675.25, 1678.93, "How wonderful is our love?"),
             (1679.97, 1685.85, "In these dark and angry times, when other loves fall through,"),
             (1687.09, 1693.17, "safe inside each other's arms, our love is bright and new.")]

    def test_a_line_said_well_before_the_song_is_no_part_of_it(self):
        # the film before, translated: a line of its dialogue ("I think we're meant to. Do we have to though?")
        rest = [(a - 1000, b - 1000, "I think we're meant to. Do we have to though?") for a, b, _ in self.REST]
        cues = [Cue(c.start - 1_000_000, c.end - 1_000_000, "真的很好笑") for c in self.REST_TR]
        cues.append(Cue(1_636_400, 1_637_900, "真的很好笑"))  # "That's really funny."
        res = {"segments": [{"start": a, "end": b, "text": t} for a, b, t in [*rest, *self.ALICE]], "words": [],
               "sound": [{"start": 0.0, "end": 9000.0}], "subtitle_support": []}
        with tempfile.TemporaryDirectory() as temp:
            with trace.recording(Path(temp)), patch("builtins.print"):
                kept = transcribe.transcript_lines(res, langs.get("en"), cues, length=1694.4)
            notes = [json.loads(l) for l in (Path(temp) / "trace.jsonl").read_text().splitlines()]
        self.assertEqual([l for l in kept if l not in rest], self.ALICE[:2])
        [apart] = [n for n in notes if n["kind"] == "transcribe.apart"]
        self.assertEqual((apart["text"], apart["measured"]), ("And...", {"gap_s": 13.2}))
        [song] = [n for n in notes if n["kind"] == "transcribe.song"]
        self.assertEqual((song["t0"], song["kept"]), (1653550, False))

    def test_the_lines_the_subtitles_mark_as_sung_are_a_song_however_few(self):
        """The opening's first four lines (under SONG_LINES), in the window the Japanese SDH marks with ♪～ and ～♪."""
        lines = [*OPENING[:5], OPENING[17], *self.REST]
        cues = [*OPENING_TR, *self.REST_TR]
        kept, _, songs = self.run_lines(lines, cues, length=self.LENGTH)
        self.assertEqual(songs, [])  # no window: no song, and kept as dialogue the translation skipped
        heard = [(331.415, 420.963)]
        kept, _, [song] = self.run_lines(lines, cues, length=self.LENGTH, heard=heard)
        self.assertTrue(song["kept"])
        self.assertIn(OPENING[1], kept)
        self.assertIn("4 lines over 33 s that no line of the translation overlaps, where the subtitles mark a song",
                      song["why"])
        # the same four lines closing the film: the rest of it before them, the episode ending 30 s after them
        before = [(a - 1000, b - 1000, t) for a, b, t in self.REST]
        cues = [Cue(c.start - 1_000_000, c.end - 1_000_000, c.text) for c in self.REST_TR] + OPENING_TR[:1]
        kept, dropped, [song] = self.run_lines([*before, *OPENING[:5]], cues, length=374.6 + 30, heard=heard)
        self.assertEqual([d["text"] for d in dropped], [t for _, _, t in OPENING[1:5]])

    def test_a_kept_songs_lyric_in_latin_letters_is_no_stray_line(self):
        """"That is you success." is English in a Japanese song: against a translation not in Latin letters (the
        episode's Chinese track, here as we would write it: "就像你一样。" for "Just like you did."), a stray line all
        in Latin letters were it dialogue the translation skipped, with the translation's lines nearer (STRAY_GAP_S
        patched to have them)."""
        lines = [OPENING[0], *OPENING[14:16], OPENING[17], *self.REST]
        chinese = {OPENING_TR[0].text: "就像你一样。", OPENING_TR[2].text: "少佐，有任务了。去南新滨4区与“水仙”会合。",
                   self.REST_TR[0].text: "被发现了！多古沙，紧急撤离！"}
        cues = [Cue(c.start, c.end, chinese[c.text]) for c in [OPENING_TR[0], OPENING_TR[2], *self.REST_TR]]
        with patch.object(transcribe, "STRAY_GAP_S", 120.0):
            kept, dropped, _ = self.run_lines(lines, cues, length=self.LENGTH)
            self.assertNotIn(OPENING[14], kept)
            self.assertEqual({d["why"].split(":")[0] for d in dropped}, {"latin"})
            kept, dropped, [song] = self.run_lines(lines, cues, length=self.LENGTH, heard=[(409.0, 419.0)])
        self.assertTrue(song["kept"])
        self.assertIn(OPENING[14], kept)
        self.assertEqual(dropped, [])

    def test_only_the_closing_windows_the_subtitles_mark_are_left_untranscribed(self):
        """A window that ends a minute or more before the audio does is transcribed, and its lines judged."""
        import re
        import soundfile as sf
        with tempfile.TemporaryDirectory() as temp:
            d = Path(temp)
            sf.write(d / "src_full.wav", np.zeros(16000 * 70, dtype="int16"), 16000)  # 70 s
            (d / "tr.srt").write_text("1\n00:00:01,000 --> 00:00:02,000\nThank you.\n")
            result = {"segments": [], "words": [], "sound": [], "subtitle_support": [], "cost": 0}
            lang = SimpleNamespace(hallucinations=re.compile("never-match"), tokenize=lambda text: [])
            with (patch.object(transcribe, "transcribe_section", return_value=result) as section,
                  patch.object(transcribe, "transcript_lines", return_value=[]) as made, patch("builtins.print"),
                  trace.recording(d)):
                transcribe.transcript_srt(d, lang, songs=[[4000, 5000], [30_000, 50_000]])
            notes = [json.loads(l) for l in (d / "trace.jsonl").read_text().splitlines()]
        self.assertEqual(section.call_args.kwargs["songs"], [(30.0, 50.0)])
        self.assertEqual(made.call_args.kwargs["heard"], [(4.0, 5.0)])
        self.assertEqual(made.call_args.kwargs["length"], 70.0)
        [note] = [n for n in notes if n["kind"] == "transcribe.song_windows"]
        self.assertEqual((note["closing"], note["heard"]), ([[30000, 50000]], [[4000, 5000]]))


class CappedWordTest(unittest.TestCase):
    """A transcriber's word stretched over music or a pause ends where its letters could have been said
    (transcribe.capped_words): Ghost in the Shell S01E01's "you." ran 7.13 s into the opening's music."""

    def test_a_stretched_word_ends_sooner_and_is_noted(self):
        rows = [*OPENING_WORDS, ["Goodbye.", 1330.81, 1332.77], ["Tomorrow.", 105.88, 115.08]]  # Alice and Steve S01E01
        res = {"segments": [{"start": 0.0, "end": 2000.0, "text": "x"}], "words": words(rows)}
        with tempfile.TemporaryDirectory() as temp:
            with trace.recording(Path(temp)), patch("builtins.print"):
                out = transcribe.filter_silence(res, [{"start": 0.0, "end": 2000.0}])
            notes = [json.loads(l) for l in (Path(temp) / "trace.jsonl").read_text().splitlines()]
        self.assertEqual([(w["word"], w["start"], w["end"]) for w in out["words"]],
                         [("Just", 418.75, 419.089), ("you.", 419.15, 420.75), ("Goodbye.", 1330.81, 1332.77),
                          ("Tomorrow.", 105.88, 108.98)])
        self.assertEqual(out["raw_words"], words(rows))  # the transcriber's own, as it gave them
        [note] = [n for n in notes if n["kind"] == "transcribe.capped"]
        self.assertEqual([(c["word"], c["was_s"], c["now_s"]) for c in note["words"]],
                         [("you.", 7.13, 1.6), ("Tomorrow.", 9.2, 3.1)])


class StrayLineTest(unittest.TestCase):
    """A transcript line that no line of the translation overlaps, inside translated dialogue, is left out when it is
    sounds alone or, in a language not written in Latin letters, all in them: Another World's transcript writes 嗯
    "mm" and 啊 "ah" alone where nobody would subtitle a line, and "Yes." and "I'm not afraid to die." where nothing
    of the kind is said."""

    # The rest of a film: a line every 20 s that the translation has a line for, around the lines tried
    REST = [(20.0 * k + 5, 20.0 * k + 7, "我哋走啦。") for k in range(60)]  # "Let's go."
    REST_TR = [Cue(int(a * 1000), int(b * 1000), "我們走吧。") for a, b, _ in REST]

    def lines(self, lines, cues, code="yue", rest=True, rest_tr=None):
        """What transcript_lines keeps of `lines` (start, end s, text: one segment each) with the translation's `cues`
        (and the rest of the film, translated by `rest_tr` or REST_TR, where `rest`), and its trace's
        transcribe.dropped notes and printing."""
        rest_tr = self.REST_TR if rest_tr is None else rest_tr
        lines, cues = (sorted([*lines, *self.REST]), [*cues, *rest_tr]) if rest else (lines, cues)
        res = {"segments": [{"start": a, "end": b, "text": t} for a, b, t in lines], "words": [],
               "sound": [{"start": 0.0, "end": 9000.0}], "subtitle_support": []}
        with tempfile.TemporaryDirectory() as temp:
            with trace.recording(Path(temp)), patch("builtins.print") as printed:
                kept = transcribe.transcript_lines(res, langs.get(code), cues)
            notes = [json.loads(l) for l in (Path(temp) / "trace.jsonl").read_text().splitlines()]
        kept = [l for l in kept if l not in self.REST]
        return kept, [n for n in notes if n["kind"] == "transcribe.dropped"], [c.args[0] for c in printed.call_args_list]

    def test_sounds_alone_with_no_translation_line_over_them_are_left_out(self):
        kept, dropped, printed = self.lines([(10.0, 10.5, "嗯。"), (20.0, 20.5, "啊！啊！"), (30.0, 31.0, "哦，啊，啊。")],
                                            [Cue(19_800, 21_000, "啊！")])
        self.assertEqual(kept, [(20.0, 20.5, "啊！啊！")])  # a line of the translation over it: kept
        self.assertEqual([(n["t0"], n["t1"], n["text"], n["why"]) for n in dropped],
                         [(10000, 10500, "嗯。", "cry: sounds alone that no line of the translation overlaps"),
                          (30000, 31000, "哦，啊，啊。", "cry: sounds alone that no line of the translation overlaps")])
        self.assertIn("  2 lines no line of the translation overlaps, left out: 2 of sounds alone, 0 all in Latin "
                      "letters", printed)

    def test_a_line_all_in_latin_letters_with_no_translation_line_over_it_is_left_out(self):
        kept, dropped, _ = self.lines([(30.0, 31.0, "Yes."), (40.0, 41.0, "Okay."), (50.0, 52.0, "I'm not afraid to die.")],
                                      [Cue(40_500, 41_500, "好。")])
        self.assertEqual(kept, [(40.0, 41.0, "Okay.")])
        self.assertEqual([(n["text"], n["why"]) for n in dropped],
                         [(t, "latin: all in Latin letters, in a language not written in them, that no line of the "
                              "translation overlaps") for t in ("Yes.", "I'm not afraid to die.")])

    def test_a_translation_in_latin_letters_keeps_the_lines_in_them(self):
        """English subtitles leave English said in the film without a line ("Sorry.", "Thank you.", "Bye bye." in a
        Hong Kong film): with them, a line all in Latin letters says nothing of being invented."""
        english = [Cue(c.start, c.end, "Let's go.") for c in self.REST_TR]
        lines = [(30.0, 31.0, "Yes."), (50.0, 52.0, "Sorry."), (10.0, 10.5, "嗯。")]
        kept, dropped, _ = self.lines(lines, [], rest_tr=english)
        self.assertEqual(kept, [(30.0, 31.0, "Yes."), (50.0, 52.0, "Sorry.")])
        self.assertEqual([n["text"] for n in dropped], ["嗯。"])  # sounds alone go whatever the translation's letters

    def stray(self, line, cues, words=()):
        """Whether stray_lines leaves out `line` ([start, end, text] s) with the translation's `cues` and the
        transcript's `words` ([word, start, end])."""
        return bool(transcribe.stray_lines([[*line, "segment"]], [{"word": w, "start": a, "end": b} for w, a, b in words],
                                           cues, langs.get("yue")))

    def test_a_translation_line_over_it_by_a_few_ms_keeps_it_and_one_touching_its_edge_does_not(self):
        before, after = Cue(5_000, 7_000, "我們走吧。"), Cue(15_000, 17_000, "我們走吧。")
        self.assertTrue(self.stray([10.0, 10.5, "嗯。"], [before, Cue(9_000, 10_000, "嗯。"), after]))  # ends at its start
        self.assertTrue(self.stray([10.0, 10.5, "嗯。"], [before, Cue(10_500, 11_000, "嗯。"), after]))  # starts at its end
        self.assertFalse(self.stray([10.0, 10.5, "嗯。"], [before, Cue(9_000, 10_005, "嗯。"), after]))
        self.assertFalse(self.stray([10.0, 10.5, "嗯。"], [before, Cue(10_495, 11_000, "嗯。"), after]))

    def test_a_line_ends_by_its_last_word(self):
        """A 6 s segment whose one word starts at 103.6 s is said to 104.6 s (WORD_S): a translation line from 104.7 s
        is the next one's, not its."""
        words, before = [("嗯。", 103.6, 103.62)], Cue(90_000, 95_000, "我們走吧。")
        self.assertTrue(self.stray([100.0, 106.15, "嗯。"], [before, Cue(104_700, 106_000, "我們走吧。")], words))
        self.assertFalse(self.stray([100.0, 106.15, "嗯。"], [before, Cue(104_500, 106_000, "我們走吧。")], words))
        self.assertFalse(self.stray([100.0, 106.15, "嗯。"], [before, Cue(104_500, 106_000, "我們走吧。")]))  # by its end

    def test_far_from_any_translation_line_it_is_kept(self):
        """Only inside translated dialogue: from the end of the translation's line before it to the start of the one
        after is STRAY_GAP_S at most, wherever in that gap it is."""
        gap = transcribe.STRAY_GAP_S
        go = lambda a, b: Cue(round(a * 1000), round(b * 1000), "我們走吧。")
        for at in (8.0, 7.0 + gap / 2, 6.5 + gap):  # just after one, in the middle, just before the next
            self.assertTrue(self.stray([at, at + 0.5, "嗯。"], [go(5, 7), go(7 + gap, 9 + gap)]), at)
            self.assertFalse(self.stray([at, at + 0.5, "嗯。"], [go(5, 7), go(7.001 + gap, 9 + gap)]), at)
            self.assertFalse(self.stray([at, at + 0.5, "嗯。"], [go(5, 6.999), go(7 + gap, 9 + gap)]), at)
        self.assertFalse(self.stray([10.0, 10.5, "嗯。"], [go(20, 22)]))  # nothing before: the film's opening
        self.assertFalse(self.stray([10.0, 10.5, "嗯。"], [go(5, 7)]))  # nothing after: its end

    def test_a_part_the_translation_leaves_untranslated_or_a_forced_track_is_outside_its_dialogue(self):
        """By the window alone (stray_lines): a stretch of 393 s the translation skips mid-film, and a forced track's
        lines 400 s apart, with dialogue every 4 s."""
        yue, eat = langs.get("yue"), "你食咗飯未呀？"  # "Have you eaten?"
        line = lambda a, t: [a, a + 1, t, "segment"]
        said = [line(1000.0 + 3 * k, "我哋走啦。") for k in range(60)]
        half = [line(1182.0 + 8 * k, t) for k, t in enumerate(["OK.", "Sorry.", "Thank you.", "嗯。", *[eat] * 46])]
        back = [line(1590.0 + 3 * k, "我哋走啦。") for k in range(60)]
        cues = [Cue(round(a * 1000), round(b * 1000), "我們走吧。") for a, b, *_ in [*said, *back]]
        self.assertEqual(transcribe.stray_lines([*said, *half, *back], [], cues, yue), [])
        film = [line(4.0 * k, "Sorry." if k % 25 == 7 else "嗯。" if k % 10 == 3 else eat) for k in range(300)]
        forced = [Cue(400_000 * k + 100, 400_000 * k + 2000, "出發！") for k in range(1, 3)]  # "Off we go!"
        self.assertEqual(transcribe.stray_lines(film, [], forced, yue), [])

    def test_a_translation_that_is_not_a_whole_one_leaves_nothing_out(self):
        """A one-line track every 60 or 90 s over dialogue every 4 s for 20 minutes: the song rule finds it no whole
        translation, and nothing is left out, though its lines are within the window of each other."""
        eat = "你食咗飯未呀？"  # "Have you eaten?"
        film = [(4.0 * k, 4.0 * k + 1, "嗯。" if k % 10 == 3 else "Sorry." if k % 25 == 7 else eat) for k in range(300)]
        for every in (60, 90):
            track = [Cue(every * 1000 * k + 100, every * 1000 * k + 2000, "出發！") for k in range(1, 1200 // every)]
            kept, dropped, printed = self.lines(film, track, rest=False)
            self.assertEqual(dropped, [], every)
            self.assertTrue([p for p in printed if "isn't a whole one" in p], every)

    def test_a_sound_with_words_or_a_call_is_kept(self):
        lines = [(50.0, 51.0, "啊，走啊！"), (60.0, 60.5, "喂！"), (70.0, 70.5, "係。"), (80.0, 81.0, "OK，走啦。"),
                 (90.0, 90.5, "哎！"), (100.0, 100.5, "嘿，嘿。"), (110.0, 110.5, "啊？"), (120.0, 120.5, "咦？")]
        # "ah, go!", "hey!", "yes.", "OK, let's go.", "hey!", "hey, hey.", "what?", "eh?"
        kept, dropped, printed = self.lines(lines, [])
        self.assertEqual((kept, dropped), (lines, []))
        self.assertFalse([p for p in printed if "left out:" in p])

    def test_a_sound_joined_to_the_line_it_opens_stays_with_it(self):
        """The chunks cut 嗯 "mm" off what it opens (join_fragments): the joined line is not sounds alone."""
        kept, dropped, _ = self.lines([(70.0, 70.3, "嗯"), (70.3, 71.5, "走啊！")], [])
        self.assertEqual((kept, dropped), ([(70.0, 71.5, "嗯走啊！")], []))

    def test_a_language_written_in_latin_letters_keeps_them(self):
        lines = [(30.0, 31.0, "Sí."), (40.0, 41.0, "OK.")]
        self.assertEqual(self.lines(lines, [], code="es")[:2], (lines, []))

    def test_mandarin_sounds_alone_are_left_out_too(self):
        kept, dropped, _ = self.lines([(10.0, 10.5, "哎呦。"), (20.0, 20.5, "哈哈。"), (30.0, 30.5, "喂。")], [], code="zh")
        self.assertEqual(kept, [(30.0, 30.5, "喂。")])  # "aiyo.", "haha.", "hey."
        self.assertEqual([n["text"] for n in dropped], ["哎呦。", "哈哈。"])

    def test_without_a_translation_or_with_part_of_one_nothing_is_left_out(self):
        lines = [(10.0, 10.5, "嗯。"), (30.0, 31.0, "Yes.")]
        self.assertEqual(self.lines(lines, [], rest=False)[:2], (lines, []))
        # Translated dialogue, then 50 lines 8 s apart the translation has no line for: too long a stretch for a song,
        # and too far from any line of it to say that it leaves them out
        rest = [(1000.0 + 3 * k, 1002.0 + 3 * k, "我哋走啦。") for k in range(60)]
        half = [(2000.0 + 8 * k, 2001.0 + 8 * k, t) for k, t in enumerate(["OK.", "Sorry.", "Thank you.", "嗯。",
                                                                         *["你食咗飯未呀？"] * 46])]  # "Have you eaten?"
        rest_tr = [Cue(int(a * 1000), int(b * 1000), "我們走吧。") for a, b, _ in rest]
        self.assertEqual(self.lines([*rest, *half], rest_tr, rest=False)[1], [])
        # A forced track's lines, one every 400 s, over dialogue every 4 s
        film = [(4.0 * k, 4.0 * k + 1, "OK." if k % 50 == 7 else "嗯。" if k % 50 == 9 else "你食咗飯未呀？")
                for k in range(300)]
        forced = [Cue(400_000 * k + 100, 400_000 * k + 2000, "出發！") for k in range(3)]  # "Off we go!"
        self.assertEqual(self.lines(film, forced, rest=False)[1], [])

    def test_supplied_subtitles_keep_them(self):
        """A supplied Cantonese file's 嗯 "mm" and "Yes." with no translation line over them: someone wrote them."""
        import contextlib
        import io
        import pysubs2
        from learnsubs import ingest
        srt = lambda cues: "".join(f"{k + 1}\n00:00:{a:02d},000 --> 00:00:{b:02d},000\n{t}\n\n"
                                   for k, (a, b, t) in enumerate(cues))
        with tempfile.TemporaryDirectory() as temp:
            d = Path(temp)
            (d / "native.srt").write_text(srt([(1, 2, "嗯。"), (4, 5, "Yes."), (7, 9, "我哋走啦。")]), encoding="utf-8")
            (d / "tr.srt").write_text(srt([(7, 9, "Let's go.")]), encoding="utf-8")
            with contextlib.redirect_stdout(io.StringIO()):  # pysubs2 writes the file with print
                ingest.as_srt(d / "native.srt", d / "src.srt", lang=langs.get("yue"), other=d / "tr.srt")
            self.assertEqual([e.plaintext for e in pysubs2.load(str(d / "src.srt"))], ["嗯。", "Yes.", "我哋走啦。"])

    def test_sounds_alone_by_language(self):
        yue, zh = langs.get("yue"), langs.get("zh")
        for text in ("嗯。", "啊！啊！", "哦，啊，啊。", "嗯。啊。呃。嗯", "哎哎哎！哈！", "哈哈！哈哈！", "嘿，嘿，啊，啊。", "咦咦。", "哇！",
                     "嘿嘿。", "嘿嘿嘿！", "哎哎哎"):  # laughter, sighs: a call is one to a clause
            self.assertTrue(yue.cry(text), text)
        # "ah, go!", "hey!", "here,", "huh?", "yes.", "OK.", "right.", "not", "what?", "Oh."; calls: "hey!", "eh!"
        for text in ("啊，走啊！", "喂！", "嗱，", "吓？", "係。", "好。", "對。", "唔", "咩？", "Oh.", "", "。",
                     "嘿！", "欸！", "誒？", "哎！", "哎，哎！"):
            self.assertFalse(yue.cry(text), text)
        for text in ("哎呦。", "哈哈哈。", "呃，呃。", "嗯？", "哼。", "喲。", "嘿嘿。", "哎哎哎"):
            self.assertTrue(zh.cry(text), text)
        for text in ("喂。", "好了，走吧。", "不要", "Oh.", "嘿！", "欸？", "诶。", "誒。", "哎！"):  # "hey.", "right, let's go.",
            self.assertFalse(zh.cry(text), text)  # "don't"; calls: "hey!", "eh?", "hey."
        self.assertIsNone(langs.get("ja").cry)


def noted(kind, call):
    """What `call` returns, and the trace's notes of `kind` it made."""
    from learnsubs import trace
    with tempfile.TemporaryDirectory() as temp:
        with trace.recording(Path(temp)), patch("builtins.print"):
            result = call()
        notes = [json.loads(l) for l in (Path(temp) / "trace.jsonl").read_text().splitlines()]
    return result, [n for n in notes if n["kind"] == kind]


# Chainsmoker Cat S01E01 (Japanese), as MAI transcribed it: one segment each, under MAX_CUE_S, that holds a long pause.
KONNA = ({"text": "こんな！ 助け！ にゃー！", "start": 982.022, "end": 989.404},  # "Such! Help! Nyaa!"
         [["こ", 982.022, 982.061], ["ん", 982.062, 982.142], ["な", 982.302, 982.382], ["！", 982.582, 982.662],
          ["助", 986.742, 986.822], ["け", 987.102, 987.141], ["！", 987.142, 987.222], ["に", 988.182, 988.262],
          ["ゃ", 988.302, 988.382], ["ー", 988.542, 988.581], ["！", 988.582, 988.662]])
NYA_SIS = ({"text": "にゃー！ お姉ちゃん、大丈夫？", "start": 1040.79, "end": 1046.23},  # "Nyaa!" / "Sis, are you okay?"
           [["に", 1041.79, 1041.83], ["ゃ", 1041.83, 1041.909], ["ー", 1042.11, 1042.19], ["！", 1042.71, 1042.75],
            ["お", 1045.11, 1045.19], ["姉", 1045.23, 1045.31], ["ち", 1045.389, 1045.428], ["ゃ", 1045.43, 1045.47],
            ["ん", 1045.47, 1045.51], ["、", 1045.51, 1045.59], ["大", 1045.67, 1045.75], ["丈", 1045.87, 1045.95],
            ["夫", 1045.99, 1046.07], ["？", 1046.19, 1046.23]])
FUU = ({"text": "ふう、タバコを吸ってる時は悩みから解放される。そうにゃ。170円で6日を過ごすくらい、大したことないにゃ。",
        "start": 483.878, "end": 497.649},
       [["ふ", 484.478, 484.558], ["う", 484.718, 484.798], ["、", 485.638, 485.718], ["タ", 486.638, 486.717],
        ["バ", 486.758, 486.838], ["コ", 486.878, 486.958], ["を", 486.998, 487.078], ["吸", 487.158, 487.237],
        ["っ", 487.238, 487.318], ["て", 487.318, 487.398], ["る", 487.438, 487.518], ["時", 487.599, 487.678],
        ["は", 487.838, 487.918], ["悩", 488.078, 488.158], ["み", 488.318, 488.398], ["か", 488.478, 488.557],
        ["ら", 488.558, 488.638], ["解", 488.798, 488.878], ["放", 488.998, 489.078], ["さ", 489.238, 489.318],
        ["れ", 489.398, 489.478], ["る", 489.518, 489.599], ["。", 489.758, 489.838], ["そ", 491.038, 491.118],
        ["う", 491.178, 491.278], ["に", 491.358, 491.398], ["ゃ", 491.398, 491.478], ["。170", 491.638, 493.078],
        ["円", 493.198, 493.278], ["で", 493.358, 493.438], ["6", 493.558, 493.638], ["日", 493.718, 493.798],
        ["を", 493.838, 493.918], ["過", 493.998, 494.078], ["ご", 494.118, 494.198], ["す", 494.238, 494.318],
        ["く", 494.398, 494.478], ["ら", 494.478, 494.558], ["い", 494.558, 494.638], ["、", 494.678, 494.758],
        ["大", 495.038, 495.118], ["し", 495.238, 495.318], ["た", 495.318, 495.398], ["こ", 495.438, 495.518],
        ["と", 495.518, 495.599], ["な", 495.758, 495.838], ["い", 495.858, 495.957], ["に", 496.038, 496.078],
        ["ゃ", 496.078, 496.158], ["。", 496.358, 496.438]])
HYAKU = ({"text": "百猫？", "start": 1170.65, "end": 1173.07},  # "A hundred… cats?"
         [["百", 1171.21, 1171.289], ["猫", 1172.73, 1172.81], ["？", 1173.05, 1173.07]])
# Ghost in the Shell S01E01, and Hanamaru Morning Radio E01
AMAKU = ({"text": "そう甘くはないさ。感謝はするなね。", "start": 760.594, "end": 764.45},
         [["そ", 761.034, 761.114], ["う", 761.154, 761.233], ["甘", 761.394, 761.473], ["く", 761.594, 761.674],
          ["は", 761.714, 761.793], ["な", 761.874, 761.954], ["い", 761.954, 762.033], ["さ", 762.114, 762.194],
          ["。", 762.354, 762.434], ["感", 763.114, 763.194], ["謝", 763.314, 763.394], ["は", 763.434, 763.514],
          ["す", 763.594, 763.674], ["る", 763.674, 763.754], ["な", 763.834, 763.914], ["ね", 763.954, 764.034],
          ["。", 764.114, 764.194]])
EE = ({"text": "えー、お仕事を始めたんだね。すごい。", "start": 45.79, "end": 51.825},
      [["え", 46.39, 46.47], ["ー", 46.67, 46.749], ["、", 47.39, 47.469], ["お", 47.91, 47.99], ["仕", 48.15, 48.23],
       ["事", 48.31, 48.39], ["を", 48.63, 48.71], ["始", 48.83, 48.91], ["め", 49.15, 49.23], ["た", 49.31, 49.39],
       ["ん", 49.47, 49.55], ["だ", 49.59, 49.669], ["ね", 49.83, 49.91], ["。", 50.03, 50.11], ["す", 50.39, 50.469],
       ["ご", 50.67, 50.75], ["い", 50.95, 51.049], ["。", 51.27, 51.35]])


class PauseTest(unittest.TestCase):
    """A segment of the transcriber's is cut where the speech stops for a while, whatever its length: the pieces are
    different utterances, often different speakers', and the film's own Japanese subtitles have them as separate
    lines."""

    def cut(self, heard, **kw):
        seg, rows = heard
        whys = []
        lines = transcribe.sentence_cues(seg, words(rows), tokenize=langs.get("ja").tokenize, whys=whys, **kw)
        return [t for _, _, t in lines], whys

    def test_a_sentence_ends_and_the_next_word_comes_a_second_later(self):
        """6.6 s, the run's longest line, with pauses of 4.36 and 1.04 s; and a cat's cry, then her sister 2.9 s on."""
        self.assertEqual(self.cut(KONNA), (["こんな！", "助け！", "にゃー！"], ["segment", "pause", "pause"]))
        self.assertEqual(self.cut(NYA_SIS)[0], ["にゃー！", "お姉ちゃん、大丈夫？"])

    def test_the_pieces_are_timed_by_their_words(self):
        seg, rows = KONNA
        lines = transcribe.sentence_cues(seg, words(rows), tokenize=langs.get("ja").tokenize)
        self.assertEqual([(a, b) for a, b, _ in lines], [(982.022, 982.382), (986.742, 987.141), (988.182, 989.404)])

    def test_a_shorter_pause_between_sentences_is_one_line(self):
        """"I wouldn't get off that easy. I appreciate the thought, though.": 0.92 s between them, one line of the
        Japanese subtitles and of the English."""
        self.assertEqual(self.cut(AMAKU)[0], ["そう甘くはないさ。感謝はするなね。"])
        self.assertLess(763.114 - 762.194, transcribe.PAUSE_S)

    def test_a_longer_pause_cuts_at_a_comma_too(self):
        """A sigh, and 1.84 s later "When I'm smoking, I'm freed from my worries." (a line of its own in the Japanese
        subtitles); 1.44 s after that sentence, "That's right.". "Ehh? You started a job?" has 1.16 s after its
        comma, and is one line."""
        self.assertEqual(self.cut(FUU), (["ふう、", "タバコを吸ってる時は悩みから解放される。",
                                         "そうにゃ。170円で6日を過ごすくらい、大したことないにゃ。"], ["segment", "pause", "pause"]))
        self.assertEqual(self.cut(EE)[0], ["えー、お仕事を始めたんだね。すごい。"])
        self.assertLess(47.91 - 46.749, transcribe.LONG_PAUSE_S)

    def test_a_long_pause_cuts_between_two_words_without_a_mark(self):
        """"A hundred… cats?", 1.44 s between the words: one line (as in the Japanese subtitles). Were it 2 s, two."""
        self.assertEqual(self.cut(HYAKU)[0], ["百猫？"])
        seg, rows = HYAKU
        later = (seg, [rows[0], ["猫", 1173.29, 1173.37], ["？", 1173.38, 1173.40]])
        self.assertEqual(self.cut(({**seg, "end": 1173.4}, later[1]))[0], ["百", "猫？"])
        mid_word = ({"text": "いいことなんかないよ", "start": 0.0, "end": 6.0},
                    [[ch, i * 0.2 + (3.0 if i > 4 else 0), i * 0.2 + 0.2 + (3.0 if i > 4 else 0)]
                     for i, ch in enumerate("いいことなんかないよ")])  # 3 s inside "なんか": not a place to cut
        self.assertEqual(self.cut(mid_word)[0], ["いいことなんかないよ"])

    def test_a_word_stretched_over_music_does_not_hide_the_pause_after_it(self):
        """The transcriber ends a lyric's last word where the music does (OPENING_WORDS): it counts for WORD_S."""
        seg = {"text": "Just you. Major.", "start": 418.75, "end": 427.0}
        rows = [*OPENING_WORDS, ["Major.", 426.5, 426.9]]
        self.assertEqual(self.cut((seg, rows))[0], ["Just you.", "Major."])

    def test_a_line_of_the_translation_that_starts_in_the_pause_is_the_same_cut(self):
        """"Help." comes up in the 4.36 s of silence: one cut, the translation's."""
        self.assertEqual(self.cut(KONNA, cuts=[985.0]), (["こんな！", "助け！", "にゃー！"], ["segment", "translation", "pause"]))

    def test_a_line_of_the_translation_that_starts_near_a_pause_is_a_cut_of_its_own(self):
        """"That's way too many words." … "Nyatto," | "mm." … "The more I put on, the better.": the cut between the
        two lines of the translation falls after the comma, two letters from the second pause, and stays there."""
        heard = ({"text": "文字多すぎるにゃ。にゃっと、うん。たくさんあればよく聞くにゃ。", "start": 680.4, "end": 692.549},
                 [["文", 680.596, 680.675], ["字", 680.755, 680.835], ["多", 680.955, 681.035], ["す", 681.155, 681.236],
                  ["ぎ", 681.236, 681.315], ["る", 681.315, 681.395], ["に", 681.476, 681.514], ["ゃ", 681.515, 681.596],
                  ["。", 681.755, 681.835], ["に", 684.356, 684.395], ["ゃ", 684.395, 684.476], ["っ", 684.635, 684.716],
                  ["と", 685.075, 685.155], ["、", 685.555, 685.635], ["う", 685.995, 686.075], ["ん", 686.115, 686.195],
                  ["。", 686.315, 686.395], ["た", 688.476, 688.555], ["く", 688.596, 688.674], ["さ", 688.716, 688.794],
                  ["ん", 688.795, 688.875], ["あ", 688.955, 689.035], ["れ", 689.115, 689.195], ["ば", 689.195, 689.274],
                  ["よ", 689.435, 689.515], ["く", 689.555, 689.635], ["聞", 689.716, 689.794], ["く", 689.835, 689.915],
                  ["に", 690.075, 690.114], ["ゃ", 690.115, 690.195], ["。", 690.435, 690.515]])
        self.assertEqual(self.cut(heard, cuts=[685.246]), (["文字多すぎるにゃ。", "にゃっと、", "うん。", "たくさんあればよく聞くにゃ。"],
                                                          ["segment", "pause", "translation", "pause"]))

    def test_a_boundary_at_a_pause_says_how_long_the_pause_was_measured_and_which_limit_it_met(self):
        """The trace's transcribe.boundary: `pause`, the seconds of silence the rule measured before the line, what
        the speech had reached ("sentence", "clause" or "word") and the limit that is for; on a translation's cut
        that fell in a pause too, and on no other boundary."""
        ja = langs.get("ja").tokenize

        def boundaries(heard, **kw):
            seg, rows = heard
            lines, notes = noted("transcribe.boundary", lambda: transcribe.sentence_cues(seg, words(rows), tokenize=ja, **kw))
            self.assertEqual(lines, transcribe.sentence_cues(seg, words(rows), tokenize=ja, **kw))  # the same unrecorded
            return [(n["why"], n.get("pause")) for n in notes]

        after_sentence = {"after": "sentence", "limit": transcribe.PAUSE_S}
        self.assertEqual(boundaries(KONNA), [("segment", None), ("pause", {"s": 4.36, **after_sentence}),
                                             ("pause", {"s": 1.041, **after_sentence})])
        self.assertEqual(boundaries(KONNA, cuts=[985.0]), [("segment", None), ("translation", {"s": 4.36, **after_sentence}),
                                                           ("pause", {"s": 1.041, **after_sentence})])
        sigh, sentence = boundaries(FUU)[1:]  # "ふう、" and 1.84 s; then a sentence's end and 1.44 s
        self.assertEqual(sigh, ("pause", {"s": 1.84, "after": "clause", "limit": transcribe.LONG_PAUSE_S}))
        self.assertEqual(sentence, ("pause", {"s": 1.439, **after_sentence}))
        seg, rows = HYAKU  # 2 s between two words, at no mark
        apart = ({**seg, "end": 1173.4}, [rows[0], ["猫", 1173.29, 1173.37], ["？", 1173.38, 1173.40]])
        (_, pause), = boundaries(apart)[1:]
        self.assertEqual((pause["after"], pause["limit"]), ("word", transcribe.LONG_PAUSE_S))
        self.assertGreaterEqual(pause["s"], transcribe.LONG_PAUSE_S)
        self.assertEqual(boundaries(BAKAME, cuts=[154.025]), [("segment", None), ("translation", None)])  # no pause there

    def test_a_piece_cut_off_at_a_pause_is_not_joined_back(self):
        res = {"segments": [FUU[0]], "words": words(FUU[1]), "sound": [{"start": 480.0, "end": 500.0}],
               "subtitle_support": []}
        lines = transcribe.transcript_lines(res, langs.get("ja"))
        self.assertEqual([t for _, _, t in lines][:2], ["ふう、", "タバコを吸ってる時は悩みから解放される。"])
        given = [[986.742, 987.141, "助け", "segment"], [987.141, 989.404, "にゃー！", "pause"]]
        self.assertEqual(transcribe.join_fragments(given), given)


# Ghost in the Shell S01E02
YOSAN = ({"text": "特殊部隊設立の予算が審議会を通過したと言ったろ。あれはダミーだ。実際にはお前の申請額の3倍の規模で、",
          "start": 80.85, "end": 90.34},
         [["特", 81.33, 81.41], ["殊", 81.49, 81.569], ["部", 81.65, 81.729], ["隊", 81.77, 81.849], ["設", 82.05, 82.13],
          ["立", 82.25, 82.329], ["の", 82.41, 82.49], ["予", 82.57, 82.65], ["算", 82.69, 82.769], ["が", 82.93, 83.01],
          ["審", 83.37, 83.45], ["議", 83.53, 83.61], ["会", 83.65, 83.729], ["を", 83.89, 83.97], ["通", 84.05, 84.13],
          ["過", 84.21, 84.29], ["し", 84.33, 84.41], ["た", 84.41, 84.49], ["と", 84.57, 84.65], ["言", 84.69, 84.75],
          ["っ", 84.75, 84.81], ["た", 84.81, 84.89], ["ろ", 84.97, 85.05], ["。", 85.13, 85.21], ["あ", 85.65, 85.73],
          ["れ", 85.77, 85.85], ["は", 85.85, 85.93], ["ダ", 86.09, 86.17], ["ミ", 86.25, 86.33], ["ー", 86.37, 86.45],
          ["だ", 86.53, 86.61], ["。", 86.73, 86.81], ["実", 87.41, 87.49], ["際", 87.57, 87.65], ["に", 87.73, 87.81],
          ["は", 87.81, 87.89], ["お", 88.01, 88.09], ["前", 88.13, 88.21], ["の", 88.29, 88.37], ["申", 88.49, 88.569],
          ["請", 88.65, 88.73], ["額", 88.85, 88.93], ["の", 89.05, 89.13], ["3", 89.21, 89.29], ["倍", 89.41, 89.49],
          ["の", 89.61, 89.69], ["規", 89.77, 89.85], ["模", 89.85, 89.93], ["で", 89.97, 90.05], ["、", 90.09, 90.17]])
GUNJI = ({"text": "第四次非核大戦中に作られた軍事用AIみたいなもんよ。", "start": 871.57, "end": 876.542},
         [["第", 871.57, 871.65], ["四", 871.73, 871.81], ["次", 871.85, 871.93], ["非", 872.05, 872.13],
          ["核", 872.17, 872.25], ["大", 872.41, 872.489], ["戦", 872.57, 872.65], ["中", 872.77, 872.85],
          ["に", 872.97, 873.05], ["作", 873.09, 873.17], ["ら", 873.29, 873.37], ["れ", 873.37, 873.45],
          ["た", 873.49, 873.569], ["軍", 873.73, 873.81], ["事", 873.89, 873.97], ["用", 874.05, 874.13],
          ["AI", 874.37, 874.609], ["み", 875.17, 875.25], ["た", 875.29, 875.35], ["い", 875.35, 875.41],
          ["な", 875.41, 875.49], ["も", 875.53, 875.61], ["ん", 875.65, 875.73], ["よ", 875.77, 875.85],
          ["。", 875.93, 876.01]])


class RunOnTest(unittest.TestCase):
    """A line of the translation doesn't cut a phrase in two while it is being said: translations order a sentence
    their own way, and their lines turn where theirs does."""

    def cut(self, heard, *at):
        seg, rows = heard
        return [t for _, _, t in transcribe.sentence_cues(seg, words(rows), cuts=at, tokenize=langs.get("ja").tokenize)]

    def test_a_cut_at_no_mark_with_the_speech_going_on_is_not_made(self):
        """"You'll remember that I told you the budget to form your unit" / "was passed by the National Council,
        right?": in Japanese "the budget … the council [object]" | "passed, I told you", 0.08 s apart, one line of
        the Japanese subtitles. The next line of the translation starts after the sentence: cut."""
        self.assertEqual(self.cut(YOSAN, 83.9585, 85.6),
                         ["特殊部隊設立の予算が審議会を通過したと言ったろ。", "あれはダミーだ。実際にはお前の申請額の3倍の規模で、"])
        self.assertLess(84.05 - 83.97, transcribe.RUN_ON_S)

    def test_a_cut_at_no_mark_after_a_pause_is_made(self):
        """"A military AI created during non-nuclear WWIV." / "Something like that.", 0.56 s apart: two lines of the
        Japanese subtitles too."""
        self.assertEqual(self.cut(GUNJI, 875.0405), ["第四次非核大戦中に作られた軍事用AI", "みたいなもんよ。"])

    def test_a_cut_at_a_comma_is_made_however_soon_the_speech_goes_on(self):
        self.assertEqual(self.cut(BAKAME, 154.025), ["港湾ごときに囲まれたのか、", "バカめ！"])

    def test_a_cut_that_would_leave_a_line_over_max_cue_s_is_made(self):
        seg, rows = YOSAN
        slow = [[w, 80.85 + (a - 80.85) * 2, 80.85 + (b - 80.85) * 2 - (b - a)] for w, a, b in rows[:24]]
        heard = ({"text": "特殊部隊設立の予算が審議会を通過したと言ったろ。", "start": 80.85, "end": 90.0}, slow)
        self.assertEqual(self.cut(heard, 87.0), ["特殊部隊設立の予算が審議会を", "通過したと言ったろ。"])

    def test_a_cut_not_made_is_noted_with_why(self):
        ja = langs.get("ja").tokenize
        for (seg, rows), at, text, after, why in (
                (YOSAN, 83.9585, "特殊部隊設立の予算が審議会を", "通過したと言ったろ。", "runs on"),
                (ISHIKAWA, 768.10, "石川、", "俺はどうも落ち着かねえ。", "opener")):
            _, notes = noted("transcribe.declined", lambda: transcribe.sentence_cues(
                seg, words(rows), cuts=[at, seg["start"] + 4.75], tokenize=ja))
            [n] = notes
            self.assertEqual((n["text"], n["next"], n["cut"]), (text, after, {"index": 0, "t": transcribe._ms(at)}))
            self.assertTrue(n["why"].startswith(why), n["why"])

    def test_a_cut_not_made_is_noted_with_what_was_measured_and_the_limits_it_was_held_to(self):
        """Beside the `why` text: `measured` and `limits`, by the same names. An opener: its letters and how soon the
        speech goes on, against SNAP and OPENER_GAP_S; a phrase running on: how soon the next word comes and how
        long the two pieces are together, against RUN_ON_S and the longest a line may be."""
        ja = langs.get("ja").tokenize

        def declined(heard, at):
            seg, rows = heard
            cut = lambda: transcribe.sentence_cues(seg, words(rows), cuts=[at, seg["start"] + 4.75], tokenize=ja)
            lines, notes = noted("transcribe.declined", cut)
            self.assertEqual(lines, cut())  # the same unrecorded
            [n] = notes
            return n["measured"], n["limits"]

        measured, limits = declined(YOSAN, 83.9585)  # "... the council [object] | passed, I told you", 0.08 s apart
        self.assertEqual(limits, {"gap_s": transcribe.RUN_ON_S, "together_s": transcribe.MAX_CUE_S})
        self.assertEqual((measured["gap_s"], sorted(measured)), (0.08, ["gap_s", "together_s"]))
        self.assertLess(measured["together_s"], transcribe.MAX_CUE_S)
        measured, limits = declined(ISHIKAWA, 768.10)  # "石川、" (two letters), and 俺 0.92 s after 川 ends
        self.assertEqual((measured, limits), ({"letters": 2, "gap_s": 0.92},
                                              {"letters": transcribe.SNAP, "gap_s": transcribe.OPENER_GAP_S}))


# Chainsmoker Cat S01E01: "I guess if it's just a little messy, I'm willing to overlook it." under a text message
ASOBI = [({"text": "ま、", "start": 657.072, "end": 658.25}, [["ま", 657.472, 657.552], ["、", 657.793, 657.872]]),
         ({"text": "ちょっとくらい汚くても遊びに行ってあげようかな。", "start": 658.25, "end": 661.81},
          [["ち", 658.49, 658.53], ["ょ", 658.53, 658.609], ["っ", 658.61, 658.69], ["と", 658.81, 658.889],
           ["く", 659.01, 659.089], ["ら", 659.09, 659.17], ["い", 659.17, 659.249], ["汚", 659.33, 659.409],
           ["く", 659.61, 659.689], ["て", 659.73, 659.81], ["も", 659.81, 659.89], ["遊", 660.01, 660.09],
           ["び", 660.21, 660.29], ["に", 660.37, 660.45], ["行", 660.45, 660.51], ["っ", 660.51, 660.569],
           ["て", 660.57, 660.65], ["あ", 660.69, 660.77], ["げ", 660.81, 660.89], ["よ", 660.93, 661.01],
           ["う", 661.01, 661.089], ["か", 661.17, 661.25], ["な", 661.29, 661.37], ["。", 661.41, 661.49]])]
ASOBI_TR = [Cue(a, b, text, text) for a, b, text in (
    (657_323, 660_492, "I guess if it's just a little messy,\nI'm willing to overlook it."),
    (660_493, 661_410, "LOOK, LITTLE SIS!"), (663_000, 664_000, "Wow."))]


class OnScreenTest(unittest.TestCase):
    """A line of the translation written all in capitals is text on the screen (a sign, a caption, a message, a
    credit), not something said: the transcript isn't cut at it, and it supports nothing heard."""

    def test_a_line_all_in_capitals_is_on_screen_text(self):
        from learnsubs.text import on_screen
        for text in ("REMAINING FUNDS: 10 YEN", "DO NOT TRY THIS AT HOME", "LOOK, LITTLE SIS!", "THE PREVIOUS DAY",
                     "APRIL 10, 2029", "SEISHIN PRECISION MACHINERY", "ME, THE HOTTIE\nTOGUSA, THE NEWBIE",
                     "ÉCOLE DE GARÇONS", "ВХОД ВОСПРЕЩЁН"):
            self.assertTrue(on_screen(text), text)
        for text in ("OK.", "NO!", "NO! NO! NO!", "I... I...", "A-A...", "HA-3?", "R2-D2!", "TOKYO", "2029", "Look, little sis!",
                     "In 1998, a growable neurochip was invented.", "THE PREVIOUS DAY\n- What did you do?",
                     "FBI agents", "立入禁止 関係者以外", "", "♪"):
            self.assertFalse(on_screen(text), text)

    def test_a_file_written_in_capitals_has_no_such_lines(self):
        from learnsubs.text import on_screen_lines
        film = ["I guess so.", "LOOK, LITTLE SIS!", "Wow.", "What?", "No way."]
        self.assertEqual(on_screen_lines(film), [False, True, False, False, False])
        self.assertEqual(on_screen_lines(["WHERE ARE YOU GOING?", "TO THE STATION.", "Hm.", "WAIT FOR ME!"]), [False] * 4)
        self.assertEqual(on_screen_lines([]), [])

    def test_it_supports_no_speech(self):
        self.assertEqual(transcribe.cue_support(ASOBI_TR), [{"start": 657.323, "end": 660.492}, {"start": 663.0, "end": 664.0}])

    def test_the_transcript_is_not_cut_at_it_and_says_so(self):
        """It cut "go | and visit, maybe" between "to play" and "go"."""
        res = {"segments": [s for s, _ in ASOBI], "words": words([w for _, rows in ASOBI for w in rows]),
               "sound": [{"start": 650.0, "end": 670.0}], "subtitle_support": []}
        lines, notes = noted("transcribe.cuts", lambda: transcribe.transcript_lines(res, langs.get("ja"), ASOBI_TR))
        self.assertEqual([t for _, _, t in lines], ["ま、ちょっとくらい汚くても遊びに行ってあげようかな。"])
        self.assertEqual([c["text"] for c in notes[0]["cuts"]], ["Wow."])
        self.assertEqual(notes[0]["on_screen"], [{"cue": 1, "start": 660_493, "end": 661_410, "text": "LOOK, LITTLE SIS!"}])


# Ghost in the Shell S01E02: "Don't just stand there like a broken-down robot," over a chunk's end
ROBOT = [(1014.207, 1015.75, "壊れたロボットみたいに", "translation"), (1015.75, 1017.75, "ったってねえだよ！作業しろ!", "segment")]
ROBOT_WORDS = [["壊", 1014.207, 1014.286], ["れ", 1014.447, 1014.527], ["た", 1014.527, 1014.607],
               ["ロ", 1014.767, 1014.847], ["ボ", 1014.847, 1014.927], ["ッ", 1014.927, 1015.007],
               ["ト", 1015.007, 1015.087], ["み", 1015.167, 1015.246], ["た", 1015.287, 1015.347],
               ["い", 1015.347, 1015.407], ["に", 1015.407, 1015.487], ["っ", 1015.81, 1015.89],
               ["た", 1015.91, 1015.989], ["っ", 1015.99, 1016.07], ["て", 1016.11, 1016.19], ["ね", 1016.27, 1016.349],
               ["え", 1016.35, 1016.43], ["だ", 1016.43, 1016.509], ["よ", 1016.59, 1016.67], ["！", 1016.67, 1016.749],
               ["作", 1017.07, 1017.15], ["業", 1017.23, 1017.31], ["し", 1017.43, 1017.51], ["ろ", 1017.51, 1017.59],
               ["!", 1017.71, 1017.75]]


class SpokenSpanTest(unittest.TestCase):
    def test_a_fragment_is_as_long_as_its_words_take(self):
        """The piece's segment runs 0.26 s past its last word to the chunk's end: 1.54 s for 1.28 s of speech, and
        the join was missed by 0.04 s. One line in the Japanese subtitles."""
        joined = transcribe.join_fragments([list(l) for l in ROBOT], words=words(ROBOT_WORDS))
        self.assertEqual([l[:3] for l in joined], [[1014.207, 1017.75, "壊れたロボットみたいにったってねえだよ！作業しろ!"]])
        self.assertGreater(ROBOT[0][1] - ROBOT[0][0], transcribe.FRAGMENT_S)
        self.assertEqual(transcribe.join_fragments([list(l) for l in ROBOT]), [list(l) for l in ROBOT])  # by its span

    def test_a_clause_the_transcriber_ended_itself_is_a_line(self):
        """"It's harmless by itself," (1.16 s of speech in 1.57 s, to a chunk's end) / "but once its genome is
        assembled, it springs into action.": a line each in the Japanese subtitles and in the English. An opener
        that ends its segment is still joined ("Well," + "if it's just a little messy…")."""
        given = [[881.182, 882.749, "単体では無害だけど、", "translation"], [882.75, 884.75, "ゲノムが揃うとすぐに動き出す。", "segment"]]
        heard = [["単", 881.182, 881.26], ["ど", 882.26, 882.34], ["ゲ", 882.99, 883.07], ["す", 884.59, 884.67]]
        self.assertEqual(transcribe.join_fragments(given, words=words(heard)), given)
        opener = [[657.072, 658.25, "ま、", "segment"], [658.25, 661.81, "ちょっとくらい汚くても遊びに行ってあげようかな。", "segment"]]
        self.assertEqual(len(transcribe.join_fragments(opener, words=words([["ま", 657.472, 657.552]]))), 1)


# TEDx Sunny Yanai (Hebrew), as MAI transcribed it: sentences over MAX_CUE_S with no comma in them
SHANI = ({"text": "קשה לי כי אחותי שני חירשת ואילמת ומאובחנת עם פיגור שכלי רב-מערכתי ועם אוטיזם.",
          "start": 16.59, "end": 24.909},  # "It's hard for me because my sister Shani is deaf and mute and diagnosed
         [["קשה", 16.59, 16.91], ["לי", 16.99, 17.11], ["כי", 17.63, 17.75],  # with multi-system intellectual
          ["אחותי", 17.91, 18.31], ["שני", 18.67, 18.95], ["חירשת", 19.63, 20.069],  # disability and with autism."
          ["ואילמת", 20.11, 20.71], ["ומאובחנת", 21.11, 21.85], ["עם", 21.91, 21.99], ["פיגור", 22.07, 22.329],
          ["שכלי", 22.39, 22.689], ["רב-מערכתי", 22.75, 23.469], ["ועם", 23.95, 24.23], ["אוטיזם.", 24.31, 24.909]])
SYNDROME = ({"text": "גילינו שבסכרים עם התסמונת יש פגיעה בהתנהגות החברתית שבאה לידי ביטוי בהתנהגות חברתית מוגברת.",
             "start": 370.23, "end": 378.57},  # "We found that in males with the syndrome | there is damage to social
            [["גילינו", 370.23, 370.67], ["שבסכרים", 371.15, 371.87], ["עם", 371.91, 372.01],  # behaviour, expressed
             ["התסמונת", 372.05, 372.689], ["יש", 373.27, 373.39], ["פגיעה", 373.51, 373.809],  # in increased social
             ["בהתנהגות", 373.91, 374.45], ["החברתית", 374.49, 375.13], ["שבאה", 375.55, 375.91],  # behaviour."
             ["לידי", 375.95, 376.229], ["ביטוי", 376.31, 376.63], ["בהתנהגות", 376.71, 377.29],
             ["חברתית", 377.35, 377.789], ["מוגברת.", 377.91, 378.57]])


class OpeningQuoteTest(unittest.TestCase):
    """A line cut where a quotation opens starts with the quote mark, not the line before it ends with one."""

    def test_a_quote_mark_goes_with_the_word_it_opens(self):
        """He Paki Taonga i a Māui E15 (Māori) as Scribe transcribed it, cut where the English captions leave a gap
        (86.02 s) and where the speech stops: "Ka kite i te tōtara tino teitei rawa atu." ("He saw the very tallest
        tōtara.") | '"Kōinei' ("This is") | 'te rākau pai hei tarai waka," tana whakaaro' ("the good tree to carve a
        canoe," he thought). The run had the quote mark at the first line's end."""
        seg = {"text": 'Ka kite i te tōtara tino teitei rawa atu. "Kōinei te rākau pai hei tarai waka," tana whakaaro',
               "start": 79.55, "end": 95.0}
        rows = [["Ka", 81.51, 81.65], ["kite", 81.77, 82.19], ["i", 82.25, 82.29], ["te", 82.37, 82.49],
                ["tōtara", 82.59, 83.17], ["tino", 83.31, 83.75], ["teitei", 83.85, 84.27], ["rawa", 84.31, 84.55],
                ["atu.", 84.57, 84.95], ['"Kōinei', 84.95, 89.81], ["te", 89.89, 90.07], ["rākau", 90.13, 90.57],
                ["pai", 90.71, 90.99], ["hei", 91.47, 91.63], ["tarai", 91.69, 92.15], ['waka,"', 92.19, 92.53],
                ["tana", 93.03, 93.25], ["whakaaro", 93.29, 93.83]]
        lang = langs.get("mi")
        self.assertEqual([t for _, _, t in transcribe.sentence_cues(seg, words(rows), cuts=[86.02, 89.0],
                                                                    tokenize=lang.tokenize, spaced=True)],
                         ["Ka kite i te tōtara tino teitei rawa atu.", '"Kōinei',
                          'te rākau pai hei tarai waka," tana whakaaro'])

    def test_a_guillemet_goes_with_the_word_it_opens(self):
        """TEDx Nyuta Federmesser (Russian), cut where the English's "Mom, are you thirsty?" starts: "Осписи я вполне
        стандартные для себя задавала ей вопросы:" ("In the hospice I asked her the questions standard for me:") |
        "«Мам, ты пить хочешь?»" ("«Mum, do you want a drink?»")."""
        seg = {"text": "Осписи я вполне стандартные для себя задавала ей вопросы: «Мам, ты пить хочешь?»",
               "start": 438.939, "end": 442.95}
        rows = [["Осписи", 438.979, 439.239], ["я", 439.299, 439.319], ["вполне", 439.359, 439.579],
                ["стандартные", 439.659, 440.139], ["для", 440.259, 440.378], ["себя", 440.499, 440.698],
                ["задавала", 440.779, 441.059], ["ей", 441.139, 441.199], ["вопросы:", 441.259, 441.559],
                ["«Мам,", 441.599, 441.758], ["ты", 441.799, 441.879], ["пить", 441.939, 442.099],
                ["хочешь?»", 442.139, 442.558]]
        lang = langs.get("ru")
        self.assertEqual(transcribe.sentence_cues(seg, words(rows), cuts=[441.359], tokenize=lang.tokenize, spaced=True,
                                                  ends_clause=transcribe.clause_ending("ru")),
                         [(438.939, 441.559, "Осписи я вполне стандартные для себя задавала ей вопросы:"),
                          (441.599, 442.95, "«Мам, ты пить хочешь?»")])


class WidestPauseTest(unittest.TestCase):
    """A piece still over MAX_CUE_S when it has no sentence's or clause's mark left to cut at is cut where the speech
    stops longest between two of its words, again in each half that is still too long. Of the 8 such lines in TEDx
    Sunny Yanai (Hebrew), 7 are then cut within 0.07 s of where the Hebrew subtitles start a line."""

    def cut(self, heard, **kw):
        seg, rows = heard
        return transcribe.sentence_cues(seg, words(rows), **kw)

    def test_a_long_sentence_without_commas_is_cut_at_its_widest_pause(self):
        """"We found that in males with the syndrome | there is damage…": 0.58 s before יש ("there is"), where the
        subtitles start a line (373.26)."""
        lines = self.cut(SYNDROME)
        self.assertEqual([t for _, _, t in lines], ["גילינו שבסכרים עם התסמונת",
                                                     "יש פגיעה בהתנהגות החברתית שבאה לידי ביטוי בהתנהגות חברתית מוגברת."])
        self.assertEqual([(a, b) for a, b, _ in lines], [(370.23, 372.689), (373.27, 378.57)])

    def test_the_widest_pause_wins_even_where_the_subtitles_cut_elsewhere(self):
        """"It's hard for me | because my sister Shani…" is where the subtitles cut (a pause of 0.52 s); the widest is
        0.68 s, after "my sister Shani": both halves fit, and that is the one miss of the 8."""
        self.assertEqual([t for _, _, t in self.cut(SHANI)],
                         ["קשה לי כי אחותי שני", "חירשת ואילמת ומאובחנת עם פיגור שכלי רב-מערכתי ועם אוטיזם."])

    def test_each_half_still_too_long_is_cut_again_and_ties_go_toward_the_middle(self):
        names = "alpha bravo charlie delta echo foxtrot golf hotel india juliet".split()
        # 0.5 s a word, back to back but for a 0.3 s pause after "bravo" and after "golf": 5.6 s in all. The tie is
        # broken toward the middle (2.8 s): the pause at 4.1 s, not the one at 1.3 s, which would leave 4.3 s.
        t, rows = 0.0, []
        for w in names:
            rows.append([w, t, t + 0.5])
            t += 0.5 + {"bravo": 0.3, "golf": 0.3}.get(w, 0)
        heard = ({"text": " ".join(names), "start": 0.0, "end": rows[-1][2]}, rows)
        self.assertEqual([t for _, _, t in self.cut(heard, max_s=4.0)],
                         ["alpha bravo charlie delta echo foxtrot golf", "hotel india juliet"])
        self.assertEqual([t for _, _, t in self.cut(heard, max_s=3.0)],  # the first half, 3.8 s, is cut again
                         ["alpha bravo", "charlie delta echo foxtrot golf", "hotel india juliet"])

    def test_a_cut_at_the_widest_pause_is_noted_as_a_pause_with_what_was_measured(self):
        seg, rows = SYNDROME
        _, notes = noted("transcribe.boundary", lambda: transcribe.sentence_cues(seg, words(rows)))
        self.assertEqual([n["why"] for n in notes], ["segment", "pause"])
        self.assertEqual(notes[1]["pause"], {"s": 0.581, "after": "word", "limit": None, "widest_in_s": 8.34})


# TEDx Nyuta Federmesser (Russian), as MAI transcribed it
LAST_MINUTES = ({"text": "Не хочу пить. Это вот её последние минуты жизни. Всё было очевидно очень, она быстро умерла. "
                         "Я говорю: а что тебе холодно, не холодно, больно, не больно? Говорю: ну а что? Ну должны же "
                         "быть какие-то стандартные вещи, о чём люди думают перед смертью. Воды.",
                 "start": 442.95, "end": 456.399},
                [["Не", 443.35, 443.449], ["хочу", 443.51, 443.689], ["пить.", 443.75, 443.929], ["Это", 443.99, 444.109],
                 ["вот", 444.15, 444.25], ["её", 444.31, 444.449], ["последние", 444.55, 444.929],
                 ["минуты", 444.99, 445.25], ["жизни.", 445.35, 445.57], ["Всё", 445.67, 445.789],
                 ["было", 445.83, 445.97], ["очевидно", 446.03, 446.469], ["очень,", 446.55, 446.869],
                 ["она", 446.99, 447.15], ["быстро", 447.23, 447.529], ["умерла.", 447.63, 448.05], ["Я", 449.01, 449.05],
                 ["говорю:", 449.07, 449.249], ["а", 449.27, 449.289], ["что", 449.31, 449.43], ["тебе", 449.47, 449.629],
                 ["холодно,", 449.71, 450.01], ["не", 450.11, 450.169], ["холодно,", 450.19, 450.449],
                 ["больно,", 450.55, 450.769], ["не", 450.83, 450.93], ["больно?", 450.99, 451.289],
                 ["Говорю:", 451.59, 451.769], ["ну", 451.81, 451.89], ["а", 451.95, 451.99], ["что?", 452.07, 452.269],
                 ["Ну", 452.35, 452.449], ["должны", 452.51, 452.709], ["же", 452.75, 452.809], ["быть", 452.85, 452.969],
                 ["какие-то", 453.03, 453.27], ["стандартные", 453.39, 453.85], ["вещи,", 453.95, 454.209],
                 ["о", 454.51, 454.549], ["чём", 454.59, 454.709], ["люди", 454.79, 454.93], ["думают", 454.99, 455.23],
                 ["перед", 455.27, 455.43], ["смертью.", 455.51, 455.769], ["Воды.", 456.19, 456.398]])
HERSELF = ({"text": "Это фантастическое, вот человек может остаться самим собой тогда, когда всё уже сказано.",
            "start": 464.55, "end": 471.856},
           [["Это", 464.79, 464.97], ["фантастическое,", 465.15, 466.07], ["вот", 466.11, 466.269],
            ["человек", 466.67, 467.029], ["может", 467.27, 467.509], ["остаться", 467.67, 468.069],
            ["самим", 468.19, 468.489], ["собой", 468.63, 468.969], ["тогда,", 469.31, 469.63], ["когда", 469.75, 469.929],
            ["всё", 470.07, 470.189], ["уже", 470.31, 470.55], ["сказано.", 471.27, 471.79]])
BATHE = ({"text": "Перед его приходом. Естественно, она искупалась, а это трудно тяжело болеющему человеку искупаться, это "
                  "дело. Он ушёл, а вечером она умерла. Неожиданно для всех.", "start": 855.7075, "end": 869.5495},
         [["Перед", 856.188, 856.367], ["его", 856.428, 856.587], ["приходом.", 856.707, 857.207],
          ["Естественно,", 858.188, 858.707], ["она", 858.747, 858.867], ["искупалась,", 858.947, 859.528],
          ["а", 859.587, 859.648], ["это", 859.688, 859.807], ["трудно", 859.908, 860.126], ["тяжело", 860.227, 860.506],
          ["болеющему", 860.587, 861.028], ["человеку", 861.107, 861.506], ["искупаться,", 861.788, 862.327],
          ["это", 862.428, 862.587], ["дело.", 862.707, 863.047], ["Он", 864.387, 864.507], ["ушёл,", 864.627, 865.067],
          ["а", 865.308, 865.387], ["вечером", 865.467, 865.747], ["она", 865.808, 865.947], ["умерла.", 866.028, 866.486],
          ["Неожиданно", 867.467, 867.987], ["для", 868.067, 868.188], ["всех.", 868.308, 868.707]])


class NextWordMarkTest(unittest.TestCase):
    """In a language written with spaces, a line of the translation that turns one word before the source's mark
    ("these were her last minutes || of life." in Russian) is cut after that word, when the speech runs straight on
    where it fell (MOVE_S): SNAP's three letters reach no further than the word's first letters."""

    def cut(self, heard, *at, spaced=True):
        seg, rows = heard
        return [t for _, _, t in transcribe.sentence_cues(seg, words(rows), cuts=at, spaced=spaced)]

    def test_a_cut_one_word_before_a_sentences_end_moves_to_it(self):
        """"These were her last minutes || of life. | Everything was very obvious": the subtitles cut after "жизни."
        (of life.); the next word followed 0.10 s after the cut."""
        self.assertEqual(self.cut(LAST_MINUTES, 445.429, 448.144)[:2],
                         ["Не хочу пить. Это вот её последние минуты жизни.", "Всё было очевидно очень, она быстро умерла."])
        # Written without spaces (ja, zh), a word is no unit to move by: the cut runs on, and isn't made
        self.assertEqual(self.cut(LAST_MINUTES, 445.429, 448.144, spaced=False)[0],
                         "Не хочу пить. Это вот её последние минуты жизни. Всё было очевидно очень, она быстро умерла.")

    def test_a_cut_where_the_speaker_paused_does_not_move(self):
        """"a person can remain themselves || then, when everything has been said" (0.34 s) and "hard for a seriously
        ill person || to bathe, that's a feat" (0.28 s): the subtitles cut where the speaker paused, not at the comma
        a word on. The cut still runs on (RUN_ON_S), and isn't made."""
        self.assertEqual(self.cut(HERSELF, 468.996), [HERSELF[0]["text"]])
        self.assertEqual(self.cut(BATHE, 857.645, 861.485, 863.663)[1],
                         "Естественно, она искупалась, а это трудно тяжело болеющему человеку искупаться, это дело.")

    def test_a_cut_moved_to_the_next_words_mark_says_so(self):
        seg, rows = LAST_MINUTES
        _, notes = noted("transcribe.boundary", lambda: transcribe.sentence_cues(seg, words(rows), cuts=[445.429],
                                                                                   spaced=True))
        self.assertEqual([(n["why"], n.get("moved")) for n in notes][:2],
                         [("segment", None), ("translation", {"over": "жизни.", "gap_s": 0.1})])


# Sebasi talk, Na Min-ae (Korean), as MAI transcribed it
MEET_A_BOOK = ({"text": "저는 독서 얘기를 하러 왔는데 이 독서라는 거는 사람을 만나는 거랑 똑같아요. 우연히 어떤 책을 만나서 그 "
                        "책의 어떤 한 구절이 우연히 내 마음에 들어오는 거예요. 운명적으로 걔를 만나야겠다.",
                "start": 332.45, "end": 347.455},
               [["저는", 332.61, 332.85], ["독서", 333.21, 333.45], ["얘기를", 333.61, 333.93], ["하러", 334.01, 334.169],
                ["왔는데", 334.25, 334.69], ["이", 335.37, 335.45], ["독서라는", 335.61, 336.15], ["거는", 336.21, 336.409],
                ["사람을", 336.61, 336.89], ["만나는", 337.01, 337.309], ["거랑", 337.37, 337.53],
                ["똑같아요.", 337.69, 338.209], ["우연히", 338.89, 339.289], ["어떤", 340.09, 340.289],
                ["책을", 340.45, 340.69], ["만나서", 340.81, 341.17], ["그", 341.33, 341.41], ["책의", 341.49, 341.729],
                ["어떤", 341.81, 341.97], ["한", 342.09, 342.17], ["구절이", 342.25, 342.57], ["우연히", 342.73, 343.05],
                ["내", 343.17, 343.25], ["마음에", 343.33, 343.549], ["들어오는", 343.61, 343.91], ["거예요.", 344.01, 344.309],
                ["운명적으로", 344.85, 345.609], ["걔를", 346.01, 346.289], ["만나야겠다.", 346.45, 347.25]])
ENCOURAGEMENT = ({"text": "시골에서 고등학교를 나왔는데요. 고등학교에서 고등학교 2학년 학생들이 지금 막 힘들 때니까 네가 선배니까 "
                          "와서 애들한테 이제 꿈과 희망의 그런 응원의 메시지 강연을 좀 해달래요. 그래서 옳다구나 됐다.",
                  "start": 133.138, "end": 147.45},
                 [["시골에서", 133.338, 133.878], ["고등학교를", 133.978, 134.378], ["나왔는데요.", 134.458, 135.077],
                  ["고등학교에서", 135.578, 136.298], ["고등학교", 136.778, 137.177], ["2학년", 137.298, 137.618],
                  ["학생들이", 137.778, 138.118], ["지금", 138.178, 138.338], ["막", 138.418, 138.498],
                  ["힘들", 138.698, 138.857], ["때니까", 138.938, 139.378], ["네가", 139.938, 140.098],
                  ["선배니까", 140.218, 140.738], ["와서", 141.018, 141.258], ["애들한테", 141.658, 142.098],
                  ["이제", 142.218, 142.378], ["꿈과", 142.658, 142.938], ["희망의", 143.058, 143.417],
                  ["그런", 143.498, 143.658], ["응원의", 143.818, 144.098], ["메시지", 144.218, 144.497],
                  ["강연을", 144.658, 144.938], ["좀", 144.978, 145.058], ["해달래요.", 145.178, 145.697],
                  ["그래서", 145.858, 146.057], ["옳다구나", 146.418, 146.897], ["됐다.", 146.978, 147.258]])


class ClauseEndingTest(unittest.TestCase):
    """A Korean transcript marks no clause's end: a verb's connective or final ending is one (langs/ko.py), and a
    line of the translation that starts after it doesn't run on (RUN_ON_S). In Sebasi's talk all 20 of the cuts
    declined after such an ending are where the Korean subtitles cut too."""

    def cut(self, heard, *at):
        seg, rows = heard
        from learnsubs.langs import ko
        return [t for _, _, t in transcribe.sentence_cues(seg, words(rows), cuts=at, spaced=True,
                                                          ends_clause=ko.ends_clause)]

    def test_a_cut_after_a_connective_ending_is_made(self):
        """"By chance you meet a book, and… | a passage of that book comes into your heart by chance": 만나서 (meet,
        and…), 0.16 s before the next word."""
        self.assertEqual(self.cut(MEET_A_BOOK, 335.305, 338.727, 341.301, 344.723)[2:4],
                         ["우연히 어떤 책을 만나서", "그 책의 어떤 한 구절이 우연히 내 마음에 들어오는 거예요."])

    def test_a_cut_after_a_particle_still_runs_on(self):
        """"a message of encouragement": 응원의 | 메시지 (of encouragement | message), one line of the subtitles."""
        self.assertIn("이제 꿈과 희망의 그런 응원의 메시지 강연을 좀 해달래요.",
                      self.cut(ENCOURAGEMENT, 139.761, 144.041, 145.821)[1])

    def test_what_ends_a_clause(self):
        from learnsubs.langs import ko
        self.assertEqual(ko.ends_clause("우연히 어떤 책을 만나서", "그 책의"), "EC")  # meet, and…
        self.assertEqual(ko.ends_clause("이런 얘기를 하니까", "집에서"), "EC")  # because I say this…
        self.assertEqual(ko.ends_clause("너는 참 사치스럽구나", "이렇게"), "EF")  # how extravagant you are
        self.assertEqual(ko.ends_clause("그런 응원의", "메시지"), "")  # of encouragement (a particle)
        self.assertEqual(ko.ends_clause("내가 여기 있는 줄도 몰랐고 너도", "내가"), "")  # you too
        self.assertEqual(ko.ends_clause("내가 오늘 줬던", "만 원이"), "")  # that I gave (a modifier)
        self.assertEqual(ko.ends_clause("인생의 지도", "이쪽으로"), "")  # a map
        self.assertEqual(ko.ends_clause("친구 사귀고", "싶어서"), "")  # making friends | wanting to: one verb
        self.assertEqual(ko.ends_clause(""), "")


# Alice and Steve S01E02 (English), as MAI transcribed it: a segment, its words, and the translation's cuts inside it.
MONKEY_BARS = ({"text": "But if you'd like to party in my pants, that's fine. Why do we even bother making pants? You know, "
                        "they could just hang upside down on the monkey bars with their hoo-has hanging out. Do you "
                        "need a second, Alice?", "start": 46.4165, "end": 56.6495},
               [["But", 46.496, 46.596], ["if", 46.617, 46.676], ["you'd", 46.697, 46.855], ["like", 46.896, 47.036],
                ["to", 47.056, 47.136], ["party", 47.297, 47.575], ["in", 47.657, 47.757], ["my", 47.776, 47.895],
                ["pants,", 48.216, 48.576], ["that's", 48.736, 48.956], ["fine.", 49.216, 49.535],
                ["Why", 49.697, 49.755], ["do", 49.776, 49.837], ["we", 49.877, 49.937], ["even", 49.977, 50.117],
                ["bother", 50.136, 50.316], ["making", 50.356, 50.536], ["pants?", 50.657, 50.897],
                ["You", 51.017, 51.075], ["know,", 51.096, 51.236], ["they", 51.257, 51.337], ["could", 51.377, 51.496],
                ["just", 51.536, 51.657], ["hang", 51.736, 51.876], ["upside", 51.956, 52.255], ["down", 52.337, 52.556],
                ["on", 53.176, 53.257], ["the", 53.297, 53.377], ["monkey", 53.416, 53.617], ["bars", 53.657, 53.876],
                ["with", 53.936, 54.035], ["their", 54.056, 54.175], ["hoo-has", 54.216, 54.576],
                ["hanging", 54.657, 54.835], ["out.", 54.856, 54.956], ["Do", 55.017, 55.056], ["you", 55.096, 55.176],
                ["need", 55.197, 55.316], ["a", 55.356, 55.377], ["second,", 55.416, 55.695], ["Alice?", 55.776, 56.136]],
               (49.292, 51.125, 53.916, 55.084))
SELF_RESPECT = ({"text": "A little bit of self-respect that the world is constantly trying to take from them. Sorry. "
                         "Sorry. Sorry, I just have to borrow Steve for a moment, um.", "start": 1509.6875, "end": 1525.3745},
                [["A", 1510.328, 1510.407], ["little", 1510.447, 1510.608], ["bit", 1510.648, 1510.727],
                 ["of", 1510.767, 1510.828], ["self-respect", 1510.928, 1511.547], ["that", 1511.608, 1511.747],
                 ["the", 1511.807, 1511.888], ["world", 1511.928, 1512.147], ["is", 1512.547, 1512.668],
                 ["constantly", 1512.767, 1513.147], ["trying", 1513.207, 1513.388], ["to", 1513.408, 1513.467],
                 ["take", 1513.527, 1513.688], ["from", 1513.727, 1513.867], ["them.", 1513.928, 1514.128],
                 ["Sorry.", 1514.487, 1514.807], ["Sorry.", 1515.408, 1515.807], ["Sorry,", 1522.688, 1522.987],
                 ["I", 1523.168, 1523.247], ["just", 1523.328, 1523.447], ["have", 1523.527, 1523.648],
                 ["to", 1523.688, 1523.727], ["borrow", 1523.807, 1524.006], ["Steve", 1524.168, 1524.347],
                 ["for", 1524.368, 1524.467], ["a", 1524.507, 1524.526], ["moment,", 1524.608, 1524.888],
                 ["um.", 1525.088, 1525.367]],
                (1511.584, 1514.5, 1519.188))
INSPIRING = ({"text": "Because Celia Mills is the nicest person I've ever met. She's an inspiring woman.",
              "start": 1392.3125, "end": 1397.9725},
             [["Because", 1393.592, 1393.792], ["Celia", 1393.872, 1394.193], ["Mills", 1394.273, 1394.553],
              ["is", 1394.753, 1394.912], ["the", 1395.553, 1395.632], ["nicest", 1395.713, 1395.993],
              ["person", 1396.072, 1396.252], ["I've", 1396.312, 1396.451], ["ever", 1396.473, 1396.632],
              ["met.", 1396.672, 1396.851], ["She's", 1396.912, 1397.091], ["an", 1397.132, 1397.213],
              ["inspiring", 1397.312, 1397.651], ["woman.", 1397.713, 1397.972]],
             (1396.75, 1397.834))
# S01E01: a segment the transcriber started inside a sentence ("I would husk out my own mother's | body…")
CANOE = ({"text": "body and use it as a canoe to get you to safety. I appreciate that.", "start": 95.15, "end": 100.083},
         [["body", 95.39, 95.57], ["and", 95.59, 95.71], ["use", 95.75, 95.87], ["it", 95.91, 95.95],
          ["as", 95.99, 96.07], ["a", 96.09, 96.129], ["canoe", 96.19, 96.409], ["to", 96.43, 96.53],
          ["get", 96.55, 96.649], ["you", 96.69, 96.77], ["to", 96.81, 96.889], ["safety.", 96.95, 97.35],
          ["I", 98.43, 98.509], ["appreciate", 98.59, 98.989], ["that.", 99.03, 99.31]],
         (95.584, 97.792))


class EnglishClauseTest(unittest.TestCase):
    """An English transcript runs a sentence's clauses together with no comma: the word after a translation's cut
    opens a clause (langs/en.py), and the cut is made though the speech runs on (RUN_ON_S). In Alice and Steve S01E01
    and S01E02, 12 of the cuts declined before such a word are where the English captions cut too; the 9 declined
    rightly are before none of them."""

    def cut(self, heard, english=True):
        seg, rows, at = heard
        from learnsubs.langs import en
        return [t for _, _, t in transcribe.sentence_cues(seg, words(rows), cuts=at, spaced=True,
                                                          ends_clause=en.ends_clause if english else None)]

    def test_english_has_its_clause_ending(self):
        from learnsubs.langs import en
        self.assertIs(transcribe.clause_ending("en"), en.ends_clause)

    def test_a_cut_before_a_clause_opener_is_made(self):
        """"they could just hang upside down on the monkey bars | with their hoo-has hanging out", 0.06 s apart, two
        lines of the captions; "that's | fine." runs on (the captions cut after "fine.")."""
        lines = ["But if you'd like to party in my pants, that's fine. Why do we even bother making pants?",
                 "You know, they could just hang upside down on the monkey bars", "with their hoo-has hanging out.",
                 "Do you need a second, Alice?"]
        self.assertEqual(self.cut(MONKEY_BARS), lines)
        self.assertEqual(self.cut(MONKEY_BARS, english=False), [lines[0], " ".join(lines[1:3]), lines[3]])
        self.assertEqual(self.cut(SELF_RESPECT)[:2], ["A little bit of self-respect",
                                                      "that the world is constantly trying to take from them."])

    def test_a_cut_before_another_word_still_runs_on(self):
        """"She's an inspiring | woman.", one line of the captions."""
        self.assertIn("She's an inspiring woman.", self.cut(INSPIRING))

    def test_a_lone_word_before_the_opener_runs_on(self):
        """"body | and use it as a canoe": "body" ends the sentence the segment before began, and would be a line of
        its own."""
        self.assertEqual(self.cut(CANOE)[0], "body and use it as a canoe to get you to safety.")

    def test_the_cut_made_names_the_opener(self):
        seg, rows, at = MONKEY_BARS
        from learnsubs.langs import en
        _, notes = noted("transcribe.boundary", lambda: transcribe.sentence_cues(
            seg, words(rows), cuts=at, spaced=True, ends_clause=en.ends_clause))
        self.assertEqual([n.get("ending") for n in notes if n["why"] == "translation"], [None, "with", None])

    def test_what_opens_a_clause(self):
        from learnsubs.langs import en
        e = en.ends_clause
        self.assertEqual(e("I have worked with some celebrities", "and I've seen firsthand how the press"), "and")
        self.assertEqual(e("Hey, I was just wondering", "whether you wanted to come"), "whether")
        self.assertEqual(e("You would be nervous", "if you'd fucked your girlfriend's mum?"), "if")
        self.assertEqual(e("for the homeless people", "who are helped out on the weekends"), "who")
        self.assertEqual(e("A little bit of self-respect", "that the world is constantly trying"), "that")
        self.assertEqual(e("I know", "that's what you said."), "that")  # "that" contracted
        self.assertEqual(e("on my head", "“And then trace around the shape of the bowl,"), "and")  # its case, a quote
        self.assertEqual(e("I talked to", "that man in the foyer"), "")  # a determiner
        self.assertEqual(e("I didn't know", "that."), "")
        self.assertEqual(e("I want you to go over there and woo the shit out", "of her."), "")
        self.assertEqual(e("It's probably more to do with", "the fact that I find it hard"), "")
        self.assertEqual(e("body", "and use it as a canoe"), "")  # a lone word before it
        self.assertEqual(e("So does she make you sleep in a dungeon", "chained to the wall"), "")  # no case to go on
        self.assertEqual(e("", "and"), "")
        self.assertEqual(e("You would be nervous", ""), "")


if __name__ == "__main__":
    unittest.main()
