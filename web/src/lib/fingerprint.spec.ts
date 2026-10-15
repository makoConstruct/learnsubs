import { describe, expect, it } from 'vitest';
import { openAsBlob } from 'node:fs';
import { mkdtemp, open, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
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
		const dir = await mkdtemp(join(tmpdir(), 'learnsubs-fingerprint-'));
		try {
			const path = join(dir, 'large.mp4');
			const handle = await open(path, 'w');
			try { await handle.truncate(3_000_000_000); } finally { await handle.close(); }
			const f = await openAsBlob(path);
			const t = performance.now();
			expect(await fingerprint(f)).toMatch(/^fp1-[0-9a-f]{32}$/);
			expect(performance.now() - t).toBeLessThan(1000);
		} finally { await rm(dir, { recursive: true, force: true }); }
	});
});
