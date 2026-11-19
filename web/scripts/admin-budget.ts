// What each internal function the console and scripts call may spend of the database, by `module.name`: a token every
// `everyMs` up to `burst` banked, and `maxReadKb`, the most one call reads (argued beside each from the code's bounds;
// row sizes are Convex's: about 60 bytes of _id and _creationTime, each field's name, 9 bytes a number). A widely
// translated film's work is about 20 KB (its titles and aliases in every language, names and descriptions in the site's)
// and each of its entries about 5 KB (a copy of those titles); an episode's own work is under 1 KB. scripts/admin.ts
// enforces them; the console reads them for its poll intervals, so this file imports nothing from Node.

/** `debug`: what polls or runs unattended (the console's views, the debugging scripts). The hourly guarantee is theirs, and
 * the tests check it: none reads more than 10 MB an hour, all of them together 80 MB.
 * `action`: what the person working in the console drives, and the worklists refreshed after it. Not in the hourly sum:
 * they are bounded per working session instead, by a bucket of at most 30 refilled no faster than every 30 s, so a loop
 * still stops at the bucket.
 * `release`: sized for one release an hour over up to 5,000 entries. A release's call waits for its next token instead of
 * being refused, so it still runs no faster than the refill. */
export type Budget = { use: 'debug' | 'action' | 'release'; everyMs: number; burst: number; maxReadKb: number };
export type Bucket = { tokens: number; at: number };

/** A call its budget did not let run, so it never reached the database: not a fault of what it was asked about. */
export class BudgetRefusal extends Error {
	name = 'BudgetRefusal';
}

const debug = (everyMs: number, burst: number, maxReadKb: number): Budget => ({ use: 'debug', everyMs, burst, maxReadKb });
const action = (everyMs: number, burst: number, maxReadKb: number): Budget => ({ use: 'action', everyMs, burst, maxReadKb });
const release = (everyMs: number, burst: number, maxReadKb: number): Budget => ({ use: 'release', everyMs, burst, maxReadKb });

export const BUDGETS: Record<string, Budget> = {
	// take(91 × 16) spendDays rows of ≤ 142 B (4 numbers, a kind of ≤ 16 characters) is 207 KB; every 2 minutes so the hour stays under 10 MB.
	'console.spend': debug(120_000, 3, 210),
	// 51 newest jobs and 10 of each of 3 unfinished statuses: 81 jobs at about 1.5 KB.
	'console.films': debug(60_000, 3, 120),
	// The one settings row, under 1 KB with its estimator.
	'settings.get': debug(15_000, 6, 2),
	// take(400) jobs at about 1.5 KB, the settings row and the pool counters.
	'economy.consoleEconomy': debug(300_000, 3, 600),
	// A page of 50 done jobs at about 1.5 KB, each with its entry's sources and, without costs, its spend rows.
	'economy.calibrationRows': debug(300_000, 20, 250),
	// take(≤ 200) jobs at about 1.5 KB.
	'debug.jobs': debug(600_000, 3, 300),
	// A job and its entry's sources.
	'debug.artefact': debug(300_000, 10, 20),
	// Reads nothing: the relay's URL is in the environment.
	'debug.relayUrl': debug(60_000, 10, 1),
	// Inserts the grant row and reads nothing.
	'debug.grant': debug(60_000, 5, 1),

	// The settings row and a pool's counters row.
	'settings.set': action(30_000, 30, 2),
	// One pushSubs row by endpoint.
	'settings.subscribe': action(30_000, 30, 2),
	'settings.unsubscribe': action(30_000, 30, 2),
	// Reads nothing: it schedules the push.
	'settings.test': action(30_000, 30, 2),
	// A user by email, the ledger row by key, and the user again.
	'economy.grant': action(30_000, 30, 5),
	// take(400) done jobs at about 1.5 KB and the settings row: 600 KB, so one an hour and 3 banked. A fit changes only as
	// jobs finish, and the daily cron refits anyway.
	'economy.refitNow': action(3_600_000, 3, 600),
	// Its entry, work and series (45 KB) and syncGroup of a group of up to 100 works (GROUP_WORKS allows 1,000): the series
	// (20 KB) and 100 episode works, and for each entry itself, its work and series again (identitySnapshot) and its
	// translations (about 29 KB): about 3,000 KB.
	'library.setRomanization': action(30_000, 30, 3_000),
	// The same for the entry's old group and its new one, and the works with its new qid: about 6,000 KB.
	'library.applyIdentity': action(30_000, 30, 6_000),
	// The report row.
	'reports.resolve': action(30_000, 30, 5),
	// The report and its details (≤ 180 KB) to delete them.
	'reports.remove': action(30_000, 30, 185),
	// The cursor's entry and take(UNRESOLVED_SCAN = 40) entries at 5 KB, and once each the work (20 KB) or episode's work
	// and series (21 KB) of linked ones: 1,045 KB.
	'library.unresolved': action(300_000, 30, 1_050),
	// An entry (5 KB), its work and the work's series (20 KB each).
	'library.entryIdentity': action(300_000, 30, 50),
	// take(100) reports of ≤ 5.4 KB (a message of 4,000 characters, a page of 300, 3 files).
	'reports.list': action(300_000, 30, 540),
	// A report (5.4 KB), its details (context ≤ 64 KB, the job and its last 200 log lines of ≤ 500 characters), the job and user.
	'reports.get': action(300_000, 30, 190),

	// A page of 100 entries at 5 KB, each one's first source and retained key.
	'upgrades.inventory': release(500, 5_000, 600),
	// An entry's key and its sources' and translations' object keys.
	'upgrades.layers': release(500, 5_000, 40),
	// The queued and running jobs and the release lock.
	'upgrades.releaseStatus': release(10_000, 10, 20),
	// The release lock.
	'upgrades.beginRelease': release(60_000, 5, 2),
	'upgrades.endRelease': release(60_000, 5, 2),
	// An entry and everything it is made of, to take it out, and syncGroup of its group (up to 100 works: 3,000 KB).
	'entries.retire': release(10_000, 20, 3_000),
	// The stored LIBRARY_VERSION, one counters row: the rebuild it starts runs in the background, not in this call.
	'library.releaseRebuild': release(60_000, 5, 1),
	// Its first page: 50 libraryItems, each a film's group synced at about 50 KB (a series' reads more); the pages it
	// schedules after (the rest of the rows, then the entries, 100 a page) are not this call.
	'library.rebuild': release(60_000, 5, 2_500),
	// Its first day: the oldest spend row, that day's spend rows and its spendDays; the days it schedules after are not this call.
	'spend.rebuild': release(60_000, 5, 100)
};

/** Spend a token from `state` (missing or unreadable: full), refilled one per `everyMs` up to `burst` since it was last used. */
export function take(b: Budget, state: Bucket | undefined, now: number): { ok: boolean; state: Bucket; waitMs: number } {
	const known = state && Number.isFinite(state.tokens) && Number.isFinite(state.at);
	const before = known ? Math.min(b.burst, Math.max(0, state.tokens)) : b.burst;
	// A bucket last used after now (another clock, or the file edited) refills from now.
	const tokens = Math.min(b.burst, before + (known ? Math.max(0, now - state.at) : 0) / b.everyMs);
	if (tokens >= 1) return { ok: true, state: { tokens: tokens - 1, at: now }, waitMs: 0 };
	return { ok: false, state: { tokens, at: now }, waitMs: Math.ceil((1 - tokens) * b.everyMs) };
}

/** The most `b` lets its function read in an hour, in KB: the burst, then one per interval. */
export const worstPerHourKb = (b: Budget) => (b.burst + 3_600_000 / b.everyMs) * b.maxReadKb;
