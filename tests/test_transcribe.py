"""Offline transcription checks: subtitle hints never substitute for evidence in the audio."""
import json
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

import numpy as np

from learnsubs import langs, transcribe
from learnsubs.text import Cue


class CueSplitTest(unittest.TestCase):
    """Transcripts of unspaced scripts (MAI's Japanese) are split between the language's words, not inside one."""
    text = "いいことなんかないよ"
    words = [{"word": ch, "start": i * 0.2, "end": i * 0.2 + 0.2} for i, ch in enumerate(text)]
    seg = {"text": text, "start": 0.0, "end": 2.0}
    tokenize = staticmethod(lambda text: [SimpleNamespace(surface=s) for s in ("いいこと", "なんか", "ない", "よ")])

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


class HallucinationTest(unittest.TestCase):
    """MAI's stock lines from video credits, in either Chinese script, are dropped; dialogue is not."""

    def test_chinese_credit_lines_in_both_scripts(self):
        LANG = langs.get("zh")
        for line in ("請不吝點讚 訂閱", "请不吝点赞", "订阅", "請不吝點贊", "明镜与点点栏目", "明鏡與點點欄目", "感谢观看",
                     "感謝觀看", "中文字幕", "Amara.org 社区"):
            self.assertTrue(LANG.hallucinations.search(line), line)
        for line in ("第一，你只有十二个小时。", "謝謝你來看我", "我订了位子"):
            self.assertFalse(LANG.hallucinations.search(line), line)


if __name__ == "__main__":
    unittest.main()
