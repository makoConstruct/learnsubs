import { test, expect, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { assembleTimings, type Layers } from '../src/lib/learnsub/layers';
import { englishUi } from './english-ui';
import { fakeEntry } from './fake-entry';

// A translation stored in two scripts (layers-second-script.json, which the pipeline writes): the player reads it in
// Latin until the viewer switches. Run against a development server with PLAYWRIGHT_TEST_BASE_URL set.
let directory: string, film: string;
const fixture = JSON.parse(readFileSync(new URL('../src/lib/render/fixtures/layers-second-script.json', import.meta.url), 'utf8'));
const timings = () => assembleTimings({ lang: 'ja', source: fixture.layers.source, translations: structuredClone(fixture.layers.translations) } as Layers);
const base = () => { if (!process.env.PLAYWRIGHT_TEST_BASE_URL) throw new Error('Set PLAYWRIGHT_TEST_BASE_URL'); return process.env.PLAYWRIGHT_TEST_BASE_URL; };
const shots = process.env.SECOND_SCRIPT_SHOTS; // a folder for a screenshot of each script, when set

test.beforeAll(() => {
	directory = mkdtempSync(join(tmpdir(), 'learnsubs-second-script-'));
	film = join(directory, 'test.mp4');
	execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'color=c=0x182330:s=640x360:r=30', '-t', '6', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', film]);
	if (shots) mkdirSync(shots, { recursive: true });
});
test.afterAll(() => rmSync(directory, { recursive: true, force: true }));
test.beforeEach(async ({ page }) => englishUi(page));

async function open(page: Page, learnsub: object) {
	const errors: string[] = [];
	page.on('pageerror', (e) => errors.push(e.message));
	await fakeEntry(page, film, learnsub, { lang: 'ja', minutes: 1 });
	await page.setViewportSize({ width: 1280, height: 900 });
	await page.goto(`${base()}/watch?entry=1`);
	await page.locator('input[type=file][accept^="video/"]').setInputFiles(film);
	await expect.poll(() => page.locator('video').evaluate((v: HTMLVideoElement) => v.readyState)).toBeGreaterThanOrEqual(2);
	await page.locator('video').evaluate((v: HTMLVideoElement) => { v.pause(); v.currentTime = 1.5; });
	return errors;
}

test('a translation stored in two scripts is read in Latin, and in its stored script once the viewer switches', async ({ page }) => {
	const errors = await open(page, timings());
	const choice = page.getByLabel('Latin script');
	await expect(choice).toBeChecked();
	await expect(page.getByText('Ljubav', { exact: true }).first()).toBeVisible();
	await expect(page.getByText('Љубав', { exact: true })).toHaveCount(0);
	if (shots) await page.screenshot({ path: join(shots, 'player-latin.png'), fullPage: true });
	await choice.uncheck();
	await expect(page.getByText('Љубав', { exact: true }).first()).toBeVisible();
	await expect(page.getByText('Ljubav', { exact: true })).toHaveCount(0);
	if (shots) await page.screenshot({ path: join(shots, 'player-cyrillic.png'), fullPage: true });
	// The choice is kept: the same learnsub opened again is read as it was left.
	await page.reload();
	await page.locator('input[type=file][accept^="video/"]').setInputFiles(film);
	await expect(page.getByLabel('Latin script')).not.toBeChecked();
	expect(errors).toEqual([]);
});

test('a translation stored in one script has no switch', async ({ page }) => {
	const plain = timings();
	delete plain.translations[0].scripts;
	const errors = await open(page, plain);
	await expect(page.getByText('Љубав', { exact: true }).first()).toBeVisible();
	await expect(page.getByLabel('Latin script')).toHaveCount(0);
	expect(errors).toEqual([]);
});
