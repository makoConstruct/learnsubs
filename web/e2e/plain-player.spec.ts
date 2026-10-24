import { test, expect, type Page, type Browser } from '@playwright/test';
import { englishUi } from './english-ui';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

let directory: string, film: string, silent: string;
const base = () => { if (!process.env.PLAYWRIGHT_TEST_BASE_URL) throw new Error('Set PLAYWRIGHT_TEST_BASE_URL'); return process.env.PLAYWRIGHT_TEST_BASE_URL; };
const current = (page: Page) => page.locator('video').evaluate((v: HTMLVideoElement) => v.currentTime);
const ready = (page: Page) => expect.poll(() => page.locator('video').evaluate((v: HTMLVideoElement) => v.readyState), { timeout: 30_000 }).toBeGreaterThanOrEqual(2);

test.beforeAll(() => {
	directory = mkdtempSync(join(tmpdir(), 'learnsubs-plain-player-'));
	film = join(directory, 'dual.mkv'); silent = join(directory, 'silent.mp4');
	const signs = join(directory, 'signs.srt'), dialogue = join(directory, 'dialogue.srt'), japanese = join(directory, 'ja.srt');
	writeFileSync(signs, '1\n00:00:00,000 --> 00:00:24,000\nA sign, not dialogue\n');
	writeFileSync(dialogue, '1\n00:00:02,000 --> 00:00:05,000\nHello there\n\n2\n00:00:07,000 --> 00:00:10,000\nNext sentence\n\n3\n00:00:14,000 --> 00:00:18,000\nFinal sentence\n');
	writeFileSync(japanese, '1\n00:00:02,000 --> 00:00:05,000\nこんにちは\n\n2\n00:00:07,000 --> 00:00:10,000\nありがとう\n');
	execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=640x360:r=24', '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000', '-f', 'lavfi', '-i', 'sine=frequency=880:sample_rate=48000', '-i', signs, '-i', dialogue, '-i', japanese,
		'-map', '0:v', '-map', '1:a', '-map', '2:a', '-map', '3:s', '-map', '4:s', '-map', '5:s', '-t', '24', '-c:v', 'libx264', '-g', '48', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-c:s', 'srt',
		'-metadata:s:a:0', 'language=eng', '-metadata:s:a:0', 'title=English Dub', '-disposition:a:0', 'default', '-metadata:s:a:1', 'language=jpn', '-metadata:s:a:1', 'title=Japanese Main', '-disposition:a:1', '0',
		'-metadata:s:s:0', 'language=eng', '-metadata:s:s:0', 'title=Signs & Songs', '-disposition:s:0', 'default', '-metadata:s:s:1', 'language=eng', '-metadata:s:s:1', 'title=Full Dialogue', '-disposition:s:1', '0', '-metadata:s:s:2', 'language=jpn', '-metadata:s:s:2', 'title=Japanese Dialogue', film]);
	execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'color=c=blue:s=640x360:r=24', '-t', '6', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', silent]);
});
test.afterAll(() => rmSync(directory, { recursive: true, force: true }));

async function open(page: Page, path = film): Promise<void> {
	await page.goto(`${base()}/watch`);
	await page.locator('input[type=file][accept^="video/"]').setInputFiles(path);
	await ready(page);
	await expect(page.getByRole('button', { name: 'Watch together', exact: true })).toBeEnabled();
}
/** The viewer's learning language, as set on /you. */
const learning = (page: Page, code: string) => page.addInitScript(c => localStorage.setItem('learning-language', c), code);
async function seek(page: Page, time: number): Promise<void> {
	await page.locator('video').evaluate((v: HTMLVideoElement, t) => { v.currentTime = t; }, time);
	await expect.poll(() => page.locator('video').evaluate((v: HTMLVideoElement) => v.seeking)).toBe(false);
}
async function joinAs(browser: Browser, url: string, name: string): Promise<Page> {
	const page = await (await browser.newContext()).newPage();
	await page.goto(url);
	await page.getByLabel('Your name').fill(name);
	await page.getByRole('button', { name: 'Join' }).click();
	await ready(page);
	return page;
}

/** Observe decoded audio leaving the actual media element, not selected labels or input metadata. */
async function tone(page: Page, control = true): Promise<number> {
	if (control) await page.getByRole('button', { name: 'Play', exact: true }).click();
	const frequency = await page.locator('video').evaluate(async (video: HTMLVideoElement) => {
		const observed = video as HTMLVideoElement & { audioProbe?: { context: AudioContext; source: MediaElementAudioSourceNode } };
		if (!observed.audioProbe) {
			const context = new AudioContext();
			observed.audioProbe = { context, source: context.createMediaElementSource(video) };
		}
		const { context, source } = observed.audioProbe;
		const analyser = context.createAnalyser();
		analyser.fftSize = 8192; analyser.smoothingTimeConstant = 0;
		source.disconnect();
		source.connect(analyser); analyser.connect(context.destination);
		await context.resume();
		try {
			return await new Promise<number>((resolve, reject) => {
				const deadline = performance.now() + 5000;
				const bins = new Float32Array(analyser.frequencyBinCount);
				const inspect = () => {
					analyser.getFloatFrequencyData(bins);
					let peak = 1;
					for (let i = 2; i < bins.length; i++) if (bins[i] > bins[peak]) peak = i;
					if (bins[peak] > -65) resolve(peak * context.sampleRate / analyser.fftSize);
					else if (performance.now() >= deadline) reject(new Error('No decoded audio output'));
					else requestAnimationFrame(inspect);
				}; inspect();
			});
		} finally { source.disconnect(); analyser.disconnect(); source.connect(context.destination); }
	});
	if (control) await page.getByRole('button', { name: 'Pause', exact: true }).click();
	return frequency;
}

test('watch needs only a movie, defaults to the learning language\'s audio and native-language dialogue, and navigates subtitle frames', async ({ page }, testInfo) => {
	await learning(page, 'ja');
	await page.emulateMedia({ colorScheme: 'dark' });
	await open(page);
	await expect(page.getByLabel('Audio track')).toHaveValue('2');
	expect(await tone(page)).toBeGreaterThan(850);
	await seek(page, 3);
	await expect(page.locator('.plain-subtitles')).toHaveText('Hello there');
	await page.getByRole('button', { name: 'Subtitles', exact: true }).click();
	const modal = page.getByRole('dialog', { name: 'Subtitles', exact: true });
	await expect(modal.getByRole('radio', { name: /English.*Full Dialogue/ })).toBeChecked();
	await modal.getByRole('radio', { name: /Japanese.*Japanese Dialogue/ }).check();
	await page.getByRole('button', { name: 'Close subtitles' }).click();
	await expect(page.locator('.plain-subtitles')).toHaveText('こんにちは');
	await page.locator('media-container').focus();
	await page.keyboard.press('ArrowRight');
	await expect.poll(() => current(page)).toBeCloseTo(7, 1);
	await page.keyboard.press('ArrowLeft');
	await expect.poll(() => current(page)).toBeCloseTo(2, 1);
	await page.getByRole('button', { name: 'Repeat subtitle', exact: true }).click();
	await expect(page.getByRole('status')).toContainText('Repeating 2.00–5.00 s');
	await page.getByRole('button', { name: 'Subtitles', exact: true }).click();
	await modal.getByRole('radio', { name: 'Off', exact: true }).check();
	await page.keyboard.press('Escape');
	await expect(page.locator('.plain-subtitles')).toBeEmpty();
	await page.getByRole('button', { name: 'Theater mode' }).click();
	await page.screenshot({ path: testInfo.outputPath('plain-theater.png') });
	await open(page);
	await seek(page, 3);
	await expect(page.locator('.plain-subtitles')).toBeEmpty();
	await page.getByRole('button', { name: 'Subtitles', exact: true }).click();
	await expect(modal.getByRole('radio', { name: 'Off', exact: true })).toBeChecked();
	await page.setViewportSize({ width: 320, height: 720 });
	await page.screenshot({ path: testInfo.outputPath('subtitle-phone.png') });
	expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test('normal learnsub playback honors the stored original audio-track number', async ({ page }) => {
	await open(page);
	await expect(page.getByRole('button', { name: 'Subtitles', exact: true })).toBeVisible();
	const timings = { format: 'learnsub-timings', version: 1, lang: 'ja', audioTrack: 2,
		tracks: { src: { cues: [[2000, 5000, 'unused']] }, en: { cues: [[2000, 5000, 'unused']] } },
		texts: { src: ['こんにちは'], en: ['Hello'] }, units: [{ start: 2, end: 5, src: [[0, [0, 5], 2, 5]], en: [[0, [0, 5]]], influence: [[1]] }] };
	await page.locator('input[type=file][accept^=".json"]').setInputFiles({ name: 'selected.timings.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(timings)) });
	await ready(page);
	await expect(page.getByRole('button', { name: 'Subtitles', exact: true })).toHaveCount(0);
	await expect(page.getByLabel('Audio track')).toHaveValue('2');
	expect(await tone(page)).toBeGreaterThan(850);
});

test('legacy learnsubs use their spoken language and allow manual audio correction and timings download', async ({ page }) => {
	await open(page);
	const media = { version: 1, kind: 'movie', verification: 'provider-linked', qid: 'Q155653', titles: [{ language: 'ja', text: '千と千尋の神隠し', native: true }] };
	const timings = { media, format: 'learnsub-timings', version: 1, lang: 'ja',
		tracks: { src: { cues: [[2000, 5000, 'unused']] }, en: { cues: [[2000, 5000, 'unused']] } },
		texts: { src: ['こんにちは'], en: ['Hello'] }, units: [{ start: 2, end: 5, src: [[0, [0, 5], 2, 5]], en: [[0, [0, 5]]], influence: [[1]] }] };
	const input = page.locator('input[type=file][accept^=".json"]');
	await input.setInputFiles({ name: 'old.timings.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(timings)) });
	await ready(page);
	await expect(page.getByLabel('Audio track')).toHaveValue('2');
	expect(await tone(page)).toBeGreaterThan(850);
	await seek(page, 3);
	await page.getByLabel('Audio track').selectOption('1');
	await ready(page);
	await expect.poll(() => current(page)).toBeCloseTo(3, 1);
	const english = await tone(page);
	expect(english).toBeGreaterThan(400); expect(english).toBeLessThan(480);
	await page.getByRole('button', { name: 'Play', exact: true }).click();
	await expect.poll(() => current(page)).toBeGreaterThan(3.2);
	await page.getByLabel('Audio track').selectOption('2');
	await ready(page);
	await expect.poll(() => page.locator('video').evaluate((v: HTMLVideoElement) => v.paused)).toBe(false);
	expect(await tone(page, false)).toBeGreaterThan(850);
	await page.getByRole('button', { name: 'Pause', exact: true }).click();
	await page.evaluate(() => Object.defineProperty(window, 'showSaveFilePicker', { configurable: true, value: undefined }));
	const pending = page.waitForEvent('download');
	await page.locator('.downloads > summary').click();
	await page.getByRole('button', { name: 'Backup for Learnsubs (.json)', exact: true }).click();
	const download = await pending;
	expect(download.suggestedFilename()).toBe('dual.timings.json');
	const path = await download.path();
	const exported = JSON.parse(readFileSync(path!, 'utf8'));
	expect(exported.media).toEqual(media);
	expect(exported).toMatchObject({ version: 3, audioTrack: 2, subtitleOffsetSeconds: 0, source: { texts: timings.texts.src },
		translations: [{ kind: 'subtitles', language: 'en', texts: timings.texts.en, units: timings.units.map(({ en, ...u }) => ({ ...u, tr: en })) }] });
	expect(exported.translations).toHaveLength(1);
	// The saved portable JSON can be opened again without processing the film.
	// Wait for the opened video's controls first: a file input replaced mid-choice would drop the learnsub.
	await open(page);
	await page.locator('input[type=file][accept^=".json"]').setInputFiles(path!);
	await expect(page.getByText(/spoken cues 1 of 1 · translation cues 1 of 1/)).toBeVisible();
	await expect(page.getByLabel('Audio track')).toHaveValue('2');
});

test('an explicit creation-time track wins over language heuristics', async ({ page }) => {
	await open(page);
	const timings = { format: 'learnsub-timings', version: 1, lang: 'ja', audioTrack: 1,
		tracks: { src: { cues: [[2000, 5000, 'unused']] }, en: { cues: [[2000, 5000, 'unused']] } },
		texts: { src: ['こんにちは'], en: ['Hello'] }, units: [{ start: 2, end: 5, src: [[0, [0, 5], 2, 5]], en: [[0, [0, 5]]], influence: [[1]] }] };
	await page.locator('input[type=file][accept^=".json"]').setInputFiles({ name: 'english.timings.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(timings)) });
	await ready(page);
	await expect(page.getByLabel('Audio track')).toHaveValue('1');
	const english = await tone(page);
	expect(english).toBeGreaterThan(400); expect(english).toBeLessThan(480);
});

test('watch explains that learnsubs are optional and also accepts the learnsub before the video', async ({ page }, testInfo) => {
	await page.goto(`${base()}/watch`);
	await expect(page.getByText('A learnsub is optional—choose just a video to watch or share.')).toBeVisible();
	await page.screenshot({ path: testInfo.outputPath('watch-picker.png') });
	const timings = { format: 'learnsub-timings', version: 1, lang: 'ja',
		tracks: { src: { cues: [[2000, 5000, 'unused']] }, en: { cues: [[2000, 5000, 'unused']] } },
		texts: { src: ['こんにちは'], en: ['Hello'] }, units: [{ start: 2, end: 5, src: [[0, [0, 5], 2, 5]], en: [[0, [0, 5]]], influence: [[1]] }] };
	await page.locator('input[type=file][accept^=".json"]').setInputFiles({ name: 'film.timings.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(timings)) });
	await page.locator('input[type=file][accept^="video/"]').setInputFiles(silent);
	await ready(page);
	await expect(page.getByRole('button', { name: 'Subtitles', exact: true })).toHaveCount(0);
	await expect(page.getByRole('button', { name: 'Watch together', exact: true })).toBeEnabled();
});

test('Change video leaves a remembered plain video closed and allows a replacement', async ({ page }) => {
	await learning(page, 'ja');
	await page.goto(`${base()}/watch`);
	await page.evaluate(async (bytes) => {
		const root = await navigator.storage.getDirectory();
		const handle = await root.getFileHandle('remembered.mp4', { create: true });
		const out = await handle.createWritable();
		await out.write(new Uint8Array(bytes)); await out.close();
		Object.defineProperty(window, 'showOpenFilePicker', { configurable: true, value: async () => [handle] });
	}, [...readFileSync(silent)]);
	await page.getByText('Choose the video', { exact: true }).click();
	await ready(page);
	await page.reload();
	await ready(page); // real structured-cloned handle restored from IndexedDB
	await page.getByRole('button', { name: 'Change video', exact: true }).click();
	// Drain a read from the same store and filesystem before checking that auto-restore stayed off.
	const kept = await page.evaluate(async () => {
		const handle = await new Promise<FileSystemFileHandle>((resolve, reject) => {
			const open = indexedDB.open('learnsubs', 1);
			open.onerror = () => reject(open.error);
			open.onsuccess = () => {
				const db = open.result, request = db.transaction('kv').objectStore('kv').get('video');
				request.onerror = () => { db.close(); reject(request.error); };
				request.onsuccess = () => { db.close(); resolve(request.result); };
			};
		});
		return (await handle.getFile()).name;
	});
	expect(kept).toBe('remembered.mp4');
	await expect(page.locator('video')).toHaveCount(0);
	await page.locator('input[type=file][accept^="video/"]').setInputFiles(film);
	await ready(page);
	await expect(page.getByLabel('Audio track')).toHaveValue('2');
});

test('without a learning language the file\'s default audio plays', async ({ page }) => {
	await open(page);
	await expect(page.getByLabel('Audio track')).toHaveValue('1');
	await seek(page, 3);
	await expect(page.locator('.plain-subtitles')).toHaveText('Hello there');
});

test('a viewer whose own language is Japanese gets the Japanese dialogue track by default', async ({ page }) => {
	await page.addInitScript(() => localStorage.setItem('native-language', 'ja'));
	await open(page);
	await seek(page, 3);
	await expect(page.locator('.plain-subtitles')).toHaveText('こんにちは');
	await page.getByRole('button', { name: 'Subtitles', exact: true }).click();
	await expect(page.getByRole('dialog', { name: 'Subtitles', exact: true }).getByRole('radio', { name: /日本語.*Japanese Dialogue/ })).toBeChecked(); // language names in the viewer's language
});

test('silent files without subtitles still play, with unavailable cue controls', async ({ page }) => {
	await open(page, silent);
	await expect(page.getByLabel('Audio track')).toHaveCount(0);
	await expect(page.getByRole('button', { name: 'Back to subtitle' })).toBeDisabled();
	await expect(page.getByRole('button', { name: 'Repeat subtitle' })).toBeDisabled();
	await page.getByRole('button', { name: 'Subtitles', exact: true }).click();
	await expect(page.getByRole('dialog')).toContainText('No embedded subtitles');
	await page.keyboard.press('Escape');
	await page.getByRole('button', { name: 'Play', exact: true }).click();
	await expect.poll(() => current(page)).toBeGreaterThan(0.5);
});

test('plain shared sessions use watch links and retain local subtitle choices and cached metadata after the source leaves', async ({ browser }) => {
	test.setTimeout(120_000);
	const ana = await (await browser.newContext()).newPage();
	await learning(ana, 'ja');
	await open(ana);
	await ana.getByRole('button', { name: 'Watch together', exact: true }).click();
	await ana.getByLabel('Your name').fill('Ana');
	await ana.getByRole('button', { name: 'Start the session' }).click();
	await expect(ana).toHaveURL(/\/watch\?cowatch=/);
	const url = await ana.getByLabel('Session link').inputValue();
	expect(new URL(url).pathname).toBe('/watch');
	const bo = await joinAs(browser, url, 'Bo');
	await expect(bo.getByLabel('Audio track')).toHaveCount(0);
	await bo.getByRole('button', { name: 'Subtitles', exact: true }).click();
	await bo.getByRole('radio', { name: /Japanese.*Japanese Dialogue/ }).check();
	await bo.getByRole('button', { name: 'Close subtitles' }).click();
	await ana.locator('video').evaluate((v: HTMLVideoElement) => { v.currentTime = 3; });
	await expect(ana.locator('.plain-subtitles')).toHaveText('Hello there');
	await expect(bo.locator('.plain-subtitles')).toHaveText('こんにちは');
	await ana.getByRole('button', { name: 'Play', exact: true }).click();
	await expect.poll(() => current(bo)).toBeGreaterThan(3.2);
	expect(await tone(bo, false)).toBeGreaterThan(850);
	await ana.getByRole('button', { name: 'Pause', exact: true }).click();
	await expect.poll(() => bo.locator('video').evaluate((v: HTMLVideoElement) => v.paused)).toBe(true);
	await ana.locator('video').evaluate((v: HTMLVideoElement) => { v.currentTime = 3; });
	await expect(bo.locator('.plain-subtitles')).toHaveText('こんにちは');
	await expect.poll(() => bo.locator('video').evaluate((v: HTMLVideoElement) => v.paused)).toBe(true);
	await expect(bo.locator('.roster li[data-seed=true]')).toHaveCount(2, { timeout: 30_000 });
	await ana.close();
	await bo.reload(); await ready(bo);
	await expect(bo.locator('.plain-subtitles')).toHaveText('こんにちは');
	const cy = await joinAs(browser, url, 'Cy');
	await expect(cy.locator('.plain-subtitles')).toHaveText('Hello there');
});

test.beforeEach(({ page }) => englishUi(page));
