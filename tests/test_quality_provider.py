import tempfile
import unittest
import json
from pathlib import Path

import httpx

from learnsubs.quality.provider import OpenRouter, BudgetStopped


class ProviderTests(unittest.TestCase):
    def test_mai_requests_verbatim_word_timestamps_and_records_options(self):
        with tempfile.TemporaryDirectory() as d:
            def send(request):
                body = json.loads(request.content)
                self.assertEqual(body['model'], 'microsoft/mai-transcribe-2')
                self.assertEqual(body['response_format'], 'verbose_json')
                self.assertEqual(body['timestamp_granularities'], ['word', 'segment'])
                self.assertEqual(body['provider']['options']['azure']['enhancedMode']['modelOptions'],
                                 {'transcribeStyle': 'verbatim'})
                self.assertNotIn('prompt', body)
                return httpx.Response(200, json={'segments': [], 'words': [], 'usage': {'cost': .001}})
            with httpx.Client(transport=httpx.MockTransport(send)) as client:
                provider = OpenRouter(Path(d), model='microsoft/mai-transcribe-2',
                                      max_cost=1, max_calls=1, client=client, key=lambda: 'test-key')
                result = provider.transcribe(b'wav', language='ja')
                self.assertEqual(result['request']['provider']['options']['azure']['enhancedMode']
                                 ['modelOptions']['transcribeStyle'], 'verbatim')

    def test_cache_binds_model_and_payload_and_does_not_repeat_paid_calls(self):
        with tempfile.TemporaryDirectory() as d:
            calls = []
            def send(request):
                calls.append(request)
                return httpx.Response(200, json={'text': '水', 'usage': {'cost': 0.01}})
            with httpx.Client(transport=httpx.MockTransport(send)) as client:
                p = OpenRouter(Path(d), model='test/asr', max_cost=0.02, max_calls=2,
                               client=client, key=lambda: 'secret-value')
                a = p.transcribe(b'audio', language='ja')
                self.assertEqual(p.transcribe(b'audio', language='ja')['digest'], a['digest'])
                p.transcribe(b'other audio', language='ja')
                with self.assertRaises(BudgetStopped):
                    p.transcribe(b'third', language='ja')
                self.assertEqual(len(calls), 2)
                self.assertEqual(a['request']['audio_sha256'].__len__(), 64)
                self.assertNotIn('secret-value', ''.join(f.read_text() for f in Path(d).rglob('*.json')))

    def test_unknown_cost_and_network_failure_stop_subsequent_paid_calls_across_restart(self):
        for failure in (False, True):
            with self.subTest(failure=failure), tempfile.TemporaryDirectory() as d:
                def send(request):
                    if failure:
                        raise httpx.ReadTimeout('secret-value', request=request)
                    return httpx.Response(200, json={'text': '水'})
                with httpx.Client(transport=httpx.MockTransport(send)) as client:
                    p = OpenRouter(Path(d), model='test/asr', max_cost=1, max_calls=10,
                                   client=client, key=lambda: 'secret-value')
                    result = p.transcribe(b'audio', language='ja')
                    self.assertEqual(result['status'], 'failed' if failure else 'ok')
                    p = OpenRouter(Path(d), model='test/asr', max_cost=1, max_calls=10,
                                   client=client, key=lambda: 'secret-value')
                    with self.assertRaises(BudgetStopped):
                        p.transcribe(b'new', language='ja')
                    self.assertNotIn('secret-value', ''.join(f.read_text() for f in Path(d).rglob('*.json')))

    def test_chat_requires_output_bound_and_retains_resolved_model(self):
        with tempfile.TemporaryDirectory() as d, httpx.Client(transport=httpx.MockTransport(
            lambda r: httpx.Response(200, json={'model': 'provider/resolved', 'usage': {'cost': 0.02},
                'choices': [{'finish_reason': 'stop', 'message': {'content': '{"ok":true}'}}]})
        )) as client:
            p = OpenRouter(Path(d), model='provider/requested', max_cost=1, max_calls=3,
                           client=client, key=lambda: 'secret-value')
            with self.assertRaises(ValueError):
                p.chat([{'role': 'user', 'content': 'test'}], {})
            result = p.chat([{'role': 'user', 'content': 'test'}], {'max_tokens': 100})
            self.assertEqual(result['response']['model'], 'provider/resolved')
            self.assertEqual(p.summary()['known_cost_usd'], .02)
