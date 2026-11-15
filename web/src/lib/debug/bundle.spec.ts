import { afterEach, describe, expect, it, vi } from 'vitest';
import { resolve, watch, type Item, type Manifest, type StageFile, type Track } from './bundle';

const item = (id: string, text: string): Item => ({ id, t0: 0, t1: 0, text, attrs: {}, from: [] });
const words = (id: string, items: Item[]): Track => ({ id, name: 'words', kind: 'interval', items });
const file = (stage: string, tracks: Track[]): StageFile =>
	({ stage, variant: 'transcript', translation: null, tracks, matchings: [], data: {} });

describe('resolve', () => {
	const stages = [
		file('transcribe', [words('transcript.src.lines', [item('3', 'a line')])]),
		file('align', [{ id: 'audio.level', name: 'level', kind: 'level', step_ms: 20, values: [0.1] },
			words('transcript.src.words', [item('2', '今日'), item('3', 'は')])])
	];

	it('finds an item by its reference in whichever stage file has its track', () => {
		expect(resolve(stages, 'transcript.src.words/3')?.text).toBe('は');
		expect(resolve(stages, 'transcript.src.lines/3')?.text).toBe('a line');
	});

	it('is undefined for an item, track or reference that isn’t there', () => {
		expect(resolve(stages, 'transcript.src.words/4')).toBeUndefined();
		expect(resolve(stages, 'transcript.gloss.words/3')).toBeUndefined();
		expect(resolve(stages, 'audio.level/0')).toBeUndefined();
		expect(resolve(stages, 'transcript.src.words')).toBeUndefined();
	});
});

describe('watch', () => {
	afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });
	// A server whose manifest says each of `states` in turn (the last one from then on), counting reads.
	const serve = (states: Manifest['state'][]) => {
		const reads: string[] = [];
		vi.stubGlobal('fetch', vi.fn(async (url: string) => {
			const state = states[Math.min(reads.length, states.length - 1)];
			reads.push(url);
			return new Response(JSON.stringify({ run: 'r', n: 1, state }), { status: 200 });
		}));
		return reads;
	};

	it('reads the manifest every second while the run is going, and stops when it ends', async () => {
		vi.useFakeTimers();
		const reads = serve(['running', 'running', 'done']), seen: string[] = [];
		watch('r', (m) => { seen.push(m.state); });
		await vi.advanceTimersByTimeAsync(0);
		expect(seen).toEqual(['running']);
		await vi.advanceTimersByTimeAsync(5000);
		expect(seen).toEqual(['running', 'running', 'done']);
		expect(reads).toEqual(Array(3).fill('http://127.0.0.1:3298/runs/r/bundle/manifest.json'));
	});

	it('waits for the last manifest to be taken in before reading again, and reads nothing once stopped', async () => {
		vi.useFakeTimers();
		const reads = serve(['running']);
		let release = () => {};
		const stop = watch('r', () => new Promise<void>((r) => { release = r; }));
		await vi.advanceTimersByTimeAsync(5000);
		expect(reads.length).toBe(1);
		release();
		await vi.advanceTimersByTimeAsync(1000);
		expect(reads.length).toBe(2);
		stop();
		release();
		await vi.advanceTimersByTimeAsync(5000);
		expect(reads.length).toBe(2);
	});

	it('stops at a run that isn’t there', async () => {
		vi.useFakeTimers();
		let reads = 0;
		vi.stubGlobal('fetch', vi.fn(async () => { reads++; return new Response('', { status: 404 }); }));
		const errors: unknown[] = [];
		watch('gone', () => {}, (e) => errors.push(e));
		await vi.advanceTimersByTimeAsync(5000);
		expect(reads).toBe(1);
		expect(errors.length).toBe(1);
	});
});
