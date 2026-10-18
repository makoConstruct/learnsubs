import { action, internalMutation, internalQuery, type ActionCtx } from './_generated/server';
import { v, ConvexError } from 'convex/values';
import { internal } from './_generated/api';
import type { Doc, Id } from './_generated/dataModel';
import { workFields, workKind } from './schema';
import { attribution as credit, candidate, fetchMetadata, integer, list, record, text, type ProviderRecord } from './metadataProvider';

export const attribution = action({ args: {}, handler: async () => credit });
export const cached = internalQuery({ args: { path: v.string() }, handler: async (ctx, { path }) => {
	const row = await ctx.db.query('metadataCache').withIndex('by_path', (q) => q.eq('path', path)).unique();
	return row && row.expiresAt > Date.now() ? row.data : null;
} });
export const cache = internalMutation({ args: { path: v.string(), data: v.optional(v.any()) }, handler: async (ctx, { path, data }) => {
	const row = await ctx.db.query('metadataCache').withIndex('by_path', (q) => q.eq('path', path)).unique();
	if (data === undefined) {
		if (row) await ctx.db.delete(row._id);
		return;
	}
	const value = { path, data, expiresAt: Date.now() + 86_400_000 };
	if (row) await ctx.db.replace(row._id, value); else await ctx.db.insert('metadataCache', value);
} });
async function load(ctx: ActionCtx, path: string, validate: (data: ProviderRecord) => void = () => {}): Promise<ProviderRecord> {
	const old = await ctx.runQuery(internal.metadata.cached, { path });
	if (old) {
		try {
			const data = record(old);
			validate(data);
			return data;
		} catch (error) {
			await ctx.runMutation(internal.metadata.cache, { path });
			throw error;
		}
	}
	const data = await fetchMetadata(path);
	validate(data);
	await ctx.runMutation(internal.metadata.cache, { path, data });
	return data;
}
export const lookup = internalQuery({ args: { kind: workKind, providerId: v.number() }, handler: (ctx, a) => ctx.db.query('works').withIndex('by_provider', (q) => q.eq('provider', 'tmdb').eq('kind', a.kind).eq('providerId', a.providerId)).unique() });
export const store = internalMutation({ args: workFields, handler: async (ctx, data) => {
	const old = await ctx.db.query('works').withIndex('by_provider', (q) => q.eq('provider', 'tmdb').eq('kind', data.kind).eq('providerId', data.providerId)).unique();
	if (old) return old._id;
	return ctx.db.insert('works', data);
} });
export const search = action({ args: { q: v.string(), kind: v.union(v.literal('movie'), v.literal('series')) }, handler: async (ctx, { q, kind }) => {
	q = q.trim(); if (q.length > 200) throw new ConvexError('Search titles must be 200 characters or fewer.');
	if (!q) return [];
	const data = await load(ctx, `search/${kind === 'movie' ? 'movie' : 'tv'}?query=${encodeURIComponent(q)}&include_adult=false`);
	return list(data.results).slice(0, 20).map((d) => candidate(d, kind));
} });
export const seasons = action({ args: { seriesProviderId: v.number() }, handler: async (ctx, { seriesProviderId }) => {
	const data = await load(ctx, `tv/${integer(seriesProviderId, 'series ID')}`);
	return list(data.seasons).map((s) => ({ seasonNumber: integer(s.season_number, 'season number', 0), title: text(s.name, 500), episodeCount: s.episode_count, posterPath: candidate({ ...s, id: s.id ?? 1 }, 'series').posterPath }));
} });
export const episodes = action({ args: { seriesProviderId: v.number(), seasonNumber: v.number() }, handler: async (ctx, { seriesProviderId, seasonNumber }) => {
	const data = await load(ctx, `tv/${integer(seriesProviderId, 'series ID')}/season/${integer(seasonNumber, 'season number', 0)}`);
	return list(data.episodes).map((e) => ({ ...candidate(e, 'episode'), seriesProviderId, seasonNumber, episodeNumber: integer(e.episode_number, 'episode number') }));
} });

type ResolveArgs = { kind: 'movie' | 'series' | 'episode'; providerId: number; seriesProviderId?: number; seasonNumber?: number; episodeNumber?: number };
async function resolveWork(ctx: ActionCtx, a: ResolveArgs): Promise<Id<'works'>> {
	integer(a.providerId, 'provider ID');
	if (a.kind === 'episode' && (a.seriesProviderId === undefined || a.seasonNumber === undefined || a.episodeNumber === undefined)) throw new ConvexError('Select a series, season and episode.');
	if (a.kind === 'episode') { integer(a.seriesProviderId!, 'series ID'); integer(a.seasonNumber!, 'season number', 0); integer(a.episodeNumber!, 'episode number'); }
	const old: Doc<'works'> | null = await ctx.runQuery(internal.metadata.lookup, { kind: a.kind, providerId: a.providerId });
	if (old) {
		if (a.kind === 'episode') {
			const series: Doc<'works'> | null = await ctx.runQuery(internal.metadata.lookup, { kind: 'series', providerId: a.seriesProviderId! });
			if (!series || old.seriesId !== series._id || old.seasonNumber !== a.seasonNumber || old.episodeNumber !== a.episodeNumber) throw new ConvexError('Episode identity does not match its series and season.');
		}
		return old._id;
	}
	let seriesId: Id<'works'> | undefined;
	let parent: Doc<'works'> | null = null;
	// Fetch the episode before persisting its parent, so failures cannot create partial hierarchy.
	const path = a.kind === 'episode' ? `tv/${a.seriesProviderId}/season/${a.seasonNumber}/episode/${a.episodeNumber}` : `${a.kind === 'movie' ? 'movie' : 'tv'}/${a.providerId}?append_to_response=alternative_titles`;
	const data = await load(ctx, path, (data) => {
		if (data.id !== a.providerId || !text(data.title ?? data.name).trim()) throw new ConvexError('TMDB returned mismatched metadata.');
		if (a.kind === 'episode' && (data.season_number !== a.seasonNumber || data.episode_number !== a.episodeNumber)) throw new ConvexError('TMDB returned a different episode.');
	});
	if (a.kind === 'episode') {
		seriesId = await resolveWork(ctx, { kind: 'series', providerId: a.seriesProviderId! });
		parent = await ctx.runQuery(internal.metadata.lookup, { kind: 'series', providerId: a.seriesProviderId! });
	}
	const base = candidate(data, a.kind);
	const aliases = [...new Set(list(data.alternative_titles?.titles ?? data.alternative_titles?.results).map((t) => text(t.title, 500)).filter(Boolean))];
	return ctx.runMutation(internal.metadata.store, {
		...base, aliases, genres: parent?.genres ?? list(data.genres).map((g) => text(g.name, 100)).filter(Boolean),
		countries: parent?.countries ?? [...new Set([...list(data.production_countries).map((c) => c.iso_3166_1), ...(Array.isArray(data.origin_country) ? data.origin_country : [])].filter((c): c is string => typeof c === 'string' && /^[A-Z]{2}$/.test(c)))],
		...(seriesId ? { seriesId, seasonNumber: a.seasonNumber, episodeNumber: a.episodeNumber, posterPath: base.posterPath ?? parent?.posterPath } : {}),
		updatedAt: Date.now(), search: [base.title, base.titleSrc, base.year, ...aliases, parent?.title].filter(Boolean).join(' ')
	});
}
export const resolve = action({ args: { kind: workKind, providerId: v.number(), seriesProviderId: v.optional(v.number()), seasonNumber: v.optional(v.number()), episodeNumber: v.optional(v.number()) }, handler: resolveWork });
