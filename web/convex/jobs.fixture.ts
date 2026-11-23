// For specs (a name with two dots isn't a Convex module): a job as /get makes one, and what the pipeline reports for it.
import type { TestConvex } from 'convex-test';
import type { FunctionArgs } from 'convex/server';
import { internal } from './_generated/api';
import type { Id } from './_generated/dataModel';
import type schema from './schema';

export const layered = { formatVersion: 5, target: 'en' } as const;
export const SOURCE_ENGINE = { align: 'aligner' }, GLOSS_ENGINE = { gloss: 'glosser', pair: 'pairer', influence: 'jev' },
	SUBTITLES_ENGINE = { pair: 'pairer', influence: 'jev' };

export const objectOf = (jobId: Id<'jobs'>, role: 'source' | 'subtitles' | 'gloss') => `learnsubs/jobs/${jobId}/${role}.lse`;
/** A new job's `source` event. */
export const source = (jobId: Id<'jobs'>) => ({ type: 'source' as const, formatVersion: 5, key: objectOf(jobId, 'source'), kind: 'subtitles' as const,
	engine: SOURCE_ENGINE, cues: 4, words: 5 });
/** The `translation` event of a gloss a job wrote, in `region`'s words where it has one. */
export const gloss = (jobId: Id<'jobs'>, language = 'en', cues = 2, region?: string) => ({ type: 'translation' as const, key: objectOf(jobId, 'gloss'), kind: 'gloss' as const, language,
	...(region !== undefined && { region }), engine: GLOSS_ENGINE, cues, units: 3 });
/** The `translation` event of subtitles a job was given. */
export const subtitles = (jobId: Id<'jobs'>, language = 'de', cues = 2) => ({ type: 'translation' as const, key: objectOf(jobId, 'subtitles'), kind: 'subtitles' as const, language,
	engine: SUBTITLES_ENGINE, cues, units: 3 });
/** A translation the pipeline gave up on, with the code of a refusal. */
export const skipped = (kind: 'subtitles' | 'gloss', language: string, code?: string) => ({ type: 'skipped' as const, kind, language,
	error: `${kind} could not be made`, ...(code !== undefined && { code }) });
export const DONE = { type: 'done' as const };
/** What a new job reports: its source, its gloss, and that it is done. */
export const entryEvents = (jobId: Id<'jobs'>) => [source(jobId), gloss(jobId), DONE];

/** Reports events as the pipeline does these (job.py): each in a batch of its own. */
export async function deliver(t: TestConvex<typeof schema>, jobId: Id<'jobs'>, events: FunctionArgs<typeof internal.jobs.report>['events']) {
	for (const event of events) await t.mutation(internal.jobs.report, { jobId, events: [event] });
}
/** A job as the pipeline finds it, with the protected key dispatch made. */
export const asDispatched = (t: TestConvex<typeof schema>, jobId: Id<'jobs'>) => t.run(async (ctx) => {
	await ctx.db.patch(jobId, { status: 'running' });
	if (!await ctx.db.query('jobProtectedKeys').withIndex('by_job', (q) => q.eq('jobId', jobId)).first())
		await ctx.db.insert('jobProtectedKeys', { jobId, wrappedKey: 'protected-fixture', context: `job:${jobId}` });
});
