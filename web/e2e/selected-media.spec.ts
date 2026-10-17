import { test, expect } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createServer, type ViteDevServer } from 'vite';

let directory: string;
let server: ViteDevServer;
let base: string;
const fixtures: Record<string, string> = {};

test.beforeAll(async () => {
	directory = mkdtempSync(join(tmpdir(), 'learnsubs-selected-media-'));
	writeFileSync(join(directory, 'tsconfig.json'), '{}');
	for (const codec of ['aac', 'libopus', 'ac3', 'eac3']) {
		const fixture = join(directory, `${codec}-two-tones.mkv`);
		fixtures[codec] = fixture;
		// Frame colour and audio frequency both change at 40 s, exposing timestamp/seek drift.
		execFileSync('ffmpeg', ['-v', 'error',
			'-f', 'lavfi', '-i', 'color=c=red:s=160x90:r=15:d=40',
			'-f', 'lavfi', '-i', 'color=c=blue:s=160x90:r=15:d=40',
			'-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=80',
			'-f', 'lavfi', '-i', 'sine=frequency=880:sample_rate=48000:duration=40',
			'-f', 'lavfi', '-i', 'sine=frequency=1320:sample_rate=48000:duration=40',
			'-filter_complex', '[0:v][1:v]concat=n=2:v=1:a=0[v];[3:a][4:a]concat=n=2:v=0:a=1[a]',
			'-map', '[v]', '-map', '2:a', '-map', '[a]',
			'-c:v', 'libx264', '-preset', 'veryfast', '-g', '30', '-bf', '3', '-pix_fmt', 'yuv420p',
			'-c:a:0', 'aac', '-c:a:1', codec, '-b:a', '160k', '-ac', '2',
			'-metadata:s:a:0', 'language=eng', '-metadata:s:a:1', 'language=jpn', fixture]);
	}
	server = await createServer({ configFile: false, root: resolve('.'),
		tsconfig: join(directory, 'tsconfig.json'), cacheDir: join(directory, 'vite'),
		server: { host: '127.0.0.1', port: 0 } });
	await server.listen();
	base = server.resolvedUrls!.local[0];
});

test.afterAll(async () => {
	await server?.close();
	rmSync(directory, { recursive: true, force: true });
});

for (const [sourceKind, codec] of [['blob', 'aac'], ['url', 'aac'], ['blob', 'libopus'], ['blob', 'ac3'], ['url', 'eac3']] as const) {
	test(`plays actual selected ${codec} audio from ${sourceKind}, seeks and keeps native controls`, async ({ page }) => {
		const fixture = fixtures[codec];
		test.setTimeout(60_000);
		const errors: string[] = [];
		page.on('pageerror', error => errors.push(error.message));
		await page.route('**/selected-media-test', route => route.fulfill({ contentType: 'text/html',
			body: '<input type="file"><video controls></video>' }));
		const sourceBytes = readFileSync(fixture);
		const ranges: string[] = [];
		await page.route('**/selected-source', route => {
			const range = route.request().headers().range;
			if (!range) return route.fulfill({ contentType: 'video/x-matroska', body: sourceBytes });
			ranges.push(range);
			const [, from, to] = /bytes=(\d+)-(\d*)/.exec(range)!;
			const start = Number(from);
			const end = to ? Math.min(Number(to), sourceBytes.length - 1) : sourceBytes.length - 1;
			return route.fulfill({ status: 206, headers: { 'Content-Type': 'video/x-matroska',
				'Accept-Ranges': 'bytes', 'Content-Range': `bytes ${start}-${end}/${sourceBytes.length}` },
				body: sourceBytes.subarray(start, end + 1) });
		});
		await page.goto(`${base}selected-media-test`);
		await page.locator('input').setInputFiles(fixture);
		const result = await page.evaluate(async (kind) => {
			const path = '/src/lib/render/selected-media.ts';
			const { selectMedia } = await import(/* @vite-ignore */ path);
			const mediaPath = '/node_modules/.vite/deps/mediabunny.js';
			// Use the same dependency identity as the Vite-served implementation.
			const { Input, BlobSource, ALL_FORMATS } = await import(/* @vite-ignore */ mediaPath);
			const file = document.querySelector('input')!.files![0];
			const input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS });
			const tracks = await input.getAudioTracks();
			const chosen = tracks.find((track: { languageCode: string }) => ['ja', 'jpn'].includes(track.languageCode));
			const defaultTrack = tracks[0].number;
			const selected = chosen.number;
			input.dispose();
			const video = document.querySelector('video')!;
			const failures: string[] = [];
			video.addEventListener('error', (event) => failures.push(event instanceof ErrorEvent ? event.message : String(video.error?.message)));
			const context = new AudioContext();
			await context.resume();
			const analyser = context.createAnalyser();
			analyser.fftSize = 8192;
			analyser.smoothingTimeConstant = 0;
			context.createMediaElementSource(video).connect(analyser);
			analyser.connect(context.destination);
			const wait = async (condition: () => boolean) => {
				const deadline = performance.now() + 10_000;
				while (!condition()) {
					if (performance.now() > deadline) throw new Error(`Timed out: time=${video.currentTime}, ready=${video.readyState}, seek=${video.seeking}, failures=${failures}`);
					await new Promise(resolve => setTimeout(resolve, 25));
				}
			};
			const tone = async () => {
				const before = video.currentTime;
				await wait(() => video.currentTime > before + 0.3);
				const spectrum = new Float32Array(analyser.frequencyBinCount);
				analyser.getFloatFrequencyData(spectrum);
				let peak = 1;
				for (let i = 2; i < spectrum.length; i++) if (spectrum[i] > spectrum[peak]) peak = i;
				return { hz: peak * context.sampleRate / analyser.fftSize, db: spectrum[peak] };
			};
			const pixel = () => {
				const canvas = document.createElement('canvas');
				canvas.width = canvas.height = 1;
				const draw = canvas.getContext('2d')!;
				draw.drawImage(video, 0, 0, 1, 1);
				return [...draw.getImageData(0, 0, 1, 1).data];
			};
			const source = kind === 'blob' ? file : new URL('selected-source', location.href).href;
			const originalAppend = SourceBuffer.prototype.appendBuffer;
			let firstSegment: number[] = [];
			SourceBuffer.prototype.appendBuffer = function (data) {
				if (!firstSegment.length && data instanceof ArrayBuffer) firstSegment = [...new Uint8Array(data)];
				return originalAppend.call(this, data);
			};
			const cleanup = await selectMedia(video, source, selected);
			await wait(() => video.readyState >= 2);
			const initialDuration = video.duration;
			await video.play();
			const initialTone = await tone();
			const initialPixel = pixel();
			const initialBuffered = video.buffered.end(video.buffered.length - 1);
			video.currentTime = 3.5;
			await wait(() => !video.seeking && video.currentTime > 4.4);
			const crossSegmentTone = await tone();
			video.currentTime = 39.1;
			await wait(() => !video.seeking && video.currentTime >= 39.1 && video.readyState >= 2);
			const beforeTransitionTone = await tone();
			const beforeTransitionPixel = pixel();
			await wait(() => video.currentTime > 40.3);
			const seekTone = await tone();
			const seekPixel = pixel();
			const oldBufferRemoved = video.buffered.start(0) > 25;
			video.playbackRate = 1.5;
			const from = video.currentTime;
			const started = performance.now();
			await wait(() => video.currentTime > from + 1.5);
			const observedRate = (video.currentTime - from) / ((performance.now() - started) / 1000);
			video.currentTime = 79.2;
			await wait(() => video.ended);
			const ended = video.ended;
			video.pause();
			const paused = video.paused;
			video.currentTime = 10;
			await wait(() => !video.seeking && video.readyState >= 2);
			const pausedAfterSeek = video.paused;
			await video.play();
			const backwardTone = await tone();
			const backwardPixel = pixel();
			cleanup();
			cleanup();
			const cleared = !video.getAttribute('src') && video.paused;
			// Prove a different selection really plays different media, using the same element.
			video.playbackRate = 1;
			const cleanupDefault = await selectMedia(video, source, defaultTrack);
			await wait(() => video.readyState >= 2);
			await video.play();
			const defaultTone = await tone();
			cleanupDefault();
			await context.close();
			return { selected, defaultTrack, initialDuration, initialTone, initialPixel, initialBuffered,
				seekTone, seekPixel, oldBufferRemoved, observedRate, paused, pausedAfterSeek,
				backwardTone, backwardPixel, cleared, defaultTone, failures, firstSegment,
				crossSegmentTone, beforeTransitionTone, beforeTransitionPixel, ended };
		}, sourceKind);
		expect(result.selected).not.toBe(result.defaultTrack);
		expect(result.initialDuration).toBeGreaterThan(79.9);
		expect(result.initialDuration).toBeLessThan(80.2);
		for (const sample of [result.initialTone, result.backwardTone, result.crossSegmentTone, result.beforeTransitionTone]) {
			expect(sample.hz).toBeGreaterThan(850);
			expect(sample.hz).toBeLessThan(910);
			expect(sample.db).toBeGreaterThan(-45);
		}
		expect(result.seekTone.hz).toBeGreaterThan(1290);
		expect(result.seekTone.hz).toBeLessThan(1350);
		expect(result.defaultTone.hz).toBeGreaterThan(410);
		expect(result.defaultTone.hz).toBeLessThan(470);
		expect(result.beforeTransitionPixel[0]).toBeGreaterThan(200);
		expect(result.initialPixel[0]).toBeGreaterThan(200);
		expect(result.seekPixel[2]).toBeGreaterThan(200);
		expect(result.backwardPixel[0]).toBeGreaterThan(200);
		expect(result.initialBuffered).toBeLessThan(25);
		expect(result.oldBufferRemoved).toBe(true);
		expect(result.observedRate).toBeGreaterThan(1.3);
		expect(result.observedRate).toBeLessThan(1.7);
		expect(result.paused && result.pausedAfterSeek && result.cleared && result.ended).toBe(true);
		// Inspect the actual first bytes appended to MSE independently, including channel preservation.
		const remuxed = join(directory, `${sourceKind}-${codec}.mp4`);
		writeFileSync(remuxed, Buffer.from(result.firstSegment));
		const streams = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_streams', '-of', 'json', remuxed], { encoding: 'utf8' })).streams;
		expect(streams).toHaveLength(2);
		expect(streams.find((stream: { codec_type: string }) => stream.codec_type === 'video').codec_name).toBe('h264');
		const emittedAudio = streams.find((stream: { codec_type: string }) => stream.codec_type === 'audio');
		expect(emittedAudio.channels).toBe(2);
		expect(Number(emittedAudio.sample_rate)).toBe(48_000);
		if (['ac3', 'eac3'].includes(codec)) expect(['aac', 'opus', codec]).toContain(emittedAudio.codec_name);
		expect(result.failures).toEqual([]);
		expect(errors).toEqual([]);
		if (sourceKind === 'url') expect(ranges.length).toBeGreaterThan(0);
	});
}

test('aborts initialization reads and a stale attachment cannot clear its replacement', async ({ page }) => {
	const errors: string[] = [];
	page.on('pageerror', error => errors.push(error.message));
	await page.route('**/selected-media-test', route => route.fulfill({ contentType: 'text/html', body: '<input type="file"><video></video>' }));
	await page.goto(`${base}selected-media-test`);
	await page.locator('input').setInputFiles(fixtures.aac);
	const result = await page.evaluate(async () => {
		const path = '/src/lib/render/selected-media.ts';
		const { selectMedia } = await import(/* @vite-ignore */ path);
		const video = document.querySelector('video')!;
		const originalFetch = window.fetch;
		let pendingReads = 0, abortedReads = 0, callbacks = 0;
		window.fetch = (resource, init) => {
			if (!String(resource).includes('/slow-selected-source')) return originalFetch(resource, init);
			pendingReads++;
			return new Promise<Response>((_resolve, reject) => {
				init!.signal!.addEventListener('abort', () => {
					pendingReads--;
					abortedReads++;
					reject(new DOMException('Aborted request', 'AbortError'));
				}, { once: true });
			});
		};
		const waitForRead = async () => {
			const deadline = performance.now() + 5_000;
			while (!pendingReads) {
				if (performance.now() > deadline) throw new Error('No initialization range read started.');
				await new Promise(resolve => setTimeout(resolve, 10));
			}
		};
		const controller = new AbortController();
		const first = selectMedia(video, `${location.origin}/slow-selected-source`, 3,
			{ signal: controller.signal, onError: () => { callbacks++; } }).then(() => 'resolved', (error: Error) => error.name);
		await waitForRead();
		controller.abort();
		const firstError = await first;
		const clearedAfterAbort = !video.getAttribute('src');
		const stale = selectMedia(video, `${location.origin}/slow-selected-source`, 3).then(() => 'resolved', (error: Error) => error.name);
		await waitForRead();
		const file = document.querySelector('input')!.files![0];
		const modulePath = '/node_modules/.vite/deps/mediabunny.js';
		const { Input, BlobSource, ALL_FORMATS } = await import(/* @vite-ignore */ modulePath);
		const input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS });
		const track = (await input.getAudioTracks())[1].number;
		input.dispose();
		const current = await selectMedia(video, file, track);
		const staleError = await stale;
		const cancelled = new AbortController();
		cancelled.abort();
		const cancelledError = await selectMedia(video, file, track, { signal: cancelled.signal }).then(() => 'resolved', (error: Error) => error.name);
		const replacementSurvived = Boolean(video.getAttribute('src')) && video.buffered.length > 0;
		current();
		window.fetch = originalFetch;
		return { firstError, staleError, cancelledError, pendingReads, abortedReads, clearedAfterAbort, replacementSurvived, callbacks };
	});
	expect(result).toEqual({ firstError: 'AbortError', staleError: 'AbortError', cancelledError: 'AbortError', pendingReads: 0,
		abortedReads: 2, clearedAfterAbort: true, replacementSurvived: true, callbacks: 0 });
	expect(errors).toEqual([]);
});

test('rejects a missing track and reports a late streaming failure once', async ({ page }) => {
	const errors: string[] = [];
	page.on('pageerror', error => errors.push(error.message));
	await page.route('**/selected-media-test', route => route.fulfill({ contentType: 'text/html', body: '<input type="file"><video></video>' }));
	await page.goto(`${base}selected-media-test`);
	await page.locator('input').setInputFiles(fixtures.aac);
	const result = await page.evaluate(async () => {
		const path = '/src/lib/render/selected-media.ts';
		const { selectMedia } = await import(/* @vite-ignore */ path);
		const video = document.querySelector('video')!;
		const file = document.querySelector('input')!.files![0];
		const missing = await selectMedia(video, file, 9999).then(() => 'resolved', (error: Error) => error.message);
		const clearedAfterRejection = !video.getAttribute('src');
		const originalAppend = SourceBuffer.prototype.appendBuffer;
		let appends = 0;
		SourceBuffer.prototype.appendBuffer = function (data) {
			if (++appends > 1) throw new Error('Injected late append failure');
			return originalAppend.call(this, data);
		};
		const failures: string[] = [];
		const modulePath = '/node_modules/.vite/deps/mediabunny.js';
		const { Input, BlobSource, ALL_FORMATS } = await import(/* @vite-ignore */ modulePath);
		const input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS });
		const track = (await input.getAudioTracks())[1].number;
		input.dispose();
		const cleanup = await selectMedia(video, file, track, { onError: (error: Error) => failures.push(error.message) });
		const deadline = performance.now() + 5_000;
		while (!failures.length) {
			if (performance.now() > deadline) throw new Error('No late failure callback.');
			await new Promise(resolve => setTimeout(resolve, 25));
		}
		cleanup();
		SourceBuffer.prototype.appendBuffer = originalAppend;
		return { missing, clearedAfterRejection, failures, clearedAfterFailure: !video.getAttribute('src') };
	});
	expect(result.missing).toContain('9999 does not exist');
	expect(result.clearedAfterRejection && result.clearedAfterFailure).toBe(true);
	expect(result.failures).toEqual(['Injected late append failure']);
	expect(errors).toEqual([]);
});

test('aborting AC3 initialization closes the active decoder and does not append stale media', async ({ page }) => {
	const errors: string[] = [];
	page.on('pageerror', error => errors.push(error.message));
	await page.route('**/selected-media-test', route => route.fulfill({ contentType: 'text/html', body: '<input type="file"><video></video>' }));
	await page.goto(`${base}selected-media-test`);
	await page.locator('input').setInputFiles(fixtures.ac3);
	const result = await page.evaluate(async () => {
		const path = '/src/lib/render/selected-media.ts';
		const { selectMedia } = await import(/* @vite-ignore */ path);
		const modulePath = '/node_modules/.vite/deps/mediabunny.js';
		const { Input, BlobSource, ALL_FORMATS } = await import(/* @vite-ignore */ modulePath);
		const file = document.querySelector('input')!.files![0];
		const input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS });
		const track = (await input.getAudioTracks())[1].number;
		input.dispose();
		const video = document.querySelector('video')!;
		// Exercise the real WASM decoder even on a browser with native Dolby support.
		const supported = MediaSource.isTypeSupported;
		MediaSource.isTypeSupported = mime => !/ac-3|ec-3/.test(mime) && supported.call(MediaSource, mime);
		const controller = new AbortController();
		const post = Worker.prototype.postMessage;
		let decodes = 0, closed = 0, callbacks = 0;
		Worker.prototype.postMessage = function (message: unknown, transfer: Transferable[] | StructuredSerializeOptions = []) {
			const command = (message as { command?: { type?: string } }).command?.type;
			Reflect.apply(post, this, [message, transfer]);
			if (command === 'close-decoder') closed++;
			if (command === 'decode' && ++decodes === 1) queueMicrotask(() => controller.abort());
		};
		const error = await selectMedia(video, file, track, { signal: controller.signal,
			onError: () => { callbacks++; } }).then(() => 'resolved', (failure: Error) => failure.name);
		const deadline = performance.now() + 5_000;
		while (!closed) {
			if (performance.now() > deadline) throw new Error('The cancelled AC3 decoder was not closed.');
			await new Promise(resolve => setTimeout(resolve, 10));
		}
		Worker.prototype.postMessage = post;
		MediaSource.isTypeSupported = supported;
		return { error, closed, decodes, callbacks, cleared: !video.getAttribute('src') && video.buffered.length === 0 };
	});
	expect(result.error).toBe('AbortError');
	expect(result.closed).toBe(1);
	expect(result.decodes).toBeGreaterThan(0);
	expect(result.callbacks).toBe(0);
	expect(result.cleared).toBe(true);
	expect(errors).toEqual([]);
});
