import { test, expect, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { upgradeTimings, type Timings } from '../src/lib/learnsub/versions';

// Run against a development or preview server with PLAYWRIGHT_TEST_BASE_URL set.
// Generate media instead of depending on a developer's movie or a network fixture.
let directory: string;
let videoPath: string;
const timings = {
	format: 'learnsub-timings', version: 1, lang: 'fr',
	tracks: { src: { cues: [[2000, 5000, 'unused'], [7000, 10000, 'unused']] }, en: { cues: [[2000, 5000, 'unused'], [7000, 10000, 'unused']] } },
	texts: { src: ['Bonjour', 'Merci'], en: ['Hello', 'Thanks'] },
	units: [
		{ start: 2, end: 5, src: [[0, [0, 7], 3, 3.5]], en: [[0, [0, 5]]], influence: [[1]] },
		{ start: 7, end: 10, src: [[1, [0, 5], 8, 8.5]], en: [[1, [0, 6]]], influence: [[1]] }
	]
};

test.beforeAll(() => {
	directory = mkdtempSync(join(tmpdir(), 'learnsubs-player-'));
	videoPath = join(directory, 'test.mp4');
	execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'color=c=0x182330:s=640x360:r=30', '-t', '12', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', videoPath]);
});
test.afterAll(() => rmSync(directory, { recursive: true, force: true }));

async function openPlayer(page: Page, subtitles: typeof timings | Timings = timings) {
	const base = process.env.PLAYWRIGHT_TEST_BASE_URL;
	if (!base) throw new Error('Set PLAYWRIGHT_TEST_BASE_URL to the server under test');
	await page.goto(`${base}/watch`);
	await page.locator('input[type=file][accept^="video/"]').setInputFiles(videoPath);
	await page.locator('input[type=file][accept^=".json"]').setInputFiles({ name: 'test.timings.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(subtitles)) });
	await expect.poll(() => page.locator('video').evaluate((v: HTMLVideoElement) => v.readyState)).toBeGreaterThanOrEqual(2);
}

async function seek(page: Page, time: number) {
	await page.locator('video').evaluate((v: HTMLVideoElement, t) => { v.currentTime = t; }, time);
	await expect.poll(() => page.locator('video').evaluate((v: HTMLVideoElement) => v.seeking)).toBe(false);
}

function dualTimings(): Timings {
	const t = upgradeTimings(structuredClone(timings));
	t.translations.push({
		kind: 'gloss', language: 'en', provenance: 'generated',
		cues: [[1000, 6000, 'unused']], texts: ['Good day'],
		units: [{ start: 1, end: 6, src: [[0, [0, 7], 3, 3.5]],
			tr: [[0, [0, 4]], [0, [5, 8]]], influence: [[0], [1]] }]
	});
	return t;
}

test('displays both translations with independent timing and matching, and swaps their positions', async ({ page }, testInfo) => {
	await openPlayer(page, dualTimings());
	await seek(page, 3.2);
	await expect(page.locator('.subs-layer')).toHaveCount(1);
	await expect(page.locator('.subs-layer')).toContainText('Hello');
	await page.getByLabel('Show both').check();
	const top = page.locator('.subs-layer[data-position="top"]');
	const bottom = page.locator('.subs-layer[data-position="bottom"]');
	await expect(top).toContainText('Hello');
	await expect(bottom).toContainText('Good day');
	await expect(top).toContainText('Bonjour');
	await expect(bottom).toContainText('Bonjour');
	// The unlinked gloss word stays dim while the independently matched words light up.
	await expect(bottom.locator('.fill span').filter({ hasText: /^Good$/ })).toHaveCSS('color', 'rgb(208, 208, 208)');
	await expect(bottom.locator('.fill span').filter({ hasText: /^day$/ })).toHaveCSS('color', 'rgb(255, 255, 255)');
	await expect(top.locator('.fill span').filter({ hasText: /^Hello$/ })).toHaveCSS('color', 'rgb(255, 255, 255)');
	await page.getByLabel('Show both').uncheck();
	await expect(bottom).toContainText('Hello');
	await expect(page.getByRole('combobox', { name: 'Translation', exact: true })).toHaveValue('0');
	// Alone and both each keep the kind chosen for them.
	await page.getByRole('combobox', { name: 'Translation', exact: true }).selectOption('1');
	await expect(bottom).toContainText('Good day');
	await page.getByLabel('Show both').check();
	await expect(bottom).toContainText('Good day');
	const picture = (await page.locator('.picture').boundingBox())!;
	expect((await top.locator('.blk').boundingBox())!.y).toBeLessThan(picture.y + picture.height / 2);
	expect((await bottom.locator('.blk').boundingBox())!.y).toBeGreaterThan(picture.y + picture.height / 2);
	await page.getByRole('combobox', { name: 'Lower translation', exact: true }).selectOption('0');
	await expect(top).toContainText('Good day');
	await expect(bottom).toContainText('Hello');
	await page.getByLabel('Spoken words').uncheck();
	await expect(top).not.toContainText('Bonjour');
	await expect(bottom).not.toContainText('Bonjour');
	await page.getByLabel('Spoken words').check();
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
	await page.getByLabel('Show both').uncheck();
	await expect(page.locator('.subs-layer')).toHaveCount(1);
	await expect(bottom).toContainText('Good day');
});
test('opens each film with the translations the viewer last chose, where it has them', async ({ page }) => {
	const bottom = page.locator('.subs-layer[data-position="bottom"]'), top = page.locator('.subs-layer[data-position="top"]');
	await openPlayer(page, dualTimings());
	await page.getByLabel('Show both').check();
	await page.getByRole('combobox', { name: 'Lower translation', exact: true }).selectOption('0');
	await openPlayer(page, dualTimings());
	await seek(page, 3.2);
	await expect(page.getByLabel('Show both')).toBeChecked();
	await expect(bottom).toContainText('Hello');
	await expect(top).toContainText('Good day');
	await page.getByLabel('Show both').uncheck();
	await page.getByRole('combobox', { name: 'Translation', exact: true }).selectOption('1');
	await openPlayer(page, dualTimings());
	await seek(page, 3.2);
	await expect(page.getByLabel('Show both')).not.toBeChecked();
	await expect(page.locator('.subs-layer')).toHaveCount(1);
	await expect(bottom).toContainText('Good day');
	// Without a gloss, the subtitles it has.
	await openPlayer(page);
	await seek(page, 3.2);
	await expect(bottom).toContainText('Hello');
});

test('keeps the settings bar steady and places equally tall download and watch-together buttons side by side', async ({ page }, testInfo) => {
	await openPlayer(page, dualTimings());
	for (const width of [1440, 390]) {
		await page.setViewportSize({ width, height: 900 });
		await page.getByLabel('Show both').scrollIntoViewIfNeeded();
		const spoken = page.getByLabel('Spoken words');
		const sync = page.getByLabel('File sync');
		const before = [await spoken.boundingBox(), await sync.boundingBox()];
		await page.getByLabel('Show both').check();
		await expect(page.locator('.player-bar select')).toHaveCount(1);
		await expect(page.getByRole('combobox', { name: 'Lower translation', exact: true })).toBeVisible();
		expect([await spoken.boundingBox(), await sync.boundingBox()]).toEqual(before);
		await page.getByLabel('Show both').uncheck();
		expect([await spoken.boundingBox(), await sync.boundingBox()]).toEqual(before);
		const download = (await page.locator('.downloads > summary').boundingBox())!;
		const together = (await page.getByRole('button', { name: 'Watch together', exact: true }).boundingBox())!;
		expect(download.height).toBe(together.height);
		expect(download.y).toBe(together.y);
		expect(together.x - (download.x + download.width)).toBeGreaterThan(0);
		expect(together.x - (download.x + download.width)).toBeLessThanOrEqual(16);
		await expect(page.locator('.player-bar .downloads')).toHaveCount(0);
		await page.screenshot({ path: testInfo.outputPath(`player-settings-${width}.png`), fullPage: true });
	}
});

test('uses the bottom translation for navigation and repeat, including file sync', async ({ page }) => {
	await openPlayer(page, dualTimings());
	await page.getByLabel('Show both').check();
	await page.getByLabel('File sync').fill('0.5');
	await seek(page, 2.7);
	await page.getByRole('button', { name: 'Repeat subtitle', exact: true }).click();
	await expect(page.getByRole('status')).toHaveText('Repeating 0.50–5.50 s');
	await page.getByRole('button', { name: 'Pause', exact: true }).click();
	await page.getByRole('combobox', { name: 'Lower translation', exact: true }).selectOption('0');
	await expect(page.getByRole('button', { name: 'Repeat subtitle', exact: true })).toHaveAttribute('aria-pressed', 'false');
	await page.getByRole('button', { name: 'Repeat subtitle', exact: true }).click();
	await expect(page.getByRole('status')).toHaveText('Repeating 1.50–4.50 s');
	await page.getByRole('button', { name: 'Pause', exact: true }).click();
	await seek(page, 4);
	await page.getByRole('button', { name: 'Back to subtitle' }).click();
	await expect.poll(() => page.locator('video').evaluate((v: HTMLVideoElement) => v.currentTime)).toBeCloseTo(1.5, 1);
	// Opening a legacy single-track learnsub has no dual controls or top layer.
	await openPlayer(page);
	await expect(page.getByLabel('Show both')).toHaveCount(0);
	await seek(page, 3.2);
	await expect(page.locator('.subs-layer')).toHaveCount(1);
	await expect(page.locator('.subs-layer')).toContainText('Hello');
});

test('enables repeat without seeking, starts playback, and repeats the entire displayed frame', async ({ page }) => {
	await openPlayer(page);
	await seek(page, 3.8); // speech ended at 3.5, but this frame remains visible until 5
	await expect(page.locator('.subs-layer')).toContainText('Hello');
	await page.locator('video').evaluate((v: HTMLVideoElement) => {
		v.addEventListener('play', () => v.dataset.startedAt = String(v.currentTime), { once: true });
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
	subtitles.units = [{
		start: 2, end: 11,
		src: [[0, [0, 7], 2, 4], [1, [0, 5], 7, 9]],
		en: [[0, [0, 5]], [1, [0, 6]]], influence: [[1, 0], [0, 1]]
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

test('enables repeat in place during playback and applies the timing offset to its range', async ({ page }) => {
	await openPlayer(page);
	await page.getByLabel('File sync').fill('1');
	await seek(page, 2);
	await page.getByRole('button', { name: 'Play', exact: true }).click();
	const position = await page.getByRole('button', { name: 'Repeat subtitle', exact: true }).evaluate((button: HTMLButtonElement) => {
		const video = document.querySelector('video')!;
		const before = video.currentTime;
		button.click();
		return { before, after: video.currentTime, paused: video.paused };
	});
	expect(position.after).toBeCloseTo(position.before, 3);
	expect(position.paused).toBe(false);
	await expect(page.getByRole('status')).toHaveText('Repeating 1.00–4.00 s');
	await page.getByRole('button', { name: 'Repeat subtitle', exact: true }).click();
	await expect.poll(() => page.locator('video').evaluate((v: HTMLVideoElement) => v.paused)).toBe(false);
});

test('navigates frame starts in both directions, with the two-second restart rule and timing offsets', async ({ page }) => {
	await openPlayer(page);
	await page.getByLabel('File sync').fill('1');
	await seek(page, 7.5); // 1.5 seconds into the second display frame
	await page.locator('media-container').focus();
	await page.keyboard.press('ArrowLeft');
	await expect.poll(() => page.locator('video').evaluate((v: HTMLVideoElement) => v.currentTime)).toBeCloseTo(1, 1);
	await page.keyboard.press('ArrowRight');
	await expect.poll(() => page.locator('video').evaluate((v: HTMLVideoElement) => v.currentTime)).toBeCloseTo(6, 1);
	await seek(page, 8.2); // more than two seconds into that frame: restart it
	await page.keyboard.press('ArrowLeft');
	await expect.poll(() => page.locator('video').evaluate((v: HTMLVideoElement) => v.currentTime)).toBeCloseTo(6, 1);
	await page.getByLabel('File sync').fill('0');
	await seek(page, 6.5); // between frames: navigate the surrounding starts
	await page.getByRole('button', { name: 'Back to subtitle' }).click();
	await expect.poll(() => page.locator('video').evaluate((v: HTMLVideoElement) => v.currentTime)).toBeCloseTo(2, 1);
	await page.keyboard.press('ArrowRight');
	await expect.poll(() => page.locator('video').evaluate((v: HTMLVideoElement) => v.currentTime)).toBeCloseTo(7, 1);
});

test('repeats a frame clipped by the end of the video and clears repeat when timing changes', async ({ page }) => {
	const subtitles = structuredClone(timings);
	subtitles.units[1].end = 14;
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
	await page.getByLabel('File sync').fill('0.5');
	await expect(page.getByRole('button', { name: 'Repeat subtitle', exact: true })).toHaveAttribute('aria-pressed', 'false');
});

test('overlays fullscreen controls at the top without resizing the video', async ({ page }, testInfo) => {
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
	expect((await page.locator('.controls').boundingBox())!.y).toBe(0);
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
	await page.getByLabel('File sync').focus();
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
	// A pointer resting anywhere on the bar, including the seek strip at the screen edge, keeps it open.
	await page.mouse.move(200, 1);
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
	await page.mouse.move(200, 12);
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

test('theater fills the windowed width, fits its controls, and preserves playback and the browser preference', async ({ page }, testInfo) => {
	await page.setViewportSize({ width: 1440, height: 900 });
	await page.emulateMedia({ colorScheme: 'dark' });
	await openPlayer(page);
	await seek(page, 3);
	const before = (await page.locator('.picture').boundingBox())!;
	const toggle = page.getByRole('button', { name: 'Theater mode', exact: true });
	await toggle.click();
	await expect(toggle).toHaveAttribute('aria-pressed', 'true');
	await expect.poll(() => page.locator('.picture').evaluate((p) => p.getBoundingClientRect().width)).toBeGreaterThan(before.width * 1.2);
	await expect.poll(() => page.evaluate(() => document.fullscreenElement)).toBeNull();
	await expect(page.locator('media-container')).not.toHaveClass(/expanded/);
	await expect.poll(() => page.locator('video').evaluate((v: HTMLVideoElement) => v.currentTime)).toBeCloseTo(3, 1);
	await expect(page.locator('.subs-layer')).toContainText('Hello');
	await page.screenshot({ path: testInfo.outputPath('theater-desktop.png') });
	for (const size of [{ width: 2560, height: 1080 }, { width: 390, height: 844 }, { width: 320, height: 720 }]) {
		await page.setViewportSize(size);
		await expect.poll(() => page.locator('media-container').evaluate((p) => p.getBoundingClientRect().bottom)).toBeLessThanOrEqual(size.height);
		const bounds = (await page.locator('media-container').boundingBox())!;
		expect(bounds.x).toBe(16);
		expect(bounds.width).toBe(size.width - 32);
		if (size.width <= 700) expect((await page.locator('.viewport').boundingBox())!.height).toBeCloseTo(bounds.width * 9 / 16, 0);
		const clipped = await page.locator('.controls').evaluate((p) => [...p.querySelectorAll<HTMLElement>('button,select')]
			.filter((c) => c.getClientRects().length)
			.filter((c) => { const r = c.getBoundingClientRect(); return r.left < 0 || r.right > innerWidth; })
			.map((c) => c.getAttribute('aria-label')));
		expect(clipped).toEqual([]);
		expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
	}
	await page.screenshot({ path: testInfo.outputPath('theater-phone.png') });
	await openPlayer(page);
	await expect(toggle).toHaveAttribute('aria-pressed', 'true');
	await page.locator('media-container').focus();
	await page.keyboard.press('t');
	await expect(toggle).toHaveAttribute('aria-pressed', 'false');
	await page.setViewportSize({ width: 1440, height: 900 });
	await expect.poll(() => page.locator('video-player').evaluate((p) => p.getBoundingClientRect().width)).toBeLessThan(1120);
});

test('T ignores editing, modifiers and held-key repeats, and theater survives fullscreen', async ({ page }) => {
	await openPlayer(page);
	const toggle = page.getByRole('button', { name: 'Theater mode', exact: true });
	await page.getByLabel('File sync').focus();
	await page.keyboard.press('t');
	await expect(toggle).toHaveAttribute('aria-pressed', 'false');
	await page.locator('media-container').focus();
	await page.keyboard.press('Control+t');
	await expect(toggle).toHaveAttribute('aria-pressed', 'false');
	await page.keyboard.down('t');
	await page.keyboard.down('t');
	await page.keyboard.up('t');
	await expect(toggle).toHaveAttribute('aria-pressed', 'true');
	await page.evaluate(() => Object.defineProperty(document, 'fullscreenEnabled', { configurable: true, value: false }));
	await page.keyboard.press('f');
	await expect(page.locator('media-container')).toHaveClass(/expanded/);
	await page.keyboard.press('Escape');
	await expect(toggle).toHaveAttribute('aria-pressed', 'true');
	await toggle.click();
	await expect(toggle).toHaveAttribute('aria-pressed', 'false');
});

test('Space, K and F work from anywhere on the page except text fields', async ({ page }) => {
	await openPlayer(page);
	await page.evaluate(() => Object.defineProperty(document, 'fullscreenEnabled', { configurable: true, value: false }));
	const expanded = page.locator('media-container.expanded');
	const paused = () => page.locator('video').evaluate((v: HTMLVideoElement) => v.paused);
	await page.locator('h1, .kicker').first().click(); // focus outside the player
	await page.keyboard.press('Space');
	await expect.poll(paused).toBe(false);
	await page.keyboard.press('k');
	await expect.poll(paused).toBe(true);
	await page.keyboard.press('f');
	await expect(expanded).toHaveCount(1);
	await page.keyboard.press('f');
	await expect(expanded).toHaveCount(0);
	await page.locator('h1, .kicker').first().click();
	await page.evaluate(() => document.body.append(Object.assign(document.createElement('input'), { id: 'typing' })));
	await page.locator('#typing').focus();
	await page.keyboard.press('Space');
	await page.keyboard.press('k');
	await page.keyboard.press('f');
	await expect(page.locator('#typing')).toHaveValue(' kf');
	expect(await paused()).toBe(true);
	await expect(expanded).toHaveCount(0);
});
