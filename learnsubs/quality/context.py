"""Experimental ASR-owned expressions with optional, untimed native evidence."""
import math
from copy import deepcopy
from itertools import groupby

from .schema import digest, envelope, fields, require, string


def prepare_inputs(sample, transcript, *, native):
    envelope(transcript, 'transcription')
    from .langs import adapter
    require(not transcript.get('failures') and not transcript.get('invalid_intervals'),
            'context.incomplete', 'transcript contains failed chunks or invalid intervals')
    require(sample['language'] == transcript['language'], 'context.language')
    string(transcript['model'], 'context.model')
    events = []
    words, utterance, previous_segment, previous_speaker = [], -1, None, None
    for i, word in enumerate(transcript['words']):
        if word.get('type') in ('audio_event', 'spacing'):
            events.append({'provider_index': i, **word})
            continue
        start, end = word.get('start'), word.get('end')
        string(word.get('word'), 'context.word')
        require(all(type(t) in (float, int) and math.isfinite(t) for t in (start, end))
                and transcript['origin'] <= start < end <= transcript['origin']+transcript['duration']+.05,
                'context.word_interval')
        middle = (start+end)/2
        segment = next((('segment', j) for j, s in enumerate(transcript.get('segments', []))
                        if s.get('chunk') == word.get('chunk') and s['start'] <= middle <= s['end']),
                       ('chunk', word.get('chunk')))
        speaker = word.get('speaker_id')
        if (not words or segment != previous_segment or speaker != previous_speaker
                or start-words[-1]['interval'][1] > .8):
            utterance += 1
        words.append({'id': len(words), 'provider_index': i, 'text': word['word'], 'interval': [start, end], 'utterance': utterance})
        previous_segment = segment
        previous_speaker = speaker
    require(bool(words), 'context.words', 'no timed ASR words')
    cues = []
    if native:
        track = sample['tracks']['native']
        selected = set(track['selected_cue_ids']) | set(track['context_cue_ids'])
        cues = [{'id': c['id'], 'text': c['text']} for c in track['cues'] if c['id'] in selected]
    return {'language': sample['language'], 'mode': 'native-context' if native else 'asr-only',
            'model': transcript['model'], 'request_options': transcript.get('request_options', {}),
            'enrichment_supported': adapter(sample['language']) is not None,
            'transcription': transcript['digest'], 'origin': transcript['origin'],
            'duration': transcript['duration'], 'words': words, 'events': events, 'native': cues,
            'native_sample': ({'revision': sample.get('revision'), 'digest': digest(sample),
                               'media': sample.get('media'), 'track_sha256': sample['tracks']['native'].get('sha256')}
                              if native else None)}



def model_data(data):
    """Times are deliberately absent from the model's input and output contract."""
    return {'language': data['language'], 'mode': data['mode'],
            'words': [{k: w[k] for k in ('id', 'text', 'utterance')} for w in data['words']],
            'native': data['native'], 'fixed_ranges': data.get('fixed_ranges')}


def native_reference(ref, cues):
    fields(ref, {'cue_id', 'quote', 'occurrence'}, path='context.native_reference')
    require(ref['cue_id'] in cues, 'context.native_reference.cue_id')
    string(ref['quote'], 'context.native_reference.quote')
    require(type(ref['occurrence']) is int and ref['occurrence'] >= 0, 'context.native_reference.occurrence')
    text, start = cues[ref['cue_id']], -1
    for _ in range(ref['occurrence']+1):
        start = text.find(ref['quote'], start+1)
        require(start >= 0, 'context.native_reference.quote', 'exact occurrence not found')
    return {**ref, 'span': [start, start+len(ref['quote'])]}


def validate_answer(data, answer):
    fields(answer, {'expressions', 'unmatched_native', 'notes'}, path='context.answer')
    require(isinstance(answer['expressions'], list), 'context.expressions')
    require(isinstance(answer['unmatched_native'], list), 'context.unmatched_native')
    string(answer['notes'], 'context.notes', empty=True)
    from .langs import adapter
    language = adapter(data['language'])
    cues = {c['id']: c['text'] for c in data['native']}
    output, next_word = [], 0
    for expression in answer['expressions']:
        fields(expression, {'first', 'last', 'text', 'reading', 'certainty', 'native_refs', 'note'},
               path='context.expression')
        first, last = expression['first'], expression['last']
        require(type(first) is int and type(last) is int
                and first == next_word <= last < len(data['words']), 'context.word_coverage')
        words = data['words'][first:last+1]
        require(len({w['utterance'] for w in words}) == 1, 'context.utterance_boundary')
        separator = '' if data['language'] in ('ja', 'zh', 'yue') else ' '
        original = (''.join(w['text'] for w in words).strip() if not separator
                    else separator.join(w['text'].strip() for w in words))
        string(expression['text'], 'context.text')
        require(expression['reading'] is None or isinstance(expression['reading'], str)
                and bool(expression['reading'].strip()) and (language is None or language.valid_reading(expression['reading'])), 'context.reading')
        require(expression['certainty'] in ('supported', 'uncertain'), 'context.certainty')
        string(expression['note'], 'context.note', empty=True)
        require(isinstance(expression['native_refs'], list), 'context.native_refs')
        refs = [native_reference(r, cues) for r in expression['native_refs']]
        changed = expression['text'] != original
        require(not changed or refs and expression['certainty'] == 'supported' and expression['reading'],
                'context.correction_evidence', 'text changes need native evidence and a supported reading')
        output.append({**expression, 'id': f'w{first}-{last}', 'native_refs': refs,
            'original_text': original, 'utterance': words[0]['utterance'],
            'asr_interval': [min(w['interval'][0] for w in words), max(w['interval'][1] for w in words)]})
        next_word = last+1
    require(next_word == len(data['words']), 'context.word_coverage', 'every ASR word must be retained')
    if data.get('fixed_ranges') is not None:
        require([[u['first'], u['last']] for u in output] == data['fixed_ranges'], 'context.fixed_ranges')
    unmatched = []
    for item in answer['unmatched_native']:
        fields(item, {'cue_id', 'quote', 'occurrence', 'reason', 'note'}, path='context.unmatched_native')
        require(item['reason'] in ('not_in_asr', 'sdh', 'display_repeat', 'uncertain', 'context'),
                'context.unmatched_reason')
        string(item['note'], 'context.unmatched_note', empty=True)
        ref = native_reference({k: item[k] for k in ('cue_id', 'quote', 'occurrence')}, cues)
        unmatched.append({**item, 'span': ref['span']})
    return {'expressions': output, 'unmatched_native': unmatched, 'notes': answer['notes']}


def choose_timings(units, proposals, *, origin, duration, max_shift, min_score):
    require(type(max_shift) in (float, int) and math.isfinite(max_shift) and 0 <= max_shift <= 1,
            'context.max_shift')
    require(type(min_score) in (float, int) and math.isfinite(min_score) and 0 <= min_score <= 1,
            'context.min_score')
    results = []
    for unit in units:
        candidate = proposals.get(unit['id'], {})
        interval, score = candidate.get('interval'), candidate.get('score')
        reason = unit.get('refinement_blocked')
        if not reason:
            if (not isinstance(interval, list) or len(interval) != 2
                    or any(type(t) not in (float, int) or not math.isfinite(t) for t in interval)
                    or not origin <= interval[0] < interval[1] <= origin+duration):
                reason = 'no_acoustic_candidate'
            elif type(score) not in (float, int) or not math.isfinite(score) or score < min_score:
                reason = 'low_acoustic_score'
            elif max(abs(a-b) for a, b in zip(interval, unit['asr_interval'])) > max_shift+1e-8:
                reason = 'shift_limit'
        results.append({**unit, 'proposal': candidate, 'interval': list(unit['asr_interval'] if reason else interval),
                        'timing_source': 'asr' if reason else 'aligner', 'fallback_reason': reason})
    # Reverting a proposal can expose a conflict with its other neighbour. Iterate
    # until stable; each pass only reverts the aligner's candidates to their original ASR span.
    changed = True
    while changed:
        changed = False
        for left, right in zip(results, results[1:]):
            baseline_overlap = max(0, left['asr_interval'][1]-right['asr_interval'][0])
            overlap = max(0, left['interval'][1]-right['interval'][0])
            if overlap > baseline_overlap+.001 or left['interval'][0] > right['interval'][0]:
                for result in (left, right):
                    if result['timing_source'] == 'aligner':
                        result.update(interval=list(result['asr_interval']), timing_source='asr',
                                      fallback_reason='introduced_overlap')
                        changed = True
    return results


def prepare_units(data, answer):
    from .langs import adapter
    units = deepcopy(answer['expressions'])
    language = adapter(data['language'])
    if language is not None:
        language.prepare_units(data, units)
    else:
        for unit in units:
            if unit['text'] != unit['original_text']:
                unit['declined_text'] = unit['text']
            unit.update(text=unit['original_text'], reading=None, enrichment_status='unsupported_language')
    return units


def asr_timings(units):
    return [{**u, 'proposal': {}, 'interval': list(u['asr_interval']),
             'timing_source': 'asr', 'fallback_reason': u.get('refinement_blocked')} for u in units]


def refine(data, answer, aligner, emissions, frame_s, *, max_shift, min_score):
    from .langs import alignment_word
    units = prepare_units(data, answer)
    targets = {}
    for unit in units:
        if not unit.get('refinement_blocked'):
            word = alignment_word(data['language'], unit)
            if word is None or not word.roman:
                unit['refinement_blocked'] = 'missing_pronunciation'
            else:
                targets[unit['id']] = word
    proposals = {}
    for _, group in groupby(units, key=lambda u: u['utterance']):
        for blocked, members in groupby(group, key=lambda u: bool(u.get('refinement_blocked'))):
            members = list(members)
            if blocked:
                continue
            window = [min(u['asr_interval'][0] for u in members), max(u['asr_interval'][1] for u in members)]
            words = [targets[u['id']] for u in members]
            error = None
            try:
                aligner.align_cue(emissions, frame_s, window[0]-data['origin'], window[1]-data['origin'], words)
            except (RuntimeError, AssertionError) as exc:
                error = type(exc).__name__
            for unit, word in zip(members, words):
                proposed = ([round(word.start+data['origin'], 3), round(word.end+data['origin'], 3)]
                            if not error and word.start is not None and word.end is not None else None)
                proposals[unit['id']] = {'interval': proposed, 'score': word.score,
                    'search_window': window, 'error': error, 'roman': word.roman}
    return choose_timings(units, proposals, origin=data['origin'], duration=data['duration'],
                          max_shift=max_shift, min_score=min_score)


def apply_context(data, answer=None, *, strategy='asr', aligner=None, emissions=None,
                  frame_s=None, max_shift=None, min_score=None):
    """File-based development policy; ASR mode never loads or calls an aligner."""
    require(strategy in ('asr', 'bounded'), 'context.strategy')
    if strategy == 'bounded':
        require(max_shift is not None and min_score is not None, 'context.limits',
                'bounded alignment requires explicit max_shift and min_score')
        choose_timings([], {}, origin=data['origin'], duration=data['duration'],
                       max_shift=max_shift, min_score=min_score)
    if answer is None:
        # No enrichment request: retain the exact provider word records.
        units = [{'id': f"w{w['id']}-{w['id']}", 'first': w['id'], 'last': w['id'],
                  'text': w['text'], 'original_text': w['text'], 'reading': None,
                  'certainty': 'uncertain', 'native_refs': [], 'note': 'Original ASR word',
                  'utterance': w['utterance'], 'asr_interval': list(w['interval'])}
                 for w in data['words']]
        if strategy == 'asr':
            return asr_timings(units)
        validated = {'expressions': units}
    else:
        validated = validate_answer(data, answer)
    if strategy == 'asr':
        return asr_timings(prepare_units(data, validated))
    require(aligner is not None and emissions is not None and frame_s is not None, 'context.acoustics')
    return refine(data, validated, aligner, emissions, frame_s, max_shift=max_shift, min_score=min_score)
