import { defineSchema, defineTable } from 'convex/server';
import { authTables } from '@convex-dev/auth/server';
import { v } from 'convex/values';
import { privateMediaFields } from './compatibilityModel';
import { metadataValue, mediaValue, named } from './metadataModel';
import { SPOKEN } from '../src/lib/languages';

// The spoken languages the pipeline supports (SPOKEN in src/lib/languages.ts).
const [spoken0, spoken1, ...spokenRest] = SPOKEN.map((code) => v.literal(code));
export const lang = v.union(spoken0, spoken1, ...spokenRest);
// Economy round 2 (economy.ts): what a job is estimated on, and the estimator, as estimator.ts's Q and Estimator.
const perKind = v.object({ transcribe: v.optional(v.number()), gloss: v.optional(v.number()), align: v.optional(v.number()),
	readings: v.optional(v.number()), influence: v.optional(v.number()) });
export const qValue = v.object({ minutes: v.number(), transcriber: v.optional(v.string()), srcChars: v.number(), srcGuessed: v.boolean(),
	trChars: v.number(), align: v.boolean(), aids: v.boolean(), translations: v.number(), noGloss: v.optional(v.boolean()) });
export const estimatorValue = v.object({ rates: v.record(v.string(), v.number()), low: v.number(), high: v.number(), cpm: v.number(),
	n: v.number(), r2: perKind, fittedAt: v.number() });
export const workKind = v.union(v.literal('movie'), v.literal('other'), v.literal('series'), v.literal('episode'));
export const workFields = {
	kind: workKind, title: v.string(),
	wikidataId: v.optional(v.string()), metadata: v.optional(metadataValue),
	// Legacy provider fields remain readable during the transition to local identities.
	provider: v.optional(v.literal('tmdb')), providerId: v.optional(v.number()),
	titleSrc: v.optional(v.string()), aliases: v.optional(v.array(v.string())),
	year: v.optional(v.number()), overview: v.optional(v.string()), posterPath: v.optional(v.string()),
	genres: v.optional(v.array(v.string())), countries: v.optional(v.array(v.string())),
	seriesId: v.optional(v.id('works')), seasonNumber: v.optional(v.number()), episodeNumber: v.optional(v.number()),
	updatedAt: v.number(), search: v.string()
};

// A video's streams as the browser read them when a job was made, and which subtitles it used: for problem reports.
const subSource = v.union(v.object({ track: v.number() }), v.object({ file: v.string() }), v.null());
export const streamsValue = v.object({
	type: v.string(), // the file's MIME type
	seconds: v.optional(v.number()),
	audio: v.array(v.object({ number: v.number(), codec: v.string(), language: v.string(), channels: v.number() })),
	subtitles: v.array(v.object({ number: v.number(), codec: v.string(), language: v.string(), name: v.string(), default: v.boolean(), forced: v.boolean() })),
	subtitlesProbed: v.boolean(), // false: the browser doesn't list this container's subtitle tracks, so `subtitles` says nothing
	spoken: subSource, translation: subSource
});
/** What a job makes: a new entry, a new source in an entry's family, or a gloss or uploaded subtitles added to a source. */
export const jobKind = v.union(v.literal('entry'), v.literal('source'), v.literal('gloss'), v.literal('subtitles'));
// How well a source's supplied subtitles fit the audio: `fit`, the share of their lines near where their speech was
// found, and `confidence`, the mean score of their recognised words (learnsubs/job.py alignment_check).
export const sourceCheck = v.object({ fit: v.number(), confidence: v.number() });
export const reportCategory = v.union(v.literal('job'), v.literal('match'), v.literal('tracks'), v.literal('playback'), v.literal('together'), v.literal('other'));

export const stage = v.object({
	id: v.string(), // extract | transcribe | align | gloss | pair | influence
	name: v.string(),
	where: v.union(v.literal('browser'), v.literal('archive')),
	done: v.number(),
	total: v.number(),
	unit: v.string(),
	state: v.union(v.literal('todo'), v.literal('active'), v.literal('done')),
	// When it first became active and when it was done (ms, as Convex received the report): jobs.report.
	startedAt: v.optional(v.number()),
	finishedAt: v.optional(v.number())
});

export default defineSchema({
	// Accounts (Convex Auth, convex/auth.ts). Pre-economic: rows may be wiped between rounds (CLAUDE.md). Money is
	// integer µUSD ($1 = 1,000,000). A local identity has no row (convex/people.ts).
	...authTables,
	users: defineTable({
		name: v.optional(v.string()), image: v.optional(v.string()), email: v.optional(v.string()), emailVerificationTime: v.optional(v.number()),
		phone: v.optional(v.string()), phoneVerificationTime: v.optional(v.number()), isAnonymous: v.optional(v.boolean()),
		// How they look in cowatch sessions, as they set it: `name` (above) and their mark (cowatchRules.ts): its hue,
		// where its coloured part points, and its shade's strength and hue shift. Unset ones are made up in the browser, from
		// their id (src/lib/cowatch/look.ts). `info`: their bio, shown to whoever clicks their name or mark (cleanInfo).
		hue: v.optional(v.number()), angle: v.optional(v.number()), sat: v.optional(v.number()), shift: v.optional(v.number()), info: v.optional(v.string()),
		balance: v.optional(v.number()), // the sum of their ledger deltas; missing is 0
		// Kept by economy.ts admit and settle, so deciding who pays reads no jobs: their signed-in free generations that
		// didn't fail, and the estimate highs of their paid ones still running. Missing is 0.
		freeUsed: v.optional(v.number()),
		held: v.optional(v.number()),
		// They let their free generations come from the free pools while their credit (or a supporter's) could pay;
		// missing, it pays first, keeping those for people who can't (economy.ts decide).
		spendFree: v.optional(v.boolean()),
		// Card payments (stripe.ts): their Stripe customer and the card saved on it, and what they came to, fee included,
		// in `month` ('YYYY-MM', UTC). autoTopUp and topUpLimit are from when a job they couldn't cover topped up by
		// itself, up to a monthly limit: no longer read, and kept as they were.
		customer: v.optional(v.string()),
		card: v.optional(v.object({ id: v.string(), last4: v.string() })),
		autoTopUp: v.optional(v.boolean()),
		topUpLimit: v.optional(v.union(v.number(), v.null())),
		cardMonth: v.optional(v.object({ month: v.string(), paid: v.number() })),
		// The TURN relay they bring to cowatch sessions they control (relays.ts); its password never goes back to a page.
		relay: v.optional(v.object({ urls: v.array(v.string()), username: v.string(), credential: v.string() })),
		cowatchEveryone: v.optional(v.boolean()), // the cowatch sessions they start let everyone control playback
		credit: v.optional(v.boolean()) // the jobs they make are credited to them, by name and mark, where their layers are listed (credits.ts); missing is yes
	}).index('email', ['email']).index('phone', ['phone']),
	// Every movement of value to or from a user. `key` says what caused it, so posting the same thing twice is a no-op.
	// A gift's line has the other account's email (economy.ts gift); a card payment's key is its PaymentIntent (stripe.ts).
	ledger: defineTable({ userId: v.id('users'), delta: v.number(), kind: v.union(v.literal('grant'), v.literal('job'), v.literal('gift'), v.literal('card')), key: v.string(),
		jobId: v.optional(v.id('jobs')), email: v.optional(v.string()) })
		.index('by_key', ['key']).index('by_user', ['userId']),
	// An account paying for another's generations (supports.ts), up to `limit` a calendar month (UTC). The supported
	// account is its email, which may not have signed up yet. `spent` is what was charged in `month` ('YYYY-MM'), `held`
	// the estimate highs of its generations still running.
	supports: defineTable({ supporterId: v.id('users'), email: v.string(), limit: v.number(), month: v.string(), spent: v.number(), held: v.number() })
		.index('by_supporter', ['supporterId']).index('by_email', ['email']),
	// Sign-in links asked for in the last day (signins.ts): the permit sendLink takes, the IP (or IPv6 /64) it counts
	// against when the address isn't known to be a person's, and the hash of the asking browser's secret, which the code
	// handed over to it is left beside.
	emailSignins: defineTable({
		email: v.string(), ip: v.optional(v.string()), locale: v.string(), taken: v.optional(v.boolean()),
		wait: v.optional(v.string()), handedOver: v.optional(v.boolean()), code: v.optional(v.string()),
		handoverOf: v.optional(v.id('emailSignins')) // a permit handOver made: its code goes to that request's browser
	}).index('by_ip', ['ip']).index('by_email', ['email']).index('by_wait', ['wait']),

	works: defineTable(workFields)
		.index('by_wikidata', ['wikidataId'])
		.index('by_series', ['seriesId']),
	// The library listing, kept in step with entries and works by syncGroup (library.ts): one row per film, series or
	// other video with learnsubs (`key` its work), or per unidentified entry (`key` the entry). `search` is folded
	// (searchableTitle); `sort` is verified first, then the folded title and key, unique, so pages continue after it.
	libraryItems: defineTable({ key: v.string(), workId: v.optional(v.id('works')), kind: v.union(workKind, v.literal('unresolved')),
		title: v.string(), sort: v.string(), href: v.string(), languages: v.array(v.string()), genres: v.array(v.string()),
		entryCount: v.number(), search: v.string(),
		// For each spoken language, how many of this row's films or episodes have it and how many have each translation.
		pairs: v.optional(v.array(v.object({ spoken: v.string(), works: v.number(),
			translations: v.array(v.object({ language: v.string(), subtitles: v.number(), gloss: v.number(), any: v.number() })) }))) })
		.index('by_key', ['key']).index('by_sort', ['sort']).index('by_kind_sort', ['kind', 'sort'])
		.searchIndex('search', { searchField: 'search', filterFields: ['kind'] }),
	// How many libraryItems have each kind, language and genre, for the listing's filters.
	libraryFacets: defineTable({ facet: v.union(v.literal('kind'), v.literal('lang'), v.literal('genre')), value: v.string(), count: v.number(),
		genre: v.optional(named) }).index('by_facet', ['facet', 'value']),
	// The works a lookup found, as its candidates name them (metadata.ts complete, which refreshes data.fetchedAt each
	// time one is found again). A picked one is copied into its work; the rest are swept once no lookup can offer them.
	metadataEntities: defineTable({ qid: v.string(), data: metadataValue }).index('by_qid', ['qid']).index('by_fetched', ['data.fetchedAt']),
	// One cached Wikidata request (metadataBroker.ts). Kept small: queue and status checks read whole rows, so the
	// response lives in metadataPayloads (`payloadId`, set once done) and is read only by the lookup that needs it.
	metadataRequests: defineTable({ key: v.string(), params: v.record(v.string(), v.string()), ttl: v.number(),
		status: v.union(v.literal('pending'), v.literal('running'), v.literal('done'), v.literal('failed')),
		attempts: v.number(), expiresAt: v.number(), payloadId: v.optional(v.id('metadataPayloads')), error: v.optional(v.string())
	}).index('by_key', ['key']).index('by_status', ['status']).index('by_expiry', ['expiresAt']),
	// A done request's (compacted) Wikidata response, deleted with its request.
	metadataPayloads: defineTable({ data: v.any() }),
	metadataBroker: defineTable({ nextAt: v.number(), leaseUntil: v.number(), token: v.number(), active: v.optional(v.id('metadataRequests')) }),
	metadataLookups: defineTable({ key: v.string(), title: v.string(), languages: v.array(v.string()), searchMode: v.optional(v.literal('labels')),
		status: v.union(v.literal('pending'), v.literal('done'), v.literal('failed')),
		candidates: v.array(v.string()), error: v.optional(v.string()), expiresAt: v.number()
	}).index('by_key', ['key']).index('by_status', ['status']).index('by_expiry', ['expiresAt']),
	// One learnsub: one edition of a film. Its words, timings and text are in its layers (`sources`, `translations`, below).
	entries: defineTable({
		media: v.optional(mediaValue),
		workId: v.optional(v.id('works')),
		no: v.number(), // the public entry number, "0417"
		title: v.string(),
		titleSrc: v.optional(v.string()), // the title in the spoken language
		year: v.optional(v.number()),
		lang,
		minutes: v.number(),
		audioTrack: v.optional(v.number()) // selected track number in the original video
	})
		.index('by_no', ['no'])
		.index('by_work', ['workId']),

	// An entry's immutable layers, each its own R2 object, sealed with the entry's key. `_creationTime` is when it was
	// generated; `engine` names what made each stage, and `commit` the deployed pipeline's commit ("-dirty" after it when
	// the deploy shipped changes not in it; none on layers from before it was recorded); `jobId` ties a charge to it. No
	// public query returns `object`, `engine`, `commit` or `jobId`, but entries.layerUrls signs `object`.
	// A source: the spoken-language text and word timings. `words` counts them. `check`: how well supplied subtitles fit
	// the audio, where there were enough lines to judge; none on a transcript or on sources from before it was recorded.
	// No public query returns it.
	sources: defineTable({ entryId: v.id('entries'), kind: v.union(v.literal('transcript'), v.literal('subtitles')), object: v.string(),
		engine: v.record(v.string(), v.string()), commit: v.optional(v.string()), check: v.optional(sourceCheck), anchorOffsetSeconds: v.number(), cues: v.number(),
		words: v.number(), jobId: v.optional(v.id('jobs')) })
		.index('by_entry', ['entryId']),
	// A translation of one source, built on its words. `current`: the one shown for its kind, language and region
	// (languages.ts sameTranslation).
	translations: defineTable({ sourceId: v.id('sources'), entryId: v.id('entries'), kind: v.union(v.literal('gloss'), v.literal('subtitles')), language: v.string(),
		// A gloss in a region's words, beside the one without (languages.json `regions`: zh's TW). None on every other row.
		region: v.optional(v.string()),
		object: v.string(), engine: v.record(v.string(), v.string()), commit: v.optional(v.string()), cues: v.number(), units: v.number(), current: v.boolean(), jobId: v.optional(v.id('jobs')) })
		.index('by_source', ['sourceId']).index('by_entry', ['entryId']),

	entryKeys: defineTable({ entryId: v.id('entries'), wrappedKey: v.string(), context: v.string() }).index('by_entry', ['entryId']),
	jobProtectedKeys: defineTable({ jobId: v.id('jobs'), wrappedKey: v.string(), context: v.string() }).index('by_job', ['jobId']),
	// A pause on starting jobs, taken by hand for a release that needs one (scripts/library-release.ts).
	releaseLocks: defineTable({ owner: v.string(), version: v.number() }),

	// Video files known to match an entry, keyed by the sampled fingerprint (lib/fingerprint.ts). A compatible copy's
	// row (`wrappedKey`) belongs to the file key it was assessed with: `keyId` (key-envelope.ts) tells whose it is, so
	// naming someone else's fingerprint can't take over their row. Rows from before keyId have none.
	files: defineTable({ fp: v.string(), size: v.number(), entryId: v.id('entries'),
		audioTrack: v.optional(v.number()), subtitleOffsetSeconds: v.optional(v.number()), wrappedKey: v.optional(v.string()), keyId: v.optional(v.string()) })
		.index('by_fp', ['fp']).index('by_entry', ['entryId']).index('by_fp_entry', ['fp', 'entryId']),
	// Private: no public query returns reference hashes or server-protected key material.
	jobMedia: defineTable({ jobId: v.id('jobs'), ...privateMediaFields }).index('by_job', ['jobId']),
	entryMedia: defineTable({ entryId: v.id('entries'), ...privateMediaFields }).index('by_entry', ['entryId']),

	// Making a new entry. The browser extracts and uploads the audio and subtitles, the pipeline on
	// Modal does the rest and reports progress to the /pipeline HTTP endpoint.
	jobs: defineTable({
		media: v.optional(mediaValue),
		formatVersion: v.optional(v.number()),
		// Set when the job is made (economy.ts kindOf). Jobs from before it have none.
		kind: v.optional(jobKind),
		// Never written now.
		generateGloss: v.optional(v.boolean()),
		workId: v.optional(v.id('works')),
		fp: v.string(),
		size: v.number(),
		audioTrack: v.optional(v.number()), // selected track number in the original video
		lang,
		target: v.optional(v.string()), // the viewer's native language, which the gloss is written in (v3; before, English)
		// A new job that makes no gloss (jobs.create): its source, and the subtitles supplied, if any. It has no `target`.
		gloss: v.optional(v.literal(false)),
		// The region whose words the job's gloss is in (jobs.create, jobs.addTranslation; zh's TW), beside `target`. None
		// on a job adding subtitles, or one glossing in the language's own words.
		targetRegion: v.optional(v.string()),
		trLanguage: v.optional(v.string()), // the language of the translation subtitles they supplied (tr_subs)
		// The source a job of kind gloss or subtitles adds its translation in `target` to (jobs.addTranslation); `entryId`
		// is the source's entry from the start.
		sourceId: v.optional(v.id('sources')),
		// What such a job kept before sources, on jobs from then: never written now.
		baseEntry: v.optional(v.id('entries')),
		baseKey: v.optional(v.string()),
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
		inputs: v.array(v.object({ role: v.string(), key: v.string() })), // R2 keys: audio, src_subs, tr_subs, signs
		streams: v.optional(streamsValue), // for problem reports; never shown by jobs.get
		retained: v.optional(v.array(v.string())), // R2 keys of a failed job's subtitle uploads, kept for reports (RETAIN_FAILED)
		// Tracks whose text we generated (a machine transcript, a translation). `en`: on jobs from before glosses had a
		// language, never written now.
		generated: v.optional(v.array(v.union(v.literal('src'), v.literal('en'), v.literal('gloss')))),
		// What it publishes to: from the start for a job of any kind but entry, whose entry is made when its source arrives.
		entryId: v.optional(v.id('entries')),
		// Set only on a job of kind source: its member's offset, kept on the source (sources.anchorOffsetSeconds).
		anchorOffsetSeconds: v.optional(v.number()),
		// A failure's English detail, for problem reports and the console, and, when its page can say why in the viewer's
		// language, its code (job-labels.ts FAILURES).
		error: v.optional(v.string()),
		errorCode: v.optional(v.string()),
		// The translation the pipeline last went on without (jobs.ts report), as a failure is kept: its English detail, and
		// its code when the job's page can say why.
		skipped: v.optional(v.object({ kind: v.union(v.literal('subtitles'), v.literal('gloss')), error: v.string(), code: v.optional(v.string()) })),
		startedAt: v.optional(v.number()),
		finishedAt: v.optional(v.number()),
		// Whether the pipeline acknowledged the job: 'uncertain' when its answer was an error or never came (it may run anyway).
		dispatch: v.optional(v.union(v.literal('sent'), v.literal('uncertain'))),
		// Code points of the subtitles the browser uploaded, per side: the pipeline fails the job if its count runs over.
		srcChars: v.optional(v.number()),
		trChars: v.optional(v.number()),
		// Economy (economy.ts admit and settle), in µUSD. Paid iff `margin` is set: jobs from before have neither it nor `free`.
		userId: v.optional(v.id('users')), // who started it, when signed in
		// Its layers are credited to userId where they're listed (credits.ts): set from users.credit when it's made, and by
		// them after. Missing isn't (jobs from before credits were credited by credits:creditAll).
		credit: v.optional(v.boolean()),
		payer: v.optional(v.id('users')), supportId: v.optional(v.id('supports')), // who pays for it, when someone supports userId
		free: v.optional(v.union(v.literal('daily'), v.literal('anon'), v.literal('account'))), // the pool that paid for it
		q: v.optional(qValue), // what it was estimated on
		estimate: v.optional(v.object({ low: v.number(), high: v.number() })), // as shown, margin included
		margin: v.optional(v.number()),
		costs: v.optional(perKind), // spend by kind, summed when it ends
		cost: v.optional(v.number()),
		charged: v.optional(v.number()),
		// Running totals of its spend rows, in dollars, all of them and those spent generating text (spend.ts recordSpend);
		// missing is 0.
		spentUsd: v.optional(v.number()),
		spentGenerated: v.optional(v.number())
	})
		.index('by_status', ['status'])
		.index('by_entry', ['entryId'])
		.index('by_source', ['sourceId'])
		.index('by_user', ['userId']),

	// The pipeline invocation reporting a job (random per run) and its last batch applied: retried batches repeat a seq.
	// Not on the job, so a batch of only log lines doesn't change what the job's page and the economy queries read.
	// Deleted with the job's log.
	jobRuns: defineTable({ jobId: v.id('jobs'), run: v.string(), seq: v.number() }).index('by_job', ['jobId']),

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
		kind: v.string(), // transcribe | gloss | align | readings | influence
		usd: v.number(),
		generated: v.boolean() // spent generating text
	}).index('by_job', ['jobId']),
	// Spend per minute (`minute`: ms since 1970 / 60,000), for the spend cap and alerts (settings.ts checkSpend), which
	// add up the last hour of these rather than every spend row in it. Minutes past the hour are deleted.
	spendMinutes: defineTable({ minute: v.number(), usd: v.number() }).index('by_minute', ['minute']),
	// Spend per UTC day (`day`: ms since 1970 / 86,400,000, of the rows' _creationTime) and kind, kept as spend is recorded
	// (spend.ts recordSpend) so the console reads these rather than the rows: dollars, of them those spent generating
	// text, and the number of rows. spend:rebuild sets them from the rows.
	spendDays: defineTable({ day: v.number(), kind: v.string(), usd: v.number(), generated: v.number(), n: v.number() })
		.index('by_day', ['day', 'kind']),
	// A local debugging run's allowance to spend through the relay (debug.ts): `usd` spent of `capUsd`, until `expires`.
	// locked: the relay saw an answer without its cost, so the grant makes no more calls (debug.spend).
	debugGrants: defineTable({ capUsd: v.number(), usd: v.number(), expires: v.number(), locked: v.optional(v.boolean()) }),

	// Switches set from /console. One row; missing means the defaults (open, notify on use).
	settings: defineTable({
		lockAll: v.boolean(), // no new jobs at all
		lockTranscribe: v.boolean(), // no jobs that need transcription (no spoken-language subtitles)
		notifyOnUse: v.boolean(), // a push whenever anyone starts a job
		notifyOnReport: v.optional(v.boolean()), // a push for each problem report; missing is on
		spendCapUsd: v.optional(v.number()), // lockAll switches itself on when spend over the last hour reaches this; unset, settings.ts DEFAULT_SPEND_CAP_USD
		milestoneAt: v.array(v.object({ usd: v.number(), at: v.number() })), // last push per hourly-spend milestone
		// Economy knobs (economyKnobs has the defaults): how many free generations anyone gets a day, how many an account
		// gets, and the margin on paid ones.
		dailyAllowance: v.optional(v.number()),
		freeDailyDay: v.optional(v.string()), // the New Zealand date the daily allowance was last restored (settings.ts resetDaily)
		freePerAccount: v.optional(v.number()),
		margin: v.optional(v.number()),
		estimator: v.optional(estimatorValue) // the latest fit (estimator.ts)
	}),

	// Browsers that get the console's push notifications (Web Push subscriptions).
	pushSubs: defineTable({ endpoint: v.string(), p256dh: v.string(), auth: v.string() }).index('by_endpoint', ['endpoint']),

	// Cowatching (src/lib/cowatch/): a session where people watch a film together. Everything they share goes between
	// their browsers (room/links.ts); Convex keeps only what it takes to get connected (each browser's row, the door list,
	// and signals for links the room's links can't carry) and what outlives a session: whom its starter trusted.
	cowatchRooms: defineTable({
		token: v.string(), // the unguessable part of the session's URL
		starter: v.optional(v.string()), // who started it (a person, people.ts), if known: whom they gave control before gets it here
		used: v.number() // when someone last came or went (or it was made): a session idle for KEEP_MS is deleted
	}).index('by_token', ['token']).index('by_used', ['used']).index('by_starter', ['starter']),

	// A browser in a session. Rows outlive their tab, so someone who reloads comes back as the same person.
	cowatchPeers: defineTable({
		room: v.id('cowatchRooms'),
		key: v.string(), // the peer's public key (room/wire.ts): who it is to the others
		secret: v.string(),
		relay: v.optional(v.id('users')), // brings this account's relay (users.relay); never shown to the room
		user: v.optional(v.string()), // who they are (a person, people.ts), when they last joined, if known; never shown to the room
		started: v.optional(v.boolean()), // this row made the room: a controller even if nobody knows who they are (`user`)
		seen: v.number(), // when it came, or last refreshed its place on the door list; 0 once it leaves
		joined: v.number() // when its page joined or rejoined: a page before a reload can't say it left (leaveBeacon)
	}).index('by_user', ['user']).index('by_room_key', ['room', 'key']).index('by_room_seen', ['room', 'seen']),

	// Someone a session's starter gave control to and hasn't taken it back from: they have it in the starter's sessions.
	// Each is a person (people.ts): an account, or a local identity (merging one into an account rewrites it).
	cowatchTrusted: defineTable({ by: v.string(), of: v.string() }).index('by_pair', ['by', 'of']).index('by_of', ['of']),

	// WebRTC offers and answers, each a record signed by its sender (`from`, its key): deleted a minute after it came
	// (cowatch.ts expireSignal), never on the recipient's word, or when the recipient leaves.
	cowatchSignals: defineTable({ to: v.id('cowatchPeers'), from: v.string(), data: v.string() }).index('by_to', ['to', 'from']),

	// Problem reports from the site (reports.ts), read in /console. The heavy parts are in reportDetails, so listing and
	// rate-limiting read only these. `client` is a random id the browser keeps; `files` are in R2 under reports/<id>/.
	reports: defineTable({
		category: reportCategory,
		message: v.string(),
		contact: v.optional(v.string()),
		userId: v.optional(v.id('users')),
		client: v.string(),
		page: v.string(), // path and safe query parameters (src/lib/report/redact.ts safePage)
		about: v.optional(v.string()), // the button it came from: error, wrongMatch, tracks, sync
		jobId: v.optional(v.id('jobs')),
		entryNo: v.optional(v.number()),
		files: v.array(v.object({ name: v.string(), key: v.string(), size: v.number(),
			source: v.union(v.literal('user'), v.literal('client'), v.literal('job')), truncated: v.boolean() })),
		filesSkipped: v.optional(v.boolean()), // the storage budget was spent
		resolvedAt: v.optional(v.number()) // missing: open
	}).index('by_client', ['client']).index('by_user', ['userId']).index('by_resolved', ['resolvedAt']).index('by_job', ['jobId']),
	reportDetails: defineTable({
		reportId: v.id('reports'),
		context: v.string(), // JSON the browser collected (src/lib/report/context.svelte.ts)
		job: v.optional(v.any()) // the job and its log, as they were when reported
	}).index('by_report', ['reportId']),

	counters: defineTable({ name: v.string(), value: v.number() }).index('by_name', ['name'])
});
