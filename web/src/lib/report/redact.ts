// What a problem report may carry. Reports are read only in the console, so film titles, file names and fingerprints
// can go in; what must not is anything that opens something: signed URLs, cowatch session tokens, file keys, auth
// tokens, SDP. Used by the browser as it collects a report and again by convex/reports.ts on what arrives.

/** Removes session tokens and keys from text that may otherwise be kept as written (a message, a page). */
export const scrub = (s: string) =>
	s.replace(/(cowatch=)[\w-]+/gi, '$1[token]')
		.replace(/\b[0-9a-f]{64}\b/gi, '[key]')
		.replace(/\beyJ[\w-]+\.[\w-]+\.[\w-]+/g, '[token]');

/** Text from errors and state: also no URLs, except the site's own paths (so stack frames keep their file and line). */
export function redactText(s: string, origin = '') {
	if (origin) s = s.split(origin).join('');
	return scrub(s.replace(/\bblob:\S+/gi, '[url]').replace(/[a-z][a-z0-9+.-]*:\/\/\S+/gi, '[url]'));
}

const PAGE_PARAMS = ['entry', 'job', 'series'];

/** A page's path, with only the query parameters that say which page it is (a cowatch link's token is not one). */
export function safePage(url: URL | Location) {
	const params = new URLSearchParams(url.search), kept = new URLSearchParams();
	for (const p of PAGE_PARAMS) { const v = params.get(p); if (v !== null) kept.set(p, v.slice(0, 64)); }
	if (params.has('cowatch')) kept.set('cowatch', '');
	const q = kept.toString();
	return scrub(url.pathname.slice(0, 200) + (q ? `?${q}` : ''));
}

const SECRET = /^(key|keys|secret|token|url|src|href|sdp|candidates?|wrappedKey|entryKey|fileKey|password|refreshToken)$/i;
const DEPTH = 6, ITEMS = 50, CHARS = 1000;

/** A JSON-safe copy of `value`: no functions or secret-named fields, files as their name, size and type, and bounded
 * in depth, array length and string length. */
export function bound(value: unknown, origin = '', depth = 0): unknown {
	if (value === null || typeof value === 'boolean') return value;
	if (typeof value === 'number') return Number.isFinite(value) ? value : String(value);
	if (typeof value === 'string') return redactText(value.length > CHARS ? `${value.slice(0, CHARS)}…` : value, origin);
	if (typeof value === 'bigint') return value.toString();
	if (typeof value !== 'object') return undefined;
	if (typeof Blob !== 'undefined' && value instanceof Blob)
		return { name: typeof File !== 'undefined' && value instanceof File ? value.name : undefined, size: value.size, type: value.type };
	if (value instanceof Error) return { name: value.name, message: bound(value.message, origin, depth + 1) };
	if (value instanceof Map) return bound(Object.fromEntries(value), origin, depth);
	if (value instanceof Set) return bound([...value], origin, depth);
	if (depth >= DEPTH) return '…';
	if (Array.isArray(value)) {
		const out = value.slice(0, ITEMS).map((v) => bound(v, origin, depth + 1) ?? null);
		if (value.length > ITEMS) out.push(`… ${value.length - ITEMS} more`);
		return out;
	}
	const out: Record<string, unknown> = {};
	for (const [k, v] of Object.entries(value)) {
		if (SECRET.test(k)) continue;
		const b = bound(v, origin, depth + 1);
		if (b !== undefined) out[k] = b;
	}
	return out;
}

export const MAX_CONTEXT = 64_000;

/** Shrinks a collected report until its JSON fits: the oldest log entries go first, then the largest sections. */
export function fit(ctx: { log?: unknown[]; [k: string]: unknown }, max = MAX_CONTEXT): string {
	let json = JSON.stringify(ctx);
	const size = (s: string) => new TextEncoder().encode(s).length;
	while (size(json) > max && ctx.log?.length) { ctx.log = ctx.log.slice(1); json = JSON.stringify(ctx); }
	while (size(json) > max) {
		const [largest] = Object.keys(ctx).filter((k) => typeof ctx[k] === 'object' && ctx[k] !== null)
			.sort((a, b) => JSON.stringify(ctx[b]).length - JSON.stringify(ctx[a]).length);
		if (!largest) return json.slice(0, max);
		ctx[largest] = '(left out: too large)';
		json = JSON.stringify(ctx);
	}
	return json;
}
