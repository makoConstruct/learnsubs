import { defineSchema, defineTable } from 'convex/server';
import { v } from 'convex/values';

export const lang = v.union(v.literal('ja'), v.literal('fr'));

export const stage = v.object({
	id: v.string(), // extract | align | transcribe | pair | influence
	name: v.string(),
	where: v.union(v.literal('browser'), v.literal('archive')),
	done: v.number(),
	total: v.number(),
	unit: v.string(),
	state: v.union(v.literal('todo'), v.literal('active'), v.literal('done'))
});

export default defineSchema({
	// One learnsub: the word timings and influences for one edition of a film, with its subtitle text, sealed with
	// a key only a copy of that file gives (src/lib/sealed.ts).
	entries: defineTable({
		no: v.number(), // the public entry number, "0417"
		title: v.string(),
		titleSrc: v.optional(v.string()), // the title in the spoken language
		year: v.optional(v.number()),
		lang,
		edition: v.string(),
		minutes: v.number(),
		srcCues: v.number(),
		enCues: v.number(),
		words: v.number(),
		units: v.number(),
		timingsKey: v.string(), // R2 object: the learnsub, sealed (or plain timings JSON in entries from before sealing)
		sealed: v.optional(v.boolean()),
		generated: v.optional(v.array(v.union(v.literal('src'), v.literal('en')))), // tracks whose text we generated
		search: v.string() // title, titleSrc, year, edition and aliases, for the search index
	})
		.index('by_no', ['no'])
		.searchIndex('search', { searchField: 'search', filterFields: ['lang'] }),

	// Video files known to match an entry, keyed by the sampled fingerprint (lib/fingerprint.ts).
	files: defineTable({ fp: v.string(), size: v.number(), entryId: v.id('entries') }).index('by_fp', ['fp']),

	// Making a new entry. The browser extracts and uploads the audio and subtitles, the pipeline on
	// Modal does the rest and reports progress to the /pipeline HTTP endpoint.
	jobs: defineTable({
		fp: v.string(),
		size: v.number(),
		fileName: v.string(),
		lang,
		title: v.string(),
		year: v.optional(v.number()),
		minutes: v.number(),
		status: v.union(
			v.literal('uploading'),
			v.literal('queued'),
			v.literal('running'),
			v.literal('done'),
			v.literal('failed')
		),
		stages: v.array(stage),
		inputs: v.array(v.object({ role: v.string(), key: v.string() })), // R2 keys: audio, src_subs, en_subs
		// Tracks whose text we generated (a Whisper transcript, a translation).
		generated: v.optional(v.array(v.union(v.literal('src'), v.literal('en')))),
		// Unsealed results of a job with generated text from before sealing (timings, src_srt): the job page seals
		// them into an entry once the viewer opens the video (jobs.archive).
		outputs: v.optional(v.array(v.object({ role: v.string(), key: v.string() }))),
		entryId: v.optional(v.id('entries')),
		error: v.optional(v.string()),
		startedAt: v.optional(v.number()),
		finishedAt: v.optional(v.number())
	}).index('by_fp', ['fp']),

	// The key a running job's learnsub gets sealed with, from the viewer's browser. Deleted when the job ends.
	jobKeys: defineTable({ jobId: v.id('jobs'), key: v.string() }).index('by_job', ['jobId']),

	jobLog: defineTable({
		jobId: v.id('jobs'),
		t: v.number(), // seconds since the job started
		stage: v.string(),
		text: v.string(),
		kind: v.union(v.literal(''), v.literal('ok'), v.literal('warn'))
	}).index('by_job', ['jobId']),

	// Money spent on the viewer's behalf, as the pipeline reports it.
	spend: defineTable({
		jobId: v.optional(v.id('jobs')),
		kind: v.string(), // transcribe | translate | align | influence
		usd: v.number(),
		generated: v.boolean() // spent generating text that can't be archived
	}),

	// Switches set from /console. One row; missing means the defaults (open, notify on use).
	settings: defineTable({
		lockAll: v.boolean(), // no new jobs at all
		lockTranscribe: v.boolean(), // no jobs that need Whisper (no spoken-language subtitles)
		notifyOnUse: v.boolean(), // a push whenever anyone starts a job
		milestoneAt: v.array(v.object({ usd: v.number(), at: v.number() })) // last push per hourly-spend milestone
	}),

	// Browsers that get the console's push notifications (Web Push subscriptions).
	pushSubs: defineTable({ endpoint: v.string(), p256dh: v.string(), auth: v.string() }).index('by_endpoint', ['endpoint']),

	counters: defineTable({ name: v.string(), value: v.number() }).index('by_name', ['name'])
});
