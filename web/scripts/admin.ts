import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { ConvexHttpClient } from 'convex/browser';
import { getFunctionName, type FunctionArgs, type FunctionReference, type FunctionReturnType } from 'convex/server';
import { BUDGETS, BudgetRefusal, take, type Bucket } from './admin-budget';

// Convex hides admin auth from its public client typings. Keep the privileged adapter here.
export type AdminClient = {
	[K in 'query' | 'mutation' | 'action']: <F extends FunctionReference<K, 'internal'>>(fn: F, args: FunctionArgs<F>) => Promise<FunctionReturnType<F>>;
};
import { internal } from '../convex/_generated/api';
import type { Id } from '../convex/_generated/dataModel';
import type { ArchiveBackend } from '../src/lib/learnsub/unopenable';

/** Where the buckets are kept between calls, processes and tabs. */
export type BudgetStore = { read(): Record<string, Bucket>; write(s: Record<string, Bucket>): void };

/** Buckets in a JSON file: missing or unreadable means none spent yet. Written whole, through a rename, so another
 * process never reads half a file; a file that can't be written fails the write, with its path. */
export function fileStore(path: string): BudgetStore {
	return {
		read() {
			try {
				const s: unknown = JSON.parse(readFileSync(path, 'utf8'));
				return s && typeof s === 'object' && !Array.isArray(s) ? s as Record<string, Bucket> : {};
			} catch {
				return {};
			}
		},
		write(s) {
			try {
				mkdirSync(dirname(path), { recursive: true });
				const tmp = `${path}.${process.pid}.tmp`;
				writeFileSync(tmp, JSON.stringify(s));
				renameSync(tmp, path);
			} catch (error) {
				const code = (error as { code?: unknown }).code;
				throw new Error(`Could not write the admin budget file ${path}${typeof code === 'string' ? ` (${code})` : ''}.`, { cause: error });
			}
		}
	};
}

/** ~/.cache/learnsubs/admin-budget-<deployment>.json: the deployment's host's first label, or `local`. */
function budgetPath(url: string) {
	const host = new URL(url).hostname;
	const label = host === 'localhost' || host === '127.0.0.1' || host === '[::1]' ? 'local' : host.split('.')[0].replace(/[^\w-]/g, '_');
	return join(homedir(), '.cache', 'learnsubs', `admin-budget-${label}.json`);
}

/** `raw` with every call spending from its function's budget (scripts/admin-budget.ts), refused with a BudgetRefusal when
 * the bucket is empty, the function has none or the spend can't be recorded; a 'release' function's call instead waits
 * (`wait`) for its next token. A query asked again with the same arguments within its interval gets the last answer and
 * spends nothing; a mutation or action forgets those answers. */
export function guard(raw: AdminClient, store: BudgetStore, now: () => number, wait: (ms: number) => Promise<unknown> = sleep): AdminClient {
	const answers = new Map<string, { until: number; value: Promise<unknown> }>();
	const forget = () => answers.clear();
	const method = (kind: 'query' | 'mutation' | 'action') => async (fn: FunctionReference<typeof kind, 'internal'>, args: unknown) => {
		const name = getFunctionName(fn).replace(':', '.');
		if (!Object.hasOwn(BUDGETS, name)) throw new BudgetRefusal(`${name} has no budget in scripts/admin-budget.ts.`);
		const b = BUDGETS[name], key = `${name}\0${JSON.stringify(args ?? {})}`;
		let t: number;
		for (;;) {
			t = now();
			for (const [k, a] of answers) if (a.until <= t) answers.delete(k);
			const kept = kind === 'query' && answers.get(key);
			if (kept) return kept.value;
			const buckets = store.read(), spent = take(b, buckets[name], t);
			// Kept refused or not: a refusal's state is the bucket as of now, so one dated later is put right.
			buckets[name] = spent.state;
			// Unrecorded, the spend would be free: the call doesn't run.
			try { store.write(buckets); } catch (error) { throw new BudgetRefusal(error instanceof Error ? error.message : String(error), { cause: error }); }
			if (spent.ok) break;
			if (b.use !== 'release') throw new BudgetRefusal(`${name} is over its budget for the database: try again in ${Math.ceil(spent.waitMs / 1000)} s.`);
			await wait(spent.waitMs);
		}
		const value = (raw[kind] as (fn: unknown, args: unknown) => Promise<unknown>).call(raw, fn, args);
		if (kind === 'query') {
			answers.set(key, { until: t + b.everyMs, value });
			value.catch(() => { if (answers.get(key)?.value === value) answers.delete(key); });
		} else {
			// Before and after: a query answered while it ran may have read what it changes.
			forget();
			value.then(forget, forget);
		}
		return value;
	};
	return { query: method('query'), mutation: method('mutation'), action: method('action') } as AdminClient;
}

export function admin(opts: { store?: BudgetStore; now?: () => number } = {}) {
	const url = process.env.PUBLIC_CONVEX_URL, key = process.env.CONVEX_DEPLOY_KEY;
	if (!url || !key) throw new Error('Set PUBLIC_CONVEX_URL and CONVEX_DEPLOY_KEY for the deployment to maintain.');
	const http = new ConvexHttpClient(url, { logger: false });
	// Internal functions are accessible only with deployment admin credentials.
	(http as unknown as { setAdminAuth(key: string): void }).setAdminAuth(key);
	const client = guard(http as unknown as AdminClient, opts.store ?? fileStore(budgetPath(url)), opts.now ?? Date.now);
	const backend: ArchiveBackend = {
		inventory: args => client.query(internal.upgrades.inventory, args),
		layers: args => client.action(internal.upgrades.layers, { entryId: args.entryId as Id<'entries'> })
	};
	return { client, backend };
}
export async function waitIdle(client: AdminClient, timeoutSeconds = 900, signal?: AbortSignal) {
	const deadline = Date.now() + timeoutSeconds * 1000;
	for (;;) {
		signal?.throwIfAborted();
		const { active } = await client.query(internal.upgrades.releaseStatus, {});
		if (!active) { console.log('Generation jobs drained.'); return; }
		if (Date.now() >= deadline) throw new Error(`${active} generation job(s) still active; release blocked.`);
		console.log(`Waiting for ${active} generation job(s).`);
		await sleep(10_000, undefined, { signal });
	}
}
