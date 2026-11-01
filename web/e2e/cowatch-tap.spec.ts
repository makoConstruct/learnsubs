import { test, expect, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startTap } from '../scripts/cowatch-tap-lib';
import { TAP_KEY } from '../src/lib/cowatch/tap-setting';
import { fakeEntry } from './fake-entry';

// Run against a development server with PLAYWRIGHT_TEST_BASE_URL set, and a Convex backend with the cowatch functions.
const TOKEN = 'e2e-token';
const timings = { format: 'learnsub-timings', version: 3, lang: 'fr', source: { cues: [[1000, 2000, 'unused']], texts: ['Bonjour'] },
	translations: [{ kind: 'subtitles', language: 'en', provenance: 'unknown', cues: [[1000, 2000, 'unused']], texts: ['Hello'],
		units: [{ start: 1, end: 2, src: [[0, [0, 7], 1.2, 1.5]], tr: [[0, [0, 5]]], influence: [[1]] }] }] };
let directory: string, film: string, out: string, tap: Awaited<ReturnType<typeof startTap>>;
const contexts: BrowserContext[] = [];

test.beforeAll(async () => {
	directory = mkdtempSync(join(tmpdir(), 'learnsubs-tap-'));
	film = join(directory, 'film.mp4');
	execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc=s=320x180:r=15', '-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=stereo', '-t', '40',
		'-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-movflags', '+faststart', film]);
});
test.afterAll(() => rmSync(directory, { recursive: true, force: true }));
test.beforeEach(async () => { out = mkdtempSync(join(directory, 'tap-')); tap = await startTap({ port: 0, token: TOKEN, out }); });
test.afterEach(async () => {
	for (const c of contexts.splice(0)) await c.close();
	await tap.close();
});

const base = () => process.env.PLAYWRIGHT_TEST_BASE_URL!;
const tapped = async (browser: Browser): Promise<Page> => {
	const context = await browser.newContext();
	contexts.push(context);
	await context.addInitScript(([key, value]) => localStorage.setItem(key, value), [TAP_KEY, JSON.stringify({ port: tap.port, token: TOKEN })]);
	return context.newPage();
};
const http = (path: string, init: RequestInit = {}) => fetch(`http://127.0.0.1:${tap.port}${path}`, { ...init, headers: { 'x-tap-token': TOKEN } }).then((r) => r.json());
const lines = () => readFileSync(join(out, 'tap.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));

for (const [mode, button] of [['mesh', 'Watch together (P2P mesh)'], ['tree', 'Watch together']]) test(`a ${mode} session, host and guest, streams to the collector, obeys a command, and keeps its secrets`, async ({ browser }) => {
	test.setTimeout(120_000);
	const host = await tapped(browser);
	await fakeEntry(host, film, timings);
	await host.goto(`${base()}/watch?entry=1`);
	await host.locator('input[type=file][accept^="video/"]').setInputFiles(film);
	await host.getByRole('button', { name: button, exact: true }).click();
	await host.getByLabel('Your name').fill('Ana');
	await host.getByRole('button', { name: 'Start the session' }).click();
	await expect(host).toHaveURL(/cowatch=/);
	const link = (await host.getByLabel('Session link').inputValue()).replace(/^https?:\/\/[^/]+/, base());

	const guest = await tapped(browser);
	await guest.goto(link);
	await guest.getByLabel('Your name').fill('Bo');
	await guest.getByRole('button', { name: 'Join' }).click();

	await expect.poll(async () => (await http('/state')).clients.length, { timeout: 30_000 }).toBe(2);
	// Said again when the film opens: the first may come before it.
	await expect.poll(async () => (await http('/state')).clients.map((c: { hello: { isSource: boolean; mode: string } }) => [c.hello.isSource, c.hello.mode]).sort(), { timeout: 30_000 }).toEqual([[false, mode], [true, mode]]);

	// The guest has a neighbour in its samples, and every report on the way, with who it is with.
	await expect.poll(async () => (await http('/last?kind=sample')).filter((s: { data?: { telemetry?: { links: unknown[] } } }) => s.data?.telemetry?.links.length).length, { timeout: 60_000 }).toBeGreaterThanOrEqual(1);
	const diagnostic = lines().find((l) => l.kind === 'diagnostic');
	expect(typeof diagnostic.data.peer).toBe('string');

	expect((await http('/cmd', { method: 'POST', body: JSON.stringify({ cmd: 'interval', ms: 500 }) })).sent).toBe(2);
	expect((await http('/cmd', { method: 'POST', body: JSON.stringify({ cmd: 'snapshot' }) })).sent).toBe(2);
	await expect.poll(() => lines().filter((l) => l.kind === 'ack').length).toBeGreaterThanOrEqual(4);
	const snapshot = lines().filter((l) => l.kind === 'snapshot').at(-1);
	expect(snapshot.data.peers.length).toBe(2);

	const secret = new URL(link).searchParams.get('cowatch')!;
	expect(secret.length).toBeGreaterThan(4);
	expect(readFileSync(join(out, 'tap.jsonl'), 'utf8')).not.toContain(secret);
});
