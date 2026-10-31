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
it.each([['', 1], ['2', 2], ['3', 3], ['4', 4], ['5', 1]] as const)('advertises deployed pipeline version for configuration %s', async (configured, expected) => {
	vi.stubEnv('PIPELINE_FORMAT_VERSION', configured);
	const t = convexTest(schema, modules);
	expect(await t.query(api.settings.open, {})).toMatchObject({ pipelineFormatVersion: expected });
});
it('rejects jobs requiring a newer pipeline before creating upload state', async () => {
	vi.stubEnv('PIPELINE_FORMAT_VERSION', '1');
	const t = convexTest(schema, modules);
	await expect(t.mutation(api.jobs.create, {
		fp: 'fixture', size: 10, fileName: 'film.mkv', lang: 'ja', title: 'Film', minutes: 1,
		audioTrack: 0, key: 'a'.repeat(64), formatVersion: 2
	})).rejects.toThrow(/make\.pipelineBehind/);
	expect(await t.run(ctx => ctx.db.query('jobs').collect())).toEqual([]);
});
