import { internalMutation, internalQuery, mutation, query, type DatabaseReader, type DatabaseWriter } from './_generated/server';
import { ConvexError, v, type Infer } from 'convex/values';
import { getAuthUserId } from '@convex-dev/auth/server';
import { workKind } from './schema';
import { fault, userError } from './errors';
import { internal } from './_generated/api';
import type { Doc, Id } from './_generated/dataModel';
import { draftValue, type named } from './metadataModel';
import { display, identitySnapshot, identityTitle, resolveIdentity, shownIn } from './identity';
import { displayTitles, hasLanguage, isLatinReading, searchableTitle, titlesIn, titleSearchTexts, withSpokenOriginal, type WorkMetadata } from '../src/lib/library/metadata';
import type { Pairs } from '../src/lib/library/library';
import { sourceLevel, type Level } from '../src/lib/learnsub/level';
import { setCounter } from './entries';
import { credits, type Credit } from './credits';
type Credits = ReturnType<typeof credits>;

export type LibraryItem = {
	id: Id<'works'> | Id<'entries'>; kind: 'movie' | 'other' | 'series' | 'episode' | 'unresolved';
	title: string; entryCount: number; languages: string[]; href: string;
	metadata?: WorkMetadata; pairs?: Pairs;
};
type Row = Omit<Doc<'libraryItems'>, '_id' | '_creationTime'>;
type Genre = Infer<typeof named>;
// What one sync reads of a group, and one listing page of the library rows: enough for the archive as it is.
const GROUP_WORKS = 1000, WORK_ENTRIES = 1000, SCAN = 500, RECENT_MS = 91 * 86_400_000, HISTORY = 20;
/** The entries a page of `unresolved` reads (the console's, with the deploy key): fewer than SCAN, since it also reads
 * the work and series of each linked one, whose titles in every language make them several KB (scripts/admin-budget.ts). */
export const UNRESOLVED_SCAN = 40;
const languages = (entries: Doc<'entries'>[]) => [...new Set(entries.map((e) => e.lang))].sort();
const fold = (texts: (string | undefined)[]) => [...new Set(texts.flatMap((t) => t ? [searchableTitle(t)] : []))].join(' ').slice(0, 4000);
/** Rows with a provider-linked identity list first, so unverified guesses don't crowd out the real titles. */
const sortKey = (title: string, key: string, verified: boolean) => `${verified ? 0 : 1}\t${searchableTitle(title).slice(0, 100)}\t${key}`;
/** JSON with sorted keys, to compare stored values with recomputed ones. */
const stable = (value: unknown) => JSON.stringify(value, (_, x) => x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => a < b ? -1 : 1)) : x);
function pageSize(limit = 24, cursor?: string) {
	if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw fault('site.pageSize');
	if (cursor && cursor.length > 300) throw fault('site.badCursor');
	return limit;
}
const changed = () => userError('site.libraryChanged');

/** An entry's oldest source: its counts are the entry's. */
export const firstSource = (db: DatabaseReader, entryId: Id<'entries'>) => db.query('sources').withIndex('by_entry', (q) => q.eq('entryId', entryId)).first();

/** Translations in the order they list: subtitles first, each kind as it was (the order they were made in). */
export const subtitlesFirst = <T extends { kind: 'gloss' | 'subtitles' }>(translations: T[]) =>
	[...translations.filter((x) => x.kind === 'subtitles'), ...translations.filter((x) => x.kind === 'gloss')];

const current = async (db: DatabaseReader, entryId: Id<'entries'>) =>
	(await db.query('translations').withIndex('by_entry', (q) => q.eq('entryId', entryId)).collect()).filter((x) => x.current);

/** For each spoken language in these entries, how many films or episodes have it, and how many of those have each translation. */
async function translationPairs(db: DatabaseReader, entries: Doc<'entries'>[]): Promise<Pairs> {
	const spoken = new Map<string, { works: Set<string>; languages: Map<string, { subtitles: Set<string>; gloss: Set<string> }> }>();
	for (const entry of entries) {
		const work = entry.workId ?? entry._id;
		const pair = spoken.get(entry.lang) ?? { works: new Set(), languages: new Map() };
		spoken.set(entry.lang, pair);
		pair.works.add(work);
		for (const { language, kind } of await current(db, entry._id)) {
			const counted = pair.languages.get(language) ?? { subtitles: new Set(), gloss: new Set() };
			pair.languages.set(language, counted);
			counted[kind].add(work);
		}
	}
	return [...spoken].sort(([a], [b]) => a < b ? -1 : 1).map(([lang, { works, languages }]) => ({ spoken: lang, works: works.size,
		translations: [...languages].sort(([a], [b]) => a < b ? -1 : 1).map(([language, { subtitles, gloss }]) =>
			({ language, subtitles: subtitles.size, gloss: gloss.size, any: new Set([...subtitles, ...gloss]).size })) }));
}

/** Whether the signed-in caller (`userId`, null when signed out) started the job that made a source. */
export const madeBy = async (db: DatabaseReader, jobId: Id<'jobs'> | undefined, userId: Id<'users'> | null) =>
	!!userId && !!jobId && (await db.get(jobId))?.userId === userId;

/** An entry's sources, oldest first, and their current translations, as the title page lists them: public kinds, dates,
 * levels and languages, whether the caller made each, and whom each is credited to (credits.ts). */
async function entrySources(db: DatabaseReader, entryId: Id<'entries'>, userId: Id<'users'> | null, credit: Credits) {
	const translations = subtitlesFirst(await current(db, entryId));
	return Promise.all((await db.query('sources').withIndex('by_entry', (q) => q.eq('entryId', entryId)).collect()).map((s) => listedSource(db, s, translations, userId, credit)));
}
/** A source as versions are listed, with those of `translations` (current, in listing order) that are of it, and with
 * `credit`, whom it and they are credited to. */
const listedSource = async (db: DatabaseReader, s: Doc<'sources'>, translations: Doc<'translations'>[], userId: Id<'users'> | null, credit?: Credits) => ({ _id: s._id, kind: s.kind,
	createdAt: s._creationTime, level: sourceLevel(s), mine: await madeBy(db, s.jobId, userId), ...creditField(await credit?.of(s.jobId)),
	translations: await Promise.all(translations.filter((x) => x.sourceId === s._id).map(async ({ _id, kind, language, region, jobId }) =>
		({ _id, kind, language, ...(region !== undefined && { region }), ...creditField(await credit?.of(jobId)) }))) });
const creditField = (by: Credit | undefined) => by ? { by } : {};

/** The library row an entry is listed under: its film, series or other video, or itself while it has no identity. */
export async function groupKey(db: DatabaseReader, entry: Doc<'entries'>): Promise<string> {
	const work = entry.workId && await db.get(entry.workId);
	if (!work) return entry._id;
	return work.kind === 'episode' && work.seriesId && await db.get(work.seriesId) ? work.seriesId : work._id;
}

/** The identity an entry keeps a copy of, from its work as it is now. */
async function entryFields(db: DatabaseReader, entry: Doc<'entries'>, work: Doc<'works'>, parent: Doc<'works'> | null) {
	const title = identityTitle(work, parent), year = work.year ?? entry.year;
	return { title, year, media: await identitySnapshot(db, work._id) };
}

async function buildRow(db: DatabaseWriter, key: string): Promise<{ row: Row; genres: Genre[] } | null> {
	const workId = db.normalizeId('works', key);
	if (workId) {
		let root = await db.get(workId);
		if (!root || root.kind === 'episode' && root.seriesId && await db.get(root.seriesId)) return null; // listed under its series
		const episodes = (await db.query('works').withIndex('by_series', (q) => q.eq('seriesId', root!._id)).take(GROUP_WORKS)).filter((w) => w.kind === 'episode');
		const groups = await Promise.all([root, ...episodes].map(async (work) => ({ work, entries: await db.query('entries').withIndex('by_work', (q) => q.eq('workId', work._id)).take(WORK_ENTRIES) })));
		// Metadata linked with no native title takes the label in its first recording's language (withSpokenOriginal).
		const first = groups.flatMap((g) => g.entries).reduce<Doc<'entries'> | undefined>((a, e) => !a || e.no < a.no ? e : a, undefined);
		const marked = root.metadata && withSpokenOriginal(root.metadata, first?.lang);
		if (marked && marked !== root.metadata) {
			await db.patch(root._id, { metadata: marked, title: displayTitles(marked).title, updatedAt: Date.now() });
			root = (await db.get(root._id))!;
			groups[0].work = root;
		}
		const entries: Doc<'entries'>[] = [], texts: (string | undefined)[] = [root.title, root.search, ...titleSearchTexts(root.metadata)];
		for (const { work, entries: rows } of groups) for (const entry of rows) {
			const fields = await entryFields(db, entry, work, work === root ? null : root);
			if (stable(fields) !== stable({ title: entry.title, year: entry.year, media: entry.media })) await db.patch(entry._id, fields);
			entries.push(entry); texts.push(work.title, fields.title, entry.titleSrc);
		}
		if (!entries.length) return null;
		const title = identityTitle(root), genres = root.metadata?.genres ?? [];
		return { row: { key, workId, kind: root.kind, title, sort: sortKey(title, key, !!root.wikidataId), href: `/library/${key}`, languages: languages(entries),
			genres: genres.map((g) => g.id), entryCount: entries.length, search: fold(texts), pairs: await translationPairs(db, entries) }, genres };
	}
	const entryId = db.normalizeId('entries', key), entry = entryId && await db.get(entryId);
	if (!entry || await groupKey(db, entry) !== key) return null;
	return { row: { key, kind: 'unresolved', title: entry.title, sort: sortKey(entry.title, key, false), href: `/entry/${entry.no}`, languages: [entry.lang],
		genres: [], entryCount: 1, search: fold([entry.title, entry.titleSrc]), pairs: await translationPairs(db, [entry]) }, genres: [] };
}

async function countFacets(db: DatabaseWriter, old: Row | null, next: { row: Row; genres: Genre[] } | null) {
	const facets = (row?: Row | null) => row ? [`kind:${row.kind}`, ...row.languages.map((l) => `lang:${l}`), ...row.genres.map((g) => `genre:${g}`)] : [];
	const before = new Set(facets(old)), after = new Set(facets(next?.row));
	for (const name of new Set([...before, ...after])) {
		const [facet, value] = [name.slice(0, name.indexOf(':')) as Doc<'libraryFacets'>['facet'], name.slice(name.indexOf(':') + 1)];
		const genre = facet === 'genre' ? next?.genres.find((g) => g.id === value) : undefined;
		const delta = Number(after.has(name)) - Number(before.has(name));
		if (!delta && !genre) continue;
		const doc = await db.query('libraryFacets').withIndex('by_facet', (q) => q.eq('facet', facet).eq('value', value)).unique();
		const count = (doc?.count ?? 0) + delta;
		if (doc && count <= 0) await db.delete(doc._id);
		else if (doc) { if (delta || stable(doc.genre) !== stable(genre)) await db.patch(doc._id, { count, ...(genre ? { genre } : {}) }); }
		else if (count > 0) await db.insert('libraryFacets', { facet, value, count, ...(genre ? { genre } : {}) });
	}
}

/** Brings a library row (groupKey), its facet counts and its entries' copies of their identity up to date with the
 * entries and works now in the database. Called wherever entries are added or relinked or a work's identity changes. */
export async function syncGroup(db: DatabaseWriter, key: string) {
	const next = await buildRow(db, key), old = await db.query('libraryItems').withIndex('by_key', (q) => q.eq('key', key)).unique();
	if (old && next) await db.replace(old._id, next.row);
	else if (next) await db.insert('libraryItems', next.row);
	else if (old) await db.delete(old._id);
	await countFacets(db, old, next);
}

/** Pages of the library, in title order. Each reads at most SCAN rows, so a page with selective filters can come back
 * short (even empty) with a cursor to read on from. */
export const browse = query({ args: {
	q: v.optional(v.string()), kind: v.optional(v.union(workKind, v.literal('unresolved'))), lang: v.optional(v.string()), genre: v.optional(v.string()), cursor: v.optional(v.string()), limit: v.optional(v.number()),
	translated: v.optional(v.string()), display
}, handler: async (ctx, a) => {
	if ((a.q?.length ?? 0) > 200) throw fault('site.queryLength');
	const shown = shownIn(a.display);
	const limit = pageSize(a.limit, a.cursor), q = a.q ? searchableTitle(a.q) : undefined, kind = a.kind;
	const after = a.cursor ? (await ctx.db.query('libraryItems').withIndex('by_key', (r) => r.eq('key', a.cursor!)).unique())?.sort : undefined;
	if (a.cursor && after === undefined) throw changed();
	const rows = await (kind
		? ctx.db.query('libraryItems').withIndex('by_kind_sort', (r) => after === undefined ? r.eq('kind', kind) : r.eq('kind', kind).gt('sort', after))
		: ctx.db.query('libraryItems').withIndex('by_sort', (r) => after === undefined ? r : r.gt('sort', after))).take(SCAN);
	const page: Doc<'libraryItems'>[] = [];
	let more = false;
	for (const row of rows) {
		if (q && !row.search.includes(q) || a.lang && !row.languages.includes(a.lang) || a.genre && !row.genres.includes(a.genre)) continue;
		if (a.translated && !row.pairs?.some((p) => (!a.lang || p.spoken === a.lang) && p.translations.some((x) => x.language === a.translated))) continue;
		if (page.length === limit) { more = true; break; }
		page.push(row);
	}
	const items = await Promise.all(page.map(async (row): Promise<LibraryItem> => {
		const whole = row.workId ? (await ctx.db.get(row.workId))?.metadata : undefined, metadata = whole && shown(whole);
		return { id: (row.workId ?? row.key) as LibraryItem['id'], kind: row.kind, title: row.title, entryCount: row.entryCount, languages: row.languages, href: row.href, ...(metadata ? { metadata } : {}), ...(row.pairs ? { pairs: row.pairs } : {}) };
	}));
	return { items, nextCursor: more ? page.at(-1)!.key : rows.length === SCAN ? rows.at(-1)!.key : null };
} });
export const facets = query({ args: {}, handler: async (ctx) => {
	const read = (facet: Doc<'libraryFacets'>['facet']) => ctx.db.query('libraryFacets').withIndex('by_facet', (q) => q.eq('facet', facet)).take(500);
	const [kinds, langs, genres] = await Promise.all([read('kind'), read('lang'), read('genre')]);
	return { kinds: kinds.map((f) => f.value as LibraryItem['kind']).sort(), languages: langs.map((f) => f.value).sort(), genres: genres.flatMap((f) => f.genre ? [f.genre] : []) };
} });
// The id comes from the page's URL: one that isn't a title's id is a title that isn't there.
export const work = query({ args: { id: v.string(), display }, handler: async (ctx, { id: raw, display }) => {
	const shown = shownIn(display);
	const id = ctx.db.normalizeId('works', raw), metadata = id && await ctx.db.get(id); if (!id || !metadata) return null;
	const entries = await ctx.db.query('entries').withIndex('by_work', (q) => q.eq('workId', id)).collect();
	// An episode's `level`: the highest of its versions' (level.ts), in any of its recordings; none while it has no source.
	const seasons: { seasonNumber: number; episodes: (LibraryItem & { seasonNumber?: number; episodeNumber?: number; level?: Level; entries: Doc<'entries'>[] })[] }[] = [];
	if (metadata.kind === 'series') {
		const episodes = await ctx.db.query('works').withIndex('by_series', (q) => q.eq('seriesId', id)).collect();
		for (const episode of episodes.sort((a, b) => (a.seasonNumber ?? 0) - (b.seasonNumber ?? 0) || (a.episodeNumber ?? 0) - (b.episodeNumber ?? 0))) {
			const versions = await ctx.db.query('entries').withIndex('by_work', (q) => q.eq('workId', episode._id)).collect();
			if (!versions.length) continue;
			const seasonNumber = episode.seasonNumber ?? 0;
			let season = seasons.find((s) => s.seasonNumber === seasonNumber);
			if (!season) { season = { seasonNumber, episodes: [] }; seasons.push(season); }
			const levels = (await Promise.all(versions.map((e) => ctx.db.query('sources').withIndex('by_entry', (q) => q.eq('entryId', e._id)).collect()))).flat().map(sourceLevel);
			season.episodes.push({ ...await item(ctx.db, episode, versions, shown, metadata), seasonNumber, episodeNumber: episode.episodeNumber,
				...(levels.length ? { level: Math.max(...levels) as Level } : {}), entries: versions.sort((a, b) => a.no - b.no) });
		}
	}
	if (!entries.length && !seasons.length) return null;
	const parent = metadata.seriesId ? await ctx.db.get(metadata.seriesId) : null, userId = await getAuthUserId(ctx);
	const credit = credits(ctx.db, userId);
	const listed = await Promise.all(entries.sort((a, b) => a.no - b.no).map(async (e) => ({ ...e, words: (await firstSource(ctx.db, e._id))?.words ?? 0, sources: await entrySources(ctx.db, e._id, userId, credit) })));
	return { ...await item(ctx.db, metadata, entries.length ? entries : seasons.flatMap((s) => s.episodes.flatMap((e) => e.entries)), shown, parent), seriesId: metadata.seriesId, seasonNumber: metadata.seasonNumber, episodeNumber: metadata.episodeNumber, entries: listed, thanks: await credit.thanks(), seasons };
} });
async function item(db: DatabaseReader, work: Doc<'works'>, entries: Doc<'entries'>[], shown: (m: WorkMetadata) => WorkMetadata, parent?: Doc<'works'> | null): Promise<LibraryItem> {
	const whole = parent?.metadata ?? work.metadata, metadata = whole && shown(whole);
	return { id: work._id, kind: work.kind, title: identityTitle(work, parent), entryCount: entries.length, languages: languages(entries), href: `/library/${work._id}`, ...(metadata ? { metadata } : {}), pairs: await translationPairs(db, entries) };
}

/** The newest entries, for the home page, in the language being learned if any, each with its title in `display` if it
 * has one: as many as might fill four lines on a wide screen, old ones too, and none at all once the newest is more than three months old. */
export const recent = query({ args: { lang: v.optional(v.string()), display }, handler: async (ctx, a) => {
	const rows = (await ctx.db.query('entries').order('desc').take(SCAN)).filter((e) => !a.lang || e.lang === a.lang).slice(0, 32);
	if (!rows.length || rows[0]._creationTime < Date.now() - RECENT_MS) return [];
	return rows.map((e) => {
		const localized = e.media && displayTitles(e.media, a.display ?? 'en').localized;
		return { _id: e._id, no: e.no, title: e.title, addedAt: e._creationTime, ...(localized && !e.title.startsWith(localized) ? { localized } : {}) };
	});
} });

/** Every version of every entry, newest first, HISTORY at a time: the page the home page's recent additions lead to.
 * `after`: the creation time of the last version on the page before. Each title comes with its romanization and its
 * name in `titleLanguage`: the viewer's (`display`), else one the version was translated into, else English. */
export const history = query({ args: { after: v.optional(v.number()), display }, handler: async (ctx, { after, display: viewer = 'en' }) => {
	shownIn(viewer); // checks it
	const rows = await ctx.db.query('sources').withIndex('by_creation_time', (q) => after === undefined ? q : q.lt('_creationTime', after)).order('desc').take(HISTORY + 1);
	const userId = await getAuthUserId(ctx), page = rows.slice(0, HISTORY);
	const items = (await Promise.all(page.map(async (s) => {
		const entry = await ctx.db.get(s.entryId);
		if (!entry) return [];
		const translations = subtitlesFirst((await ctx.db.query('translations').withIndex('by_source', (q) => q.eq('sourceId', s._id)).collect()).filter((x) => x.current));
		const { no, title, titleSrc, year, lang, minutes, media, workId } = entry;
		const titleLanguage = media && ([viewer, ...translations.map((x) => x.language)].find((code) => hasLanguage(media.titles, code)) ?? 'en');
		return [{ ...await listedSource(ctx.db, s, translations, userId), words: s.words, titleLanguage,
			entry: { no, title, titleSrc, year, lang, minutes, workId, ...(media ? { media: { ...media, titles: titlesIn(media.titles, titleLanguage!) } } : {}) } }];
	}))).flat();
	return { items, nextCursor: rows.length > HISTORY ? page.at(-1)!._creationTime : null };
} });

/** The library pass's (rebuild's) version: raise it whenever syncGroup, or what it calls, would write other rows, facets or
 * entry copies than before, so the next release runs the pass. library-version.spec.ts fails until it is raised. */
// 2: metadata with no native title takes the label in its first recording's language (withSpokenOriginal).
export const LIBRARY_VERSION = 2;
/** Brings the library rows, their facets, the entries' copies of their identity and the totals up to date with the
 * entries and works, a page per transaction, syncing each group once: `rows` each existing row's (taking out those whose
 * group is gone), then `entries` each group that has none, counting the entries and their first sources' words. Normal
 * writes keep all this current; a release runs it when LIBRARY_VERSION changes (releaseRebuild), and
 * `npx convex run library:rebuild` runs it by hand. Idempotent. */
export const rebuild = internalMutation({ args: { phase: v.optional(v.union(v.literal('rows'), v.literal('entries'))), cursor: v.optional(v.union(v.string(), v.null())),
	count: v.optional(v.number()), words: v.optional(v.number()) }, handler: async (ctx, a) => {
	if (a.phase !== 'entries') {
		const page = await ctx.db.query('libraryItems').paginate({ cursor: a.cursor ?? null, numItems: 50 });
		for (const row of page.page) await syncGroup(ctx.db, row.key);
		await ctx.scheduler.runAfter(0, internal.library.rebuild, page.isDone ? { phase: 'entries' } : { phase: 'rows', cursor: page.continueCursor });
		return;
	}
	const page = await ctx.db.query('entries').paginate({ cursor: a.cursor ?? null, numItems: 100 });
	const keys = new Set<string>();
	for (const entry of page.page) keys.add(await groupKey(ctx.db, entry));
	// A group with a row was synced in `rows`, or here on an earlier page.
	for (const key of keys) if (!await ctx.db.query('libraryItems').withIndex('by_key', (q) => q.eq('key', key)).unique()) await syncGroup(ctx.db, key);
	const sources = await Promise.all(page.page.map((e) => firstSource(ctx.db, e._id)));
	const count = (a.count ?? 0) + page.page.length, words = (a.words ?? 0) + sources.reduce((n, s) => n + (s?.words ?? 0), 0);
	if (!page.isDone) await ctx.scheduler.runAfter(0, internal.library.rebuild, { phase: 'entries', cursor: page.continueCursor, count, words });
	else {
		// Entries added meanwhile come after the cursor, so this last page has counted them too.
		await setCounter(ctx.db, 'entries', () => count);
		await setCounter(ctx.db, 'entry_words', () => words);
		await setCounter(ctx.db, 'library_version', () => LIBRARY_VERSION);
	}
} });
/** The release's library pass: starts rebuild, and says so, unless it last finished with this LIBRARY_VERSION. */
export const releaseRebuild = internalMutation({ args: {}, handler: async (ctx): Promise<boolean> => {
	const done = await ctx.db.query('counters').withIndex('by_name', (q) => q.eq('name', 'library_version')).unique();
	if (done?.value === LIBRARY_VERSION) return false;
	await ctx.scheduler.runAfter(0, internal.library.rebuild, {});
	return true;
} });
/** Entries without a provider-linked identity, by number. Each page reads at most UNRESOLVED_SCAN entries. */
export const unresolved = internalQuery({ args: { cursor: v.optional(v.string()), limit: v.optional(v.number()) }, handler: async (ctx, { cursor, limit }) => {
	const size = pageSize(limit, cursor), fromId = cursor ? ctx.db.normalizeId('entries', cursor) : null, from = fromId && await ctx.db.get(fromId);
	if (cursor && !from) throw changed();
	const rows = await ctx.db.query('entries').withIndex('by_no', (q) => from ? q.gt('no', from.no) : q).take(UNRESOLVED_SCAN);
	// Each work and series is read once, however many entries or episodes name it.
	const works = new Map<Id<'works'>, Promise<Doc<'works'> | null>>();
	const work = (id: Id<'works'>) => works.get(id) ?? works.set(id, ctx.db.get(id)).get(id)!;
	async function linked(workId: Id<'works'>) {
		const w = await work(workId), root = w?.seriesId ? await work(w.seriesId) : w;
		return !!root?.wikidataId;
	}
	const items: (Doc<'entries'> & { id: Id<'entries'> })[] = [];
	let more = false;
	for (const entry of rows) {
		if (entry.workId && await linked(entry.workId)) continue;
		if (items.length === size) { more = true; break; }
		items.push({ ...entry, id: entry._id });
	}
	return { items, nextCursor: more ? items.at(-1)!.id : rows.length === UNRESOLVED_SCAN ? rows.at(-1)!._id : null };
} });
/** Moves an entry to another identity, keeping both library rows in step. */
async function relink(db: DatabaseWriter, entry: Doc<'entries'>, patch: Partial<Doc<'entries'>>) {
	const before = await groupKey(db, entry);
	await db.patch(entry._id, patch);
	const after = await groupKey(db, (await db.get(entry._id))!);
	await syncGroup(db, after);
	if (after !== before) await syncGroup(db, before);
}
export const linkEntry = internalMutation({ args: { entryId: v.id('entries'), workId: v.id('works') }, handler: async (ctx, { entryId, workId }) => {
	const entry = await ctx.db.get(entryId), work = await ctx.db.get(workId);
	if (!entry || !work || work.kind === 'series') throw new ConvexError('Choose an existing film, episode or other video.');
	await relink(ctx.db, entry, { workId, titleSrc: work.titleSrc });
	return entryId;
} });

export const entryIdentity = internalQuery({ args: { entryId: v.id('entries') }, handler: async (ctx, a) => {
 const entry = await ctx.db.get(a.entryId), work = entry?.workId ? await ctx.db.get(entry.workId) : null;
 const root = work?.seriesId ? await ctx.db.get(work.seriesId) : work;
 return { title: root?.title ?? entry?.title ?? '', kind: root?.kind === 'series' ? 'series' as const : root?.kind === 'other' ? 'other' as const : 'movie' as const,
  ...(work?.kind === 'episode' ? { seasonNumber: work.seasonNumber, episodeNumber: work.episodeNumber } : {}), ...(root ? { rootId: root._id, metadata: root.metadata } : {}) };
} });
export const setRomanization = internalMutation({ args: { entryId: v.id('entries'), language: v.string(), title: v.string(), alias: v.optional(v.object({ language: v.string(), text: v.string() })) }, handler: async (ctx, a) => {
 const entry = await ctx.db.get(a.entryId), work = entry?.workId ? await ctx.db.get(entry.workId) : null;
 const root = work?.seriesId ? await ctx.db.get(work.seriesId) : work;
 if (!root?.metadata?.qid || !work) throw new ConvexError('Attach provider metadata first.');
 const metadata = root.metadata;
 const title = metadata.titles.find(t => t.native && t.text === a.title && t.language === a.language);
 if (!title) throw new ConvexError('Choose a current native title.');
 if (a.alias && (!isLatinReading(a.alias.text) || a.alias.text.length > 1000 || !metadata.aliases.some(t => t.text === a.alias!.text && t.language === a.alias!.language))) throw new ConvexError('Choose an existing provider alias.');
 const readings = title.romanizations?.filter(r => !r.aliasLanguage) ?? [];
 if (a.alias) readings.unshift({ text: a.alias.text, language: title.language, source: 'wikidata', aliasLanguage: a.alias.language });
 const { romanizations: _, ...base } = title;
 const updated = { ...metadata, titles: metadata.titles.map(t => t === title ? { ...base, ...(readings.length ? { romanizations: readings } : {}) } : t) };
 await ctx.db.patch(root._id, { metadata: updated, search: titleSearchTexts(updated).join(' '), updatedAt: Date.now() });
 // Every entry of the work (and of its episodes) keeps a copy of its identity: refresh them all.
 await syncGroup(ctx.db, await groupKey(ctx.db, entry!));
} });
export const applyIdentity = internalMutation({ args: { entryId: v.id('entries'), draft: draftValue, enrich: v.boolean() }, handler: async (ctx, a) => {
 const entry = await ctx.db.get(a.entryId);
 if (!entry) throw new ConvexError('Entry no longer exists.');
 let draft = a.draft;
 if (a.enrich) {
  const work = entry.workId ? await ctx.db.get(entry.workId) : null;
  const root = work?.seriesId ? await ctx.db.get(work.seriesId) : work;
  if (!root || !draft.qid) throw new ConvexError('Select provider metadata for an existing identity.');
  if (work?.kind === 'episode' && (draft.seasonNumber !== work.seasonNumber || draft.episodeNumber !== work.episodeNumber)) throw new ConvexError('Use Link this entry to change episode numbering.');
  draft = { ...draft, existingId: root._id };
 }
 // An enriched work's original is its earliest recording's, which the relink's library pass (buildRow) takes, not that of
 // the entry it is enriched through (a dub's, say).
 const selected = await resolveIdentity(ctx, draft, a.enrich, a.enrich ? undefined : entry.lang);
 // Enrichment rewrites the root's identity, which the sync copies to every entry under it. An entry moved to another
 // work takes that work's spoken-language title, as linkEntry does, not the one it had.
 const moved = selected.workId !== entry.workId && await ctx.db.get(selected.workId);
 await relink(ctx.db, entry, { workId: selected.workId, ...(moved && { titleSrc: moved.titleSrc }) });
 return { ...selected, entryId: entry._id };
} });
