import { describe, expect, it } from 'vitest';
import { linkify } from './linkify';

describe('linkify', () => {
	it('makes http(s) URLs links and leaves the rest as text', () => {
		expect(linkify('see https://example.org/a?b=1 and http://x.io.')).toEqual([
			{ text: 'see ' }, { text: 'https://example.org/a?b=1', href: 'https://example.org/a?b=1' },
			{ text: ' and ' }, { text: 'http://x.io', href: 'http://x.io/' }, { text: '.' }
		]);
	});
	it('keeps brackets a URL opened, not one around it', () => {
		expect(linkify('(https://en.wikipedia.org/wiki/Heron_(bird))')).toEqual([
			{ text: '(' }, { text: 'https://en.wikipedia.org/wiki/Heron_(bird)', href: 'https://en.wikipedia.org/wiki/Heron_(bird)' }, { text: ')' }
		]);
	});
	it('never links another scheme', () => {
		for (const s of ['javascript:alert(1)', 'data:text/html,hi', 'ftp://x.org', 'javascript://example.org/%0Aalert(1)'])
			expect(linkify(s).every((p) => !p.href)).toBe(true);
		expect(linkify('<a href="javascript:x">https://ok.org</a>').filter((p) => p.href).map((p) => p.href)).toEqual(['https://ok.org/']);
	});
	it('leaves text without URLs whole', () => {
		expect(linkify('Films and tea.\nMostly tea.')).toEqual([{ text: 'Films and tea.\nMostly tea.' }]);
		expect(linkify('')).toEqual([]);
	});
});
