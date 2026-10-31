import { defineSchema, defineTable } from 'convex/server';
import { authTables } from '@convex-dev/auth/server';
import { v } from 'convex/values';
import { privateMediaFields } from './compatibilityModel';
import { metadataValue, mediaValue, named } from './metadataModel';
import { SPOKEN } from '../src/lib/languages';

// The spoken languages the pipeline supports (SPOKEN in src/lib/languages.ts).
const [spoken0, spoken1, ...spokenRest] = SPOKEN.map((code) => v.literal(code));
export const lang = v.union(spoken0, spoken1, ...spokenRest);
export const translationSummary = v.object({ kind: v.union(v.literal('subtitles'), v.literal('gloss')), language: v.string(), cues: v.number() });
// Economy round 2 (economy.ts): what a job is estimated on, and the estimator, as estimator.ts's Q and Estimator.
const perKind = v.object({ transcribe: v.optional(v.number()), gloss: v.optional(v.number()), align: v.optional(v.number()),
	readings: v.optional(v.number()), influence: v.optional(v.number()) });
export const qValue = v.object({ minutes: v.number(), transcriber: v.optional(v.string()), srcChars: v.number(), srcGuessed: v.boolean(),
	trChars: v.number(), mms: v.boolean(), aids: v.boolean(), translations: v.number() });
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
export const reportCategory = v.union(v.literal('job'), v.literal('match'), v.literal('tracks'), v.literal('playback'), v.literal('together'), v.literal('other'));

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
	// Accounts (Convex Auth, convex/auth.ts). Pre-economic: rows may be wiped between rounds (CLAUDE.md). Money is
	// integer µUSD ($1 = 1,000,000). A local identity has no row (convex/people.ts).
	...authTables,
	users: defineTable({
		name: v.optional(v.string()), image: v.optional(v.string()), email: v.optional(v.string()), emailVerificationTime: v.optional(v.number()),
		phone: v.optional(v.string()), phoneVerificationTime: v.optional(v.number()), isAnonymous: v.optional(v.boolean()),
		// How they look in cowatch sessions, as they set it: `name` (above), a hue, and where their disc's coloured half
		// points. Unset ones are made up in the browser, from their id (src/lib/cowatch/look.ts).
		hue: v.optional(v.number()), angle: v.optional(v.number()),
		balance: v.optional(v.number()), // the sum of their ledger deltas; missing is 0
		// Kept by economy.ts admit and settle, so deciding who pays reads no jobs: their signed-in free generations that
		// didn't fail, and the estimate highs of their paid ones still running. Missing is 0.
		freeUsed: v.optional(v.number()),
		held: v.optional(v.number()),
		// The TURN relay they bring to cowatch sessions they control (relays.ts); its password never goes back to a page.
		relay: v.optional(v.object({ urls: v.array(v.string()), username: v.string(), credential: v.string() })),
		cowatchEveryone: v.optional(v.boolean()) // the cowatch sessions they start let everyone control playback
	}).index('email', ['email']).index('phone', ['phone']),
	// Every movement of value to or from a user. `key` says what caused it, so posting the same thing twice is a no-op.
	ledger: defineTable({ userId: v.id('users'), delta: v.number(), kind: v.union(v.literal('grant'), v.literal('job')), key: v.string(), jobId: v.optional(v.id('jobs')) })
		.index('by_key', ['key']).index('by_user', ['userId']),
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
		entryCount: v.number(), search: v.string() })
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
	// `data` is where responses were kept before 2026-10-24: never written or read now. Drop it once cleanup.ts has run.
	metadataRequests: defineTable({ key: v.string(), params: v.record(v.string(), v.string()), ttl: v.number(),
		status: v.union(v.literal('pending'), v.literal('running'), v.literal('done'), v.literal('failed')),
		attempts: v.number(), expiresAt: v.number(), payloadId: v.optional(v.id('metadataPayloads')), error: v.optional(v.string()),
		data: v.optional(v.any())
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
		edition: v.string(),
		minutes: v.number(),
		audioTrack: v.optional(v.number()), // selected track number in the original video
		// The old layout: counts and a single file, now in `sources` and `translations`. Never written or read now. Drop once
		// cleanup.ts has run.
		srcCues: v.optional(v.number()),
		enCues: v.optional(v.number()),
		translations: v.optional(v.array(translationSummary)),
		words: v.optional(v.number()),
		units: v.optional(v.number()),
		formatVersion: v.optional(v.number()),
		timingsKey: v.optional(v.string()),
		sealed: v.optional(v.boolean()),
		generated: v.optional(v.array(v.union(v.literal('src'), v.literal('en'), v.literal('gloss')))),
		search: v.optional(v.string()) // never written now (it fed an unused search index): drop once cleanup.ts has run
	})
		.index('by_no', ['no'])
		.index('by_work', ['workId']),

	// An entry's immutable layers, each its own R2 object, sealed with the entry's key. `_creationTime` is when it was
	// generated; `engine` names what made each stage; `jobId` ties a charge to it. No public query returns `object`,
	// `engine` or `jobId`, but entries.layerUrls signs `object`. `by_object` is cleanup.ts's check that an old object is free:
	// drop it once cleanup.ts has run.
	// A source: the spoken-language text and word timings. `words` counts them.
	sources: defineTable({ entryId: v.id('entries'), kind: v.union(v.literal('transcript'), v.literal('subtitles')), object: v.string(),
		engine: v.record(v.string(), v.string()), anchorOffsetSeconds: v.number(), cues: v.number(), words: v.number(), jobId: v.optional(v.id('jobs')) })
		.index('by_entry', ['entryId']).index('by_object', ['object']),
	// A translation of one source, built on its words. `current`: the one shown for its language and kind.
	translations: defineTable({ sourceId: v.id('sources'), entryId: v.id('entries'), kind: v.union(v.literal('gloss'), v.literal('subtitles')), language: v.string(), object: v.string(),
		engine: v.record(v.string(), v.string()), cues: v.number(), units: v.number(), current: v.boolean(), jobId: v.optional(v.id('jobs')) })
		.index('by_source', ['sourceId']).index('by_entry', ['entryId']).index('by_object', ['object']),

	// The old layout's other versions of an entry's file, and migrations that never finished. Drop once cleanup.ts has run.
	entryRevisions: defineTable({ entryId: v.id('entries'), version: v.number(), timingsKey: v.string(), sealed: v.boolean(), sha256: v.optional(v.string()) }).index('by_entry_version', ['entryId', 'version']),
	upgradeAttempts: defineTable({ entryId: v.id('entries'), version: v.number(), sourceKey: v.string(), sourceVersion: v.number(), outputKey: v.string(), objects: v.optional(v.array(v.string())) }).index('by_output', ['outputKey']).index('by_entry_version', ['entryId', 'version']),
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
		generateGloss: v.optional(v.boolean()),
		workId: v.optional(v.id('works')),
		fp: v.string(),
		size: v.number(),
		fileName: v.string(),
		audioTrack: v.optional(v.number()), // selected track number in the original video
		lang,
		target: v.optional(v.string()), // the viewer's native language, which the gloss is written in (v3; before, English)
		trLanguage: v.optional(v.string()), // the language of the translation subtitles they supplied (tr_subs)
		// A job that adds a gloss in `target` to a source (jobs.addTranslation); `entryId` is the source's entry from the start.
		sourceId: v.optional(v.id('sources')),
		// What such a job kept before sources, on jobs from then: never written now. `baseEntry` still marks them as additions.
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
		inputs: v.array(v.object({ role: v.string(), key: v.string() })), // R2 keys: audio, src_subs, tr_subs
		streams: v.optional(streamsValue), // for problem reports; never shown by jobs.get
		retained: v.optional(v.array(v.string())), // R2 keys of a failed job's subtitle uploads, kept for reports (RETAIN_FAILED)
		// Tracks whose text we generated (a machine transcript, a translation).
		generated: v.optional(v.array(v.union(v.literal('src'), v.literal('en'), v.literal('gloss')))),
		// Unsealed results of a job from before sealing: never written or read now. Drop once cleanup.ts has run.
		outputs: v.optional(v.array(v.object({ role: v.string(), key: v.string() }))),
		entryId: v.optional(v.id('entries')),
		error: v.optional(v.string()),
		startedAt: v.optional(v.number()),
		finishedAt: v.optional(v.number()),
		// Whether the pipeline acknowledged the job: 'uncertain' when its answer was an error or never came (it may run anyway).
		dispatch: v.optional(v.union(v.literal('sent'), v.literal('uncertain'))),
		// Where jobs kept jobRuns' run and seq before 2026-10-25: never written now. Drop once cleanup.ts has run.
		run: v.optional(v.string()),
		seq: v.optional(v.number()),
		// Code points of the subtitles the browser uploaded, per side: the pipeline fails the job if its count runs over.
		srcChars: v.optional(v.number()),
		trChars: v.optional(v.number()),
		// Economy (economy.ts admit and settle), in µUSD. Paid iff `margin` is set: jobs from before have neither it nor `free`.
		userId: v.optional(v.id('users')), // who started it, when signed in
		free: v.optional(v.union(v.literal('anon'), v.literal('account'))), // the pool that paid for it
		q: v.optional(qValue), // what it was estimated on
		estimate: v.optional(v.object({ low: v.number(), high: v.number() })), // as shown, margin included
		margin: v.optional(v.number()),
		costs: v.optional(perKind), // spend by kind, summed when it ends
		cost: v.optional(v.number()),
		charged: v.optional(v.number())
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
		generated: v.boolean() // spent generating text that can't be archived
	}).index('by_job', ['jobId']),
	// Spend per minute (`minute`: ms since 1970 / 60,000), for the spend cap and alerts (settings.ts checkSpend), which
	// add up the last hour of these rather than every spend row in it. Minutes past the hour are deleted.
	spendMinutes: defineTable({ minute: v.number(), usd: v.number() }).index('by_minute', ['minute']),

	// Switches set from /console. One row; missing means the defaults (open, notify on use).
	settings: defineTable({
		minimumClientVersion: v.optional(v.number()), // a floor a release used to raise: never written or read now. Drop once cleanup.ts has run.
		lockAll: v.boolean(), // no new jobs at all
		lockTranscribe: v.boolean(), // no jobs that need transcription (no spoken-language subtitles)
		notifyOnUse: v.boolean(), // a push whenever anyone starts a job
		notifyOnReport: v.optional(v.boolean()), // a push for each problem report; missing is on
		spendCapUsd: v.optional(v.number()), // lockAll switches itself on when spend over the last hour reaches this
		milestoneAt: v.array(v.object({ usd: v.number(), at: v.number() })), // last push per hourly-spend milestone
		// Where the free pools were kept before 2026-10-25 (now `counters`, settings.ts freePools): never written now.
		// Drop once cleanup.ts has run.
		freeAnon: v.optional(v.number()),
		freeAccount: v.optional(v.number()),
		// Economy knobs (economyKnobs has the defaults): how many free generations an account gets, and the margin on paid ones.
		freePerAccount: v.optional(v.number()),
		margin: v.optional(v.number()),
		estimator: v.optional(estimatorValue) // the latest fit (estimator.ts)
	}),

	// Browsers that get the console's push notifications (Web Push subscriptions).
	pushSubs: defineTable({ endpoint: v.string(), p256dh: v.string(), auth: v.string() }).index('by_endpoint', ['endpoint']),

	// Cowatching (src/lib/cowatch/): a session where people watch a film together. Whoever puts a film on sends it to
	// the others over WebRTC, along with its learnsub; Convex carries only the signaling, presence, chat and the
	// shared playback state. Every controller is equal: any can play, pause, seek, put a film on or give control.
	cowatchRooms: defineTable({
		token: v.string(), // the unguessable part of the session's URL
		// How its films travel peer to peer: down a tree (`parent`, `have`, `seed` and `persistent` on its peers), or
		// through a mesh. None: a tree (rooms from before the mesh).
		mode: v.optional(v.union(v.literal('tree'), v.literal('mesh'))),
		film: v.optional(
			v.object({
				id: v.string(), // new each time a film is put on
				title: v.string(),
				name: v.optional(v.string()), // file name (missing in rooms from 21 Oct 2026, when it was kept from the room)
				size: v.number(),
				type: v.string(),
				fp: v.optional(v.string()), // fingerprint.ts, so its source can open the same file again after a reload
				duration: v.number(),
				source: v.id('cowatchPeers') // who has the file
			})
		),
		// Playback: at server time `at` the film was at `pos`, moving at `rate` unless paused.
		paused: v.boolean(),
		pos: v.number(),
		at: v.number(),
		rate: v.number(),
		epoch: v.number(), // bumped by each seek: peers join afresh at the new position
		ctrlTs: v.number(), // timestamp of the control input in force; older ones lose
		acted: v.optional(v.object({ peer: v.id('cowatchPeers'), at: v.number() })), // the latest controller action, and whose: everyone sees who did it
		left: v.number(), // when someone last left (or it was made): a session idle for KEEP_MS is deleted
		starter: v.optional(v.string()), // who started it (a person, people.ts), if known: whom they gave control before gets it here
		everyone: v.optional(v.boolean()) // everyone here, and whoever joins, may control playback, whatever their own `control`
	}).index('by_token', ['token']).index('by_left', ['left']).index('by_starter', ['starter']),

	// A person in a session, as everyone in it sees them. Rows outlive their tab (`online` false), so someone who reloads
	// keeps their name and control. What changes on every heartbeat is in cowatchPresence, so it doesn't send the room again.
	cowatchPeers: defineTable({
		room: v.id('cowatchRooms'),
		secret: v.string(),
		name: v.string(),
		hue: v.number(), // their colour, at fixed saturation and lightness
		angle: v.number(), // degrees, a multiple of 45: where the coloured half of their disc points
		control: v.boolean(), // may control the player, put films on, and give others control
		online: v.boolean(),
		film: v.optional(v.string()), // the film this peer serves or receives
		parent: v.optional(v.id('cowatchPeers')), // unset while (re)connecting
		unreachable: v.boolean(), // no direct connection to anyone worked
		joining: v.boolean(), // buffering to come in at the room's position
		lag: v.number(), // seconds behind the room
		readyAt: v.optional(v.union(v.number(), v.null())), // too slow to play to the end yet: when it will be (server ms), null if never
		have: v.optional(v.number()), // how much of `film` this peer has, from 0 to 1
		seed: v.optional(v.boolean()), // a complete film + metadata available without a parent
		persistent: v.optional(v.boolean()), // its local copy survives a reload
		relay: v.optional(v.id('users')), // brings this account's relay (users.relay) while a controller; never shown to the room
		user: v.optional(v.string()) // who they are (a person, people.ts), when they last joined, if known; never shown to the room
	}).index('by_room_online', ['room', 'online']).index('by_user', ['user']),

	// Someone a session's starter gave control to and hasn't taken it back from: they have it in the starter's sessions.
	// Each is a person (people.ts): an account, or a local identity (merging one into an account rewrites it).
	cowatchTrusted: defineTable({ by: v.string(), of: v.string() }).index('by_pair', ['by', 'of']).index('by_of', ['of']),

	// A row for each online peer, deleted when it goes offline. Only the server reads these.
	cowatchPresence: defineTable({
		room: v.id('cowatchRooms'),
		peer: v.id('cowatchPeers'),
		seen: v.number(), // its latest heartbeat
		said: v.optional(v.number()) // when it last sent a chat message
	}).index('by_peer', ['peer']).index('by_room_seen', ['room', 'seen']).index('by_seen', ['seen']),

	// WebRTC offers, answers and ICE candidates, deleted once read.
	cowatchSignals: defineTable({ to: v.id('cowatchPeers'), from: v.id('cowatchPeers'), data: v.string() }).index('by_to', ['to']),

	// `t`: where in the film (`film`) the sender was, so replies read in context when peers aren't in step. Found by the
	// room's token rather than its id, so the chat query doesn't read the room (and run again on every play or pause).
	// Who sent it is `peer`: how they look is on their row, which the room lists (cowatch.ts room, `gone` once they've
	// left). `name`, `hue` and `angle` are where messages copied it before 2026-10-30: never written now; drop them once
	// the sessions from before then are gone (KEEP_MS).
	cowatchChat: defineTable({
		token: v.string(),
		peer: v.id('cowatchPeers'),
		name: v.optional(v.string()),
		hue: v.optional(v.number()),
		angle: v.optional(v.number()),
		text: v.string(),
		film: v.optional(v.string()),
		t: v.optional(v.number())
	}).index('by_token', ['token']),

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
