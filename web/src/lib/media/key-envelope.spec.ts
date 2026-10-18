import { describe, expect, it } from 'vitest';
import { wrapKey, unwrapKey } from './key-envelope';

const contentKey = 'ab'.repeat(32), secret = 'cd'.repeat(32);

describe('library key envelopes', () => {
	it('roundtrips a key without exposing it and uses a new nonce each time', async () => {
		const first = await wrapKey(contentKey, secret, 'entry:123');
		const second = await wrapKey(contentKey, secret, 'entry:123');
		expect(first).not.toContain(contentKey);
		expect(second).not.toBe(first);
		expect(await unwrapKey(first, secret, 'entry:123')).toBe(contentKey);
	});
	it('rejects the wrong wrapping key, entry context, or damaged ciphertext', async () => {
		const envelope = await wrapKey(contentKey, secret, 'entry:123');
		await expect(unwrapKey(envelope, 'ef'.repeat(32), 'entry:123')).rejects.toThrow();
		await expect(unwrapKey(envelope, secret, 'entry:456')).rejects.toThrow();
		await expect(unwrapKey(envelope.slice(0, -4) + 'aaaa', secret, 'entry:123')).rejects.toThrow();
	});
	it('rejects malformed keys, missing configuration, and unknown envelope versions', async () => {
		await expect(wrapKey('bad', secret, 'x')).rejects.toThrow();
		await expect(wrapKey(contentKey, '', 'x')).rejects.toThrow();
		await expect(unwrapKey('LK2:AAAA', secret, 'x')).rejects.toThrow();
	});
});
