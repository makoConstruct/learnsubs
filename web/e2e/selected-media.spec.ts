import { test as baseTest, expect, chromium } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createServer, type ViteDevServer } from 'vite';
import { svelte } from '@sveltejs/vite-plugin-svelte';

const test = process.env.LEARNSUBS_TEST_CDP ? baseTest.extend({
	browser: [async ({}, use) => {
		const browser = await chromium.connectOverCDP(process.env.LEARNSUBS_TEST_CDP!);
		try { await use(browser); } finally { await browser.close(); }
	}, { scope: 'worker' }]
}) : baseTest;

// Proprietary HEVC decoding is available in installed Chrome, but not bundled Chromium.
test.use({ channel: process.env.LEARNSUBS_TEST_BROWSER });

let directory: string;
let server: ViteDevServer;
let base: string;
const fixtures: Record<string, string> = {};

async function selectLocalFile(page: import('@playwright/test').Page, path: string) {
	if (!process.env.LEARNSUBS_TEST_CDP) return page.locator('input').setInputFiles(path);
	// CDP paths refer to the remote browser's disk; avoid transferring a large episode.
	const session = await page.context().newCDPSession(page);
	try {
		const { root } = await session.send('DOM.getDocument');
		const { nodeId } = await session.send('DOM.querySelector', { nodeId: root.nodeId, selector: 'input' });
		await session.send('DOM.setFileInputFiles', { nodeId, files: [resolve(path)] });
	} finally { await session.detach(); }
}

test.beforeAll(async () => {
	directory = mkdtempSync(join(tmpdir(), 'learnsubs-selected-media-'));
	writeFileSync(join(directory, 'tsconfig.json'), '{}');
	for (const codec of ['aac', 'libopus', 'ac3', 'eac3', 'hevc']) {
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
			'-c:v', codec === 'hevc' ? 'libx265' : 'libx264', '-preset', 'veryfast', '-g', '30', '-bf', '3',
			'-pix_fmt', codec === 'hevc' ? 'yuv420p10le' : 'yuv420p',
			...(codec === 'hevc' ? ['-x265-params', 'log-level=error:pools=1:frame-threads=1:open-gop=1:scenecut=0'] : []),
			'-c:a:0', 'aac', '-c:a:1', codec === 'hevc' ? 'aac' : codec, '-b:a', '160k', '-ac', '2',
			'-metadata:s:a:0', 'language=eng', '-metadata:s:a:1', 'language=jpn', fixture]);
	}
	server = await createServer({ configFile: false, root: resolve('.'),
		tsconfig: join(directory, 'tsconfig.json'), cacheDir: join(directory, 'vite'),
		plugins: [svelte({ configFile: false }), { name: 'media-test-dependencies',
			resolveId: id => id === '/media-test-deps.js' ? '\0media-test-deps' : undefined,
			load: id => id === '\0media-test-deps' ? "export * from 'mediabunny';" : undefined
		}],
		server: { host: '127.0.0.1', port: Number(process.env.LEARNSUBS_TEST_PORT ?? 0), strictPort: true, hmr: false, ws: false } });
	await server.listen();
	base = server.resolvedUrls!.local[0];
});

test.afterAll(async () => {
	await server?.close();
	rmSync(directory, { recursive: true, force: true });
});

for (const [sourceKind, codec, apple] of [['blob', 'aac', false], ['url', 'aac', false], ['blob', 'libopus', false], ['blob', 'ac3', false], ['url', 'eac3', false], ['url', 'hevc', false],
	// iPhone Safari: no MediaSource, only Apple's ManagedMediaSource (the same object here, under that name alone).
	['blob', 'aac', true], ['url', 'ac3', true]] as const) {
	test(`plays actual selected ${codec} audio from ${sourceKind}${apple ? ' with only ManagedMediaSource' : ''}, seeks and keeps native controls`, async ({ page }) => {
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
		if (apple) await page.addInitScript(() => {
			Object.defineProperty(window, 'ManagedMediaSource', { value: window.MediaSource, configurable: true });
			delete (window as { MediaSource?: unknown }).MediaSource;
		});
		await page.goto(`${base}selected-media-test`);
		if (codec === 'hevc') test.skip(!await page.evaluate(() => MediaSource.isTypeSupported('video/mp4; codecs="hvc1.2.4.L120.B0, mp4a.40.2"')), 'Browser has no HEVC decoder');
		await page.locator('input').setInputFiles(fixture);
		const result = await page.evaluate(async (kind) => {
			const path = '/src/lib/render/selected-media.ts';
			const { selectMedia } = await import(/* @vite-ignore */ path);
			const recoveryPath = '/src/lib/render/media-recovery.ts';
			const { isMediaRecovering } = await import(/* @vite-ignore */ recoveryPath);
			const mediaPath = '/media-test-deps.js';
			// Use the same dependency identity as the Vite-served implementation.
			const { Input, BlobSource, ALL_FORMATS } = await import(/* @vite-ignore */ mediaPath);
			const file = document.querySelector('input')!.files![0];
			const input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS });
			const tracks = await input.getAudioTracks();
			const chosen = tracks.find((track: { languageCode: string }) => ['ja', 'jpn'].includes(track.languageCode));
			const defaultTrack = tracks[0].number;
			const selected = chosen.number;
			const hevc = (await input.getPrimaryVideoTrack()).codec === 'hevc';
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
			const tone = async (from = analyser) => {
				const before = video.currentTime;
				await wait(() => video.currentTime > before + 0.3);
				const spectrum = new Float32Array(from.frequencyBinCount);
				from.getFloatFrequencyData(spectrum);
				let peak = 1;
				for (let i = 2; i < spectrum.length; i++) if (spectrum[i] > spectrum[peak]) peak = i;
				return { hz: peak * from.context.sampleRate / from.fftSize, db: spectrum[peak] };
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
			const firstSegments: number[][] = [];
			SourceBuffer.prototype.appendBuffer = function (data) {
				if (firstSegments.length < 2 && data instanceof ArrayBuffer) firstSegments.push([...new Uint8Array(data)]);
				return originalAppend.call(this, data);
			};
			const cleanup = await selectMedia(video, source, selected);
			const remoteOff = video.disableRemotePlayback;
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
			const oldBufferRemoved = video.buffered.start(0) > (kind === 'blob' ? 7 : 25);
			// Another speed attaches the media again with silence for the video and the track played stretched
			// (stretched-audio.ts), and so it stays at any speed: from here the audio is heard there.
			const own = video.src;
			video.playbackRate = 1.5;
			await wait(() => video.src !== own && video.readyState >= 2 && !video.seeking && video.playbackRate === 1.5 && !video.paused);
			const stretchedPath = '/src/lib/render/stretched-audio.ts';
			const output = (await import(/* @vite-ignore */ stretchedPath)).stretchOutput() as { context: AudioContext; node: AudioNode };
			const stretched = output.context.createAnalyser();
			stretched.fftSize = 8192;
			stretched.smoothingTimeConstant = 0;
			output.node.connect(stretched);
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
			const backwardTone = await tone(stretched);
			const ownSilent = (await tone()).db < -80;
			const backwardPixel = pixel();
			const seekCommands: number[] = [];
			let atEnd = 0;
			if (hevc) {
				// A room can bind after playback starts: it must see the user's seek once,
				// and never the subsequent internal restoration seeks.
				video.addEventListener('seeking', () => {
					if (video.readyState >= 1 && !video.error && !isMediaRecovering(video)) seekCommands.push(video.currentTime);
				});
				video.currentTime = initialDuration;
				await wait(() => !video.seeking && video.readyState >= 2 && video.currentTime > initialDuration - 0.1);
				atEnd = video.currentTime;
				video.currentTime = 10;
				await wait(() => !video.seeking && video.readyState >= 2 && Math.abs(video.currentTime - 10) < 0.1);
			}
			cleanup();
			cleanup();
			const remoteAfter = video.disableRemotePlayback;
			const cleared = !video.getAttribute('src') && video.paused;
			// Prove a different selection really plays different media, using the same element.
			video.playbackRate = 1;
			const cleanupDefault = await selectMedia(video, source, defaultTrack);
			await wait(() => video.readyState >= 2);
			await video.play();
			const defaultTone = await tone();
			cleanupDefault();
			await context.close();
			return { remoteOff, remoteAfter, selected, defaultTrack, initialDuration, initialTone, initialPixel, initialBuffered,
				seekTone, seekPixel, oldBufferRemoved, observedRate, paused, pausedAfterSeek,
				backwardTone, backwardPixel, ownSilent, cleared, defaultTone, failures, firstSegments,
				crossSegmentTone, beforeTransitionTone, beforeTransitionPixel, ended, seekCommands, atEnd };
		}, sourceKind);
		expect(result.selected).not.toBe(result.defaultTrack);
		expect([result.remoteOff, result.remoteAfter]).toEqual([apple, false]); // a ManagedMediaSource needs it off, only while attached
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
		expect(result.initialBuffered).toBeLessThan(sourceKind === 'blob' ? 65 : 25);
		expect(result.oldBufferRemoved).toBe(true);
		expect(result.observedRate).toBeGreaterThan(1.3);
		expect(result.observedRate).toBeLessThan(1.7);
		expect(result.paused && result.pausedAfterSeek && result.cleared && result.ended).toBe(true);
		expect(result.ownSilent).toBe(true);
		// Inspect both independently appended tracks, including audio channel preservation.
		const streams = result.firstSegments.flatMap((bytes, index) => {
			const remuxed = join(directory, `${sourceKind}-${codec}-${index}.mp4`);
			writeFileSync(remuxed, Buffer.from(bytes));
			const tracks = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_streams', '-of', 'json', remuxed], { encoding: 'utf8' })).streams;
			expect(tracks).toHaveLength(1);
			return tracks;
		});
		expect(streams).toHaveLength(2);
		expect(streams.find((stream: { codec_type: string }) => stream.codec_type === 'video').codec_name).toBe(codec === 'hevc' ? 'hevc' : 'h264');
		const emittedAudio = streams.find((stream: { codec_type: string }) => stream.codec_type === 'audio');
		expect(emittedAudio.channels).toBe(2);
		expect(Number(emittedAudio.sample_rate)).toBe(48_000);
		if (['ac3', 'eac3'].includes(codec)) expect(['aac', 'opus', codec]).toContain(emittedAudio.codec_name);
		expect(result.failures).toEqual([]);
		expect(errors).toEqual([]);
		if (codec === 'hevc') {
			expect(result.atEnd).toBeCloseTo(result.initialDuration, 1);
			expect(result.seekCommands).toHaveLength(2);
			expect(result.seekCommands[0]).toBeCloseTo(result.initialDuration, 1);
			expect(result.seekCommands[1]).toBeCloseTo(10, 1);
		}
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
		const modulePath = '/media-test-deps.js';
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
		let failAppends = false;
		SourceBuffer.prototype.appendBuffer = function (data) {
			if (failAppends) throw new Error('Injected late append failure');
			return originalAppend.call(this, data);
		};
		const failures: string[] = [];
		const modulePath = '/media-test-deps.js';
		const { Input, BlobSource, ALL_FORMATS } = await import(/* @vite-ignore */ modulePath);
		const input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS });
		const track = (await input.getAudioTracks())[1].number;
		input.dispose();
		const cleanup = await selectMedia(video, file, track, { onError: (error: Error) => failures.push(error.message) });
		failAppends = true;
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
		const modulePath = '/media-test-deps.js';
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

for (const [playing, pauseDuringResume] of [[false, false], [true, false], [true, true]]) {
	for (const speed of [1, 1.5]) test(`recovers a real decoder failure while ${playing ? 'playing' : 'paused'}${pauseDuringResume ? ' with resume cancelled' : ''} at ${speed}x and bounds repeated failures`, async ({ page }) => {
		await page.route('**/selected-media-test', route => route.fulfill({ contentType: 'text/html', body: '<input type="file"><video muted></video>' }));
		await page.goto(`${base}selected-media-test`);
		await page.locator('input').setInputFiles(fixtures.aac);
		const result = await page.evaluate(async ({ playing, pauseDuringResume, speed }) => {
			const path = '/src/lib/render/selected-media.ts';
			const { selectMedia } = await import(/* @vite-ignore */ path);
			const recoveryPath = '/src/lib/render/media-recovery.ts';
			const { isMediaRecovering } = await import(/* @vite-ignore */ recoveryPath);
			const stretchedPath = '/src/lib/render/stretched-audio.ts';
			const { stretchState } = await import(/* @vite-ignore */ stretchedPath);
			const modulePath = '/media-test-deps.js';
			const { Input, BlobSource, ALL_FORMATS } = await import(/* @vite-ignore */ modulePath);
			const file = document.querySelector('input')!.files![0];
			const input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS });
			const track = (await input.getAudioTracks())[1].number;
			input.dispose();
			const video = document.querySelector('video')!;
			let media: MediaSource;
			const add = MediaSource.prototype.addSourceBuffer;
			MediaSource.prototype.addSourceBuffer = function (mime) {
				media = this;
				return add.call(this, mime);
			};
			const failures: string[] = [];
			const wait = async (condition: () => boolean) => {
				const deadline = performance.now() + 5000;
				while (!condition()) {
					if (performance.now() > deadline) throw new Error(`Recovery timed out: ${failures}, time=${video.currentTime}`);
					await new Promise(resolve => setTimeout(resolve, 10));
				}
			};
			const cleanup = await selectMedia(video, file, track, { onError: (e: Error) => failures.push(e.message) });
			video.currentTime = 20;
			await wait(() => !video.seeking && video.readyState >= 2);
			if (speed !== 1) {
				// Another speed attaches the media again, with the track played stretched: the failures are of that.
				const own = video.src;
				video.playbackRate = speed;
				await wait(() => video.src !== own && video.readyState >= 2 && !video.seeking && video.playbackRate === speed);
			}
			video.volume = 0.4;
			if (playing) await video.play();
			if (pauseDuringResume) {
				const play = video.play.bind(video);
				video.play = () => {
					const result = play();
					video.pause(); // User cancels the pending automatic resume.
					return result;
				};
			}
			const positions: number[] = [];
			const roomInputs: string[] = [];
			for (const type of ['play', 'pause', 'seeking', 'ratechange']) video.addEventListener(type, () => {
				if (video.readyState >= 1 && !video.error && !isMediaRecovering(video)) roomInputs.push(type);
			});
			for (let attempt = 0; attempt < 2; attempt++) {
				await wait(() => media.readyState === 'open' && Array.from(media.sourceBuffers).every(buffer => !buffer.updating));
				const previous = video.src;
				media!.endOfStream('decode');
				await wait(() => video.src !== previous && video.readyState >= 2 && !video.seeking && video.currentTime >= 20);
				await wait(() => video.paused === (!playing || pauseDuringResume));
				positions.push(video.currentTime);
			}
			const state = { paused: video.paused, rate: video.playbackRate, volume: video.volume, muted: video.muted, stretched: !!stretchState()?.playing };
			await wait(() => media.readyState === 'open' && Array.from(media.sourceBuffers).every(buffer => !buffer.updating));
			media!.endOfStream('decode');
			await wait(() => failures.length > 0);
			cleanup();
			MediaSource.prototype.addSourceBuffer = add;
			return { state, positions, failures, roomInputs, cleared: !video.getAttribute('src') };
		}, { playing, pauseDuringResume, speed });
		expect(result.positions).toHaveLength(2);
		for (const position of result.positions) expect(position).toBeGreaterThanOrEqual(20);
		expect(result.state).toEqual({ paused: !playing || pauseDuringResume, rate: speed, volume: 0.4, muted: true, stretched: speed !== 1 });
		expect(result.failures).toHaveLength(1);
		// A real user pause may be delivered after recovery ends; restoration itself must
		// never publish play, seek or rate commands, nor duplicate that pause.
		if (pauseDuringResume) {
			expect(result.roomInputs.every(type => type === 'pause')).toBe(true);
			expect(result.roomInputs.length).toBeLessThanOrEqual(1);
		} else expect(result.roomInputs).toEqual([]);
		expect(result.cleared).toBe(true);
	});
}

test('prebuffers local video while paused and retains nearby backward seeks', async ({ page }) => {
	await page.route('**/selected-media-test', route => route.fulfill({ contentType: 'text/html', body: '<input type="file"><video></video>' }));
	await page.goto(`${base}selected-media-test`);
	await page.locator('input').setInputFiles(fixtures.aac);
	const result = await page.evaluate(async () => {
		const path = '/src/lib/render/selected-media.ts';
		const { selectMedia } = await import(/* @vite-ignore */ path);
		const modulePath = '/media-test-deps.js';
		const { Input, BlobSource, ALL_FORMATS } = await import(/* @vite-ignore */ modulePath);
		const file = document.querySelector('input')!.files![0];
		const input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS });
		const track = (await input.getAudioTracks())[1].number;
		input.dispose();
		const video = document.querySelector('video')!;
		const stop = await selectMedia(video, file, track);
		const deadline = performance.now() + 5000;
		while ((!video.buffered.length || video.buffered.end(video.buffered.length - 1) < 50) && performance.now() < deadline) {
			await new Promise(resolve => setTimeout(resolve, 25));
		}
		const ahead = video.buffered.length ? video.buffered.end(video.buffered.length - 1) : 0;
		video.currentTime = 40;
		await new Promise(resolve => setTimeout(resolve, 500));
		const retained = Array.from({ length: video.buffered.length }, (_, i) => [video.buffered.start(i), video.buffered.end(i)])
			.some(([start, end]) => start <= 15 && end >= 40);
		const paused = video.paused;
		stop();
		return { ahead, retained, paused };
	});
	expect(result.ahead).toBeGreaterThanOrEqual(50);
	expect(result.retained).toBe(true);
	expect(result.paused).toBe(true);
});

test('refills the nearby buffer after quota pressure discards distant prebuffering', async ({ page }) => {
	await page.route('**/selected-media-test', route => route.fulfill({ contentType: 'text/html', body: '<input type="file"><video></video>' }));
	await page.goto(`${base}selected-media-test`);
	await page.locator('input').setInputFiles(fixtures.aac);
	const result = await page.evaluate(async () => {
		const path = '/src/lib/render/selected-media.ts';
		const { selectMedia } = await import(/* @vite-ignore */ path);
		const modulePath = '/media-test-deps.js';
		const { Input, BlobSource, ALL_FORMATS } = await import(/* @vite-ignore */ modulePath);
		const file = document.querySelector('input')!.files![0];
		const input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS });
		const track = (await input.getAudioTracks())[1].number;
		input.dispose();
		const video = document.querySelector('video')!;
		let appends = 0;
		const append = SourceBuffer.prototype.appendBuffer;
		SourceBuffer.prototype.appendBuffer = function (data) {
			if (++appends === 8) throw new DOMException('Injected full buffer', 'QuotaExceededError');
			return append.call(this, data);
		};
		const failures: string[] = [];
		const stop = await selectMedia(video, file, track, { onError: (e: Error) => failures.push(e.message) });
		const wait = async (condition: () => boolean) => {
			const deadline = performance.now() + 3000;
			while (!condition() && performance.now() < deadline) await new Promise(resolve => setTimeout(resolve, 10));
		};
		await wait(() => appends >= 9);
		video.currentTime = 8;
		const nearbyEnd = () => {
			for (let i = 0; i < video.buffered.length; i++) if (video.buffered.start(i) <= 8 && video.buffered.end(i) > 8) return video.buffered.end(i);
			return 0;
		};
		await wait(() => nearbyEnd() >= 19);
		const end = nearbyEnd();
		stop();
		SourceBuffer.prototype.appendBuffer = append;
		return { end, failures };
	});
	expect(result.failures).toEqual([]);
	expect(result.end).toBeGreaterThanOrEqual(19);
});

test('seeks repeatedly in an optional local episode with selected Japanese audio', async ({ page }) => {
	test.setTimeout(60_000);
	const fixture = process.env.LEARNSUBS_TEST_MEDIA;
	test.skip(!fixture, 'Set LEARNSUBS_TEST_MEDIA to exercise a local problem file');
	await page.route('**/selected-media-test', route => route.fulfill({ contentType: 'text/html', body: '<input type="file"><video muted></video>' }));
	await page.goto(`${base}selected-media-test`);
	await selectLocalFile(page, fixture!);
	const failures = await page.evaluate(async (path) => {
		const { selectMedia } = await import(/* @vite-ignore */ path);
		const modulePath = '/media-test-deps.js';
		const { Input, BlobSource, ALL_FORMATS } = await import(/* @vite-ignore */ modulePath);
		const file = document.querySelector('input')!.files![0];
		const input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS });
		const tracks = await input.getAudioTracks();
		const track = tracks.find((t: { languageCode: string }) => ['ja', 'jpn'].includes(t.languageCode)) ?? tracks[1];
		input.dispose();
		const video = document.querySelector('video')!;
		const failures: string[] = [];
		video.addEventListener('error', () => failures.push(video.error?.message ?? 'Media error'));
		const stop = await selectMedia(video, file, track.number, { onError: (e: Error) => failures.push(e.message) });
		const duration = video.duration;
		// Entry 10's Dolby audio fails when a cold decoder starts at the GOP near 460 s.
		for (const position of [5, duration * 0.7, 15, duration * 0.9, 32, duration * 0.55, 3, 85, 15, 105, 32, 70, 3,
			...(duration > 465 ? [460.48224] : [])]) {
			video.currentTime = position;
			const deadline = performance.now() + 5000;
			while (video.seeking || video.readyState < 2) {
				if (failures.length || performance.now() > deadline) throw new Error(`Seek to ${position} failed: ${failures}, time=${video.currentTime}, ready=${video.readyState}, buffered=${JSON.stringify(Array.from({ length: video.buffered.length }, (_, i) => [video.buffered.start(i), video.buffered.end(i)]))}`);
				await new Promise(resolve => setTimeout(resolve, 10));
			}
			await video.play();
			while (video.currentTime < position + 0.25) {
				if (failures.length || performance.now() > deadline) throw new Error(`Playback after ${position} failed: ${failures}`);
				await new Promise(resolve => setTimeout(resolve, 10));
			}
			video.pause();
		}
		stop();
		return failures;
	}, '/src/lib/render/selected-media.ts');
	expect(failures).toEqual([]);
});

test('stress seeks across buffered HEVC GOPs in an optional local episode', async ({ page }) => {
	test.setTimeout(180_000);
	const fixture = process.env.LEARNSUBS_TEST_MEDIA;
	test.skip(!fixture, 'Set LEARNSUBS_TEST_MEDIA');
	await page.route('**/selected-media-test', route => route.fulfill({ contentType: 'text/html', body: '<input type="file"><video muted></video>' }));
	await page.goto(`${base}selected-media-test`);
	await selectLocalFile(page, fixture!);
	const result = await page.evaluate(async (targets) => {
		const { selectMedia } = await import(/* @vite-ignore */ '/src/lib/render/selected-media.ts');
		const { Input, BlobSource, ALL_FORMATS } = await import(/* @vite-ignore */ '/media-test-deps.js');
		const file = document.querySelector('input')!.files![0];
		const input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS });
		const track = (await input.getAudioTracks()).find((t: { languageCode: string }) => ['ja', 'jpn'].includes(t.languageCode));
		input.dispose();
		const video = document.querySelector('video')!;
		const errors: unknown[] = [], seeks: unknown[] = [];
		const snapshot = () => ({time: video.currentTime, ready: video.readyState, ranges: Array.from({length: video.buffered.length}, (_, i) => [video.buffered.start(i), video.buffered.end(i)])});
		video.addEventListener('error', () => errors.push({message: video.error?.message, ...snapshot()}));
		const stop = await selectMedia(video, file, track.number, {onError: (e: Error) => errors.push({terminal: e.message, ...snapshot()})});
		const duration = video.duration;
		const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
		let seed = 919;
		const random = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296);
		void video.play().catch(() => {});
		for (let i = 0; i < (targets?.length ?? 150) && !errors.length; i++) {
			const target = targets ? targets[i] : i % 10 === 0 ? random() * (duration - 60) : Math.max(0.1, Math.min(duration - 2, video.currentTime + random() * 50 - 20));
			seeks.push({target, ...snapshot()});
			video.currentTime = target;
			const deadline = performance.now() + 10_000;
			while ((video.seeking || video.readyState < 2 || Math.abs(video.currentTime - target) > 2) && !errors.length) {
				if (performance.now() > deadline) { errors.push({timeout: target, ...snapshot()}); break; }
				await wait(10);
			}
			if (errors.length) break;
			await video.play().catch(() => {});
			await wait(targets ? 6000 : i % 10 === 9 ? 1600 : 120);
		}
		stop();
		return {errors, seeks};
	}, process.env.LEARNSUBS_TEST_SEEKS?.split(',').map(Number));
	await test.info().attach('seek-diagnostics', {body: JSON.stringify(result, null, 2), contentType: 'application/json'});
	expect(result.errors, JSON.stringify(result)).toEqual([]);
});
