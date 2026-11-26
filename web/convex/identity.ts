import { v } from 'convex/values';
import { fault, userError } from './errors';
import { internalMutation, query, type MutationCtx, type DatabaseReader } from './_generated/server';
import type { Doc, Id } from './_generated/dataModel';
import { displayTitles, manualMetadata, metadataIn, normalizedTitle, searchableTitle, titleSearchTexts, portableMedia, preserveRomanizationChoices, withSpokenOriginal, type IdentityDraft, type WorkMetadata } from '../src/lib/library/metadata';

/** The viewer's language, which library and identity queries give names and descriptions in (metadataIn). */
export const display = v.optional(v.string());
export const shownIn = (language = 'en') => {
	if (language.length > 35) throw userError('site.badLookup');
	return (m: WorkMetadata) => metadataIn(m, language);
};

const kind = v.union(v.literal('movie'), v.literal('other'), v.literal('series'));
const clean = (title: string) => title.trim().replace(/\s+/g, ' ');
const episodeTitle = (title: string, season: number | undefined, episode: number | undefined) => `${title} · S${String(season).padStart(2, '0')}E${String(episode).padStart(2, '0')}`;
/** Episode titles follow reviewed series metadata without rewriting every child. */
export function identityTitle(work: Doc<'works'>, parent?: Doc<'works'> | null): string {
	if (work.kind === 'episode' && parent) return episodeTitle(identityTitle(parent), work.seasonNumber, work.episodeNumber);
	return work.metadata ? displayTitles(work.metadata).title : work.title;
}
function number(value: number | undefined, label: string, minimum: number): number {
	if (value === undefined || !Number.isSafeInteger(value) || value < minimum || value > 2_147_483_647) throw label === 'season' ? userError('site.badSeason') : userError('site.badEpisode');
	return value;
}
/** Library identities whose titles contain `title`. Only works with learnsubs are offered (not, say, one an abandoned
 * upload made); the search index narrows them, then titles are matched exactly as before. */
export const suggest = query({ args: { title: v.string(), kind, display }, handler: async (ctx, a) => {
	const title = searchableTitle(a.title), shown = shownIn(a.display);
	if (!title || title.length > 200) return [];
	const rows = await ctx.db.query('libraryItems').withSearchIndex('search', s => s.search('search', title).eq('kind', a.kind)).take(50);
	const works = (await Promise.all(rows.map(r => r.workId ? ctx.db.get(r.workId) : null))).filter((w): w is Doc<'works'> => !!w);
	const matches = works.filter(w => [w.title, ...titleSearchTexts(w.metadata)].some(t => searchableTitle(t).includes(title)));
	return Promise.all(matches.sort((a, b) => a.title.localeCompare(b.title)).slice(0, 20).map(async work => {
		const duplicate = matches.filter(w => normalizedTitle(w.title) === normalizedTitle(work.title)).length > 1;
		const examples: { no: number; minutes: number }[] = [];
		if (duplicate) {
			const ids = [work._id, ...work.kind === 'series' ? (await ctx.db.query('works').withIndex('by_series', q => q.eq('seriesId', work._id)).take(50)).map(e => e._id) : []];
			for (const id of ids) {
				if (examples.length >= 3) break;
				for (const { no, minutes } of await ctx.db.query('entries').withIndex('by_work', q => q.eq('workId', id)).take(3 - examples.length)) examples.push({ no, minutes });
			}
		}
		return { id: work._id, title: work.title, kind: work.kind as 'movie' | 'series' | 'other',
			...(work.metadata ? { metadata: shown(work.metadata) } : {}),
			...(duplicate ? { examples } : {}) };
	}));
} });

/** Resolve only an explicit choice. Called in the job/admin transaction, never during lookup. `spoken`: the language of
 * the recording it is chosen for, whose label is the native title where the provider marks none (withSpokenOriginal). */
export async function resolveIdentity(ctx: MutationCtx, a: IdentityDraft, enrichExisting = false, spoken?: string) {
	let title = clean(a.title);
	if (!title || title.length > 200) throw userError('site.titleLength');
	let seasonNumber: number | undefined, episodeNumber: number | undefined;
	if (a.kind === 'series') { seasonNumber = number(a.seasonNumber, 'season', 0); episodeNumber = number(a.episodeNumber, 'episode', 1); }
	else if (a.seasonNumber !== undefined || a.episodeNumber !== undefined) throw userError('site.standaloneNumbers');
	let root = a.existingId ? await ctx.db.get(a.existingId) : null;
	if (a.existingId && (!root || root.kind !== a.kind)) throw userError('site.sameType');
	if (a.qid) {
		if (!/^Q[1-9]\d*$/.test(a.qid) || a.unverified) throw fault('site.badProvider');
		const provider = await ctx.db.query('metadataEntities').withIndex('by_qid', q => q.eq('qid', a.qid!)).unique();
		if (!provider || provider.data.kind !== a.kind) throw userError('site.lookupFirst');
		const matches = await ctx.db.query('works').withIndex('by_wikidata', q => q.eq('wikidataId', a.qid)).collect();
		if (matches.length > 1) throw userError('site.duplicateProvider');
		if (root && root.wikidataId !== a.qid && !enrichExisting) throw userError('site.changeProvider');
		if (root && matches[0] && matches[0]._id !== root._id) throw userError('site.providerExists');
		root ??= matches[0] ?? null;
		// A snapshot of this provider record that already took an original keeps its language, through whichever recording
		// it is enriched (a dub's, say).
		const kept = root?.metadata?.qid === a.qid ? root.metadata.titles.find(t => t.native)?.language : undefined;
		const metadata = withSpokenOriginal(preserveRomanizationChoices(provider.data, root?.metadata), kept ?? spoken);
		title = displayTitles(metadata).title;
		const fields = { kind: a.kind, title, wikidataId: a.qid, metadata, year: metadata.years[0], search: titleSearchTexts(metadata).join(' '), updatedAt: Date.now() };
		if (root) {
			// Ordinary creators reuse the stable identity; only admin enrichment updates its snapshot.
			if (enrichExisting) await ctx.db.patch(root._id, fields);
		} else { const id = await ctx.db.insert('works', fields); root = (await ctx.db.get(id))!; }
	} else {
		if (!root && !a.unverified) throw userError('site.chooseMatch');
		if (root && normalizedTitle(root.title) !== normalizedTitle(title)) throw userError('site.titleMismatch');
		if (!root) { const id = await ctx.db.insert('works', { kind: a.kind, title, search: title, updatedAt: Date.now() }); root = (await ctx.db.get(id))!; }
	}
	const rootId = root!._id, rootTitle = enrichExisting ? title : root!.title;
	if (a.kind !== 'series') return { workId: rootId, title: rootTitle };
	const display = episodeTitle(rootTitle, seasonNumber, episodeNumber);
	const episodes = (await ctx.db.query('works').withIndex('by_series', q => q.eq('seriesId', rootId)).collect()).filter(w => w.kind === 'episode' && w.seasonNumber === seasonNumber && w.episodeNumber === episodeNumber);
	if (episodes.length > 1) throw userError('site.duplicateEpisode');
	if (episodes[0]) return { workId: episodes[0]._id, title: display };
	const workId = await ctx.db.insert('works', { kind: 'episode', title: display, seriesId: rootId, seasonNumber, episodeNumber, search: display, updatedAt: Date.now() });
	return { workId, title: display };
}
export async function identitySnapshot(db: DatabaseReader, id: Id<'works'>) {
	const work = await db.get(id);
	if (!work || work.kind === 'series') return undefined;
	const root = work.seriesId ? await db.get(work.seriesId) : work;
	return portableMedia(root?.metadata ?? manualMetadata(root?.title ?? work.title), work.kind, work.kind === 'episode' ? { seasonNumber: work.seasonNumber, episodeNumber: work.episodeNumber } : {});
}
// For manual admin integrations (`npx convex run identity:confirm`) and tests; no client creates works without a job.
// No title-based reuse.
export const confirm = internalMutation({ args: { title: v.string(), kind, seasonNumber: v.optional(v.number()), episodeNumber: v.optional(v.number()), existingId: v.optional(v.id('works')) }, handler: (ctx, a) => resolveIdentity(ctx, { ...a, unverified: true }) });

export const playable = query({ args: { rootId: v.id('works'), seasonNumber: v.optional(v.number()), episodeNumber: v.optional(v.number()) }, handler: async (ctx, a) => {
	const root = await ctx.db.get(a.rootId);
	if (!root) return null;
	if (root.kind !== 'series') return root._id;
	const episodes = (await ctx.db.query('works').withIndex('by_series', q => q.eq('seriesId', root._id)).collect()).filter(w => w.seasonNumber === a.seasonNumber && w.episodeNumber === a.episodeNumber);
	return episodes.length === 1 ? episodes[0]._id : null;
} });
