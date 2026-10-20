import { describe, expect, it } from 'vitest';
import { byteRange, streamHeaders, streamType } from './streaming';
import { matches, message, META, VIDEO, type Welcome } from './swarm';
import { MAX_FILM, MAX_META } from '../../../convex/cowatchRules';

describe('the cowatch stream the service worker serves', () => {
	it('serves only media types, never one a page could run', () => {
		for (const t of ['video/mp4', 'video/x-matroska', 'audio/ogg', 'VIDEO/WebM']) expect(streamType(t)).toBe(t.toLowerCase());
		for (const t of ['text/html', 'image/svg+xml', 'application/xhtml+xml', 'video/mp4;text/html', 'video/', 'video/mp4\r\nx: y', '', null])
			expect(streamType(t)).toBe('application/octet-stream');
		expect(streamHeaders('text/html', 0, 9, 10)).toMatchObject({
			'content-type': 'application/octet-stream', 'x-content-type-options': 'nosniff', 'content-security-policy': 'sandbox'
		});
	});

	it('answers satisfiable ranges and refuses the rest', () => {
		expect(byteRange(null, 10)).toEqual({ start: 0, end: 9, partial: false });
		expect(byteRange('bytes=2-', 10)).toEqual({ start: 2, end: 9, partial: true });
		expect(byteRange('bytes=2-50', 10)).toEqual({ start: 2, end: 9, partial: true });
		expect(byteRange('bytes=-3', 10)).toEqual({ start: 7, end: 9, partial: true });
		expect(byteRange('bytes=-30', 10)).toEqual({ start: 0, end: 9, partial: true });
		for (const r of ['bytes=5-2', 'bytes=10-', 'bytes=-0']) expect(byteRange(r, 10)).toBeNull();
		for (const size of [NaN, 0, -1, 1.5]) expect(byteRange(null, size)).toBeNull();
		const { start, end } = byteRange('bytes=3-4', 10)!;
		expect(streamHeaders('video/mp4', start, end, 10)).toMatchObject({ 'content-length': '2', 'content-range': 'bytes 3-4/10' });
	});
});

describe('a peer’s welcome', () => {
	const welcome = (sizes: unknown[], type: unknown = 'video/mp4') => ({ t: 'welcome', sizes, video: { type, name: 'film.mp4' } });

	it('is capped and typed, so a peer can’t make this one loop or allocate without bound', () => {
		expect(message(welcome([10, 2 ** 20]))).toEqual(welcome([10, 2 ** 20]));
		for (const w of [welcome([MAX_META + 1, 10]), welcome([10, MAX_FILM + 1]), welcome([10, 9e15]), welcome([10, 10], 'text/html'), welcome([10, 10], 7), welcome([0, 10])])
			expect(() => message(w)).toThrow(/invalid/);
	});

	it('must be the film the room has on', () => {
		const w = message(welcome([10, 1000])) as Welcome;
		expect(w.sizes[META]).toBe(10);
		expect(matches(w, null)).toBe(true);
		expect(matches(w, { size: 1000, type: 'video/mp4' })).toBe(true);
		expect(matches(w, { size: 1000, type: '' })).toBe(true); // the room's default
		expect(matches(w, { size: w.sizes[VIDEO] + 1, type: 'video/mp4' })).toBe(false);
		expect(matches(w, { size: 1000, type: 'video/webm' })).toBe(false);
	});
});
