import { describe, expect, it, vi } from 'vitest';
import { convexTest, type TestConvex } from 'convex-test';
import { api } from './_generated/api';
import type { Id } from './_generated/dataModel';
import schema from './schema';
import { LAYERS_VERSION } from '../src/lib/learnsub/versions';

vi.mock('./r2', () => ({ r2: { getUrl: vi.fn(async (key: string) => `https://signed.test/${key}`) } }));
const modules = {
	'./_generated/server.js': () => import('./_generated/server'),
	'./entries.ts': () => import('./entries')
};

/** An entry with two sources: `a` holding a replaced French gloss, its replacement and a German gloss, `b` nothing. */
async function family(t: TestConvex<typeof schema>) {
	return t.run(async ctx => {
		const entryId = await ctx.db.insert('entries', { no: 1, title: 'Film', lang: 'ja', minutes: 90 });
		const jobId = await ctx.db.insert('jobs', { kind: 'source', fp: 'fp1-x', size: 1, lang: 'ja', title: 'Film', minutes: 90, status: 'done', stages: [], inputs: [], entryId, anchorOffsetSeconds: 1.5 });
		const a = await ctx.db.insert('sources', { entryId, kind: 'transcript', object: 'sources/a.lse', engine: { transcribe: 'engine-a' }, anchorOffsetSeconds: 1.5, cues: 100, words: 500, jobId });
		const b = await ctx.db.insert('sources', { entryId, kind: 'subtitles', object: 'sources/b.lse', engine: {}, anchorOffsetSeconds: 0, cues: 90, words: 450 });
		const layer = (language: string, object: string, current: boolean) => ctx.db.insert('translations', { sourceId: a, entryId, kind: 'gloss', language, object, engine: { gloss: 'engine-t' }, cues: object.length, units: 7, current, jobId });
		await layer('fr', 'translations/fr-old.lse', false);
		// Made in this order, which isn't language order.
		const fr = await layer('fr', 'translations/fr.lse', true);
		const de = await layer('de', 'translations/de.lse', true);
		return { entryId, a, b, de, fr };
	});
}
const created = (t: TestConvex<typeof schema>, id: Id<'sources'> | Id<'translations'>) => t.run(async ctx => (await ctx.db.get(id))!._creationTime);

describe('entries.layers', () => {
	it('gives kinds, dates and counts, with current translations in the order they were made under their source, sources oldest first', async () => {
		const t = convexTest(schema, modules);
		const { entryId, a, b, de, fr } = await family(t);
		expect(await t.query(api.entries.layers, { entryId })).toEqual({ sources: [
			{ _id: a, kind: 'transcript', createdAt: await created(t, a), anchorOffsetSeconds: 1.5, cues: 100, words: 500, making: false, level: 2, mine: false, translations: [
				{ _id: fr, kind: 'gloss', language: 'fr', cues: 'translations/fr.lse'.length, createdAt: await created(t, fr) },
				{ _id: de, kind: 'gloss', language: 'de', cues: 'translations/de.lse'.length, createdAt: await created(t, de) }
			] },
			{ _id: b, kind: 'subtitles', createdAt: await created(t, b), anchorOffsetSeconds: 0, cues: 90, words: 450, making: false, level: 3, mine: false, translations: [] }
		] });
	});
	it('says a source is still being made while the job that made it is queued or running, and not once it has ended', async () => {
		const t = convexTest(schema, modules);
		const { entryId, a } = await family(t);
		const jobId = await t.run(async ctx => (await ctx.db.get(a))!.jobId!);
		const making = async () => (await t.query(api.entries.layers, { entryId })).sources.map(s => s.making);
		for (const [status, expected] of [['queued', true], ['running', true], ['done', false], ['failed', false]] as const) {
			await t.run(ctx => ctx.db.patch(jobId, { status }));
			expect(await making(), status).toEqual([expected, false]); // b has no job: made before jobs were named, or by hand
		}
	});
	it('gives each source its level: subtitles that fit the audio above a transcript, a transcript above subtitles that don\'t', async () => {
		const t = convexTest(schema, modules);
		const { entryId, b } = await family(t);
		const levels = async () => (await t.query(api.entries.layers, { entryId })).sources.map(s => s.level);
		expect(await levels()).toEqual([2, 3]); // b made before the check was recorded
		await t.run(ctx => ctx.db.patch(b, { check: { fit: 0.48, confidence: 0.36 } }));
		expect(await levels()).toEqual([2, 1]);
	});
	it('says a source is mine to the account whose job made it, and to no one else', async () => {
		const t = convexTest(schema, modules);
		const { entryId, a } = await family(t);
		const [ana, bo] = await t.run(async ctx => [await ctx.db.insert('users', { email: 'ana@example.com', balance: 0 }), await ctx.db.insert('users', { email: 'bo@example.com', balance: 0 })]);
		await t.run(async ctx => ctx.db.patch((await ctx.db.get(a))!.jobId!, { userId: ana }));
		const mine = async (who: Pick<typeof t, 'query'>) => (await who.query(api.entries.layers, { entryId })).sources.map(s => s.mine);
		expect(await mine(t.withIdentity({ subject: `${ana}|session` }))).toEqual([true, false]); // b has no job
		expect(await mine(t.withIdentity({ subject: `${bo}|session` }))).toEqual([false, false]);
		expect(await mine(t)).toEqual([false, false]);
	});
	it('never gives an object key, an engine, a job, a check or a commit', async () => {
		const t = convexTest(schema, modules);
		const { entryId, a, b } = await family(t);
		await t.run(async ctx => {
			for (const id of [a, b]) await ctx.db.patch(id, { commit: 'c0ffee', check: { fit: 0.9, confidence: 0.8 } });
		});
		const layers = await t.query(api.entries.layers, { entryId });
		expect(JSON.stringify(layers)).not.toMatch(/object|engine|jobId|\.lse|check|commit|c0ffee|fit|confidence/);
		expect(layers.sources[0].translations).toHaveLength(2); // the check above looked at some
	});
	it('gives a Taiwan gloss its region, and a translation without one none', async () => {
		const t = convexTest(schema, modules);
		const { entryId, a } = await family(t);
		const tw = await t.run(async ctx => ctx.db.insert('translations', { sourceId: a, entryId, kind: 'gloss', language: 'zh', region: 'TW', object: 'translations/zh-TW.lse', engine: {}, cues: 3, units: 7, current: true }));
		const listed = (await t.query(api.entries.layers, { entryId })).sources[0].translations;
		expect(listed.at(-1)).toEqual({ _id: tw, kind: 'gloss', language: 'zh', region: 'TW', cues: 3, createdAt: await created(t, tw) });
		expect(listed[0]).not.toHaveProperty('region');
	});
	it('gives no sources for an entry that is gone', async () => {
		const t = convexTest(schema, modules);
		const { entryId } = await family(t);
		const other = await t.run(async ctx => {
			const id = await ctx.db.insert('entries', { no: 2, title: 'Gone', lang: 'ja', minutes: 1 });
			await ctx.db.delete(id);
			return id;
		});
		expect(await t.query(api.entries.layers, { entryId: other })).toEqual({ sources: [] });
		expect((await t.query(api.entries.layers, { entryId })).sources).toHaveLength(2);
	});
});

describe('entries.layerUrls', () => {
	it('signs the source and its current translations, in the order layers lists them', async () => {
		const t = convexTest(schema, modules);
		const { entryId, a } = await family(t);
		const urls = await t.query(api.entries.layerUrls, { sourceId: a });
		expect(urls).toEqual({ source: 'https://signed.test/sources/a.lse', translations: ['https://signed.test/translations/fr.lse', 'https://signed.test/translations/de.lse'] });
		const listed = (await t.query(api.entries.layers, { entryId })).sources[0].translations.map(x => x.language);
		expect(urls!.translations.map(u => u.match(/translations\/(\w+)/)![1])).toEqual(listed);
	});
	it('signs a source with no translations, and gives null for one that is gone', async () => {
		const t = convexTest(schema, modules);
		const { b } = await family(t);
		expect(await t.query(api.entries.layerUrls, { sourceId: b })).toEqual({ source: 'https://signed.test/sources/b.lse', translations: [] });
		await t.run(ctx => ctx.db.delete(b));
		expect(await t.query(api.entries.layerUrls, { sourceId: b })).toBeNull();
	});
});

describe('the layer tables', () => {
	it('take an engine of stage names and a LAYERS_VERSION of 5', async () => {
		const t = convexTest(schema, modules);
		const { a } = await family(t);
		const row = await t.run(async ctx => {
			await ctx.db.patch(a, { engine: { transcribe: 'x', gloss: 'y', align: 'z', unknown: 'true' } });
			return ctx.db.get(a);
		});
		expect(row!.engine.gloss).toBe('y');
		expect(LAYERS_VERSION).toBe(5);
	});
});
