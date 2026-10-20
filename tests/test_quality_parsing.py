import unittest
from copy import deepcopy

from quality_helpers import sample, annotation, changed
from learnsubs.quality.parsing import validate_parsing, spoken_units


class ParsingTests(unittest.TestCase):
    def test_stored_parsing_digest_is_verified(self):
        from learnsubs.quality.schema import seal
        s,a=sample(),annotation()
        p=seal({'sample_revision':s['revision'],'annotation_digest':a['digest'],'notes':[],
            'units':[{'expression_id':e['id'],'role':'dialogue','speaker':None,'duplicate_of':None,'note':''}
                     for e in a['native_expressions']]})
        validate_parsing(s,a,p)
        p['units'][0]['speaker']='changed speaker'
        with self.assertRaises(ValueError):
            validate_parsing(s,a,p)

    def test_display_repeat_is_not_a_second_spoken_occurrence(self):
        s = sample()
        a = annotation(s)
        a['native_expressions'][1]['kind'] = 'annotation'
        a['associations'] = a['associations'][:1]
        a['dispositions'] = [{'side':'native','expressions':['n1'],'reason':'non_dialogue'},
                             {'side':'target','expressions':['t1'],'reason':'added'}]
        from learnsubs.quality.schema import seal
        a = seal(a)
        p = {'sample_revision':s['revision'], 'annotation_digest':a['digest'], 'notes':[], 'units':[
            {'expression_id':'n0','role':'dialogue','speaker':None,'duplicate_of':None,'note':''},
            {'expression_id':'n1','role':'display_repeat','speaker':None,'duplicate_of':'n0','note':''}]}
        validate_parsing(s,a,p)
        self.assertEqual([u['expression']['id'] for u in spoken_units(s,a,p)], ['n0'])
        self.assertEqual(spoken_units(s,a,p)[0]['window'], [0,2])
        p['units'][1]['duplicate_of'] = 'n1'
        with self.assertRaises(ValueError):
            validate_parsing(s,a,p)

    def test_missing_parsing_units_and_wrong_digest_rejected(self):
        s,a = sample(),annotation()
        for p in ({'sample_revision':s['revision'],'annotation_digest':a['digest'],'units':[],'notes':[]},
                  {'sample_revision':s['revision'],'annotation_digest':'0'*64,'units':[],'notes':[]}):
            with self.assertRaises(ValueError):
                validate_parsing(s,a,p)
