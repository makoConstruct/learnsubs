import { test, expect } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createServer, type ViteDevServer } from 'vite';
import { svelte } from '@sveltejs/vite-plugin-svelte';

// A steady tone played through selectMedia, across segment joins and a seek, must stay a clean sine: re-encoding each
// segment's audio afresh clicked at every join. H.264 and AAC need installed Chrome (LEARNSUBS_TEST_BROWSER=chrome).
test.use({ channel: process.env.LEARNSUBS_TEST_BROWSER });
let directory: string, server: ViteDevServer, base: string;
const fixtures: Record<string, string> = {};
const SEEK = 13;

test.beforeAll(async () => {
	directory = mkdtempSync(join(tmpdir(), 'learnsubs-clicks-'));
	writeFileSync(join(directory, 'tsconfig.json'), '{}');
	for (const codec of ['aac', 'eac3']) {
		const fixture = (fixtures[codec] = join(directory, `${codec}.mkv`));
		// Keyframes every 2.002 s (48 frames at 23.976 fps), as in the episode that clicked.
		execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=320x180:r=24000/1001:d=30',
			'-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=30',
			'-c:v', 'libx264', '-preset', 'veryfast', '-g', '48', '-keyint_min', '48', '-sc_threshold', '0', '-pix_fmt', 'yuv420p',
			'-c:a', codec, '-b:a', '192k', '-ac', '2', fixture]);
	}
	server = await createServer({ configFile: false, root: resolve('.'), tsconfig: join(directory, 'tsconfig.json'), cacheDir: join(directory, 'vite'),
		plugins: [svelte({ configFile: false }), { name: 'media-test-dependencies',
			resolveId: (id: string) => id === '/media-test-deps.js' ? '\0media-test-deps' : undefined,
			load: (id: string) => id === '\0media-test-deps' ? "export * from 'mediabunny';" : undefined }],
		server: { host: '127.0.0.1', port: 0, hmr: false, ws: false } });
	await server.listen();
	base = server.resolvedUrls!.local[0];
});
test.afterAll(async () => { await server?.close(); rmSync(directory, { recursive: true, force: true }); });

for (const [codec, kind] of [['aac', 'blob'], ['eac3', 'blob'], ['eac3', 'url']] as const) test(`${codec} from a ${kind} plays without clicks at segment joins`, async ({ page }) => {
	test.setTimeout(60_000);
	const bytes = readFileSync(fixtures[codec]);
	await page.route('**/clicks-test', (route) => route.fulfill({ contentType: 'text/html', body: '<input type="file"><video></video>' }));
	await page.route('**/clicks-source', (route) => {
		const [, from, to] = /bytes=(\d+)-(\d*)/.exec(route.request().headers().range ?? 'bytes=0-')!;
		const start = Number(from), end = to ? Math.min(Number(to), bytes.length - 1) : bytes.length - 1;
		return route.fulfill({ status: 206, headers: { 'Content-Type': 'video/x-matroska', 'Accept-Ranges': 'bytes',
			'Content-Range': `bytes ${start}-${end}/${bytes.length}` }, body: bytes.subarray(start, end + 1) });
	});
	await page.goto(`${base}clicks-test`);
	await page.locator('input').setInputFiles(fixtures[codec]);
	const result = await page.evaluate(async ({ kind, seek }) => {
		const path = '/src/lib/render/selected-media.ts', deps = '/media-test-deps.js';
		const [{ selectMedia }, { Input, BlobSource, ALL_FORMATS }] = await Promise.all([import(/* @vite-ignore */ path), import(/* @vite-ignore */ deps)]);
		const file = document.querySelector('input')!.files![0], video = document.querySelector('video')!;
		const input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS });
		const track = (await input.getAudioTracks())[0].number;
		input.dispose();
		const cleanup = await selectMedia(video, kind === 'blob' ? file : new URL('clicks-source', location.href).href, track);
		const context = new AudioContext();
		await context.resume();
		const node = context.createScriptProcessor(4096, 2, 1);
		const glitches: number[] = [];
		// A clean sine satisfies x[n] = w·x[n-1] − x[n-2]; a splice or encoder priming breaks it.
		const w = 2 * Math.cos((2 * Math.PI * 440) / context.sampleRate);
		let prev2 = 0, prev1 = 0, peak = 0;
		node.onaudioprocess = (e) => {
			const x = e.inputBuffer.getChannelData(0), media = video.currentTime - x.length / context.sampleRate;
			for (let i = 0; i < x.length; i++) {
				peak = Math.max(peak, Math.abs(x[i]));
				if (peak > 0.05 && Math.abs(x[i] - w * prev1 + prev2) > 0.2 * peak) glitches.push(media + i / context.sampleRate);
				prev2 = prev1; prev1 = x[i];
			}
		};
		context.createMediaElementSource(video).connect(node);
		node.connect(context.destination);
		await video.play();
		await new Promise((r) => setTimeout(r, 9_000)); // across the joins at 4.004 and 8.008 s
		video.currentTime = seek;
		await new Promise((r) => setTimeout(r, 7_000)); // a new run from 12.012 s, across its join at 16.016 s
		video.pause();
		cleanup();
		await context.close();
		// Starting playback, and the seek itself, may click; the joins may not.
		const times = glitches.filter((t) => t > 0.5 && !(t > seek - 1 && t < seek + 0.5)).map((t) => Math.round(t * 100) / 100);
		return { times: [...new Set(times)], peak };
	}, { kind, seek: SEEK });
	expect(result.peak).toBeGreaterThan(0.05);
	expect(result.times).toEqual([]);
});
