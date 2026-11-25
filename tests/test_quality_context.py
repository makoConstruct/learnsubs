import copy
import json
import tempfile
import unittest
from pathlib import Path

from learnsubs.quality import context
from learnsubs.quality.schema import seal


def inputs():
    transcript = seal({'format': 'learnsubs-quality-transcription', 'version': 1,
        'model': 'microsoft/mai-transcribe-2', 'language': 'ja', 'origin': 0, 'duration': 5,
        'words': [{'word': '荒牧', 'start': 1., 'end': 1.5, 'chunk': 0},
                  {'word': 'です', 'start': 1.6, 'end': 2., 'chunk': 0}],
        'segments': [{'start': .9, 'end': 2.1, 'text': '荒牧です', 'chunk': 0}]})
    sample = {'language': 'ja', 'tracks': {'native': {
        'selected_cue_ids': ['c'], 'context_cue_ids': [],
        'cues': [{'id': 'c', 'text': '荒巻（あらまき）です', 'start_ms': 900, 'end_ms': 2100}]}}}
    return sample, transcript


def answer():
    return {'expressions': [
        {'first': 0, 'last': 0, 'text': '荒巻', 'reading': 'あらまき',
         'certainty': 'supported', 'native_refs': [{'cue_id': 'c', 'quote': '荒巻', 'occurrence': 0}],
         'note': 'Native orthography disambiguates the homophone.'},
        {'first': 1, 'last': 1, 'text': 'です', 'reading': 'です',
         'certainty': 'supported', 'native_refs': [], 'note': ''}],
        'unmatched_native': [], 'notes': ''}


class AsrContextTests(unittest.TestCase):
    def test_native_provenance_changes_identity_without_leaking_timing_to_model(self):
        from tests.quality_helpers import sample as corpus_sample
        sample, transcript = corpus_sample(), inputs()[1]
        original = context.prepare_inputs(sample, transcript, native=True)
        changed = copy.deepcopy(sample)
        changed['tracks']['native']['sha256'] = '2' * 64
        changed['media']['sha256'] = '3' * 64
        changed = seal(changed)
        other = context.prepare_inputs(changed, transcript, native=True)
        self.assertNotEqual(seal(original)['digest'], seal(other)['digest'])
        self.assertEqual(context.model_data(original), context.model_data(other))
        self.assertEqual(other['native_sample']['revision'], changed['revision'])
        self.assertEqual(other['native_sample']['track_sha256'], '2' * 64)

    def test_word_only_scribe_groups_contiguous_words_but_respects_chunks_gaps_and_speakers(self):
        sample, transcript = inputs()
        transcript = seal({**transcript, 'model': 'elevenlabs/scribe-v2', 'segments': []})
        data = context.prepare_inputs(sample, transcript, native=True)
        self.assertEqual([w['utterance'] for w in data['words']], [0, 0])
        joined = answer()
        joined['expressions'] = [{**joined['expressions'][0], 'last': 1,
                                  'text': '荒巻です', 'reading': 'あらまきです'}]
        self.assertEqual(context.apply_context(data, joined)[0]['interval'], [1., 2.])
        for change in ({'chunk': 1}, {'start': 2.4, 'end': 3.}, {'speaker_id': 'speaker_1'}):
            raw = copy.deepcopy(transcript)
            raw['words'][1].update(change)
            data = context.prepare_inputs(sample, seal(raw), native=True)
            self.assertEqual([w['utterance'] for w in data['words']], [0, 1])

    def test_mai_and_scribe_keep_word_ownership_and_times_without_alignment(self):
        sample, transcript = inputs()
        for model in ('microsoft/mai-transcribe-2', 'elevenlabs/scribe-v2'):
            raw = seal({**transcript, 'model': model})
            data = context.prepare_inputs(sample, raw, native=True)
            result = context.apply_context(data, answer())
            self.assertEqual(data['model'], model)
            self.assertEqual([u['interval'] for u in result], [[1., 1.5], [1.6, 2.]])
            self.assertEqual([u['timing_source'] for u in result], ['asr', 'asr'])
            self.assertEqual(result[0]['text'], '荒巻')

    def test_unsupported_enrichment_language_keeps_original_scribe_text(self):
        sample, transcript = inputs()
        sample['language'] = 'fa'
        transcript = seal({**transcript, 'language': 'fa', 'model': 'elevenlabs/scribe-v2',
            'words': [{'word': 'سلام', 'start': 1., 'end': 1.5, 'chunk': 0}]})
        data = context.prepare_inputs(sample, transcript, native=True)
        result = context.apply_context(data)
        self.assertEqual(result[0]['text'], 'سلام')
        self.assertEqual(result[0]['interval'], [1., 1.5])
        self.assertIsNone(result[0]['reading'])
        self.assertEqual(data['enrichment_supported'], False)

    def test_scribe_events_are_preserved_as_events_not_speech(self):
        sample, transcript = inputs()
        transcript = seal({**transcript, 'model': 'elevenlabs/scribe-v2',
            'words': [{'word': '(laughs)', 'type': 'audio_event', 'start': .5, 'end': .8},
                      *transcript['words']]})
        data = context.prepare_inputs(sample, transcript, native=False)
        self.assertEqual(len(data['events']), 1)
        self.assertEqual([w['provider_index'] for w in data['words']], [1, 2])
        self.assertEqual(len(context.apply_context(data)), 2)

    def test_invalid_missing_timestamps_and_partial_transcripts_fail_explicitly(self):
        sample, transcript = inputs()
        for changes in ({'start': None}, {'end': float('nan')}, {'end': .5}):
            raw = copy.deepcopy(transcript)
            raw['words'][0].update(changes)
            # Non-finite JSON cannot even be sealed.
            with self.assertRaises(ValueError):
                context.prepare_inputs(sample, seal(raw), native=False)
        with self.assertRaisesRegex(ValueError, 'incomplete'):
            context.prepare_inputs(sample, seal({**transcript, 'failures': [{'chunk': 0}]}), native=False)

    def test_bounded_alignment_requires_explicit_limits(self):
        sample, transcript = inputs()
        data = context.prepare_inputs(sample, transcript, native=False)
        with self.assertRaisesRegex(ValueError, 'limits'):
            context.apply_context(data, strategy='bounded')

    def test_scribe_persian_can_use_bounded_alignment_without_native_enrichment(self):
        sample, transcript = inputs()
        sample['language'] = 'fa'
        transcript = seal({**transcript, 'language': 'fa', 'model': 'elevenlabs/scribe-v2',
            'words': [{'word': 'سلام', 'start': 1., 'end': 1.5, 'chunk': 0}]})
        data = context.prepare_inputs(sample, transcript, native=False)
        class Candidate:
            def align_cue(self, emissions, frame_s, start, end, words):
                self.roman = words[0].roman
                words[0].start, words[0].end, words[0].score = .98, 1.53, .8
        aligner = Candidate()
        result = context.apply_context(data, strategy='bounded', aligner=aligner,
            emissions=object(), frame_s=.02, max_shift=.1, min_score=.5)
        self.assertTrue(aligner.roman)
        self.assertEqual(result[0]['text'], 'سلام')
        self.assertEqual(result[0]['interval'], [.98, 1.53])

    def test_native_display_times_cannot_enter_model_request_or_change_mai_ownership(self):
        sample, transcript = inputs()
        original = context.prepare_inputs(sample, transcript, native=True)
        shifted = copy.deepcopy(sample)
        shifted['tracks']['native']['cues'][0].update(start_ms=900000, end_ms=910000)
        changed = context.prepare_inputs(shifted, transcript, native=True)
        self.assertEqual(context.model_data(original), context.model_data(changed))
        self.assertEqual(original['words'][0]['interval'], [1., 1.5])
        self.assertNotIn('interval', context.model_data(original)['words'][0])
        self.assertEqual(original['native'], [{'id': 'c', 'text': '荒巻（あらまき）です'}])

    def test_cited_homophone_correction_keeps_exact_mai_word_interval(self):
        sample, transcript = inputs()
        data = context.prepare_inputs(sample, transcript, native=True)
        result = context.validate_answer(data, answer())
        self.assertEqual(result['expressions'][0]['asr_interval'], [1., 1.5])
        self.assertEqual(result['expressions'][0]['text'], '荒巻')
        self.assertEqual(result['expressions'][0]['original_text'], '荒牧')
        self.assertEqual(result['expressions'][0]['native_refs'][0]['span'], [0, 2])

    def test_no_native_context_cannot_authorise_a_text_replacement(self):
        sample, transcript = inputs()
        data = context.prepare_inputs(sample, transcript, native=False)
        reply = answer()
        reply['expressions'][0]['native_refs'] = []
        with self.assertRaisesRegex(ValueError, 'correction_evidence'):
            context.validate_answer(data, reply)

    def test_dropped_duplicated_or_invented_mai_words_are_rejected(self):
        sample, transcript = inputs()
        data = context.prepare_inputs(sample, transcript, native=True)
        for expressions in [answer()['expressions'][:1],
                            answer()['expressions'] + answer()['expressions'][:1]]:
            with self.subTest(expressions=expressions), self.assertRaises(ValueError):
                context.validate_answer(data, {**answer(), 'expressions': expressions})
        reply = answer()
        reply['expressions'][1]['last'] = 2
        with self.assertRaises(ValueError):
            context.validate_answer(data, reply)

    def test_model_cannot_supply_timing_even_when_it_looks_plausible(self):
        sample, transcript = inputs()
        data = context.prepare_inputs(sample, transcript, native=True)
        reply = answer()
        reply['expressions'][0]['interval'] = [1., 1.4]
        with self.assertRaises(ValueError):
            context.validate_answer(data, reply)

    def test_fixed_grouping_is_preserved_when_native_context_is_added(self):
        sample, transcript = inputs()
        data = context.prepare_inputs(sample, transcript, native=True)
        data['fixed_ranges'] = [[0, 0], [1, 1]]
        self.assertEqual(context.model_data(data)['fixed_ranges'], [[0, 0], [1, 1]])
        reply = answer()
        reply['expressions'] = [{**reply['expressions'][0], 'last': 1,
                                 'text': '荒巻です', 'reading': 'あらまきです'}]
        with self.assertRaisesRegex(ValueError, 'fixed_ranges'):
            context.validate_answer(data, reply)

    def test_native_only_dialogue_stays_untimed(self):
        sample, transcript = inputs()
        sample['tracks']['native']['cues'][0]['text'] += ' お料理'
        data = context.prepare_inputs(sample, transcript, native=True)
        reply = answer()
        reply['unmatched_native'] = [{'cue_id': 'c', 'quote': 'お料理', 'occurrence': 0,
                                     'reason': 'not_in_asr', 'note': 'No matching MAI words.'}]
        result = context.validate_answer(data, reply)
        self.assertEqual(len(result['expressions']), 2)
        self.assertNotIn('interval', result['unmatched_native'][0])

    def test_phonetically_unrelated_subtitle_text_cannot_replace_mai_speech(self):
        sample, transcript = inputs()
        sample['tracks']['native']['cues'][0]['text'] += ' お料理'
        data = context.prepare_inputs(sample, transcript, native=True)
        reply = answer()
        reply['expressions'][0].update(text='お料理', reading='おりょうり',
            native_refs=[{'cue_id': 'c', 'quote': 'お料理', 'occurrence': 0}])
        validated = context.validate_answer(data, reply)
        class NoCandidate:
            def align_cue(self, *args):
                pass
        result = context.refine(data, validated, NoCandidate(), None, .02, max_shift=.2, min_score=.15)
        self.assertEqual(result[0]['text'], '荒牧')
        self.assertIsNone(result[0]['reading'])
        self.assertEqual(result[0]['declined_reading'], 'おりょうり')
        self.assertEqual(result[0]['interval'], [1., 1.5])
        self.assertEqual(result[0]['fallback_reason'], 'reading_disagrees_with_asr')

    def test_declined_correction_does_not_export_normalized_comparison_kana(self):
        sample, transcript = inputs()
        transcript['words'][0]['word'] = '高校'
        transcript = seal({k: v for k, v in transcript.items() if k != 'digest'})
        sample['tracks']['native']['cues'][0]['text'] += '料理'
        data = context.prepare_inputs(sample, transcript, native=True)
        reply = answer()
        reply['expressions'][0].update(text='料理', reading='りょうり',
            native_refs=[{'cue_id': 'c', 'quote': '料理', 'occurrence': 0}])
        class NoCandidate:
            def align_cue(self, *args):
                pass
        result = context.refine(data, context.validate_answer(data, reply), NoCandidate(), None, .02, max_shift=.2, min_score=.15)
        self.assertEqual(result[0]['text'], '高校')
        self.assertIsNone(result[0]['reading'])

    def test_kana_correction_agreement_does_not_borrow_neighbouring_morpheme(self):
        sample, transcript = inputs()
        transcript['words'][0]['word'] = 'ボーデンジ'
        transcript['words'][1]['word'] = 'シールド'
        transcript = seal({k: v for k, v in transcript.items() if k != 'digest'})
        sample['tracks']['native']['cues'][0]['text'] = '防電磁シールド'
        data = context.prepare_inputs(sample, transcript, native=True)
        reply = answer()
        reply['expressions'][0].update(text='防電磁', reading='ぼうでんじ',
            native_refs=[{'cue_id': 'c', 'quote': '防電磁', 'occurrence': 0}])
        reply['expressions'][1].update(text='シールド', reading='しーるど')
        class NoCandidate:
            def align_cue(self, *args):
                pass
        result = context.refine(data, context.validate_answer(data, reply), NoCandidate(), None, .02, max_shift=.2, min_score=.15)
        self.assertEqual(result[0]['text'], '防電磁')
        self.assertEqual(result[0]['asr_reading_agreement'], 1.)
        self.assertEqual(result[1]['asr_reading_agreement'], 1.)
        self.assertEqual(result[0]['interval'], [1., 1.5])

    def test_large_or_low_score_proposal_preserves_mai_instead_of_clamping(self):
        units = [{'id': 'w0', 'utterance': 0, 'asr_interval': [1., 1.5]}]
        for proposal, reason in [({'interval': [.5, 1.5], 'score': .9}, 'shift_limit'),
                                 ({'interval': [.95, 1.55], 'score': .1}, 'low_acoustic_score'),
                                 ({'interval': None, 'score': None}, 'no_acoustic_candidate')]:
            result = context.choose_timings(units, {'w0': proposal}, origin=0, duration=5, min_score=.15, max_shift=.2)
            self.assertEqual(result[0]['interval'], [1., 1.5])
            self.assertEqual(result[0]['timing_source'], 'asr')
            self.assertEqual(result[0]['fallback_reason'], reason)

    def test_small_supported_refinement_is_accepted(self):
        units = [{'id': 'w0', 'utterance': 0, 'asr_interval': [1., 1.5]}]
        result = context.choose_timings(units, {'w0': {'interval': [.98, 1.63], 'score': .8}},
                                        origin=0, duration=5, min_score=.15, max_shift=.2)
        self.assertEqual(result[0]['interval'], [.98, 1.63])
        self.assertEqual(result[0]['timing_source'], 'aligner')

    def test_mixed_fallback_and_refinement_cannot_introduce_overlap(self):
        units = [{'id': 'w0', 'utterance': 0, 'asr_interval': [1., 1.5]},
                 {'id': 'w1', 'utterance': 0, 'asr_interval': [1.6, 2.]}]
        proposals = {'w0': {'interval': [.95, 1.7], 'score': .9}}
        result = context.choose_timings(units, proposals, origin=0, duration=5, min_score=.15, max_shift=.2)
        self.assertEqual([r['interval'] for r in result], [[1., 1.5], [1.6, 2.]])
        self.assertEqual(result[0]['fallback_reason'], 'introduced_overlap')

    def test_mai_segment_boundary_does_not_allow_new_overlap(self):
        units = [{'id': 'w0', 'utterance': 0, 'asr_interval': [1., 1.5]},
                 {'id': 'w1', 'utterance': 1, 'asr_interval': [1.6, 2.]}]
        result = context.choose_timings(units, {'w0': {'interval': [1., 1.7], 'score': .9}},
                                        origin=0, duration=5, min_score=.15, max_shift=.2)
        self.assertEqual([r['interval'] for r in result], [[1., 1.5], [1.6, 2.]])
        self.assertEqual(result[0]['fallback_reason'], 'introduced_overlap')



if __name__ == '__main__':
    unittest.main()
