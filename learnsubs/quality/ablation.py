"""Paired input ablations against provisional, separately reviewed native text.

Cross-source scores are literal character-occurrence agreement diagnostics. They
are not human-verified accuracy or phonetic equivalence; orthographic differences
and boundary-segment inclusion remain visible in the source edit counts.
"""
import unicodedata
from collections import Counter

from .parsing import spoken_units
from .schema import require, span_points, seal, validate_annotation


def source_sequence(sample, annotation, parsing):
    track = sample['tracks']['native']
    cues = {c['id']:c for c in track['cues']}
    out=[]
    for u in spoken_units(sample, annotation, parsing):
        for c,i in span_points(track,u['expression']['spans']):
            ch=cues[c]['text'][i]
            if not ch.isspace():
                out.append({'point':(c,i), 'character':unicodedata.normalize('NFKC',ch),
                            'window':u['window']})
    return out


def edit_counts(reference, candidate):
    # Levenshtein edit accounting (substitution, deletion, insertion), not a
    # SequenceMatcher ratio that can hide missing or hallucinated occurrences.
    previous=[(j,0,0,j) for j in range(len(candidate)+1)]
    for i,a in enumerate(reference,1):
        current=[(i,0,i,0)]
        for j,b in enumerate(candidate,1):
            c,s,d,n=previous[j-1]
            diagonal=(c+(a!=b),s+(a!=b),d,n)
            c,s,d,n=previous[j]
            deletion=(c+1,s,d+1,n)
            c,s,d,n=current[j-1]
            insertion=(c+1,s,d,n+1)
            current.append(min((diagonal,deletion,insertion),key=lambda x:x[0]))
        previous=current
    total,s,d,i=previous[-1]
    return {'reference_characters':len(reference),'candidate_characters':len(candidate),
            'substitutions':s,'deletions':d,'insertions':i,
            'literal_character_error_ratio':total/len(reference) if reference else None}


def metric(gold,pred):
    tp=len(gold & pred)
    precision=tp/len(pred) if pred else None
    recall=tp/len(gold) if gold else None
    return {'true_positive':tp,'predicted':len(pred),'reference':len(gold),
            'precision':precision,'recall':recall,
            'f1':2*tp/(len(gold)+len(pred)) if gold or pred else None}


def occurrence_map(reference, candidate):
    """Minimum-edit monotonic alignment, breaking repeated-text ties by time.

    Only identical normalized characters are projected; substitutions never become
    correct reference text. A five-second time gate rejects distant occurrences.
    """
    dp = [[(0, 0.0)] * (len(candidate) + 1) for _ in range(len(reference) + 1)]
    steps = {}
    for i in range(1, len(reference) + 1):
        dp[i][0] = (i, 0.0)
    for j in range(1, len(candidate) + 1):
        dp[0][j] = (j, 0.0)
    for i, r in enumerate(reference, 1):
        for j, c in enumerate(candidate, 1):
            equal = r['character'] == c['character']
            distance = abs(sum(r['window']) - sum(c['window'])) / 2 if equal else 0
            previous = dp[i-1][j-1]
            options = [((previous[0] + (not equal), previous[1] + distance), 'diagonal'),
                       ((dp[i-1][j][0] + 1, dp[i-1][j][1]), 'delete'),
                       ((dp[i][j-1][0] + 1, dp[i][j-1][1]), 'insert')]
            dp[i][j], steps[i,j] = min(options, key=lambda x:x[0])
    mapping = {}
    i,j = len(reference), len(candidate)
    while i and j:
        step = steps[i,j]
        if step == 'diagonal':
            r,c = reference[i-1], candidate[j-1]
            if r['character'] == c['character'] and r['window'][0] <= c['window'][1]+5 and c['window'][0] <= r['window'][1]+5:
                mapping[c['point']] = r['point']
            i,j = i-1,j-1
        elif step == 'delete':
            i -= 1
        else:
            j -= 1
    return mapping


def compare_arm(ref_sample, reference, ref_parsing, sample, prediction, parsing, *, unresolved=()):
    validate_annotation(reference,ref_sample)
    source=source_sequence(ref_sample,reference,ref_parsing)
    candidate=source_sequence(sample,prediction,parsing) if prediction is not None else []
    require(ref_sample['tracks']['english'] == sample['tracks']['english'], 'ablation.translation', 'paired arms require identical English')
    mapping=occurrence_map(source,candidate)
    excluded={'native':set(),'target':set()}
    for region in unresolved:
        side=region['side']
        excluded[side].update(span_points(ref_sample['tracks']['native' if side=='native' else 'english'],region['spans']))
    def links(s,a,project):
        exact,pairs=set(),set()
        dropped=0
        for link in a['associations'] if a else []:
            points={}
            for side,trackname in [('native','native'),('target','english')]:
                expr={e['id']:e for e in a[side+'_expressions']}
                track=s['tracks'][trackname]
                text={c['id']:c['text'] for c in track['cues']}
                raw={p for key in link[side] for p in span_points(track,expr[key]['spans']) if not text[p[0]][p[1]].isspace()}
                if side=='native':
                    points[side]={('reference',*project[p]) if p in project else ('unmapped',*p) for p in raw}
                else:
                    points[side]=raw
            if any(('reference',*p) in points['native'] for p in excluded['native']) or points['target'] & excluded['target']:
                dropped+=1
                continue
            exact.add((link['relation'],frozenset(points['native']),frozenset(points['target'])))
            pairs.update((link['relation'],n,t) for n in points['native'] for t in points['target'])
        return exact,pairs,dropped
    ref_map={x['point']:x['point'] for x in source}
    gold,gold_pairs,gold_dropped=links(ref_sample,reference,ref_map)
    pred,pred_pairs,pred_dropped=links(sample,prediction,mapping)
    return seal({'format':'learnsubs-quality-ablation','version':1,
        'reference_sample':ref_sample['revision'],'reference_annotation':reference['digest'],
        'candidate_sample':sample['revision'],'candidate_annotation':prediction['digest'] if prediction else None,
        'status':'ok' if prediction else 'missing_prediction','reference_tier':'provisional_model_review',
        'source':edit_counts([x['character'] for x in source],[x['character'] for x in candidate]),
        'semantic_exact':metric(gold,pred),'semantic_character_pairs':metric(gold_pairs,pred_pairs),
        'excluded_reference_links':gold_dropped,'excluded_candidate_links':pred_dropped,
        'unmapped_candidate_characters':len(candidate)-len(mapping),
        'uncertain_candidate_links':sum(l['certainty']=='uncertain' for l in prediction['associations']) if prediction else 0,
        'occurrence_map':[{'candidate':list(c),'reference':list(r)} for c,r in mapping.items()],
        'limitations':['Literal text mapping does not establish phonetic equivalence or correct readings.',
                      'Whole boundary cues/ASR segments can include different context; inspect boundary edits.',
                      'Timing accuracy requires a separately audio-reviewed timing reference.']})


def paginate(sample, annotation, parsing, timing, *, max_units=12, max_seconds=8, method='subtitle_window'):
    require(type(max_units) is int and max_units>0 and max_seconds>0,'pagination.limits')
    units=spoken_units(sample,annotation,parsing)
    intervals={u['expression_id']:u[method]['interval'] for u in timing['units']}
    pages=[]
    for unit in units:
        key=unit['expression']['id']
        interval=intervals.get(key)
        # Missing time stays an explicit unplaced page, not inherited from neighbours.
        if not pages or interval is None or pages[-1]['interval'] is None or len(pages[-1]['native'])>=max_units or interval[1]-pages[-1]['interval'][0]>max_seconds:
            pages.append({'native':[],'target':[],'interval':list(interval) if interval else None,'unresolved_timing':interval is None})
        page=pages[-1]
        page['native'].append(key)
        if interval and page['interval']:
            page['interval']=[min(page['interval'][0],interval[0]),max(page['interval'][1],interval[1])]
    target_order={e['id']:i for i,e in enumerate(annotation['target_expressions'])}
    for page in pages:
        page['target']=sorted({t for a in annotation['associations'] if set(a['native']) & set(page['native']) for t in a['target']},key=target_order.get)
    counts=Counter(t for page in pages for t in page['target'])
    return {'policy':'sequential-12-units-8s-v1','max_units':max_units,'max_seconds':max_seconds,'method':method,
            'pages':pages,'repeated_target_expressions':{t:n for t,n in counts.items() if n>1},
            'note':'Phrase links are preserved; their target may repeat across pages. Unresolved timing remains unplaced.'}
