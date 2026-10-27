import { describe, expect, it } from 'vitest';
import { convexTest, type TestConvex } from 'convex-test';
import { api } from './_generated/api';
import type { Id } from './_generated/dataModel';
import schema from './schema';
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
		['a 257-character username', { ...good, username: 'u'.repeat(257) }],
		['a 257-character password', { ...good, credential: 'p'.repeat(257) }],
		['port 0', { ...good, urls: ['turn:x:0'] }],
		['port 65536', { ...good, urls: ['turn:x:65536'] }]
	])('refuses %s', (_, r) => {
		expect(() => checkRelay(r)).toThrow(expect.objectContaining({ data: { code: 'relay.invalid', params: {} } }));
	});

	it('accepts a 256-character username and password', () => {
		const r = { ...good, username: 'u'.repeat(256), credential: 'p'.repeat(256) };
		expect(checkRelay(r)).toEqual(r);
	});

	it('keeps the password as typed, spaces and all', () => {
		expect(checkRelay({ ...good, username: ' u ', credential: ' p ' })).toEqual({ ...good, username: 'u', credential: ' p ' });
	});

	it('trims each URL and drops blank lines', () => {
		expect(checkRelay({ ...good, urls: ['  turn:x:3478 ', '', '   ', '\tturns:x:443\n'] }).urls).toEqual(['turn:x:3478', 'turns:x:443']);
	});
});

const modules = { './_generated/server.js': () => import('./_generated/server'), './relays.ts': () => import('./relays') };
type T = TestConvex<typeof schema>;
const user = (t: T) => t.run((ctx) => ctx.db.insert('users', {}));
const as = (t: T, userId: Id<'users'>) => t.withIdentity({ subject: `${userId}|session` });
const row = async (t: T, id: Id<'users'>) => (await t.run((ctx) => ctx.db.get(id)))!;
const invalid = expect.objectContaining({ data: { code: 'relay.invalid', params: {} } });

describe('relays', () => {
	it("returns the caller's relay without its password", async () => {
		const t = convexTest(schema, modules), ana = await user(t);
		await as(t, ana).mutation(api.relays.save, good);
		const mine = await as(t, ana).query(api.relays.mine, {});
		expect(mine).toEqual({ urls: good.urls, username: good.username });
		expect(mine).not.toHaveProperty('credential');
	});

	it("shows nobody else's relay", async () => {
		const t = convexTest(schema, modules), ana = await user(t), bo = await user(t);
		await as(t, ana).mutation(api.relays.save, good);
		expect(await as(t, bo).query(api.relays.mine, {})).toBeNull();
		expect(await t.query(api.relays.mine, {})).toBeNull();
	});

	it('keeps the saved password when saved with a blank one', async () => {
		const t = convexTest(schema, modules), ana = await user(t);
		await as(t, ana).mutation(api.relays.save, { ...good, credential: 'p1' });
		await as(t, ana).mutation(api.relays.save, { urls: ['turns:relay.example.org:443'], username: 'u2', credential: '' });
		expect((await row(t, ana)).relay).toEqual({ urls: ['turns:relay.example.org:443'], username: 'u2', credential: 'p1' });
	});

	it('refuses a blank password when none is saved', async () => {
		const t = convexTest(schema, modules), ana = await user(t);
		await expect(as(t, ana).mutation(api.relays.save, { ...good, credential: '' })).rejects.toThrow(invalid);
		expect((await row(t, ana)).relay).toBeUndefined();
	});

	it('refuses an invalid relay and keeps the saved one', async () => {
		const t = convexTest(schema, modules), ana = await user(t);
		await as(t, ana).mutation(api.relays.save, good);
		await expect(as(t, ana).mutation(api.relays.save, { ...good, urls: ['stun:x:3478'] })).rejects.toThrow(invalid);
		expect((await row(t, ana)).relay).toEqual(good);
	});

	it('refuses to save signed out', async () => {
		const t = convexTest(schema, modules);
		const signedOut = expect.objectContaining({ data: { code: 'relay.signedOut', params: {} } });
		await expect(t.mutation(api.relays.save, good)).rejects.toThrow(signedOut);
		await expect(t.mutation(api.relays.clear, {})).rejects.toThrow(signedOut);
	});

	it('clears it', async () => {
		const t = convexTest(schema, modules), ana = await user(t);
		await as(t, ana).mutation(api.relays.save, good);
		await as(t, ana).mutation(api.relays.clear, {});
		expect(await as(t, ana).query(api.relays.mine, {})).toBeNull();
		expect(await row(t, ana)).not.toHaveProperty('relay');
	});
});
