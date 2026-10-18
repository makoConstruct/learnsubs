import { ConvexError, v } from 'convex/values';
import { mutation, query } from './_generated/server';

const kind = v.union(v.literal('movie'), v.literal('series'));
const clean = (title: string) => title.trim().replace(/\s+/g, ' ');
const normalized = (title: string) => clean(title).normalize('NFKC').toLowerCase();
function number(value: number | undefined, label: string, minimum: number): number {
	if (value === undefined || !Number.isSafeInteger(value) || value < minimum || value > 2_147_483_647)
		throw new ConvexError(`Enter a valid ${label} number.`);
	return value;
}

// This is the personal archive, not a provider catalogue. Suggestions never merge
// approximate matches; only an exact normalized title or explicit choice is reused.
export const suggest = query({ args: { title: v.string(), kind }, handler: async (ctx, a) => {
	const title = normalized(a.title);
	if (!title || title.length > 200) return [];
	const works = await ctx.db.query('works').withIndex('by_kind', q => q.eq('kind', a.kind)).collect();
	const matches = works.filter(work => normalized(work.title).includes(title));
	const counts = new Map<string, number>();
	for (const work of matches) counts.set(normalized(work.title), (counts.get(normalized(work.title)) ?? 0) + 1);
	const entries = [...counts.values()].some(count => count > 1) ? await ctx.db.query('entries').collect() : [];
	return Promise.all(matches
		.sort((a, b) => Number(normalized(b.title) === title) - Number(normalized(a.title) === title) || a.title.localeCompare(b.title))
		.slice(0, 20).map(async work => {
			let examples: { no: number; edition: string }[] | undefined;
			if (counts.get(normalized(work.title))! > 1) {
				const ids = new Set([work._id]);
				if (work.kind === 'series') for (const episode of await ctx.db.query('works').withIndex('by_series', q => q.eq('seriesId', work._id)).collect()) ids.add(episode._id);
				examples = entries.filter(entry => entry.workId && ids.has(entry.workId)).sort((a, b) => a.no - b.no).slice(0, 3).map(({ no, edition }) => ({ no, edition }));
			}
			return { id: work._id, title: work.title, kind: work.kind as 'movie' | 'series', ...(examples ? { examples } : {}) };
		}));
} });

export const confirm = mutation({ args: {
	title: v.string(), kind, seasonNumber: v.optional(v.number()), episodeNumber: v.optional(v.number()), existingId: v.optional(v.id('works'))
}, handler: async (ctx, a) => {
	const title = clean(a.title);
	if (!title || title.length > 200) throw new ConvexError('Enter a title of 1–200 characters.');
	let seasonNumber: number | undefined, episodeNumber: number | undefined;
	if (a.kind === 'series') {
		seasonNumber = number(a.seasonNumber, 'season', 0);
		episodeNumber = number(a.episodeNumber, 'episode', 1);
	} else if (a.seasonNumber !== undefined || a.episodeNumber !== undefined) throw new ConvexError('Films do not have season or episode numbers.');
	let root;
	if (a.existingId) {
		root = await ctx.db.get(a.existingId);
		if (!root || root.kind !== a.kind || normalized(root.title) !== normalized(title)) throw new ConvexError('Choose an existing title that matches the form.');
	} else {
		const matches = (await ctx.db.query('works').withIndex('by_kind', q => q.eq('kind', a.kind)).collect()).filter(work => normalized(work.title) === normalized(title));
		if (matches.length > 1) throw new ConvexError('Several entries share this title. Choose an existing title from the suggestions.');
		root = matches[0];
	}
	const rootId = root?._id ?? await ctx.db.insert('works', { kind: a.kind, title, search: title, updatedAt: Date.now() });
	const rootTitle = root?.title ?? title;
	if (a.kind === 'movie') return { workId: rootId, title: rootTitle };
	const display = `${rootTitle} · S${String(seasonNumber).padStart(2, '0')}E${String(episodeNumber).padStart(2, '0')}`;
	const episodes = (await ctx.db.query('works').withIndex('by_series', q => q.eq('seriesId', rootId)).collect())
		.filter(work => work.kind === 'episode' && work.seasonNumber === seasonNumber && work.episodeNumber === episodeNumber);
	if (episodes.length > 1) throw new ConvexError('This episode has duplicate library identities. Ask the archive administrator to correct it.');
	if (episodes[0]) {
		// Retain old provider work IDs, so existing entries and compatible files keep
		// their links, while new jobs use the confirmed series and episode label.
		await ctx.db.patch(episodes[0]._id, { title: display, search: display, updatedAt: Date.now() });
		return { workId: episodes[0]._id, title: display };
	}
	const workId = await ctx.db.insert('works', { kind: 'episode', title: display, seriesId: rootId, seasonNumber, episodeNumber, search: display, updatedAt: Date.now() });
	return { workId, title: display };
} });
