import { isSpoken } from '../languages';

/** The listing's filters from its URL. Without a language there, it's the one the viewer is learning; `lang=all` is all. */
export function browseArgs(params: Pick<URLSearchParams, 'get' | 'getAll' | 'toString'>, learning: string | null = null) {
	const q = params.get('q')?.trim().slice(0, 200);
	const kind = params.get('kind');
	const lang = params.get('lang') ?? learning;
	const genre = params.get('genre');
	const cursor = params.getAll('after').at(-1)?.slice(0, 300);
	return {
		...(q ? { q } : {}),
		...(['other', 'movie', 'series', 'episode', 'unresolved'].includes(kind ?? '') ? { kind: kind as 'movie' | 'other' | 'series' | 'episode' | 'unresolved' } : {}),
		...(isSpoken(lang) ? { lang } : {}),
		...(genre && /^Q[1-9]\d*$/.test(genre) ? { genre } : {}),
		...(cursor ? { cursor } : {}), limit: 24
	};
}

export function pageHref(params: Pick<URLSearchParams, 'get' | 'getAll' | 'toString'>, next: string | null) {
	const result = new URLSearchParams(params.toString());
	const history = result.getAll('after');
	result.delete('after');
	if (next) history.push(next); else history.pop();
	for (const cursor of history) result.append('after', cursor);
	return `/listings${result.size ? `?${result}` : ''}`;
}

// Convex requests cannot be cancelled through the client. Invalidate their result instead.
export function createRequestGate() {
	let generation = 0;
	return {
		invalidate() { generation++; },
		async run<T>(load: () => Promise<T>, apply: (value: T) => void, fail: (error: unknown) => void, settled: () => void = () => {}) {
			const request = ++generation;
			try { const result = await load(); if (request === generation) apply(result); }
			catch (error) { if (request === generation) fail(error); }
			finally { if (request === generation) settled(); }
		}
	};
}
