import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

from tests.test_quality_context import inputs
from learnsubs.quality.schema import seal


class TimingCliTests(unittest.TestCase):
    def test_asr_default_needs_no_audio_model_or_key_and_preserves_provenance(self):
        _, transcript = inputs()
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            source, output = root/'transcript.json', root/'timing.json'
            source.write_text(json.dumps(transcript))
            code = """import sys
class NoAcoustics:
    def find_spec(self, fullname, *args):
        if fullname in ('torch', 'learnsubs.align'):
            raise AssertionError('ASR mode must not load acoustic models')
sys.meta_path.insert(0, NoAcoustics())
from learnsubs.quality.timing_cli import main
raise SystemExit(main(sys.argv[1:]))
"""
            result = subprocess.run([sys.executable, '-c', code, 'apply',
                '--transcript', str(source), '--output', str(output)], capture_output=True, text=True)
            self.assertEqual(result.returncode, 0, result.stderr)
            record = json.loads(output.read_text())
            self.assertEqual(record['input']['transcription'], transcript['digest'])
            self.assertEqual(record['strategy'], 'asr')
            self.assertEqual([u['interval'] for u in record['units']], [[1., 1.5], [1.6, 2.]])
            self.assertTrue(record['experimental'])

    def test_untimed_context_request_and_unsupported_language(self):
        from tests.quality_helpers import sample as corpus_sample
        _, transcript = inputs()
        sample = corpus_sample()
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            source, native, output = root/'transcript.json', root/'sample.json', root/'request.json'
            source.write_text(json.dumps(transcript))
            native.write_text(json.dumps(sample))
            command = [sys.executable, '-m', 'learnsubs.quality.timing_cli', 'request',
                '--transcript', str(source), '--sample', str(native), '--output', str(output)]
            result = subprocess.run(command, capture_output=True, text=True)
            self.assertEqual(result.returncode, 0, result.stderr)
            request = json.loads(output.read_text())
            self.assertEqual(request['native_sample']['revision'], sample['revision'])
            data = json.loads(request['messages'][1]['content'])
            self.assertTrue(data['native'])
            self.assertTrue(all(set(w) == {'id', 'text', 'utterance'} for w in data['words']))
            source.write_text(json.dumps(seal({**transcript, 'language': 'fa'})))
            sample['language'] = 'fa'
            native.write_text(json.dumps(seal(sample)))
            result = subprocess.run(command, capture_output=True, text=True)
            self.assertNotEqual(result.returncode, 0)
            self.assertIn('unsupported', result.stderr)

            # A supplied corpus file must retain its immutable integrity.
            sample['language'] = 'ja'
            native.write_text(json.dumps({**sample, 'digest': '0' * 64}))
            result = subprocess.run(command, capture_output=True, text=True)
            self.assertNotEqual(result.returncode, 0)
            self.assertIn('digest', result.stderr)


if __name__ == '__main__':
    unittest.main()
