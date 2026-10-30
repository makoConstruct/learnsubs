import { beforeEach, expect, it, vi } from 'vitest';
import { actMessage, mergeMessage, verify } from './local-key';

// The browser's side of local identities (local-identity.ts) and of merging one into an account (auth.svelte.ts),
// against a stand-in for Convex's HTTP client.
type Call = { kind: 'action' | 'mutation'; args: Record<string, unknown>; auth: string | null };
const server = vi.hoisted(() => ({ calls: [] as Call[], answer: (_c: Call): unknown => null }));
vi.mock('convex/browser', () => ({
	ConvexHttpClient: class {
		auth: string | null = null;
		setAuth(token: string) { this.auth = token; }
		clearAuth() { this.auth = null; }
		async action(_f: unknown, args: Record<string, unknown>) { return this.call('action', args); }
		async mutation(_f: unknown, args: Record<string, unknown>) { return this.call('mutation', args); }
		async call(kind: Call['kind'], args: Record<string, unknown>) {
			const c = { kind, args, auth: this.auth };
			server.calls.push(c);
			return server.answer(c);
		}
	}
}));

const store = new Map<string, string>();
const jwt = (sub: string) => `header.${Buffer.from(JSON.stringify({ sub })).toString('base64url')}.signature`;
const signedIn = (c: Call) => (c.kind === 'action' ? { tokens: { token: jwt('account1|s1'), refreshToken: 'refresh' } } : null);
type Proof = { key: string; at: number; signature: string };

beforeEach(() => {
	vi.resetModules();
	store.clear();
	server.calls = [];
	server.answer = signedIn;
	vi.stubGlobal('localStorage', {
		getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k)
	});
});
const load = async () => ({ ...(await import('./auth.svelte')), ...(await import('./local-identity')) });
const kept = () => JSON.parse(store.get('local-identity') ?? 'null');

it('makes a local identity in the browser only, and uses it by signing for a session', async () => {
	const { localIdentity, actAs } = await load();
	const me = (await localIdentity())!;
	expect(kept()).toMatchObject({ key: me.key });
	expect(kept()).not.toHaveProperty('used');
	expect(server.calls).toEqual([]);
	const proof = (await actAs('room-token', 1234))!;
	expect(await verify(me.key, actMessage(me.key, 'room-token', 1234), proof.signature)).toBe(true);
	expect(kept()).toMatchObject({ key: me.key, used: true });
	expect(server.calls).toEqual([]);
});

it('merges a used local identity into the account a link signs in to, with its look, then forgets it', async () => {
	const { account, localIdentity, actAs } = await load();
	const me = (await localIdentity())!;
	await actAs('room-token', 1234);
	store.set('cowatch-identity', JSON.stringify({ name: 'Quiet Fox', hue: 120, chosen: true }));
	expect(await account.finishLink('code')).toBe(true);
	const merge = server.calls.at(-1)!, used = merge.args.used as Proof;
	expect(merge).toMatchObject({ kind: 'mutation', auth: jwt('account1|s1'), args: { look: { name: 'Quiet Fox', hue: 120 } } });
	expect(await verify(me.key, mergeMessage(me.key, 'account1', used.at), used.signature)).toBe(true);
	expect(kept()).toBeNull();
	expect(JSON.parse(store.get('cowatch-identity')!)).toMatchObject({ name: 'Quiet Fox' }); // for whoever this browser is next
});

it('sends no key for an unused local identity, or none at all: only how it looks', async () => {
	const { account, localIdentity } = await load();
	await localIdentity();
	store.set('cowatch-identity', JSON.stringify({ name: '', hue: 7, angle: 45, generated: 'Amber Moth', chosen: true }));
	await account.finishLink('code');
	expect(server.calls.at(-1)).toEqual(expect.objectContaining({ kind: 'mutation', args: { look: { hue: 7, angle: 45 } } }));
	expect(kept()).toBeNull();
	store.clear();
	await account.finishLink('code');
	expect(server.calls.at(-1)).toEqual(expect.objectContaining({ kind: 'mutation', args: { look: {} } }));
});

it('keeps a used identity to merge later when the merge never reached the server, not when it was refused', async () => {
	const { account, localIdentity, actAs } = await load();
	await localIdentity();
	await actAs('room-token', 1234);
	server.answer = (c) => { if (c.kind === 'mutation') throw new TypeError('fetch failed'); return signedIn(c); };
	await account.finishLink('code');
	expect(kept()).toMatchObject({ used: true });
	vi.resetModules();
	server.answer = () => { throw new Error('Bad merge signature.'); };
	vi.stubGlobal('addEventListener', () => {});
	(await load()).accountAuth('http://convex.test'); // the next page tries again
	await vi.waitFor(() => expect(kept()).toBeNull());
	expect(server.calls.at(-1)!.args).toHaveProperty('used');
	vi.unstubAllGlobals();
});
