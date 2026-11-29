import { test, expect, type Page, type TestInfo } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

// A film whose only subtitles are an embedded WebVTT track (as yt-dlp muxes YouTube's captions: WebM's
// D_WEBVTT/SUBTITLES, times without hours, &nbsp; in the text) is offered on /get with that track as its translation.
// Made with ffmpeg and dropped on /get of a running site (PLAYWRIGHT_TEST_BASE_URL, with its Convex backend); nothing
// presses Make. WEBVTT_FILM names a real such film (He Paki Taonga i a Māui E15, Te Papa's English, Māori audio) for the
// last test.
const base = () => { if (!process.env.PLAYWRIGHT_TEST_BASE_URL) throw new Error('Set PLAYWRIGHT_TEST_BASE_URL'); return process.env.PLAYWRIGHT_TEST_BASE_URL; };
const VTT = 'src/lib/subs/fixtures/paki-taonga.en.vtt';

/** A 4 s Matroska file: Māori-tagged audio (a sine tone) and Te Papa's English WebVTT copied in as it is. */
function film(info: TestInfo): string {
	const dir = info.outputPath(), path = join(dir, 'paki-vtt.mkv');
	mkdirSync(dir, { recursive: true });
	execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=s=160x90:r=24:d=4',
		'-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=4', '-i', VTT,
		'-map', '0:v', '-map', '1:a', '-map', '2:s', '-c:v', 'libx264', '-preset', 'veryfast', '-pix_fmt', 'yuv420p', '-c:a', 'aac',
		'-c:s', 'copy', '-metadata:s:a:0', 'language=mao', '-metadata:s:s:0', 'language=eng', path]);
	return path;
}

async function drop(page: Page, path: string, timeout = 30_000) {
	await page.addInitScript(() => { localStorage.setItem('native-language', 'en'); localStorage.removeItem('learning-language'); });
	await page.goto(`${base()}/get`);
	await page.locator('input[type=file]').first().setInputFiles(path);
	await expect(page.locator('#lang')).toBeVisible({ timeout });
}
const selected = (page: Page, id: string) => page.locator(`#${id}`).evaluate((s: HTMLSelectElement) => s.selectedOptions[0]?.textContent ?? '');

async function englishTranslation(page: Page) {
	await expect(page.locator('#lang')).toHaveValue('mi');
	await expect(page.locator('#subs-tr option[value^="t"]').first()).toContainText(/lines/, { timeout: 60_000 });
	await expect(page.locator('#subs-src')).toHaveValue('none');
	expect(await selected(page, 'subs-tr')).toMatch(/English/);
	await expect(page.locator('#tr-language')).toHaveValue('en');
	await expect(page.getByText(/Unsupported subtitle codec/)).toHaveCount(0);
}

test('an embedded WebVTT track is read and chosen as the translation of a Māori film', async ({ page }, info) => {
	await drop(page, film(info));
	await englishTranslation(page);
});

test('the real He Paki Taonga i a Māui (WEBVTT_FILM)', async ({ page }) => {
	test.skip(!process.env.WEBVTT_FILM, 'WEBVTT_FILM not set');
	await drop(page, process.env.WEBVTT_FILM!, 60_000);
	await englishTranslation(page);
	if (process.env.WEBVTT_SHOTS) await page.locator('form.form').screenshot({ path: join(process.env.WEBVTT_SHOTS, 'paki-get-form.png') });
});
