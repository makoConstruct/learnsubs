import { test, expect, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Timings } from '../src/lib/learnsub/versions';
import { englishUi } from './english-ui';
import { fakeEntry } from './fake-entry';

// An entry with a source and no translation: as one is while its job makes the translations, or for good once a job that
// made none has ended. Run against a development server with PLAYWRIGHT_TEST_BASE_URL set (fake-entry.ts patches it).
let directory: string, film: string;
const cues: Timings['source']['cues'] = [[2000, 5000, 'unused'], [7000, 10000, 'unused']];
// The entry's source, from a learnsub whose translation isn't served (fakeEntry's `translations: false`).
const timings: Timings = {
	format: 'learnsub-timings', version: 3, lang: 'fr',
	source: { cues, texts: ['Bonjour', 'Merci'] },
	translations: [{ kind: 'subtitles', language: 'de', cues, texts: ['Hallo', 'Danke'], units: [
		{ start: 2, end: 5, src: [[0, [0, 7], 3, 3.5]], tr: [[0, [0, 5]]], influence: [[1]] },
		{ start: 7, end: 10, src: [[1, [0, 5], 8, 8.5]], tr: [[1, [0, 5]]], influence: [[1]] }
	] }]
};
const base = () => { if (!process.env.PLAYWRIGHT_TEST_BASE_URL) throw new Error('Set PLAYWRIGHT_TEST_BASE_URL'); return process.env.PLAYWRIGHT_TEST_BASE_URL; };

test.beforeAll(() => {
	directory = mkdtempSync(join(tmpdir(), 'learnsubs-source-only-'));
	film = join(directory, 'test.mp4');
	execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'color=c=0x182330:s=640x360:r=30', '-t', '12', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', film]);
});
test.afterAll(() => rmSync(directory, { recursive: true, force: true }));

/** The page's uncaught errors and console errors, from here on. */
function errorsOf(page: Page) {
	const errors: string[] = [];
	page.on('pageerror', (e) => errors.push(e.message));
	page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
	return errors;
}

test.beforeEach(async ({ page }) => englishUi(page));
const sourceOnly = (page: Page, making = false) => fakeEntry(page, film, timings, { lang: 'fr', minutes: 1, translations: false, making });
async function open(page: Page) {
	await page.setViewportSize({ width: 1280, height: 900 });
	await page.goto(`${base()}/watch?entry=1`);
	await page.locator('input[type=file][accept^="video/"]').setInputFiles(film);
	await expect.poll(() => page.locator('video').evaluate((v: HTMLVideoElement) => v.readyState)).toBeGreaterThanOrEqual(2);
}

test('/watch plays a source with no translation as its video, with a gloss in the viewer\'s language on offer', async ({ page }, testInfo) => {
	const errors = errorsOf(page);
	await sourceOnly(page);
	await open(page);
	await expect(page.getByText('This learnsub has no English translation yet.')).toBeVisible();
	await expect(page.getByRole('button', { name: 'Add a gloss in English' })).toBeVisible();
	await page.getByRole('button', { name: 'Play', exact: true }).click();
	await expect.poll(() => page.locator('video').evaluate((v: HTMLVideoElement) => v.currentTime)).toBeGreaterThan(0.5);
	// Nothing of the source's text is shown as subtitles: there's no translation to pair it with.
	await page.locator('video').evaluate((v: HTMLVideoElement) => { v.pause(); v.currentTime = 3; });
	await expect(page.getByText('Bonjour')).toHaveCount(0);
	await expect(page.locator('.error')).toHaveCount(0);
	if (process.env.SCREENSHOTS) await page.screenshot({ path: join(process.env.SCREENSHOTS, 'watch-source-only.png'), fullPage: true });
	await testInfo.attach('watch', { body: await page.screenshot({ fullPage: true }), contentType: 'image/png' });
	expect(errors).toEqual([]);
});

test('while the job that made the source is still going, /watch says the translation is missing and offers none to add', async ({ page }) => {
	const errors = errorsOf(page);
	await sourceOnly(page, true);
	await open(page);
	await expect(page.getByText('This learnsub has no English translation yet.')).toBeVisible();
	await expect(page.getByRole('button', { name: /^Add a gloss/ })).toHaveCount(0);
	await expect(page.getByRole('button', { name: 'Add a gloss in another language' })).toHaveCount(0);
	await expect(page.getByLabel('Translated into')).toHaveCount(0);
	await expect(page.getByRole('button', { name: 'Add translation subtitles from this video' })).toHaveCount(0);
	await expect(page.locator('.error')).toHaveCount(0);
	expect(errors).toEqual([]);
});

// The entry's translation in the viewer's language (English), as its job publishes it.
const english: Timings = { ...timings, translations: [{ ...timings.translations[0], language: 'en', texts: ['Hello', 'Thanks'], units: [
	{ start: 2, end: 5, src: [[0, [0, 7], 3, 3.5]], tr: [[0, [0, 5]]], influence: [[1]] },
	{ start: 7, end: 10, src: [[1, [0, 5], 8, 8.5]], tr: [[1, [0, 6]]], influence: [[1]] }
] }] };
/** The layers the page has fetched so far: one for a source alone, and one more for each translation with it. */
function layersFetched(page: Page) {
	const fetched: string[] = [];
	page.on('request', (r) => { if (r.url().includes('/fake-entry-layer/')) fetched.push(r.url().split('/').at(-1)!); });
	return fetched;
}

test('when the job ends with the translation published, /watch shows the learnsub with it, without a reload', async ({ page }) => {
	const errors = errorsOf(page), fetched = layersFetched(page);
	const entry = await fakeEntry(page, film, english, { lang: 'fr', minutes: 1, translations: false, making: true });
	await open(page);
	await expect(page.getByText('This learnsub has no English translation yet.')).toBeVisible();
	await page.locator('video').evaluate((v: HTMLVideoElement) => { v.currentTime = 3; v.dataset.sameElement = 'yes'; });
	await expect(page.locator('.subs-layer')).toHaveCount(0);
	expect(fetched).toEqual(['0']);
	// Convex publishes the translation and ends the job: the page is told by its subscription.
	await entry.set({ translations: true, making: false });
	await expect(page.locator('.subs-layer')).toContainText('Hello');
	await expect(page.locator('.subs-layer')).toContainText('Bonjour');
	await expect(page.getByText('This learnsub has no English translation yet.')).toHaveCount(0);
	// What is offered is what is really missing: a gloss in another language, and none in the one just published.
	await expect(page.getByRole('button', { name: 'Add a gloss in English' })).toHaveCount(0);
	await expect(page.getByRole('button', { name: 'Add a gloss in another language' })).toBeVisible();
	// The same video, where it was: the layers were swapped in under the player, and opened again once.
	expect(await page.locator('video').evaluate((v: HTMLVideoElement) => [v.dataset.sameElement, v.currentTime])).toEqual(['yes', 3]);
	await page.waitForTimeout(500);
	expect(fetched).toEqual(['0', '0', '1']);
	await page.getByRole('button', { name: 'Play', exact: true }).click();
	await expect.poll(() => page.locator('video').evaluate((v: HTMLVideoElement) => v.currentTime)).toBeGreaterThan(3.3);
	await expect(page.locator('.error')).toHaveCount(0);
	expect(errors).toEqual([]);
});

test('a translation published while the job is still going is shown at once, and the layers are opened once for each change', async ({ page }) => {
	const errors = errorsOf(page), fetched = layersFetched(page);
	const entry = await fakeEntry(page, film, english, { lang: 'fr', minutes: 1, translations: false, making: true });
	await open(page);
	await page.locator('video').evaluate((v: HTMLVideoElement) => { v.currentTime = 3; });
	await entry.set({ translations: true, making: true }); // the job's subtitles are published, its gloss still on its way
	await expect(page.locator('.subs-layer')).toContainText('Hello');
	await expect(page.getByRole('button', { name: /^Add a gloss/ })).toHaveCount(0); // none is offered while the job is going
	await page.waitForTimeout(500);
	expect(fetched).toEqual(['0', '0', '1']);
	await entry.set({ translations: true, making: false }); // the job ends
	await expect(page.getByRole('button', { name: 'Add a gloss in another language' })).toBeVisible();
	await expect(page.locator('.subs-layer')).toContainText('Hello');
	await page.waitForTimeout(500);
	expect(fetched).toEqual(['0', '0', '1', '0', '1']);
	expect(errors).toEqual([]);
});

test('when the job ends having published no translation, /watch offers the gloss it lacks', async ({ page }) => {
	const errors = errorsOf(page), fetched = layersFetched(page);
	const entry = await sourceOnly(page, true);
	await open(page);
	await expect(page.getByRole('button', { name: /^Add a gloss/ })).toHaveCount(0);
	await entry.set({ translations: false, making: false });
	await expect(page.getByRole('button', { name: 'Add a gloss in English' })).toBeVisible();
	await expect(page.getByText('This learnsub has no English translation yet.')).toBeVisible();
	await page.waitForTimeout(500);
	expect(fetched).toEqual(['0', '0']);
	await expect(page.locator('.error')).toHaveCount(0);
	expect(errors).toEqual([]);
});

test('its entry page and the listings show it with no translation, and no error', async ({ page }) => {
	const errors = errorsOf(page);
	await sourceOnly(page);
	await page.goto(`${base()}/entry/1`);
	await expect(page.locator('h1')).toHaveText('Fixture');
	await expect(page.locator('dd', { hasText: /^2 spoken$/ })).toBeVisible(); // its cues, and no translation's
	await page.goto(`${base()}/listings`);
	await expect(page.getByRole('link', { name: 'Fixture' })).toHaveAttribute('href', '/entry/1');
	await expect(page.locator('.error')).toHaveCount(0);
	expect(errors).toEqual([]);
});
