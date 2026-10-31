// For specs (a name with two dots isn't a Convex module): a job as /get makes one, and what the pipeline reports for it.
import type { TestConvex } from 'convex-test';
import type { Id } from './_generated/dataModel';
import type schema from './schema';

export const layered = { formatVersion: 4, target: 'en' } as const;
export const SOURCE_ENGINE = { align: 'aligner' }, GLOSS_ENGINE = { gloss: 'glosser', pair: 'pairer', influence: 'jev' };

export const objectOf = (jobId: Id<'jobs'>, role: string) => `learnsubs/jobs/${jobId}/${role}.lse`;
export const gloss = (jobId: Id<'jobs'>, language = 'en', n = 0, cues = 2) => ({ key: objectOf(jobId, `translation-${n}`), kind: 'gloss' as const, language,
	provenance: 'generated' as const, engine: GLOSS_ENGINE, cues, units: 3 });
export const sourceOf = (jobId: Id<'jobs'>) => ({ key: objectOf(jobId, 'source'), kind: 'subtitles' as const, engine: SOURCE_ENGINE, cues: 4, words: 5 });
/** A new job's `done`: a source and its gloss. */
export const layersDone = (jobId: Id<'jobs'>) => ({ type: 'done' as const, formatVersion: 4 as const, edition: 'film.mkv', source: sourceOf(jobId), translations: [gloss(jobId)] });
/** An addition's `done`: one translation. */
export const additionDone = (jobId: Id<'jobs'>, language = 'de') => ({ type: 'done' as const, formatVersion: 4 as const, edition: 'film.mkv', translations: [gloss(jobId, language)] });
/** What a job adding subtitles from the video reports: one translation, supplied. */
export const subtitlesDone = (jobId: Id<'jobs'>, language = 'de') => ({ type: 'done' as const, formatVersion: 4 as const, edition: 'film.mkv', translations: [{ key: objectOf(jobId, 'translation-0'), kind: 'subtitles' as const, language,
	provenance: 'provided' as const, engine: { pair: 'pairer', influence: 'jev' }, cues: 2, units: 3 }] });
/** A job as the pipeline finds it, with the protected key dispatch made. */
export const asDispatched = (t: TestConvex<typeof schema>, jobId: Id<'jobs'>) => t.run(async (ctx) => {
	await ctx.db.patch(jobId, { status: 'running' });
	if (!await ctx.db.query('jobProtectedKeys').withIndex('by_job', (q) => q.eq('jobId', jobId)).first())
		await ctx.db.insert('jobProtectedKeys', { jobId, wrappedKey: 'protected-fixture', context: `job:${jobId}` });
});
