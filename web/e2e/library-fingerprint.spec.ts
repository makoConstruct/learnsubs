import { test, expect } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createServer, type ViteDevServer } from 'vite';
import { svelte } from '@sveltejs/vite-plugin-svelte';

let directory: string, base: string, server: ViteDevServer;
test.beforeAll(async () => {
	directory = mkdtempSync(join(tmpdir(), 'learnsubs-fingerprint-'));
	writeFileSync(join(directory, 'tsconfig.json'), '{}');
	execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'color=size=32x32:rate=5:duration=65',
		'-f', 'lavfi', '-i', 'aevalsrc=0.2*sin(2*PI*(220+40*sin(t))*t):s=48000:d=65',
		'-c:v', 'libx264', '-c:a', 'aac', '-metadata:s:a:0', 'language=jpn', join(directory, 'audio.mp4')]);
	server = await createServer({ configFile: false, root: resolve('.'), plugins: [svelte({ configFile: false })], // i18n uses runes (index.svelte.ts)
		 tsconfig: join(directory, 'tsconfig.json'),
		cacheDir: join(directory, 'vite'), server: { host: '127.0.0.1', port: 0 } });
	await server.listen(); base = server.resolvedUrls!.local[0];
});
test.afterAll(async () => { await server?.close(); rmSync(directory, { recursive: true, force: true }); });

test('a window ending just past a shorter copy\'s audio reads what there is, and keeps the window it was asked for', async ({ page }) => {
	await page.route('**/fingerprint-test', route => route.fulfill({ contentType: 'text/html', body: '<input type="file">' }));
	await page.goto(`${base}fingerprint-test`);
	await page.locator('input').setInputFiles(join(directory, 'audio.mp4'));
	const result = await page.evaluate(async () => {
		const path = '/src/lib/media/fingerprint-audio.ts', probePath = '/src/lib/extract/audio.ts', profilePath = '/src/lib/media/probe.ts';
		const { fingerprintAudio } = await import(/* @vite-ignore */ path);
		const { audioTracks } = await import(/* @vite-ignore */ probePath);
		const { probeMedia } = await import(/* @vite-ignore */ profilePath);
		const file = document.querySelector('input')!.files![0];
		const profile = await probeMedia(file, (await audioTracks(file))[0].number);
		const past = (over: number) => [{ start: 40, duration: profile.audio.end - 40 + over }];
		const near = await fingerprintAudio(file, profile, past(0.02));
		const far = await fingerprintAudio(file, profile, past(0.3)).then(() => 'read', (e: Error) => e.message);
		return { asked: past(0.02)[0].duration, got: near.windows[0].duration, hashes: near.windows[0].hashes.length, far };
	});
	expect(result.got).toBe(result.asked);
	expect(result.hashes).toBeGreaterThan(150);
	expect(result.far).toMatch(/Invalid audio fingerprint windows/);
});

test('fingerprints selected local audio in a cancellable worker without uploading media', async ({ page }) => {
	const errors: string[] = [];
	const uploads: string[] = [];
	page.on('pageerror', e => errors.push(e.message));
	page.on('request', request => { if (!['GET', 'HEAD'].includes(request.method())) uploads.push(request.url()); });
	await page.route('**/fingerprint-test', route => route.fulfill({ contentType: 'text/html', body: '<input type="file">' }));
	await page.goto(`${base}fingerprint-test`);
	await page.locator('input').setInputFiles(join(directory, 'audio.mp4'));
	const result = await page.evaluate(async () => {
		const path = '/src/lib/media/fingerprint-audio.ts', probePath = '/src/lib/extract/audio.ts', profilePath = '/src/lib/media/probe.ts';
		const { fingerprintAudio } = await import(/* @vite-ignore */ path);
		const { audioTracks } = await import(/* @vite-ignore */ probePath);
		const { probeMedia } = await import(/* @vite-ignore */ profilePath);
		const file = document.querySelector('input')!.files![0];
		const profile = await probeMedia(file, (await audioTracks(file))[0].number);
		const progress: number[] = [];
		const a = await fingerprintAudio(file, profile, undefined, (p: number) => progress.push(p));
		const b = await fingerprintAudio(file, profile);
		// Cancelled while its worker is decoding: the worker is terminated and reports nothing more.
		const terminate = Worker.prototype.terminate;
		let terminated = 0, started = false, late = 0, cancelled = false;
		Worker.prototype.terminate = function () { terminated++; return terminate.call(this); };
		const abort = new AbortController();
		try {
			await fingerprintAudio(file, profile, undefined, (p: number) => { if (abort.signal.aborted) late++; else if (p < 1) { started = true; abort.abort(); } }, abort.signal);
		} catch (e) { cancelled = (e as Error).name === 'AbortError'; }
		await new Promise((r) => setTimeout(r, 500));
		Worker.prototype.terminate = terminate;
		return { same: JSON.stringify(a) === JSON.stringify(b), count: a.windows.length,
			lengths: a.windows.map((w: { hashes: number[] }) => w.hashes.length), progress, cancelled, started, terminated, late };
	});
	expect(result.same).toBe(true);
	expect(result.count).toBe(2);
	expect(result.lengths.every((n: number) => n > 150 && n < 256)).toBe(true);
	expect(result.progress.at(-1)).toBe(1);
	expect(result).toMatchObject({ started: true, cancelled: true, terminated: 1, late: 0 });
	expect(errors).toEqual([]);
	expect(uploads).toEqual([]);
});
