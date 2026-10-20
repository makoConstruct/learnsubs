"""Audio-only transcription, independent of native text and subtitle boundaries."""
import hashlib
import io
import json
import math
import subprocess
import wave
from copy import deepcopy
from pathlib import Path

from .schema import digest, envelope, load_json, require, seal, validate_sample, write_bytes


def save_record(path, value):
    value = seal(value)
    write_bytes(Path(path), json.dumps(value, ensure_ascii=False, sort_keys=True, indent=2, allow_nan=False).encode())
    return value


def extract_audio(media: Path, destination: Path, *, stream: int, origin: float, duration: float,
                  media_sha256: str):
    """Caller supplies the intake fingerprint; verify before touching the extraction cache."""
    from .corpus import _fingerprint
    require(_fingerprint(media)[0] == media_sha256, 'audio.media', 'media changed since intake')
    require(type(stream) is int and stream >= 0 and origin >= 0 and duration > 0, 'audio.selection')
    identity = {'media_sha256': media_sha256, 'stream': stream, 'origin': origin,
                'duration': duration, 'codec': 'pcm_s16le/16000/mono', 'version': 1}
    folder = Path(destination) / digest(identity)
    folder.mkdir(parents=True, exist_ok=True)
    wav = folder / 'audio.wav'
    info = folder / 'audio.json'
    if not info.exists():
        pcm = subprocess.run(['ffmpeg', '-v', 'error', '-ss', str(origin), '-i', str(media),
            '-t', str(duration), '-map', f'0:{stream}', '-ac', '1', '-ar', '16000',
            '-c:a', 'pcm_s16le', '-f', 's16le', '-'], check=True, capture_output=True).stdout
        buffer = io.BytesIO()
        with wave.open(buffer, 'wb') as output:
            output.setparams((1, 2, 16000, 0, 'NONE', 'not compressed'))
            output.writeframes(pcm)
        audio = buffer.getvalue()
        write_bytes(wav, audio)
        save_record(info, {**identity, 'path': str(wav.resolve()), 'sha256': hashlib.sha256(audio).hexdigest()})
    result = load_json(info)
    require(result['digest'] == digest(result), 'audio.cache')
    require(result['sha256'] == hashlib.sha256(wav.read_bytes()).hexdigest(), 'audio.cache', 'audio changed')
    return result


def wav_slice(wav: Path, start, end):
    with wave.open(str(wav), 'rb') as source:
        rate = source.getframerate()
        require(source.getnchannels() == 1 and rate == 16000 and source.getsampwidth() == 2, 'audio', 'expected mono 16k PCM16')
        source.setpos(round(start * rate))
        frames = source.readframes(round((end - start) * rate))
        output = io.BytesIO()
        with wave.open(output, 'wb') as destination:
            destination.setparams(source.getparams())
            destination.writeframes(frames)
        return output.getvalue()


def merge_transcripts(chunks, *, origin):
    merged = {'segments': [], 'words': [], 'invalid_intervals': [], 'failures': []}
    for index, chunk in enumerate(chunks):
        response = chunk.get('response')
        if chunk.get('status') != 'ok' or not isinstance(response, dict) or 'error' in response or 'invalid_json' in response:
            merged['failures'].append({'chunk': index, 'reason': 'provider failure'})
            continue
        if 'text' in response and not isinstance(response['text'], str):
            merged['failures'].append({'chunk': index, 'reason': 'invalid text'})
        for kind, textkey in (('segments', 'text'), ('words', 'word')):
            values = response.get(kind, [])
            if not isinstance(values, list):
                merged['failures'].append({'chunk': index, 'reason': f'invalid {kind}'})
                continue
            for value in values:
                if not isinstance(value, dict):
                    merged['invalid_intervals'].append({'chunk': index, 'kind': kind, 'value': value})
                    continue
                a, b = value.get('start'), value.get('end')
                if kind == 'words' and value.get('type') in ('audio_event', 'spacing'):
                    # These provider records are provenance, not speech anchors. Some spacing
                    # tokens have zero duration or no times at all. Keep them in provider order.
                    event = {**value, 'chunk': index}
                    for key in ('start', 'end'):
                        t = value.get(key)
                        if type(t) in (int, float) and math.isfinite(t):
                            event[key] = round(origin + chunk['start'] + t, 3)
                    merged[kind].append(event)
                    continue
                valid = all(type(t) in (int, float) and math.isfinite(t) for t in (a, b))
                valid = valid and 0 <= a < b <= chunk['end'] - chunk['start'] + .05
                valid = valid and isinstance(value.get(textkey), str) and bool(value[textkey].strip())
                if not valid:
                    merged['invalid_intervals'].append({'chunk': index, 'kind': kind, 'value': value})
                    continue
                merged[kind].append({**value, 'start': round(origin + chunk['start'] + a, 3),
                                     'end': round(origin + chunk['start'] + b, 3), 'chunk': index})
        if (not response.get('segments') and not response.get('words')
                and isinstance(response.get('text'), str) and response['text'].strip()):
            merged['failures'].append({'chunk': index, 'reason': 'text returned without segment timestamps; no invented times'})
    return merged


def audio_chunks(audio):
    """Complete audio coverage, <=25s chunks cut at quiet points after 15s."""
    import numpy as np
    duration = len(audio) / 16000
    rms = np.sqrt((audio[:len(audio) // 1600 * 1600].reshape(-1, 1600) ** 2).mean(1))
    chunks, start = [], 0.0
    while duration - start > 25:
        lo, hi = int((start + 15) * 10), int((start + 25) * 10)
        end = (lo + int(np.argmin(rms[lo:hi]))) / 10
        chunks.append((start, end))
        start = end
    if start < duration:
        chunks.append((start, duration))
    return chunks


def transcription_cache_key(record):
    keys = ('audio_sha256', 'origin', 'language', 'model', 'chunking', 'version',
            'request_options')
    return digest({key: record[key] for key in keys if key in record})


def transcribe_audio(wav: Path, destination: Path, provider, *, origin: float, language: str,
                     chunking='quiet-cuts'):
    import numpy as np
    require(chunking in ('quiet-cuts', 'whole-clip'), 'transcription.chunking')
    audio_hash = hashlib.sha256(wav.read_bytes()).hexdigest()
    identity = {'audio_sha256': audio_hash, 'origin': origin, 'language': language,
                'model': provider.model, 'chunking': ('full-audio-quiet-cuts-v4' if chunking == 'quiet-cuts'
                                                   else 'full-audio-whole-clip-v2'), 'version': 1,
                'request_options': provider.transcription_options(language=language)}
    output = Path(destination) / f'{transcription_cache_key(identity)}.json'
    if output.exists():
        value = load_json(output)
        envelope(value, 'transcription')
        return value
    with wave.open(str(wav), 'rb') as source:
        require(source.getnchannels() == 1 and source.getframerate() == 16000
                and source.getsampwidth() == 2, 'audio', 'expected mono 16k PCM16')
        duration = source.getnframes() / source.getframerate()
        pcm = np.frombuffer(source.readframes(source.getnframes()), dtype='<i2').astype(np.float32) / 32768
    bounds = audio_chunks(pcm) if chunking == 'quiet-cuts' else [(0., duration)]
    chunks = []
    for a, b in bounds:
        print(f'  ASR audio-only chunk {a:.2f}–{b:.2f}', flush=True)
        result = provider.transcribe(wav_slice(wav, a, b), language=language)
        chunks.append({'start': a, 'end': b, 'provider_digest': result['digest'],
                       'status': result['status'], 'response': result['response']})
    return save_record(output, {'format': 'learnsubs-quality-transcription', 'version': 1,
        **identity, 'duration': duration, 'chunks': chunks,
        'speech_detection': 'not_run',
        **merge_transcripts(chunks, origin=origin)})


def transcription_sample(original, transcription):
    """A separate source revision; no native text, cues, readings or parsing leaks."""
    validate_sample(original)
    scene = original['scene']
    cues, selected, context = [], [], []
    for i, segment in enumerate(transcription['segments']):
        cue = {'id': f'asr-{i}', 'start_ms': segment['start'] * 1000,
               'end_ms': segment['end'] * 1000, 'raw': segment['text'], 'text': segment['text']}
        cues.append(cue)
        if segment['end'] > scene['start'] and segment['start'] < scene['end']:
            selected.append(cue['id'])  # include whole boundary segments, never truncate text
        else:
            context.append(cue['id'])
    track = {'sha256': transcription['digest'], 'provenance': 'generated', 'offset_seconds': 0,
             'parser': 'audio-only-asr-segments-v1', 'generation': {'transcription': transcription['digest']},
             'selected_cue_ids': selected, 'context_cue_ids': context, 'cues': cues}
    candidate = deepcopy(original)
    candidate.pop('parent_revision', None)
    candidate['sample_id'] += '-asr-only'
    candidate['tracks']['native'] = track
    candidate['eligibility'] = {'status': 'unreviewed', 'reviewer': '',
                               'note': 'ASR candidate; not a native-text reference.'}
    candidate = seal(candidate)
    validate_sample(candidate)
    return candidate
