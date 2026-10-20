import { describe, expect, it } from 'vitest';
import { fileKey, fingerprint } from './fingerprint';
import { seal, unseal } from './sealed';

const KEY = 'ab'.repeat(32);
const hex = (s: string) => Uint8Array.from(s.match(/../g)!, (b) => parseInt(b, 16)).buffer;

describe('sealed learnsub', () => {
	it('opens what it sealed, and only with the key', async () => {
		const obj = { format: 'learnsub-timings', texts: { src: ['日本語', null] } };
		const b = await (await seal(obj, KEY)).arrayBuffer();
		expect(await unseal(b, KEY)).toEqual(obj);
		expect(await unseal(b, 'cd'.repeat(32))).toBeNull();
	});

	it('rejects a malformed key instead of calling it another file’s', async () => {
		const b = await (await seal({ a: 1 }, KEY)).arrayBuffer();
		for (const bad of ['', 'ab', 'zz'.repeat(32), 'ab'.repeat(31)]) {
			await expect(unseal(b, bad)).rejects.toThrow(/64 hex digits/);
			await expect(seal({ a: 1 }, bad)).rejects.toThrow(/64 hex digits/);
		}
	});

	it('opens what the pipeline sealed (learnsubs/sealed.py)', async () => {
		const py = '4c5345316024280e325912fe0f83d663ce8a70f64fa5403a9e35af7c8c5e2413d6407f3ce829f89d5b7d8b24dfe7e701a94674800666e132579514b53bc0a338cba1';
		expect(await unseal(hex(py), KEY)).toEqual({ a: '日本' });
	});

	it("has a key that isn't the fingerprint", async () => {
		const f = new Blob([new Uint8Array(3_000_000).map((_, i) => i % 253)]);
		const k = await fileKey(f);
		expect(k).toMatch(/^[0-9a-f]{64}$/);
		expect(k).toBe(await fileKey(f));
		expect(k).not.toContain((await fingerprint(f)).slice(4));
	});
});
