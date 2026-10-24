// The local console's calls (`npm run console` only): POST /__admin runs an allow-listed internal Convex function
// with the deploy key, server side (vite.config.ts, scripts/console-proxy.ts). Nothing here is in the site's build.

/** Runs `fn` (`module.name`) with `args`; a refusal or a failed function throws an Error with a readable message. */
export async function adminCall<T>(fn: string, args: object = {}): Promise<T> {
	const res = await fetch('/__admin', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ fn, args }) });
	let reply: { ok: true; value: T } | { ok: false; error: unknown };
	try { reply = await res.json(); } catch { throw new Error(`The console server answered ${res.status}. Is it running (npm run console)?`); }
	if (reply.ok) return reply.value;
	throw new Error(typeof reply.error === 'string' ? reply.error : JSON.stringify(reply.error));
}

/**
 * A query polled while the component lives: the next poll starts `everyMs` after the last one answered, and again
 * on `refresh()` (call it after a mutation). `args` may be a function of reactive state; returning 'skip' clears
 * the data. New args clear the old data, a refresh or a failed poll keeps it. Only the latest poll's answer is
 * used, and `data` is replaced only when the value changed, as a subscription would.
 */
export function adminQuery<T>(fn: string, args: object | (() => object | 'skip') = {}, everyMs = 15_000) {
	let data = $state.raw<T | undefined>(undefined);
	let error = $state<Error | undefined>(undefined);
	let runs = $state(0);
	let last = '', seen = '', started = 0;
	$effect(() => {
		const a = typeof args === 'function' ? args() : args;
		void runs;
		const key = a === 'skip' ? '' : JSON.stringify(a);
		if (key !== last) { data = undefined; error = undefined; last = key; seen = ''; }
		if (a === 'skip') { started++; return; }
		let timer: ReturnType<typeof setTimeout> | undefined;
		const poll = async () => {
			const n = ++started;
			try {
				const v = await adminCall<T>(fn, a), json = JSON.stringify(v);
				if (n !== started) return;
				if (json !== seen) { data = v; seen = json; }
				error = undefined;
			} catch (e) {
				if (n !== started) return;
				error = e instanceof Error ? e : new Error(String(e));
			}
			timer = setTimeout(poll, everyMs);
		};
		void poll();
		return () => { started++; clearTimeout(timer); };
	});
	return { get data() { return data; }, get error() { return error; }, refresh: () => { runs++; } };
}
