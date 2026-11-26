import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { convexTest, type TestConvex } from 'convex-test';
import { internal } from './_generated/api';
import type { Id } from './_generated/dataModel';
import schema from './schema';
import { entryAdded } from './entries';
import { LIBRARY_VERSION } from './library';

const modules = {
	'./_generated/server.js': () => import('./_generated/server'),
	'./identity.ts': () => import('./identity'), './library.ts': () => import('./library'), './entries.ts': () => import('./entries')
};
type T = TestConvex<typeof schema>;
/** JSON with sorted keys: the hash is of the values, not of the order a row's fields come back in. */
const stable = (value: unknown) => JSON.stringify(value, (_, x) => x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => a < b ? -1 : 1)) : x);
const version = (t: T) => t.run(async ctx => (await ctx.db.query('counters').withIndex('by_name', q => q.eq('name', 'library_version')).unique())?.value);

/** An entry with a 10-word source (and a later 3-word one, which isn't counted), listed as entries are when they're made. */
async function entry(t: T, no: number, lang: string, workId?: Id<'works'>) {
	return t.run(async ctx => {
		const id = await ctx.db.insert('entries', { no, title: `Upload ${no}`, titleSrc: `アップロード ${no}`, lang, minutes: 90, year: 1999, ...(workId ? { workId } : {}) });
		const sourceId = await ctx.db.insert('sources', { entryId: id, kind: 'transcript', object: `layers/${no}/source.lse`, engine: {}, anchorOffsetSeconds: 0, cues: 1, words: 10 * no });
		await ctx.db.insert('sources', { entryId: id, kind: 'subtitles', object: `layers/${no}/later.lse`, engine: {}, anchorOffsetSeconds: 0, cues: 1, words: 3 });
		await entryAdded(ctx.db, id);
		return { id, sourceId };
	});
}

describe('the library pass', () => {
	it('releaseRebuild runs once per version', async () => {
		const t = convexTest(schema, modules);
		await entry(t, 1, 'ja');
		expect(await t.mutation(internal.library.releaseRebuild, {})).toBe(true);
		await t.finishAllScheduledFunctions(() => {});
		expect(await version(t)).toBe(LIBRARY_VERSION);
		expect(await t.mutation(internal.library.releaseRebuild, {})).toBe(false);
		expect(await t.run(ctx => ctx.db.system.query('_scheduled_functions').filter(q => q.eq(q.field('state.kind'), 'pending')).collect())).toEqual([]);
	});

	// What the pass makes of each kind of group. If this fails, the library rows, facets, totals or entries' copies of
	// their identity the pass writes have changed: a release must run it again, so LIBRARY_VERSION goes up.
	it('the rows match LIBRARY_VERSION', async () => {
		const t = convexTest(schema, modules);
		const names = new Map<string, string>(), name = <I extends string>(id: I, as: string) => { names.set(id, as); return id; };
		// An entry alone, with no identity.
		name((await entry(t, 1, 'ko')).id, 'alone');
		// A provider-linked film with two entries, one with a translation.
		const film = name(await t.run(ctx => ctx.db.insert('works', { kind: 'movie', title: 'Spirited Away', wikidataId: 'Q155653', year: 2001, search: 'spirited away', updatedAt: 1,
			metadata: { qid: 'Q155653', kind: 'movie', titles: [{ language: 'en', text: 'Spirited Away' }, { language: 'ja', text: '千と千尋の神隠し', native: true }],
				aliases: [{ language: 'en', text: 'Sen to Chihiro' }], descriptions: [], years: [2001], genres: [{ id: 'Q202866', labels: [{ language: 'en', text: 'animated film' }] }],
				countries: [], creators: [], runtimes: [], fetchedAt: 1 } })), 'film');
		const first = await entry(t, 2, 'ja', film); name(first.id, 'film entry ja');
		name((await entry(t, 3, 'fr', film)).id, 'film entry fr');
		await t.run(ctx => ctx.db.insert('translations', { sourceId: first.sourceId, entryId: first.id, kind: 'subtitles', language: 'en', object: 'layers/2/en.lse', engine: {}, cues: 1, units: 1, current: true }));
		// A series of two episodes, an entry each.
		let series: Id<'works'> | undefined;
		for (const episodeNumber of [1, 2]) {
			const { workId } = await t.mutation(internal.identity.confirm, { kind: 'series', title: 'Show', seasonNumber: 1, episodeNumber, existingId: series });
			series ??= name((await t.run(ctx => ctx.db.get(workId)))!.seriesId!, 'series');
			name(workId, `episode ${episodeNumber}`);
			name((await entry(t, 3 + episodeNumber, 'ja', workId)).id, `episode ${episodeNumber} entry`);
		}
		// A group emptied after its row was made: its entry went, its row stayed.
		const gone = name((await t.mutation(internal.identity.confirm, { kind: 'other', title: 'Gone' })).workId, 'gone');
		const goneEntry = await entry(t, 6, 'de', gone); name(goneEntry.id, 'gone entry');
		// Films whose provider metadata marks no title native, as Wikidata gives Q136691804, linked before the label in their
		// first recording's language was taken for it: one with a Cantonese recording (and a later English one), and one
		// whose recording's language has no label.
		const unmarked = (qid: string, titles: { language: string; text: string }[]) => ({ kind: 'movie' as const, title: 'Another World', wikidataId: qid, year: 2025, search: 'another world', updatedAt: 1,
			metadata: { qid, kind: 'movie' as const, titles, aliases: [], descriptions: [], years: [2025], genres: [], countries: [], creators: [], runtimes: [], fetchedAt: 1 } });
		const worldFields = unmarked('Q136691804', [{ language: 'en', text: 'Another World' }, { language: 'mul', text: 'Another World' }, { language: 'zh', text: '世外' }]);
		const world = name(await t.run(ctx => ctx.db.insert('works', worldFields)), 'world');
		name((await entry(t, 7, 'yue', world)).id, 'world entry yue');
		name((await entry(t, 8, 'en', world)).id, 'world entry en');
		const nolabel = name(await t.run(ctx => ctx.db.insert('works', unmarked('Q2', [{ language: 'en', text: 'Another World' }]))), 'nolabel');
		name((await entry(t, 9, 'ja', nolabel)).id, 'nolabel entry');
		await t.run(async ctx => {
			await ctx.db.replace(world, worldFields); // as linked before

			for (const s of await ctx.db.query('sources').withIndex('by_entry', q => q.eq('entryId', goneEntry.id)).collect()) await ctx.db.delete(s._id);
			await ctx.db.delete(goneEntry.id);
			// As before a release: the rows, facets and totals not there (but the emptied group's row), the entries' copies stale.
			for (const table of ['libraryItems', 'libraryFacets', 'counters'] as const)
				for (const row of await ctx.db.query(table).collect()) if (!('key' in row && row.key === gone)) await ctx.db.delete(row._id);
			for (const e of await ctx.db.query('entries').collect()) if (e.workId) await ctx.db.patch(e._id, { title: 'stale', media: undefined });
		});

		await t.mutation(internal.library.rebuild, {});
		await t.finishAllScheduledFunctions(() => {});

		const built = await t.run(async ctx => {
			const strip = <D extends { _id: string; _creationTime: number }>({ _id, _creationTime, ...rest }: D) => rest;
			const counter = async (n: string) => (await ctx.db.query('counters').withIndex('by_name', q => q.eq('name', n)).unique())?.value;
			const ids = [...await ctx.db.query('works').collect(), ...await ctx.db.query('entries').collect(), ...await ctx.db.query('sources').collect(), ...await ctx.db.query('translations').collect()].map(d => d._id);
			return { ids, items: (await ctx.db.query('libraryItems').collect()).map(strip), facets: (await ctx.db.query('libraryFacets').collect()).map(strip),
				totals: { entries: await counter('entries'), entry_words: await counter('entry_words') },
				entries: (await ctx.db.query('entries').collect()).sort((a, b) => a.no - b.no).map(({ no, title, year, media }) => ({ no, title, year, media })) };
		});
		expect(built.items.map(i => i.key)).not.toContain(gone);
		// The pass takes the label in a film's first recording's language as its native title, where none is marked.
		expect(built.entries.filter(e => e.no === 7 || e.no === 8).map(e => e.title)).toEqual(['世外', '世外']);
		expect(built.entries.find(e => e.no === 9)?.title).toBe('Another World');
		const marked = await t.run(async ctx => [(await ctx.db.get(world))!, (await ctx.db.get(nolabel))!]);
		expect(marked.map(w => w.metadata!.titles.filter(t => t.native).map(t => t.text))).toEqual([['世外'], []]);
		// Every document id as the fixture names it, so the hash doesn't depend on the ids a run gives out.
		const named = (text: string) => [...names].sort(([a], [b]) => b.length - a.length).reduce((s, [id, as]) => s.split(id).join(`<${as}>`), text);
		const rows = {
			items: built.items.map(i => JSON.parse(named(JSON.stringify(i)))).sort((a, b) => a.sort < b.sort ? -1 : 1),
			facets: built.facets.sort((a, b) => `${a.facet}:${a.value}` < `${b.facet}:${b.value}` ? -1 : 1),
			totals: built.totals, entries: JSON.parse(named(JSON.stringify(built.entries)))
		};
		const text = stable(rows);
		for (const id of built.ids) expect(text, `an id the fixture doesn't name: ${id}`).not.toContain(id);
		const hash = createHash('sha256').update(text).digest('hex');
		let kept = { version: 0, hash: '' };
		try { kept = JSON.parse(readFileSync(new URL('./library-version.json', import.meta.url), 'utf8')); } catch { /* not written yet */ }
		if (kept.version !== LIBRARY_VERSION) expect.fail(`set library-version.json to { version: ${LIBRARY_VERSION}, hash: "${hash}" }`);
		expect(hash, `library rows changed: bump LIBRARY_VERSION in convex/library.ts and set library-version.json to { version, hash: "${hash}" }\n${text}`).toBe(kept.hash);
	});
});
