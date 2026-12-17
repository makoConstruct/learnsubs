import { describe, expect, it } from 'vitest';
import worker from './worker';

// A bucket holding one sample film of 100 bytes, read as R2 reads one: a Range header gives that part, its range said.
const film = new Uint8Array(100).map((_, i) => i);
function stored(range?: { offset?: number; length?: number; suffix?: number }) {
	return { size: film.length, httpEtag: '"e"', range, writeHttpMetadata: (h: Headers) => h.set('content-type', 'video/mp4') };
}
const keys: string[] = [];
const bucket = {
	async head(key: string) { keys.push(key); return key === 'samples/film.mp4' ? stored() : null; },
	async get(key: string, options?: { range?: Headers }) {
		keys.push(key);
		if (key !== 'samples/film.mp4') return null;
		const m = /^bytes=(\d*)-(\d*)$/.exec(options?.range?.get('range') ?? '');
		const range = !m ? undefined : m[1] ? { offset: Number(m[1]), length: (m[2] ? Number(m[2]) + 1 : film.length) - Number(m[1]) } : { suffix: Number(m[2]) };
		const from = !range ? 0 : range.suffix !== undefined ? film.length - range.suffix : range.offset!;
		const to = !range ? film.length : range.suffix !== undefined ? film.length : from + range.length!;
		return { ...stored(range), body: new Blob([film.slice(from, to)]).stream() };
	}
};
const assets = { fetch: async () => new Response('asset') };
const get = (path: string, headers: Record<string, string> = {}, method = 'GET') =>
	worker.fetch(new Request(`https://example.org${path}`, { method, headers }), { ASSETS: assets, MEDIA: bucket });

describe('the Worker serving sample films', () => {
	it('gives the whole film, with its length and that ranges can be asked for', async () => {
		const res = await get('/media/samples/film.mp4');
		expect(res.status).toBe(200);
		expect(res.headers.get('content-length')).toBe('100');
		expect(res.headers.get('accept-ranges')).toBe('bytes');
		expect(res.headers.get('content-type')).toBe('video/mp4');
		expect(new Uint8Array(await res.arrayBuffer())).toEqual(film);
	});
	it('gives a range asked for as a partial response', async () => {
		const res = await get('/media/samples/film.mp4', { range: 'bytes=10-19' });
		expect(res.status).toBe(206);
		expect(res.headers.get('content-range')).toBe('bytes 10-19/100');
		expect(res.headers.get('content-length')).toBe('10');
		expect([...new Uint8Array(await res.arrayBuffer())]).toEqual([10, 11, 12, 13, 14, 15, 16, 17, 18, 19]);
	});
	it('gives an open range, and a suffix, to the end', async () => {
		expect((await get('/media/samples/film.mp4', { range: 'bytes=95-' })).headers.get('content-range')).toBe('bytes 95-99/100');
		expect((await get('/media/samples/film.mp4', { range: 'bytes=-5' })).headers.get('content-range')).toBe('bytes 95-99/100');
	});
	it('answers HEAD with the length and no body', async () => {
		const res = await get('/media/samples/film.mp4', {}, 'HEAD');
		expect(res.status).toBe(200);
		expect(res.headers.get('content-length')).toBe('100');
	});
	it('reads nothing of the bucket outside samples/, nor any other name', async () => {
		keys.length = 0;
		for (const path of ['/media/samples/x.lse', '/media/samples/a/b.mp4', '/media/samples/%2e%2e%2fjobs.mp4'])
			expect((await get(path)).status).toBe(404);
		expect(await (await get('/media/samples/../jobs/x/source.lse')).text()).toBe('asset'); // /media/jobs/…: the site's
		expect((await get('/media/samples/missing.mp4')).status).toBe(404);
		expect(keys).toEqual(['samples/missing.mp4']);
	});
	it('refuses other methods, and leaves other paths to the site', async () => {
		expect((await get('/media/samples/film.mp4', {}, 'PUT')).status).toBe(405);
		expect(await (await get('/samples')).text()).toBe('asset');
	});
});
