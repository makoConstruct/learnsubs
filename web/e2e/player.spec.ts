import { test, expect, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { strFromU8, unzipSync } from 'fflate';
import type { Timings } from '../src/lib/learnsub/versions';
import { fakeEntry } from './fake-entry';
import defaultTheme from '../../themes/default.json' with { type: 'json' };

// Run against a development server with PLAYWRIGHT_TEST_BASE_URL set (fake-entry.ts patches what it serves).
// Generate media instead of depending on a developer's movie or a network fixture.
let directory: string;
let videoPath: string;
const cues: Timings['source']['cues'] = [[2000, 5000, 'unused'], [7000, 10000, 'unused']];
const timings: Timings = {
	format: 'learnsub-timings', version: 3, lang: 'fr',
	source: { cues, texts: ['Bonjour', 'Merci'] },
	translations: [{ kind: 'subtitles', language: 'en', cues, texts: ['Hello', 'Thanks'], units: [
		{ start: 2, end: 5, src: [[0, [0, 7], 3, 3.5]], tr: [[0, [0, 5]]], influence: [[1]] },
		{ start: 7, end: 10, src: [[1, [0, 5], 8, 8.5]], tr: [[1, [0, 6]]], influence: [[1]] }
	] }]
};

test.beforeAll(() => {
	directory = mkdtempSync(join(tmpdir(), 'learnsubs-player-'));
	videoPath = join(directory, 'test.mp4');
	execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'color=c=0x182330:s=640x360:r=30', '-t', '12', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', videoPath]);
});
test.afterAll(() => rmSync(directory, { recursive: true, force: true }));

async function openPlayer(page: Page, subtitles: Timings = timings) {
	const base = process.env.PLAYWRIGHT_TEST_BASE_URL;
	if (!base) throw new Error('Set PLAYWRIGHT_TEST_BASE_URL to the server under test');
	await fakeEntry(page, videoPath, subtitles);
	await page.goto(`${base}/watch?entry=1`);
	await page.locator('input[type=file][accept^="video/"]').setInputFiles(videoPath);
	await expect.poll(() => page.locator('video').evaluate((v: HTMLVideoElement) => v.readyState)).toBeGreaterThanOrEqual(2);
}

async function seek(page: Page, time: number) {
	await page.locator('video').evaluate((v: HTMLVideoElement, t) => { v.currentTime = t; }, time);
	await expect.poll(() => page.locator('video').evaluate((v: HTMLVideoElement) => v.seeking)).toBe(false);
}

/** The translation chip: what is under the spoken words, then what is, or could be, at the picture's top. */
const translationChip = (page: Page) => page.getByRole('group', { name: 'Translation', exact: true });
const upper = (page: Page) => translationChip(page).locator('button[aria-pressed]');
const putLower = (page: Page, name: string) => page.getByRole('button', { name: `Lower translation: ${name}`, exact: true }).click();

function dualTimings(): Timings {
	const t = structuredClone(timings);
	t.translations.push({
		kind: 'gloss', language: 'en',
		cues: [[1000, 6000, 'unused']], texts: ['Good day'],
		units: [{ start: 1, end: 6, src: [[0, [0, 7], 3, 3.5]],
			tr: [[0, [0, 4]], [0, [5, 8]]], influence: [[0], [1]] }]
	});
	return t;
}

test('displays both translations with independent timing and matching, and swaps their positions', async ({ page }, testInfo) => {
	await openPlayer(page, dualTimings());
	await seek(page, 3.2);
	// A gloss and subtitles both in the viewer's language open together.
	await expect(upper(page)).toHaveAttribute('aria-pressed', 'true');
	const top = page.locator('.subs-layer[data-position="top"]');
	const bottom = page.locator('.subs-layer[data-position="bottom"]');
	await expect(top).toContainText('Hello');
	await expect(bottom).toContainText('Good day');
	// Over the gloss, the provided subtitles are their translated text alone: the gloss below carries the spoken words.
	await expect(top).not.toContainText('Bonjour');
	await expect(bottom).toContainText('Bonjour');
	// The unlinked gloss word stays dim while the independently matched words take their set's colour (paused, the study
	// look: theme pause_colors).
	await expect(bottom.locator('.fill span').filter({ hasText: /^Good$/ })).toHaveCSS('color', 'rgb(208, 208, 208)');
	const [r, g, b] = [1, 3, 5].map((i) => parseInt(defaultTheme.pause_colors[0].slice(i, i + 2), 16));
	await expect(bottom.locator('.fill span').filter({ hasText: /^day$/ })).toHaveCSS('color', `rgb(${r}, ${g}, ${b})`);
	// ...and still, in the plain look of words with nothing to link to.
	await expect(top.locator('.fill span').filter({ hasText: /^Hello$/ })).toHaveCSS('color', `rgba(255, 255, 255, ${defaultTheme.tr_only_opacity})`);
	// Taking the upper one away leaves the lower where it is, and ⇅ shows the other alone.
	await upper(page).click();
	await expect(page.locator('.subs-layer')).toHaveCount(1);
	await expect(bottom).toContainText('Good day');
	await putLower(page, 'English');
	await expect(bottom).toContainText('Hello');
	await putLower(page, 'English gloss');
	await expect(bottom).toContainText('Good day');
	await upper(page).click();
	await expect(bottom).toContainText('Good day');
	const picture = (await page.locator('.picture').boundingBox())!;
	expect((await top.locator('.blk').boundingBox())!.y).toBeLessThan(picture.y + picture.height / 2);
	expect((await bottom.locator('.blk').boundingBox())!.y).toBeGreaterThan(picture.y + picture.height / 2);
	await putLower(page, 'English');
	await expect(top).toContainText('Good day');
	await expect(bottom).toContainText('Hello');
	await page.getByLabel('Spoken words', { exact: true }).uncheck();
	await expect(top).not.toContainText('Bonjour');
	await expect(bottom).not.toContainText('Bonjour');
	await page.getByLabel('Spoken words', { exact: true }).check();
	await seek(page, 5.6);
	await expect(top).toContainText('Good day');
	await expect(bottom).not.toContainText('Hello');
	await seek(page, 3.2);
	await page.getByRole('button', { name: 'Fullscreen', exact: true }).click();
	await expect(page.locator('.controls')).toHaveCSS('visibility', 'hidden');
	const fullPicture = (await page.locator('.picture').boundingBox())!;
	expect((await top.locator('.blk').boundingBox())!.y).toBeLessThan(fullPicture.y + fullPicture.height / 2);
	expect((await bottom.locator('.blk').boundingBox())!.y).toBeGreaterThan(fullPicture.y + fullPicture.height / 2);
	await page.screenshot({ path: testInfo.outputPath('dual-subtitles-fullscreen.png') });
	await page.keyboard.press('f');
	await upper(page).click();
	await expect(page.locator('.subs-layer')).toHaveCount(1);
	await expect(bottom).toContainText('Hello');
});
test('the translation can be hidden, leaving the spoken words lit as they are said, and stays hidden for the next film', async ({ page }, testInfo) => {
	const glossed = dualTimings();
	glossed.translations[1].units[0].glosses = ['hello'];
	await openPlayer(page, glossed);
	await seek(page, 3.2);
	const top = page.locator('.subs-layer[data-position="top"]'), bottom = page.locator('.subs-layer[data-position="bottom"]');
	// With more than one translation, the box is the icon before their list.
	const shown = page.getByRole('checkbox', { name: 'Translation', exact: true });
	await expect(page.getByRole('combobox', { name: /^(Lower translation|Translation)$/ }).locator('option:checked')).toHaveText('English gloss');
	await shown.uncheck();
	await expect(top).toHaveCount(0);
	await expect(bottom).not.toContainText('Good day');
	await expect(bottom).toContainText('Bonjour');
	// paused, the spoken word's gloss is still under it
	await expect(bottom.locator('.gl').first()).toHaveText('hello');
	await page.locator('.player-bar').screenshot({ path: testInfo.outputPath('translation-off.png') });
	await page.locator('.learn-player').screenshot({ path: testInfo.outputPath('translation-off-paused.png') });
	await page.locator('video').evaluate((v: HTMLVideoElement) => v.play());
	await expect(bottom.locator('.gl')).toHaveCount(0);
	await expect.poll(() => page.locator('video').evaluate((v: HTMLVideoElement) => v.currentTime)).toBeGreaterThan(3.3);
	await page.locator('video').evaluate((v: HTMLVideoElement) => v.pause());
	// With three, the same.
	const three = dualTimings();
	three.translations.push({ ...structuredClone(three.translations[1]), language: 'de' });
	await openPlayer(page, three);
	await seek(page, 3.2);
	const box = page.getByRole('checkbox', { name: 'Translation', exact: true });
	await expect(box).not.toBeChecked();
	await expect(page.locator('.subs-layer')).toHaveCount(1);
	await expect(bottom).toContainText('Bonjour');
	await expect(bottom).not.toContainText('Good day');
	await page.locator('.player-bar').screenshot({ path: testInfo.outputPath('translation-off-list.png') });
	await box.check();
	await expect(bottom).toContainText('Good day');
	await expect(top).toContainText('Hello');
	await page.locator('.player-bar').screenshot({ path: testInfo.outputPath('translation-on-list.png') });
});
test('opens each film with the translations the viewer last chose, where it has them', async ({ page }) => {
	const bottom = page.locator('.subs-layer[data-position="bottom"]'), top = page.locator('.subs-layer[data-position="top"]');
	await openPlayer(page, dualTimings());
	await putLower(page, 'English');
	await openPlayer(page, dualTimings());
	await seek(page, 3.2);
	await expect(upper(page)).toHaveAttribute('aria-pressed', 'true');
	await expect(bottom).toContainText('Hello');
	await expect(top).toContainText('Good day');
	// A film without both kinds in the viewer's language opens with one, and showing both there isn't kept.
	const french = dualTimings();
	french.translations[0].language = 'fr';
	await openPlayer(page, french);
	await expect(upper(page)).toHaveAttribute('aria-pressed', 'false');
	await expect(page.locator('.subs-layer')).toHaveCount(1);
	await upper(page).click();
	await upper(page).click();
	await openPlayer(page, dualTimings());
	await expect(upper(page)).toHaveAttribute('aria-pressed', 'true');
	await upper(page).click();
	await putLower(page, 'English gloss');
	await openPlayer(page, dualTimings());
	await seek(page, 3.2);
	await expect(upper(page)).toHaveAttribute('aria-pressed', 'false');
	await expect(page.locator('.subs-layer')).toHaveCount(1);
	await expect(bottom).toContainText('Good day');
	// Without a gloss, the subtitles it has.
	await openPlayer(page);
	await seek(page, 3.2);
	await expect(bottom).toContainText('Hello');
});

test('keeps the lines\' chips steady, and places equally tall watch-together and export buttons side by side', async ({ page }, testInfo) => {
	await page.route('**/__tweaks', (r) => r.fulfill({ status: 204 })); // the tweak panel's file is the developer's
	await openPlayer(page, dualTimings());
	await page.evaluate(() => document.fonts.ready);
	for (const width of [1440, 390]) {
		await page.setViewportSize({ width, height: 900 });
		await translationChip(page).scrollIntoViewIfNeeded();
		const spoken = page.getByLabel('Spoken words', { exact: true });
		const before = await spoken.boundingBox();
		await upper(page).click();
		expect(await spoken.boundingBox()).toEqual(before);
		await upper(page).click();
		expect(await spoken.boundingBox()).toEqual(before);
		const exported = (await page.locator('.downloads > summary').boundingBox())!;
		const together = (await page.getByRole('button', { name: 'Watch together', exact: true }).boundingBox())!;
		expect(exported.height).toBe(together.height);
		for (const box of [exported, together, ...await page.locator('.player-bar > *').evaluateAll((chips) => chips.map((c) => c.getBoundingClientRect().toJSON()))]) {
			expect(box.x).toBeGreaterThanOrEqual(0);
			expect(box.x + box.width).toBeLessThanOrEqual(width);
		}
		// Side by side, watching together first, where the window has room for both.
		if (width === 1440) {
			expect(exported.y).toBe(together.y);
			expect(exported.x - (together.x + together.width)).toBeGreaterThan(0);
			expect(exported.x - (together.x + together.width)).toBeLessThanOrEqual(16);
		}
		await expect(page.locator('.player-bar .downloads')).toHaveCount(0);
		await page.screenshot({ path: testInfo.outputPath(`player-settings-${width}.png`), fullPage: true });
	}
});

test('uses the bottom translation for navigation and repeat', async ({ page }) => {
	await openPlayer(page, dualTimings());
	await expect(upper(page)).toHaveAttribute('aria-pressed', 'true');
	await seek(page, 3.2);
	await page.getByRole('button', { name: 'Repeat subtitle', exact: true }).click();
	await expect(page.getByRole('status')).toHaveText('Repeating 1.00–6.00 s');
	await page.getByRole('button', { name: 'Pause', exact: true }).click();
	await putLower(page, 'English');
	await expect(page.getByRole('button', { name: 'Repeat subtitle', exact: true })).toHaveAttribute('aria-pressed', 'false');
	await page.getByRole('button', { name: 'Repeat subtitle', exact: true }).click();
	await expect(page.getByRole('status')).toHaveText('Repeating 2.00–5.00 s');
	await page.getByRole('button', { name: 'Pause', exact: true }).click();
	await seek(page, 4.5);
	await page.getByRole('button', { name: 'Back to subtitle' }).click();
	await expect.poll(() => page.locator('video').evaluate((v: HTMLVideoElement) => v.currentTime)).toBeCloseTo(2, 1);
	// Opening a legacy single-track learnsub has no dual controls or top layer.
	await openPlayer(page);
	await expect(upper(page)).toHaveCount(0);
	await seek(page, 3.2);
	await expect(page.locator('.subs-layer')).toHaveCount(1);
	await expect(page.locator('.subs-layer')).toContainText('Hello');
});

test('enables repeat without seeking, starts playback, and repeats the entire displayed frame', async ({ page }) => {
	await openPlayer(page);
	await seek(page, 3.8); // speech ended at 3.5, but this frame remains visible until 5
	await expect(page.locator('.subs-layer')).toContainText('Hello');
	await page.locator('video').evaluate((v: HTMLVideoElement) => {
		// Where it is when it is told to play: the `play` event comes a tenth of a second later, the video already moving.
		const play = v.play.bind(v);
		v.play = () => { v.dataset.startedAt ??= String(v.currentTime); return play(); };
		v.addEventListener('seeked', () => {
			if (Math.abs(v.currentTime - 2) < 0.1) v.dataset.looped = 'true';
		});
	});
	await page.getByLabel('Playback speed').selectOption('1.5');
	await page.getByRole('button', { name: 'Repeat subtitle', exact: true }).click();
	await expect(page.getByRole('button', { name: 'Repeat subtitle', exact: true })).toHaveAttribute('aria-pressed', 'true');
	await expect.poll(() => page.locator('video').evaluate((v: HTMLVideoElement) => Number(v.dataset.startedAt))).toBeCloseTo(3.8, 1);
	await expect.poll(() => page.locator('video').evaluate((v: HTMLVideoElement) => v.playbackRate)).toBe(1.5);
	await expect(page.locator('video')).toHaveAttribute('data-looped', 'true');
	await expect(page.locator('.subs-layer')).toContainText('Hello');
	await page.getByRole('button', { name: 'Pause', exact: true }).click();
	await seek(page, 8);
	await expect(page.getByRole('button', { name: 'Repeat subtitle', exact: true })).toHaveAttribute('aria-pressed', 'false');
	await expect(page.locator('.subs-layer')).toContainText('Thanks');
});

test('paginates a long semantic group and navigates and repeats the displayed page', async ({ page }) => {
	const subtitles = structuredClone(timings);
	subtitles.translations[0].units = [{
		start: 2, end: 11,
		src: [[0, [0, 7], 2, 4], [1, [0, 5], 7, 9]],
		tr: [[0, [0, 5]], [1, [0, 6]]], influence: [[1, 0], [0, 1]]
	}];
	await openPlayer(page, subtitles);
	await seek(page, 3);
	await expect(page.locator('.subs-layer')).toContainText('Hello');
	await expect(page.locator('.subs-layer')).not.toContainText('Thanks');
	await page.locator('media-container').focus();
	await page.keyboard.press('ArrowRight');
	await expect.poll(() => page.locator('video').evaluate((v: HTMLVideoElement) => v.currentTime)).toBeCloseTo(7, 1);
	await expect(page.locator('.subs-layer')).toContainText('Thanks');
	await expect(page.locator('.subs-layer')).not.toContainText('Hello');
	await page.getByRole('button', { name: 'Repeat subtitle', exact: true }).click();
	await expect(page.getByRole('status')).toHaveText('Repeating 7.00–11.00 s');
	await page.getByRole('button', { name: 'Pause', exact: true }).click();
	await seek(page, 3);
	await expect(page.getByRole('button', { name: 'Repeat subtitle', exact: true })).toHaveAttribute('aria-pressed', 'false');
	await expect(page.locator('.subs-layer')).toContainText('Hello');
});

test('releases repeat when a manual seek interrupts a loop seek', async ({ page }) => {
	await openPlayer(page);
	await seek(page, 4.5);
	await page.locator('video').evaluate((v: HTMLVideoElement) => {
		v.addEventListener('seeking', () => {
			if (v.currentTime < 3) { v.pause(); v.currentTime = 8; }
		}, { once: true });
	});
	await page.getByRole('button', { name: 'Repeat subtitle', exact: true }).click();
	await expect(page.getByRole('button', { name: 'Repeat subtitle', exact: true })).toHaveAttribute('aria-pressed', 'false');
	await expect.poll(() => page.locator('video').evaluate((v: HTMLVideoElement) => v.currentTime)).toBeCloseTo(8, 1);
});

test('enables repeat in place during playback', async ({ page }) => {
	await openPlayer(page);
	await seek(page, 3);
	await page.getByRole('button', { name: 'Play', exact: true }).click();
	const position = await page.getByRole('button', { name: 'Repeat subtitle', exact: true }).evaluate((button: HTMLButtonElement) => {
		const video = document.querySelector('video')!;
		const before = video.currentTime;
		button.click();
		return { before, after: video.currentTime, paused: video.paused };
	});
	expect(position.after).toBeCloseTo(position.before, 3);
	expect(position.paused).toBe(false);
	await expect(page.getByRole('status')).toHaveText('Repeating 2.00–5.00 s');
	await page.getByRole('button', { name: 'Repeat subtitle', exact: true }).click();
	await expect.poll(() => page.locator('video').evaluate((v: HTMLVideoElement) => v.paused)).toBe(false);
});

test('navigates frame starts in both directions, with the two-second restart rule', async ({ page }) => {
	await openPlayer(page);
	await seek(page, 8.5); // 1.5 seconds into the second display frame
	await page.locator('media-container').focus();
	await page.keyboard.press('ArrowLeft');
	await expect.poll(() => page.locator('video').evaluate((v: HTMLVideoElement) => v.currentTime)).toBeCloseTo(2, 1);
	await page.keyboard.press('ArrowRight');
	await expect.poll(() => page.locator('video').evaluate((v: HTMLVideoElement) => v.currentTime)).toBeCloseTo(7, 1);
	await seek(page, 9.2); // more than two seconds into that frame: restart it
	await page.keyboard.press('ArrowLeft');
	await expect.poll(() => page.locator('video').evaluate((v: HTMLVideoElement) => v.currentTime)).toBeCloseTo(7, 1);
	await page.locator('.site-foot').click({ position: { x: 1, y: 1 } }); // A and D, like ← and →, from anywhere
	await page.keyboard.press('a');
	await expect.poll(() => page.locator('video').evaluate((v: HTMLVideoElement) => v.currentTime)).toBeCloseTo(2, 1);
	await page.keyboard.press('d');
	await expect.poll(() => page.locator('video').evaluate((v: HTMLVideoElement) => v.currentTime)).toBeCloseTo(7, 1);
	await page.evaluate(() => document.body.append(Object.assign(document.createElement('input'), { id: 'typing' })));
	await page.locator('#typing').focus(); // Alt+A and Alt+D, while typing too
	await page.keyboard.press('Alt+a');
	await expect.poll(() => page.locator('video').evaluate((v: HTMLVideoElement) => v.currentTime)).toBeCloseTo(2, 1);
	await page.keyboard.press('Alt+d');
	await expect.poll(() => page.locator('video').evaluate((v: HTMLVideoElement) => v.currentTime)).toBeCloseTo(7, 1);
	await expect(page.locator('#typing')).toHaveValue('');
	await seek(page, 6.5); // between frames: navigate the surrounding starts
	await page.getByRole('button', { name: 'Back to subtitle' }).click();
	await expect.poll(() => page.locator('video').evaluate((v: HTMLVideoElement) => v.currentTime)).toBeCloseTo(2, 1);
	await page.keyboard.press('ArrowRight');
	await expect.poll(() => page.locator('video').evaluate((v: HTMLVideoElement) => v.currentTime)).toBeCloseTo(7, 1);
});

test('repeats a frame clipped by the end of the video', async ({ page }) => {
	const subtitles = structuredClone(timings);
	subtitles.translations[0].units[1].end = 14;
	await openPlayer(page, subtitles);
	await seek(page, 11.8);
	await page.getByRole('button', { name: 'Repeat subtitle', exact: true }).click();
	await expect(page.getByRole('status')).toHaveText('Repeating 7.00–12.00 s');
	for (let cycle = 0; cycle < 2; cycle++) {
		await seek(page, 11.8);
		await expect.poll(() => page.locator('video').evaluate((v: HTMLVideoElement) => v.currentTime)).toBeLessThan(8);
		await expect.poll(() => page.locator('video').evaluate((v: HTMLVideoElement) => v.paused)).toBe(false);
	}
	await page.getByRole('button', { name: 'Pause', exact: true }).click();
});

test('overlays fullscreen controls at the foot without resizing the video', async ({ page }, testInfo) => {
	await openPlayer(page);
	await seek(page, 3);
	await page.getByRole('button', { name: 'Fullscreen', exact: true }).click();
	await expect(page.locator('.subs-layer')).toContainText('Hello');
	await expect.poll(() => page.evaluate(() => {
		const surface = document.fullscreenElement ?? document.querySelector('media-container.expanded');
		return !!surface?.contains(document.querySelector('.subs-layer')) && !!surface?.contains(document.querySelector('video'));
	})).toBe(true);
	await expect(page.locator('.controls')).toHaveCSS('visibility', 'hidden');
	const picture = await page.locator('.picture').boundingBox();
	await page.mouse.move(200, 2);
	await expect(page.getByRole('button', { name: 'Exit fullscreen', exact: true })).toBeVisible();
	const controls = (await page.locator('.controls').boundingBox())!;
	expect(controls.y + controls.height).toBe(page.viewportSize()!.height);
	expect(await page.locator('.picture').boundingBox()).toEqual(picture);
	await page.screenshot({ path: testInfo.outputPath('fullscreen.png') });
	await page.getByRole('button', { name: 'Exit fullscreen', exact: true }).click();
	await expect(page.getByRole('button', { name: 'Fullscreen', exact: true })).toBeVisible();
});

test('uses an in-page fullscreen fallback and leaves editing keys alone', async ({ page }) => {
	await openPlayer(page);
	await page.evaluate(() => Object.defineProperty(document, 'fullscreenEnabled', { configurable: true, value: false }));
	await seek(page, 3);
	// Safari does not focus buttons on mouse click; test keyboard focus restoration explicitly.
	await page.getByRole('button', { name: 'Fullscreen', exact: true }).focus();
	await page.keyboard.press('Enter');
	await expect(page.locator('media-container')).toHaveClass(/expanded/);
	await page.keyboard.press('Tab'); // reveal controls for keyboard navigation
	await page.getByRole('button', { name: 'Exit fullscreen', exact: true }).focus();
	await page.keyboard.press('Tab');
	await expect.poll(() => page.evaluate(() => !!document.querySelector('media-container')?.contains(document.activeElement))).toBe(true);
	await page.keyboard.press('Shift+Tab');
	await expect(page.getByRole('button', { name: 'Exit fullscreen', exact: true })).toBeFocused();
	await page.keyboard.press('Escape');
	await expect(page.locator('media-container')).not.toHaveClass(/expanded/);
	await expect(page.getByRole('button', { name: 'Fullscreen', exact: true })).toBeFocused();
	await page.getByLabel('Spoken words size', { exact: true }).focus();
	await page.keyboard.press('ArrowLeft');
	await expect.poll(() => page.locator('video').evaluate((v: HTMLVideoElement) => v.currentTime)).toBeCloseTo(3, 1);
});

test('hides fullscreen controls and cursor after half a second, while preserving keyboard and drag access', async ({ page }) => {
	await openPlayer(page);
	await page.evaluate(() => Object.defineProperty(document, 'fullscreenEnabled', { configurable: true, value: false }));
	await page.getByRole('button', { name: 'Fullscreen', exact: true }).click();
	await expect(page.locator('.controls')).toHaveCSS('visibility', 'hidden');
	await page.mouse.move(200, 300);
	const moved = Date.now();
	await expect(page.locator('.controls')).toHaveCSS('visibility', 'visible');
	// They hide half a second after the pointer stops: never sooner, however slow the machine is to notice.
	await expect(page.locator('.controls')).toHaveCSS('visibility', 'hidden', { timeout: 5000 });
	expect(Date.now() - moved).toBeGreaterThanOrEqual(450);
	await expect(page.locator('media-container')).toHaveCSS('cursor', 'none');
	// A pointer resting anywhere on the bar, including its foot at the screen edge, keeps it open.
	const bar = (await page.locator('.controls').boundingBox())!;
	await page.mouse.move(200, bar.y + bar.height - 1);
	await expect(page.locator('media-container')).not.toHaveCSS('cursor', 'none');
	await expect(page.locator('.controls')).toHaveCSS('visibility', 'visible');
	await page.waitForTimeout(1100);
	await expect(page.locator('.controls')).toHaveCSS('visibility', 'visible');
	await page.mouse.move(200, 300);
	await expect(page.locator('.controls')).toHaveCSS('visibility', 'hidden', { timeout: 5000 });
	await page.keyboard.press('Tab');
	await expect(page.locator('media-time-slider media-slider-thumb')).toBeFocused();
	await page.waitForTimeout(1100);
	await expect(page.locator('.controls')).toHaveCSS('visibility', 'visible');
	await page.mouse.move(200, bar.y + 12); // on the timeline
	await page.mouse.down();
	await page.waitForTimeout(1100);
	await expect(page.locator('.controls')).toHaveCSS('visibility', 'visible');
	await page.mouse.up();
	await page.mouse.move(200, 300);
	await expect(page.locator('.controls')).toHaveCSS('visibility', 'hidden', { timeout: 2000 });
	await page.keyboard.press('Escape');
	await expect(page.locator('.controls')).toHaveCSS('visibility', 'visible');
	await expect(page.locator('media-container')).not.toHaveCSS('cursor', 'none');
});

test('reveals fullscreen controls with a touch when no mouse is available', async ({ browser }) => {
	const context = await browser.newContext({ hasTouch: true, viewport: { width: 390, height: 844 } });
	try {
		const page = await context.newPage();
		await openPlayer(page);
		await page.evaluate(() => Object.defineProperty(document, 'fullscreenEnabled', { configurable: true, value: false }));
		await page.getByRole('button', { name: 'Fullscreen', exact: true }).tap();
		await expect(page.locator('.controls')).toHaveCSS('visibility', 'hidden');
		await page.touchscreen.tap(200, 300);
		await expect(page.getByRole('button', { name: 'Exit fullscreen', exact: true })).toBeVisible();
		await page.getByRole('button', { name: 'Exit fullscreen', exact: true }).tap();
		await expect(page.locator('media-container')).not.toHaveClass(/expanded/);
	} finally { await context.close(); }
});

test('does not keep fullscreen controls open for a closed speed dropdown', async ({ page }) => {
	await openPlayer(page);
	await page.evaluate(() => Object.defineProperty(document, 'fullscreenEnabled', { configurable: true, value: false }));
	await page.getByRole('button', { name: 'Fullscreen', exact: true }).click();
	await page.mouse.move(200, 2);
	// Native pickers can dismiss without changing the value and leave the select focused.
	await page.getByLabel('Playback speed').focus();
	await page.mouse.move(200, 300);
	await expect(page.locator('.controls')).toHaveCSS('visibility', 'hidden', { timeout: 2000 });
});

test('shows keyboard focus on the timeline and keeps phone controls inside the player', async ({ page }) => {
	await openPlayer(page);
	await page.locator('media-container').focus();
	await page.keyboard.press('Tab');
	await expect(page.locator('media-time-slider media-slider-thumb')).toBeFocused();
	await expect(page.locator('media-time-slider media-slider-thumb')).toHaveCSS('opacity', '1');
	await page.setViewportSize({ width: 320, height: 720 });
	const clipped = await page.locator('media-container').evaluate((player) => {
		const bounds = player.getBoundingClientRect();
		return [...player.querySelectorAll<HTMLElement>('button,select,[role="button"]')]
			.filter((control) => control.getClientRects().length)
			.filter((control) => {
				const rect = control.getBoundingClientRect();
				return rect.left < bounds.left || rect.right > bounds.right;
			}).map((control) => control.getAttribute('aria-label'));
	});
	expect(clipped).toEqual([]);
});

test('Space, K, F and Q work from anywhere on the page except text fields, and Alt+K and Alt+Q in them too', async ({ page }) => {
	await openPlayer(page);
	await page.evaluate(() => Object.defineProperty(document, 'fullscreenEnabled', { configurable: true, value: false }));
	const expanded = page.locator('media-container.expanded');
	const paused = () => page.locator('video').evaluate((v: HTMLVideoElement) => v.paused);
	await page.locator('.site-foot').click({ position: { x: 1, y: 1 } }); // focus outside the player
	await page.keyboard.press('Space');
	await expect.poll(paused).toBe(false);
	await page.keyboard.press('k');
	await expect.poll(paused).toBe(true);
	await page.keyboard.press('f');
	await expect(expanded).toHaveCount(1);
	await page.keyboard.press('f');
	await expect(expanded).toHaveCount(0);
	await page.locator('.site-foot').click({ position: { x: 1, y: 1 } });
	await page.evaluate(() => document.body.append(Object.assign(document.createElement('input'), { id: 'typing' })));
	await page.locator('#typing').focus();
	await page.keyboard.press('Space');
	await page.keyboard.press('k');
	await page.keyboard.press('f');
	await expect(page.locator('#typing')).toHaveValue(' kf');
	expect(await paused()).toBe(true);
	await expect(expanded).toHaveCount(0);
	await page.keyboard.press('Alt+k');
	await expect.poll(paused).toBe(false);
	await page.keyboard.press('Alt+k');
	await expect.poll(paused).toBe(true);
	await expect(page.locator('#typing')).toHaveValue(' kf');
	// Q and Alt+Q turn the word-by-word gloss on and off, Alt+Q while typing too.
	const gloss = page.getByRole('checkbox', { name: /^Word-by-word gloss/ });
	const glossOn = await gloss.isChecked();
	await page.keyboard.press('q');
	await expect(page.locator('#typing')).toHaveValue(' kfq');
	await expect(gloss).toBeChecked({ checked: glossOn });
	await page.keyboard.press('Alt+q');
	await expect(gloss).toBeChecked({ checked: !glossOn });
	await page.locator('.site-foot').click({ position: { x: 1, y: 1 } });
	await page.keyboard.press('q');
	await expect(gloss).toBeChecked({ checked: glossOn });
	// Space plays from a button just clicked, but presses one the keyboard went to.
	await page.getByRole('button', { name: 'Advanced view' }).click();
	const advanced = page.getByRole('button', { name: 'Advanced view' });
	await expect(advanced).toHaveAttribute('aria-pressed', 'true');
	await page.keyboard.press('Space');
	await expect.poll(paused).toBe(false);
	await expect(advanced).toHaveAttribute('aria-pressed', 'true');
	await page.keyboard.press('Space');
	await expect.poll(paused).toBe(true);
	await page.keyboard.press('Shift+Tab');
	await page.keyboard.press('Tab');
	await expect(advanced).toBeFocused();
	await page.keyboard.press('Space');
	await expect(advanced).toHaveAttribute('aria-pressed', 'false');
	expect(await paused()).toBe(true);
});

test('subtitle sizes scale each kind of line, keep it on screen, and are kept for the next film', async ({ page }, testInfo) => {
	const spoken = 'Bonjour tout le monde et merci beaucoup pour cette belle soirée que nous passons tous ensemble ici';
	const shown = 'Hello everyone and thank you very much for this lovely evening that we are all spending together here tonight';
	const spans = (text: string) => [...text.matchAll(/\S+/g)].map((m) => [0, [m.index, m.index + m[0].length]] as [number, [number, number]]);
	const srcSpans = spans(spoken);
	const trSpans = spans(shown);
	const long: Timings = { ...timings, source: { cues: [[1000, 7000, 'unused']], texts: [spoken] }, translations: [{
		kind: 'subtitles', language: 'en', cues: [[1000, 7000, 'unused']], texts: [shown],
		units: [{ start: 1, end: 7, src: srcSpans.map(([i, r], k) => [i, r, 2 + k * 0.2, 2.15 + k * 0.2]), tr: trSpans,
			influence: trSpans.map((_, t) => srcSpans.map((_, s) => Number(s === Math.floor(t * srcSpans.length / trSpans.length)))) }] }] };
	await openPlayer(page, long);
	await seek(page, 3);
	const lines = page.locator('.subs-layer .ln');
	const measure = () => lines.evaluateAll((ls) => {
		const picture = document.querySelector('.picture')!.getBoundingClientRect();
		const texts = ls.map((l) => (l as HTMLElement).querySelector('.layer')!);
		return { count: ls.length, sizes: ls.map((l) => parseFloat(getComputedStyle(l).fontSize)),
			onScreen: texts.every((l) => { const r = document.createRange(); r.selectNodeContents(l); const b = r.getBoundingClientRect();
				return b.left >= picture.left && b.right <= picture.right && b.top >= picture.top && b.bottom <= picture.bottom; }) };
	});
	await expect(lines.first()).toBeVisible();
	const before = await measure();
	await page.locator('.learn-player').screenshot({ path: testInfo.outputPath('learnsub-100.png') });
	await page.getByLabel('Spoken words size', { exact: true }).selectOption('200');
	await page.getByLabel('Translation size', { exact: true }).selectOption('200');
	await expect.poll(async () => (await measure()).count).toBeGreaterThan(before.count);
	const after = await measure();
	expect(Math.max(...after.sizes)).toBeCloseTo(Math.max(...before.sizes) * 2, 1);
	expect(after.onScreen).toBe(true);
	// Larger text doesn't scatter the spoken words into scraps.
	expect((await page.locator('.subs-layer .ln').first().locator('.fill').textContent())!.split(/\s+/).length).toBeGreaterThan(3);
	await page.locator('.learn-player').screenshot({ path: testInfo.outputPath('learnsub-200.png') });
	await page.getByLabel('Translation size', { exact: true }).selectOption('75');
	await page.reload();
	await page.locator('input[type=file][accept^="video/"]').setInputFiles(videoPath);
	await expect(page.getByLabel('Spoken words size', { exact: true })).toHaveValue('200');
	await expect(page.getByLabel('Translation size', { exact: true })).toHaveValue('75');
});

/** A learnsub with signs (text in the picture, translated) in `lang`: two signs up together, twelve long ones together, then
 * one alone. */
const notice = (k: number) => `Notice ${k + 1}: the harbour ferry to the islands leaves from platform ${k + 3} once the storm has passed`;
function signTimings(base: Timings = timings, lang = 'en'): Timings {
	return { ...structuredClone(base), signs: { [lang]: [
		[2000, 5000, 'Mom'], [2000, 5000, 'Darling, are you home yet?'],
		...Array.from({ length: 12 }, (_, k): [number, number, string] => [6000, 9000, notice(k)]),
		[10000, 11000, 'The next day']
	] } };
}
const twelve = Array.from({ length: 12 }, (_, k) => notice(k));

/** Opens `subtitles` in a window `width` × `height` with Tight display on or off. */
async function openSigns(page: Page, subtitles: Timings, tight: boolean, [width, height] = [1100, 1000]) {
	await page.setViewportSize({ width, height });
	await page.addInitScript((on) => localStorage.setItem('player-tight', on), tight ? '1' : '0');
	await openPlayer(page, subtitles);
}

/** The signs up and where: in the bar when it shows (each column), in the card (each sign), with the picture's box and
 * the top of the dialogue's lines (null with none up). */
const shownSigns = (page: Page) => page.evaluate(() => {
	const box = (e: Element) => { const r = e.getBoundingClientRect(); return { left: r.left, top: r.top, right: r.right, bottom: r.bottom }; };
	const bar = document.querySelector('.signs .bar'), card = document.querySelector('.signs .card');
	const signs = (within: Element, each: string) => [...within.querySelectorAll(each)].map((e) => ({ text: e.textContent, ...box(e) }));
	return {
		picture: box(document.querySelector('.picture')!),
		bar: bar && getComputedStyle(bar).visibility === 'visible' && bar.querySelector('.col') ? { ...box(bar), signs: signs(bar, '.col') } : null,
		card: card ? { ...box(card), signs: signs(card, '.sign') } : null,
		dialogueTop: Math.min(...[...document.querySelectorAll('.subs-layer[data-position="bottom"] .blk')].map((b) => b.getBoundingClientRect().top), Infinity)
	};
});
type Box = { left: number; top: number; right: number; bottom: number };
const inside = (inner: Box, outer: Box) => inner.left >= outer.left - 0.5 && inner.right <= outer.right + 0.5 && inner.top >= outer.top - 0.5 && inner.bottom <= outer.bottom + 0.5;

test('signs show in the bar when the film leaves one', async ({ page }, testInfo) => {
	await openSigns(page, signTimings(), false);
	await seek(page, 3);
	await expect.poll(async () => (await shownSigns(page)).bar?.signs.map((s) => s.text)).toEqual(['Mom', 'Darling, are you home yet?']);
	const { picture, bar, card } = await shownSigns(page);
	expect(card).toBeNull();
	// Above the picture, side by side, each inside the bar.
	expect(bar!.bottom).toBeLessThanOrEqual(picture.top + 0.5);
	const [first, second] = bar!.signs;
	expect(second.left).toBeGreaterThanOrEqual(first.right - 0.5);
	expect(second.top).toBeLessThan(first.bottom);
	for (const sign of bar!.signs) expect(inside(sign, bar!)).toBe(true);
	await page.locator('.viewport').screenshot({ path: testInfo.outputPath('signs-bar.png') });
	// One alone, and none between groups once a brief one's hold is over.
	await seek(page, 10.5);
	await expect.poll(async () => (await shownSigns(page)).bar?.signs.map((s) => s.text)).toEqual(['The next day']);
	await seek(page, 11.8);
	await expect.poll(async () => { const s = await shownSigns(page); return [s.bar, s.card]; }).toEqual([null, null]);
});

test('a group of signs that doesn\'t fit the bar shows in the card', async ({ page }, testInfo) => {
	await openSigns(page, signTimings(), false);
	await seek(page, 7);
	await expect.poll(async () => (await shownSigns(page)).card?.signs.map((s) => s.text)).toEqual(twelve);
	const { picture, bar, card, dialogueTop } = await shownSigns(page);
	expect(bar).toBeNull();
	// The card stops above the dialogue's lines, in the picture, and every sign is wholly in it.
	expect(dialogueTop).toBeLessThan(picture.bottom);
	expect(card!.bottom).toBeLessThanOrEqual(dialogueTop + 0.5);
	expect(inside(card!, picture)).toBe(true);
	for (const sign of card!.signs) expect(inside(sign, card!), sign.text!).toBe(true);
	await page.locator('.viewport').screenshot({ path: testInfo.outputPath('signs-card-tall.png') });
	// The next group tries the bar again.
	await seek(page, 3);
	await expect.poll(async () => (await shownSigns(page)).bar?.signs.length).toBe(2);
});

test('with Tight on, signs show in the card, and move there when the bar goes', async ({ page }, testInfo) => {
	await openSigns(page, signTimings(), false);
	await seek(page, 3);
	await expect.poll(async () => (await shownSigns(page)).bar?.signs.length).toBe(2);
	await page.getByRole('button', { name: 'Tight display', exact: true }).click();
	await expect.poll(async () => (await shownSigns(page)).card?.signs.map((s) => s.text)).toEqual(['Mom', 'Darling, are you home yet?']);
	const { picture, bar, card } = await shownSigns(page);
	expect(bar).toBeNull();
	expect(inside(card!, picture)).toBe(true);
	expect(await page.locator('video').evaluate((v: HTMLVideoElement) => v.currentTime)).toBe(3);
	await page.locator('.viewport').screenshot({ path: testInfo.outputPath('signs-card.png') });
});

test('in dual mode the signs card is below the top translation', async ({ page }, testInfo) => {
	await openSigns(page, signTimings(dualTimings()), true);
	await seek(page, 3.2);
	await expect(upper(page)).toHaveAttribute('aria-pressed', 'true');
	await expect(page.locator('.subs-layer[data-position="top"]')).toContainText('Hello');
	await expect.poll(async () => (await shownSigns(page)).card?.signs.length).toBe(2);
	const topBottom = Math.max(...await page.locator('.subs-layer[data-position="top"] .blk').evaluateAll((bs) => bs.map((b) => b.getBoundingClientRect().bottom)));
	const { picture, card } = await shownSigns(page);
	expect(card!.top).toBeGreaterThanOrEqual(topBottom);
	expect(inside(card!, picture)).toBe(true);
	await page.locator('.viewport').screenshot({ path: testInfo.outputPath('signs-dual.png') });
});

test('in dual mode the top lines are measured when they change, not as the film plays', async ({ page }) => {
	await openSigns(page, signTimings(dualTimings()), true);
	await seek(page, 3.2);
	await expect(page.locator('.subs-layer[data-position="top"]')).toContainText('Hello');
	await page.evaluate(() => {
		const rect = Element.prototype.getBoundingClientRect, w = window as unknown as { topMeasured: number };
		w.topMeasured = 0;
		Element.prototype.getBoundingClientRect = function () {
			if (this.matches('.subs-layer[data-position="top"] > *')) w.topMeasured++;
			return rect.call(this);
		};
	});
	const measured = () => page.evaluate(() => (window as unknown as { topMeasured: number }).topMeasured);
	for (const t of [3.6, 4.0, 4.4]) await seek(page, t); // the same lines, at other times
	await page.waitForTimeout(300);
	expect(await measured()).toBe(0);
	await seek(page, 8); // other lines
	await expect(page.locator('.subs-layer[data-position="top"]')).toContainText('Thanks');
	await expect.poll(measured).toBeGreaterThan(0);
});

test('the Signs chip hides them, is remembered, and is absent without signs', async ({ page, browser }, testInfo) => {
	await openSigns(page, signTimings(), false);
	await seek(page, 3);
	const chip = page.getByRole('checkbox', { name: 'Signs', exact: true });
	await expect(chip).toBeChecked();
	await expect.poll(async () => (await shownSigns(page)).bar?.signs.length).toBe(2);
	await page.locator('.player-bar').screenshot({ path: testInfo.outputPath('signs-chip-on.png') });
	await chip.uncheck();
	await expect(page.locator('.signs')).toHaveCount(0);
	await page.locator('.player-bar').screenshot({ path: testInfo.outputPath('signs-chip-off.png') });
	await page.reload();
	await page.locator('input[type=file][accept^="video/"]').setInputFiles(videoPath);
	await expect.poll(() => page.locator('video').evaluate((v: HTMLVideoElement) => v.readyState)).toBeGreaterThanOrEqual(2);
	await seek(page, 3);
	await expect(chip).not.toBeChecked();
	await expect(page.locator('.signs')).toHaveCount(0);
	await chip.check();
	await expect.poll(async () => (await shownSigns(page)).bar?.signs.length).toBe(2);

	// Signs only in French, watched in English: no chip, no signs.
	const other = await browser.newPage();
	await openSigns(other, signTimings(timings, 'fr'), false);
	await seek(other, 3);
	await expect(other.getByRole('checkbox', { name: 'Spoken words', exact: true })).toBeVisible();
	await expect(other.getByRole('checkbox', { name: 'Signs', exact: true })).toHaveCount(0);
	await expect(other.locator('.signs')).toHaveCount(0);
	await other.close();
});

/** A long unit drawn over two pages (Bonjour / Hello, then Merci / Thanks), each spoken word with its gloss. */
function glossedTimings(): Timings {
	const t = structuredClone(timings);
	t.translations[0].units = [{
		start: 2, end: 11,
		src: [[0, [0, 7], 2, 4], [1, [0, 5], 7, 9]],
		tr: [[0, [0, 5]], [1, [0, 6]]], influence: [[1, 0], [0, 1]],
		glosses: ['good day', 'thank you']
	}];
	return t;
}
const advancedButton = (page: Page) => page.getByRole('button', { name: 'Advanced view', exact: true });

test('the Advanced view button, off unless turned on, is remembered, and is offered in fullscreen and on a phone', async ({ page }) => {
	await openPlayer(page);
	await expect(advancedButton(page)).toHaveAttribute('aria-pressed', 'false');
	await expect(advancedButton(page)).toHaveAttribute('title', 'Advanced view');
	await advancedButton(page).click();
	await expect(advancedButton(page)).toHaveAttribute('aria-pressed', 'true');
	expect(await page.evaluate(() => localStorage.getItem('player-advanced'))).toBe('1');
	await page.reload();
	await page.locator('input[type=file][accept^="video/"]').setInputFiles(videoPath);
	await expect(advancedButton(page)).toHaveAttribute('aria-pressed', 'true');
	await advancedButton(page).click();
	await expect(advancedButton(page)).toHaveAttribute('aria-pressed', 'false');
	expect(await page.evaluate(() => localStorage.getItem('player-advanced'))).toBe('0');
	await page.evaluate(() => Object.defineProperty(document, 'fullscreenEnabled', { configurable: true, value: false }));
	await page.getByRole('button', { name: 'Fullscreen', exact: true }).click();
	await expect(page.locator('media-container')).toHaveClass(/expanded/);
	await page.mouse.move(200, 2);
	await expect(advancedButton(page)).toBeVisible();
	await page.keyboard.press('Escape');
	await page.setViewportSize({ width: 390, height: 844 });
	await expect(advancedButton(page)).toBeVisible();
	await expect(page.getByRole('button', { name: 'Tight display', exact: true })).toBeHidden();
});

test('paused, the page on screen shows its words\' glosses, at its edge; playing, none unless Advanced view is on', async ({ page }, testInfo) => {
	await openPlayer(page, glossedTimings());
	await seek(page, 2.5);
	// Each line is drawn twice, an outline layer under a fill layer, each with its glosses: the fill's are counted.
	const layer = page.locator('.subs-layer'), glosses = layer.locator('.fill .gl');
	const edge = () => layer.locator('.blk').first().getAttribute('style');
	// Paused (as the film opens): the page of the first sentence, with its gloss only.
	await expect(layer).toContainText('Hello');
	await expect(layer).not.toContainText('Thanks');
	await expect(glosses).toHaveText(['good day']);
	const paused = await edge();
	await page.screenshot({ path: testInfo.outputPath('paused-glosses.png') });
	await page.getByRole('button', { name: 'Play', exact: true }).click();
	await expect(glosses).toHaveCount(0);
	await expect(layer).toContainText('Hello');
	expect(await edge()).toBe(paused);
	await page.getByRole('button', { name: 'Pause', exact: true }).click();
	await seek(page, 2.5); // on the first page, however long playing took
	await expect(glosses).toHaveText(['good day']);
	await expect(layer).not.toContainText('Thanks');
	await advancedButton(page).click();
	await seek(page, 2.5);
	await page.getByRole('button', { name: 'Play', exact: true }).click();
	await expect.poll(() => page.locator('video').evaluate((v: HTMLVideoElement) => v.paused)).toBe(false);
	await expect(glosses).toHaveText(['good day']);
	await page.getByRole('button', { name: 'Pause', exact: true }).click();
});

/** A gloss of the first line with an idiom line under it (learnsubs/idiom.py), its two words linked to the spoken one. */
function idiomTimings(): Timings {
	const t = structuredClone(timings), [tr] = t.translations;
	t.translations[0] = { ...tr, kind: 'gloss', texts: ['Good day', 'Thanks'],
		units: [{ ...tr.units[0], tr: [[0, [0, 4]], [0, [5, 8]]], influence: [[1], [1]],
			idiom: { tr: [[0, [0, 5]], [0, [6, 11]]], influence: [[1], [1]] } }, tr.units[1]],
		idioms: { cues: [[2000, 5000, 'unused']], texts: ['Hello there'] } };
	return t;
}

test('a gloss’s idiom line is drawn under its translation in Advanced view only, smaller, lit by its own links', async ({ page }, testInfo) => {
	await page.route('**/__tweaks', (r) => r.fulfill({ status: 204 })); // the tweak panel's file is the developer's
	await openPlayer(page, idiomTimings());
	const layer = page.locator('.subs-layer');
	await seek(page, 3.2); // the spoken word is said (3-3.5 s)
	await expect(layer).toContainText('Good day');
	await expect(layer).not.toContainText('Hello there'); // paused, Advanced view off
	await page.screenshot({ path: testInfo.outputPath('idiom-off.png') });
	await advancedButton(page).click();
	await seek(page, 3.2);
	await expect(layer).toContainText('Hello there');
	const size = (text: string) => layer.locator('.fill', { hasText: text }).first().evaluate((e) => parseFloat(getComputedStyle(e.closest('.ln')!).fontSize));
	expect(await size('Hello')).toBeLessThan(await size('Good'));
	const box = (text: string) => layer.locator('.fill span', { hasText: text }).first().boundingBox();
	expect((await box('Hello'))!.y).toBeGreaterThan((await box('Good'))!.y);
	await page.screenshot({ path: testInfo.outputPath('idiom-paused.png') });
	await page.getByRole('button', { name: 'Play', exact: true }).click();
	await expect.poll(() => page.locator('video').evaluate((v: HTMLVideoElement) => v.paused)).toBe(false);
	await expect(layer).toContainText('Hello there'); // playing, with Advanced view on
	await page.getByRole('button', { name: 'Pause', exact: true }).click();
	await seek(page, 3.2);
	await page.screenshot({ path: testInfo.outputPath('idiom-advanced.png') });
	await advancedButton(page).click();
});

test('All translations saves each translation zipped, named for it, the shown one as its own download is', async ({ page }) => {
	await page.route('**/__tweaks', (r) => r.fulfill({ status: 204 })); // the tweak panel's file is the developer's
	const two = glossedTimings();
	two.translations.push({ ...structuredClone(two.translations[0]), kind: 'gloss', language: 'de', texts: ['Hallo', 'Danke!'] }); // as long as the English: the units' spans are its
	await openPlayer(page, two);
	// Saved as downloads, where there's no save dialog to give it.
	await page.evaluate(() => { Object.defineProperty(window, 'showSaveFilePicker', { value: undefined, configurable: true }); });
	const saved: { name: string; bytes: Buffer }[] = [];
	page.on('download', async (d) => { saved.push({ name: d.suggestedFilename(), bytes: readFileSync((await d.path())!) }); });
	await page.locator('.downloads > summary').click();
	await page.getByRole('button', { name: 'All translations (.ass)', exact: true }).click();
	await expect.poll(() => saved.length).toBe(1);
	expect(saved[0].name).toMatch(/\.learnsubs\.zip$/);
	const stem = saved[0].name.replace(/\.learnsubs\.zip$/, '');
	const zip = unzipSync(new Uint8Array(saved[0].bytes));
	expect(Object.keys(zip)).toEqual([`${stem}.learnsub.en.ass`, `${stem}.gloss.de.ass`]);
	expect(strFromU8(zip[`${stem}.gloss.de.ass`])).toContain('Hallo');
	await page.locator('.downloads > summary').click();
	await page.getByRole('button', { name: 'Subtitles for VLC/mpv (.ass)', exact: true }).click();
	await expect.poll(() => saved.length).toBe(2);
	expect(saved[1].name).toBe(`${stem}.learnsub.en.ass`); // the shown translation, English, as it was zipped
	expect(saved[1].bytes.toString('utf8')).toBe(strFromU8(zip[`${stem}.learnsub.en.ass`]));
});
test('the .ass download is the same with Advanced view off and on, playing and paused', async ({ page }) => {
	await page.route('**/__tweaks', (r) => r.fulfill({ status: 204 })); // the tweak panel's file is the developer's
	await openPlayer(page, glossedTimings());
	await page.evaluate(() => { Object.defineProperty(window, 'showSaveFilePicker', { value: undefined, configurable: true }); });
	const download = async () => {
		const pending = page.waitForEvent('download');
		await page.locator('.downloads > summary').click();
		await page.getByRole('button', { name: 'Subtitles for VLC/mpv (.ass)', exact: true }).click();
		return readFileSync((await (await pending).path())!, 'utf8');
	};
	await seek(page, 2.5);
	const ass = await download(); // paused, Advanced view off
	expect(ass).toContain('Bonjour');
	await page.getByRole('button', { name: 'Play', exact: true }).click();
	expect(await download()).toBe(ass);
	await page.getByRole('button', { name: 'Pause', exact: true }).click();
	await advancedButton(page).click();
	expect(await download()).toBe(ass);
	await page.getByRole('button', { name: 'Play', exact: true }).click();
	expect(await download()).toBe(ass);
	await page.getByRole('button', { name: 'Pause', exact: true }).click();
});

test('Subtitle hold, off unless turned on, draws lines into empty time around them and repeats the held line by its own time', async ({ page }, testInfo) => {
	await openPlayer(page);
	const hold = page.getByRole('button', { name: 'Subtitle hold', exact: true });
	const layer = page.locator('.subs-layer');
	const repeat = page.getByRole('button', { name: 'Repeat subtitle', exact: true });
	await expect(hold).toHaveAttribute('aria-pressed', 'false');
	// The lines are 2–5 s and 7–10 s: a 2 s gap, 1 s of it to the second line's advance and 1 s to the first's hold.
	await seek(page, 5.5);
	await expect(layer).not.toContainText('Hello');
	await expect(repeat).toBeDisabled();
	await hold.click();
	await expect(hold).toHaveAttribute('aria-pressed', 'true');
	expect(await page.evaluate(() => localStorage.getItem('player-hold'))).toBe('1');
	await expect(layer).toContainText('Hello');
	await page.locator('.learn-player').screenshot({ path: testInfo.outputPath('hold-5.5s.png') });
	await seek(page, 6.5);
	await expect(layer).toContainText('Thanks');
	await expect(layer).not.toContainText('Hello');
	await seek(page, 1.2);
	await expect(layer).toContainText('Hello');
	await seek(page, 5.5);
	await repeat.click();
	await expect(page.getByRole('status')).toHaveText('Repeating 2.00–5.00 s');
});
