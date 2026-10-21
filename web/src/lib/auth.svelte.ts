import { ConvexHttpClient } from 'convex/browser';
import { api } from '../../convex/_generated/api';

// Accounts (convex/auth.ts, Convex Auth with email and password). Its React client does the same: tokens live in
// localStorage, and sign-in and refreshes go over HTTP so they never wait on the authenticated socket.
const TOKEN = 'auth-token', REFRESH = 'auth-refresh';
type Tokens = { token: string; refreshToken: string } | null;

const read = (k: string) => { try { return localStorage.getItem(k); } catch { return null; } };
const state = $state({ token: typeof localStorage === 'undefined' ? null : read(TOKEN) });

function keep(tokens: Tokens) {
	state.token = tokens?.token ?? null;
	try {
		if (tokens) { localStorage.setItem(TOKEN, tokens.token); localStorage.setItem(REFRESH, tokens.refreshToken); }
		else { localStorage.removeItem(TOKEN); localStorage.removeItem(REFRESH); }
	} catch { /* private mode: signed in for this tab only */ }
}

let convexUrl = '', http: ConvexHttpClient | undefined;
const httpClient = () => (http ??= new ConvexHttpClient(convexUrl));

let refreshing: Promise<string | null> | null = null;
async function fetchAccessToken({ forceRefreshToken }: { forceRefreshToken: boolean }) {
	if (!forceRefreshToken) return state.token;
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
	if (typeof addEventListener !== 'undefined')
		addEventListener('storage', (e) => { if (e.key === TOKEN) state.token = e.newValue; }); // other tabs
	return () => ({ isLoading: false, isAuthenticated: state.token !== null, fetchAccessToken });
}

const reasons: [RegExp, string][] = [
	[/InvalidSecret|InvalidAccountId/, 'That email and password don’t match an account.'],
	[/already exists/, 'There’s already an account with that email. Sign in instead.'],
	[/Invalid password/, 'Choose a password of at least 8 characters.']
];

async function enter(flow: 'signIn' | 'signUp', email: string, password: string) {
	try {
		const { tokens } = await httpClient().action(api.auth.signIn, { provider: 'password', params: { email, password, flow } });
		keep(tokens ?? null);
	} catch (err) {
		const message = err instanceof Error ? err.message : String(err);
		throw new Error(reasons.find(([re]) => re.test(message))?.[1] ?? 'Couldn’t sign in. Try again.');
	}
}

export const account = {
	get signedIn() { return state.token !== null; },
	signIn: (email: string, password: string) => enter('signIn', email, password),
	signUp: (email: string, password: string) => enter('signUp', email, password),
	async signOut() {
		const client = httpClient();
		if (state.token) client.setAuth(state.token);
		try { await client.action(api.auth.signOut, {}); } catch { /* the session expires on its own */ }
		client.clearAuth();
		keep(null);
	}
};
