"""Production SDH normalization must preserve spoken repeats and cue provenance."""
import tempfile
import unittest
from pathlib import Path

import pysubs2

from learnsubs import ingest
from learnsubs import langs
from learnsubs.text import load_cues
from learnsubs.timings import export, rebuild

LANG = langs.get("ja")


class SDHTests(unittest.TestCase):
    def convert(self, events):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        directory = Path(temp.name)
        subs = pysubs2.SSAFile()
        subs.events = [pysubs2.SSAEvent(start=a, end=b, text=t) for a, b, t in events]
        source = directory / 'native.srt'
        subs.save(str(source))
        original = source.read_bytes()
        ingest.as_srt(source, directory / 'src.srt', lang=LANG)
        self.assertEqual(source.read_bytes(), original)
        return directory, load_cues(directory / 'src.srt', LANG.clean)

    def test_repositioned_speaker_text_is_one_utterance_with_its_full_window(self):
        directory, cues = self.convert([
            (175259, 176593, '（荒巻）これはこれは\\N（ボルガレナ）\\Nうん… うん？'),
            (176594, 178262, '{\\an8}（ボルガレナ）\\Nうん… うん？'),
            (176677, 181514, '極東通商代表部に'),
        ])
        self.assertEqual([(c.start, c.end, c.text) for c in cues], [
            (175259, 176593, 'これはこれは'),
            (175259, 178262, 'うん… うん？'),
            (176677, 181514, '極東通商代表部に'),
        ])
        (directory / 'tr.srt').write_text('1\n00:02:55,000 --> 00:02:58,500\nWell?\n')
        units = [{'id': 0, 'start': 175.259, 'end': 178.262,
                  'src_words': [{'cue': 1, 'surface': 'うん…', 'start': 176.8, 'end': 177.6},
                                {'cue': 1, 'surface': 'うん？', 'start': 178.1, 'end': 178.2}],
                  'tr_words': [{'cue': 0, 'surface': 'Well?'}]}]
        result, misses = export(directory, LANG, units, {}, with_text=True)
        self.assertEqual(misses, [])
        refs = result['translations'][0]['units'][0]['src']
        self.assertEqual([rebuild(result['source']['texts'][r[0]], r[1]) for r in refs],
                         ['うん…', 'うん？'])

    def test_adjacent_repeated_utterances_are_not_display_deduplicated(self):
        _, cues = self.convert([(0, 1000, '（甲）うん'), (1001, 2000, '（甲）うん'),
                                (2100, 3000, '（乙）うん')])
        self.assertEqual([c.text for c in cues], ['うん', 'うん', 'うん'])

    def test_inline_sound_annotation_does_not_split_one_speakers_sentence(self):
        for gap in ['', '\\N']:
            with self.subTest(gap=gap):
                _, cues = self.convert([(0, 2000, f'（甲）僕は{gap}（せき）大丈夫')])
                self.assertEqual(len(cues), 1)
                self.assertEqual(cues[0].text.replace('　', ''), '僕は大丈夫')

    def test_same_text_by_different_explicit_speakers_is_not_merged(self):
        _, cues = self.convert([(0, 1000, '（甲）うん'), (500, 1500, '（乙）うん')])
        self.assertEqual(len(cues), 2)
