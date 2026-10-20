import { internalMutation } from './_generated/server';
import type { Doc } from './_generated/dataModel';
import { entryAdded } from './entries';

// Entries for the local development backend, so the archive has films in it without running the pipeline:
// `npx convex run seed`. Their learnsubs are prod's, in the R2 bucket both deployments use. Entries already there
// (by file fingerprint) are skipped, so it can be run again.
type Seed = { fp: string; size: number; entry: Omit<Doc<'entries'>, '_id' | '_creationTime' | 'no'> };

const SEEDS: Seed[] = [
	{
		// Tange.Sazen.and.the.Pot.Worth.a.Million.Ryo.1935.1080p.BluRay.x265.HEVC.FLAC-SARTRE.mkv
		fp: 'fp1-86d9a8dfe942fa7450aa160e47cd825f',
		size: 5852282658,
		entry: {
			title: 'Tange Sazen and the Pot Worth a Million Ryo',
			year: 1935,
			lang: 'ja',
			edition: 'Tange.Sazen.and.the.Pot.Worth.a.Million.Ryo.1935.1080p.BluRay.x265.HEVC.FLAC-SARTRE.mkv',
			minutes: 92,
			srcCues: 1565,
			enCues: 981,
			words: 7082,
			units: 1145,
			timingsKey: 'learnsubs/jn755zqfyv4c42jdb6p5w2kn9s8g0yjb.lse',
			sealed: true,
			generated: ['src'],
			search: 'Tange Sazen and the Pot Worth a Million Ryo 1935 Tange.Sazen.and.the.Pot.Worth.a.Million.Ryo.1935.1080p.BluRay.x265.HEVC.FLAC-SARTRE.mkv'
		}
	}
];

export default internalMutation({
	args: {},
	handler: async (ctx) => {
		for (const { fp, size, entry } of SEEDS) {
			if (await ctx.db.query('files').withIndex('by_fp', (q) => q.eq('fp', fp)).first()) continue;
			const counter = await ctx.db.query('counters').withIndex('by_name', (q) => q.eq('name', 'entry_no')).unique();
			const no = (counter?.value ?? 0) + 1;
			if (counter) await ctx.db.patch(counter._id, { value: no });
			else await ctx.db.insert('counters', { name: 'entry_no', value: no });
			const entryId = await ctx.db.insert('entries', { no, ...entry });
			await ctx.db.insert('files', { fp, size, entryId });
			await entryAdded(ctx.db, entryId);
			console.log(`seeded entry ${no}: ${entry.title}`);
		}
	}
});
