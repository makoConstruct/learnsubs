import { test, expect } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createServer, type ViteDevServer } from 'vite';
import { svelte } from '@sveltejs/vite-plugin-svelte';

test.use({ channel: process.env.LEARNSUBS_TEST_BROWSER });
let directory: string, fixture: string, server: ViteDevServer, base: string;
const sparse: string[] = [];
test.beforeAll(async () => {
	directory = mkdtempSync(join(tmpdir(), 'learnsubs-audio-origin-'));
	fixture = join(directory, 'delayed.mkv');
	execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'color=s=160x90:r=24:d=3',
		'-itsoffset', '1', '-f', 'lavfi', '-i', 'sine=frequency=880:sample_rate=48000:duration=2',
		'-c:v', 'libx264', '-c:a', 'eac3', fixture]);
	for (const [codec, delay] of [['eac3', 6], ['aac', 0]] as const) {
		const path = join(directory, `${codec}-short.mkv`);
		execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'color=s=160x90:r=24:d=12',
			'-itsoffset', String(delay), '-f', 'lavfi', '-i', 'sine=frequency=880:sample_rate=48000:duration=2',
			'-c:v', 'libx264', '-g', '48', '-c:a', codec, path]);
		sparse.push(path);
	}
	writeFileSync(join(directory, 'tsconfig.json'), '{}');
	server = await createServer({ configFile: false, root: resolve('.'), plugins: [svelte({ configFile: false })], // i18n uses runes (index.svelte.ts)
		 tsconfig: join(directory, 'tsconfig.json'),
		cacheDir: join(directory, 'vite'), server: { host: '127.0.0.1', port: 0, hmr: false, ws: false } });
	await server.listen(); base = server.resolvedUrls!.local[0];
});

for (let index = 0; index < 2; index++) test(`plays video outside selected audio coverage (${index ? 'short AAC' : 'delayed EAC3'})`, async ({ page }) => {
	await open(page);
	await page.locator('input').setInputFiles(sparse[index]);
	await page.evaluate(async () => {
		const path = '/src/lib/render/selected-media.ts', audioPath = '/src/lib/extract/audio.ts';
		const { selectMedia } = await import(/* @vite-ignore */ path);
		const { audioTracks } = await import(/* @vite-ignore */ audioPath);
		const file = document.querySelector('input')!.files![0], video = document.querySelector('video')!;
		await selectMedia(video, file, (await audioTracks(file))[0].number);
		void video.play();
	});
	await expect.poll(() => page.locator('video').evaluate((video: HTMLVideoElement) => video.currentTime), { timeout: 3000 }).toBeGreaterThan(0.1);
	await page.locator('video').evaluate((video: HTMLVideoElement) => { video.currentTime = 9; });
	await expect.poll(() => page.locator('video').evaluate((video: HTMLVideoElement) => video.currentTime), { timeout: 5000 }).toBeGreaterThan(10);
});
test.afterAll(async () => { await server?.close(); rmSync(directory, { recursive: true, force: true }); });

async function open(page: import('@playwright/test').Page) {
	await page.route('**/audio-origin-test', route => route.fulfill({contentType: 'text/html', body: '<input type="file"><video muted></video>'}));
	await page.goto(`${base}audio-origin-test`);
	await page.locator('input').setInputFiles(fixture);
}

test('transcription audio preserves a delayed track on the video timeline', async ({ page }) => {
	await open(page);
	const bytes = await page.evaluate(async () => {
		const path = '/src/lib/extract/audio.ts';
		const { audioTracks, extractAudio } = await import(/* @vite-ignore */ path);
		const file = document.querySelector('input')!.files![0];
		const track = (await audioTracks(file))[0];
		return Array.from(new Uint8Array(await (await extractAudio(file, track.number)).arrayBuffer()));
	});
	const output = join(directory, 'transcription.ogg');
	writeFileSync(output, new Uint8Array(bytes));
	// Whisper consumes decoded PCM, so a container start timestamp alone does not preserve silence.
	const pcm = execFileSync('ffmpeg', ['-v', 'error', '-i', output, '-ac', '1', '-ar', '16000', '-f', 'f32le', '-']);
	const rms = (from: number, to: number) => {
		let power = 0, count = 0;
		for (let frame = Math.round(from * 16000); frame < to * 16000 && frame * 4 < pcm.length; frame++) {
			power += pcm.readFloatLE(frame * 4) ** 2; count++;
		}
		return Math.sqrt(power / count);
	};
	expect(pcm.length / 4 / 16000).toBeCloseTo(3, 1);
	expect(rms(0.1, 0.8)).toBeLessThan(0.001);
	expect(rms(1.1, 1.8)).toBeGreaterThan(0.04);
});

test('selected playback starts before delayed audio without stalling or shifting the video', async ({ page }) => {
	await open(page);
	await page.evaluate(async () => {
		const path = '/src/lib/render/selected-media.ts', audioPath = '/src/lib/extract/audio.ts';
		const { selectMedia } = await import(/* @vite-ignore */ path);
		const { audioTracks } = await import(/* @vite-ignore */ audioPath);
		const file = document.querySelector('input')!.files![0], video = document.querySelector('video')!;
		await selectMedia(video, file, (await audioTracks(file))[0].number);
		void video.play();
	});
	await expect.poll(() => page.locator('video').evaluate((video: HTMLVideoElement) => video.currentTime), {timeout: 3000}).toBeGreaterThan(0.1);
	expect(await page.locator('video').evaluate((video: HTMLVideoElement) => video.currentTime)).toBeLessThan(1);
});
