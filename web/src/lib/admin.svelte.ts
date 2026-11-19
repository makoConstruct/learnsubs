// The local console's calls (`npm run console` only): POST /__admin runs an allow-listed internal Convex function
// with the deploy key, server side (vite.config.ts, scripts/console-proxy.ts). Nothing here is in the site's build.
import { BUDGETS } from '../../scripts/admin-budget';
import { attention } from './attention.svelte.ts';

/** Runs `fn` (`module.name`) with `args`; a refusal or a failed function throws an Error with a readable message. */
export async function adminCall<T>(fn: string, args: object = {}): Promise<T> {
	const res = await fetch('/__admin', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ fn, args }) });
	let reply: { ok: true; value: T } | { ok: false; error: unknown };
	try { reply = await res.json(); } catch { throw new Error(`The console server answered ${res.status}. Is it running (npm run console)?`); }
	if (reply.ok) return reply.value;
	throw new Error(typeof reply.error === 'string' ? reply.error : JSON.stringify(reply.error));
}

/**
 * A query polled while the component lives and the page is seen and used (attention.svelte.ts): the next poll starts
 * `everyMs` (by default the function's budgeted interval, scripts/admin-budget.ts) after the last one answered, at once
 * when the page wakes, and on `refresh()` (call it after a mutation), which polls even while it sleeps, since the person
 * just acted. `args` may be a function of reactive state; returning 'skip' clears the data. New args clear the old data,
 * a refresh, a failed poll or sleep keeps it. Only the latest poll's answer for the current args is used, and `data` is
 * replaced only when the value changed, as a subscription would.
 */
export function adminQuery<T>(fn: string, args: object | (() => object | 'skip') = {}, everyMs?: number) {
	// The server refuses a function missing from the table anyway, so here it's a mistake in the code.
	if (!Object.hasOwn(BUDGETS, fn)) throw new Error(`${fn} has no budget in scripts/admin-budget.ts.`);
	const every = everyMs ?? BUDGETS[fn].everyMs;
	let data = $state.raw<T | undefined>(undefined);
	let error = $state<Error | undefined>(undefined);
	let runs = $state(0);
	let last = '', seen = '', started = 0, refreshed = 0;
	$effect(() => {
		const a = typeof args === 'function' ? args() : args;
		const r = runs, awake = attention.awake;
		const key = a === 'skip' ? '' : JSON.stringify(a);
		if (key !== last) { data = undefined; error = undefined; last = key; seen = ''; started++; }
		// A refresh asked while skipped is spent here, not kept for a later run.
		const asked = r !== refreshed;
		refreshed = r;
		if (a === 'skip') return;
		if (!awake && !asked) return;
		let timer: ReturnType<typeof setTimeout> | undefined, live = true;
		const poll = async () => {
			const n = ++started;
			try {
				const v = await adminCall<T>(fn, a), json = JSON.stringify(v);
				if (n === started && json !== seen) { data = v; seen = json; }
				if (n === started) error = undefined;
			} catch (e) {
				if (n === started) error = e instanceof Error ? e : new Error(String(e));
			}
			// A poll answering after its run ended (asleep, refreshed, new args, unmounted) schedules nothing.
			if (live && attention.awake) timer = setTimeout(poll, every);
		};
		void poll();
		return () => { live = false; clearTimeout(timer); };
	});
	return { get data() { return data; }, get error() { return error; }, refresh: () => { runs++; } };
}
