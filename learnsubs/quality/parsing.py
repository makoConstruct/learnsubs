"""Validate model parsing without modifying original SDH text."""
from .schema import digest, fields, require, span_points, span_text, string, validate_annotation

ROLES = {'dialogue', 'vocalization', 'speaker_label', 'sound_effect', 'reading', 'display_repeat', 'punctuation'}
SPOKEN = {'dialogue', 'vocalization'}


def validate_parsing(sample, annotation, parsing):
    validate_annotation(annotation, sample)
    fields(parsing, {'sample_revision', 'annotation_digest', 'units', 'notes'}, {'digest'}, 'parsing')
    if 'digest' in parsing:
        require(parsing['digest'] == digest(parsing), 'parsing.digest', 'content mismatch')
    require(parsing['sample_revision'] == sample['revision'], 'parsing.sample_revision')
    require(parsing['annotation_digest'] == annotation['digest'], 'parsing.annotation_digest')
    require(isinstance(parsing['notes'], (list, str)), 'parsing.notes')
    expressions = {e['id']: e for e in annotation['native_expressions']}
    require(isinstance(parsing['units'], list), 'parsing.units')
    units = {}
    for unit in parsing['units']:
        fields(unit, {'expression_id', 'role', 'speaker', 'duplicate_of', 'note'}, path='parsing.unit')
        key = unit['expression_id']
        require(key in expressions and key not in units, 'parsing.expression_id')
        require(unit['role'] in ROLES, 'parsing.role')
        string(unit['note'], 'parsing.note', empty=True)
        require(unit['speaker'] is None or isinstance(unit['speaker'], str), 'parsing.speaker')
        require((unit['role'] in SPOKEN) == (expressions[key]['kind'] == 'dialogue'), 'parsing.kind', 'spoken role/kind mismatch')
        if unit['role'] != 'display_repeat':
            require(unit['duplicate_of'] is None, 'parsing.duplicate_of')
        units[key] = unit
    require(units.keys() == expressions.keys(), 'parsing.units', 'every expression needs exactly one parsing role')
    track = sample['tracks']['native']
    cue_order = {c['id']: i for i, c in enumerate(track['cues'])}
    def first(expr):
        c, i = span_points(track, expr['spans'])[0]
        return cue_order[c], i
    for key, unit in units.items():
        if unit['role'] == 'display_repeat':
            original = unit['duplicate_of']
            require(original in units and units[original]['role'] in SPOKEN, 'parsing.duplicate_of', 'must refer to canonical speech')
            require(first(expressions[original]) < first(expressions[key]), 'parsing.duplicate_of', 'must refer to earlier occurrence')
            require(span_text(track, expressions[original]['spans']) == span_text(track, expressions[key]['spans']),
                    'parsing.duplicate_of', 'display repeat must have identical text')


def spoken_units(sample, annotation, parsing):
    validate_parsing(sample, annotation, parsing)
    track = sample['tracks']['native']
    cues = {c['id']: c for c in track['cues']}
    order = {c: i for i, c in enumerate(cues)}
    expressions = {e['id']: e for e in annotation['native_expressions']}
    def window(expr):
        ids = {s['cue_id'] for s in expr['spans']}
        return [min(cues[c]['start_ms'] / 1000 for c in ids) + track['offset_seconds'],
                max(cues[c]['end_ms'] / 1000 for c in ids) + track['offset_seconds']]
    out = {}
    for u in parsing['units']:
        if u['role'] in SPOKEN:
            e = expressions[u['expression_id']]
            out[e['id']] = {'expression': e, 'text': span_text(track, e['spans']), 'role': u['role'],
                            'speaker': u['speaker'], 'window': window(e), 'display_repeats': []}
    for u in parsing['units']:
        if u['role'] == 'display_repeat':
            canonical = out[u['duplicate_of']]
            canonical['window'][1] = max(canonical['window'][1], window(expressions[u['expression_id']])[1])
            canonical['display_repeats'].append(u['expression_id'])
    return sorted(out.values(), key=lambda u: (order[u['expression']['spans'][0]['cue_id']], u['expression']['spans'][0]['start']))
