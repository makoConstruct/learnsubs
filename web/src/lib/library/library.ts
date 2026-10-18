export function browseArgs(params: Pick<URLSearchParams, 'get' | 'getAll' | 'toString'>) {
	const q = params.get('q')?.trim().slice(0, 200);
	const kind = params.get('kind');
	const lang = params.get('lang');
	const number = (name: string) => { const value = params.get(name); return value && /^\d{4}$/.test(value) ? Number(value) : undefined; };
	const year = number('year'), decade = number('decade');
	const cursor = params.getAll('after').at(-1)?.slice(0, 300);
	return {
		...(q ? { q } : {}),
		...(['movie', 'series', 'episode', 'unresolved'].includes(kind ?? '') ? { kind: kind as 'movie' | 'series' | 'episode' | 'unresolved' } : {}),
		...(lang === 'ja' || lang === 'fr' ? { lang: lang as 'ja' | 'fr' } : {}),
		...(params.get('genre') ? { genre: params.get('genre')!.slice(0, 100) } : {}),
		...(params.get('country') ? { country: params.get('country')!.slice(0, 2) } : {}),
		...(year !== undefined ? { year } : {}),
		...(decade !== undefined && decade % 10 === 0 ? { decade } : {}),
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

// Provider requests cannot be cancelled through the Convex client. Invalidate their result instead.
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
