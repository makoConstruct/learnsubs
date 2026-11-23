import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { convexTest, type TestConvex } from 'convex-test';
import { api, internal } from './_generated/api';
import type { Id } from './_generated/dataModel';
import schema from './schema';
import { entryAdded } from './entries';
import { UNRESOLVED_SCAN } from './library';
import { r2 } from './r2';
import { layered, deliver, DONE, entryEvents, gloss, asDispatched, objectOf, source, subtitles } from './jobs.fixture';

vi.mock('./r2', () => ({ r2: { deleteObject: vi.fn() } }));
const modules = {
	'./_generated/server.js': () => import('./_generated/server'),
	'./identity.ts': () => import('./identity'), './library.ts': () => import('./library'),
	'./entries.ts': () => import('./entries'), './jobs.ts': () => import('./jobs'), './upgrades.ts': () => import('./upgrades'),
	'./compatibility.ts': () => import('./compatibility')
};
beforeEach(() => { vi.stubEnv('PIPELINE_FORMAT_VERSION', '5'); });
afterEach(() => { vi.unstubAllEnvs(); vi.useRealTimers(); });
async function entry(t: TestConvex<typeof schema>, no: number, workId?: Id<'works'>, lang: 'ja' | 'fr' = 'ja') {
	return t.run(async ctx => {
		const id = await ctx.db.insert('entries', { no, title: `Legacy ${no}`, lang, minutes: 90, ...(workId ? { workId } : {}) });
		await ctx.db.insert('sources', { entryId: id, kind: 'transcript', object: `layers/${no}/source.lse`, engine: {}, anchorOffsetSeconds: 0, cues: 1, words: 10 });
		await entryAdded(ctx.db, id);
		return id;
	});
}

describe('removing an entry', () => {
	it('takes it, its rows, its jobs\' links and its share of the totals and library out, and leaves its number used', async () => {
		const t = convexTest(schema, modules);
		const { workId } = await t.mutation(internal.identity.confirm, { kind: 'movie', title: 'Archive film' });
		await entry(t, 1, workId); const id = await entry(t, 2, workId, 'fr');
		const jobId = await t.run(async (ctx) => {
			await ctx.db.insert('files', { fp: 'fp1-x', size: 1, entryId: id });
			const sourceId = (await ctx.db.query('sources').withIndex('by_entry', (q) => q.eq('entryId', id)).first())!._id;
			await ctx.db.insert('translations', { sourceId, entryId: id, kind: 'gloss', language: 'fr', object: 'layers/fr.lse', engine: {}, cues: 1, units: 1, current: true });
			return ctx.db.insert('jobs', { kind: 'entry', fp: 'fp1-x', size: 1, lang: 'fr', title: 'Film', minutes: 90, status: 'done', stages: [], inputs: [], entryId: id });
		});
		await t.mutation(internal.entries.remove, { no: 2 });
		expect(await t.query(api.entries.byNo, { no: 2 })).toBeNull();
		expect(await t.query(api.entries.byFile, { fp: 'fp1-x' })).toEqual([]);
		expect(await t.run(async (ctx) => (await ctx.db.get(jobId))?.entryId ?? null)).toBeNull();
		expect(await t.run(async (ctx) => [(await ctx.db.query('sources').collect()).map((s) => s.entryId).includes(id), await ctx.db.query('translations').collect()])).toEqual([false, []]);
		expect((await t.query(api.library.browse, {})).items).toEqual([expect.objectContaining({ id: workId, entryCount: 1, languages: ['ja'] })]);
		expect(await t.query(api.entries.totals, {})).toEqual({ count: 1, words: 10 });
		await expect(t.mutation(internal.entries.remove, { no: 2 })).rejects.toThrow('No entry 2.');
		expect(await t.run(ctx => ctx.db.system.query('_scheduled_functions').collect())).toEqual([]); // its objects stay
	});
	it('retires an entry, its rows and its objects', async () => {
		vi.useFakeTimers(); vi.mocked(r2.deleteObject).mockClear();
		const t = convexTest(schema, modules);
		const { workId } = await t.mutation(internal.identity.confirm, { kind: 'movie', title: 'Archive film' });
		const made = async (fp: string) => {
			const jobId = await t.mutation(api.jobs.create, { fp, size: 1, lang: 'ja', title: 'Film', minutes: 90, audioTrack: 0, key: 'a'.repeat(64), workId, ...layered });
			await asDispatched(t, jobId);
			await deliver(t, jobId, entryEvents(jobId));
			return jobId;
		};
		const first = await made('fp1-a'), kept = await made('fp1-b');
		const id = (await t.query(api.jobs.get, { jobId: first }))!.entryId!;
		await t.run(async ctx => {
			await ctx.db.insert('entryKeys', { entryId: id, wrappedKey: 'wrapped', context: `entry:${id}` });
			await ctx.db.insert('entryMedia', { entryId: id, wrappedKey: 'wrapped', context: `entry:${id}`, profile: { version: 1, video: { start: 0, end: 1 }, audio: { start: 0, end: 1, track: 0, language: 'ja' } }, reference: { version: 1, windows: [] } });
			const sourceId = await ctx.db.insert('sources', { entryId: id, kind: 'transcript', object: 'layers/source.lse', engine: {}, anchorOffsetSeconds: 0, cues: 1, words: 1 });
			await ctx.db.insert('translations', { sourceId, entryId: id, kind: 'gloss', language: 'fr', object: 'layers/fr.lse', engine: {}, cues: 1, units: 1, current: true });
			await ctx.db.insert('translations', { sourceId, entryId: id, kind: 'gloss', language: 'fr', object: 'layers/fr-replaced.lse', engine: {}, cues: 1, units: 1, current: false });
		});
		await t.finishAllScheduledFunctions(vi.runAllTimers);
		vi.mocked(r2.deleteObject).mockClear();
		await t.mutation(internal.entries.retire, { no: 1 });
		await t.finishAllScheduledFunctions(vi.runAllTimers);
		expect(await t.query(api.entries.byNo, { no: 1 })).toBeNull();
		expect(await t.run(async ctx => [
			await ctx.db.query('files').withIndex('by_entry', q => q.eq('entryId', id)).collect(),
			await ctx.db.query('entryKeys').withIndex('by_entry', q => q.eq('entryId', id)).collect(),
			await ctx.db.query('entryMedia').withIndex('by_entry', q => q.eq('entryId', id)).collect(),
			await ctx.db.query('sources').withIndex('by_entry', q => q.eq('entryId', id)).collect(),
			await ctx.db.query('translations').withIndex('by_entry', q => q.eq('entryId', id)).collect()
		])).toEqual([[], [], [], [], []]);
		expect((await t.query(api.jobs.get, { jobId: first }))!.entryId).toBeUndefined();
		expect((await t.query(api.library.browse, {})).items).toEqual([expect.objectContaining({ id: workId, entryCount: 1 })]);
		expect(vi.mocked(r2.deleteObject).mock.calls.map(c => c[1]).sort()).toEqual([objectOf(first, 'source'), objectOf(first, 'gloss'), 'layers/source.lse', 'layers/fr.lse', 'layers/fr-replaced.lse'].sort());
		await made('fp1-c');
		expect(await t.query(api.entries.byNo, { no: 3 })).not.toBeNull();
		await t.finishAllScheduledFunctions(vi.runAllTimers);
		expect((await t.query(api.jobs.get, { jobId: kept }))!.entryId).toBeDefined();
		await expect(t.mutation(internal.entries.retire, { no: 1 })).rejects.toThrow('No entry 1.');
	});
});

describe('removing a layer', () => {
	type T = TestConvex<typeof schema>;
	const addSource = (t: T, entryId: Id<'entries'>, name: string, words = 7, jobId?: Id<'jobs'>) => t.run(ctx => ctx.db.insert('sources', { entryId, kind: 'subtitles', object: `layers/${name}.lse`, engine: {}, anchorOffsetSeconds: 0, cues: 1, words, ...(jobId ? { jobId } : {}) }));
	const addTranslation = (t: T, entryId: Id<'entries'>, sourceId: Id<'sources'>, name: string, current = true, language = 'en', kind: 'gloss' | 'subtitles' = 'gloss', object = `layers/${name}.lse`, region?: string) =>
		t.run(ctx => ctx.db.insert('translations', { sourceId, entryId, kind, language, ...(region !== undefined && { region }), object, engine: {}, cues: 1, units: 1, current }));
	const addJob = (t: T, status: 'uploading' | 'queued' | 'running' | 'done' | 'failed', entryId: Id<'entries'>, sourceId?: Id<'sources'>) =>
		t.run(ctx => ctx.db.insert('jobs', { fp: 'fp1-x', size: 1, lang: 'ja', title: 'Film', minutes: 90, status, stages: [], inputs: [], entryId,
			...(sourceId ? { kind: 'gloss' as const, sourceId } : { kind: 'source' as const, anchorOffsetSeconds: 0 }) }));
	const firstOf = (t: T, entryId: Id<'entries'>) => t.run(async ctx => (await ctx.db.query('sources').withIndex('by_entry', q => q.eq('entryId', entryId)).first())!._id);
	const translations = (t: T) => t.run(async ctx => (await ctx.db.query('translations').collect()).map(x => [x.object, x.current]));
	const scheduled = (t: T) => t.run(async ctx => (await ctx.db.system.query('_scheduled_functions').collect()).filter(f => f.name.includes('deleteObjects')).map(f => f.args[0].keys));
	/** An entry with its oldest source (10 words) and one current gloss on it. */
	const family = async (t: T, no = 1, workId?: Id<'works'>) => {
		const entryId = await entry(t, no, workId), sourceId = await firstOf(t, entryId);
		return { entryId, sourceId, translationId: await addTranslation(t, entryId, sourceId, 'gloss') };
	};

	describe('removeTranslation', () => {
		it('takes the row and its object, and gives the current place back to the latest it replaced, of that kind and language', async () => {
			const t = convexTest(schema, modules), { entryId, sourceId, translationId: oldest } = await family(t);
			await addTranslation(t, entryId, sourceId, 'fr-old', false, 'fr'); await addTranslation(t, entryId, sourceId, 'subs-old', false, 'en', 'subtitles');
			const previous = await addTranslation(t, entryId, sourceId, 'previous', false);
			await t.run(ctx => ctx.db.patch(oldest, { current: false }));
			const newest = await addTranslation(t, entryId, sourceId, 'newest');
			await t.mutation(internal.entries.removeTranslation, { no: 1, translationId: newest });
			expect(await t.run(ctx => ctx.db.get(newest))).toBeNull();
			expect(await translations(t)).toEqual([['layers/gloss.lse', false], ['layers/fr-old.lse', false], ['layers/subs-old.lse', false], ['layers/previous.lse', true]]);
			expect(await scheduled(t)).toEqual([['layers/newest.lse']]);
			expect((await t.query(api.entries.layers, { entryId })).sources[0].translations.map(x => x._id)).toEqual([previous]);
		});
		it('gives a Taiwan gloss\'s place back to the Taiwan gloss it replaced, leaving the mainland one as it was', async () => {
			const t = convexTest(schema, modules), { entryId, sourceId } = await family(t);
			const zh = (name: string, current: boolean, region?: string) => addTranslation(t, entryId, sourceId, name, current, 'zh', 'gloss', undefined, region);
			await zh('tw-old', false, 'TW'); await zh('zh-old', false); await zh('zh', true);
			const newest = await zh('tw', true, 'TW');
			await t.mutation(internal.entries.removeTranslation, { no: 1, translationId: newest });
			expect(await translations(t)).toEqual([['layers/gloss.lse', true], ['layers/tw-old.lse', true], ['layers/zh-old.lse', false], ['layers/zh.lse', true]]);
			expect((await t.query(api.entries.layers, { entryId })).sources[0].translations.map(x => [x.language, x.region])).toEqual([['en', undefined], ['zh', 'TW'], ['zh', undefined]]);
		});
		it('leaves what is current alone when the one removed was not, or when nothing it replaced remains', async () => {
			const t = convexTest(schema, modules), { entryId, sourceId, translationId } = await family(t);
			const old = await addTranslation(t, entryId, sourceId, 'old', false);
			await addTranslation(t, entryId, sourceId, 'german', true, 'de');
			await t.mutation(internal.entries.removeTranslation, { no: 1, translationId: old });
			expect(await translations(t)).toEqual([['layers/gloss.lse', true], ['layers/german.lse', true]]);
			await t.mutation(internal.entries.removeTranslation, { no: 1, translationId });
			expect(await translations(t)).toEqual([['layers/german.lse', true]]);
			expect(await scheduled(t)).toEqual([['layers/old.lse'], ['layers/gloss.lse']]);
		});
		it("doesn't restore a later row over the current one's place", async () => {
			const t = convexTest(schema, modules), { entryId, sourceId, translationId } = await family(t);
			await addTranslation(t, entryId, sourceId, 'german', true, 'de');
			await addTranslation(t, entryId, sourceId, 'later', false);
			await t.mutation(internal.entries.removeTranslation, { no: 1, translationId });
			expect(await translations(t)).toEqual([['layers/german.lse', true], ['layers/later.lse', false]]);
		});
		it("takes a source's last current translation, leaving the source listed with none", async () => {
			const t = convexTest(schema, modules), { entryId, sourceId, translationId } = await family(t);
			await t.mutation(internal.entries.removeTranslation, { no: 1, translationId });
			expect(await translations(t)).toEqual([]);
			expect(await scheduled(t)).toEqual([['layers/gloss.lse']]);
			expect((await t.query(api.entries.layers, { entryId })).sources).toEqual([expect.objectContaining({ _id: sourceId, translations: [] })]);
		});
		it("refuses one of another entry's, and an entry that doesn't exist", async () => {
			const t = convexTest(schema, modules), { translationId } = await family(t);
			await family(t, 2);
			await expect(t.mutation(internal.entries.removeTranslation, { no: 2, translationId })).rejects.toThrow(/not.*entry 2/);
			await expect(t.mutation(internal.entries.removeTranslation, { no: 3, translationId })).rejects.toThrow('No entry 3.');
			expect(await t.run(ctx => ctx.db.get(translationId))).not.toBeNull();
		});
		it('refuses while a job is queued or running on its source, not once it has ended, nor for one on another source', async () => {
			const t = convexTest(schema, modules), { entryId, sourceId, translationId } = await family(t);
			await addTranslation(t, entryId, sourceId, 'german', true, 'de');
			const other = await addSource(t, entryId, 'other');
			await addJob(t, 'running', entryId, other); await addJob(t, 'done', entryId, sourceId); await addJob(t, 'failed', entryId, sourceId);
			// A new source joining the family publishes nothing into this one.
			await addJob(t, 'running', entryId);
			for (const status of ['queued', 'running'] as const) {
				const jobId = await addJob(t, status, entryId, sourceId);
				await expect(t.mutation(internal.entries.removeTranslation, { no: 1, translationId })).rejects.toThrow(/job/i);
				await t.run(ctx => ctx.db.patch(jobId, { status: 'done' }));
			}
			await t.mutation(internal.entries.removeTranslation, { no: 1, translationId });
			expect(await t.run(ctx => ctx.db.get(translationId))).toBeNull();
		});
		it('keeps an object another row still names', async () => {
			const t = convexTest(schema, modules), { entryId, sourceId } = await family(t);
			const a = await addTranslation(t, entryId, sourceId, 'a', true, 'de', 'gloss', 'layers/shared.lse');
			await addTranslation(t, entryId, sourceId, 'b', true, 'fr', 'gloss', 'layers/shared.lse');
			await t.mutation(internal.entries.removeTranslation, { no: 1, translationId: a });
			expect(await scheduled(t)).toEqual([[]]);
		});
	});

	describe('removeSource', () => {
		it("takes a later source, all its translations and their objects, and leaves the family's totals", async () => {
			vi.useFakeTimers(); vi.mocked(r2.deleteObject).mockClear();
			const t = convexTest(schema, modules), { workId } = await t.mutation(internal.identity.confirm, { kind: 'movie', title: 'Archive film' });
			const { entryId, sourceId } = await family(t, 1, workId);
			const later = await addSource(t, entryId, 'later');
			await addTranslation(t, entryId, later, 'later-gloss'); await addTranslation(t, entryId, later, 'later-old', false);
			await t.mutation(internal.entries.removeSource, { no: 1, sourceId: later });
			expect(await t.run(ctx => ctx.db.get(later))).toBeNull();
			expect((await t.query(api.entries.layers, { entryId })).sources.map(s => s._id)).toEqual([sourceId]);
			expect(await translations(t)).toEqual([['layers/gloss.lse', true]]);
			expect(await t.query(api.entries.totals, {})).toEqual({ count: 1, words: 10 });
			await t.finishAllScheduledFunctions(vi.runAllTimers);
			expect(vi.mocked(r2.deleteObject).mock.calls.map(c => c[1]).sort()).toEqual(['layers/later-gloss.lse', 'layers/later-old.lse', 'layers/later.lse']);
		});
		it('counts the next source once the oldest goes, as the totals and a rebuild do, with the library row in step', async () => {
			const t = convexTest(schema, modules), { workId } = await t.mutation(internal.identity.confirm, { kind: 'movie', title: 'Archive film' });
			const { entryId, sourceId } = await family(t, 1, workId);
			await entry(t, 2, workId, 'fr');
			const next = await addSource(t, entryId, 'next', 7); await addTranslation(t, entryId, next, 'next-gloss');
			await addSource(t, entryId, 'third', 3);
			const listed = await t.query(api.library.browse, {});
			await t.mutation(internal.entries.removeSource, { no: 1, sourceId });
			expect(await t.query(api.entries.totals, {})).toEqual({ count: 2, words: 17 });
			expect((await t.query(api.entries.byNo, { no: 1 }))!.words).toBe(7);
			expect((await t.query(api.library.work, { id: workId }))!.entries.map(e => e.words)).toEqual([7, 10]);
			expect(await t.query(api.library.browse, {})).toEqual(listed);
			expect(await scheduled(t)).toEqual([['layers/1/source.lse', 'layers/gloss.lse']]);
			await t.mutation(internal.library.rebuild, {});
			await t.finishAllScheduledFunctions(() => {});
			expect(await t.query(api.entries.totals, {})).toEqual({ count: 2, words: 17 });
		});
		it("doesn't start the totals before the library pass has counted them", async () => {
			const t = convexTest(schema, modules), { entryId, sourceId } = await family(t);
			await addSource(t, entryId, 'next');
			await t.run(async ctx => { for (const row of await ctx.db.query('counters').collect()) await ctx.db.delete(row._id); });
			await t.mutation(internal.entries.removeSource, { no: 1, sourceId });
			expect(await t.query(api.entries.totals, {})).toBeNull();
		});
		it("refuses a family's last source, naming entries:remove and entries:retire, and changes nothing", async () => {
			const t = convexTest(schema, modules), { sourceId } = await family(t);
			const refused = t.mutation(internal.entries.removeSource, { no: 1, sourceId });
			await expect(refused).rejects.toThrow('entries:remove');
			await expect(refused).rejects.toThrow('entries:retire');
			expect(await t.run(ctx => ctx.db.get(sourceId))).not.toBeNull();
			expect(await translations(t)).toEqual([['layers/gloss.lse', true]]);
			expect(await scheduled(t)).toEqual([]);
		});
		it("refuses one of another entry's", async () => {
			const t = convexTest(schema, modules), { entryId, sourceId } = await family(t);
			await addSource(t, entryId, 'later');
			const other = await family(t, 2);
			await addSource(t, other.entryId, 'other-later');
			await expect(t.mutation(internal.entries.removeSource, { no: 2, sourceId })).rejects.toThrow(/not.*entry 2/);
			await expect(t.mutation(internal.entries.removeSource, { no: 3, sourceId })).rejects.toThrow('No entry 3.');
			expect(await t.run(ctx => ctx.db.get(sourceId))).not.toBeNull();
		});
		it('refuses while a job is queued or running on it, or a new source would read the oldest, not otherwise', async () => {
			const t = convexTest(schema, modules), { entryId, sourceId } = await family(t);
			const later = await addSource(t, entryId, 'later'), third = await addSource(t, entryId, 'third');
			await addJob(t, 'done', entryId, later); await addJob(t, 'failed', entryId, later); await addJob(t, 'running', entryId, third);
			for (const status of ['queued', 'running'] as const) {
				const jobId = await addJob(t, status, entryId, later);
				await expect(t.mutation(internal.entries.removeSource, { no: 1, sourceId: later })).rejects.toThrow(/job/i);
				await t.run(ctx => ctx.db.patch(jobId, { status: 'done' }));
			}
			// Dispatch signs the family's oldest source for a job making a new one, whose key must open it.
			const joining = await addJob(t, 'running', entryId);
			await expect(t.mutation(internal.entries.removeSource, { no: 1, sourceId })).rejects.toThrow(/job/i);
			// Nor can the source it has made go, while it is still making its translations.
			const made = await addSource(t, entryId, 'made', 7, joining);
			await expect(t.mutation(internal.entries.removeSource, { no: 1, sourceId: made })).rejects.toThrow(/job/i);
			await t.run(ctx => ctx.db.delete(made));
			await t.mutation(internal.entries.removeSource, { no: 1, sourceId: later });
			await t.run(ctx => ctx.db.patch(joining, { status: 'done' }));
			await t.mutation(internal.entries.removeSource, { no: 1, sourceId });
			expect((await t.query(api.entries.layers, { entryId })).sources.map(s => s._id)).toEqual([third]);
		});
		it('keeps an object another row still names', async () => {
			const t = convexTest(schema, modules), { entryId, sourceId } = await family(t);
			const later = await addSource(t, entryId, 'later');
			await addTranslation(t, entryId, later, 'x', true, 'en', 'gloss', 'layers/gloss.lse');
			await t.mutation(internal.entries.removeSource, { no: 1, sourceId: later });
			expect(await scheduled(t)).toEqual([['layers/later.lse']]);
			expect(await firstOf(t, entryId)).toBe(sourceId);
		});
	});

	describe('a job that made a removed layer', () => {
		it("stays, and its page's query says nothing of the removed source", async () => {
			const t = convexTest(schema, modules), { entryId, sourceId } = await family(t);
			const later = await addSource(t, entryId, 'later');
			await addTranslation(t, entryId, later, 'later-gloss');
			// One that made the source (madeSource finds it by jobId), one that added a translation to it (sourceId).
			const made = await addJob(t, 'done', entryId);
			await t.run(ctx => ctx.db.patch(later, { jobId: made }));
			const added = await addJob(t, 'done', entryId, later);
			expect((await t.query(api.jobs.get, { jobId: made }))!.sourceId).toBe(later);
			await t.mutation(internal.entries.removeSource, { no: 1, sourceId: later });
			// Its page opens the family's first source (openLayers with no source).
			expect(await t.query(api.jobs.get, { jobId: made })).toMatchObject({ status: 'done', entryId });
			expect((await t.query(api.jobs.get, { jobId: made }))!.sourceId).toBeUndefined();
			// Its page finds no such source in the list and says the learnsub isn't available (open-entry.spec.ts).
			expect(await t.query(api.jobs.get, { jobId: added })).toMatchObject({ status: 'done', entryId, sourceId: later, kind: 'gloss' });
			expect((await t.query(api.entries.layers, { entryId })).sources.map(s => s._id)).toEqual([sourceId]);
			expect(await t.query(api.entries.byId, { id: entryId })).toMatchObject({ no: 1, words: 10 });
		});
		it('stays after its translation goes', async () => {
			const t = convexTest(schema, modules), { entryId, sourceId } = await family(t);
			const translationId = await addTranslation(t, entryId, sourceId, 'german', true, 'de');
			const added = await addJob(t, 'done', entryId, sourceId);
			await t.run(ctx => ctx.db.patch(translationId, { jobId: added }));
			await t.mutation(internal.entries.removeTranslation, { no: 1, translationId });
			expect(await t.query(api.jobs.get, { jobId: added })).toMatchObject({ status: 'done', entryId, sourceId });
		});
	});
});

describe('simple archive library', () => {
	it('groups versions of a confirmed film and hides identities without entries', async () => {
		const t = convexTest(schema, modules);
		const { workId } = await t.mutation(internal.identity.confirm, { kind: 'movie', title: 'Archive film' });
		expect((await t.query(api.library.browse, {})).items).toEqual([]);
		await entry(t, 1, workId); await entry(t, 2, workId, 'fr');
		const page = await t.query(api.library.browse, {});
		expect(page.items).toEqual([{ id: workId, kind: 'movie', title: 'Archive film', entryCount: 2, languages: ['fr', 'ja'], href: `/library/${workId}`,
			pairs: [{ spoken: 'fr', works: 1, translations: [] }, { spoken: 'ja', works: 1, translations: [] }] }]);
		expect((await t.query(api.library.work, { id: workId }))?.entries.map(e => e.no)).toEqual([1, 2]);
	});
	it('finds no title for an id that is not one, as for a title that is gone', async () => {
		const t = convexTest(schema, modules);
		const entryId = await entry(t, 1);
		expect(await t.query(api.library.work, { id: 'not-an-id' })).toBeNull();
		expect(await t.query(api.library.work, { id: entryId })).toBeNull();
	});
	it("gives each of a title's versions its level, and whether the caller made it", async () => {
		const t = convexTest(schema, modules);
		const { workId } = await t.mutation(internal.identity.confirm, { kind: 'movie', title: 'Film' });
		const entryId = await entry(t, 1, workId); // a transcript with no job
		const [ana, bo] = await t.run(async ctx => [await ctx.db.insert('users', { email: 'ana@example.com', balance: 0 }), await ctx.db.insert('users', { email: 'bo@example.com', balance: 0 })]);
		await t.run(async ctx => {
			const jobId = await ctx.db.insert('jobs', { kind: 'source', fp: 'fp1-x', size: 1, lang: 'ja', title: 'Film', minutes: 90, status: 'done', stages: [], inputs: [], entryId, userId: ana });
			await ctx.db.insert('sources', { entryId, kind: 'subtitles', object: 'layers/1/subs.lse', engine: {}, commit: 'c0ffee', check: { fit: 0.48, confidence: 0.36 }, anchorOffsetSeconds: 0, cues: 1, words: 7, jobId });
		});
		const sources = async (who: Pick<typeof t, 'query'>) => (await who.query(api.library.work, { id: workId }))!.entries[0].sources;
		expect((await sources(t.withIdentity({ subject: `${ana}|session` }))).map(({ kind, level, mine }) => ({ kind, level, mine }))).toEqual([
			{ kind: 'transcript', level: 2, mine: false }, { kind: 'subtitles', level: 1, mine: true }]);
		expect((await sources(t.withIdentity({ subject: `${bo}|session` }))).map(s => s.mine)).toEqual([false, false]);
		expect((await sources(t)).map(s => s.mine)).toEqual([false, false]);
		expect(JSON.stringify(await sources(t))).not.toMatch(/check|commit|c0ffee|jobId|object|engine/);
	});
	it('keeps unidentified entry links and filters and paginates by title, kind, and language', async () => {
		const t = convexTest(schema, modules);
		const { workId } = await t.mutation(internal.identity.confirm, { kind: 'movie', title: 'Archive film' });
		await entry(t, 1, workId); const oldId = await entry(t, 2);
		const first = await t.query(api.library.browse, { limit: 1 });
		const second = await t.query(api.library.browse, { limit: 1, cursor: first.nextCursor! });
		expect([...first.items, ...second.items].map(i => i.id).sort()).toEqual([workId, oldId].sort());
		expect(second.items[0]).toMatchObject({ kind: 'unresolved', href: '/entry/2' });
		expect(second.nextCursor).toBeNull();
		expect((await t.query(api.library.browse, { q: 'archive', kind: 'movie', lang: 'ja' })).items.map(i => i.id)).toEqual([workId]);
		expect((await t.query(api.library.browse, { lang: 'fr' })).items).toEqual([]);
		expect(await t.query(api.library.facets, {})).toEqual({ kinds: ['movie', 'unresolved'], languages: ['ja'], genres: [] });
	});
	it('lists provider-linked titles before unverified ones and unidentified entries, and pages across them', async () => {
		const t = convexTest(schema, modules);
		const { workId: unverified } = await t.mutation(internal.identity.confirm, { kind: 'movie', title: 'Aardvark guess' });
		const linked = await t.run((ctx) => ctx.db.insert('works', { kind: 'movie', title: 'Zebra film', search: 'zebra film', wikidataId: 'Q1', updatedAt: 1 }));
		await entry(t, 1, unverified); await entry(t, 2, linked); const none = await entry(t, 3);
		const first = await t.query(api.library.browse, { limit: 2 });
		expect(first.items.map(i => i.id)).toEqual([linked, unverified]);
		expect((await t.query(api.library.browse, { limit: 2, cursor: first.nextCursor! })).items.map(i => i.id)).toEqual([none]);
	});
	it('reads at most UNRESOLVED_SCAN entries a page of unresolved ones', async () => {
		const t = convexTest(schema, modules);
		const linked = await t.run((ctx) => ctx.db.insert('works', { kind: 'movie', title: 'Linked', search: 'linked', wikidataId: 'Q1', updatedAt: 1 }));
		await t.run(async (ctx) => {
			for (let no = 1; no <= UNRESOLVED_SCAN; no++) await ctx.db.insert('entries', { no, title: `Linked ${no}`, lang: 'ja', minutes: 90, workId: linked });
		});
		await entry(t, UNRESOLVED_SCAN + 1);
		const first = await t.query(internal.library.unresolved, { limit: 5 });
		expect(first.items).toEqual([]);
		expect(first.nextCursor).not.toBeNull();
		expect((await t.query(internal.library.unresolved, { limit: 5, cursor: first.nextCursor! })).items.map(e => e.no)).toEqual([UNRESOLVED_SCAN + 1]);
	});
	it('keeps admin correction authenticated and preserves entry numbers and editions', async () => {
		const t = convexTest(schema, modules);
		const { workId } = await t.mutation(internal.identity.confirm, { kind: 'movie', title: 'Corrected title' });
		const a = await entry(t, 1), b = await entry(t, 2);
		const first = await t.query(internal.library.unresolved, { limit: 1 });
		expect(first.items.map(e => e.no)).toEqual([1]);
		expect((await t.query(internal.library.unresolved, { limit: 1, cursor: first.nextCursor! })).items.map(e => e.no)).toEqual([2]);
		await t.mutation(internal.library.linkEntry, { entryId: a, workId });
		expect((await t.query(api.library.browse, {})).items.map(i => [i.kind, i.entryCount])).toEqual([['movie', 1], ['unresolved', 1]]);
		await t.mutation(internal.library.linkEntry, { entryId: b, workId });
		expect((await t.query(api.library.browse, {})).items).toMatchObject([{ id: workId, entryCount: 2 }]);
		expect(await t.query(api.library.facets, {})).toEqual({ kinds: ['movie'], languages: ['ja'], genres: [] });
		expect(await t.run(ctx => ctx.db.get(b))).toMatchObject({ title: 'Corrected title' });
		expect((await t.query(internal.library.unresolved, {})).items.map(e => e.no)).toEqual([1, 2]);
		expect((await t.query(api.library.work, { id: workId }))?.entries).toHaveLength(2);
		expect(await t.query(api.entries.byNo, { no: 1 })).toMatchObject({ _id: a, title: 'Corrected title' });
	});
	it('groups series by confirmed season and episode, including specials, and separates reuse candidates', async () => {
		const t = convexTest(schema, modules);
		const args = { kind: 'series' as const, title: 'Show', seasonNumber: 1, episodeNumber: 2 };
		const main = await t.mutation(internal.identity.confirm, args);
		const rootId = (await t.run(ctx => ctx.db.get(main.workId)))!.seriesId;
		const special = await t.mutation(internal.identity.confirm, { ...args, existingId: rootId, seasonNumber: 0 });
		const otherSeason = await t.mutation(internal.identity.confirm, { ...args, existingId: rootId, seasonNumber: 2 });
		const one = await entry(t, 1, main.workId), two = await entry(t, 2, main.workId);
		await entry(t, 3, special.workId); await entry(t, 4, otherSeason.workId);
		await t.run(ctx => ctx.db.insert('sources', { entryId: two, kind: 'subtitles', object: 'layers/2/subs.lse', engine: {}, anchorOffsetSeconds: 0, cues: 1, words: 9 }));
		const series = (await t.query(api.library.browse, { kind: 'series' })).items;
		expect(series).toHaveLength(1);
		expect(series[0]).toMatchObject({ title: 'Show', entryCount: 4 });
		const detail = await t.query(api.library.work, { id: series[0].id as Id<'works'> });
		expect(detail?.seasons.map(s => [s.seasonNumber, s.episodes[0].episodeNumber, s.episodes[0].entryCount])).toEqual([[0, 2, 1], [1, 2, 2], [2, 2, 1]]);
		// An episode's level is the highest of its versions', in any of its recordings.
		expect(detail?.seasons.map(s => s.episodes[0].level)).toEqual([2, 3, 2]);
		expect((await t.query(api.compatibility.candidates, { workId: main.workId, lang: 'ja' })).map(c => c.no)).toEqual([1, 2]);
		await expect(t.mutation(internal.library.linkEntry, { entryId: one, workId: series[0].id as Id<'works'> })).rejects.toThrow(/film, episode or other video/i);
	});
	it('lists what a job publishes', async () => {
		vi.useFakeTimers(); const t = convexTest(schema, modules);
		const { workId } = await t.mutation(internal.identity.confirm, { kind: 'movie', title: 'Film' });
		const jobId = await t.mutation(api.jobs.create, { fp: 'fp', size: 1, lang: 'ja', title: 'Film', minutes: 90, audioTrack: 0, key: 'a'.repeat(64), workId, ...layered });
		await asDispatched(t, jobId);
		await deliver(t, jobId, entryEvents(jobId));
		const pairs = async () => (await t.query(api.library.browse, {})).items[0].pairs;
		expect(await pairs()).toEqual([{ spoken: 'ja', works: 1, translations: [{ language: 'en', subtitles: 0, gloss: 1, any: 1 }] }]);
	});
	it('lists an entry from its source on, with each translation as it comes, subtitles first', async () => {
		vi.useFakeTimers(); const t = convexTest(schema, modules);
		const { workId } = await t.mutation(internal.identity.confirm, { kind: 'movie', title: 'Film' });
		const jobId = await t.mutation(api.jobs.create, { fp: 'fp', size: 1, lang: 'ja', title: 'Film', minutes: 90, audioTrack: 0, key: 'a'.repeat(64), workId, ...layered, trLanguage: 'es' });
		await asDispatched(t, jobId);
		const listed = async () => (await t.query(api.library.browse, {})).items;
		const sources = async () => (await t.query(api.library.work, { id: workId }))!.entries.map((e) => e.sources.map((s) => s.translations));
		await deliver(t, jobId, [source(jobId)]);
		// A source with no translation yet: the film is there, in its spoken language, with none to filter by.
		expect(await listed()).toMatchObject([{ id: workId, entryCount: 1, languages: ['ja'], pairs: [{ spoken: 'ja', works: 1, translations: [] }] }]);
		expect((await t.query(api.library.browse, { translated: 'en' })).items).toEqual([]);
		expect(await sources()).toEqual([[[]]]);
		expect((await t.query(api.library.recent, {})).map((e) => e.no)).toEqual([1]);
		expect(await t.query(api.entries.byNo, { no: 1 })).toMatchObject({ no: 1, words: 5 });
		await deliver(t, jobId, [gloss(jobId)]);
		expect((await listed())[0].pairs).toEqual([{ spoken: 'ja', works: 1, translations: [{ language: 'en', subtitles: 0, gloss: 1, any: 1 }] }]);
		await deliver(t, jobId, [subtitles(jobId, 'es'), DONE]);
		expect((await listed())[0].pairs![0].translations.map((x) => x.language)).toEqual(['en', 'es']);
		expect(await sources()).toEqual([[[{ _id: expect.anything(), kind: 'subtitles', language: 'es' }, { _id: expect.anything(), kind: 'gloss', language: 'en' }]]]);
		await t.finishAllScheduledFunctions(vi.runAllTimers);
	});
	it('propagates the confirmed episode identity through job completion', async () => {
		vi.useFakeTimers(); const t = convexTest(schema, modules);
		const { workId } = await t.mutation(internal.identity.confirm, { kind: 'series', title: 'Confirmed show', seasonNumber: 1, episodeNumber: 2 });
		const jobId = await t.mutation(api.jobs.create, { fp: 'fp', size: 1, lang: 'ja', title: 'Untrusted title', minutes: 90, audioTrack: 0, key: 'a'.repeat(64), workId, ...layered });
		await asDispatched(t, jobId);
		await deliver(t, jobId, entryEvents(jobId));
		const job = await t.query(api.jobs.get, { jobId });
		expect(await t.query(api.entries.byId, { id: job!.entryId! })).toMatchObject({ workId, title: 'Confirmed show · S01E02' });
		// jobs.addEntry counts and lists it (entryAdded).
		expect(await t.query(api.entries.totals, {})).toEqual({ count: 1, words: 5 });
		expect((await t.query(api.library.browse, { kind: 'series' })).items).toMatchObject([{ title: 'Confirmed show', entryCount: 1 }]);
		await t.finishAllScheduledFunctions(vi.runAllTimers);
	});
});

describe('library rows and totals', () => {
	it('gives viewers the word count of an entry\'s first source', async () => {
		const t = convexTest(schema, modules);
		const { workId } = await t.mutation(internal.identity.confirm, { kind: 'movie', title: 'Archive film' });
		const id = await entry(t, 1, workId);
		await t.run(async (ctx) => {
			await ctx.db.insert('sources', { entryId: id, kind: 'subtitles', object: 'layers/1/later.lse', engine: {}, anchorOffsetSeconds: 0, cues: 1, words: 7 }); // a later source isn't the count
			await ctx.db.insert('files', { fp: 'fp1-x', size: 1, entryId: id });
		});
		expect([(await t.query(api.entries.byNo, { no: 1 }))!.words, (await t.query(api.entries.byId, { id }))!.words,
			(await t.query(api.entries.byFile, { fp: 'fp1-x' }))[0].entry.words, (await t.query(api.library.work, { id: workId }))!.entries[0].words]).toEqual([10, 10, 10, 10]);
	});
	it('keeps the totals as entries are added and rebuilds rows and totals from the entries', async () => {
		const t = convexTest(schema, modules);
		expect(await t.query(api.entries.totals, {})).toBeNull();
		const { workId } = await t.mutation(internal.identity.confirm, { kind: 'movie', title: 'Film' });
		await entry(t, 1, workId); await entry(t, 2); await entry(t, 3, workId, 'fr');
		expect(await t.query(api.entries.totals, {})).toEqual({ count: 3, words: 30 });
		const listed = await t.query(api.library.browse, {}), facets = await t.query(api.library.facets, {});
		// As after deploying them to an archive that has entries already.
		await t.run(async ctx => { for (const table of ['counters', 'libraryItems', 'libraryFacets'] as const) for (const row of await ctx.db.query(table).collect()) await ctx.db.delete(row._id); });
		await entry(t, 4);
		expect(await t.query(api.entries.totals, {})).toBeNull(); // not the first entry: the library pass counts it
		await t.mutation(internal.library.rebuild, {});
		await t.finishAllScheduledFunctions(() => {});
		expect(await t.query(api.entries.totals, {})).toEqual({ count: 4, words: 40 });
		expect((await t.query(api.library.browse, {})).items).toEqual([...listed.items, expect.objectContaining({ href: '/entry/4' })]);
		expect(await t.query(api.library.facets, {})).toEqual(facets);
	});
	it('pages with filters, reading on from the last row', async () => {
		const t = convexTest(schema, modules);
		for (let no = 1; no <= 5; no++) await entry(t, no, undefined, no % 2 ? 'ja' : 'fr');
		const first = await t.query(api.library.browse, { lang: 'ja', limit: 2 });
		expect(first.items.map(i => i.href)).toEqual(['/entry/1', '/entry/3']);
		const second = await t.query(api.library.browse, { lang: 'ja', limit: 2, cursor: first.nextCursor! });
		expect(second).toMatchObject({ items: [{ href: '/entry/5' }], nextCursor: null });
		await expect(t.query(api.library.browse, { cursor: 'gone' })).rejects.toThrow(/site\.libraryChanged/);
	});
});

describe('what a library row says about translations', () => {
	const translate = (t: TestConvex<typeof schema>, entryId: Id<'entries'>, kind: 'gloss' | 'subtitles', language: string, current = true) => t.run(async (ctx) => {
		const sourceId = (await ctx.db.query('sources').withIndex('by_entry', (q) => q.eq('entryId', entryId)).first())!._id;
		return ctx.db.insert('translations', { sourceId, entryId, kind, language, object: `layers/${language}`, engine: {}, cues: 1, units: 1, current });
	});
	const row = (t: TestConvex<typeof schema>) => t.query(api.library.browse, {}).then((r) => r.items[0]);

	it('counts per recording, so one dub\'s translation is not credited to another; only current ones count', async () => {
		const t = convexTest(schema, modules);
		const { workId } = await t.mutation(internal.identity.confirm, { kind: 'movie', title: 'Film' });
		const ja = await entry(t, 1, workId), fr = await entry(t, 2, workId, 'fr');
		await translate(t, ja, 'gloss', 'en'); await translate(t, fr, 'subtitles', 'de'); await translate(t, ja, 'gloss', 'it', false);
		await t.mutation(internal.library.rebuild, {});
		expect((await row(t)).pairs).toEqual([
			{ spoken: 'fr', works: 1, translations: [{ language: 'de', subtitles: 1, gloss: 0, any: 1 }] },
			{ spoken: 'ja', works: 1, translations: [{ language: 'en', subtitles: 0, gloss: 1, any: 1 }] }]);
	});
	it('counts a series by episode, an episode with both kinds once', async () => {
		const t = convexTest(schema, modules);
		const { workId: first } = await t.mutation(internal.identity.confirm, { kind: 'series', title: 'Show', seasonNumber: 1, episodeNumber: 1 });
		const { workId: second } = await t.mutation(internal.identity.confirm, { kind: 'series', title: 'Show', seasonNumber: 1, episodeNumber: 2, existingId: await t.run(async (ctx) => (await ctx.db.get(first))!.seriesId!) });
		const a = await entry(t, 1, first), b = await entry(t, 2, second);
		await translate(t, a, 'gloss', 'de'); await translate(t, a, 'subtitles', 'de');
		await t.mutation(internal.library.rebuild, {});
		expect((await row(t)).pairs).toEqual([{ spoken: 'ja', works: 2, translations: [{ language: 'de', subtitles: 1, gloss: 1, any: 1 }] }]);
		expect(b).toBeDefined();
	});
	it('filters to titles with the language, in the spoken language if given', async () => {
		const t = convexTest(schema, modules);
		const { workId } = await t.mutation(internal.identity.confirm, { kind: 'movie', title: 'Film' });
		await translate(t, await entry(t, 1, workId, 'fr'), 'gloss', 'de');
		await t.mutation(internal.library.rebuild, {});
		const count = (args: { translated?: string; lang?: string }) => t.query(api.library.browse, args).then((r) => r.items.length);
		expect(await count({ translated: 'de' })).toBe(1);
		expect(await count({ translated: 'de', lang: 'fr' })).toBe(1);
		expect(await count({ translated: 'de', lang: 'ja' })).toBe(0);
		expect(await count({ translated: 'it' })).toBe(0);
	});
	it('takes a translation out of the row when an operator removes it', async () => {
		const t = convexTest(schema, modules);
		const { workId } = await t.mutation(internal.identity.confirm, { kind: 'movie', title: 'Film' });
		const id = await entry(t, 1, workId);
		await translate(t, id, 'gloss', 'en'); const de = await translate(t, id, 'gloss', 'de');
		await t.mutation(internal.library.rebuild, {});
		await t.mutation(internal.entries.removeTranslation, { no: 1, translationId: de });
		expect((await row(t)).pairs?.[0].translations.map((x) => x.language)).toEqual(['en']);
	});
	it('lists a title page\'s sources and their translations, with no objects or engines', async () => {
		const t = convexTest(schema, modules);
		const { workId } = await t.mutation(internal.identity.confirm, { kind: 'movie', title: 'Film' });
		await translate(t, await entry(t, 1, workId), 'gloss', 'de');
		const work = await t.query(api.library.work, { id: workId });
		expect(work!.entries[0].sources).toEqual([{ _id: expect.anything(), kind: 'transcript', createdAt: expect.any(Number), level: 2, mine: false, translations: [{ _id: expect.anything(), kind: 'gloss', language: 'de' }] }]);
	});
	it('lists a Taiwan gloss with its region on the title page, and counts it as a Chinese gloss', async () => {
		const t = convexTest(schema, modules);
		const { workId } = await t.mutation(internal.identity.confirm, { kind: 'movie', title: 'Film' });
		const id = await entry(t, 1, workId);
		await translate(t, id, 'gloss', 'zh');
		await t.run(async (ctx) => {
			const sourceId = (await ctx.db.query('sources').withIndex('by_entry', (q) => q.eq('entryId', id)).first())!._id;
			await ctx.db.insert('translations', { sourceId, entryId: id, kind: 'gloss', language: 'zh', region: 'TW', object: 'layers/zh-TW', engine: {}, cues: 1, units: 1, current: true });
		});
		await t.mutation(internal.library.rebuild, {});
		const work = await t.query(api.library.work, { id: workId });
		expect(work!.entries[0].sources[0].translations).toEqual([{ _id: expect.anything(), kind: 'gloss', language: 'zh' }, { _id: expect.anything(), kind: 'gloss', language: 'zh', region: 'TW' }]);
		expect((await row(t)).pairs).toEqual([{ spoken: 'ja', works: 1, translations: [{ language: 'zh', subtitles: 0, gloss: 1, any: 1 }] }]);
	});
	it('offers the newest entries for the home page, in the language being learned', async () => {
		const t = convexTest(schema, modules);
		await entry(t, 1, undefined, 'fr'); await entry(t, 2);
		const list = (lang?: string) => t.query(api.library.recent, lang ? { lang } : {}).then((r) => r.map((e) => e.no));
		expect(await list()).toEqual([2, 1]);
		expect(await list('fr')).toEqual([1]);
		vi.setSystemTime(Date.now() + 92 * 86_400_000);
		try { expect(await list()).toEqual([]); } finally { vi.useRealTimers(); }
	});
	it('gives a recent entry its title in the display language, beside the one it has', async () => {
		const t = convexTest(schema, modules);
		await t.run((ctx) => ctx.db.insert('entries', { no: 1, title: '薬屋のひとりごと · S01E01', lang: 'ja', minutes: 24,
			media: { version: 1, kind: 'episode', verification: 'unverified', titles: [{ language: 'ja', native: true, text: '薬屋のひとりごと' }, { language: 'en', text: 'The Apothecary Diaries' }] } }));
		expect(await t.query(api.library.recent, { display: 'en' })).toMatchObject([{ title: '薬屋のひとりごと · S01E01', localized: 'The Apothecary Diaries' }]);
		expect((await t.query(api.library.recent, { display: 'ja' }))[0]).not.toHaveProperty('localized');
	});
});
