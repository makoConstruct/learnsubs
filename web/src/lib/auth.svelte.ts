import { untrack } from 'svelte';
import { ConvexHttpClient } from 'convex/browser';
import { api } from '../../convex/_generated/api';
import { fromBase64url, mergeMessage, sign } from './local-key';
import { forgetLocalIdentity, localIdentity } from './local-identity';
import { keptLook, setFields } from './cowatch/look';

// Accounts (convex/auth.ts, Convex Auth with a link sent by email). Its React client does the same: tokens live in
// localStorage, and sign-in and refreshes go over HTTP so they never wait on the authenticated socket. Signing in
// merges this browser's local identity into the account (mergeLocal).
const TOKEN = 'auth-token', REFRESH = 'auth-refresh';
type Tokens = { token: string; refreshToken: string } | null;

const read = (k: string) => { try { return localStorage.getItem(k); } catch { return null; } };
const state = $state({ token: typeof localStorage === 'undefined' ? null : read(TOKEN) });
// Changes only on signing in or out, not when a refresh swaps the token: setupAuth re-running mid-refresh makes the
// Convex client drop the reauthentication it stopped its socket for, and every query then waits for good.
const signedIn = $derived(state.token !== null);

function keep(tokens: Tokens) {
	state.token = tokens?.token ?? null;
	try {
		if (tokens) { localStorage.setItem(TOKEN, tokens.token); localStorage.setItem(REFRESH, tokens.refreshToken); }
		else { localStorage.removeItem(TOKEN); localStorage.removeItem(REFRESH); }
	} catch { /* private mode: signed in for this tab only */ }
}

/** The user id an access token is for (Convex Auth's subject is `user|session`). */
const subject = (token: string) => String(JSON.parse(new TextDecoder().decode(fromBase64url(token.split('.')[1]))).sub).split('|')[0];

/** Signed in to an account, merges this browser's local identity into it (convex/people.ts merge): how it looks, as
 * kept here, and if it was used, its key. Then it's forgotten; its look stays, for whoever this browser is next.
 * `onlyKey`: only if there's an identity left by a merge that didn't go through. A network failure keeps it, to try
 * again on the next page. */
async function mergeLocal(onlyKey = false) {
	const k = await localIdentity(false), token = state.token;
	if (!token || (onlyKey && !k)) return;
	const client = new ConvexHttpClient(convexUrl);
	client.setAuth(token);
	try {
		const at = Date.now();
		const used = k?.used && { key: k.key, at, signature: await sign(k, mergeMessage(k.key, subject(token), at)) };
		await client.mutation(api.people.merge, { look: setFields(keptLook()), ...(used && { used }) });
		forgetLocalIdentity();
	} catch (err) {
		if (!(err instanceof TypeError)) forgetLocalIdentity();
	}
}

let convexUrl = '', http: ConvexHttpClient | undefined;
const httpClient = () => (http ??= new ConvexHttpClient(convexUrl));

let refreshing: Promise<string | null> | null = null;
async function fetchAccessToken({ forceRefreshToken }: { forceRefreshToken: boolean }) {
	// Untracked: the Convex client calls this inside setupAuth's effect, which reading the token would make depend on it,
	// so a refresh would set auth up anew mid-reauthentication (see signedIn). A visit after the token expired did.
	if (!forceRefreshToken) return untrack(() => state.token);
	refreshing ??= (async () => {
		const refreshToken = read(REFRESH);
		if (!refreshToken) { keep(null); return null; }
		try {
			const { tokens } = await httpClient().action(api.auth.signIn, { refreshToken });
			keep(tokens ?? null);
		} catch (err) {
			if (!(err instanceof TypeError)) keep(null); // a network failure keeps the session for the next try
		}
		return state.token;
	})().finally(() => { refreshing = null; });
	return refreshing;
}

/** For convex-svelte's setupAuth, once, in the root layout. */
export function accountAuth(url: string) {
	convexUrl = url;
	if (typeof addEventListener !== 'undefined') {
		addEventListener('storage', (e) => { if (e.key === TOKEN) state.token = e.newValue; }); // other tabs
		void mergeLocal(true); // one that didn't go through before
	}
	return () => ({ isLoading: false, isAuthenticated: signedIn, fetchAccessToken });
}

export const account = {
	get signedIn() { return signedIn; },
	/** Emails a sign-in link, through the site's Worker (src/worker.ts): 'sent', 'limited' (this IP asked too many
	 * today) or 'failed'. When sent, `wait` is this browser's secret for convex/signins.ts's `waiting`, which gives it a
	 * code of its own once the link is opened anywhere. */
	async emailLink(email: string, locale: string): Promise<{ status: 'sent' | 'limited' | 'failed'; wait: string }> {
		const wait = [...crypto.getRandomValues(new Uint8Array(32))].map((b) => b.toString(16).padStart(2, '0')).join('');
		try {
			const res = await fetch('/api/email-link', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, locale, wait }) });
			return { status: res.status === 204 ? 'sent' : res.status === 429 ? 'limited' : 'failed', wait };
		} catch { return { status: 'failed', wait }; }
	},
	/** Signs in with the code a link brought back (?code=); false if it has expired or was used. */
	async finishLink(code: string) {
		try {
			const { tokens } = await httpClient().action(api.auth.signIn, { provider: 'email', params: { code } });
			keep(tokens ?? null);
			if (tokens) await mergeLocal();
			return !!tokens;
		} catch { return false; }
	},
	async signOut() {
		const client = httpClient();
		if (state.token) client.setAuth(state.token);
		try { await client.action(api.auth.signOut, {}); } catch { /* the session expires on its own */ }
		client.clearAuth();
		keep(null);
	}
};
