import { test, expect, type Page, type Browser } from '@playwright/test';
import { englishUi } from './english-ui';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fakeEntry } from './fake-entry';
import { SPEEDS } from '../src/lib/render/playback';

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

async function open(page: Page, path = film, url = '/watch'): Promise<void> {
	await page.goto(`${base()}${url}`);
	await page.locator('input[type=file][accept^="video/"]').setInputFiles(path);
	await ready(page);
	// A video chosen here plays, and is looked up in the archive by itself: what that says is put away.
	if (url === '/watch') await page.locator('.prompt .linkbtn').click();
	await expect(page.getByRole('button', { name: 'Watch together', exact: true })).toBeEnabled();
}
/** Chooses `path` on a plain /watch and leaves the prompt it brings up. */
async function choose(page: Page, path = film): Promise<void> {
	await page.goto(`${base()}/watch`);
	await page.locator('input[type=file][accept^="video/"]').setInputFiles(path);
	await ready(page);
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
	await open(page);
	await seek(page, 3);
	await expect(page.locator('.plain-subtitles')).toBeEmpty();
	await page.getByRole('button', { name: 'Subtitles', exact: true }).click();
	await expect(modal.getByRole('radio', { name: 'Off', exact: true })).toBeChecked();
	await page.setViewportSize({ width: 320, height: 720 });
	await page.screenshot({ path: testInfo.outputPath('subtitle-phone.png') });
	expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

/** A learnsub for the dual-audio film, in the archive. */
async function openLearnsub(page: Page, timings: object): Promise<void> {
	await fakeEntry(page, film, timings);
	await open(page, film, '/watch?entry=1');
	await expect(page.getByRole('button', { name: 'Subtitles', exact: true })).toHaveCount(0);
}
const japanese = { format: 'learnsub-timings', version: 3, lang: 'ja',
	source: { cues: [[2000, 5000, 'unused']], texts: ['こんにちは'] },
	translations: [{ kind: 'subtitles', language: 'en', cues: [[2000, 5000, 'unused']], texts: ['Hello'],
		units: [{ start: 2, end: 5, src: [[0, [0, 5], 2, 5]], tr: [[0, [0, 5]]], influence: [[1]] }] }] };

test('normal learnsub playback honors the stored original audio-track number', async ({ page }) => {
	await openLearnsub(page, { ...japanese, audioTrack: 2 });
	await expect(page.getByLabel('Audio track')).toHaveValue('2');
	expect(await tone(page)).toBeGreaterThan(850);
});

test('legacy learnsubs use their spoken language and allow manual audio correction', async ({ page }) => {
	await openLearnsub(page, japanese);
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
});

test('an explicit creation-time track wins over language heuristics', async ({ page }) => {
	await openLearnsub(page, { ...japanese, audioTrack: 1 });
	await expect(page.getByLabel('Audio track')).toHaveValue('1');
	const english = await tone(page);
	expect(english).toBeGreaterThan(400); expect(english).toBeLessThan(480);
});

test('watch explains that learnsubs are optional, and asks only for a video', async ({ page }, testInfo) => {
	await page.goto(`${base()}/watch`);
	await expect(page.getByText('A learnsub is optional—choose just a video to watch or share.')).toBeVisible();
	await page.screenshot({ path: testInfo.outputPath('watch-picker.png') });
	await expect(page.locator('input[type=file]')).toHaveCount(1);
	await expect(page.locator('.status')).toHaveCount(0);
	await page.locator('input[type=file][accept^="video/"]').setInputFiles(silent);
	await ready(page);
	await expect(page.getByRole('button', { name: 'Watch together', exact: true })).toBeEnabled();
	await expect(page.locator('input[type=file]')).toHaveCount(0);
});

test('a plain video\'s timing offset is set in its subtitles dialog, and kept for the file', async ({ page }) => {
	await open(page);
	const key = () => page.evaluate(() => Object.keys(localStorage).find((k) => k.startsWith('plain-subs:'))!);
	const stored = async () => page.evaluate((k) => JSON.parse(localStorage.getItem(k)!), await key());
	await expect.poll(stored).toMatchObject({ offset: 0, visible: true });
	await page.getByRole('button', { name: 'Subtitles', exact: true }).click();
	await page.getByLabel('Timing offset').fill('0.5');
	await expect.poll(stored).toMatchObject({ offset: 0.5, visible: true });
	await open(page);
	await page.getByRole('button', { name: 'Subtitles', exact: true }).click();
	await expect(page.getByLabel('Timing offset')).toHaveValue('0.5');
});

test('the first video on a plain player is looked up by itself, and a match opens with the same file', async ({ page }) => {
	await fakeEntry(page, film, japanese);
	await page.addInitScript(() => { (window as unknown as { fakeEntryMatches: boolean }).fakeEntryMatches = true; });
	await choose(page);
	await expect(page).toHaveURL(/\/watch\?entry=1$/); // no click
	await expect(page.getByLabel('Spoken words', { exact: true })).toBeVisible();
	await expect(page.locator('.prompt')).toHaveCount(0);
	expect(await duration(page)).toBe(24);
});

test('with no exact copy the video plays, the player says so and links to making one, and the slower search is a click away', async ({ page }) => {
	await fakeEntry(page, film, japanese);
	await choose(page);
	const prompt = page.locator('.prompt'), none = prompt.getByText('No learnsub in the archive matches this file.');
	await expect(none).toBeVisible(); // no click
	await expect(none.getByRole('link', { name: 'Get a learnsub' })).toHaveAttribute('href', '/get');
	await expect(none).toHaveText('No learnsub in the archive matches this file. Get a learnsub');
	await expect(prompt.getByRole('button', { name: 'Play the file' })).toHaveCount(0); // it is playing
	await expect(page).toHaveURL(/\/watch$/);
	expect(await duration(page)).toBe(24);
	await expect(page.locator('.source-options').getByRole('button', { name: 'Search the archive' })).toHaveCount(0); // no button under the player
	// by its titles and audio, for a learnsub made from another copy
	await prompt.getByRole('button', { name: 'Search the archive' }).click();
	await expect(prompt.getByRole('button', { name: 'Search the archive' })).toHaveCount(0);
	await expect(none).toBeVisible();
	await prompt.getByRole('button', { name: 'Close' }).click();
	await expect(prompt).toHaveCount(0);
	await expect(page.getByRole('button', { name: 'Subtitles', exact: true })).toBeVisible();
});

/** Drops `path` on the player's video, as a file dragged from the desktop. */
async function drop(page: Page, path: string): Promise<void> {
	const name = path.split('/').at(-1)!, data = readFileSync(path).toString('base64');
	const dataTransfer = await page.evaluateHandle(([name, data]) => {
		const d = new DataTransfer();
		d.items.add(new File([Uint8Array.from(atob(data), (c) => c.charCodeAt(0))], name, { type: name.endsWith('.mp4') ? 'video/mp4' : 'video/x-matroska' }));
		return d;
	}, [name, data]);
	await page.locator('video').dispatchEvent('dragover', { dataTransfer });
	await page.locator('video').dispatchEvent('drop', { dataTransfer });
}
const duration = (page: Page) => page.locator('video').evaluate((v: HTMLVideoElement) => Math.round(v.duration));

test('a video dropped on the player goes on with its learnsub from the archive, or as it is', async ({ page }) => {
	await fakeEntry(page, film, japanese);
	await open(page, silent);
	const prompt = page.locator('.prompt'), matches = (yes: boolean) => page.evaluate((yes) => { (window as unknown as { fakeEntryMatches: boolean }).fakeEntryMatches = yes; }, yes);
	// The one that's playing changes nothing.
	await drop(page, silent);
	await page.waitForTimeout(1000); // its fingerprint, which would bring the prompt
	await expect(prompt).toHaveCount(0);

	// One the archive has: its entry opens with it, by itself.
	await matches(true);
	await drop(page, film);
	await expect(page).toHaveURL(/\/watch\?entry=1$/);
	await expect(page.getByLabel('Spoken words', { exact: true })).toBeVisible();
	await ready(page);
	expect(await duration(page)).toBe(24);
	await expect(prompt).toHaveCount(0);

	// From the entry, one the archive doesn't have: the entry is left, it plays, and the player says none matches.
	await matches(false);
	await drop(page, silent);
	await expect(page).toHaveURL(/\/watch$/);
	await expect(page.getByRole('button', { name: 'Subtitles', exact: true })).toBeVisible();
	await ready(page);
	expect(await duration(page)).toBe(6);
	await expect(prompt.getByText('No learnsub in the archive matches this file.')).toBeVisible();
	await expect(prompt.getByText('silent.mp4', { exact: true })).toBeVisible();
	await prompt.getByRole('button', { name: 'Close' }).click();
	await expect(prompt).toHaveCount(0);
});

test('the Player link from an entry is really plain, and shares no learnsub; an entry link from there opens the entry', async ({ page }) => {
	await learning(page, 'ja');
	await openLearnsub(page, { ...japanese, audioTrack: 2 });
	await page.evaluate(() => { (window as unknown as { samePage: boolean }).samePage = true; });
	await seek(page, 3);
	await expect(page.locator('.subs-layer')).toContainText('Hello');
	await page.getByRole('link', { name: 'Player', exact: true }).click();
	await expect(page).toHaveURL(/\/watch$/);
	await expect(page.locator('.subs-layer')).toHaveCount(0);
	await expect(page.getByRole('button', { name: 'Subtitles', exact: true })).toBeVisible();
	await seek(page, 3);
	await expect(page.locator('.plain-subtitles')).toHaveText('Hello there');
	// Back: the same page, client-side, opens the entry again with the file it has.
	await page.evaluate(() => { const a = document.createElement('a'); a.href = '/watch?entry=1'; a.id = 'to-entry'; a.textContent = 'entry'; document.body.append(a); });
	await page.locator('#to-entry').click();
	await expect(page).toHaveURL(/\/watch\?entry=1$/);
	await expect(page.getByLabel('Spoken words', { exact: true })).toBeVisible();
	await expect(page.getByRole('button', { name: 'Subtitles', exact: true })).toHaveCount(0);
	await seek(page, 3);
	await expect(page.locator('.subs-layer')).toContainText('Hello');
	expect(await page.evaluate(() => (window as unknown as { samePage?: boolean }).samePage)).toBe(true);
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

test('a remembered video reloaded on a plain player is looked up quietly, and opens its learnsub where there is one', async ({ page }) => {
	await fakeEntry(page, film, japanese);
	await page.goto(`${base()}/watch`);
	await page.evaluate(async (bytes) => {
		const root = await navigator.storage.getDirectory();
		const handle = await root.getFileHandle('dual.mkv', { create: true });
		const out = await handle.createWritable();
		await out.write(new Uint8Array(bytes)); await out.close();
		Object.defineProperty(window, 'showOpenFilePicker', { configurable: true, value: async () => [handle] });
	}, [...readFileSync(film)]);
	await page.getByText('Choose the video', { exact: true }).click();
	await ready(page);
	await page.locator('.prompt .linkbtn').click(); // none matched
	// Without a match it plays as it is, with its subtitles, saying nothing.
	await page.reload();
	await ready(page);
	await expect(page.getByRole('button', { name: 'Subtitles', exact: true })).toBeVisible();
	await expect(page.locator('.prompt')).toHaveCount(0);
	await expect(page).toHaveURL(/\/watch$/);
	// With one, its entry opens in place of the plain player, and the subtitles aren't read.
	await page.addInitScript(() => { (window as unknown as { fakeEntryMatches: boolean }).fakeEntryMatches = true; });
	await page.reload();
	await expect(page).toHaveURL(/\/watch\?entry=1$/);
	await expect(page.getByLabel('Spoken words', { exact: true })).toBeVisible();
	await expect(page.locator('.prompt')).toHaveCount(0);
	await expect(page.getByRole('button', { name: 'Subtitles', exact: true })).toHaveCount(0);
});

/** Notes every node a page connects to its speakers, for `stretched`: before the page loads. */
const watchSpeakers = (page: Page) => page.addInitScript(() => {
	const heard: AudioNode[] = ((window as unknown as { toSpeakers: AudioNode[] }).toSpeakers = []);
	const connect = AudioNode.prototype.connect as (this: AudioNode, ...to: unknown[]) => unknown;
	AudioNode.prototype.connect = function (this: AudioNode, ...to: unknown[]) {
		if (to[0] instanceof AudioDestinationNode) heard.push(this);
		return connect.apply(this, to);
	} as typeof AudioNode.prototype.connect;
});
/** The frequency the stretched audio (stretched-audio.ts) is sounding, or 0 while it is silent: what the page plays
 * through an audio context of its own, which is not the one `tone` listens to the video with. */
const stretched = (page: Page) => page.evaluate(async () => {
	const probe = (document.querySelector('video') as HTMLVideoElement & { audioProbe?: { context: AudioContext } }).audioProbe?.context;
	const output = (window as unknown as { toSpeakers: AudioNode[] }).toSpeakers.find((node) => node.context !== probe);
	if (output?.context.state !== 'running') return 0;
	const analyser = output.context.createAnalyser();
	analyser.fftSize = 8192; analyser.smoothingTimeConstant = 0;
	output.connect(analyser);
	await new Promise((resolve) => setTimeout(resolve, 400));
	const bins = new Float32Array(analyser.frequencyBinCount);
	analyser.getFloatFrequencyData(bins);
	output.disconnect(analyser);
	let peak = 1;
	for (let i = 2; i < bins.length; i++) if (bins[i] > bins[peak]) peak = i;
	return bins[peak] > -65 ? peak * output.context.sampleRate / analyser.fftSize : 0;
});

test('at another speed the selected audio is played stretched, at its own pitch, in place of the video\'s own, and stays so at 1x', async ({ page }) => {
	const [, , slow, , faster, fastest] = SPEEDS.map(String);
	await watchSpeakers(page);
	await open(page);
	const track = await tone(page);
	await page.getByRole('button', { name: 'Play', exact: true }).click();
	expect(await stretched(page)).toBe(0);
	const state = () => page.locator('video').evaluate((v: HTMLVideoElement) => [v.playbackRate, v.paused]);
	await page.getByLabel('Playback speed').selectOption(slow);
	await expect.poll(async () => Math.abs(await stretched(page) - track), { timeout: 15_000 }).toBeLessThan(8);
	expect(await state()).toEqual([Number(slow), false]);
	await expect(tone(page, false)).rejects.toThrow('No decoded audio output'); // the video itself plays silence
	// Back at 1x the film stays as it is, with no attaching again, and faster is stretched too.
	await page.getByLabel('Playback speed').selectOption('1');
	await page.waitForTimeout(1000);
	expect(Math.abs(await stretched(page) - track)).toBeLessThan(8);
	expect(await state()).toEqual([1, false]);
	await page.getByLabel('Playback speed').selectOption(fastest);
	await page.waitForTimeout(1000);
	expect(Math.abs(await stretched(page) - track)).toBeLessThan(8);
	expect(await state()).toEqual([Number(fastest), false]);
	// Another audio track is the video's own again, at 1x, until its speed is changed: from 1x to faster stretches it.
	await page.getByLabel('Audio track').selectOption('2');
	await expect.poll(() => stretched(page), { timeout: 15_000 }).toBe(0);
	await expect.poll(async () => Math.abs(await tone(page, false).catch(() => 0) - track), { timeout: 15_000 }).toBeGreaterThan(50);
	await page.getByLabel('Playback speed').selectOption(faster);
	await expect.poll(async () => { const now = await stretched(page); return now > 0 && Math.abs(now - track) > 50; }, { timeout: 15_000 }).toBe(true);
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

// Over the timeline: the time under the pointer and a picture of the film there (scrub-preview.ts), which seeks nothing.
const drawn = (page: Page) => page.locator('.scrub-preview canvas').evaluate((c: HTMLCanvasElement) => {
	const d = c.getContext('2d')!.getImageData(0, 0, c.width, c.height).data;
	let sum = 0;
	for (let i = 0; i < d.length; i += 97) sum = (sum * 31 + d[i]) >>> 0;
	return `${c.width}x${c.height}:${sum}`;
});
/** From now on, the keyframes this page's video decoders are given: the timeline's pictures are the only ones it makes. */
const countDecodes = (page: Page) => page.addInitScript(() => {
	const w = window as unknown as { decodes: number }, decode = VideoDecoder.prototype.decode;
	w.decodes = 0;
	VideoDecoder.prototype.decode = function (chunk) { w.decodes++; return decode.call(this, chunk); };
});
const decodes = (page: Page) => page.evaluate(() => (window as unknown as { decodes: number }).decodes);
test('the timeline shows the time under the pointer and a picture of the film there, and seeks only when a drag is let go', async ({ page }, testInfo) => {
	await countDecodes(page);
	await open(page);
	// Counted on the page: the archive's answer about the film, when it comes, draws the player again.
	await page.evaluate(() => { const w = window as unknown as { seeks: number }; w.seeks = 0; document.addEventListener('seeking', () => w.seeks++, true); });
	const seeks = () => page.evaluate(() => (window as unknown as { seeks: number }).seeks);
	const box = (await page.locator('media-time-slider').boundingBox())!, y = box.y + box.height / 2;
	const at = (share: number) => page.mouse.move(box.x + box.width * share, y);
	const preview = page.locator('.scrub-preview'), shown = preview.locator('media-slider-value');
	await expect(preview).toBeHidden();
	await at(0.25);
	await expect(preview).toBeVisible();
	await expect(shown).toHaveText('0:06');
	await expect(preview.locator('canvas')).toBeVisible();
	const early = await drawn(page);
	expect(early).toMatch(/^352x198:/); // 640x360, 352 wide on a screen of one device pixel a pixel
	await at(0.75);
	await expect(shown).toHaveText('0:18');
	await expect.poll(() => drawn(page)).not.toBe(early); // another keyframe's picture
	await page.locator('.learn-player').screenshot({ path: testInfo.outputPath('scrub-preview.png') });
	// A drag moves the preview, not the film, until it is let go.
	await at(0.1);
	await page.mouse.down();
	for (const share of [0.2, 0.3, 0.4, 0.5]) await at(share);
	await expect(shown).toHaveText('0:12');
	await expect(preview.locator('canvas')).toBeVisible();
	expect([await seeks(), await current(page)]).toEqual([0, 0]);
	await page.mouse.up();
	await expect.poll(() => current(page)).toBeCloseTo(12, 0);
	await expect.poll(seeks).toBe(1); // the event comes a task after the time is set
	await page.mouse.move(box.x + box.width / 2, box.y - 200);
	await expect(preview).toBeHidden();
	// The pictures drawn are kept: the same place again decodes nothing.
	const decoded = await decodes(page);
	expect(decoded).toBeGreaterThan(1);
	await at(0.25);
	await expect(shown).toHaveText('0:06');
	await expect.poll(() => drawn(page)).toBe(early);
	expect(await decodes(page)).toBe(decoded);
	expect(await seeks()).toBe(1);
});

// On a phone the picture is drawn over the film, at its size, and the time alone stays at the finger.
test('on a phone the timeline\'s picture is drawn over the film, and the film seeks only when a drag is let go', async ({ page, browserName }) => {
	test.skip(browserName !== 'chromium', 'touches are sent through the Chrome DevTools Protocol');
	await page.setViewportSize({ width: 390, height: 844 });
	await open(page);
	await page.evaluate(() => { const w = window as unknown as { seeks: number }; w.seeks = 0; document.addEventListener('seeking', () => w.seeks++, true); });
	const box = (await page.locator('media-time-slider').boundingBox())!, y = box.y + box.height / 2;
	const cdp = await page.context().newCDPSession(page);
	const touch = (type: string, share?: number) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: share === undefined ? [] : [{ x: box.x + box.width * share, y }] });
	const preview = page.locator('.scrub-preview'), over = page.locator('.scrub-picture');
	await expect(over).toBeHidden();
	await touch('touchStart', 0.1);
	for (const share of [0.2, 0.3, 0.4, 0.5]) await touch('touchMove', share);
	await expect(preview.locator('media-slider-value')).toHaveText('0:12');
	await expect(over).toBeVisible();
	await expect(preview.locator('canvas')).toBeHidden();
	const [film, picture] = await Promise.all([page.locator('video').boundingBox(), over.boundingBox()]);
	expect(picture).toEqual(film);
	expect([await page.evaluate(() => (window as unknown as { seeks: number }).seeks), await current(page)]).toEqual([0, 0]);
	await touch('touchEnd');
	await expect.poll(() => current(page)).toBeCloseTo(12, 0);
	await expect(over).toBeHidden(); // the film again, once the finger is off
	await expect(preview).toBeHidden();
});

// A fragmented MP4 has no table of its keyframes (film-index.ts): finding one would mean reading the film through.
test('a film with no index of its keyframes shows the time under the pointer, without a picture', async ({ page }) => {
	const fragmented = join(directory, 'fragmented.mp4');
	execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=640x360:r=24', '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000', '-t', '12',
		'-c:v', 'libx264', '-g', '48', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-movflags', '+frag_keyframe+empty_moov+default_base_moof', fragmented]);
	await countDecodes(page);
	await open(page, fragmented);
	const box = (await page.locator('media-time-slider').boundingBox())!;
	await page.mouse.move(box.x + box.width * 0.5, box.y + box.height / 2);
	const preview = page.locator('.scrub-preview');
	await expect(preview).toBeVisible();
	await expect(preview.locator('media-slider-value')).toHaveText('0:06');
	await page.waitForTimeout(1000);
	await expect(preview.locator('canvas')).toBeHidden();
	expect(await decodes(page)).toBe(0); // not a keyframe it couldn't draw: none looked for
});

// AVI is offered nowhere; one chosen anyway, as a video/* file, is refused as any file the browser can't open is.
test('an AVI is refused like any other file the player can\'t open', async ({ page }) => {
	const avi = join(directory, 'film.avi'), junk = join(directory, 'junk.mp4');
	execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=320x180:r=24', '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000', '-t', '6', '-c:v', 'mpeg4', '-c:a', 'libmp3lame', avi]);
	writeFileSync(junk, 'not a video '.repeat(1000));
	const input = page.locator('input[type=file][accept^="video/"]'), shown: string[] = [];
	for (const file of [junk, avi]) {
		await page.goto(`${base()}/watch`);
		expect(await input.getAttribute('accept')).not.toMatch(/avi/i);
		await input.setInputFiles(file);
		await expect(page.locator('p.error')).toHaveText(/^Couldn't open the video: /);
		shown.push((await page.locator('p.error').textContent())!);
		await page.waitForTimeout(1000);
		expect(await page.evaluate(() => document.querySelector('video')?.readyState ?? 0)).toBe(0); // nothing plays
	}
	expect(shown[1]).toBe(shown[0]);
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

test('watching together, a speed one viewer chooses is the room\'s, stretched for all, and stays stretched at 1x', async ({ browser }) => {
	test.setTimeout(120_000);
	const slow = SPEEDS[2];
	const ana = await (await browser.newContext()).newPage();
	await watchSpeakers(ana);
	await open(ana);
	await ana.getByRole('button', { name: 'Watch together', exact: true }).click();
	await ana.getByLabel('Your name').fill('Ana');
	await ana.getByRole('button', { name: 'Start the session' }).click();
	await expect(ana).toHaveURL(/\/watch\?cowatch=/);
	const bo = await (await browser.newContext()).newPage();
	await watchSpeakers(bo);
	await bo.goto(await ana.getByLabel('Session link').inputValue());
	await bo.getByLabel('Your name').fill('Bo');
	await bo.getByRole('button', { name: 'Join' }).click();
	await ready(bo);
	const rate = (page: Page) => page.locator('video').evaluate((v: HTMLVideoElement) => v.playbackRate);
	await ana.getByRole('button', { name: 'Play', exact: true }).click();
	await expect.poll(() => current(bo)).toBeGreaterThan(0.5);
	// Ana slows the film: it is the room's speed, hers and Bo's, and stays so while each attaches the film again.
	await ana.getByLabel('Playback speed').selectOption(String(slow));
	await expect.poll(() => rate(bo), { timeout: 15_000 }).toBe(slow);
	await expect.poll(() => stretched(ana), { timeout: 15_000 }).toBeGreaterThan(0);
	await expect.poll(() => stretched(bo), { timeout: 15_000 }).toBeGreaterThan(0);
	await ana.waitForTimeout(2000);
	expect([await rate(ana), await rate(bo)]).toEqual([slow, slow]);
	expect(await Promise.all([ana, bo].map((page) => page.locator('video').evaluate((v: HTMLVideoElement) => v.paused)))).toEqual([false, false]);
	expect(Math.abs(await current(ana) - await current(bo))).toBeLessThan(1.5);
	// Back at 1x for both, still on the stretched audio: nobody attaches the film again.
	await ana.getByLabel('Playback speed').selectOption('1');
	await expect.poll(() => rate(bo), { timeout: 15_000 }).toBe(1);
	await ana.waitForTimeout(1500);
	expect([await rate(ana), await rate(bo)]).toEqual([1, 1]);
	expect(await stretched(ana)).toBeGreaterThan(0);
	expect(await stretched(bo)).toBeGreaterThan(0);
	expect(Math.abs(await current(ana) - await current(bo))).toBeLessThan(1.5);
});

test.beforeEach(({ page }) => englishUi(page));

test('the subtitle size scales plain subtitles', async ({ page }, testInfo) => {
	await learning(page, 'ja');
	await open(page);
	await seek(page, 3);
	const subtitles = page.locator('.plain-subtitles');
	await expect(subtitles).toHaveText('Hello there');
	const size = () => subtitles.evaluate((s) => parseFloat(getComputedStyle(s).fontSize));
	const before = await size();
	await page.getByLabel('Subtitle size', { exact: true }).selectOption('200');
	await expect.poll(size).toBeCloseTo(before * 2, 1);
	await page.locator('.learn-player').screenshot({ path: testInfo.outputPath('plain-200.png') });
});

test('Subtitle hold draws plain subtitles into empty time around them', async ({ page }) => {
	await learning(page, 'ja');
	await open(page);
	const subtitles = page.locator('.plain-subtitles');
	// Dialogue at 2–5 s and 7–10 s: with the hold, the first stays to 6 s and the second comes up at 6 s.
	await seek(page, 5.5);
	await expect(subtitles).toHaveText('');
	await page.getByRole('button', { name: 'Subtitle hold', exact: true }).click();
	await expect(subtitles).toHaveText('Hello there');
	await seek(page, 6.5);
	await expect(subtitles).toHaveText('Next sentence');
});

test('a link\'s ?t= starts the film there, with a chosen audio track or none', async ({ page }) => {
	for (const [path, t, at] of [[film, '0:15', 15], [silent, '4s', 4]] as const) {
		await page.goto(`${base()}/watch?t=${t}`);
		await page.locator('input[type=file][accept^="video/"]').setInputFiles(path);
		await ready(page);
		await expect.poll(() => current(page)).toBeCloseTo(at, 1);
	}
});
