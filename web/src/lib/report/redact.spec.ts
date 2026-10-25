import { describe, expect, it } from 'vitest';
import { bound, fit, redactText, safePage, scrub } from './redact';

const key = 'ab'.repeat(32);

describe('redaction', () => {
	it('takes session tokens, file keys and auth tokens out of text', () => {
		expect(scrub(`/watch?cowatch=Abc-123_x and ${key} and eyJhbGc.eyJzdWI.sig-nature`)).toBe('/watch?cowatch=[token] and [key] and [token]');
	});
	it('takes URLs out of error text, keeping the site\'s own paths', () => {
		expect(redactText('at https://learnsubs.dreamshrine.org/_app/immutable/x.js:1:2 fetching https://r2.example/obj?X-Amz-Signature=1 blob:https://site/abc',
			'https://learnsubs.dreamshrine.org')).toBe('at /_app/immutable/x.js:1:2 fetching [url] [url]');
	});
	it('keeps only the query parameters that say which page it is', () => {
		expect(safePage(new URL('https://site/watch?cowatch=secret&entry=12&t=5#x'))).toBe('/watch?entry=12&cowatch=');
		expect(safePage(new URL('https://site/job/abc'))).toBe('/job/abc');
	});
	it('copies state without secrets, functions or unbounded sizes', () => {
		const file = new File(['hello'], 'film.mkv', { type: 'video/x-matroska' });
		expect(bound({ key, token: 't', url: 'https://x', sdp: 'v=0', fn: () => 1, file, n: NaN, list: Array.from({ length: 52 }, (_, i) => i), deep: { a: { b: { c: { d: { e: { f: { g: 1 } } } } } } } }))
			.toEqual({ file: { name: 'film.mkv', size: 5, type: 'video/x-matroska' }, n: 'NaN',
				list: [...Array.from({ length: 50 }, (_, i) => i), '… 2 more'], deep: { a: { b: { c: { d: { e: '…' } } } } } });
		expect((bound('x'.repeat(2000)) as string).length).toBe(1001);
		expect(bound({ text: `see ${key}` })).toEqual({ text: 'see [key]' });
	});
	it('fits a report by dropping the oldest log entries, then the largest section', () => {
		const ctx = { page: '/x', big: { blob: 'x'.repeat(5000) }, log: Array.from({ length: 10 }, (_, i) => ({ text: `${i}`.repeat(100) })) };
		const json = fit({ ...ctx }, 5600);
		expect(json.length).toBeLessThanOrEqual(5600);
		expect(JSON.parse(json).log.length).toBeLessThan(10);
		expect(JSON.parse(fit({ ...ctx, log: [] }, 1000)).big).toBe('(left out: too large)');
	});
});
