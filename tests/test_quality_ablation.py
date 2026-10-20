import unittest
from quality_helpers import sample, annotation, changed
from learnsubs.quality.ablation import compare_arm, paginate


def parsing(s,a):
    return {'sample_revision':s['revision'],'annotation_digest':a['digest'],'notes':[],
            'units':[{'expression_id':e['id'],'role':'dialogue','speaker':None,'duplicate_of':None,'note':''}
                     for e in a['native_expressions']]}


class AblationTests(unittest.TestCase):
    def test_fully_unscorable_content_has_undefined_scores(self):
        from learnsubs.quality.ablation import metric
        self.assertIsNone(metric(set(),set())['f1'])
        self.assertIsNone(metric(set(),{1})['recall'])

    def test_identical_candidate_and_missing_candidate_are_accounted_for(self):
        s,a = sample(),annotation()
        p = parsing(s,a)
        report = compare_arm(s,a,p,s,a,p)
        self.assertEqual(report['semantic_exact']['recall'], 1)
        self.assertEqual(report['source']['deletions'], 0)
        report = compare_arm(s,a,p,s,None,None)
        self.assertEqual(report['semantic_exact']['recall'], 0)
        self.assertEqual(report['status'], 'missing_prediction')

    def test_asr_substitution_is_not_corrected_into_reference(self):
        s,a=sample(),annotation()
        c=changed(s, lambda v: v['tracks']['native']['cues'][0].update(text='火',raw='火'))
        b=annotation(c)
        report=compare_arm(s,a,parsing(s,a),c,b,parsing(c,b))
        self.assertEqual(report['source']['substitutions'], 1)
        self.assertEqual(report['semantic_exact']['recall'], .5)
        self.assertEqual(report['semantic_exact']['precision'], .5)
        self.assertEqual(len(report['occurrence_map']), 1)

    def test_phrase_pagination_records_repeat_without_mutating_links(self):
        s,a=sample(),annotation()
        timing={'units':[{'expression_id':'n0','subtitle_window':{'interval':[0,1]}},
                         {'expression_id':'n1','subtitle_window':{'interval':[1,2]}}]}
        pages=paginate(s,a,parsing(s,a),timing,max_units=1)
        self.assertEqual(len(pages['pages']),2)
        self.assertEqual(pages['pages'][0]['native'], ['n0'])
        self.assertEqual(pages['pages'][1]['target'], ['t1'])
