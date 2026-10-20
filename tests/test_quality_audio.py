import io
import tempfile
import unittest
import wave
import hashlib
import shutil
from unittest.mock import patch
from pathlib import Path

from quality_helpers import sample
from learnsubs.quality.audio import merge_transcripts, transcription_sample, audio_chunks, extract_audio
from learnsubs.quality.requests import prepare_request


class AudioTests(unittest.TestCase):
    def test_scribe_events_and_spacing_are_not_rejected_as_invalid_speech(self):
        result = merge_transcripts([{'start': 2., 'end': 4., 'status': 'ok',
            'response': {'text': 'سلام', 'words': [
                {'word': 'سلام', 'start': .1, 'end': .6, 'type': 'word'},
                {'word': ' ', 'start': .6, 'end': .6, 'type': 'spacing'},
                {'word': '[music]', 'start': .7, 'end': 1., 'type': 'audio_event'}]}}], origin=10)
        self.assertEqual(result['invalid_intervals'], [])
        self.assertEqual(result['failures'], [])
        self.assertEqual([w['type'] for w in result['words']], ['word', 'spacing', 'audio_event'])
        self.assertEqual(result['words'][0]['start'], 12.1)
        self.assertEqual(result['segments'], [])  # no fabricated segment intervals

    def test_whole_clip_mode_sends_complete_pcm_without_vad(self):
        from learnsubs.quality.audio import transcribe_audio
        from learnsubs.quality.schema import seal
        class Provider:
            model = 'microsoft/mai-transcribe-2'
            calls = []
            def transcription_options(self, *, language):
                return {'language': language}
            def transcribe(self, audio, *, language):
                self.calls.append(audio)
                return seal({'status': 'ok', 'response': {
                    'segments': [{'text': '水', 'start': .1, 'end': .5}],
                    'words': [{'word': '水', 'start': .1, 'end': .5}]}})
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            wav = root / 'audio.wav'
            pcm = bytes(16000 * 2 * 26)
            with wave.open(str(wav), 'wb') as f:
                f.setparams((1, 2, 16000, 0, 'NONE', 'not compressed'))
                f.writeframes(pcm)
            provider = Provider()
            with patch('learnsubs.transcribe.detect_sound',
                       side_effect=AssertionError('Sound masking must not run')):
                whole = transcribe_audio(wav, root/'cache', provider, origin=5,
                                         language='ja', chunking='whole-clip')
                quiet = transcribe_audio(wav, root/'cache', provider, origin=5,
                                         language='ja', chunking='quiet-cuts')
            self.assertEqual([(c['start'], c['end']) for c in whole['chunks']], [(0, 26)])
            self.assertEqual(len(quiet['chunks']), 2)
            self.assertNotEqual(whole['digest'], quiet['digest'])
            with wave.open(io.BytesIO(provider.calls[0]), 'rb') as f:
                self.assertEqual(f.readframes(f.getnframes()), pcm)

    def test_transcript_cache_cannot_reuse_results_from_different_request_options(self):
        from learnsubs.quality.audio import transcribe_audio
        from learnsubs.quality.schema import seal
        import numpy as np

        class Provider:
            model = 'test/asr'
            style = 'clean'
            def transcription_options(self, *, language):
                return {'language': language, 'style': self.style}
            def transcribe(self, audio, *, language):
                text = 'はい' if self.style == 'clean' else 'うん、はい'
                return seal({'status': 'ok', 'response': {
                    'text': text, 'segments': [{'text': text, 'start': 0, 'end': .8}],
                    'words': [{'word': text, 'start': 0, 'end': .8}]}})

        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            wav = root / 'audio.wav'
            with wave.open(str(wav), 'wb') as f:
                f.setparams((1, 2, 16000, 0, 'NONE', 'not compressed'))
                f.writeframes(bytes(32000))
            provider = Provider()
            with patch('learnsubs.transcribe.detect_sound',
                       return_value=(np.zeros(16000), [])):
                first = transcribe_audio(wav, root / 'cache', provider, origin=0, language='ja')
                provider.style = 'verbatim'
                second = transcribe_audio(wav, root / 'cache', provider, origin=0, language='ja')
            self.assertEqual(first['segments'][0]['text'], 'はい')
            self.assertEqual(second['segments'][0]['text'], 'うん、はい')
            self.assertNotEqual(first['digest'], second['digest'])

    @unittest.skipUnless(shutil.which('ffmpeg'), 'ffmpeg required for extraction integration')
    def test_extraction_has_real_wav_duration_and_rejects_changed_source(self):
        with tempfile.TemporaryDirectory() as d:
            root=Path(d);source=root/'source.wav'
            with wave.open(str(source),'wb') as wav:
                wav.setparams((1,2,16000,0,'NONE','not compressed'))
                wav.writeframes(bytes(32000))
            sha=hashlib.sha256(source.read_bytes()).hexdigest()
            result=extract_audio(source,root/'output',stream=0,origin=.25,duration=.5,media_sha256=sha)
            with wave.open(result['path'],'rb') as wav:
                self.assertEqual(wav.getnframes(),8000)
                self.assertEqual(wav.getframerate(),16000)
            source.write_bytes(b'changed')
            with self.assertRaises(ValueError):
                extract_audio(source,root/'output',stream=0,origin=.25,duration=.5,media_sha256=sha)

    def test_audio_chunks_cover_silence_and_speech_without_subtitle_hints(self):
        import numpy as np
        chunks = audio_chunks(np.zeros(16000 * 64))
        self.assertEqual(chunks[0][0], 0)
        self.assertEqual(chunks[-1][1], 64)
        self.assertTrue(all(0 < b-a <= 25 for a,b in chunks))
        self.assertTrue(all(a[1] == b[0] for a,b in zip(chunks, chunks[1:])))

    def test_timestamps_are_offset_and_invalid_intervals_remain_diagnostics(self):
        result = merge_transcripts([{'start': 2., 'end': 4., 'provider_digest': 'a',
            'status': 'ok',
            'response': {'text': '水', 'segments': [{'start': 0., 'end': 1., 'text': '水'},
                                                {'start': 1., 'end': 5., 'text': 'bad'}],
                         'words': [{'start': 0., 'end': 1., 'word': '水'}]}}], origin=10)
        self.assertEqual(result['segments'][0]['start'], 12)
        self.assertEqual(result['words'][0]['end'], 13)
        self.assertEqual(len(result['invalid_intervals']), 1)

    def test_failed_or_malformed_provider_output_never_becomes_successful_speech(self):
        cases = [('failed', {'invalid_json':'bad'}),
                 ('failed', {'segments':[{'start':0,'end':1,'text':'fake'}]}),
                 ('ok', {'segments':[None]}), ('ok', {'text':None})]
        for status,response in cases:
            with self.subTest(response=response):
                result=merge_transcripts([{'start':0,'end':2,'status':status,'response':response}],origin=0)
                self.assertEqual(result['segments'],[])
                self.assertTrue(result['failures'] or result['invalid_intervals'])

    def test_asr_candidate_has_no_native_text_times_readings_or_reference(self):
        s = sample()
        t = {'digest': '4' * 64, 'segments': [{'start': .2, 'end': .8, 'text': '火'}]}
        candidate = transcription_sample(s, t)
        self.assertEqual(candidate['tracks']['native']['cues'][0]['text'], '火')
        self.assertEqual(candidate['tracks']['native']['cues'][0]['start_ms'], 200)
        request = prepare_request(candidate, translation='english', pass_id='asr-only', model='test/model', settings={})
        self.assertNotIn('水', str(request))
        self.assertEqual(candidate['tracks']['english'], s['tracks']['english'])
        self.assertEqual(candidate['eligibility']['status'], 'unreviewed')
