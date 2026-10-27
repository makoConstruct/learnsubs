import { describe, expect, it } from 'vitest';
import { checkRelay } from './cowatchIce';

const good = { urls: ['turn:free.expressturn.com:3478', 'turn:free.expressturn.com:3478?transport=tcp'], username: 'u', credential: 'p' };

describe('checkRelay', () => {
	it('accepts a relay as it is', () => {
		expect(checkRelay(good)).toEqual(good);
	});

	it('accepts turns: and IPv6 hosts', () => {
		const r = { ...good, urls: ['turns:relay.example.org:443', 'turn:[2001:db8::1]:3478'] };
		expect(checkRelay(r)).toEqual(r);
	});

	it.each([
		['no URLs', { ...good, urls: [] }],
		['5 URLs', { ...good, urls: Array(5).fill('turn:x:3478') }],
		['a stun: URL', { ...good, urls: ['stun:x:3478'] }],
		['no port', { ...good, urls: ['turn:x'] }],
		['credentials in the URL', { ...good, urls: ['turn:user:pw@x:3478'] }],
		['another transport', { ...good, urls: ['turn:x:3478?transport=sctp'] }],
		['an empty username', { ...good, username: '' }],
		['an empty password', { ...good, credential: '' }],
		['a 257-character username', { ...good, username: 'u'.repeat(257) }]
	])('refuses %s', (_, r) => {
		expect(() => checkRelay(r)).toThrow(expect.objectContaining({ data: { code: 'relay.invalid', params: {} } }));
	});

	it('trims each URL and drops blank lines', () => {
		expect(checkRelay({ ...good, urls: ['  turn:x:3478 ', '', '   ', '\tturns:x:443\n'] }).urls).toEqual(['turn:x:3478', 'turns:x:443']);
	});
});
