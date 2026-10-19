import { test, expect } from '@playwright/test';
import { createServer, type ViteDevServer } from 'vite';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createHash } from 'node:crypto';

let server: ViteDevServer, base: string, directory: string, video: string, audioVideo: string;
const words = ['First', 'sentence.', 'Second', 'sentence.', 'Third', 'sentence.', 'Fourth', 'sentence.'];
const texts = ['First sentence.', 'Second sentence.', 'Third sentence.', 'Fourth sentence.'];
const cues = texts.map((_, i) => [i * 4000, i * 4000 + 4000, 'unused']);
const timings = { format: 'learnsub-timings', version: 2, lang: 'en', source: { cues, texts }, translations: { english: { cues, texts, provenance: 'provided', units: [{ start: 0, end: 16,
	src: words.map((_, i) => [Math.floor(i / 2), i % 2 ? [texts[Math.floor(i / 2)].indexOf(' ') + 1, texts[Math.floor(i / 2)].length] : [0, words[i].length], i * 2, i * 2 + 1]),
	en: words.map((_, i) => [Math.floor(i / 2), i % 2 ? [texts[Math.floor(i / 2)].indexOf(' ') + 1, texts[Math.floor(i / 2)].length] : [0, words[i].length]]),
	influence: words.map((_, i) => words.map((_, j) => Number(i === j))) }] } } };
const upload = (data: unknown, name = 'scene.timings.json') => ({ name, mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(data)) });
test.beforeAll(async () => {
	directory = mkdtempSync(join(tmpdir(), 'learnsubs-lab-'));
	video = join(directory, 'scene.mp4');
	execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'color=s=320x180:r=24:d=17', '-c:v', 'libx264', video]);
	audioVideo = join(directory, 'two-tracks.mp4');
	execFileSync('ffmpeg', ['-v', 'error', '-i', video, '-f', 'lavfi', '-i', 'sine=frequency=440:duration=17', '-f', 'lavfi', '-i', 'sine=frequency=880:duration=17',
		'-map', '0:v', '-map', '1:a', '-map', '2:a', '-c:v', 'copy', '-c:a', 'aac', audioVideo]);
	server = await createServer({ configFile: resolve('lab/vite.config.ts'), server: { port: 0, hmr: false, ws: false } });
	await server.listen(); base = server.resolvedUrls!.local[0];
});
test.afterAll(async () => { await server?.close(); rmSync(directory, { recursive: true, force: true }); });

test('compares pages offline, seeks from diagnostics, and round-trips a reproducible experiment', async ({ page }) => {
	const errors: string[] = [], remote: string[] = [];
	page.on('pageerror', e => errors.push(e.message));
	page.on('request', r => { if (/^https?:/.test(r.url()) && !r.url().startsWith(base)) remote.push(r.url()); });
	await page.goto(base);
	const source = upload(timings);
	source.buffer = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), source.buffer]);
	await page.getByLabel('Timings file').setInputFiles(source);
	await expect(page.getByTestId('summary')).toContainText('1 group');
	await page.getByLabel('Duration target (seconds)').fill('4');
	await expect(page.getByTestId('summary')).toContainText('5 pages'); // final page includes renderer release padding
	await page.getByLabel('Video file').setInputFiles(video);
	await expect.poll(() => page.locator('video').evaluate((v: HTMLVideoElement) => v.readyState)).toBeGreaterThanOrEqual(2);
	await page.getByRole('button', { name: 'Inspect group 1' }).click();
	await expect(page.getByTestId('group-details')).toContainText('Source cues: 1, 2, 3, 4');
	await page.getByRole('button', { name: 'Go to page 2' }).click();
	await expect.poll(() => page.locator('video').evaluate((v: HTMLVideoElement) => v.currentTime)).toBe(2);
	await page.getByRole('combobox', { name: 'Preview', exact: true }).selectOption('original');
	await expect(page.getByTestId('video-preview')).toContainText('Fourth');
	await page.getByRole('combobox', { name: 'Preview', exact: true }).selectOption('pages');
	await expect(page.getByTestId('video-preview')).not.toContainText('Fourth');
	await page.getByLabel('Notes').fill('Try a smaller page.');
	const download = page.waitForEvent('download');
	await page.getByRole('button', { name: 'Save experiment' }).click();
	const saved = JSON.parse(readFileSync((await (await download).path())!, 'utf8'));
	expect(saved.input.sha256).toBe(createHash('sha256').update(source.buffer).digest('hex'));
	expect(saved.limits.maxSeconds).toBe(4); expect(saved.notes).toBe('Try a smaller page.');
	await page.getByLabel('Duration target (seconds)').fill('10');
	await page.getByLabel('Load experiment').setInputFiles(upload(saved, 'experiment.json'));
	await expect(page.getByLabel('Duration target (seconds)')).toHaveValue('4');
	await page.getByLabel('Load experiment').setInputFiles(upload({ ...saved, input: { ...saved.input, sha256: '0'.repeat(64) } }, 'wrong.json'));
	await expect(page.getByRole('alert')).toContainText('different timings');
	await page.setViewportSize({ width: 390, height: 844 });
	expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
	expect(remote).toEqual([]); expect(errors).toEqual([]);
});

test('restores audio, speed and position without letting later metadata refreshes undo a seek', async ({ page }) => {
	await page.goto(base);
	await page.getByLabel('Timings file').setInputFiles(upload(timings));
	await page.getByLabel('Video file').setInputFiles(audioVideo);
	const selector = page.getByLabel('Audio track');
	await expect(selector.locator('option')).toHaveCount(2);
	const values = await selector.locator('option').evaluateAll(options => options.map(o => (o as HTMLOptionElement).value));
	await selector.selectOption(values[1]);
	await expect.poll(() => page.locator('video').evaluate((v: HTMLVideoElement) => v.readyState)).toBeGreaterThanOrEqual(2);
	await page.getByLabel('Playback speed').selectOption('1.5');
	await page.getByLabel('Time (seconds)', { exact: true }).fill('5.25');
	await page.getByLabel('Time (seconds)', { exact: true }).press('Tab');
	await expect.poll(() => page.locator('video').evaluate((v: HTMLVideoElement) => v.currentTime)).toBeCloseTo(5.25, 2);
	const pending = page.waitForEvent('download');
	await page.getByRole('button', { name: 'Save experiment' }).click();
	const saved = JSON.parse(readFileSync((await (await pending).path())!, 'utf8'));
	expect(saved.audioTrack).toBe(Number(values[1])); expect(saved.rate).toBe(1.5);
	await selector.selectOption(values[0]);
	await page.getByLabel('Playback speed').selectOption('0.5');
	await expect.poll(() => page.locator('video').evaluate((v: HTMLVideoElement) => v.readyState)).toBeGreaterThanOrEqual(2);
	await page.getByLabel('Load experiment').setInputFiles(upload(saved, 'saved.json'));
	await expect(selector).toHaveValue(values[1]);
	await expect.poll(() => page.locator('video').evaluate((v: HTMLVideoElement) => v.readyState)).toBeGreaterThanOrEqual(2);
	await expect.poll(() => page.locator('video').evaluate((v: HTMLVideoElement) => v.currentTime)).toBeCloseTo(5.25, 2);
	await expect.poll(() => page.locator('video').evaluate((v: HTMLVideoElement) => v.playbackRate)).toBe(1.5);
	await page.locator('video').evaluate((v: HTMLVideoElement) => { v.currentTime = 9; });
	await expect.poll(() => page.locator('video').evaluate((v: HTMLVideoElement) => v.seeking)).toBe(false);
	// MediaSource replacement (HEVC seeks / decoder recovery) can emit metadata again on the same element.
	await page.locator('video').evaluate((v: HTMLVideoElement) => v.dispatchEvent(new Event('loadedmetadata')));
	await expect.poll(() => page.locator('video').evaluate((v: HTMLVideoElement) => v.currentTime)).toBe(9);
	await expect(page.getByRole('alert')).toHaveCount(0);
});

test('reports invalid input and can inspect subtitles without a video or keys', async ({ page }) => {
	await page.goto(base);
	await page.getByLabel('Timings file').setInputFiles(upload({ invalid: true }));
	await expect(page.getByRole('alert')).toBeVisible();
	await page.getByLabel('Timings file').setInputFiles(upload(timings));
	await expect(page.getByRole('alert')).toHaveCount(0);
	await page.getByRole('button', { name: 'Inspect group 1' }).click();
	await expect(page.getByTestId('original-comparison')).toContainText('Fourth');
	await page.getByLabel('Duration target (seconds)').fill('');
	await expect(page.getByRole('alert')).toContainText('positive');
	await expect(page.getByRole('button', { name: 'Save experiment' })).toBeDisabled();
});
