import { generateKeyPairSync } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { convexTest, type TestConvex } from 'convex-test';
import { api, internal } from './_generated/api';
import schema from './schema';
import { IP_DAILY, ipKey, linkEmail } from './signins';
import zh from '../src/lib/i18n/messages/zh.json';
import zhHant from '../src/lib/i18n/messages/zh-Hant.json';

// Sign-in links: the per-IP limit, the permit the email provider takes, and one user per email.
vi.mock('./r2', () => ({ r2: {} }));
const modules = {
	'./_generated/server.js': () => import('./_generated/server'),
	'./auth.ts': () => import('./auth'), './signins.ts': () => import('./signins'), './http.ts': () => import('./http')
};
const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const SECRET = 'link-secret';
let sent: { to: string; text: string }[] = [];

beforeEach(() => {
	sent = [];
	vi.stubEnv('JWT_PRIVATE_KEY', privateKey.export({ type: 'pkcs8', format: 'pem' }).toString().trimEnd().replace(/\n/g, ' '));
	vi.stubEnv('JWKS', JSON.stringify({ keys: [{ use: 'sig', ...publicKey.export({ format: 'jwk' }) }] }));
	vi.stubEnv('SITE_URL', 'https://site.test');
	vi.stubEnv('CONVEX_SITE_URL', 'https://backend.test');
	vi.stubEnv('EMAIL_LINK_SECRET', SECRET);
	vi.stubEnv('CLOUDFLARE_EMAIL_ACCOUNT_ID', 'acct');
	vi.stubEnv('CLOUDFLARE_EMAIL_TOKEN', 'token');
	vi.stubEnv('AUTH_EMAIL_FROM', 'Archive <signin@site.test>');
	vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
		expect(url).toBe('https://api.cloudflare.com/client/v4/accounts/acct/email/sending/send');
		const body = JSON.parse(String(init.body));
		sent.push(body);
		return Response.json({ success: true, errors: [], result: { delivered: [body.to], permanent_bounces: [], queued: [] } });
	});
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

const ask = (t: TestConvex<typeof schema>, email: string, ip = '203.0.113.7', secret = SECRET, wait?: string) => t.fetch('/auth/email-link', {
	method: 'POST', headers: { authorization: `Bearer ${secret}` }, body: JSON.stringify({ email, ip, locale: 'en', wait })
}).then((r) => r.status);
const codeOf = (text: string) => new URL(/https:\/\/\S+/.exec(text)![0]).searchParams.get('code')!;

describe('ipKey', () => {
	it('counts IPv4 as itself and IPv6 by its /64', () => {
		expect(ipKey('203.0.113.7')).toBe('203.0.113.7');
		expect(ipKey('::ffff:203.0.113.7')).toBe('203.0.113.7');
		expect(ipKey('2001:db8:0:1:aaaa::1')).toBe('2001:db8:0:1::/64');
		expect(ipKey('2001:DB8::1')).toBe(ipKey('2001:db8:0:0:ffff:1:2:3'));
	});
});

describe('sign-in links', () => {
	it('sends a link that signs in once, at /you', async () => {
		const t = convexTest(schema, modules);
		expect(await ask(t, ' Someone@Example.com ')).toBe(204);
		expect(sent).toHaveLength(1);
		expect(sent[0].to).toBe('someone@example.com');
		expect(sent[0].text).toContain('https://site.test/you?code=');
		const code = codeOf(sent[0].text);
		const first = await t.action(api.auth.signIn, { provider: 'email', params: { code } });
		expect(first.tokens?.token).toBeTruthy();
		await expect(t.action(api.auth.signIn, { provider: 'email', params: { code } })).rejects.toThrow();
		expect(await t.run((ctx) => ctx.db.query('users').collect())).toMatchObject([{ email: 'someone@example.com' }]);
	});

	it('refuses without the Worker\'s secret, and sends nothing when auth:signIn is called directly', async () => {
		const t = convexTest(schema, modules);
		expect(await ask(t, 'a@example.com', '203.0.113.7', 'wrong')).toBe(401);
		await expect(t.action(api.auth.signIn, { provider: 'email', params: { email: 'a@example.com' } })).rejects.toThrow();
		expect(sent).toEqual([]);
	});

	it(`lets an IP ask ${IP_DAILY} a day for addresses nobody is known to use, but any number for known ones`, async () => {
		vi.useFakeTimers();
		const t = convexTest(schema, modules);
		const known = await t.run(async (ctx) => {
			const userId = await ctx.db.insert('users', { email: 'known@example.com' });
			await ctx.db.insert('ledger', { userId, delta: 1, kind: 'grant', key: 'grant:1' });
			return userId;
		});
		for (let i = 0; i < IP_DAILY; i++) expect(await ask(t, `new${i}@example.com`)).toBe(204);
		expect(await ask(t, 'another@example.com')).toBe(429);
		expect(await ask(t, 'another@example.com', '198.51.100.1')).toBe(204);
		for (let i = 0; i < 3; i++) expect(await ask(t, 'known@example.com')).toBe(204);
		expect(sent.filter((m) => m.to === 'known@example.com')).toHaveLength(3);
		vi.advanceTimersByTime(24 * 60 * 60 * 1000 + 1);
		expect(await ask(t, 'another@example.com')).toBe(204);
		await t.mutation(internal.signins.sweep, {});
		expect((await t.run((ctx) => ctx.db.query('emailSignins').collect())).map((r) => r.email)).toEqual(['another@example.com']);
		expect(known).toBeTruthy();
	});

	it('signs in as the user who already has that email', async () => {
		const t = convexTest(schema, modules);
		const userId = await t.run((ctx) => ctx.db.insert('users', { email: 'p@example.com' }));
		expect(await ask(t, 'P@example.com')).toBe(204);
		await t.action(api.auth.signIn, { provider: 'email', params: { code: codeOf(sent[0].text) } });
		expect(await ask(t, 'p@example.com')).toBe(204);
		await t.action(api.auth.signIn, { provider: 'email', params: { code: codeOf(sent[1].text) } });
		const [users, sessions] = await t.run(async (ctx) => [await ctx.db.query('users').collect(), await ctx.db.query('authSessions').collect()] as const);
		expect(users.map((u) => u._id)).toEqual([userId]);
		expect(sessions.map((s) => s.userId)).toEqual([userId, userId]);
	});

	it('signs in the browser that asked too, once, wherever the link is opened', async () => {
		vi.useFakeTimers();
		const t = convexTest(schema, modules), wait = 'a'.repeat(64);
		expect(await ask(t, 'w@example.com', undefined, undefined, wait)).toBe(204);
		expect(await t.query(api.signins.waiting, { wait })).toBeNull();
		const opened = await t.action(api.auth.signIn, { provider: 'email', params: { code: codeOf(sent[0].text) } });
		await t.finishAllScheduledFunctions(vi.runAllTimers);
		const code = await t.query(api.signins.waiting, { wait });
		expect(code).toEqual(expect.any(String));
		expect(await t.query(api.signins.waiting, { wait: 'b'.repeat(64) })).toBeNull();
		const asker = await t.action(api.auth.signIn, { provider: 'email', params: { code: code! } });
		await t.finishAllScheduledFunctions(vi.runAllTimers);
		expect(asker.tokens?.token).toBeTruthy();
		expect(asker.tokens?.refreshToken).not.toBe(opened.tokens?.refreshToken);
		expect(sent).toHaveLength(1);
		const [users, sessions, rows] = await t.run(async (ctx) =>
			[await ctx.db.query('users').collect(), await ctx.db.query('authSessions').collect(), await ctx.db.query('emailSignins').collect()] as const);
		expect(users).toHaveLength(1);
		expect(sessions.map((s) => s.userId)).toEqual([users[0]._id, users[0]._id]);
		expect(rows.filter((r) => r.handoverOf)).toHaveLength(1);
	});

	it('writes the email in the asked language where it is translated', () => {
		const email = linkEmail('https://site.test/you?code=x&y=<z>', 'xx');
		expect(email.subject).toBe('Sign in to The Learnsubs Archive');
		expect(email.text).toContain('don’t click the link');
		expect(email.html).toContain('href="https://site.test/you?code=x&#38;y=&#60;z&#62;"');
	});

	it('writes a traditional Chinese reader\'s email from zh-Hant, with none of zh\'s simplified text', () => {
		const email = linkEmail('https://site.test/you?code=x', 'zh-Hant');
		expect(email.subject).toBe(zhHant['email.signIn.subject']);
		expect(email.text).toContain(zhHant['email.signIn.note']);
		const all = `${email.subject}\n${email.text}\n${email.html}`;
		for (const [key, simplified] of Object.entries(zh).filter(([key]) => key.startsWith('email.'))) {
			expect(all, key).not.toContain(simplified);
		}
	});
});
