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

test('a new reference moves a silent ending\'s window to where there is sound, and a copy reading those windows matches', async ({ page }) => {
	execFileSync('ffmpeg', ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'color=size=32x32:rate=5:duration=260',
		'-f', 'lavfi', '-i', 'aevalsrc=if(lt(t\\,228)\\,0.2*sin(2*PI*(220+40*sin(t))*t)\\,0):s=48000:d=260',
		'-c:v', 'libx264', '-c:a', 'aac', '-metadata:s:a:0', 'language=jpn', join(directory, 'silent-end.mp4')]);
	await page.route('**/fingerprint-test', route => route.fulfill({ contentType: 'text/html', body: '<input type="file">' }));
	await page.goto(`${base}fingerprint-test`);
	await page.locator('input').setInputFiles(join(directory, 'silent-end.mp4'));
	const result = await page.evaluate(async () => {
		const path = '/src/lib/media/fingerprint-audio.ts', probePath = '/src/lib/extract/audio.ts', profilePath = '/src/lib/media/probe.ts', comparePath = '/src/lib/media/compatibility.ts';
		const { fingerprintAudio } = await import(/* @vite-ignore */ path);
		const { audioTracks } = await import(/* @vite-ignore */ probePath);
		const { probeMedia } = await import(/* @vite-ignore */ profilePath);
		const { assessCompatibility, referenceWindows, validReference } = await import(/* @vite-ignore */ comparePath);
		const file = document.querySelector('input')!.files![0], profile = await probeMedia(file, (await audioTracks(file))[0].number);
		const asked = referenceWindows(profile), stayed = await fingerprintAudio(file, profile, asked), ref = await fingerprintAudio(file, profile);
		const copy = await fingerprintAudio(file, profile, ref.windows.map(({ start, duration }: { start: number; duration: number }) => ({ start, duration })));
		return { asked: asked.map((w: { start: number }) => w.start), starts: ref.windows.map((w: { start: number }) => w.start), valid: validReference(ref, profile),
			lastStayed: new Set(stayed.windows.at(-1).hashes).size, last: new Set(ref.windows.at(-1).hashes).size, stayed: assessCompatibility(profile, profile, stayed, stayed).status,
			self: assessCompatibility(profile, profile, ref, ref).status, copy: assessCompatibility(profile, profile, ref, copy).status };
	});
	expect(result.stayed).toBe('unverified');
	expect(result.lastStayed).toBeLessThan(16);
	expect(result.starts.slice(0, -1)).toEqual(result.asked.slice(0, -1));
	expect(result.starts.at(-1)).toBeLessThan(result.asked.at(-1));
	expect(result.starts.at(-1)).toBeGreaterThanOrEqual(result.asked.at(-2) + 30);
	expect(result.last).toBeGreaterThan(result.lastStayed);
	expect(result.valid).toBe(true);
	expect(result.self).toBe('compatible');
	expect(result.copy).toBe('compatible');
});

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

test('a copy whose audio starts a little late keeps the anchor\'s timing in every window, and matches it', async ({ page }) => {
	const sound = 'aevalsrc=0.3*sin(2*PI*(300+200*sin(0.7*t)+120*sin(1.93*t))*t)+0.2*sin(2*PI*(900+300*sin(0.31*t))*t)*(mod(floor(t*3)\\,2)):s=48000:d=100';
	const film = (name: string, cut: number) => { execFileSync('ffmpeg', ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'color=size=32x32:rate=5:duration=100', '-f', 'lavfi', '-i', sound,
		'-c:v', 'libx264', '-c:a', 'aac', ...(cut ? ['-af', `atrim=start=${cut}`] : []), '-avoid_negative_ts', 'disabled', join(directory, name)]); return join(directory, name); };
	await page.route('**/fingerprint-test', route => route.fulfill({ contentType: 'text/html', body: '<input id="a" type="file"><input id="b" type="file"><input id="c" type="file">' }));
	await page.goto(`${base}fingerprint-test`);
	await page.locator('#a').setInputFiles(film('anchor.mkv', 0));
	await page.locator('#b').setInputFiles(film('late.mkv', 0.2));
	await page.locator('#c').setInputFiles(film('later.mkv', 0.4));
	const result = await page.evaluate(async () => {
		const path = '/src/lib/media/fingerprint-audio.ts', probePath = '/src/lib/extract/audio.ts', profilePath = '/src/lib/media/probe.ts', comparePath = '/src/lib/media/compatibility.ts';
		const { fingerprintAudio } = await import(/* @vite-ignore */ path);
		const { audioTracks } = await import(/* @vite-ignore */ probePath);
		const { probeMedia } = await import(/* @vite-ignore */ profilePath);
		const { assessCompatibility, bestLag, referenceWindows } = await import(/* @vite-ignore */ comparePath);
		const read = async (id: string) => { const file = (document.querySelector(`#${id}`) as HTMLInputElement).files![0]; return { file, profile: await probeMedia(file, (await audioTracks(file))[0].number) }; };
		const a = await read('a'), b = await read('b'), c = await read('c'), windows = referenceWindows(a.profile);
		const ref = await fingerprintAudio(a.file, a.profile, windows), copy = await fingerprintAudio(b.file, b.profile, windows);
		return { starts: [a.profile.audio.start, b.profile.audio.start], asked: windows, got: copy.windows.map(({ start, duration }: { start: number; duration: number }) => ({ start, duration })),
			lags: ref.windows.map((r: { hashes: number[] }, i: number) => bestLag(r.hashes, copy.windows[i].hashes)?.offset), verdict: assessCompatibility(a.profile, b.profile, ref, copy).status,
			far: await fingerprintAudio(c.file, c.profile, windows).then(() => 'read', (e: Error) => e.message) };
	});
	expect(result.starts[1] - Math.max(0, result.starts[0])).toBeGreaterThan(0.15);
	expect(result.got).toEqual(result.asked);
	expect(result.lags).toEqual(result.asked.map(() => 0));
	expect(result.verdict).toBe('compatible');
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
