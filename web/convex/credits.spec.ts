import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { convexTest, type TestConvex } from 'convex-test';
import { api, internal } from './_generated/api';
import type { Id } from './_generated/dataModel';
import schema from './schema';
import { layered } from './jobs.fixture';

vi.mock('./r2', () => ({ r2: { deleteObject: vi.fn() } }));
const modules = {
	'./_generated/server.js': () => import('./_generated/server'),
	'./identity.ts': () => import('./identity'), './library.ts': () => import('./library'), './credits.ts': () => import('./credits'),
	'./entries.ts': () => import('./entries'), './jobs.ts': () => import('./jobs'), './people.ts': () => import('./people')
};
beforeEach(() => { vi.stubEnv('PIPELINE_FORMAT_VERSION', '5'); });
afterEach(() => { vi.unstubAllEnvs(); });
type T = TestConvex<typeof schema>;
const as = (t: T, userId: Id<'users'>) => t.withIdentity({ subject: `${userId}|session` });

/** A film with one recording: a version by Ana (credited, paid), another by Cy (credited, unpaid), and a translation of
 * Ana's by Bo (from before credits). */
async function film(t: T) {
	const { workId } = await t.mutation(internal.identity.confirm, { kind: 'movie', title: 'Archive film' });
	return { workId, ...await t.run(async (ctx) => {
		const ana = await ctx.db.insert('users', { name: 'Ana', hue: 10, angle: 0 }), bo = await ctx.db.insert('users', { name: 'Bo' }), cy = await ctx.db.insert('users', {});
		const job = (userId: Id<'users'>, more: { credit?: boolean; charged?: number }) =>
			ctx.db.insert('jobs', { kind: 'entry', fp: 'fp1-x', size: 1, lang: 'ja', title: 'Film', minutes: 90, status: 'done', stages: [], inputs: [], userId, ...more });
		const entryId = await ctx.db.insert('entries', { no: 1, title: 'Film', lang: 'ja', minutes: 90, workId });
		const layer = { entryId, object: 'x', engine: {}, anchorOffsetSeconds: 0, cues: 1, words: 10 };
		const first = await ctx.db.insert('sources', { ...layer, kind: 'subtitles', jobId: await job(ana, { credit: true, charged: 100 }) });
		const second = await ctx.db.insert('sources', { ...layer, kind: 'transcript', jobId: await job(cy, { credit: true }) });
		const translation = await ctx.db.insert('translations', { sourceId: first, entryId, kind: 'gloss', language: 'en', object: 'y', engine: {}, cues: 1, units: 1, current: true,
			jobId: await job(bo, {}) });
		return { ana, bo, cy, first, second, translation };
	}) };
}
const names = (thanks: { name: string; hidden?: true; mine?: true }[]) => thanks.map((c) => `${c.name}${c.mine ? ' mine' : ''}${c.hidden ? ' hidden' : ''}`);

describe('credits on a title page', () => {
	it('shows credited makers on their layers and in the thanks, most paid first, and an uncredited one only to them, hidden', async () => {
		const t = convexTest(schema, modules);
		const f = await film(t);
		const page = await t.query(api.library.work, { id: f.workId });
		const [a, c] = page!.entries[0].sources;
		expect(a.by).toMatchObject({ name: 'Ana', hue: 10, angle: 0, info: '' });
		expect(a.by).not.toHaveProperty('mine');
		expect(c.by?.name).toMatch(/^\w+ \w+$/); // made up, as cowatch makes it
		expect(a.translations[0].by).toBeUndefined();
		expect(names(page!.thanks)).toEqual(['Ana', c.by!.name]);

		const bo = await as(t, f.bo).query(api.library.work, { id: f.workId });
		expect(bo!.entries[0].sources[0].translations[0].by).toMatchObject({ name: 'Bo', mine: true, hidden: true });
		expect(names(bo!.thanks)).toEqual(['Ana', c.by!.name, 'Bo mine hidden']);
	});
	it('lets only the maker show or hide it', async () => {
		const t = convexTest(schema, modules);
		const f = await film(t);
		await as(t, f.ana).mutation(api.credits.setShown, { layers: [f.translation, f.first], shown: false });
		let page = await t.query(api.library.work, { id: f.workId });
		expect(page!.entries[0].sources[0].by).toBeUndefined();
		expect(page!.entries[0].sources[0].translations[0].by).toBeUndefined(); // Bo's, untouched by Ana
		await as(t, f.bo).mutation(api.credits.setShown, { layers: [f.translation], shown: true });
		page = await t.query(api.library.work, { id: f.workId });
		expect(page!.entries[0].sources[0].translations[0].by?.name).toBe('Bo');
		expect(names(page!.thanks)).toEqual([page!.entries[0].sources[1].by!.name, 'Bo']);
		await expect(t.mutation(api.credits.setShown, { layers: [f.translation], shown: false })).rejects.toThrow();
	});
	it('credits no one for a free job, not even to its maker, who can\'t show it', async () => {
		const t = convexTest(schema, modules);
		const f = await film(t);
		await t.run(async (ctx) => { const s = await ctx.db.get(f.second); await ctx.db.patch(s!.jobId!, { free: 'daily' }); });
		await as(t, f.cy).mutation(api.credits.setShown, { layers: [f.second], shown: true });
		for (const viewer of [t, as(t, f.cy)]) {
			const page = await viewer.query(api.library.work, { id: f.workId });
			expect(page!.entries[0].sources[1].by).toBeUndefined();
			expect(names(page!.thanks)).toEqual(['Ana']);
		}
	});
	it('credits a new job unless its maker chose otherwise on their account', async () => {
		const t = convexTest(schema, modules);
		const { workId } = await t.mutation(internal.identity.confirm, { kind: 'movie', title: 'Another film' });
		const ana = await t.run((ctx) => ctx.db.insert('users', { name: 'Ana' }));
		const make = (fp: string) => as(t, ana).mutation(api.jobs.create, { fp, size: 1, lang: 'ja', title: 'Film', minutes: 90, audioTrack: 0, key: 'a'.repeat(64), workId, ...layered });
		const before = await make('fp1-a');
		await as(t, ana).mutation(api.credits.setCredited, { on: false });
		expect((await as(t, ana).query(api.people.profile, {}))?.credited).toBe(false);
		const after = await make('fp1-b');
		expect(await t.run(async (ctx) => [(await ctx.db.get(before))?.credit ?? null, (await ctx.db.get(after))?.credit ?? null])).toEqual([true, null]);
	});
	it('credits every job from before credits that someone started, once, and leaves a choice made alone', async () => {
		const t = convexTest(schema, modules);
		const f = await film(t);
		const anon = await t.run((ctx) => ctx.db.insert('jobs', { kind: 'entry', fp: 'fp1-y', size: 1, lang: 'ja', title: 'Film', minutes: 90, status: 'done', stages: [], inputs: [] }));
		await as(t, f.ana).mutation(api.credits.setShown, { layers: [f.first], shown: false });
		await t.mutation(internal.credits.creditAll, {});
		const jobs = await t.run((ctx) => ctx.db.query('jobs').collect());
		expect(jobs.map((j) => [j.userId ? 'someone' : 'anon', j.credit ?? null])).toEqual([['someone', false], ['someone', true], ['someone', true], ['anon', null]]);
		expect(anon).toBeDefined();
	});
});
