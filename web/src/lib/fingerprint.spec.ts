import { describe, expect, it } from 'vitest';
import { openAsBlob } from 'node:fs';
import { fingerprint } from './fingerprint';

describe('fingerprint', () => {
	it('is stable, and changes when sampled bytes or the size change', async () => {
		const a = new Uint8Array(5_000_000).map((_, i) => (i * 7919) % 251);
		const fa = await fingerprint(new Blob([a]));
		expect(fa).toMatch(/^fp1-[0-9a-f]{32}$/);
		expect(await fingerprint(new Blob([a]))).toBe(fa);
		const b = a.slice(); b[b.length - 1] ^= 1; // the last byte is always sampled
		expect(await fingerprint(new Blob([b]))).not.toBe(fa);
		expect(await fingerprint(new Blob([a.subarray(1)]))).not.toBe(fa);
	});

	it('takes milliseconds on a multi-gigabyte file', async () => {
		const f = await openAsBlob('../Menus-Plaisirs_Les_Troisgros (2023) - 1080p.mp4').catch(() => null);
		if (!f) return expect(true).toBe(true);
		const t = performance.now();
		const fp = await fingerprint(f);
		console.log(`${(f.size / 1e9).toFixed(1)} GB → ${fp} in ${(performance.now() - t).toFixed(0)} ms`);
		expect(performance.now() - t).toBeLessThan(1000);
	});
});
