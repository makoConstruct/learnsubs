import { isOriginalLanguage, isSpoken, isTranslationLanguage, normalizeLanguage, parseTranslationTag } from '../languages';

/** The listing's filters from its URL. Without a language there, it's the one the viewer is learning; `lang=all` is all. */
export function browseArgs(params: Pick<URLSearchParams, 'get' | 'getAll' | 'toString'>, learning: string | null = null, native = 'en') {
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
		...(params.get('translated') ? { translated: translationFilter(params, native) } : {}),
		...(cursor ? { cursor } : {}), limit: 24
	};
}

/** The next page (`next`, its cursor) or the one before (null) of a page listed with `after` cursors, at `path`. */
export function pageHref(params: Pick<URLSearchParams, 'get' | 'getAll' | 'toString'>, next: string | null, path = '/listings') {
	const result = new URLSearchParams(params.toString());
	const history = result.getAll('after');
	result.delete('after');
	if (next) history.push(next); else history.pop();
	for (const cursor of history) result.append('after', cursor);
	return `${path}${result.size ? `?${result}` : ''}`;
}

/** The first page of the listing with the same filters. */
export function firstPageHref(params: Pick<URLSearchParams, 'toString'>) {
	const result = new URLSearchParams(params.toString());
	result.delete('after');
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

/** The language the listing shows translations in: the URL's, else the viewer's own. */
export const translationFilter = (params: Pick<URLSearchParams, 'get'>, native: string) => {
	const tr = params.get('tr');
	return tr && isTranslationLanguage(tr) ? tr : native;
};

export type Pairs = { spoken: string; works: number; translations: { language: string; subtitles: number; gloss: number; any: number }[] }[];
export type TranslationState = { spoken: string } & ({ state: 'same' | 'add' } | { state: 'some'; n: number; total: number } | { state: 'all'; kinds: ('subtitles' | 'gloss')[] });
/** What a library row has in `language`, per recording: only the one in `spoken`, if it's given and the row has it. */
/** The languages a work was made in: those of its native titles. Empty when its metadata doesn't say. */
export const originalLanguagesOf = (titles?: readonly { language: string; native?: boolean }[]) =>
	[...new Set((titles ?? []).filter((t) => t.native).map((t) => normalizeLanguage(t.language)))];
/** The items in a work's original languages first, the rest in their order. */
export const originalFirst = <T>(items: readonly T[], code: (item: T) => string, originals: readonly string[]) =>
	[...items].sort((a, b) => Number(isOriginalLanguage(code(b), originals)) - Number(isOriginalLanguage(code(a), originals)));

export function translationStates(pairs: Pairs, language: string, spoken?: string | null, originals: readonly string[] = []): TranslationState[] {
	// A recording in the language being read has nothing to translate: it's left out, unless it's all there is.
	const states = pairs.filter((p) => !spoken || p.spoken === spoken).map((pair): TranslationState => {
		if (pair.spoken === language) return { spoken: pair.spoken, state: 'same' };
		const found = pair.translations.find((x) => x.language === language);
		if (!found) return { spoken: pair.spoken, state: 'add' };
		if (found.any < pair.works) return { spoken: pair.spoken, state: 'some', n: found.any, total: pair.works };
		return { spoken: pair.spoken, state: 'all', kinds: [...(found.subtitles ? ['subtitles' as const] : []), ...(found.gloss ? ['gloss' as const] : [])] };
	});
	const others = states.filter((s) => s.state !== 'same');
	return others.length ? originalFirst(others, (s) => s.spoken, originals) : states.slice(0, 1);
}

/** A link that carries the language a gloss is wanted in, as a translationTag ('ko', 'zh-TW'), through the title and
 * entry pages to /watch (`gloss`). */
export function withGloss(href: string, tag: string | null | undefined): string {
	if (!tag) return href;
	const url = new URL(href, 'https://x.invalid');
	url.searchParams.set('gloss', tag);
	return url.pathname + url.search;
}
/** A recording's place in the archive: its title's page, at the recording when it's known, as /entry/N leads there. */
export const titleHref = (workId: string, no: number | undefined, gloss?: string | null) =>
	withGloss(`/library/${workId}`, gloss) + (no === undefined ? '' : `#entry-${no}`);
/** The translationTag a page was asked to carry towards a gloss, if it's one a gloss can be made in (parseTranslationTag:
 * 'ko' or 'zh-TW', not 'zh-HK' or 'zh-tw'). */
export const glossParam = (params: Pick<URLSearchParams, 'get'>) => { const tag = params.get('gloss'); return tag && parseTranslationTag(tag) ? tag : null; };
