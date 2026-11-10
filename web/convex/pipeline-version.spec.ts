import { afterEach, expect, it, vi } from 'vitest';
import { convexTest } from 'convex-test';
import schema from './schema';
import { api } from './_generated/api';

const modules = {
	'./_generated/server.js': () => import('./_generated/server'),
	'./settings.ts': () => import('./settings'),
	'./jobs.ts': () => import('./jobs')
};
afterEach(() => vi.unstubAllEnvs());
// Only LAYERS_VERSION (5) is a version jobs can be made in; anything else says the pipeline isn't there yet.
it.each([['', 0], ['1', 0], ['4', 0], ['5', 5], ['6', 0], ['five', 0]] as const)('advertises deployed pipeline version for configuration %s', async (configured, expected) => {
	vi.stubEnv('PIPELINE_FORMAT_VERSION', configured);
	const t = convexTest(schema, modules);
	expect(await t.query(api.settings.open, {})).toMatchObject({ pipelineFormatVersion: expected });
});
const job = { fp: 'fixture', size: 10, lang: 'ja' as const, title: 'Film', minutes: 1, audioTrack: 0, key: 'a'.repeat(64), target: 'en' };
it.each(['', '1', '4'])('rejects a layers job while the pipeline deployed is %s, before creating upload state', async (configured) => {
	vi.stubEnv('PIPELINE_FORMAT_VERSION', configured);
	const t = convexTest(schema, modules);
	await expect(t.mutation(api.jobs.create, { ...job, formatVersion: 5 })).rejects.toThrow(/make\.pipelineBehind/);
	expect(await t.run(ctx => ctx.db.query('jobs').collect())).toEqual([]);
});
it('makes only layers: a client from before them is told to reload, one from after them that the pipeline is behind', async () => {
	vi.stubEnv('PIPELINE_FORMAT_VERSION', '5');
	const t = convexTest(schema, modules);
	for (const formatVersion of [undefined, 1, 2, 3, 4]) await expect(t.mutation(api.jobs.create, { ...job, ...(formatVersion && { formatVersion }) })).rejects.toThrow(/make\.reloadFormat/);
	await expect(t.mutation(api.jobs.create, { ...job, formatVersion: 6 })).rejects.toThrow(/make\.pipelineBehind/);
	expect(await t.run(ctx => ctx.db.query('jobs').collect())).toEqual([]);
	const made = await t.mutation(api.jobs.create, { ...job, formatVersion: 5 });
	expect(await t.run(ctx => ctx.db.get(made))).toMatchObject({ formatVersion: 5, generateGloss: true });
});
