import { test, expect, type Browser, type Page } from '@playwright/test';
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fakeEntry } from './fake-entry';

// A measurement, not a test: the Convex function calls one cowatch session makes, counted by name on each page's
// WebSocket, over CALLS_MINUTES (from the first page opening), projected to 2 hours. It runs only with CALLS_MINUTES set.
// From web/, with the local backend and a dev server up (CLAUDE.md, e2e):
//
//   env $(scripts/convex-local urls) CALLS_MINUTES=10 PLAYWRIGHT_TEST_BASE_URL=http://127.0.0.1:5173 \
//     npx playwright test -c e2e/.mdns-off.config.ts cowatch-calls
//
// CALLS_PEERS (8): people in the session, the first starting it with a film on, the rest joining one after another, each
// once the one before has the film; the first then presses play. CALLS_OUT: a file for the counts as JSON.
//
// What it counts is what the clients observe, not what the backend executes: each Mutation and Action sent, each query
// subscribed (ModifyQuerySet Add), and each result a subscription gets (Transition QueryUpdated: the first is its first
// run, the rest come when its result changes). Calls are the mutations, the actions and the query results. A result may
// have come from the backend's cache, and a query run again whose result didn't change sends none. The leave beacon on
// closing a page is an HTTP action, not counted. The session's calls are given apart from the watch page's own
// (PAGE_CALLS: the archive entry and file checks every /watch page makes, session or not), and the projection, from the
// session's alone: every call until all had joined and play was pressed, plus the rest at its rate over the 2 hours left.
// It fails if it saw no cowatch:join, as a WebSocket the init script missed would count nothing. It also gives, for each
// joiner, the ms from its join call to its first room link and its first film link opening, and from its Join click (the
// clock read before the join too) to its first room link.
//
// CALLS_BACKEND_LOG=1: the cross-check against what the backend executed. The run also streams the local backend's
// function log (`scripts/convex-local logs --success --jsonl`) and prints, per function, its completions over the same
// minutes: executed, and served from the cache (`cachedResult`). The backend is shared: anything else using it then is
// counted too.
const MINUTES = Number(process.env.CALLS_MINUTES), PEERS = Number(process.env.CALLS_PEERS ?? 8), NAMES = ['Ana', 'Bo', 'Cy', 'Di', 'Ed', 'Flo', 'Gus', 'Hal', 'Ivy', 'Jo', 'Kit', 'Lu'];
const FILM_S = Math.ceil(MINUTES * 60) + 60;
const timings = {
	format: 'learnsub-timings', version: 3, lang: 'fr',
	source: { cues: [[2000, 5000, 'unused']], texts: ['Bonjour'] },
	translations: [{ kind: 'subtitles', language: 'en', provenance: 'unknown', cues: [[2000, 5000, 'unused']], texts: ['Hello'],
		units: [{ start: 2, end: 5, src: [[0, [0, 7], 3, 3.5]], tr: [[0, [0, 5]]], influence: [[1]] }] }]
};
/** What every /watch page asks of Convex, in a session or not. */
const PAGE_CALLS = /^(compatibility:|entries:byNo$)/;
let directory: string;
let film: string;
/** CALLS_BACKEND_LOG: the backend's log stream, in its own process group, ended with the run or after it, if it failed. */
let tail: ChildProcess | null = null;
const stopTail = () => { try { if (tail?.pid) process.kill(-tail.pid); } catch { /* gone */ } tail = null; };

test.skip(!(MINUTES > 0), 'a measurement: set CALLS_MINUTES');
test.skip(!(PEERS >= 2 && PEERS <= NAMES.length), `CALLS_PEERS: 2 to ${NAMES.length}`);
test.beforeAll(() => {
	directory = mkdtempSync(join(tmpdir(), 'learnsubs-calls-'));
	film = join(directory, 'film.mp4');
	execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=640x360:r=15', '-t', String(FILM_S), '-c:v', 'libx264', '-preset', 'ultrafast',
		'-b:v', '500k', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', film]);
});
test.afterAll(() => { stopTail(); rmSync(directory, { recursive: true, force: true }); });

type Call = [at: number, kind: 'mutation' | 'action' | 'query' | 'result', name: string];
/** Before the page's code: every function call it sends to Convex, and every result its subscriptions get; and when
 * its first data channel of each label opened (`opened`: a room link's, `room/1`, a film's, `film/8`). */
function countCalls() {
	const w = window as unknown as { calls: Call[]; opened: Record<string, number> }, send = WebSocket.prototype.send, queries = new WeakMap<WebSocket, Map<number, string>>();
	w.calls = [];
	w.opened = {};
	const watch = (dc: RTCDataChannel) => dc.addEventListener('open', () => { w.opened[dc.label] ??= Date.now(); });
	const Pc = RTCPeerConnection;
	window.RTCPeerConnection = class extends Pc {
		constructor(c?: RTCConfiguration) {
			super(c);
			this.addEventListener('datachannel', (e) => watch(e.channel));
		}
		createDataChannel(label: string, init?: RTCDataChannelInit) {
			const dc = super.createDataChannel(label, init);
			watch(dc);
			return dc;
		}
	};
	WebSocket.prototype.send = function (d) {
		let ids = queries.get(this);
		if (!ids) {
			queries.set(this, ids = new Map());
			this.addEventListener('message', (e) => {
				if (typeof e.data !== 'string' || !e.data.includes('"QueryUpdated"')) return;
				const m = JSON.parse(e.data) as { modifications?: { type: string; queryId: number }[] };
				for (const x of m.modifications ?? []) if (x.type === 'QueryUpdated') w.calls.push([Date.now(), 'result', ids!.get(x.queryId) ?? '?']);
			});
		}
		if (typeof d === 'string') {
			const m = JSON.parse(d) as { type: string; udfPath?: string; modifications?: { type: string; queryId: number; udfPath?: string }[] };
			if (m.type === 'Mutation' || m.type === 'Action') w.calls.push([Date.now(), m.type === 'Mutation' ? 'mutation' : 'action', m.udfPath ?? '?']);
			for (const x of m.type === 'ModifyQuerySet' ? m.modifications ?? [] : []) if (x.type === 'Add') {
				ids.set(x.queryId, x.udfPath ?? '?');
				w.calls.push([Date.now(), 'query', x.udfPath ?? '?']);
			}
		}
		return send.call(this, d);
	};
}

const base = () => {
	const b = process.env.PLAYWRIGHT_TEST_BASE_URL;
	if (!b) throw new Error('Set PLAYWRIGHT_TEST_BASE_URL to the server under test');
	return b;
};
const video = (page: Page) => page.locator('video');
const hasFilm = (page: Page) => expect.poll(() => video(page).evaluate((v: HTMLVideoElement) => v.readyState), { timeout: 60_000 }).toBeGreaterThanOrEqual(1);
async function person(browser: Browser) {
	const context = await browser.newContext();
	await context.addInitScript(countCalls);
	return context.newPage();
}

test('the Convex calls of one session', async ({ browser }) => {
	test.setTimeout((MINUTES * 60 + 120 + PEERS * 60) * 1000);
	// The backend's own record of what it ran, from now (CALLS_BACKEND_LOG).
	const log: string[] = [];
	tail = process.env.CALLS_BACKEND_LOG ? spawn(join(process.cwd(), 'scripts/convex-local'), ['logs', '--success', '--jsonl'], { stdio: ['ignore', 'pipe', 'ignore'], detached: true }) : null;
	const logging = !!tail;
	let rest = '';
	tail?.stdout!.on('data', (d: Buffer) => { const lines = (rest + d).split('\n'); rest = lines.pop()!; log.push(...lines); });
	if (logging) await new Promise((r) => setTimeout(r, 3000));
	const t0 = Date.now(), first = await person(browser);
	await fakeEntry(first, film, timings);
	await first.goto(`${base()}/watch?entry=1`);
	await first.locator('input[type=file][accept^="video/"]').setInputFiles(film);
	await hasFilm(first);
	await first.getByRole('button', { name: 'Watch together', exact: true }).click();
	await first.getByLabel('Your name').fill(NAMES[0]);
	await first.getByRole('button', { name: 'Start the session' }).click();
	await expect(first).toHaveURL(/cowatch=/);
	const link = (await first.getByLabel('Session link').inputValue()).replace(/^https?:\/\/[^/]+/, base());
	const pages = [first], linked: { room?: number; film?: number; click?: number }[] = [];
	for (const name of NAMES.slice(1, PEERS)) {
		const page = await person(browser);
		await page.goto(link);
		await page.getByLabel('Your name').fill(name);
		const clicked = Date.now();
		await page.getByRole('button', { name: 'Join' }).click();
		await hasFilm(page);
		pages.push(page);
		// From its join going to Convex to its first room link, and its first film link, open; and from the click (the
		// clock read before the join too) to its first room link.
		linked.push(await page.evaluate((clicked) => {
			const w = window as unknown as { calls: Call[]; opened: Record<string, number> }, at = w.calls.find(([, , name]) => name === 'cowatch:join')?.[0];
			const since = (t?: number, from = at) => (from && t ? t - from : undefined);
			return { room: since(w.opened['room/1']), film: since(w.opened['film/8']), click: since(w.opened['room/1'], clicked) };
		}, clicked));
	}
	await first.getByRole('button', { name: 'Play', exact: true }).click();
	const joined = Date.now(), end = t0 + MINUTES * 60_000;
	console.log(`calls: ${PEERS} joined and play pressed after ${((joined - t0) / 1000).toFixed(0)} s; counting until ${MINUTES} min`);
	const ms = (of: (number | undefined)[]) => of.map((t) => t ?? '-').join(', ');
	console.log(`join to first room link, ms: ${ms(linked.map((l) => l.room))}; to first film link: ${ms(linked.map((l) => l.film))}; click to first room link: ${ms(linked.map((l) => l.click))}`);
	if (end > Date.now()) await new Promise((r) => setTimeout(r, end - Date.now()));

	const calls = (await Promise.all(pages.map((p) => p.evaluate(() => (window as unknown as { calls: Call[] }).calls)))).flat().filter(([at]) => at <= end);
	stopTail();
	const byName: Record<string, Record<string, number>> = {};
	for (const [, kind, name] of calls) (byName[name] ??= {})[kind] = (byName[name]?.[kind] ?? 0) + 1;
	expect(byName['cowatch:join']?.mutation ?? 0, 'no cowatch:join seen: the WebSocket wasn\'t counted').toBeGreaterThanOrEqual(PEERS - 1);
	const left = (end - joined) / 60_000, summary = (of: Call[]) => {
		const counted = of.filter(([, kind]) => kind !== 'query'), during = (from: number, to: number) => counted.filter(([at]) => at > from && at <= to).length;
		const joining = during(-Infinity, joined), after = during(joined, end);
		return { total: counted.length, joining, after, projected: Math.round(joining + (left > 0 ? after / left * (120 - (joined - t0) / 60_000) : NaN)) };
	};
	const session = summary(calls.filter(([, , name]) => !PAGE_CALLS.test(name))), page = summary(calls.filter(([, , name]) => PAGE_CALLS.test(name)));
	console.log(`session calls over ${MINUTES} min: ${session.total} (${session.joining} until all had joined, ${session.after} in the ${left.toFixed(1)} min after); 2 hours: about ${session.projected}`);
	for (const [name, kinds] of Object.entries(byName).sort()) if (!PAGE_CALLS.test(name)) console.log(`  ${name.padEnd(22)} ${Object.entries(kinds).map(([k, n]) => `${k} ${n}`).join(', ')}`);
	console.log(`the watch page's own calls: ${page.total} (${page.joining} until all had joined, ${page.after} after)`);
	for (const [name, kinds] of Object.entries(byName).sort()) if (PAGE_CALLS.test(name)) console.log(`  ${name.padEnd(22)} ${Object.entries(kinds).map(([k, n]) => `${k} ${n}`).join(', ')}`);
	let backend: Record<string, { executed: number; cached: number }> | undefined;
	if (logging) {
		backend = {};
		for (const line of log) {
			let e: { kind?: string; identifier?: string; timestamp?: number; cachedResult?: boolean };
			try { e = JSON.parse(line); } catch { continue; }
			if (e.kind !== 'Completion' || !e.identifier || !e.timestamp || e.timestamp * 1000 < t0 || e.timestamp * 1000 > end) continue;
			const x = backend[e.identifier] ??= { executed: 0, cached: 0 };
			if (e.cachedResult) x.cached++; else x.executed++;
		}
		console.log(`the backend's completions over the same ${MINUTES} min (everything using it then):`);
		for (const [name, x] of Object.entries(backend).sort()) console.log(`  ${name.padEnd(22)} executed ${x.executed}, cached ${x.cached}`);
	}
	if (process.env.CALLS_OUT) writeFileSync(process.env.CALLS_OUT, JSON.stringify({ peers: PEERS, minutes: MINUTES, joinedS: (joined - t0) / 1000, linked, session, page, byName, backend, calls }, null, 1));
});
