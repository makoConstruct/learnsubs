"""Experimental, file-based ASR timing and untimed native context. No production entry point."""
import argparse
import hashlib
import json
import sys
from pathlib import Path

from .__main__ import private_root
from .audio import save_record
from .context import apply_context, model_data, prepare_inputs, validate_answer
from .schema import load_json, require, seal, validate_sample


def code_identity():
    package = Path(__file__).parent
    files = [package/'context.py', Path(__file__), *sorted((package/'langs').glob('*.py'))]
    return {str(p.relative_to(package)): hashlib.sha256(p.read_bytes()).hexdigest() for p in files}


def acoustic_inputs(path, transcript):
    """Bounded mode alone loads the aligner's model locally. Never borrow subtitle display windows."""
    require(path is not None, 'timing.audio', '--audio is required for bounded alignment')
    require(hashlib.sha256(path.read_bytes()).hexdigest() == transcript.get('audio_sha256'),
            'timing.audio', 'audio must match the transcript fingerprint')
    from types import SimpleNamespace
    import soundfile as sf
    from ..align import make_aligner
    audio, rate = sf.read(path, dtype='float32')
    require(rate == 16000 and audio.ndim == 1, 'timing.audio', 'expected mono 16 kHz')
    require(abs(len(audio)/rate - transcript['duration']) <= 1/rate, 'timing.duration')
    aligner = make_aligner(SimpleNamespace(code='ja'), remote=False)
    # The units' words are only known later (context.refine), so the table keeps every column.
    emissions, frame_s = aligner.emissions(audio, list(range(aligner.spec.outputs)))
    package = Path(__file__).parents[1]
    code = hashlib.sha256()
    for file in ('align.py', 'ctc/engine.py', 'ctc/streams/written.py'):
        code.update(package.joinpath(file).read_bytes())
    provenance = {'model': aligner.spec.hf_id, 'revision': aligner.spec.revision, 'align_code_sha256': code.hexdigest()}
    return aligner, emissions, frame_s, provenance


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('command', choices=('request', 'apply'))
    parser.add_argument('--transcript', type=Path, required=True)
    parser.add_argument('--sample', type=Path, help='Native sample from the quality corpus; its text is optional context')
    parser.add_argument('--output', type=Path, required=True)
    parser.add_argument('--answer', type=Path, help='Raw expression JSON answering a context request')
    parser.add_argument('--strategy', choices=('asr', 'bounded'), default='asr')
    parser.add_argument('--audio', type=Path)
    parser.add_argument('--max-shift', type=float)
    parser.add_argument('--min-score', type=float)
    args = parser.parse_args(argv)
    try:
        private_root(args.output.parent)
        transcript = load_json(args.transcript)
        sample = load_json(args.sample) if args.sample else {'language': transcript['language']}
        if args.sample:
            validate_sample(sample)
        data = prepare_inputs(sample, transcript, native=args.sample is not None)
        code = code_identity()
        if args.command == 'request':
            require(data['enrichment_supported'], 'context.unsupported',
                    'native enrichment requests currently support Japanese only; ASR timing supports other languages')
            prompt = Path(__file__).with_name('prompts').joinpath('ja-context-v1.txt').read_text()
            record = {'format': 'learnsubs-quality-context-request', 'version': 1,
                      'experimental': True, 'input_digest': seal(data)['digest'], 'transcription': data['transcription'],
                      'native_sample': data['native_sample'],
                      'language': data['language'], 'code': code,
                      'prompt_sha256': hashlib.sha256(prompt.encode()).hexdigest(),
                      'messages': [{'role': 'system', 'content': prompt},
                                   {'role': 'user', 'content': json.dumps(model_data(data), ensure_ascii=False)}]}
        else:
            answer = load_json(args.answer) if args.answer else None
            validated = validate_answer(data, answer) if answer is not None else None
            acoustic, kwargs = None, {}
            if args.strategy == 'bounded':
                # Validate configuration before loading a large model.
                from .context import choose_timings
                require(args.max_shift is not None and args.min_score is not None, 'context.limits',
                        '--max-shift and --min-score are required for bounded alignment')
                choose_timings([], {}, origin=data['origin'], duration=data['duration'],
                               max_shift=args.max_shift, min_score=args.min_score)
                aligner, emissions, frame_s, acoustic = acoustic_inputs(args.audio, transcript)
                kwargs = dict(aligner=aligner, emissions=emissions, frame_s=frame_s,
                              max_shift=args.max_shift, min_score=args.min_score)
            units = apply_context(data, answer, strategy=args.strategy, **kwargs)
            record = {'format': 'learnsubs-quality-context-timing', 'version': 1,
                      'experimental': True, 'reference_status': 'candidate', 'input': data, 'code': code,
                      'strategy': args.strategy, 'max_shift': args.max_shift, 'min_score': args.min_score,
                      'answer_digest': seal(answer)['digest'] if answer is not None else None,
                      'acoustic': acoustic, 'units': units,
                      'unmatched_native': validated['unmatched_native'] if validated else []}
        save_record(args.output, record)
        print(args.output)
        return 0
    except (OSError, ValueError, KeyError, TypeError) as exc:
        print(f'Experimental timing: {exc}', file=sys.stderr)
        return 1


if __name__ == '__main__':
    raise SystemExit(main())
