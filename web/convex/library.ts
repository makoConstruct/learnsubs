import { mutation, query, type DatabaseReader } from './_generated/server';
import { ConvexError, v } from 'convex/values';
import { lang, workKind } from './schema';
import { isConsoleKey } from './settings';
import type { Doc, Id } from './_generated/dataModel';

export type LibraryItem = {
	id: Id<'works'> | Id<'entries'>; kind: 'movie' | 'series' | 'episode' | 'unresolved';
	title: string; entryCount: number; languages: string[]; href: string;
};
type Group = { item: LibraryItem; entries: Doc<'entries'>[]; search: string };
const languages = (entries: Doc<'entries'>[]) => [...new Set(entries.map((e) => e.lang))].sort();
const href = (work: Doc<'works'>) => `/library/${work._id}`;
function item(work: Doc<'works'>, entries: Doc<'entries'>[]): LibraryItem {
	return { id: work._id, kind: work.kind, title: work.title, entryCount: entries.length, languages: languages(entries), href: href(work) };
}
async function archive(db: DatabaseReader): Promise<Group[]> {
	// This archive is currently small (as with entries.totals). Read entries, never the provider catalog.
	const entries = await db.query('entries').collect();
	const works = new Map<Id<'works'>, Doc<'works'>>();
	for (const id of new Set(entries.flatMap((e) => e.workId ? [e.workId] : []))) {
		const work = await db.get(id); if (work) works.set(id, work);
	}
	for (const seriesId of new Set([...works.values()].flatMap((w) => w.seriesId ? [w.seriesId] : []))) {
		const work = await db.get(seriesId); if (work) works.set(seriesId, work);
	}
	const grouped = new Map<string, Group>();
	for (const entry of entries) {
		const linked = entry.workId && works.get(entry.workId);
		const work = linked && (linked.kind === 'episode' && linked.seriesId ? works.get(linked.seriesId) ?? linked : linked);
		const id = work?._id ?? entry._id;
		const group = grouped.get(id);
		if (group) { group.entries.push(entry); group.search += ` ${entry.title} ${linked ? linked.title : ''}`; }
		else grouped.set(id, {
			item: work ? item(work, []) : { id: entry._id, kind: 'unresolved', title: entry.title, entryCount: 0, languages: [], href: `/entry/${entry.no}` },
			entries: [entry], search: [work?.title, linked && linked.title, entry.title].filter(Boolean).join(' ')
		});
	}
	return [...grouped.values()].map((g) => ({ ...g, item: { ...g.item, entryCount: g.entries.length, languages: languages(g.entries) } })).sort((a, b) => a.item.title.localeCompare(b.item.title) || a.item.id.localeCompare(b.item.id));
}
function paginate<T extends { id: string }>(items: T[], cursor?: string, limit = 24) {
	if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new ConvexError('Page size must be from 1 to 100.');
	if (cursor && cursor.length > 300) throw new ConvexError('Invalid library cursor.');
	const offset = cursor ? items.findIndex((i) => i.id === cursor) + 1 : 0;
	if (cursor && offset === 0) throw new ConvexError('Library changed. Reload the first page.');
	const page = items.slice(offset, offset + limit);
	return { items: page, nextCursor: offset + limit < items.length ? page.at(-1)!.id : null };
}
export const browse = query({ args: {
	q: v.optional(v.string()), kind: v.optional(v.union(workKind, v.literal('unresolved'))), lang: v.optional(lang), cursor: v.optional(v.string()), limit: v.optional(v.number())
}, handler: async (ctx, a) => {
	if ((a.q?.length ?? 0) > 200) throw new ConvexError('Search titles must be 200 characters or fewer.');
	const q = a.q?.trim().toLocaleLowerCase();
	const groups = await archive(ctx.db);
	return paginate(groups.filter(({ item: i, search }) => (!q || search.toLocaleLowerCase().includes(q)) && (!a.kind || i.kind === a.kind) && (!a.lang || i.languages.includes(a.lang))).map((g) => g.item), a.cursor, a.limit);
} });
export const facets = query({ args: {}, handler: async (ctx) => {
	const groups = await archive(ctx.db); const items = groups.map((g) => g.item);
	return { kinds: [...new Set(items.map((i) => i.kind))].sort(), languages: [...new Set(items.flatMap((i) => i.languages))].sort() };
} });
export const work = query({ args: { id: v.id('works') }, handler: async (ctx, { id }) => {
	const metadata = await ctx.db.get(id); if (!metadata) return null;
	const entries = await ctx.db.query('entries').withIndex('by_work', (q) => q.eq('workId', id)).collect();
	const seasons: { seasonNumber: number; episodes: (LibraryItem & { seasonNumber?: number; episodeNumber?: number; entries: Doc<'entries'>[] })[] }[] = [];
	if (metadata.kind === 'series') {
		const episodes = await ctx.db.query('works').withIndex('by_series', (q) => q.eq('seriesId', id)).collect();
		for (const episode of episodes.sort((a, b) => (a.seasonNumber ?? 0) - (b.seasonNumber ?? 0) || (a.episodeNumber ?? 0) - (b.episodeNumber ?? 0))) {
			const versions = await ctx.db.query('entries').withIndex('by_work', (q) => q.eq('workId', episode._id)).collect();
			if (!versions.length) continue;
			const seasonNumber = episode.seasonNumber ?? 0;
			let season = seasons.find((s) => s.seasonNumber === seasonNumber);
			if (!season) { season = { seasonNumber, episodes: [] }; seasons.push(season); }
			season.episodes.push({ ...item(episode, versions), seasonNumber, episodeNumber: episode.episodeNumber, entries: versions.sort((a, b) => a.no - b.no) });
		}
	}
	if (!entries.length && !seasons.length) return null;
	return { ...item(metadata, entries.length ? entries : seasons.flatMap((s) => s.episodes.flatMap((e) => e.entries))), seriesId: metadata.seriesId, seasonNumber: metadata.seasonNumber, episodeNumber: metadata.episodeNumber, entries: entries.sort((a, b) => a.no - b.no), seasons };
} });
export const unresolved = query({ args: { key: v.string(), cursor: v.optional(v.string()), limit: v.optional(v.number()) }, handler: async (ctx, { key, cursor, limit }) => {
	if (!isConsoleKey(key)) throw new ConvexError('Wrong console key.');
	const entries = await ctx.db.query('entries').withIndex('by_work', (q) => q.eq('workId', undefined)).collect();
	return paginate(entries.sort((a, b) => a.no - b.no).map((e) => ({ ...e, id: e._id })), cursor, limit);
} });
export const linkEntry = mutation({ args: { key: v.string(), entryId: v.id('entries'), workId: v.id('works') }, handler: async (ctx, { key, entryId, workId }) => {
	if (!isConsoleKey(key)) throw new ConvexError('Wrong console key.');
	const entry = await ctx.db.get(entryId), work = await ctx.db.get(workId);
	if (!entry || !work || work.kind === 'series') throw new ConvexError('Choose an existing film or episode.');
	await ctx.db.patch(entryId, { workId, title: work.title, titleSrc: work.titleSrc, year: work.year, search: [work.search, entry.edition].join(' ') });
	return entryId;
} });
