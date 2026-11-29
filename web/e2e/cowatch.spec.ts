import { test, expect, type Browser, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { closeSync, mkdtempSync, openSync, readSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ConvexClient } from 'convex/browser';
import { anyApi } from 'convex/server';
import { JOIN_BUFFER, JOIN_LEAD, STALE_MS } from '../convex/cowatchRules';
import { fakeEntry } from './fake-entry';

// Run against a development server with PLAYWRIGHT_TEST_BASE_URL set (fake-entry.ts patches what it serves), and a Convex backend with the
// cowatch functions. Each person is a browser context; WebRTC connects them over loopback.
let directory: string;
let films: [string, string];
let vbr: string;
// Someone joining a film that plays aims JOIN_LEAD s past the room (then as far as it took to be able to play there)
// and comes in when the room gets there (cowatchRules joinTarget). So the films run that long and 40 s more; a wait for a joiner to play
// allows the room JOIN_LEAD s to get there besides the 30 s a transfer may take; the learnsub's line comes 2 s after a
// guest who joined at the start comes in; and a seek lands past where joiners aim.
// The VBR film: VBR_S long, nearly all its bytes in the first VBR_BUSY_S, where a guest joins: the average bitrate
// puts the video's bytes there minutes of film (in bytes) before where they are.
const VBR_S = 3 * (JOIN_LEAD + JOIN_BUFFER), VBR_BUSY_S = JOIN_LEAD + JOIN_BUFFER + 10;
const FILM_S = JOIN_LEAD + JOIN_BUFFER + 40, JOINED_MS = JOIN_LEAD * 1000 + 30_000, CUE = JOIN_LEAD + 2, SEEK = JOIN_LEAD + JOIN_BUFFER + 5;
const timings = {
	format: 'learnsub-timings', version: 3, lang: 'fr',
	source: { cues: [[CUE * 1000, (CUE + 3) * 1000, 'unused']], texts: ['Bonjour'] },
	translations: [{ kind: 'subtitles', language: 'en', cues: [[CUE * 1000, (CUE + 3) * 1000, 'unused']], texts: ['Hello'],
		units: [{ start: CUE, end: CUE + 3, src: [[0, [0, 7], CUE + 1, CUE + 1.5]], tr: [[0, [0, 5]]], influence: [[1]] }] }]
};

test.beforeAll(() => {
	directory = mkdtempSync(join(tmpdir(), 'learnsubs-cowatch-'));
	// Busy enough to span several 1 MiB pieces.
	films = [join(directory, 'first.mp4'), join(directory, 'second.mp4')];
	for (const [i, path] of films.entries())
		execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', `testsrc2=s=640x360:r=30,hue=h=${i * 120}`, '-t', String(FILM_S), '-c:v', 'libx264', '-b:v', '2M', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', path]);
	// Its bytes far from where the average bitrate puts them: a busy start, then a long still stretch (VBR_BUSY_S).
	const busy = join(directory, 'busy.mp4'), still = join(directory, 'still.mp4'), list = join(directory, 'vbr.txt');
	vbr = join(directory, 'vbr.mp4');
	const x264 = ['-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-r', '30', '-g', '60'];
	execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=640x360:r=30', '-t', String(VBR_BUSY_S), ...x264, '-b:v', '8M', busy]);
	execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'color=c=gray:s=640x360:r=30', '-t', String(VBR_S - VBR_BUSY_S), ...x264, '-crf', '35', still]);
	writeFileSync(list, `file '${busy}'\nfile '${still}'\n`);
	execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-f', 'concat', '-safe', '0', '-i', list, '-c', 'copy', '-movflags', '+faststart', vbr]);
});
test.afterAll(() => rmSync(directory, { recursive: true, force: true }));

const base = () => {
	const b = process.env.PLAYWRIGHT_TEST_BASE_URL;
	if (!b) throw new Error('Set PLAYWRIGHT_TEST_BASE_URL to the server under test');
	return b;
};
const video = (page: Page) => page.locator('video');
const time = (page: Page) => video(page).evaluate((v: HTMLVideoElement) => v.currentTime);
const paused = (page: Page) => video(page).evaluate((v: HTMLVideoElement) => v.paused);
const apart = async (a: Page, b: Page) => Math.abs((await time(a)) - (await time(b)));

async function openFilm(page: Page, film: string) {
	await fakeEntry(page, film, timings);
	await page.goto(`${base()}/watch?entry=1`);
	await page.locator('input[type=file][accept^="video/"]').setInputFiles(film);
	await expect.poll(() => video(page).evaluate((v: HTMLVideoElement) => v.readyState)).toBeGreaterThanOrEqual(2);
}
/** A new person opens a film and starts a session with it on. Returns the session's link. */
async function start(browser: Browser, name: string, film = films[0]) {
	const context = await browser.newContext();
	await context.addInitScript(countCalls);
	const page = await context.newPage();
	await openFilm(page, film);
	await page.getByRole('button', { name: 'Watch together', exact: true }).click();
	await page.getByLabel('Your name').fill(name);
	await page.getByRole('button', { name: 'Start the session' }).click();
	await expect(page).toHaveURL(/cowatch=/);
	await expect.poll(() => video(page).evaluate((v: HTMLVideoElement) => v.readyState)).toBeGreaterThanOrEqual(2);
	const link = (await page.getByLabel('Session link').inputValue()).replace(/^https?:\/\/[^/]+/, base());
	return { page, link };
}
async function joinAs(browser: Browser, link: string, name: string, init?: () => void) {
	const context = await browser.newContext();
	await context.addInitScript(countCalls);
	if (init) await context.addInitScript(init);
	const page = await context.newPage();
	await page.goto(link);
	await page.getByLabel('Your name').fill(name);
	await page.getByRole('button', { name: 'Join' }).click();
	return page;
}
/** A new person starts a session with no film on: what putting one on does when it starts is left out, this once. */
async function startEmpty(browser: Browser, name: string) {
	const context = await browser.newContext();
	await context.addInitScript(countCalls);
	const page = await context.newPage();
	await openFilm(page, films[0]);
	await page.evaluate(async () => {
		const path = performance.getEntriesByType('resource').filter((e) => new URL(e.name).pathname.endsWith('/session.svelte.ts')).at(-1)!.name;
		const { Session } = await import(/* @vite-ignore */ path) as typeof import('../src/lib/cowatch/session.svelte');
		const putOn = Session.prototype.putOn;
		Session.prototype.putOn = async function () { Session.prototype.putOn = putOn; };
	});
	await page.getByRole('button', { name: 'Watch together', exact: true }).click();
	await page.getByLabel('Your name').fill(name);
	await page.getByRole('button', { name: 'Start the session' }).click();
	await expect(page).toHaveURL(/cowatch=/);
	const link = (await page.getByLabel('Session link').inputValue()).replace(/^https?:\/\/[^/]+/, base());
	return { page, link };
}
/** Before the page's code: what goes to Convex, subscriptions too, from the start. It starts again on a reload. */
function countCalls() {
	const w = window as unknown as { calls: string[] }, send = WebSocket.prototype.send;
	w.calls = [];
	WebSocket.prototype.send = function (d) {
		if (typeof d === 'string') w.calls.push(...[...d.matchAll(/"udfPath":"([^"]+)"/g)].map((m) => m[1]));
		return send.call(this, d);
	};
}
async function noChatCalls(page: Page) {
	const calls = await page.evaluate(() => (window as unknown as { calls: string[] }).calls);
	expect(calls).toContain('cowatch:signals');
	expect(calls.filter((c) => c === 'cowatch:say' || c === 'cowatch:chat')).toEqual([]);
}
const PRESENCE_CALLS = ['cowatch:heartbeat', 'cowatch:status', 'cowatch:watching', 'cowatch:setUnreachable', 'cowatch:rename'];
async function noPresenceCalls(page: Page) {
	const calls = await page.evaluate(() => (window as unknown as { calls: string[] }).calls);
	expect(calls).toContain('cowatch:signals');
	expect(calls.filter((c) => PRESENCE_CALLS.includes(c))).toEqual([]);
}
const CONTROL_CALLS = ['cowatch:room', 'cowatch:putOn', 'cowatch:control', 'cowatch:grant', 'cowatch:everyone'];
async function noControlCalls(page: Page) {
	const calls = await page.evaluate(() => (window as unknown as { calls: string[] }).calls);
	expect(calls).toContain('cowatch:signals');
	expect(calls.filter((c) => CONTROL_CALLS.includes(c))).toEqual([]);
}
/** Records the labels of the data channels this page opens: the protocol its swarm speaks. */
function recordChannels() {
	const w = window as unknown as { channels: string[] }, open = RTCPeerConnection.prototype.createDataChannel;
	w.channels = [];
	RTCPeerConnection.prototype.createDataChannel = function (label: string, options?: RTCDataChannelInit) { w.channels.push(label); return open.call(this, label, options); };
}
const channels = (page: Page) => page.evaluate(() => (window as unknown as { channels: string[] }).channels);
/** Turns a knob (Knob.svelte) by keyboard to a value from its minimum of 0, ten at a time. */
async function turnTo(page: Page, name: string, value: number) {
	const knob = page.getByRole('slider', { name, exact: true });
	await knob.focus();
	await knob.press('Home');
	for (let i = 0; i < value / 10; i++) await knob.press('PageUp');
	await expect(knob).toHaveAttribute('aria-valuenow', String(value));
}
const rosterRow = (page: Page, name: string) => page.locator('.roster li', { has: page.getByRole('button', { name, exact: true }) });
const giveControl = (page: Page, name: string) => page.getByRole('button', { name: `${name} can’t control playback` }).click();
const filmArrives = (page: Page) =>
	expect.poll(() => video(page).evaluate((v: HTMLVideoElement) => v.readyState), { timeout: 45_000 }).toBeGreaterThanOrEqual(1)
		.catch(async (e: Error) => { throw new Error(`${e.message}\n${await page.locator('.diagnostics pre').textContent()}`); });

test('a guest gets the whole film and its details', async ({ browser }) => {
	test.setTimeout(120_000);
	const { page: ana, link } = await start(browser, 'Ana');
	await ana.evaluate(recordChannels);
	const bo = await joinAs(browser, link, 'Bo', recordChannels);
	await filmArrives(bo);
	const films = [...await channels(ana), ...await channels(bo)].filter((l) => l.startsWith('film/')); // not the mesh's NAT probe
	expect(new Set(films)).toEqual(new Set(['film/10']));
	await expect(rosterRow(ana, 'Bo')).toContainText('full seed', { timeout: 60_000 });
	await expect(rosterRow(bo, 'Bo')).toContainText('full seed');
	await expect(rosterRow(bo, 'Ana')).toContainText('has the film');
	await expect(video(bo)).toHaveJSProperty('duration', await video(ana).evaluate((v: HTMLVideoElement) => v.duration));
});

/** The session in this page. Vite's actual versioned module, not a second singleton imported without its HMR query. */
const inSession = <T, A = void>(page: Page, f: (session: SessionInside, arg: A) => T | Promise<T>, arg?: A) => page.evaluate(async ({ f, arg }) => {
	const path = performance.getEntriesByType('resource').filter((e) => new URL(e.name).pathname.endsWith('/session.svelte.ts')).at(-1)!.name;
	const { cowatch } = await import(/* @vite-ignore */ path) as typeof import('../src/lib/cowatch/session.svelte');
	return (0, eval)(`(${f})`)(cowatch.session, arg);
}, { f: f.toString(), arg }) as Promise<T>;
type SessionInside = import('../src/lib/cowatch/session.svelte').Session & { client: import('convex/browser').ConvexClient };
const neighbours = (page: Page) => inSession(page, (s) => s.links?.neighbours.size);
/** From now on, counts the `cowatch:signal` mutations this page's client sends. */
const countSignals = (page: Page) => inSession(page, (s) => {
	const w = window as unknown as { signals: number }, c = s.client, mutation = c.mutation;
	w.signals = 0;
	c.mutation = function (this: unknown, ...a: unknown[]) {
		if ((a[0] as Record<symbol, string>)[Symbol.for('functionName')] === 'cowatch:signal') w.signals++;
		return (mutation as (...a: unknown[]) => unknown).apply(this, a);
	} as typeof mutation;
});
const signalsSent = (page: Page) => page.evaluate(() => (window as unknown as { signals: number }).signals);

// Every status that comes in changes the room view, and with it the film object: what's keyed on the film's
// fingerprint subscribes once, not again with each status.
test('statuses coming in subscribe nothing again: the film\'s archive lookup is made once', async ({ browser }) => {
	test.setTimeout(120_000);
	const { page: ana, link } = await start(browser, 'Ana');
	const bo = await joinAs(browser, link, 'Bo');
	await filmArrives(bo);
	const lookups = (page: Page) => page.evaluate(() => (window as unknown as { calls: string[] }).calls.filter((c) => c === 'entries:byFile').length);
	await expect.poll(() => lookups(bo)).toBe(1);
	// Three statuses of Bo's, each a change, each at least a second apart (state.ts takes no closer one).
	const toggle = () => inSession(bo, (s) => { const x = s as unknown as { own: { unreachable: boolean }; describe(c: { unreachable: boolean }): void }; x.describe({ unreachable: !x.own.unreachable }); });
	for (let k = 0; k < 3; k++) {
		await toggle();
		await ana.waitForTimeout(1200);
	}
	await expect.poll(() => inSession(ana, (s) => s.state!.view().peers.find((p: { _id: string; unreachable: boolean }) => p._id !== s.me)?.unreachable)).toBe(true);
	expect(await lookups(ana)).toBe(1);
	expect(await lookups(bo)).toBe(1);
});

test('room links connect before any film, and a film dial sends no Convex signal', async ({ browser }) => {
	test.setTimeout(120_000);
	const { page: ana, link } = await startEmpty(browser, 'Ana');
	const bo = await joinAs(browser, link, 'Bo');
	await expect(bo.getByText('Choose the video')).toHaveCount(0);
	await expect(rosterRow(ana, 'Bo')).toBeVisible();

	for (const page of [ana, bo]) await expect.poll(() => neighbours(page), { timeout: 20_000 }).toBe(1);
	expect(await inSession(bo, (s) => s.film)).toBeNull();
	await Promise.all([ana, bo].map(countSignals));

	await ana.getByText('Choose the video').locator('input[type=file]').setInputFiles(films[1]);
	await ana.getByRole('button', { name: 'Play the file' }).click();
	await filmArrives(bo);
	expect(await signalsSent(ana)).toBe(0);
	expect(await signalsSent(bo)).toBe(0);
	for (const page of [ana, bo]) expect(await neighbours(page)).toBe(1); // up across the film's coming
});

// The saves are 5 s apart (one begun on pagehide doesn't finish), so what's newer than the last comes back from a neighbour.
// A peer's own look is published again as it joins: what comes back is someone else's.
test('what this peer heard comes back after a reload: saved in the browser, or from a neighbour', async ({ browser }) => {
	test.setTimeout(60_000);
	const looks = (page: Page, key: string) => inSession(page, (s, k) => s?.state?.records().flatMap((r) => (r.body.kind === 'look' && r.author === k ? [r.body.name] : [])), key);
	const { page: ana, link } = await start(browser, 'Ana');
	const bo = await joinAs(browser, link, 'Bo');
	await expect(bo.getByLabel('Session link')).toBeVisible();
	await expect.poll(() => neighbours(bo), { timeout: 20_000 }).toBe(1);
	const [anaKey, boKey] = await Promise.all([ana, bo].map((page) => inSession(page, (s) => s.me!)));
	await expect.poll(() => looks(ana, boKey)).toEqual(['Bo']);
	await bo.close(); // its look is kept a while after it goes
	await ana.waitForTimeout(6000);
	await ana.reload();
	await expect(ana.getByLabel('Session link')).toBeVisible();
	await expect.poll(() => looks(ana, boKey)).toEqual(['Bo']); // alone: only the browser has it
	const cy = await joinAs(browser, link, 'Cy');
	await expect(cy.getByLabel('Session link')).toBeVisible();
	await expect.poll(() => neighbours(cy), { timeout: 20_000 }).toBe(1);
	await expect.poll(() => looks(cy, boKey)).toEqual(['Bo']);
	await cy.reload();
	await expect(cy.getByLabel('Session link')).toBeVisible();
	await expect.poll(() => looks(cy, anaKey), { timeout: 20_000 }).toEqual(['Ana']);
	await expect.poll(() => looks(cy, boKey)).toEqual(['Bo']); // gone: from a neighbour or the browser
});

test('a goodbye reaches a neighbour, from a session left and from a page closed', async ({ browser }) => {
	test.setTimeout(60_000);
	const { page: ana, link } = await start(browser, 'Ana');
	for (const go of [(page: Page) => inSession(page, (s) => void s.leave()), (page: Page) => page.close()]) {
		const bo = await joinAs(browser, link, 'Bo');
		await expect(bo.getByLabel('Session link')).toBeVisible();
		await expect.poll(() => neighbours(bo), { timeout: 20_000 }).toBe(1);
		const key = await inSession(bo, (s) => s.me);
		await expect.poll(() => inSession(ana, (s, k) => s.state!.view().peers.some((p) => p._id === k), key)).toBe(true);
		await go(bo);
		await expect.poll(() => inSession(ana, (s, k) => s.state!.view().peers.some((p) => p._id === k), key), { timeout: 3000 }).toBe(false); // not 40 s on
	}
});

test('a peer that can\'t make an offer still gets a room link: the other end makes it', async ({ browser }) => {
	test.setTimeout(60_000);
	const { page: ana, link } = await start(browser, 'Ana');
	const bo = await joinAs(browser, link, 'Bo', () => {
		RTCPeerConnection.prototype.createOffer = async () => { throw new DOMException('Injected offer-role failure', 'OperationError'); };
	});
	await expect(bo.getByLabel('Session link')).toBeVisible();
	await expect.poll(() => neighbours(bo), { timeout: 20_000 }).toBe(1);
	expect(await neighbours(ana)).toBe(1);
});

// Below Chrome 137, Safari 17 and Firefox 129 there are no Ed25519 keys, which every peer signs with.
test('a browser that can\'t make the keys peers sign with is told something went wrong, not the browser\'s own error', async ({ browser }) => {
	test.setTimeout(60_000);
	const { link } = await start(browser, 'Ana');
	const old = await joinAs(browser, link, 'Old', () => {
		const generate = crypto.subtle.generateKey.bind(crypto.subtle);
		crypto.subtle.generateKey = ((algorithm: AlgorithmIdentifier, ...rest: [boolean, KeyUsage[]]) =>
			(typeof algorithm === 'string' ? algorithm : algorithm.name) === 'Ed25519' ? Promise.reject(new DOMException('Unrecognized name.', 'NotSupportedError')) : generate(algorithm, ...rest)) as typeof crypto.subtle.generateKey;
	});
	await expect(old.locator('p.error')).toContainText('Something went wrong. Please try again.');
	await expect(old.locator('body')).not.toContainText('Unrecognized');
});

const say = async (page: Page, text: string) => {
	const box = page.getByLabel('Message', { exact: true });
	await box.fill(text);
	await box.press('Enter');
};
const messages = (page: Page) => page.locator('.chat .msg[data-id]');
const said = (page: Page, ...texts: string[]) => expect(messages(page)).toHaveText(texts.map((x) => new RegExp(`${x}\\s*$`)), { timeout: 20_000 });
/** Two people in a room with no film, neighbours. */
async function emptyRoom(browser: Browser) {
	const { page: ana, link } = await startEmpty(browser, 'Ana');
	const bo = await joinAs(browser, link, 'Bo');
	await expect(rosterRow(ana, 'Bo')).toBeVisible();
	for (const page of [ana, bo]) await expect.poll(() => neighbours(page), { timeout: 20_000 }).toBe(1);
	return { ana, bo, link };
}

test('people can chat with no film on', async ({ browser }) => {
	test.setTimeout(60_000);
	const { ana, bo } = await emptyRoom(browser);
	await say(ana, 'hello from Ana');
	await said(bo, 'hello from Ana');
	await say(bo, 'hello from Bo');
	for (const page of [ana, bo]) await said(page, 'hello from Ana', 'hello from Bo');
	await expect(messages(ana).last()).toHaveText(/^\s*Bo\s*hello from Bo\s*$/); // no film: no time
	await Promise.all([ana, bo].map(noChatCalls));
	// What the message box can't stop: too soon after the last, and long enough to end in half a character.
	await ana.waitForTimeout(500);
	const quick = await inSession(ana, async (s) => { await s.say('first'); return s.say('second').then(() => null, (e: { data: unknown }) => e.data); });
	expect(quick).toEqual({ code: 'cowatch.tooQuick', params: {} });
	await expect(ana.locator('.chat')).not.toContainText('second');
	await expect.poll(() => inSession(ana, (s) => s.chat.at(-1)?.text)).toBe('first');
	await ana.waitForTimeout(500);
	await inSession(ana, (s) => s.say(`  ${'x'.repeat(499)}😀  `));
	await expect.poll(() => inSession(bo, (s) => { const text = s.chat.at(-1)!.text; return [text.length, text.isWellFormed(), text.endsWith('x�')]; })).toEqual([500, true, true]);
	await ana.waitForTimeout(500);
	const before = await inSession(ana, (s) => s.chat.length);
	await inSession(ana, (s) => s.say('   '));
	expect(await inSession(ana, (s) => s.chat.length)).toBe(before);
});

// A split that heals: every room link of one peer drops and its dials fail a while. Once they can work again, it finds its
// way back through the door (links.ts rescue, on the next tick past its backoff) and gets what was said meanwhile.
test('C goes to the chat from anywhere, and in fullscreen Escape leaves the chat first, then fullscreen', async ({ browser }) => {
	test.setTimeout(60_000);
	const { page } = await start(browser, 'Ana');
	await page.evaluate(() => Object.defineProperty(document, 'fullscreenEnabled', { configurable: true, value: false }));
	const box = page.getByLabel('Message', { exact: true }), expanded = page.locator('media-container.expanded');
	await expect(box).toHaveAttribute('placeholder', 'chat (C)');
	await page.locator('.chat-toggle').click(); // C shows it too
	await expect(box).toHaveCount(0);
	await page.keyboard.press('f');
	await expect(expanded).toHaveCount(1);
	await page.keyboard.press('c');
	await expect(box).toBeFocused();
	await page.keyboard.type('ck');
	await expect(box).toHaveValue('ck');
	await page.keyboard.press('Escape');
	await expect(box).not.toBeFocused();
	await expect(expanded).toHaveCount(1);
	await page.keyboard.press('Escape');
	await expect(expanded).toHaveCount(0);
});

test('a peer cut off from the room finds its way back, and gets what was said meanwhile', async ({ browser }) => {
	test.setTimeout(120_000);
	const { ana, bo, link } = await emptyRoom(browser);
	const cy = await joinAs(browser, link, 'Cy');
	await expect(cy.getByLabel('Session link')).toBeVisible();
	await expect.poll(() => neighbours(cy), { timeout: 20_000 }).toBeGreaterThanOrEqual(1);
	await expect(rosterRow(ana, 'Cy')).toBeVisible();
	await inSession(cy, (s) => {
		const links = s.links as unknown as { host: { make: unknown }; peers: Map<string, { link?: { close(): void } }> }, make = links.host.make;
		(window as unknown as { heal: () => void }).heal = () => { links.host.make = make; };
		links.host.make = () => Promise.reject(new Error('cut off'));
		for (const p of [...links.peers.values()]) p.link?.close();
	});
	await expect.poll(() => neighbours(cy)).toBe(0);
	await say(ana, 'said while Cy was cut off');
	await said(bo, 'said while Cy was cut off');
	await cy.waitForTimeout(2000);
	expect(await inSession(cy, (s) => s.chat.length)).toBe(0);
	await cy.evaluate(() => (window as unknown as { heal: () => void }).heal());
	await expect.poll(() => neighbours(cy), { timeout: 60_000 }).toBeGreaterThanOrEqual(1);
	await said(cy, 'said while Cy was cut off');
	await say(cy, 'back');
	for (const page of [ana, bo]) await said(page, 'said while Cy was cut off', 'back');
});

// The saves are 5 s apart (one begun on pagehide doesn't finish), so what's newer than the last comes back from a neighbour.
test('chat survives a reload: saved in the browser, or from a neighbour, and later messages still come', async ({ browser }) => {
	test.setTimeout(90_000);
	const { page: ana, link } = await startEmpty(browser, 'Ana');
	await say(ana, 'saved alone');
	await said(ana, 'saved alone');
	await ana.waitForTimeout(6000);
	await ana.reload();
	await said(ana, 'saved alone'); // alone: only the browser has it
	const bo = await joinAs(browser, link, 'Bo');
	await said(bo, 'saved alone');
	await say(ana, 'saved with Bo');
	await said(bo, 'saved alone', 'saved with Bo');
	await ana.waitForTimeout(6000);
	await say(ana, 'too new to be saved');
	await said(bo, 'saved alone', 'saved with Bo', 'too new to be saved');
	await ana.reload();
	await said(ana, 'saved alone', 'saved with Bo', 'too new to be saved');
	await expect.poll(() => neighbours(ana), { timeout: 5000 }).toBe(1);
	await say(bo, 'later');
	await said(ana, 'saved alone', 'saved with Bo', 'too new to be saved', 'later');
	await Promise.all([ana, bo].map(noChatCalls));
});

test('a newcomer sees what\'s been said', async ({ browser }) => {
	test.setTimeout(60_000);
	const { ana, bo, link } = await emptyRoom(browser);
	await say(ana, 'first');
	await said(bo, 'first');
	await say(bo, 'second');
	await said(ana, 'first', 'second');
	const cy = await joinAs(browser, link, 'Cy');
	await said(cy, 'first', 'second');
	await say(cy, 'third');
	for (const page of [ana, bo, cy]) await said(page, 'first', 'second', 'third');
	await Promise.all([ana, bo, cy].map(noChatCalls));
});

// A sync's older messages go in above what's on screen: the log is laid out afresh, or the view no longer matches what cycle.ts placed.
test('a sync that brings older messages than one already shown leaves the log in order, all of it in view', async ({ browser }) => {
	test.setTimeout(60_000);
	const { page: ana, link } = await startEmpty(browser, 'Ana');
	await say(ana, 'old one');
	await said(ana, 'old one');
	await ana.waitForTimeout(500);
	await say(ana, 'old two');
	await said(ana, 'old one', 'old two');
	await ana.waitForTimeout(5500); // past what counts as live (state.ts LIVE_MS)
	const cy = await joinAs(browser, link, 'Cy', () => { // no link until it's let
		const w = window as unknown as { letIn(): void }, open = new Promise<void>((res) => { w.letIn = res; }), set = RTCPeerConnection.prototype.setRemoteDescription;
		RTCPeerConnection.prototype.setRemoteDescription = async function (d) { await open; return set.call(this, d); };
	});
	await expect(cy.getByLabel('Session link')).toBeVisible();
	await cy.getByRole('button', { name: 'low motion' }).click(); // the teletype, laid out by cycle.ts
	await say(cy, 'new');
	await said(cy, 'new');
	expect(await neighbours(cy)).toBe(0);
	await cy.evaluate(() => (window as unknown as { letIn(): void }).letIn());
	await said(cy, 'old one', 'old two', 'new');
	await cy.waitForTimeout(100); // laid out
	const box = async (l: ReturnType<Page['locator']>) => (await l.boundingBox())!;
	const log = await box(cy.locator('.chatlog')), [one, two, fresh] = await Promise.all([0, 1, 2].map((i) => box(messages(cy).nth(i))));
	expect(one.y).toBeCloseTo(log.y, 0);
	expect(two.y).toBeCloseTo(one.y + one.height, 0);
	expect(fresh.y).toBeCloseTo(two.y + two.height, 0);
	expect((await box(cy.locator('.chatlog .cursor'))).y).toBeCloseTo(fresh.y + fresh.height, 0);
	await cy.waitForTimeout(500); // as messages from one person are apart
	await say(cy, 'after');
	await said(cy, 'old one', 'old two', 'new', 'after');
	expect((await box(messages(cy).nth(2))).y).toBe(fresh.y); // nothing moves
	expect((await box(messages(cy).nth(3))).y).toBeCloseTo(fresh.y + fresh.height, 0);
});

test('a tab that closes without saying goodbye leaves the room\'s list after STALE_MS', async ({ browser }) => {
	test.setTimeout(STALE_MS + 120_000);
	const { page: ana, link } = await start(browser, 'Ana');
	const bo = await joinAs(browser, link, 'Bo');
	await filmArrives(bo);
	await expect(rosterRow(ana, 'Bo')).toBeVisible();
	await noPresenceCalls(bo);
	// As a tab that crashed: no goodbye on its room links, nothing to Convex.
	await inSession(bo, (s) => { navigator.sendBeacon = () => true; s.links!.close = () => {}; });
	await bo.close();
	const closed = Date.now();
	await ana.waitForTimeout(5000);
	await expect(rosterRow(ana, 'Bo')).toBeVisible();
	// Its last status went out at most a tick (15 s) before it closed; it's gone at the first tick (15 s apart) after STALE_MS.
	await expect(rosterRow(ana, 'Bo')).toHaveCount(0, { timeout: closed + STALE_MS + 15_000 + 2000 - Date.now() });
	expect(Date.now() - closed).toBeGreaterThan(STALE_MS - 15_000);
	await noPresenceCalls(ana);
});

test('a tab that closes normally leaves at once', async ({ browser }) => {
	test.setTimeout(90_000);
	const { page: ana, link } = await start(browser, 'Ana');
	const bo = await joinAs(browser, link, 'Bo');
	await filmArrives(bo);
	await expect(rosterRow(ana, 'Bo')).toBeVisible();
	await expect(rosterRow(bo, 'Ana')).toContainText('has the film');
	await noPresenceCalls(bo);
	await bo.close();
	await expect(rosterRow(ana, 'Bo')).toHaveCount(0, { timeout: 3000 });
	await noPresenceCalls(ana);
});

test('a rename shows on everyone, and on past messages', async ({ browser }) => {
	test.setTimeout(60_000);
	const { ana, bo } = await emptyRoom(browser);
	await say(bo, 'before');
	await said(ana, 'before');
	await bo.getByRole('button', { name: 'Change your name or mark' }).click();
	await bo.getByLabel('Your name').fill('Bob');
	for (const page of [ana, bo]) {
		await expect(rosterRow(page, 'Bob')).toHaveCount(1);
		await expect(messages(page).last()).toHaveText(/^\s*Bob\s*before\s*$/);
	}
	await Promise.all([ana, bo].map(noPresenceCalls));
	await bo.close();
	await expect(rosterRow(ana, 'Bob')).toHaveCount(0);
	await expect(messages(ana).last()).toHaveText(/^\s*Bob\s*before\s*$/); // gone, as they were last
});

/** Bo, in a browser of their own, joined to the room at `link`. */
async function joinedTab(browser: Browser, link: string, init?: () => void) {
	const context = await browser.newContext();
	await context.addInitScript(countCalls);
	if (init) await context.addInitScript(init);
	const page = await context.newPage();
	await page.goto(link);
	await page.getByLabel('Your name').fill('Bo');
	await page.getByRole('button', { name: 'Join' }).click();
	await expect(page.getByLabel('Session link')).toBeVisible();
	return { context, page };
}
const here = (page: Page) => inSession(page, (s) => s.room?.peers.map((p) => p._id) ?? []);
const row = (page: Page) => inSession(page, (s) => (s as unknown as { auth(): { peer: string; secret: string } }).auth());

test('a second tab of the same browser joins as a new person, and a reload keeps the same person', async ({ browser }) => {
	test.setTimeout(90_000);
	const { page: ana, link } = await startEmpty(browser, 'Ana');
	const { context, page: one } = await joinedTab(browser, link);
	await expect.poll(() => here(ana)).toHaveLength(2);
	const first = await inSession(one, (s) => s.me), firstRow = (await row(one)).peer;
	await one.reload();
	await expect(one.getByLabel('Session link')).toBeVisible();
	expect(await inSession(one, (s) => s.me), 'reload: the same key').toBe(first);
	await expect.poll(() => neighbours(one), { timeout: 5000 }).toBe(1); // its neighbour back at once
	expect((await row(one)).peer).toBe(firstRow);
	await expect.poll(() => here(ana)).toEqual(expect.arrayContaining([first]));
	expect(await here(ana)).toHaveLength(2);
	const two = await context.newPage();
	await two.goto(link);
	await expect(two.getByLabel('Session link')).toBeVisible(); // straight in: the name's chosen
	await expect.poll(() => here(ana), { message: 'second tab: another key' }).toHaveLength(3);
	expect(await inSession(two, (s) => s.me)).not.toBe(first);
	await noPresenceCalls(two);
	await two.close();
	await expect.poll(() => here(ana)).toHaveLength(2);
	// A duplicated tab's name: a copy of sessionStorage.
	const tabs = await one.evaluate(() => sessionStorage.getItem('cowatch-tab'));
	const three = await context.newPage();
	await three.addInitScript((t) => sessionStorage.setItem('cowatch-tab', t!), tabs);
	await three.goto(link);
	await expect.poll(() => here(ana), { message: 'copied name: another key' }).toHaveLength(3);
	expect(await inSession(three, (s) => s.me)).not.toBe(first);
	await three.close();
	await expect.poll(() => here(ana)).toHaveLength(2);
	// Rows forgotten, keys kept: its key is in the room, so it takes another.
	await one.evaluate(() => localStorage.removeItem('cowatch-peers'));
	await one.reload();
	await expect(one.locator('.chat')).toBeVisible();
	await expect.poll(() => here(ana), { message: 'lost row: joins on another key' }).toHaveLength(2);
	expect(await here(ana)).not.toContain(first);
	await Promise.all([ana, one].map(noPresenceCalls));
});

// The page before a reload can hold its key's lock a moment after the new one starts: the new one waits for it.
test('a reload whose page before still holds its key a moment comes back as the same person, with control', async ({ browser }) => {
	test.setTimeout(60_000);
	const { page: ana, link } = await startEmpty(browser, 'Ana');
	const token = new URL(link).searchParams.get('cowatch')!;
	const { context, page: one } = await joinedTab(browser, link);
	await expect(rosterRow(ana, 'Bo')).toBeVisible();
	await giveControl(ana, 'Bo');
	await expect.poll(() => inSession(one, (s) => s.canControl)).toBe(true);
	const key = (await inSession(one, (s) => s.me))!, { peer } = await row(one);
	// Next in line for the key's lock: it holds it for 1 s once the reloading page lets go.
	const lingering = await context.newPage();
	await lingering.goto(`${base()}/watch`);
	await lingering.evaluate(([token, key]) => {
		void navigator.locks.request(`cowatch-key:${token}:${key}`, () => new Promise((resolve) => setTimeout(resolve, 1000)));
	}, [token, key]);
	await one.reload();
	await expect(one.getByLabel('Session link')).toBeVisible();
	expect(await inSession(one, (s) => s.me), 'the same key').toBe(key);
	expect((await row(one)).peer, 'the same row').toBe(peer);
	await expect.poll(() => inSession(one, (s) => s.canControl)).toBe(true);
	await expect.poll(() => neighbours(one), { timeout: 5000 }).toBe(1); // back at once, not after a dial times out
	await expect(rosterRow(ana, 'Bo')).toHaveCount(1);
});

// A tab asleep in the background says nothing for minutes, but holds its key's lock: a new tab mustn't take its row.
test('a new tab doesn\'t take the row of a tab that holds its key, however quiet', async ({ browser }) => {
	test.setTimeout(60_000);
	const { link } = await startEmpty(browser, 'Ana');
	const token = new URL(link).searchParams.get('cowatch')!;
	const { context, page: one } = await joinedTab(browser, link);
	const key = (await inSession(one, (s) => s.me))!, { peer } = await row(one);
	await one.close(); // Convex would give its row to another tab, as it would a quiet tab's: only the lock says no
	const sleeper = await context.newPage();
	await sleeper.goto(`${base()}/watch`);
	expect(await sleeper.evaluate(async ([token, key]) => {
		const { holdTab } = await import(/* @vite-ignore */ '/src/lib/cowatch/room/store.ts') as typeof import('../src/lib/cowatch/room/store');
		return !!(await holdTab(token, key));
	}, [token, key])).toBe(true);
	const two = await context.newPage();
	await two.goto(link);
	await expect(two.getByLabel('Session link')).toBeVisible();
	expect(await inSession(two, (s) => s.me)).not.toBe(key);
	expect((await row(two)).peer).not.toBe(peer);
});

// Without locks to say a tab is live, another of the browser's tabs can take its row.
test('a tab whose row another has taken stops, rather than asking again', async ({ browser }) => {
	test.setTimeout(60_000);
	const { page: ana, link } = await startEmpty(browser, 'Ana');
	const token = new URL(link).searchParams.get('cowatch')!;
	const { page: bo } = await joinedTab(browser, link);
	await expect.poll(() => neighbours(bo), { timeout: 20_000 }).toBe(1);
	const auth = await row(bo), c = new ConvexClient(process.env.PUBLIC_CONVEX_URL!);
	try {
		const other = Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('base64url');
		expect(await c.mutation(anyApi.cowatch.rejoin, { ...auth, key: other, token })).toBeTruthy();
	} finally { await c.close(); }
	await expect.poll(() => inSession(bo, (s) => s.error)).toBe('You are no longer in this session.');
	expect(await neighbours(bo)).toBe(0);
	await expect(rosterRow(ana, 'Bo')).toHaveCount(0);
	await bo.waitForTimeout(2000);
	expect((await bo.evaluate(() => (window as unknown as { calls: string[] }).calls)).filter((c) => c === 'cowatch:rejoin')).toEqual([]);
});

test('a session deleted under a tab closes its room links and its film, and says so', async ({ browser }) => {
	test.setTimeout(60_000);
	const { page: ana, link } = await start(browser, 'Ana');
	const bo = await joinAs(browser, link, 'Bo');
	await filmArrives(bo);
	await expect.poll(() => neighbours(bo), { timeout: 20_000 }).toBe(1);
	// As Convex answers once the room is gone: its signals null, no room.
	await inSession(bo, async (s) => {
		const c = s.client, functionName = (f: unknown) => (f as Record<symbol, string>)[Symbol.for('functionName')];
		const { query } = c;
		c.query = ((f: unknown, ...a: unknown[]) => (functionName(f) === 'cowatch:exists' ? Promise.resolve(false) : (query as (...a: unknown[]) => unknown).call(c, f, ...a))) as typeof query;
		await (s as unknown as Inside).shutOut();
	});
	expect(await inSession(bo, (s) => [s.error, s.link, s.room, !!(s as unknown as Inside).net])).toEqual(['This session no longer exists.', 'none', null, false]);
	await expect.poll(() => neighbours(bo)).toBe(0);
	await expect(rosterRow(ana, 'Bo')).toHaveCount(0, { timeout: 3000 }); // its goodbye
});

/** IndexedDB refuses, as in some private windows. */
function blockIndexedDB() {
	Object.defineProperty(window, 'indexedDB', { configurable: true, value: { open() { throw new DOMException('The user denied permission to access the database.', 'SecurityError'); } } });
}

test('in a private context with IndexedDB blocked, a peer joins, chats and is listed, and after a reload is the same person', async ({ browser }) => {
	test.setTimeout(90_000);
	const { page: ana, link } = await startEmpty(browser, 'Ana');
	const { page: bo } = await joinedTab(browser, link, blockIndexedDB);
	await expect(rosterRow(ana, 'Bo')).toBeVisible();
	await expect(rosterRow(bo, 'Ana')).toBeVisible();
	await say(bo, 'from a private window');
	await said(ana, 'from a private window');
	await say(ana, 'hello');
	await said(bo, 'from a private window', 'hello');
	const { peer } = await row(bo), key = await inSession(bo, (s) => s.me);
	await bo.reload();
	await expect(bo.getByLabel('Session link')).toBeVisible();
	expect((await row(bo)).peer, 'the same row').toBe(peer);
	expect(await inSession(bo, (s) => s.me), 'a key that lasted the page').not.toBe(key);
	await expect.poll(() => here(ana)).toHaveLength(2);
	await expect(rosterRow(ana, 'Bo')).toHaveCount(1);
	await expect(rosterRow(bo, 'Ana')).toBeVisible();
	await bo.waitForTimeout(500);
	await say(bo, 'back');
	await said(ana, 'from a private window', 'hello', 'back');
	await Promise.all([ana, bo].map(noPresenceCalls));
});

type Inside = { shutOut(): Promise<void>; show(): void; toSwarm(from: string, s: unknown, ...more: unknown[]): Promise<boolean>; heldSignals: unknown[]; filmSignal(from: string, s: unknown, seq: number, at?: number): Promise<void>; releaseSignals(): Promise<void>; net: { swarm: { dial(to: string, join: boolean): Promise<unknown> } } };

test('a film\'s signals that come ahead of its swarm are held for it; one after goes straight to it', async ({ browser }) => {
	test.setTimeout(90_000);
	const { ana, bo } = await emptyRoom(browser);
	const boKey = await inSession(bo, (s) => s.me!);
	// Bo hears of the film late, and whatever gets to its swarm is noted.
	await inSession(bo, (s) => {
		const inside = s as unknown as Inside, w = window as unknown as { reached: string[] }, toSwarm = inside.toSwarm;
		w.reached = [];
		inside.show = () => {};
		inside.toSwarm = async function (from, sig, ...more) {
			const took = await toSwarm.call(this, from, sig, ...more);
			if (took) w.reached.push((sig as { k: string }).k);
			return took;
		};
	});
	await ana.getByText('Choose the video').locator('input[type=file]').setInputFiles(films[1]);
	await ana.getByRole('button', { name: 'Play the file' }).click();
	await expect.poll(() => inSession(ana, (s) => s.film?.id)).toBeTruthy();
	const film = (await inSession(ana, (s) => s.film?.id))!;
	await expect.poll(() => inSession(ana, (s) => !!(s as unknown as Inside).net)).toBe(true);
	await inSession(ana, (s, to) => void (s as unknown as Inside).net.swarm.dial(to, true).catch(() => {}), boKey);
	await expect.poll(() => inSession(bo, (s) => (s as unknown as Inside).heldSignals.length)).toBeGreaterThan(0);
	expect(await inSession(bo, (s) => s.film)).toBeNull();
	expect(await bo.evaluate(() => (window as unknown as { reached: string[] }).reached)).toEqual([]);
	// The room's news comes: they go to the swarm, and its film comes in time for what's held to matter.
	await inSession(bo, (s) => {
		const inside = s as unknown as Inside;
		delete (inside as { show?: unknown }).show;
		inside.show();
	});
	await expect.poll(() => bo.evaluate(() => (window as unknown as { reached: string[] }).reached)).toContain('offer');
	expect(await inSession(bo, (s) => (s as unknown as Inside).heldSignals.length)).toBe(0);
	await filmArrives(bo);
	// After it: to the swarm at once. For a film not here yet: held, until it's been too long.
	const reached = () => bo.evaluate(() => (window as unknown as { reached: string[] }).reached.filter((k) => k === 'cancel').length);
	await inSession(ana, (s, { to, film }) => s.links!.sendFilmSignal(to, { film, link: 'later', k: 'cancel' }), { to: boKey, film });
	await expect.poll(reached).toBe(1);
	await inSession(ana, (s, to) => s.links!.sendFilmSignal(to, { film: 'some-other-film', link: 'next', k: 'cancel' }), boKey);
	await expect.poll(() => inSession(bo, (s) => (s as unknown as Inside).heldSignals.length)).toBe(1);
	await inSession(bo, async (s) => {
		const inside = s as unknown as Inside;
		await inside.filmSignal('someone', { film: 'an-old-one', link: 'old', k: 'cancel' }, 1, s.now() - 16_000);
		await inside.releaseSignals();
	});
	expect(await inSession(bo, (s) => (s as unknown as Inside).heldSignals.length)).toBe(1); // still not here, still in time
	expect(await reached()).toBe(1);
});

test('a film dial goes through Convex when the room links know no way', async ({ browser }) => {
	test.setTimeout(90_000);
	const { ana, bo } = await emptyRoom(browser);
	for (const page of [ana, bo]) await inSession(page, (s) => { s.links!.sendFilmSignal = () => Promise.reject(new Error('no route')); });
	await Promise.all([ana, bo].map(countSignals));
	await ana.getByText('Choose the video').locator('input[type=file]').setInputFiles(films[1]);
	await ana.getByRole('button', { name: 'Play the file' }).click();
	await filmArrives(bo);
	expect(await signalsSent(bo)).toBeGreaterThan(0);
	expect(await signalsSent(ana)).toBeGreaterThan(0);
});

// A dead hop not yet noticed: the links say there's a way, and what's sent is lost.
test('a film dial\'s second try goes through Convex, both ends of it, when the first was lost', async ({ browser }) => {
	test.setTimeout(120_000);
	const { ana, bo } = await emptyRoom(browser);
	for (const page of [ana, bo]) await inSession(page, (s) => { s.links!.sendFilmSignal = async () => {}; });
	await Promise.all([ana, bo].map(countSignals));
	await ana.getByText('Choose the video').locator('input[type=file]').setInputFiles(films[1]);
	await ana.getByRole('button', { name: 'Play the file' }).click();
	await expect.poll(() => inSession(bo, (s) => s.film?.id)).toBeTruthy();
	await bo.waitForTimeout(3000);
	expect(await signalsSent(bo)).toBe(0); // the first try, waiting
	await filmArrives(bo);
	expect(await signalsSent(bo)).toBeGreaterThan(0);
	expect(await signalsSent(ana)).toBeGreaterThan(0);
	expect(await inSession(bo, (s) => s.link)).toBe('connected');
});

// In a mesh session the timeline's buffer is the session's: as far as every peer holds film, which is as far as they
// should hold once the guest has the film.
test('in a mesh session the timeline\'s buffer reaches as far as every peer should hold', async ({ browser }) => {
	test.setTimeout(120_000);
	/** Seconds the timeline's buffer reaches past where the video plays, less what the peers should hold. Up to a second
	 * short: it is measured every second. */
	const spare = async (page: Page) => await page.locator('.seek-slider media-slider-buffer').evaluate((b: HTMLElement) => {
		const v = document.querySelector('video')!;
		return parseFloat(b.style.width) / 100 * v.duration - v.currentTime;
	}) - await inSession(page, (s) => s.bufferGoal);
	const { page: ana, link } = await start(browser, 'Ana');
	await expect.poll(() => spare(ana)).toBeGreaterThanOrEqual(-1);
	const bo = await joinAs(browser, link, 'Bo');
	await filmArrives(bo);
	for (const page of [ana, bo]) await expect.poll(() => spare(page), { timeout: 60_000 }).toBeGreaterThanOrEqual(-1);
});

// A Matroska film keeps its Cues, which the player reads to seek, at its end, as encoders write them. A guest joining a
// paused room mid-film plays where the room is, and again after a seek, and its swarm's head is where its video plays,
// not at the Cues: the windows ahead of it are fetched from there.
test('a guest joining a paused Matroska film mid-film plays there and after a seek, its swarm\'s head where its video is', async ({ browser }) => {
	test.setTimeout(180_000);
	const mkv = join(directory, 'film.mkv');
	execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=640x360:r=30', '-t', '150', '-c:v', 'libx264', '-preset', 'ultrafast', '-b:v', '2M', '-g', '60', '-pix_fmt', 'yuv420p', mkv]);
	const playable = (page: Page, at: number) => video(page).evaluate((v: HTMLVideoElement, at) => !v.seeking && v.readyState >= 3 && Math.abs(v.currentTime - at) < 1, at);
	// The pieces the swarm's head is at, and where the film's index puts the video's time.
	const head = (page: Page) => inSession(page, (s) => {
		const swarm = (s as unknown as { net: { swarm: { headByte(): number | null; head: { index: [number, number][] } } } }).net.swarm;
		const t = s.video!.currentTime, x = swarm.head.index, k = x.findLastIndex(([at]) => at <= t), [t0, b0] = x[k], [t1, b1] = x[k + 1];
		return [Math.floor(swarm.headByte()! / 2 ** 20), Math.floor((b0 + ((t - t0) / (t1 - t0)) * (b1 - b0)) / 2 ** 20)];
	});
	const { page: ana, link } = await start(browser, 'Ana', mkv);
	await video(ana).evaluate((v: HTMLVideoElement) => { v.currentTime = 40; });
	await expect.poll(() => playable(ana, 40)).toBe(true);
	const bo = await joinAs(browser, link, 'Bo');
	await filmArrives(bo);
	for (const at of [40, 100]) {
		if (at !== 40) await video(ana).evaluate((v: HTMLVideoElement, at) => { v.currentTime = at; }, at);
		await expect.poll(() => playable(bo, at), { timeout: 30_000 }).toBe(true);
		const [piece, indexed] = await head(bo);
		expect(Math.abs(piece - indexed)).toBeLessThanOrEqual(1);
	}
});

// A guest's player reads a Matroska film's Cues at its first seek. On a slow link, a seek coming while it does (the room's,
// or its own aim moving on) would cut that read short, and the player would never read them again: it would seek from
// then on by reading every cluster up to where it lands, minutes of a big film through the swarm. Here the Cues come 6 s
// after they are asked for, and the room seeks meanwhile: the guest plays at the new position without that scan.
test('a room seek while a guest\'s Matroska Cues are on their way leaves it seeking by them, not reading the film up to there', async ({ browser }) => {
	test.setTimeout(180_000);
	const mkv = join(directory, 'film.mkv'), CUES_MS = 6000, TO = 100;
	execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=640x360:r=30', '-t', '150', '-c:v', 'libx264', '-preset', 'ultrafast', '-b:v', '2M', '-g', '60', '-pix_fmt', 'yuv420p', mkv]);
	const playable = (page: Page, at: number) => video(page).evaluate((v: HTMLVideoElement, at) => !v.seeking && v.readyState >= 3 && Math.abs(v.currentTime - at) < 1, at);
	const { page: ana, link } = await start(browser, 'Ana', mkv);
	await video(ana).evaluate((v: HTMLVideoElement) => { v.currentTime = 40; });
	await expect.poll(() => playable(ana, 40)).toBe(true);
	const bo = await (await browser.newContext()).newPage();
	await bo.goto(link);
	await bo.getByLabel('Your name').waitFor();
	// The film's last piece (its Cues) arrives CUES_MS after it is first asked for; the video's reads are kept.
	await bo.evaluate(async (CUES_MS) => {
		const path = performance.getEntriesByType('resource').filter((e) => new URL(e.name).pathname.endsWith('/swarm.ts')).at(-1)!.name;
		const { Swarm } = await import(/* @vite-ignore */ path);
		const w = window as unknown as { reads: [number, number, boolean][]; delayed: boolean }, frame = Swarm.prototype.frame, read = Swarm.prototype.read;
		w.reads = [];
		w.delayed = false;
		let end = -2;
		Swarm.prototype.frame = function (n: unknown, lane: unknown, b: ArrayBuffer) {
			const dv = new DataView(b), r = dv.getUint32(0), i = dv.getUint32(4), p = this.pending.get(`${r}:${i}`);
			const wait = p && r === 1 && i === this.count(1) - 1 ? p.born + CUES_MS - performance.now() : 0;
			if (wait > 0) { w.delayed = true; setTimeout(() => frame.call(this, n, lane, b), wait); return true; }
			return frame.call(this, n, lane, b);
		};
		// The reads that start a request of their own: not the paused player's read-ahead going on. (Before the swarm was
		// told which read is a request's first, any that doesn't follow the last.)
		Swarm.prototype.read = function (r: number, start: number, to: number, first?: boolean) {
			if (r === 1) w.reads.push([Math.floor(start / 2 ** 20), performance.now(), (first ?? true) && start !== end + 1]);
			if (r === 1) end = Math.min(to, (Math.floor(start / 2 ** 20) + 1) * 2 ** 20 - 1);
			return read.call(this, r, start, to, first);
		};
	}, CUES_MS);
	await bo.getByLabel('Your name').fill('Bo');
	await bo.getByRole('button', { name: 'Join' }).click();
	await filmArrives(bo);
	await bo.waitForTimeout(1000); // the join's seek under way, its Cues not yet here
	const seekAt = await bo.evaluate(() => performance.now());
	await video(ana).evaluate((v: HTMLVideoElement, at) => { v.currentTime = at; }, TO);
	await expect.poll(() => playable(bo, TO), { timeout: CUES_MS + 15_000 }).toBe(true);
	// The requests the video opened after the room's seek short of the piece the film's index puts the keyframe before
	// TO in: the scan through the clusters up to there opens several.
	const [reads, delayed, target] = await inSession(bo, (s) => {
		const x = (s as unknown as { net: { swarm: { head: { index: [number, number][] } } } }).net.swarm.head.index, w = window as unknown as { reads: [number, number, boolean][]; delayed: boolean };
		return [w.reads, w.delayed, Math.floor(x.findLast(([t]) => t <= 100)![1] / 2 ** 20)] as const;
	});
	expect(delayed).toBe(true);
	expect(reads.some(([i, at]) => at > seekAt && i === target)).toBe(true);
	const early = [...new Set(reads.filter(([i, at, own]) => own && at > seekAt && i < target).map(([i]) => i))];
	expect(early, `requests opened at pieces: ${reads.filter(([, , own]) => own).map(([i]) => i).join(' ')}`).toEqual([]);
});

// A film with audio plays through mediabunny (selected-media.ts), whose reads for a seek join its read-ahead's request
// where they can, reading on to where the video lands, rather than open one of their own: they aren't a request's first
// read, which goes first. A guest's video seeking with the room counts as starved, so what it reads meanwhile is asked
// extra critical wherever it is, short of the swarm's head too.
test('a guest seeking with the room asks every piece its video reads meanwhile as extra critical, its player\'s read-ahead\'s too', async ({ browser }) => {
	test.setTimeout(180_000);
	const mp4 = join(directory, 'audio.mp4'), FROM = 30, TO = 120;
	execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=s=640x360:r=30', '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000', '-t', '150',
		'-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-b:v', '2M', '-g', '60', '-c:a', 'aac', '-b:a', '128k', '-movflags', '+faststart', mp4]);
	const playable = (page: Page, at: number) => video(page).evaluate((v: HTMLVideoElement, at) => !v.seeking && v.readyState >= 3 && Math.abs(v.currentTime - at) < 1, at);
	const { page: ana, link } = await start(browser, 'Ana', mp4);
	await video(ana).evaluate((v: HTMLVideoElement, at) => { v.currentTime = at; }, FROM);
	await expect.poll(() => playable(ana, FROM)).toBe(true);
	const bo = await joinAs(browser, link, 'Bo');
	await expect.poll(() => playable(bo, FROM), { timeout: 30_000 }).toBe(true);
	expect(await video(bo).evaluate((v: HTMLVideoElement) => v.src.startsWith('blob:'))).toBe(true); // through mediabunny
	// From here, each piece the video reads, whether it was asked extra critical, and whether the video was seeking then.
	await bo.evaluate(async () => {
		const path = performance.getEntriesByType('resource').filter((e) => new URL(e.name).pathname.endsWith('/swarm.ts')).at(-1)!.name;
		const { Swarm } = await import(/* @vite-ignore */ path);
		const w = window as unknown as { reads: [number, boolean, boolean][] }, read = Swarm.prototype.read, piece = Swarm.prototype.piece;
		const v = document.querySelector('video')!;
		let reading = false;
		w.reads = [];
		Swarm.prototype.read = function (r: number, start: number, end: number, first: boolean) {
			reading = r === 1;
			try { return read.call(this, r, start, end, first); } finally { reading = false; } // it asks for the piece before it awaits it
		};
		Swarm.prototype.piece = function (r: number, i: number, extraCritical?: boolean) {
			if (reading) w.reads.push([i, !!extraCritical, v.seeking]);
			reading = false;
			return piece.call(this, r, i, extraCritical);
		};
	});
	await video(ana).evaluate((v: HTMLVideoElement, at) => { v.currentTime = at; }, TO);
	await expect.poll(() => playable(bo, TO), { timeout: 30_000 }).toBe(true);
	const seeking = (await bo.evaluate(() => (window as unknown as { reads: [number, boolean, boolean][] }).reads)).filter(([, , s]) => s);
	expect(seeking.length).toBeGreaterThan(0);
	expect(seeking.filter(([, x]) => !x).map(([i]) => i), `pieces read while seeking: ${seeking.map(([i, x]) => `${i}${x ? '*' : ''}`).join(' ')}`).toEqual([]);
});

// The guest's seek waits for a Matroska film's Cues, buffering where it aims meanwhile: joining one mid-play takes no
// longer than joining the same film as an MP4, but for the Cues' pieces.
test('a guest joining a Matroska film mid-play comes in as soon as one joining it as an MP4, but for its Cues', async ({ browser }) => {
	test.setTimeout(240_000);
	const encode = ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=640x360:r=30', '-t', '150', '-c:v', 'libx264', '-preset', 'ultrafast', '-b:v', '2M', '-g', '60', '-pix_fmt', 'yuv420p'];
	const mkv = join(directory, 'film.mkv'), mp4 = join(directory, 'film.mp4');
	execFileSync('ffmpeg', [...encode, mkv]);
	execFileSync('ffmpeg', [...encode, '-movflags', '+faststart', mp4]);
	/** Ms from a guest's join to it playing in step with the room, and from its swarm having the meta to holding the Cues. */
	const comeIn = async (film: string) => {
		const { page: ana, link } = await start(browser, 'Ana', film);
		await ana.getByRole('button', { name: 'Play', exact: true }).click();
		await expect.poll(() => time(ana), { timeout: 15_000 }).toBeGreaterThan(5);
		const bo = await (await browser.newContext()).newPage();
		await bo.goto(link);
		await bo.getByLabel('Your name').waitFor();
		await bo.evaluate(async () => {
			const path = performance.getEntriesByType('resource').filter((e) => new URL(e.name).pathname.endsWith('/swarm.ts')).at(-1)!.name;
			const { Swarm } = await import(/* @vite-ignore */ path);
			const w = window as unknown as { cuesMs: number | null }, index = Swarm.prototype.index;
			w.cuesMs = null;
			Swarm.prototype.index = function (...a: unknown[]) {
				index.apply(this, a);
				const t = performance.now(), poll = setInterval(() => { if (this.holdsCues()) { w.cuesMs = performance.now() - t; clearInterval(poll); } }, 10);
			};
		});
		const joined = Date.now();
		await bo.getByLabel('Your name').fill('Bo');
		await bo.getByRole('button', { name: 'Join' }).click();
		await expect.poll(async () => !(await paused(bo)) && (await apart(ana, bo)) < 0.6, { timeout: JOINED_MS + 15_000 }).toBe(true);
		const took = Date.now() - joined, cues = await bo.evaluate(() => (window as unknown as { cuesMs: number | null }).cuesMs);
		await Promise.all([ana.context().close(), bo.context().close()]);
		return { took, cues: cues ?? 0 };
	};
	const m = await comeIn(mp4), k = await comeIn(mkv);
	console.log(`came in: MP4 ${m.took} ms; Matroska ${k.took} ms, its Cues held ${Math.round(k.cues)} ms after its meta`);
	// Runs of either film come in about 2.7 s or 3.7 s after joining, the second run of a test more often the later: the
	// Matroska film goes second, and may land a second later.
	expect(k.took).toBeLessThanOrEqual(m.took + k.cues + 1500);
});

// The containers a film comes in: the same 150 s of H.264 and AAC (VP9 and Opus in WebM), a keyframe every 2 s, as
// ffmpeg writes each. Where a player finds what it needs to seek differs: MP4's and MOV's sample tables (`moov`) at the
// start or the end; a fragmented MP4's fragments, indexed by a `sidx` at its start, an `mfra` at its end, or neither;
// a WebM's Cues at its end, or none, as a live recording leaves it (ffmpeg's `-live`: no Cues, no duration). With its
// audio, a guest plays the film through mediabunny (selected-media.ts) reading the stream URL, not the browser's own
// demuxer, which the video-only Matroska films above go through.
const CONTAINERS: Record<string, { ext: string; args: string[] }> = {
	'an MP4 with its moov first': { ext: 'mp4', args: ['-movflags', '+faststart'] },
	'an MP4 with its moov last': { ext: 'mp4', args: [] },
	'a fragmented MP4 with an mfra': { ext: 'mp4', args: ['-movflags', 'frag_keyframe+empty_moov'] },
	// Its samples placed from their moof (default_base_moof): ffmpeg 9 places them from the file's start, then moves the
	// fragments on to put the sidx first, and every player reads the wrong bytes.
	'a fragmented MP4 with a sidx and an mfra': { ext: 'mp4', args: ['-movflags', 'frag_keyframe+empty_moov+default_base_moof+global_sidx'] },
	'a fragmented MP4 with neither sidx nor mfra': { ext: 'mp4', args: ['-movflags', 'frag_keyframe+empty_moov+skip_trailer'] },
	'a MOV with its moov first': { ext: 'mov', args: ['-movflags', '+faststart'] },
	'a MOV with its moov last': { ext: 'mov', args: [] },
	'a WebM with Cues': { ext: 'webm', args: [] },
	'a WebM without Cues': { ext: 'webm', args: ['-live', '1'] }
};
/** The film in that container, and the piece a player reads first to play from `at` s (ffprobe's packet positions): the
 * keyframe before `at` (80 ms before, in a film with Opus, for its preroll); in an MP4 or MOV, the audio at that
 * keyframe's time if it comes earlier, and in a fragmented one the moof before either, which says where their samples
 * are. Less 128 KiB: mediabunny reads from up to 2 × 64 KiB before what it needs. */
function containerFilm(name: string) {
	const { ext, args } = CONTAINERS[name], path = join(directory, `${name.replaceAll(' ', '-')}.${ext}`);
	const codecs = ext === 'webm' ? ['-c:v', 'libvpx-vp9', '-deadline', 'realtime', '-cpu-used', '8', '-row-mt', '1', '-c:a', 'libopus']
		: ['-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-c:a', 'aac'];
	execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=s=640x360:r=30', '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000',
		'-t', '150', ...codecs, '-b:v', '2M', '-g', '60', '-b:a', '128k', ...args, path]);
	const packets = (stream: string) => execFileSync('ffprobe', ['-v', 'error', '-select_streams', stream, '-show_entries', 'packet=pts_time,pos,flags', '-of', 'csv=p=0', path], { encoding: 'utf8' })
		.trim().split('\n').map((l) => l.split(',')).map(([t, pos, flags]) => ({ t: Number(t), pos: Number(pos), key: flags.startsWith('K') }));
	const v = packets('v'), a = packets('a'), preroll = ext === 'webm' ? 0.08 : 0, moofs: number[] = [];
	if (ext !== 'webm') {
		const fd = openSync(path, 'r'), size = statSync(path).size, h = Buffer.alloc(16);
		for (let p = 0, len = 0; p + 8 <= size; p += len) {
			readSync(fd, h, 0, 16, p);
			len = h.readUInt32BE(0) === 1 ? Number(h.readBigUInt64BE(8)) : h.readUInt32BE(0) || size - p;
			if (len < 8) break;
			if (h.toString('latin1', 4, 8) === 'moof') moofs.push(p);
		}
		closeSync(fd);
	}
	const first = (at: number) => {
		const key = v.findLast((p) => p.key && p.t <= at - preroll + 0.001)!;
		const pos = ext === 'webm' ? key.pos : Math.min(key.pos, a.findLast((p) => p.t <= key.t + 0.001)!.pos);
		return (moofs.findLast((m) => m < pos) ?? pos) - 128 * 1024;
	};
	return { path, piece: (at: number) => Math.floor(first(at) / 2 ** 20) };
}
/** From now on, the video's reads in this page: [piece, when, whether it starts a request of its own, when the request it
 * is in was opened], and when the video seeks. With `lateMs`, the film's last piece arrives that long after it is first
 * asked for. */
const watchReads = (page: Page, lateMs = 0) => page.evaluate(async (lateMs) => {
	const path = performance.getEntriesByType('resource').filter((e) => new URL(e.name).pathname.endsWith('/swarm.ts')).at(-1)!.name;
	const { Swarm } = await import(/* @vite-ignore */ path);
	const w = window as unknown as { reads: [number, number, boolean, number][]; delayed: boolean; seeks: number[] }, frame = Swarm.prototype.frame, read = Swarm.prototype.read;
	w.reads = [];
	w.delayed = false;
	w.seeks = [];
	document.addEventListener('seeking', () => w.seeks.push(performance.now()), true);
	if (lateMs) Swarm.prototype.frame = function (n: unknown, lane: unknown, b: ArrayBuffer) {
		const dv = new DataView(b), r = dv.getUint32(0), i = dv.getUint32(4), p = this.pending.get(`${r}:${i}`);
		const wait = p && r === 1 && i === this.count(1) - 1 ? p.born + lateMs - performance.now() : 0;
		if (wait > 0) { w.delayed = true; setTimeout(() => frame.call(this, n, lane, b), wait); return true; }
		return frame.call(this, n, lane, b);
	};
	let end = -2;
	const requests = new Map<number, number>(); // the byte each open request reads on from → when it was opened
	Swarm.prototype.read = function (r: number, start: number, to: number, first: boolean) {
		if (r === 1) {
			const opened = first ? performance.now() : requests.get(start) ?? -1, next = Math.min(to, (Math.floor(start / 2 ** 20) + 1) * 2 ** 20 - 1) + 1;
			requests.delete(start);
			if (next <= to) requests.set(next, opened);
			w.reads.push([Math.floor(start / 2 ** 20), performance.now(), first && start !== end + 1, opened]);
			end = next - 1;
		}
		return read.call(this, r, start, to, first);
	};
}, lateMs);
const reads = (page: Page) => page.evaluate(() => (window as unknown as { reads: [number, number, boolean, number][] }).reads);
const seeks = (page: Page) => page.evaluate(() => (window as unknown as { seeks: number[] }).seeks);
/** The pieces short of `piece` that requests the video opened after `since` read: a scan through the film, in one request
 * or many, from short of where it lands. (A request opened before, reading on, is the player's read-ahead, which
 * mediabunny keeps up after a seek; a seek it serves, reading on to where the video lands, isn't counted here.) */
const readsShort = async (page: Page, since: number, piece: number) =>
	[...new Set((await reads(page)).filter(([i, , , opened]) => opened > since && i < piece).map(([i]) => i))];
const playableAt = (page: Page, at: number) => video(page).evaluate((v: HTMLVideoElement, at) => !v.seeking && v.readyState >= 3 && Math.abs(v.currentTime - at) < 1, at);
const now = (page: Page) => page.evaluate(() => performance.now());
/** The film's index and Cues as the guest's swarm has them from the meta, and whether its video plays through
 * MediaSource (a blob: URL). */
const tables = (page: Page) => inSession(page, (s) => {
	const swarm = (s as unknown as { net: { swarm: { head: { index: unknown[] | null }; cues: { range: [number, number] } | null } } }).net.swarm;
	return { index: swarm.head.index?.length ?? 0, cues: swarm.cues?.range ?? null, mse: s.video!.src.startsWith('blob:') };
});
/** A room with a film in `name` paused at FROM s, and a guest about to join it, its reads watched. */
async function pausedRoom(browser: Browser, name: string, FROM: number, lateMs = 0) {
	const film = containerFilm(name);
	const { page: ana, link } = await start(browser, 'Ana', film.path);
	await video(ana).evaluate((v: HTMLVideoElement, at) => { v.currentTime = at; }, FROM);
	await expect.poll(() => playableAt(ana, FROM)).toBe(true);
	const bo = await (await browser.newContext()).newPage();
	await bo.goto(link);
	await bo.getByLabel('Your name').fill('Bo');
	await watchReads(bo, lateMs);
	return { film, ana, bo };
}

for (const name of Object.keys(CONTAINERS)) {
	// A guest joining a paused room mid-film plays where it is, and again after the room seeks on, without reading the film
	// up to either place: a player that can't find where a time is in the file reads it from the start (a scan).
	test(`a guest joining a paused film in ${name} plays mid-film and after a seek, reading nothing short of where it lands`, async ({ browser }) => {
		test.setTimeout(150_000);
		const FROM = 40, TO = 100, { film, ana, bo } = await pausedRoom(browser, name, FROM);
		const joined = await now(bo);
		await bo.getByRole('button', { name: 'Join' }).click();
		await expect.poll(() => playableAt(bo, FROM), { timeout: 30_000, intervals: [100] }).toBe(true);
		// Once the video seeks to where the room is: what it read of the film's start before, opening it, is left out.
		const cameIn = await now(bo), joinShort = await readsShort(bo, (await seeks(bo))[0] ?? joined, film.piece(FROM));
		await video(ana).evaluate((v: HTMLVideoElement, at) => { v.currentTime = at; }, TO);
		await expect.poll(() => playableAt(bo, TO), { timeout: 20_000, intervals: [100] }).toBe(true);
		const seeked = await now(bo), seekShort = await readsShort(bo, cameIn, film.piece(TO));
		console.log(JSON.stringify({ name, ...await tables(bo), joinMs: Math.round(cameIn - joined), seekMs: Math.round(seeked - cameIn), joinShort, seekShort,
			requests: (await reads(bo)).filter(([, , own]) => own).map(([i]) => i).join(' ') }));
		expect(joinShort, `pieces read short of ${FROM} s`).toEqual([]);
		expect(seekShort, `pieces read short of ${TO} s`).toEqual([]);
	});

	// The race the Matroska Cues had (above): the film's last piece is slow to come while the room seeks. A film whose
	// player reads its end to open it (a moov last, an mfra, Cues) opens only once it is here.
	test(`a room seek while the last piece of a film in ${name} is on its way leaves the guest playing there without a scan`, async ({ browser }) => {
		test.setTimeout(150_000);
		const LATE_MS = 6000, FROM = 40, TO = 100, { film, ana, bo } = await pausedRoom(browser, name, FROM, LATE_MS);
		const joined = await now(bo);
		await bo.getByRole('button', { name: 'Join' }).click();
		await filmArrives(bo);
		await bo.waitForTimeout(1000);
		const seekAt = await now(bo);
		await video(ana).evaluate((v: HTMLVideoElement, at) => { v.currentTime = at; }, TO);
		await expect.poll(() => playableAt(bo, TO), { timeout: LATE_MS + 15_000, intervals: [100] }).toBe(true);
		const done = await now(bo), short = await readsShort(bo, seekAt, film.piece(TO));
		console.log(JSON.stringify({ name, race: true, ...await tables(bo), delayed: await bo.evaluate(() => (window as unknown as { delayed: boolean }).delayed),
			arrivedMs: Math.round(seekAt - 1000 - joined), seekMs: Math.round(done - seekAt), short, requests: (await reads(bo)).filter(([, , own]) => own).map(([i]) => i).join(' ') }));
		expect(short, `pieces read short of ${TO} s`).toEqual([]);
	});
}

// The timeline's pictures (render/scrub-preview.ts) on a guest are drawn from what it has of the film. Here the film's
// last piece comes 45 s after it is asked for: until then the film's end shows its time alone, and the picture comes
// with the piece. The video reads nothing for any of it, and nobody seeks.
test('a guest\'s timeline shows pictures of the film from the pieces it has, and its video reads nothing for them', async ({ browser }) => {
	test.setTimeout(180_000);
	const LATE_MS = 45_000, END = 0.995;
	const { page: ana, link } = await start(browser, 'Ana');
	const bo = await (await browser.newContext()).newPage();
	await bo.goto(link);
	await bo.getByLabel('Your name').fill('Bo');
	await watchReads(bo, LATE_MS);
	await bo.getByRole('button', { name: 'Join' }).click();
	await filmArrives(bo);
	await giveControl(ana, 'Bo');
	const slider = bo.locator('media-time-slider'), preview = bo.locator('.scrub-preview');
	await expect(slider).not.toHaveAttribute('inert');
	const holds = (share: number) => inSession(bo, (s, share) => (s as unknown as { net: { swarm: { holdsAt(t: number): boolean } } }).net.swarm.holdsAt(share * s.video!.duration), share);
	const box = (await slider.boundingBox())!, at = (share: number) => bo.mouse.move(box.x + box.width * share, box.y + box.height / 2);
	const began = await now(bo), sought = (await seeks(bo)).length;
	// The film's end is not here, its last piece held back: the time shows, and no picture.
	await expect.poll(() => bo.evaluate(() => (window as unknown as { delayed: boolean }).delayed), { timeout: 20_000 }).toBe(true);
	await at(END);
	await expect(preview.locator('media-slider-value')).toHaveText(/^\d+:\d\d$/);
	await bo.waitForTimeout(1000);
	await expect(preview.locator('canvas')).toBeHidden();
	expect(await holds(END)).toBe(false);
	// The film's start, which the video plays from, is.
	await expect.poll(() => holds(0.03), { timeout: 20_000 }).toBe(true);
	await at(0.03);
	await expect(preview.locator('canvas')).toBeVisible();
	// Once the last piece has come, the end has its picture.
	await expect.poll(() => holds(END), { timeout: LATE_MS + 30_000 }).toBe(true);
	await at(0.5);
	await at(END);
	await expect(preview.locator('media-slider-value')).toHaveText(/^1:\d\d$/);
	await expect(preview.locator('canvas')).toBeVisible();
	const last = Math.floor((statSync(films[0]).size - 1) / 2 ** 20);
	expect((await reads(bo)).filter(([piece, when]) => when > began && piece >= last - 1), 'the video\'s reads of the film\'s end').toEqual([]);
	expect([(await seeks(bo)).length, await time(ana), await time(bo)]).toEqual([sought, 0, 0]);
});

// On a film whose bytes aren't where the average bitrate puts them, a guest joining mid-film comes in on time: its swarm
// asks for and counts the bytes the video really reads there.
test('a guest joining a VBR film mid-film comes in on time', async ({ browser }) => {
	test.setTimeout(120_000 + JOINED_MS);
	const { page: ana, link } = await start(browser, 'Ana', vbr);
	await ana.getByRole('button', { name: 'Play', exact: true }).click();
	await expect.poll(() => time(ana), { timeout: 15_000 }).toBeGreaterThan(5);
	const joined = Date.now();
	const bo = await joinAs(browser, link, 'Bo');
	await filmArrives(bo);
	await expect.poll(() => paused(bo), { timeout: (JOIN_LEAD + JOIN_BUFFER + 15) * 1000 }).toBe(false);
	console.log(`Bo came in ${((Date.now() - joined) / 1000).toFixed(1)} s after joining, at ${(await time(bo)).toFixed(1)} s of the film`);
	await expect.poll(() => apart(ana, bo), { timeout: 15_000 }).toBeLessThan(0.6);
});

test('a guest gets the film, follows playback, can be given control, and chats with film times', async ({ browser }) => {
	test.setTimeout(120_000 + 2 * JOINED_MS);
	const { page: ana, link } = await start(browser, 'Ana');
	const bo = await joinAs(browser, link, 'Bo');
	await filmArrives(bo);

	await ana.getByRole('button', { name: 'Play', exact: true }).click();
	await expect.poll(() => paused(bo), { timeout: JOINED_MS }).toBe(false);
	await expect.poll(() => apart(ana, bo), { timeout: 15_000 }).toBeLessThan(0.6);
	await expect(bo.locator('.subs-layer')).toContainText('Hello', { timeout: 10_000 + CUE * 1000 });
	await expect(rosterRow(ana, 'Bo')).toContainText('in step');

	// Without control the buttons are inert and Space does nothing; a pause made some other way doesn't take.
	await expect(bo.getByRole('button', { name: 'Pause', exact: true })).toHaveAttribute('inert');
	await bo.keyboard.press('Space');
	await video(bo).evaluate((v: HTMLVideoElement) => v.pause());
	await expect(bo.locator('.chat')).toContainText('given control');
	await expect.poll(() => paused(bo)).toBe(false);

	await bo.getByLabel('Message', { exact: true }).fill('salut');
	await bo.getByLabel('Message', { exact: true }).press('Enter');
	// Time, disc, name, text; clicking the disc hides the name.
	const msg = ana.locator('.chat .msg[data-id]').last();
	await expect(msg).toHaveText(/^\s*0:\d\d\s*Bo\s*salut\s*$/);
	await expect(msg.locator('.t')).not.toHaveClass(/other/); // this film's
	const [sent, on] = await inSession(ana, (s) => [s.chat.at(-1)!, s.film!.id] as const);
	expect(sent.film).toBe(on.slice(0, 8));
	expect(sent.t! * 1000).toBeCloseTo(Math.round(sent.t! * 1000), 6); // whole ms
	await msg.getByRole('button', { name: 'Bo' }).click();
	await expect(msg).toHaveText(/^\s*0:\d\d\s*salut\s*$/);

	// Given control, Bo seeks for everyone, and Ana's pause stops Bo at Ana's position.
	// Ana is told once what the control icon does.
	await expect(ana.getByRole('note')).toContainText('can’t control playback');
	await giveControl(ana, 'Bo');
	await expect(ana.getByRole('note')).toHaveCount(0);
	await expect(ana.getByRole('button', { name: 'Bo can control playback' })).toHaveAttribute('aria-pressed', 'true');
	await expect(bo.getByRole('button', { name: 'Pause', exact: true })).not.toHaveAttribute('inert');
	// Ana sees whose seek it was: Bo's disc bumps, wherever it appears.
	await ana.evaluate(() => {
		const w = window as unknown as { bumped: string[] };
		w.bumped = [];
		const animate = Element.prototype.animate;
		Element.prototype.animate = function (...a) { const who = this.closest('.who'); if (who) w.bumped.push(who.getAttribute('aria-label')!); return animate.apply(this, a); };
	});
	await video(bo).evaluate((v, at) => { v.currentTime = at; }, SEEK);
	await expect.poll(() => time(ana), { timeout: 20_000 }).toBeGreaterThan(SEEK);
	const bumped = await ana.evaluate(() => (window as unknown as { bumped: string[] }).bumped);
	expect(bumped.length).toBeGreaterThanOrEqual(2); // roster and message
	expect(new Set(bumped)).toEqual(new Set(['Bo']));
	await expect.poll(() => apart(ana, bo), { timeout: 15_000 }).toBeLessThan(0.6);
	await ana.getByRole('button', { name: 'Pause', exact: true }).click();
	await expect.poll(() => paused(bo)).toBe(true);
	await expect.poll(() => apart(ana, bo)).toBeLessThan(0.1);
});

test('a controller lets everyone control playback, people joining later too, and takes it back', async ({ browser }) => {
	test.setTimeout(150_000);
	const { page: ana, link } = await start(browser, 'Ana');
	const bo = await joinAs(browser, link, 'Bo');
	await expect(bo.getByRole('button', { name: 'Everyone', exact: true })).toBeDisabled();
	await ana.getByRole('button', { name: 'Everyone', exact: true }).click();
	const cy = await joinAs(browser, link, 'Cy');
	const play = (page: Page) => page.locator('media-play-button');
	for (const page of [bo, cy]) {
		await filmArrives(page);
		await expect(page.getByRole('button', { name: 'Everyone', exact: true })).toHaveAttribute('aria-pressed', 'true');
		await expect(play(page)).not.toHaveAttribute('inert');
	}
	await expect(ana.getByRole('button', { name: 'Cy can control playback' })).toBeDisabled();
	await bo.getByRole('button', { name: 'Everyone', exact: true }).click();
	await expect(ana.getByRole('button', { name: 'Everyone', exact: true })).toHaveAttribute('aria-pressed', 'false');
	await expect(play(cy)).toHaveAttribute('inert');
	await expect(play(bo)).not.toHaveAttribute('inert');
	await expect(ana.getByRole('button', { name: 'Bo can control playback' })).toBeEnabled();
});

const playButton = (page: Page) => page.locator('media-play-button');

test('control given to someone works at once, without waiting for a heartbeat, and taking it back stops them', async ({ browser }) => {
	test.setTimeout(120_000);
	const { page: ana, link } = await start(browser, 'Ana');
	const bo = await joinAs(browser, link, 'Bo');
	await filmArrives(bo);
	await expect.poll(() => neighbours(bo), { timeout: 20_000 }).toBe(1);
	await expect(playButton(bo)).toHaveAttribute('inert');
	await giveControl(ana, 'Bo');
	const given = Date.now();
	await expect(playButton(bo)).not.toHaveAttribute('inert', { timeout: 2000 });
	await bo.getByRole('button', { name: 'Play', exact: true }).click();
	await expect.poll(() => paused(ana), { timeout: 3000 }).toBe(false);
	expect(Date.now() - given).toBeLessThan(5000); // a heartbeat was 15 s
	await ana.getByRole('button', { name: 'Bo can control playback' }).click();
	await expect(playButton(bo)).toHaveAttribute('inert', { timeout: 2000 });
	await video(bo).evaluate((v: HTMLVideoElement) => v.pause());
	await expect(bo.locator('.chat')).toContainText('given control');
	await expect.poll(() => paused(bo)).toBe(false);
	await ana.waitForTimeout(1000);
	expect(await paused(ana)).toBe(false);
	await Promise.all([ana, bo].map(noControlCalls));
});

// A controller's statements count a second apart (state.ts): the second waits its turn rather than not counting, and the
// starter's Convex keeps what the room has.
test('control given to two people back to back reaches both, here and in what the starter keeps; so does taking it back', async ({ browser }) => {
	test.setTimeout(120_000);
	const { page: ana, link } = await startEmpty(browser, 'Ana');
	const bo = await joinAs(browser, link, 'Bo'), cy = await joinAs(browser, link, 'Cy');
	for (const name of ['Bo', 'Cy']) await expect(rosterRow(ana, name)).toBeVisible();
	// Whether Convex would vouch for them as a controller in Ana's later sessions: what she gave them is kept.
	const vouched = (page: Page) => inSession(page, async (s) => {
		const { api } = await import(/* @vite-ignore */ '/convex/_generated/api.js') as typeof import('../convex/_generated/api');
		const inside = s as unknown as { auth(): { peer: import('../convex/_generated/dataModel').Id<'cowatchPeers'>; secret: string }; as(): Promise<undefined> };
		return (await s.client.action(api.cowatch.attest, { ...inside.auth(), token: s.token, as: await inside.as() })) !== null;
	});
	const can = (name: string, on: boolean) => expect(ana.getByRole('button', { name: on ? `${name} can control playback` : `${name} can’t control playback` }))
		.toHaveAttribute('aria-pressed', String(on), { timeout: 3000 });
	expect([await vouched(bo), await vouched(cy)]).toEqual([false, false]);
	await giveControl(ana, 'Bo');
	await giveControl(ana, 'Cy');
	for (const name of ['Bo', 'Cy']) await can(name, true);
	for (const page of [bo, cy]) await expect.poll(() => inSession(page, (s) => s.canControl)).toBe(true);
	for (const page of [bo, cy]) await expect.poll(() => vouched(page)).toBe(true);
	await ana.getByRole('button', { name: 'Bo can control playback' }).click();
	await ana.getByRole('button', { name: 'Cy can control playback' }).click();
	for (const name of ['Bo', 'Cy']) await can(name, false);
	for (const page of [bo, cy]) await expect.poll(() => inSession(page, (s) => s.canControl)).toBe(false);
	for (const page of [bo, cy]) await expect.poll(() => vouched(page)).toBe(false);
	await Promise.all([ana, bo, cy].map(noControlCalls));
});

test('a grant Convex fails to give is asked for once more, then its error is shown', async ({ browser }) => {
	test.setTimeout(60_000);
	const { page: ana } = await startEmpty(browser, 'Ana');
	const [tries, notice] = await inSession(ana, async (s) => {
		const inside = s as unknown as { vouch(j: { control: boolean; everyone: boolean }, created: boolean): Promise<void> };
		let tries = 0;
		s.client.action = (async () => { tries++; throw Object.assign(new Error('refused'), { data: { code: 'cowatch.notInSession', params: {} } }); }) as typeof s.client.action;
		await inside.vouch({ control: true, everyone: false }, false);
		return [tries, s.notice];
	});
	expect([tries, notice]).toEqual([2, 'You are no longer in this session.']);
});

// Signed by its author, who has no control: held a while for a grant that never comes, then dropped. With it, a frame that
// isn't a record and a record whose signature is another's.
test('a forged pause from a peer without control is ignored, and the session and link carry on', async ({ browser }) => {
	test.setTimeout(120_000 + JOINED_MS);
	const { page: ana, link } = await start(browser, 'Ana');
	const bo = await joinAs(browser, link, 'Bo');
	await filmArrives(bo);
	await expect.poll(() => neighbours(bo), { timeout: 20_000 }).toBe(1);
	await ana.getByRole('button', { name: 'Play', exact: true }).click();
	await expect.poll(() => paused(bo), { timeout: JOINED_MS }).toBe(false);
	const anaKey = await inSession(ana, (s) => s.me!);
	await inSession(bo, async (s, to) => {
		const { sign } = await import(/* @vite-ignore */ '/src/lib/cowatch/room/wire.ts') as typeof import('../src/lib/cowatch/room/wire');
		type Packed = { link: { sendPacked(b: Uint8Array): void } };
		const inside = s as unknown as { roomId: Uint8Array; signer: CryptoKey; links: { peers: Map<string, Packed>; send(p: Packed, r: unknown): boolean } };
		const p = inside.links.peers.get(to)!, at = Math.round(s.now());
		const pause = await sign(inside.roomId, inside.signer, { author: s.me!, seq: at, at, body: { kind: 'playback', paused: true, pos: 1, rate: 1, seek: true, start: at } });
		inside.links.send(p, pause);
		p.link.sendPacked(new Uint8Array([3, 0xff, 1, 2]));
		inside.links.send(p, { ...pause, seq: at + 1, body: { ...pause.body, pos: 2 } });
	}, anaKey);
	await ana.waitForTimeout(2000);
	expect(await inSession(ana, (s) => [s.room!.paused, s.room!.acted?.peer])).toEqual([false, anaKey]);
	expect(await paused(ana)).toBe(false);
	expect(await neighbours(ana)).toBe(1);
	await say(bo, 'still here');
	await said(ana, 'still here');
	await ana.getByRole('button', { name: 'Pause', exact: true }).click();
	await expect.poll(() => paused(bo)).toBe(true);
	await Promise.all([ana, bo].map(noControlCalls));
});

test('the source leaves and comes back while the film\'s on: others keep the film and room state, and it opens the file again', async ({ browser }) => {
	test.setTimeout(180_000 + JOINED_MS);
	const { page: ana, link } = await start(browser, 'Ana');
	const guests = [await joinAs(browser, link, 'Bo'), await joinAs(browser, link, 'Cy')];
	for (const page of guests) await filmArrives(page);
	await ana.getByRole('button', { name: 'Play', exact: true }).click();
	for (const page of guests) await expect.poll(() => paused(page), { timeout: JOINED_MS }).toBe(false);
	const [key, film] = await inSession(ana, (s) => [s.me, s.film!.id]);
	await ana.goto(`${base()}/watch`); // leaving, with a goodbye
	for (const page of guests) await expect(rosterRow(page, 'Ana')).toHaveCount(0, { timeout: 5000 });
	await ana.waitForTimeout(3000);
	for (const page of guests) {
		expect(await inSession(page, (s) => [s.film?.id, s.room?.paused, s.room?.peers.length])).toEqual([film, false, 2]);
		expect(await neighbours(page)).toBe(1); // each other
		expect(await paused(page)).toBe(false);
	}
	await ana.goto(link);
	await expect(ana.getByText('You put this film on.')).toBeVisible({ timeout: 15_000 });
	expect(await inSession(ana, (s) => [s.me, s.film?.id, s.room?.paused])).toEqual([key, film, false]);
	await ana.locator('input[type=file][accept^="video/"]').setInputFiles(films[0]);
	await expect.poll(() => video(ana).evaluate((v: HTMLVideoElement) => v.readyState)).toBeGreaterThanOrEqual(2);
	for (const page of guests) await expect(rosterRow(page, 'Ana')).toContainText('has the film', { timeout: 10_000 });
	await expect.poll(() => apart(ana, guests[0]), { timeout: 30_000 }).toBeLessThan(0.6);
	await ana.getByRole('button', { name: 'Pause', exact: true }).click(); // still a controller
	for (const page of guests) await expect.poll(() => paused(page), { timeout: 10_000 }).toBe(true);
	await Promise.all([ana, ...guests].map(noControlCalls));
});

test('a film changes while someone is joining: they end on the new film', async ({ browser }) => {
	test.setTimeout(150_000);
	const { page: ana, link } = await start(browser, 'Ana');
	const first = await inSession(ana, (s) => s.film!.id);
	await ana.getByText('Choose the video').locator('input[type=file]').setInputFiles(films[1]);
	await expect(ana.getByRole('button', { name: 'Play the file' })).toBeVisible();
	const cy = await joinAs(browser, link, 'Cy');
	await expect.poll(() => inSession(cy, (s) => s?.film?.id ?? null), { timeout: 20_000 }).toBe(first);
	await ana.getByRole('button', { name: 'Play the file' }).click();
	await expect(cy.locator('h1')).toHaveText('second.mp4', { timeout: 30_000 });
	const second = await inSession(ana, (s) => s.film!.id);
	expect(second).not.toBe(first);
	await expect.poll(() => video(cy).evaluate((v: HTMLVideoElement) => v.readyState), { timeout: 45_000 }).toBeGreaterThanOrEqual(2);
	expect(await inSession(cy, (s) => [s.film?.id, s.link])).toEqual([second, 'connected']);
	await Promise.all([ana, cy].map(noControlCalls));
});

test('a starter returning on another browser gets control from Convex\'s grant', async ({ browser }) => {
	test.setTimeout(150_000);
	const { page: ana, link } = await start(browser, 'Ana');
	const bo = await joinAs(browser, link, 'Bo');
	await filmArrives(bo);
	await expect(rosterRow(bo, 'Bo')).toContainText('full seed', { timeout: 60_000 });
	const identity = await ana.evaluate(() => localStorage.getItem('local-identity'));
	await ana.close(); // nobody left who could give it
	await expect(rosterRow(bo, 'Ana')).toHaveCount(0, { timeout: 5000 });
	const context = await browser.newContext();
	await context.addInitScript(countCalls);
	await context.addInitScript((id) => localStorage.setItem('local-identity', id!), identity);
	const again = await context.newPage();
	await again.goto(link);
	await again.getByLabel('Your name').fill('Ana');
	await again.getByRole('button', { name: 'Join' }).click();
	await filmArrives(again);
	await expect.poll(() => inSession(again, (s) => s.canControl), { timeout: 10_000 }).toBe(true);
	const rooted = (page: Page) => inSession(page, (s) => {
		const root = (s.state as unknown as { o: { root: string } }).o.root;
		return s.state!.records().some((r) => r.author === root && r.body.kind === 'grant' && r.body.subject === s.me);
	});
	expect(await rooted(again)).toBe(true);
	expect(await rooted(bo)).toBe(false);
	await again.getByRole('button', { name: 'Play', exact: true }).click();
	await expect.poll(() => paused(bo), { timeout: JOINED_MS }).toBe(false);
	await Promise.all([again, bo].map(noControlCalls));
});

test('the chat runs beside the picture and its controls, and the page keeps to a phone\'s width', async ({ browser }, testInfo) => {
	const { page: ana, link } = await start(browser, 'Ana');
	const bo = await joinAs(browser, link, 'Bo');
	await filmArrives(bo);
	await bo.setViewportSize({ width: 1600, height: 1000 });
	await bo.emulateMedia({ colorScheme: 'dark' });
	const picture = (await bo.locator('.viewport').boundingBox())!;
	const controls = (await bo.locator('.controls').boundingBox())!;
	const chat = (await bo.locator('.side').boundingBox())!;
	expect(chat.x).toBeGreaterThanOrEqual(picture.x + picture.width);
	expect(controls.x + controls.width).toBeLessThanOrEqual(chat.x);
	expect(chat.y).toBe(picture.y);
	expect(chat.y + chat.height).toBeCloseTo(controls.y + controls.height, 0);
	await bo.getByLabel('Message', { exact: true }).fill('Wide enough now');
	await bo.getByLabel('Message', { exact: true }).press('Enter');
	await expect(ana.locator('.chat')).toContainText('Wide enough now');
	await bo.screenshot({ path: testInfo.outputPath('chat-beside.png') });
	await bo.setViewportSize({ width: 320, height: 720 });
	expect(await bo.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test('a guest gets the whole film while nobody plays it, and keeps it on disk for a day', async ({ browser }) => {
	test.setTimeout(120_000);
	const { page: ana, link } = await start(browser, 'Ana');
	// Bo's browser has pieces of two other films: one used an hour ago, one two days ago.
	const bo = await (await browser.newContext()).newPage();
	await bo.goto(`${base()}/watch`);
	await bo.evaluate(async () => {
		const root = await navigator.storage.getDirectory();
		for (const [name, ago] of [['cowatch-recent', 3_600_000], ['cowatch-old', 2 * 86_400_000]] as const) {
			const dir = await root.getDirectoryHandle(name, { create: true });
			const w = await (await dir.getFileHandle('used', { create: true })).createWritable();
			await w.write(String(Date.now() - ago));
			await w.close();
		}
	});
	await bo.goto(link);
	await bo.getByLabel('Your name').fill('Bo');
	await bo.getByRole('button', { name: 'Join' }).click();
	await filmArrives(bo);

	const pieces = Math.ceil(statSync(films[0]).size / (1 << 20));
	const disk = () => bo.evaluate(async () => {
		const root = await navigator.storage.getDirectory();
		const out: Record<string, number> = {};
		for await (const [name, dir] of (root as unknown as { entries(): AsyncIterable<[string, FileSystemDirectoryHandle]> }).entries()) {
			out[name] = 0;
			for await (const key of (dir as unknown as { keys(): AsyncIterable<string> }).keys()) if (key.startsWith('1:')) out[name]++;
		}
		return out;
	});
	const film = async () => Object.entries(await disk()).find(([n]) => !['cowatch-recent', 'cowatch-old'].includes(n));
	await expect.poll(async () => (await film())?.[1], { timeout: 30_000 }).toBe(pieces);
	expect(await paused(ana)).toBe(true);
	await expect(rosterRow(ana, 'Bo')).toContainText('in step', { timeout: 10_000 });
	await expect(rosterRow(ana, 'Bo')).toContainText('full seed', { timeout: 10_000 });
	await expect(rosterRow(bo, 'Bo')).toContainText('full seed');
	await expect.poll(async () => Object.keys(await disk()).sort()).toEqual([(await film())![0], 'cowatch-recent'].sort());

	// Back after a reload, Bo still has it all.
	await bo.reload();
	await filmArrives(bo);
	await expect.poll(async () => (await film())?.[1]).toBe(pieces);
	await expect(rosterRow(ana, 'Bo')).toContainText('full seed', { timeout: 10_000 });
	await expect(rosterRow(bo, 'Bo')).toContainText('full seed');
});

test('someone joining while the film plays comes in without stopping anyone', async ({ browser }) => {
	test.setTimeout(120_000 + JOINED_MS);
	const { page: ana, link } = await start(browser, 'Ana');
	await ana.getByRole('button', { name: 'Play', exact: true }).click();
	await expect.poll(() => paused(ana)).toBe(false);
	// Let the scheduled room start settle before attributing any pause to the new guest.
	await expect.poll(() => time(ana)).toBeGreaterThan(1);
	await video(ana).evaluate((v: HTMLVideoElement) => v.addEventListener('pause', () => (v.dataset.paused = 'yes')));
	const cy = await joinAs(browser, link, 'Cy');
	await filmArrives(cy);
	await expect.poll(() => paused(cy), { timeout: JOINED_MS }).toBe(false);
	await expect.poll(() => apart(ana, cy), { timeout: 15_000 }).toBeLessThan(0.6);
	await expect(video(ana)).not.toHaveAttribute('data-paused');
});

test('a peer behind the room plays on to a pause point and stops there', async ({ browser }) => {
	test.setTimeout(120_000);
	const { page: ana, link } = await start(browser, 'Ana');
	const bo = await joinAs(browser, link, 'Bo');
	await filmArrives(bo);
	await ana.getByRole('button', { name: 'Play', exact: true }).click();
	// Equal initial timestamps do not mean Bo has finished joining the running room.
	await expect.poll(() => paused(ana), { timeout: 30_000 }).toBe(false);
	await expect.poll(() => paused(bo), { timeout: 30_000 }).toBe(false);
	await expect.poll(() => time(bo)).toBeGreaterThan(1);
	await expect.poll(() => apart(ana, bo), { timeout: 30_000 }).toBeLessThan(0.6);
	// Bo's video stalls for 2 s, as if its buffer ran dry: it falls behind and stays behind, under the 3 s from which it
	// would come in again at the room's position (follower.ts CATCH_UP).
	await video(bo).evaluate((v: HTMLVideoElement) => {
		v.addEventListener('pause', (e) => e.stopImmediatePropagation(), { capture: true, once: true });
		const play = v.play;
		v.play = () => Promise.resolve();
		v.pause();
		setTimeout(() => (v.play = play), 2000);
	});
	await expect.poll(async () => (await time(ana)) - (await time(bo)), { timeout: 10_000 }).toBeGreaterThan(1.5);
	await expect(rosterRow(ana, 'Bo')).toContainText('s behind');
	await bo.waitForTimeout(1500);
	expect((await time(ana)) - (await time(bo))).toBeGreaterThan(1.5);
	// Ana pauses: Bo plays on to Ana's position, then stops there.
	await ana.getByRole('button', { name: 'Pause', exact: true }).click();
	await expect.poll(() => paused(ana)).toBe(true);
	await expect.poll(() => paused(bo), { timeout: 10_000 }).toBe(true);
	// Bo stops where Ana paused (it seeks there once it reaches it), however late each was sampled.
	await expect.poll(() => apart(ana, bo), { timeout: 5_000 }).toBeLessThan(0.15);
	await expect(rosterRow(ana, 'Bo')).toContainText('in step');
});

test('everyone gets the film when some pairs can’t connect', async ({ browser }) => {
	test.setTimeout(180_000);
	const { page: ana, link } = await start(browser, 'Ana');
	const guests: Page[] = [];
	for (let i = 1; i <= 2; i++) {
		const g = await joinAs(browser, link, `G${i}`);
		await filmArrives(g);
		guests.push(g);
	}
	for (const g of guests) await expect(rosterRow(ana, g === guests[0] ? 'G1' : 'G2')).toContainText('full seed', { timeout: 60_000 });
	// From now on nobody can connect to Ana (relay candidates only, and there's no relay): the guests who come later
	// get the film through the guests.
	await ana.evaluate(() => {
		const Native = RTCPeerConnection;
		window.RTCPeerConnection = class extends Native {
			constructor(config?: RTCConfiguration) { super({ ...config, iceTransportPolicy: 'relay' }); }
		} as typeof RTCPeerConnection;
	});
	for (let i = 3; i <= 4; i++) {
		const g = await joinAs(browser, link, `G${i}`);
		await filmArrives(g);
		guests.push(g);
	}
	await ana.getByRole('button', { name: 'Play', exact: true }).click();
	for (const g of guests) await expect.poll(() => paused(g), { timeout: 30_000 }).toBe(false);
	for (const g of guests) await expect.poll(() => apart(ana, g), { timeout: 15_000 }).toBeLessThan(0.8);
});

test('after a reload, the film’s source comes back as itself and opens the file again', async ({ browser }) => {
	test.setTimeout(120_000);
	const { page: ana, link } = await start(browser, 'Ana');
	const bo = await joinAs(browser, link, 'Bo');
	await filmArrives(bo);
	await ana.reload();
	await expect(ana.getByText('You put this film on.')).toBeVisible({ timeout: 15_000 });
	await ana.locator('input[type=file][accept^="video/"]').setInputFiles(films[0]);
	await expect.poll(() => video(ana).evaluate((v: HTMLVideoElement) => v.readyState)).toBeGreaterThanOrEqual(2);
	await expect(rosterRow(ana, 'Bo')).toHaveCount(1);
	await ana.getByRole('button', { name: 'Play', exact: true }).click(); // still a controller
	await expect.poll(() => paused(bo), { timeout: 30_000 }).toBe(false);
});

// It makes no room link either, so nobody hears from it, nor it from them, and it knows of no film (the spec accepts this).
test('a guest who can only connect through a relay is told why', async ({ browser }) => {
	test.setTimeout(120_000);
	const { page: ana, link } = await start(browser, 'Ana');
	// Relay candidates only, and there's no relay: as behind a NAT that can't be hole-punched.
	const nat = await joinAs(browser, link, 'Nat', () => {
		const Native = RTCPeerConnection;
		window.RTCPeerConnection = class extends Native {
			constructor(config?: RTCConfiguration) { super({ ...config, iceTransportPolicy: 'relay' }); }
		} as typeof RTCPeerConnection;
	});
	await expect(nat.getByRole('heading', { name: 'Couldn’t connect to anyone in this session' })).toBeVisible({ timeout: 75_000 });
	await expect(nat.getByText('Someone who controls this session can bring one saved on their account.')).toBeVisible();
	await nat.getByText('Connection diagnostics', { exact: true }).click();
	const report = JSON.parse((await nat.locator('.diagnostics pre').textContent())!);
	expect(report.failure.stage).toBe('ice');
	// What failed is a code in the diagnostics, in no language; the viewer reads the paragraph for its stage.
	expect(report.failure.code).toMatch(/^[A-Za-z.]+$/);
	expect(report.failure).not.toHaveProperty('message');
	await expect(nat.locator('.notice [role=alert]')).toHaveText(/no working network path was established/);
	expect(report.connections[0].remote.host + report.connections[0].remote.srflx).toBeGreaterThan(0);
	expect(report.relays).toBe(0);
	expect(['stable', 'varies', 'unknown']).toContain(report.mapping);
	expect(JSON.stringify(report)).not.toContain(new URL(link).searchParams.get('cowatch'));
	expect(JSON.stringify(report)).not.toMatch(/a=ice-pwd|a=fingerprint|candidate:|10\.1\.|127\.0\.0\.1/);
	await nat.context().grantPermissions(['clipboard-read', 'clipboard-write']);
	await nat.getByRole('button', { name: 'Copy diagnostics', exact: true }).click();
	expect(JSON.parse(await nat.evaluate(() => navigator.clipboard.readText()))).toEqual(report);
	expect(await neighbours(nat)).toBe(0);
	await expect(rosterRow(ana, 'Nat')).toHaveCount(0);
});

test('a guest reconnects when its neighbour closes during the learnsub transfer', async ({ browser }) => {
	test.setTimeout(90_000);
	const { page: ana, link } = await start(browser, 'Ana');
	const guest = await joinAs(browser, link, 'Guest', () => {
		const Native = RTCPeerConnection;
		let interrupted = false;
		window.RTCPeerConnection = class extends Native {
			createDataChannel(label: string, options?: RTCDataChannelInit) {
				const dc = super.createDataChannel(label, options);
				dc.addEventListener('message', (e: MessageEvent) => {
					if (interrupted || !(e.data instanceof ArrayBuffer) || new DataView(e.data).getUint32(0) !== 0) return;
					interrupted = true;
					e.stopImmediatePropagation();
					this.close();
				}, { capture: true });
				return dc;
			}
		} as typeof RTCPeerConnection;
	});
	await filmArrives(guest);
	await expect.poll(async () => JSON.parse((await guest.locator('.diagnostics pre').textContent())!).connections.length).toBeGreaterThanOrEqual(2);
});

test('a viewer can receive a film as answerer when it cannot create offers', async ({ browser }) => {
	test.setTimeout(90_000);
	const { page: ana, link } = await start(browser, 'Ana');
	const bo = await joinAs(browser, link, 'Bo', () => {
		RTCPeerConnection.prototype.createOffer = async () => { throw new DOMException('Injected offer-role failure', 'OperationError'); };
	});
	await filmArrives(bo);
	const report = JSON.parse((await bo.locator('.diagnostics pre').textContent())!);
	expect(report.connections.some((r: { role: string; stage: string }) => r.role === 'answerer' && r.stage === 'transfer')).toBe(true);
	await ana.getByRole('button', { name: 'Play', exact: true }).click();
	await expect.poll(() => time(bo), { timeout: 15_000 }).toBeGreaterThan(1);
});

test('a fully cached viewer survives source departure and reload, then supplies a new viewer', async ({ browser }) => {
	test.setTimeout(120_000);
	const { page: ana, link } = await start(browser, 'Ana');
	const bo = await joinAs(browser, link, 'Bo');
	await filmArrives(bo);
	await giveControl(ana, 'Bo');
	await expect(rosterRow(bo, 'Bo')).toHaveAttribute('data-seed', 'true', { timeout: 30_000 });
	await ana.close();
	await expect(rosterRow(bo, 'Ana')).toHaveCount(0);
	await bo.reload(); // alone: it has the film and its control from what the browser saved
	await filmArrives(bo);
	await expect(rosterRow(bo, 'Bo')).toHaveAttribute('data-seed', 'true', { timeout: 15_000 });
	// Expire just this peer's presence while keeping its browser/swarm alive, as after a sleeping tab resumes.
	await bo.evaluate(async () => {
		// Reuse Vite's actual versioned module, not a second singleton imported without its HMR query.
		const sessionPath = performance.getEntriesByType('resource').filter((e) => new URL(e.name).pathname.endsWith('/session.svelte.ts')).at(-1)!.name;
		const apiPath = '/convex/_generated/api.js';
		const { cowatch } = await import(/* @vite-ignore */ sessionPath) as typeof import('../src/lib/cowatch/session.svelte');
		const { api } = await import(/* @vite-ignore */ apiPath) as typeof import('../convex/_generated/api');
		const s = cowatch.session as unknown as { client: import('convex/browser').ConvexClient;
			auth: () => { peer: import('../convex/_generated/dataModel').Id<'cowatchPeers'>; secret: string } };
		await s.client.mutation(api.cowatch.leaveNow, s.auth());
	});
	await expect(rosterRow(bo, 'Bo')).toHaveAttribute('data-seed', 'true', { timeout: 15_000 });
	const cy = await joinAs(browser, link, 'Cy');
	await filmArrives(cy);
	await expect(rosterRow(cy, 'Bo')).toContainText('full seed');
	await bo.getByRole('button', { name: 'Play', exact: true }).click();
	await expect.poll(() => time(cy), { timeout: 15_000 }).toBeGreaterThan(1);
	await video(cy).evaluate((v: HTMLVideoElement) => { v.currentTime = 30; });
	await expect.poll(() => video(cy).evaluate((v: HTMLVideoElement) => !v.seeking && v.readyState >= 2), { timeout: 15_000 }).toBe(true);
	await expect(cy.getByText('Whoever put this film on has left: it plays on as far as it’s buffered')).toHaveCount(0);
});

test('a bio shows, its web addresses links, to whoever clicks its author’s name or mark', async ({ browser }) => {
	test.setTimeout(120_000);
	const { page: ana, link } = await start(browser, 'Ana');
	const bo = await (await browser.newContext()).newPage();
	await bo.goto(link);
	await bo.getByLabel('Your name').fill('Bo');
	await bo.getByLabel('Bio').fill('Films and tea.\nMore at https://example.org/bo. javascript:alert(1)');
	await bo.getByRole('button', { name: 'Join' }).click();
	await rosterRow(ana, 'Bo').locator('.name').click();
	const card = ana.getByRole('dialog', { name: 'Bo' });
	await expect(card).toContainText('Films and tea.');
	await expect(card.getByRole('link')).toHaveCount(1);
	await expect(card.getByRole('link')).toHaveAttribute('href', 'https://example.org/bo');
	await expect(card.getByRole('link')).toHaveAttribute('rel', 'nofollow ugc noopener noreferrer');
	await ana.screenshot({ path: 'test-results/bio-card.png' });
	await card.getByRole('button', { name: 'Close' }).click();
	await expect(card).toHaveCount(0);
	await rosterRow(ana, 'Bo').locator('.who').click();
	await expect(ana.getByRole('dialog', { name: 'Bo' })).toContainText('Films and tea.');
});

test('a name and mark chosen once are kept in the browser and used in the next session without asking', async ({ browser }) => {
	test.setTimeout(120_000);
	const { page: ana, link } = await start(browser, 'Ana');
	const context = await browser.newContext();
	const bo = await context.newPage();
	await bo.goto(link);
	await bo.getByLabel('Your name').fill('Bo');
	await turnTo(bo, 'Colour', 200);
	const aim = bo.getByRole('slider', { name: 'Which way the colour faces' }), box = (await aim.boundingBox())!;
	await aim.click({ position: { x: 2, y: box.height / 2 + 0.5 } }); // a click just off leftwards holds to it
	await turnTo(bo, 'Second colour strength', 80);
	await bo.getByRole('button', { name: 'Join' }).click();
	const boRow = rosterRow(ana, 'Bo');
	await expect(boRow.locator('.who .mark-coloured')).toHaveAttribute('style', /var\(--mark-chroma\) 200\)/);
	await expect(boRow.locator('.who g')).toHaveAttribute('transform', 'rotate(-180)');
	await expect(boRow.locator('.who .mark-shade')).toHaveAttribute('style', /var\(--mark-shade-chroma\) 200\) 80%/);
	// A second session, in a new tab of the same browser: straight in, as Bo, with the same mark.
	const { page: cy, link: other } = await start(browser, 'Cy');
	const again = await context.newPage();
	await again.goto(other);
	await expect(again.getByLabel('Your name')).toHaveCount(0);
	const row = rosterRow(cy, 'Bo');
	await expect(row.locator('.who g')).toHaveAttribute('transform', 'rotate(-180)');
	// Changing it in a session shows everyone.
	await again.getByRole('button', { name: 'Change your name or mark' }).click();
	await again.getByLabel('Your name').fill('Bob');
	await expect(rosterRow(cy, 'Bob')).toHaveCount(1);
});

test('the chat is pushed up from the bottom, in low motion fills from the top and wraps, scrolls up as an ordinary log, scrolling over it with nothing to see scrolls the page, and the people list rings each disc, goes compact and hides', async ({ browser }) => {
	test.setTimeout(120_000);
	const { page: ana } = await start(browser, 'Ana');
	const log = ana.locator('.chatlog');
	const lowMotion = ana.getByRole('button', { name: 'low motion' });
	const say = async (t: string) => {
		await ana.getByLabel('Message', { exact: true }).fill(t);
		await ana.getByLabel('Message', { exact: true }).press('Enter');
		await expect(log.locator('.msg[data-id]', { hasText: t })).toHaveCount(1);
		await ana.waitForTimeout(500); // a peer's messages are at least 500ms apart
	};
	/** Where each message is in the view, newest last. */
	const tops = () => log.evaluate((l) => [...l.querySelectorAll('.msg[data-id]')].map((m) => Math.round(m.getBoundingClientRect().top - l.getBoundingClientRect().top)));
	const frames = () => ana.evaluate(async () => { await new Promise(requestAnimationFrame); await new Promise(requestAnimationFrame); });
	/** How far the newest message's bottom is above the log's. */
	const under = () => log.evaluate((l) => Math.round(l.getBoundingClientRect().bottom - [...l.querySelectorAll('.msg[data-id]')].at(-1)!.getBoundingClientRect().bottom));
	// By default the newest message is at the bottom, pushing the rest up.
	await say('pushed');
	await expect.poll(under).toBe(0);
	await say('pushed again');
	await expect.poll(under).toBe(0);
	// In low motion, a chat that doesn't fill yet has nothing to scroll: the page scrolls instead.
	await lowMotion.click();
	await expect(lowMotion).toHaveAttribute('aria-pressed', 'true');
	await say('first');
	expect(await log.evaluate((l) => l.scrollHeight <= l.clientHeight)).toBe(true);
	// Until it fills, messages stack from the top like an ordinary log, without wrapping, even once the log is laid
	// out afresh (here, for a change in its height).
	await say('second');
	for (let i = 0; i < 3; i++) await ana.getByRole('button', { name: /1 here/ }).click(); // compact, hidden, listed again
	await say('third');
	await frames();
	const [a, b, c] = await tops();
	expect(a).toBe(0); // 'pushed', now at the top
	expect(b).toBeGreaterThan(a);
	expect(c).toBeGreaterThan(b);
	// Fill it and go on: the newest messages wrap to the top, and what was on screen doesn't move when one comes in.
	const newest: number[] = [];
	for (let i = 1; i <= 30; i++) {
		const before = await tops();
		await say(`message ${i}`);
		await frames();
		const after = await tops();
		newest.push(after.at(-1)!);
		if (after.at(-1) !== 0) expect(after.slice(0, -1).slice(-3)).toEqual(before.slice(-3)); // not a wrap
	}
	expect(newest.some((t, i) => i > 0 && t < newest[i - 1])).toBe(true); // a real wrap, not one at the end of a cycle
	// Scrolling up moves it all down together from where it is; back down, it's as it was.
	const bottom = await tops();
	await log.hover();
	await ana.mouse.wheel(0, -100);
	await expect.poll(async () => (await tops()).at(-1)! - bottom.at(-1)!).toBeGreaterThan(0);
	const moved = (await tops()).map((t, i) => t - bottom[i]);
	expect(new Set(moved.map(Math.round)).size).toBe(1);
	await ana.mouse.wheel(0, 5000);
	await expect.poll(tops).toEqual(bottom);
	// Scrolled up past the copy of the screen from before, it goes: back down, there's clear space under the newest.
	expect(await log.locator('.shot .msg').count()).toBeGreaterThan(0);
	await ana.mouse.wheel(0, -5000);
	await expect(log.locator('.shot .msg')).toHaveCount(0);
	await ana.mouse.wheel(0, 5000);
	const free = await log.evaluate((l) => Math.min(200, l.clientHeight / 2));
	await expect.poll(() => log.evaluate((l) => l.getBoundingClientRect().bottom - [...l.querySelectorAll('.msg[data-id]')].at(-1)!.getBoundingClientRect().bottom))
		.toBeCloseTo(free, -0.5); // within a pixel: the log scrolls by whole pixels
	// Out of low motion, it's an ordinary log again, the newest at the bottom.
	await lowMotion.click();
	await expect(log.locator('.rest')).toHaveCount(0);
	await expect.poll(under).toBe(0);
	await say('pushed last');
	await expect.poll(under).toBe(0);
	// The people list: each disc ringed by how much of what's left of the film they have (the source: all of it); compact,
	// just the ringed discs; then hidden.
	await expect(ana.locator('.roster li .ring circle:not(.track)')).toHaveAttribute('stroke-dasharray', '100 100');
	await ana.getByRole('button', { name: /1 here/ }).click();
	await expect(ana.locator('.roster.compact li .ring')).toHaveCount(1);
	await expect(ana.locator('.roster.compact li b')).toHaveCount(0);
	await ana.getByRole('button', { name: /1 here/ }).click();
	await expect(ana.locator('.roster')).toHaveCount(0);
});

test('a controller can drop a video anywhere on the page to put it on, and a guest without control can\'t', async ({ browser }) => {
	test.setTimeout(120_000);
	const { page: ana, link } = await start(browser, 'Ana');
	const bo = await joinAs(browser, link, 'Bo');
	await filmArrives(bo);
	const dropOn = async (page: Page) => {
		const dataTransfer = await page.evaluateHandle(() => {
			const d = new DataTransfer();
			d.items.add(new File([new Uint8Array(1 << 16)], 'third.mp4', { type: 'video/mp4' }));
			return d;
		});
		const heading = page.locator('h1'); // outside the player
		await heading.dispatchEvent('dragover', { dataTransfer });
		await heading.dispatchEvent('drop', { dataTransfer });
	};
	await dropOn(bo);
	await dropOn(ana);
	await expect(ana.locator('.prompt').getByText('third.mp4', { exact: true })).toBeVisible();
	await expect(ana.getByRole('button', { name: 'Play the file' })).toBeVisible();
	await expect(bo.locator('.prompt')).toHaveCount(0);
});

test('with nothing on yet, a video dropped on the chat or anywhere on the page goes on as on the player', async ({ browser }) => {
	test.setTimeout(120_000);
	const { page: ana } = await startEmpty(browser, 'Ana');
	await expect(ana.getByText('Nothing’s on yet.')).toBeVisible();
	const dataTransfer = await ana.evaluateHandle(() => {
		const d = new DataTransfer();
		d.items.add(new File([new Uint8Array(1 << 16)], 'third.mp4', { type: 'video/mp4' }));
		return d;
	});
	const heading = ana.getByText('Nothing’s on yet.'); // outside the chat
	await heading.dispatchEvent('dragover', { dataTransfer });
	await expect(ana.locator('.dragging')).toHaveCount(1);
	await heading.dispatchEvent('drop', { dataTransfer });
	await expect(ana.locator('.prompt').getByText('third.mp4', { exact: true })).toBeVisible();
	await expect(ana.getByRole('button', { name: 'Play the file' })).toBeVisible();
});

test('a controller puts another film on mid-session, and a guest without control can\'t', async ({ browser }) => {
	test.setTimeout(120_000);
	const { page: ana, link } = await start(browser, 'Ana');
	const bo = await joinAs(browser, link, 'Bo');
	await filmArrives(bo);
	await expect(bo.getByText('Choose the video')).toHaveCount(0);
	// Bo drops a video on his: nothing to put on. (Checked below, once Ana's search has given his pick time to show.)
	const dataTransfer = await bo.evaluateHandle(() => {
		const d = new DataTransfer();
		d.items.add(new File([new Uint8Array(1 << 16)], 'third.mp4', { type: 'video/mp4' }));
		return d;
	});
	await video(bo).dispatchEvent('dragover', { dataTransfer });
	await expect(bo.locator('.dragging')).toHaveCount(0);
	await video(bo).dispatchEvent('drop', { dataTransfer });
	// Marked, so the waits below are on the second film's videos, not on the first's.
	for (const page of [ana, bo]) await video(page).evaluate((v: HTMLVideoElement) => { v.dataset.first = ''; });

	await ana.getByText('Choose the video').locator('input[type=file]').setInputFiles(films[1]);
	await expect(ana.locator('.prompt').getByText('second.mp4', { exact: true })).toBeVisible();
	await expect(ana.getByRole('button', { name: 'Play the file' })).toBeVisible();
	await ana.getByRole('button', { name: 'Search the archive' }).click();
	await expect(ana.getByText('No learnsub in the archive matches this file.')).toBeVisible({ timeout: 30_000 });
	await expect(ana.getByRole('button', { name: 'Search the archive' })).toHaveCount(0);
	await expect(bo.getByRole('button', { name: 'Play the file' })).toHaveCount(0);

	await ana.getByRole('button', { name: 'Play the file' }).click();
	for (const page of [ana, bo]) await expect(page.locator('h1')).toHaveText('second.mp4', { timeout: 30_000 });
	const next = [ana, bo].map((page) => page.locator('video:not([data-first])'));
	for (const shown of next) await expect.poll(() => shown.evaluate((v: HTMLVideoElement) => v.readyState), { timeout: 45_000 }).toBeGreaterThanOrEqual(2);
	// Ready and still paused at 0 a while later: put on paused, not just a new video that hasn't started.
	await ana.waitForTimeout(2000);
	for (const shown of next) expect(await shown.evaluate((v: HTMLVideoElement) => [v.paused, v.currentTime])).toEqual([true, 0]);
});
