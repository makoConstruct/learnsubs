import { ConvexError } from 'convex/values';
import { internal } from '../convex/_generated/api';
import type { AdminClient } from './admin';

type Kind = 'query' | 'mutation' | 'action';
// The only internal functions the local console may call, by `module.name`.
export const ADMIN_FUNCTIONS = {
	'console.spend': { kind: 'query', ref: internal.console.spend },
	'settings.get': { kind: 'query', ref: internal.settings.get },
	'settings.set': { kind: 'mutation', ref: internal.settings.set },
	'settings.subscribe': { kind: 'mutation', ref: internal.settings.subscribe },
	'settings.unsubscribe': { kind: 'mutation', ref: internal.settings.unsubscribe },
	'settings.test': { kind: 'mutation', ref: internal.settings.test },
	'economy.grant': { kind: 'mutation', ref: internal.economy.grant },
	'economy.refitNow': { kind: 'mutation', ref: internal.economy.refitNow },
	'economy.consoleEconomy': { kind: 'query', ref: internal.economy.consoleEconomy },
	'economy.calibrationRows': { kind: 'query', ref: internal.economy.calibrationRows },
	'library.unresolved': { kind: 'query', ref: internal.library.unresolved },
	'library.linkEntry': { kind: 'mutation', ref: internal.library.linkEntry },
	'library.entryIdentity': { kind: 'query', ref: internal.library.entryIdentity },
	'library.setRomanization': { kind: 'mutation', ref: internal.library.setRomanization },
	'library.applyIdentity': { kind: 'mutation', ref: internal.library.applyIdentity }
} as const satisfies Record<string, { kind: Kind; ref: unknown }>;

export const MAX_BODY = 1_000_000;

// Why a request must be refused, or null. Localhost only, same-origin only, JSON only.
export function check(req: { method: string; headers: Record<string, string | undefined> }, port: number): string | null {
	if (req.method !== 'POST') return 'method not allowed';
	const hosts = [`127.0.0.1:${port}`, `localhost:${port}`];
	if (!hosts.includes(req.headers.host ?? '')) return 'bad host';
	const origin = req.headers.origin;
	if (origin !== undefined && !hosts.some(h => origin === `http://${h}`)) return 'bad origin';
	if (!/^application\/json\s*(;|$)/i.test(req.headers['content-type'] ?? '')) return 'content type must be application/json';
	return null;
}

export async function handle(body: unknown, client: AdminClient): Promise<{ ok: true; value: unknown } | { ok: false; error: unknown }> {
	try {
		const { fn, args } = (body ?? {}) as { fn?: unknown; args?: unknown };
		if (typeof fn !== 'string' || !Object.hasOwn(ADMIN_FUNCTIONS, fn)) return { ok: false, error: 'unknown function' };
		if (args !== undefined && (typeof args !== 'object' || args === null || Array.isArray(args))) return { ok: false, error: 'args must be an object' };
		const { kind, ref } = ADMIN_FUNCTIONS[fn as keyof typeof ADMIN_FUNCTIONS];
		// The ref is chosen by the allow-list entry; its argument shape is validated by Convex itself.
		const run = client[kind] as (ref: unknown, args: unknown) => Promise<unknown>;
		return { ok: true, value: await run(ref, args ?? {}) };
	} catch (e) {
		return { ok: false, error: e instanceof ConvexError ? e.data : e instanceof Error ? e.message : String(e) };
	}
}
