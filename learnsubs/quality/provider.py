"""Metered, immutable OpenRouter requests for private quality experiments.

The dollar limit is a stop threshold, not a provider-enforced charge ceiling.
One completed call may exceed it. Missing billing or an interrupted call prevents
new paid requests; cached responses remain readable. No automatic POST retries.
"""
import base64
import fcntl
import hashlib
import json
import math
from pathlib import Path

import httpx

from ..credentials import api_key
from .schema import digest, envelope, load_json, require, seal, write_bytes

BASE = 'https://openrouter.ai/api/v1/'


class BudgetStopped(ValueError):
    pass


class OpenRouter:
    def __init__(self, root: Path, *, model: str, max_cost: float, max_calls: int,
                 client: httpx.Client, key=api_key):
        require(isinstance(model, str) and '/' in model, 'model', 'use a provider model ID')
        require(type(max_cost) in (int, float) and math.isfinite(max_cost) and max_cost > 0,
                'max_cost', 'positive finite dollar stop threshold required')
        require(type(max_calls) is int and max_calls > 0, 'max_calls')
        self.root, self.model = Path(root), model
        self.max_cost, self.max_calls = max_cost, max_calls
        self.client, self.key = client, key
        self.root.mkdir(parents=True, exist_ok=True)

    def summary(self):
        starts = list(self.root.glob('*.started.json'))
        cost, unknown, completed = 0.0, 0, 0
        for start in starts:
            result_path = start.with_name(start.name.replace('.started.json', '.result.json'))
            if not result_path.exists():
                unknown += 1
                continue
            result = load_json(result_path)
            envelope(result, 'provider-result')
            completed += 1
            if result['cost_usd'] is None:
                unknown += 1
            else:
                cost += result['cost_usd']
        return {'attempted_calls': len(starts), 'completed_calls': completed,
                'known_cost_usd': cost, 'unknown_billing_calls': unknown}

    def _call(self, endpoint, payload, identity):
        request = {'endpoint': endpoint, 'model': self.model, **identity}
        request_id = digest(request)
        result_path = self.root / f'{request_id}.result.json'
        # Serialize reservation + call so concurrent runners cannot overrun limits.
        with (self.root / '.lock').open('a') as lock:
            fcntl.flock(lock, fcntl.LOCK_EX)
            if result_path.exists():
                result = load_json(result_path)
                envelope(result, 'provider-result')
                require(result['request'] == request, 'cache', 'request identity mismatch')
                return result
            summary = self.summary()
            if summary['unknown_billing_calls']:
                raise BudgetStopped('Unknown billing or unfinished request: reconcile the provider ledger before further paid calls.')
            if summary['attempted_calls'] >= self.max_calls or summary['known_cost_usd'] >= self.max_cost:
                raise BudgetStopped('Configured call/cost stop threshold reached.')
            key = self.key()  # resolve before reservation; never store headers or exception text
            write_bytes(self.root / f'{request_id}.started.json', json.dumps(request, sort_keys=True).encode())
            response, error, status = None, None, 'failed'
            try:
                r = self.client.post(BASE + endpoint, json={'model': self.model, **payload},
                                     headers={'Authorization': f'Bearer {key}'})
                # A provider error may echo input. Redact credential values defensively.
                body = r.text.replace(key, '[REDACTED]')
                try:
                    response = json.loads(body)
                except ValueError:
                    response = {'invalid_json': body}
                if r.is_success and isinstance(response, dict) and 'error' not in response and 'invalid_json' not in response:
                    status = 'ok'
                else:
                    error = f'HTTP {r.status_code} or invalid provider response'
            except httpx.HTTPError as exc:
                error = type(exc).__name__  # exception repr can contain secrets or request bodies
            usage = response.get('usage', {}) if isinstance(response, dict) else {}
            cost = usage.get('cost') if isinstance(usage, dict) else None
            if type(cost) not in (int, float) or not math.isfinite(cost) or cost < 0:
                cost = None
            result = seal({'format': 'learnsubs-quality-provider-result', 'version': 1,
                           'request': request, 'status': status, 'error': error,
                           'response': response, 'cost_usd': cost})
            write_bytes(result_path, json.dumps(result, ensure_ascii=False, sort_keys=True,
                                               allow_nan=False, indent=2).encode())
            return result

    def transcription_options(self, *, language: str):
        options = {'language': language, 'response_format': 'verbose_json',
                   'timestamp_granularities': ['word', 'segment']}
        if self.model == 'microsoft/mai-transcribe-2':
            options['provider'] = {'options': {'azure': {'enhancedMode': {
                'modelOptions': {'transcribeStyle': 'verbatim'}}}}}
        return options

    def transcribe(self, audio: bytes, *, language: str):
        options = self.transcription_options(language=language)
        return self._call('audio/transcriptions',
                          {**options, 'input_audio': {'data': base64.b64encode(audio).decode(), 'format': 'wav'}},
                          {**options, 'audio_sha256': hashlib.sha256(audio).hexdigest()})

    def chat(self, messages, settings):
        require(type(settings.get('max_tokens')) is int and settings['max_tokens'] > 0,
                'max_tokens', 'explicit output limit required')
        require(set(settings) <= {'max_tokens', 'temperature', 'seed', 'reasoning'}, 'settings')
        payload = {'messages': messages, **settings, 'response_format': {'type': 'json_object'}}
        return self._call('chat/completions', payload, payload)
