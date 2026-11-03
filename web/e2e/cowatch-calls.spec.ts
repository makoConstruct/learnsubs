import { test, expect, type Browser, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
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
// Counted: each Mutation and Action sent, each query subscribed (ModifyQuerySet Add), and each result a subscription
// gets (Transition QueryUpdated: the first is its first run, the rest re-runs on a change). A session's calls are the
// mutations, the actions and the query results. The leave beacon on closing a page is an HTTP action, not counted.
// The projection: every call until all had joined and play was pressed, plus the rest at its rate over the 2 hours left.
const MINUTES = Number(process.env.CALLS_MINUTES), PEERS = Number(process.env.CALLS_PEERS ?? 8), NAMES = ['Ana', 'Bo', 'Cy', 'Di', 'Ed', 'Flo', 'Gus', 'Hal', 'Ivy', 'Jo', 'Kit', 'Lu'];
const FILM_S = Math.ceil(MINUTES * 60) + 60;
const timings = {
	format: 'learnsub-timings', version: 3, lang: 'fr',
	source: { cues: [[2000, 5000, 'unused']], texts: ['Bonjour'] },
	translations: [{ kind: 'subtitles', language: 'en', provenance: 'unknown', cues: [[2000, 5000, 'unused']], texts: ['Hello'],
		units: [{ start: 2, end: 5, src: [[0, [0, 7], 3, 3.5]], tr: [[0, [0, 5]]], influence: [[1]] }] }]
};
let directory: string;
let film: string;

test.skip(!(MINUTES > 0), 'a measurement: set CALLS_MINUTES');
test.skip(!(PEERS >= 2 && PEERS <= NAMES.length), `CALLS_PEERS: 2 to ${NAMES.length}`);
test.beforeAll(() => {
	directory = mkdtempSync(join(tmpdir(), 'learnsubs-calls-'));
	film = join(directory, 'film.mp4');
	execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=640x360:r=15', '-t', String(FILM_S), '-c:v', 'libx264', '-preset', 'ultrafast',
		'-b:v', '500k', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', film]);
});
test.afterAll(() => rmSync(directory, { recursive: true, force: true }));

type Call = [at: number, kind: 'mutation' | 'action' | 'query' | 'result', name: string];
/** Before the page's code: every function call it sends to Convex, and every result its subscriptions get. */
function countCalls() {
	const w = window as unknown as { calls: Call[] }, send = WebSocket.prototype.send, queries = new WeakMap<WebSocket, Map<number, string>>();
	w.calls = [];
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
	const pages = [first];
	for (const name of NAMES.slice(1, PEERS)) {
		const page = await person(browser);
		await page.goto(link);
		await page.getByLabel('Your name').fill(name);
		await page.getByRole('button', { name: 'Join' }).click();
		await hasFilm(page);
		pages.push(page);
	}
	await first.getByRole('button', { name: 'Play', exact: true }).click();
	const joined = Date.now(), end = t0 + MINUTES * 60_000;
	console.log(`calls: ${PEERS} joined and play pressed after ${((joined - t0) / 1000).toFixed(0)} s; counting until ${MINUTES} min`);
	if (end > Date.now()) await new Promise((r) => setTimeout(r, end - Date.now()));

	const calls = (await Promise.all(pages.map((p) => p.evaluate(() => (window as unknown as { calls: Call[] }).calls)))).flat().filter(([at]) => at <= end);
	const counted = calls.filter(([, kind]) => kind !== 'query'), during = (from: number, to: number) => counted.filter(([at]) => at > from && at <= to).length;
	const byName: Record<string, Record<string, number>> = {};
	for (const [, kind, name] of calls) (byName[name] ??= {})[kind] = (byName[name]?.[kind] ?? 0) + 1;
	const joining = during(-Infinity, joined), after = during(joined, end), rest = (end - joined) / 60_000;
	const projected = joining + (rest > 0 ? after / rest * (120 - (joined - t0) / 60_000) : NaN);
	console.log(`calls over ${MINUTES} min: ${counted.length} (${joining} until all had joined, ${after} in the ${rest.toFixed(1)} min after); 2 hours: about ${Math.round(projected)}`);
	for (const [name, kinds] of Object.entries(byName).sort()) console.log(`  ${name.padEnd(22)} ${Object.entries(kinds).map(([k, n]) => `${k} ${n}`).join(', ')}`);
	if (process.env.CALLS_OUT) writeFileSync(process.env.CALLS_OUT, JSON.stringify({ peers: PEERS, minutes: MINUTES, joinedS: (joined - t0) / 1000, total: counted.length, joining, after, projected, byName, calls }, null, 1));
});
