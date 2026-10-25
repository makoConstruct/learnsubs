import { describe, expect, it, vi } from 'vitest';
import { ConvexError } from 'convex/values';
import { ADMIN_FUNCTIONS, check, handle } from './console-proxy';
import type { AdminClient } from './admin';

const ok = { method: 'POST', headers: { host: '127.0.0.1:5173', 'content-type': 'application/json' } };
const withHeaders = (h: Record<string, string>, method = 'POST') => ({ method, headers: { ...ok.headers, ...h } });
const fakeClient = () => ({ query: vi.fn(async () => 'q'), mutation: vi.fn(async () => 'm'), action: vi.fn(async () => 'a') });

describe('check', () => {
	it('accepts only loopback peers', () => {
		for (const a of ['127.0.0.1', '::1', '::ffff:127.0.0.1']) expect(check({ ...ok, remoteAddress: a }, 5173)).toBeNull();
		for (const a of ['192.168.1.5', '::ffff:10.0.0.1', '']) expect(check({ ...ok, remoteAddress: a }, 5173)).not.toBeNull();
	});
	it('accepts 127.0.0.1 and localhost on the port, with no Origin or the same origin', () => {
		expect(check(ok, 5173)).toBeNull();
		expect(check(withHeaders({ host: 'localhost:5173' }), 5173)).toBeNull();
		expect(check(withHeaders({ origin: 'http://localhost:5173' }), 5173)).toBeNull();
		expect(check(withHeaders({ origin: 'http://127.0.0.1:5173' }), 5173)).toBeNull();
		expect(check(withHeaders({ 'content-type': 'application/json; charset=utf-8' }), 5173)).toBeNull();
	});
	it('handles content type case, Origin null and IPv6 hosts', () => {
		expect(check(withHeaders({ 'content-type': 'Application/JSON' }), 5173)).toBeNull();
		expect(check(withHeaders({ origin: 'null' }), 5173)).not.toBeNull();
		expect(check(withHeaders({ host: '[::1]:5173' }), 5173)).not.toBeNull();
	});
	it('refuses other methods, content types, hosts, ports and origins', () => {
		expect(check(withHeaders({}, 'GET'), 5173)).not.toBeNull();
		expect(check(withHeaders({ 'content-type': 'text/plain' }), 5173)).not.toBeNull();
		expect(check({ method: 'POST', headers: { host: ok.headers.host } }, 5173)).not.toBeNull();
		expect(check(withHeaders({ host: 'evil.example' }), 5173)).not.toBeNull();
		expect(check(withHeaders({ host: 'localhost:9999' }), 5173)).not.toBeNull();
		expect(check({ method: 'POST', headers: { 'content-type': 'application/json' } }, 5173)).not.toBeNull();
		expect(check(withHeaders({ origin: 'https://evil.example' }), 5173)).not.toBeNull();
		expect(check(withHeaders({ origin: 'http://localhost:9999' }), 5173)).not.toBeNull();
	});
});

describe('handle', () => {
	it('allow-lists exactly the agreed functions', () => {
		expect(Object.keys(ADMIN_FUNCTIONS).sort()).toEqual([
			'console.spend', 'economy.calibrationRows', 'economy.consoleEconomy', 'economy.grant', 'economy.refitNow',
			'library.applyIdentity', 'library.entryIdentity', 'library.linkEntry', 'library.setRomanization', 'library.unresolved',
			'reports.get', 'reports.list', 'reports.remove', 'reports.resolve',
			'settings.get', 'settings.set', 'settings.subscribe', 'settings.test', 'settings.unsubscribe'
		]);
	});
	it('passes fn and args to the matching client method', async () => {
		const c = fakeClient();
		expect(await handle({ fn: 'console.spend', args: { a: 1 } }, c as unknown as AdminClient)).toEqual({ ok: true, value: 'q' });
		expect(c.query).toHaveBeenCalledWith(ADMIN_FUNCTIONS['console.spend'].ref, { a: 1 });
		expect(await handle({ fn: 'economy.grant', args: { b: 2 } }, c as unknown as AdminClient)).toEqual({ ok: true, value: 'm' });
		expect(c.mutation).toHaveBeenCalledWith(ADMIN_FUNCTIONS['economy.grant'].ref, { b: 2 });
		await handle({ fn: 'settings.get' }, c as unknown as AdminClient);
		expect(c.query).toHaveBeenLastCalledWith(ADMIN_FUNCTIONS['settings.get'].ref, {});
	});
	it('calls the method on the client, as ConvexHttpClient needs its `this`', async () => {
		const c = new (class { inner = 'q'; async query() { return this.inner; } async mutation() { return this.inner; } async action() { return this.inner; } })();
		expect(await handle({ fn: 'console.spend', args: {} }, c as unknown as AdminClient)).toEqual({ ok: true, value: 'q' });
	});
	it('refuses unknown functions and bad bodies without calling Convex', async () => {
		const c = fakeClient();
		for (const body of [{ fn: 'jobs.remove' }, { fn: 'constructor' }, { fn: '__proto__' }, { fn: 5 }, null, 'x', { fn: 'settings.get', args: [1] }]) {
			expect((await handle(body, c as unknown as AdminClient)).ok).toBe(false);
		}
		expect(c.query).not.toHaveBeenCalled();
		expect(c.mutation).not.toHaveBeenCalled();
	});
	it('returns ConvexError data, and other errors as their message', async () => {
		const c = fakeClient();
		c.mutation.mockRejectedValueOnce(new ConvexError({ code: 'nope' }));
		expect(await handle({ fn: 'economy.grant', args: {} }, c as unknown as AdminClient)).toEqual({ ok: false, error: { code: 'nope' } });
		c.query.mockRejectedValueOnce(new Error('boom'));
		expect(await handle({ fn: 'console.spend', args: {} }, c as unknown as AdminClient)).toEqual({ ok: false, error: 'boom' });
	});
});
