import { beforeEach, expect, test, vi } from 'vitest';
import type { AudioSample, InputAudioTrack } from 'mediabunny';
import { audioSamples } from './audio-samples';

const { samples } = vi.hoisted(() => ({ samples: vi.fn() }));
vi.mock('mediabunny', () => ({ AudioSampleSink: class { samples = samples; } }));
const track = { codec: 'eac3' } as InputAudioTrack;
const invalid = () => new Error('Decode failed with error code -1094995529.');
const sample = (timestamp: number) => ({ timestamp, duration: 0.032, close: vi.fn() }) as unknown as AudioSample;
beforeEach(() => samples.mockReset());

test('recovers a cold Dolby decoder without emitting preroll or shifting audio', async () => {
	const preroll = sample(9.95), overlap = sample(9.99), following = sample(10.022);
	samples.mockImplementationOnce(async function* () { throw invalid(); });
	samples.mockImplementationOnce(async function* () { yield preroll; yield overlap; yield following; });
	const result: AudioSample[] = [];
	for await (const value of audioSamples(track, 10, 11, () => {})) result.push(value);
	expect(result).toEqual([overlap, following]);
	expect(preroll.close).toHaveBeenCalledOnce();
	expect(overlap.close).not.toHaveBeenCalled(); // Ownership passes to the caller.
	expect(samples.mock.calls[1][0]).toBeLessThan(10);
	expect(samples.mock.calls[1][1]).toBe(11);
});

test.each(['aac', 'eac3'])('does not hide a failure after emitting %s audio', async (codec) => {
	const first = sample(10);
	samples.mockImplementation(async function* () { yield first; throw invalid(); });
	const result: AudioSample[] = [];
	await expect(async () => {
		for await (const value of audioSamples({ codec } as InputAudioTrack, 10, 11, () => {})) result.push(value);
	}).rejects.toThrow('Decode failed');
	expect(result).toEqual([first]);
	expect(samples).toHaveBeenCalledOnce();
});

test('bounds retries for genuinely undecodable Dolby audio', async () => {
	samples.mockImplementation(async function* () { throw invalid(); });
	await expect(async () => {
		for await (const value of audioSamples(track, 10, 11, () => {})) value.close();
	}).rejects.toThrow('Decode failed');
	expect(samples.mock.calls.length).toBeGreaterThan(1);
	expect(samples.mock.calls.length).toBeLessThanOrEqual(6);
	expect(samples.mock.calls.every(([start]) => start >= 0)).toBe(true);
});

test('does not retry unrelated errors or seek before the start of the file', async () => {
	samples.mockImplementation(async function* () { throw new Error('Read failed'); });
	await expect(async () => {
		for await (const value of audioSamples(track, 10, 11, () => {})) value.close();
	}).rejects.toThrow('Read failed');
	expect(samples).toHaveBeenCalledOnce();
	samples.mockClear().mockImplementation(async function* () { throw invalid(); });
	await expect(async () => {
		for await (const value of audioSamples(track, 0, 1, () => {})) value.close();
	}).rejects.toThrow('Decode failed');
	expect(samples).toHaveBeenCalledOnce();
});

test('cancellation closes a decoded sample and stops recovery', async () => {
	const value = sample(10);
	let cancelled = false;
	samples.mockImplementation(async function* () { cancelled = true; yield value; });
	await expect(async () => {
		for await (const item of audioSamples(track, 10, 11, () => {
			if (cancelled) throw new DOMException('Replaced', 'AbortError');
		})) item.close();
	}).rejects.toThrow('Replaced');
	expect(value.close).toHaveBeenCalledOnce();
	expect(samples).toHaveBeenCalledOnce();
});
