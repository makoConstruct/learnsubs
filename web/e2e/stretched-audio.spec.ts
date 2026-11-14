import { test, expect, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createServer, type ViteDevServer } from 'vite';
import { svelte } from '@sveltejs/vite-plugin-svelte';
import { SPEEDS } from '../src/lib/render/playback';

// At any speed but 1x the selected audio is played stretched, apart from the video (stretched-audio.ts), and from
// then on at 1x too. The speeds are the player's (SPEEDS). The film here has a
// 20 ms tone burst every half second; what leaves the stretcher is recorded with the audio context's time, and each
// burst is placed against the film time the picture showed while it sounded. H.264 needs installed Chrome
// (LEARNSUBS_TEST_BROWSER=chrome). STRETCH_REPORT=<directory> keeps the measurements and the recording.
test.use({ channel: process.env.LEARNSUBS_TEST_BROWSER, launchOptions: { args: ['--mute-audio'] } }); // muted at the device: the audio path is the real one
let directory: string, server: ViteDevServer, base: string;
const fixtures: Record<string, string> = {};
const BURST = 0.5, BURST_LENGTH = 0.02;

test.beforeAll(async () => {
	directory = mkdtempSync(join(tmpdir(), 'learnsubs-stretch-'));
	writeFileSync(join(directory, 'tsconfig.json'), '{}');
	const bursts = `0.8*sin(2*PI*1000*t)*lt(mod(t\\,${BURST})\\,${BURST_LENGTH})*(0.5-0.5*cos(2*PI*mod(t\\,${BURST})/${BURST_LENGTH}))`;
	// PCM has no encoder delay: a burst's place in the file is its place in the film. The others are what films carry.
	for (const [name, codec] of [['pcm', ['-c:a', 'pcm_s16le', '-ac', '2']], ['aac', ['-c:a', 'aac', '-b:a', '192k', '-ac', '2']], ['eac3', ['-c:a', 'eac3', '-b:a', '384k', '-ac', '6']]] as const) {
		fixtures[name] = join(directory, `${name}.mkv`);
		execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=320x180:r=24:d=40',
			'-f', 'lavfi', '-i', `aevalsrc=${bursts}:s=48000:d=40`,
			'-c:v', 'libx264', '-preset', 'veryfast', '-g', '48', '-keyint_min', '48', '-sc_threshold', '0', '-pix_fmt', 'yuv420p', ...codec, fixtures[name]]);
	}
	server = await createServer({ configFile: false, root: resolve('.'), tsconfig: join(directory, 'tsconfig.json'), cacheDir: join(directory, 'vite'),
		plugins: [svelte({ configFile: false }), { name: 'media-test-dependencies',
			resolveId: (id: string) => id === '/media-test-deps.js' ? '\0media-test-deps' : undefined,
			load: (id: string) => id === '\0media-test-deps' ? "export * from 'mediabunny';" : undefined }],
		// Bundled up front: found only once a film's E-AC-3 track needs it, the page reloads under the test.
		optimizeDeps: { include: ['mediabunny', '@mediabunny/ac3'] },
		server: { host: '127.0.0.1', port: 0, hmr: false, ws: false } });
	await server.listen();
	base = server.resolvedUrls!.local[0];
});
test.afterAll(async () => { await server?.close(); rmSync(directory, { recursive: true, force: true }); });

type Step = { at: number; do: 'pause' | 'play' | 'seek' | 'rate'; value?: number };
type Run = {
	plans: string[]; errors: string[]; sampleRate: number; first: number; audio: number[]; restarts: number;
	/** performance.now(), video.currentTime, the context's output timestamp (context time, performance time), its
	 * currentTime, outputLatency and baseLatency, then the rate the audio is stretched at and how far (film seconds)
	 * the player last found it from the picture */
	clock: number[][];
	/** requestVideoFrameCallback: now, mediaTime, expectedDisplayTime */
	frames: number[][];
	following: { error: number; jumps: number; underruns: number; rate: number };
	steps: { at: number; now: number; time: number }[];
	/** the video as the run ended */
	video: Record<string, unknown>;
	/** The video's play, pause, seeking and ratechange events as a listener added after selectMedia saw them: the
	 * event, the video's rate and time then, and whether the player was restoring the video itself (media-recovery.ts). */
	events: [string, number, number, boolean][];
};

/** Plays `fixture` at `rate` for `seconds`, doing `steps` on the way, and records what the stretcher puts out. */
async function play(page: Page, fixture: string, rate: number, seconds: number, steps: Step[] = []): Promise<Run> {
	await page.route('**/stretch-test', (route) => route.fulfill({ contentType: 'text/html', body: '<input type="file"><video style="width:320px"></video>' }));
	await page.goto(`${base}stretch-test`);
	await page.locator('input').setInputFiles(fixture);
	await page.locator('video').click(); // the gesture a viewer's choice of speed is
	return page.evaluate(async ({ rate, seconds, steps }) => {
		const paths = ['/src/lib/render/selected-media.ts', '/src/lib/render/stretched-audio.ts', '/media-test-deps.js', '/src/lib/render/media-recovery.ts'];
		const [{ selectMedia, prepareStretchedAudio }, { stretchOutput, following }, { Input, BlobSource, ALL_FORMATS }, { isMediaRecovering }] = await Promise.all(paths.map((path) => import(/* @vite-ignore */ path)));
		const file = document.querySelector('input')!.files![0], video = document.querySelector('video')!;
		const input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS });
		const track = (await input.getAudioTracks())[0].number;
		input.dispose();
		const plans: string[] = [], errors: string[] = [];
		let restarts = 0;
		const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
		const until = async (what: () => boolean, ms = 15_000) => { for (const end = performance.now() + ms; !what();) { if (performance.now() > end) throw new Error(`Timed out: ${what}; plans ${plans}; errors ${errors}`); await sleep(20); } };
		const cleanup = await selectMedia(video, file, track, { onInfo: (info: { plan: string }) => plans.push(info.plan), onError: (e: Error) => errors.push(e.message) });
		video.addEventListener('emptied', () => restarts++);
		const events: [string, number, number, boolean][] = [];
		for (const type of ['play', 'pause', 'seeking', 'ratechange']) video.addEventListener(type, () => events.push([type, video.playbackRate, video.currentTime, isMediaRecovering(video)]));
		prepareStretchedAudio(video);
		video.playbackRate = rate;
		if (rate !== 1) await until(() => plans.at(-1) === 'stretch');
		await until(() => video.readyState >= 3 && !video.seeking && video.playbackRate === rate);
		const { context, node } = stretchOutput()!;
		const tapSource = `registerProcessor('tap', class extends AudioWorkletProcessor { process(inputs) { const x = inputs[0]; if (x.length) this.port.postMessage([currentFrame, x[0].slice()]); return true; } });`;
		await context.audioWorklet.addModule(URL.createObjectURL(new Blob([tapSource], { type: 'text/javascript' })));
		const tap = new AudioWorkletNode(context, 'tap', { numberOfInputs: 1, numberOfOutputs: 0 });
		const blocks: [number, Float32Array][] = [];
		tap.port.onmessage = (e) => blocks.push(e.data);
		node.connect(tap);
		const clock: number[][] = [], frames: number[][] = [], done: { at: number; now: number; time: number }[] = [];
		const timer = setInterval(() => {
			const stamp = context.getOutputTimestamp();
			clock.push([performance.now(), video.currentTime, stamp.contextTime ?? 0, stamp.performanceTime ?? 0, context.currentTime, context.outputLatency, context.baseLatency, following.rate, following.error]);
		}, 5);
		const onFrame = (now: number, meta: { mediaTime: number; expectedDisplayTime: number }) => { frames.push([now, meta.mediaTime, meta.expectedDisplayTime]); video.requestVideoFrameCallback(onFrame); };
		video.requestVideoFrameCallback(onFrame);
		await video.play();
		const start = performance.now();
		for (const step of steps) {
			await sleep(Math.max(0, start + step.at * 1000 - performance.now()));
			if (step.do === 'pause') video.pause();
			if (step.do === 'play') await video.play();
			if (step.do === 'seek') video.currentTime = step.value!;
			if (step.do === 'rate') video.playbackRate = step.value!;
			done.push({ at: step.at, now: performance.now(), time: video.currentTime });
		}
		await sleep(Math.max(0, start + seconds * 1000 - performance.now()));
		clearInterval(timer);
		const state = { time: video.currentTime, readyState: video.readyState, paused: video.paused, seeking: video.seeking, rate: video.playbackRate,
			buffered: Array.from({ length: video.buffered.length }, (_, i) => [video.buffered.start(i), video.buffered.end(i)]), error: video.error?.message };
		video.pause();
		await sleep(300);
		const first = blocks[0]?.[0] ?? 0, last = blocks.at(-1), audio = new Float32Array(last ? last[0] - first + last[1].length : 0);
		for (const [at, data] of blocks) audio.set(data, at - first);
		const result = { plans, errors, sampleRate: context.sampleRate, first, audio: Array.from(audio), restarts, clock, frames, following: { ...following }, steps: done, video: state, events };
		cleanup();
		return result;
	}, { rate, seconds, steps });
}

/** Each burst in the recording: the context time of its middle (its energy's centre), and its level. */
function bursts(run: Run): { at: number; peak: number }[] {
	const { audio, sampleRate, first } = run, found: { at: number; peak: number }[] = [];
	const window = Math.round(0.002 * sampleRate), threshold = 0.05;
	for (let i = 0; i < audio.length; i++) {
		if (Math.abs(audio[i]) < threshold) continue;
		// A burst is everything up to 60 ms of quiet: the stretcher spreads it a little.
		let end = i, quiet = 0, energy = 0, moment = 0, peak = 0;
		for (let j = i; j < audio.length && quiet < 0.06 * sampleRate; j++) {
			if (Math.abs(audio[j]) >= threshold / 5) { end = j; quiet = 0; } else quiet++;
		}
		for (let j = Math.max(0, i - 10 * window); j <= Math.min(audio.length - 1, end + 10 * window); j++) {
			energy += audio[j] ** 2; moment += audio[j] ** 2 * j; peak = Math.max(peak, Math.abs(audio[j]));
		}
		found.push({ at: (first + moment / energy) / sampleRate, peak });
		i = end + Math.round(0.06 * sampleRate);
	}
	return found;
}

/** For each burst, how far the sound was from the picture when it left the speakers, in milliseconds as heard:
 * positive, the sound came late. `picture`: the film time the video's clock gave; `frame`: the frame on screen. */
function offsets(run: Run, rate: number) {
	const heardAt = (contextTime: number) => { // performance time at which that context time sounded
		const near = run.clock.reduce((best, c) => c[2] > 0 && Math.abs(c[2] - contextTime) < Math.abs(best[2] - contextTime) ? c : best, run.clock.find((c) => c[2] > 0) ?? run.clock[0]);
		return near[3] + (contextTime - near[2]) * 1000;
	};
	const pictureAt = (now: number) => {
		const i = run.clock.findIndex((c) => c[0] >= now);
		if (i <= 0) return NaN;
		const a = run.clock[i - 1], b = run.clock[i];
		return a[1] + (b[1] - a[1]) * (now - a[0]) / (b[0] - a[0]);
	};
	const frameAt = (now: number) => run.frames.findLast((f) => f[2] <= now)?.[1] ?? NaN;
	// A burst still sounding after the clock's record ends (the stretcher's tail) has no picture to be placed against.
	return bursts(run).filter((burst) => Number.isFinite(pictureAt(heardAt(burst.at)))).map((burst) => {
		const now = heardAt(burst.at), picture = pictureAt(now);
		// The burst this is: the one whose place in the film is nearest what the picture showed.
		const film = Math.round((picture - BURST_LENGTH / 2) / BURST) * BURST + BURST_LENGTH / 2;
		return { film, now, peak: burst.peak, picture: (picture - film) / rate * 1000, frame: (frameAt(now) - film) / rate * 1000 };
	});
}

function keep(name: string, run: Run, measured: unknown) {
	const directory = process.env.STRETCH_REPORT;
	if (!directory) return;
	mkdirSync(directory, { recursive: true });
	const pcm = Buffer.alloc(run.audio.length * 2);
	run.audio.forEach((x, i) => pcm.writeInt16LE(Math.round(Math.max(-1, Math.min(1, x)) * 32767), i * 2));
	const header = Buffer.alloc(44);
	header.write('RIFF'); header.writeUInt32LE(36 + pcm.length, 4); header.write('WAVEfmt ', 8); header.writeUInt32LE(16, 16); header.writeUInt16LE(1, 20); header.writeUInt16LE(1, 22);
	header.writeUInt32LE(run.sampleRate, 24); header.writeUInt32LE(run.sampleRate * 2, 28); header.writeUInt16LE(2, 32); header.writeUInt16LE(16, 34); header.write('data', 36); header.writeUInt32LE(pcm.length, 40);
	writeFileSync(join(directory, `${name}.wav`), Buffer.concat([header, pcm]));
	writeFileSync(join(directory, `${name}.json`), JSON.stringify({ ...run, audio: undefined, measured }, null, 1));
}

const median = (values: number[]) => values.toSorted((a, b) => a - b)[Math.floor(values.length / 2)];

const others = SPEEDS.filter((speed) => speed !== 1);

for (const rate of others) test(`at ${rate}x the stretched audio stays on the picture`, async ({ page }) => {
	test.setTimeout(60_000);
	const run = await play(page, fixtures.pcm, rate, 9);
	const measured = offsets(run, rate);
	keep(`pcm-${rate}`, run, measured);
	expect(run.errors).toEqual([]);
	expect(run.plans.at(-1)).toBe('stretch');
	// 9 s at this rate passes rate*9 s of film: a burst every half second of it, less the first while it starts.
	expect(measured.length).toBeGreaterThanOrEqual(Math.floor(rate * 9 / BURST) - 2);
	const settled = measured.slice(2).map((m) => m.picture);
	console.log(`${rate}x: sound after picture, ms: median ${median(settled).toFixed(1)}, range ${Math.min(...settled).toFixed(1)}..${Math.max(...settled).toFixed(1)}; jumps ${run.following.jumps}`);
	expect(Math.abs(median(settled))).toBeLessThan(15);
	for (const ms of settled) expect(Math.abs(ms)).toBeLessThan(40);
	expect(run.following.jumps).toBe(0);
});

test('stretched audio follows a pause, a seek and changes of speed, and stays on at 1x', async ({ page }) => {
	test.setTimeout(90_000);
	const [slowest, , slow, , , fast] = SPEEDS;
	const steps: Step[] = [{ at: 3, do: 'pause' }, { at: 4, do: 'play' }, { at: 6, do: 'seek', value: 20.2 }, { at: 8, do: 'rate', value: slowest },
		{ at: 10.5, do: 'rate', value: 1 }, { at: 13, do: 'rate', value: fast }];
	const run = await play(page, fixtures.pcm, slow, 16, steps);
	const rateAt = (now: number) => steps.findLast((step) => step.do === 'rate' && run.steps.find((done) => done.at === step.at)!.now <= now)?.value ?? slow;
	const measured = offsets(run, 1).map((m) => ({ ...m, picture: m.picture / rateAt(m.now), frame: m.frame / rateAt(m.now) }));
	keep('steps', run, measured);
	expect(run.errors).toEqual([]);
	// The first change of speed attaches the film with stretched audio (PCM is encoded for the video before it), and
	// there it stays: slower, at 1x and faster, with no further attaching.
	expect(run.plans.filter((plan, i) => plan !== run.plans[i - 1])).toEqual(['encode:aac', 'stretch']);
	expect(run.restarts).toBe(1);
	const [pause, resume, seek, slower, normal, faster] = run.steps.map((step) => step.now);
	const between = (from: number, to: number) => measured.filter((m) => m.now >= from && m.now < to);
	// Every burst the picture passed is heard, on the picture: before the pause, after it, after the seek (from where it
	// went), slower still, at 1x and faster. Each stretch may lose the burst it starts in.
	const spans = [[run.clock[0][0], pause, slow], [resume, seek, slow], [seek, slower, slow], [slower, normal, slowest], [normal, faster, 1], [faster, run.clock.at(-1)![0], fast]];
	for (const [from, to, rate] of spans) {
		const heard = between(from, to);
		expect(heard.length, `at ${rate}x`).toBeGreaterThanOrEqual(Math.max(1, Math.floor((to - from) / 1000 * rate / BURST) - 2));
		for (const m of heard) expect(Math.abs(m.picture), `burst at ${m.film} s, ${rate}x`).toBeLessThan(40);
	}
	expect(Math.min(...between(seek, slower).map((m) => m.film))).toBeGreaterThan(20.2);
	// At 1x the track is played as it is: a burst has the height it has in the file (0.8, less the 3 dB ffmpeg takes
	// off a mono source for each of two channels), which stretching changes.
	for (const m of between(normal + 300, faster)) expect(Math.abs(m.peak - 0.8 * Math.SQRT1_2), `burst at ${m.film} s, 1x`).toBeLessThan(0.005);
	expect(between(slower, normal).every((m) => Math.abs(m.peak - 0.8 * Math.SQRT1_2) > 0.02)).toBe(true);
	// Nothing sounds from the stretcher while paused (past the tail it was already playing).
	const sample = (now: number) => { // the recording's index for a performance time
		const near = run.clock.reduce((best, c) => Math.abs(c[0] - now) < Math.abs(best[0] - now) ? c : best);
		return Math.round((near[4] + (now - near[0]) / 1000) * run.sampleRate) - run.first;
	};
	const peak = (from: number, to: number) => run.audio.slice(sample(from), sample(to)).reduce((most, x) => Math.max(most, Math.abs(x)), 0);
	expect(peak(pause + 250, resume)).toBeLessThan(0.01);
	expect(run.following.jumps).toBe(0);
	// What a watch-together session takes for the viewer's own doing (it ignores a video being restored) is exactly
	// that: each change of speed as the viewer made it, though the first attaches the media again, and no more.
	const own = run.events.filter(([, , , recovering]) => !recovering);
	expect(own.filter(([type]) => type === 'ratechange').map(([, rate]) => rate)).toEqual([slow, slowest, 1, fast]);
	expect(own.filter(([type]) => type !== 'ratechange').map(([type]) => type)).toEqual(['play', 'pause', 'play', 'seeking', 'pause']);
});

for (const codec of ['aac', 'eac3'] as const) test(`a ${codec} track is decoded and stretched`, async ({ page }) => {
	test.setTimeout(60_000);
	const rate = SPEEDS[2];
	const run = await play(page, fixtures[codec], rate, 7);
	const measured = offsets(run, rate);
	keep(codec, run, measured);
	expect(run.errors).toEqual([]);
	expect(run.plans.at(-1)).toBe('stretch');
	expect(measured.length).toBeGreaterThanOrEqual(8);
	// These encoders delay their audio by a frame or so, which the file's timestamps take back out.
	const settled = measured.slice(1).map((m) => m.picture);
	console.log(`${codec}: sound after picture, ms: median ${median(settled).toFixed(1)}, range ${Math.min(...settled).toFixed(1)}..${Math.max(...settled).toFixed(1)}; peak ${median(measured.map((m) => m.peak)).toFixed(2)}`);
	expect(Math.abs(median(settled))).toBeLessThan(15);
	for (const ms of settled) expect(Math.abs(ms)).toBeLessThan(40);
	expect(median(measured.map((m) => m.peak))).toBeGreaterThan(0.3);
});

test('at exactly 1x the stretcher plays its input untouched, and crossfades to and from the stretched sound', async ({ page }) => {
	await page.route('**/stretch-test', (route) => route.fulfill({ contentType: 'text/html', body: '<p></p>' }));
	await page.goto(`${base}stretch-test`);
	// A steady tone, added a fifth of a second at a time as the player adds it: slowed from 0.5 s, at 1x from 2 s, moved
	// 50 ms on at 3 s (as when the sound is put back on the picture), faster from 4 s.
	const result = await page.evaluate(async () => {
		const rate = 48000, seconds = 5.5, context = new OfflineAudioContext(2, rate * seconds, rate);
		await context.audioWorklet.addModule('/node_modules/signalsmith-stretch/SignalsmithStretch.mjs');
		const node = new AudioWorkletNode(context, 'signalsmith-stretch', { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [2] });
		await new Promise<void>((resolve) => { node.port.onmessage = (e) => { if (e.data[0] === 'ready') resolve(); }; });
		node.connect(context.destination);
		const tone = (n: number) => 0.5 * Math.sin(2 * Math.PI * 440 * n / rate);
		for (let k = 0; k < 40; k++) node.port.postMessage([k, 'addBuffers', [Float32Array.from({ length: 9600 }, (_, i) => tone(k * 9600 + i))]]);
		const changes = [{ output: 0.5, input: 0, rate: 0.8 }, { output: 2, input: 1.2, rate: 1 }, { output: 3, input: 2.25, rate: 1 }, { output: 4, input: 3.25, rate: 1.2 }];
		// Each is sent a little before its time, as the player sends them, with the rendering held until it is taken.
		const taken = (id: number) => new Promise<void>((resolve) => node.port.addEventListener('message', function heard(e) {
			if (e.data[0] === id) { node.port.removeEventListener('message', heard); resolve(); }
		}));
		changes.forEach((change, i) => void context.suspend(change.output - 0.2).then(async () => {
			node.port.postMessage([100 + i, 'schedule', { ...change, active: true }]);
			await taken(100 + i);
			void context.resume();
		}));
		const out = (await context.startRendering()).getChannelData(0);
		// Where the input is played untouched, it is the input, sample for sample.
		let untouched = 0;
		for (let n = Math.round(rate * 2.2); n < rate * 2.9; n++) untouched = Math.max(untouched, Math.abs(out[n] - tone(n + Math.round((1.2 - 2) * rate))));
		for (let n = Math.round(rate * 3.2); n < rate * 3.9; n++) untouched = Math.max(untouched, Math.abs(out[n] - tone(n + Math.round((2.25 - 3) * rate))));
		// A clean sine satisfies x[n] = w·x[n-1] − x[n-2]; a splice breaks it.
		const w = 2 * Math.cos(2 * Math.PI * 440 / rate);
		let peak = 0, roughest = 0, at = 0;
		for (let n = Math.round(rate * 0.8); n < rate * 5.3; n++) {
			peak = Math.max(peak, Math.abs(out[n]));
			const break_ = Math.abs(out[n] - w * out[n - 1] + out[n - 2]);
			if (break_ > roughest) { roughest = break_; at = n / rate; }
		}
		return { untouched, peak, roughest, at };
	});
	console.log(`1x pass-through: differs from the input by at most ${result.untouched.toExponential(1)}; roughest sample ${(result.roughest / result.peak).toFixed(4)} of the peak, at ${result.at.toFixed(3)} s`);
	expect(result.untouched).toBeLessThan(1e-6);
	expect(result.peak).toBeGreaterThan(0.4);
	expect(result.roughest).toBeLessThan(0.05 * result.peak);
});

// A problem report (2026-11-13: "Seek superseded." while repeating a line at 0.6x). The encoder of an audio run writes
// behind what a segment gave it, after the segment is done, and a seek since has made that segment's check fail; the
// next segment carries the run on (a seek back into what is buffered, or the seek restoring a position after the film
// is attached again, as every seek in HEVC does).
test('an audio run carries on after a seek has failed the segment before', async ({ page }) => {
	await page.route('**/stretch-test', (route) => route.fulfill({ contentType: 'text/html', body: '<input type="file">' }));
	await page.goto(`${base}stretch-test`);
	await page.locator('input').setInputFiles(fixtures.pcm);
	const result = await page.evaluate(async () => {
		const [{ AudioRun }, { Input, BlobSource, ALL_FORMATS, Quality }] = await Promise.all(['/src/lib/render/media-segment.ts', '/media-test-deps.js'].map((path) => import(/* @vite-ignore */ path)));
		const input = new Input({ source: new BlobSource(document.querySelector('input')!.files![0]), formats: ALL_FORMATS });
		const track = (await input.getAudioTracks())[0];
		const run = new AudioRun(track, { codec: 'aac', quality: new Quality('high') }, 0, true);
		let superseded = false;
		const first = await run.extend(4, () => { if (superseded) throw new DOMException('Seek superseded.', 'AbortError'); }, false);
		superseded = true;
		await new Promise((resolve) => setTimeout(resolve, 500)); // what the encoder still holds is written meanwhile
		try {
			const second = await run.extend(8, () => {}, true);
			return { first: first.byteLength, second: second.byteLength };
		} catch (error) { return { error: String(error) }; }
		finally { run.cancel(); input.dispose(); }
	});
	expect(result).toEqual({ first: expect.any(Number), second: expect.any(Number) });
	expect((result as { second: number }).second).toBeGreaterThan(0);
});

// STRETCH_FILM=<path>: what a viewer does with a real film (HEVC, and 25 minutes or longer: the times are its), each a
// path through attaching and restoring it. The race above showed only here, by the third repeat of a line at 0.6x.
const LINE = 300;
const scrub: Step[] = [], far: Step[] = [], end: Step[] = [], first: Step[] = [], repeat: Step[] = [];
for (let at = 2, i = 0; at < 22; at += 0.15 + (i % 7) * 0.05, i++) scrub.push({ at, do: 'seek', value: LINE + (i * 13) % 40 - 20 });
[100, 900, 400, 1200, 50, 700].forEach((value, i) => far.push({ at: 2 + i * 3.3, do: 'seek', value }));
for (let at = 2, i = 0; at < 22; at += 1.3 + (i++ % 5) * 0.37) { repeat.push({ at, do: 'seek', value: LINE }); end.push({ at, do: 'seek', value: 1464 }); first.push({ at, do: 'seek', value: 0 }); }
const [slowest, slower] = SPEEDS, fastest = SPEEDS.at(-1)!;
const scenarios: Record<string, { rate: number; steps: Step[] }> = {
	'repeat a line at the slowest speed': { rate: slowest, steps: repeat },
	'repeat a line at the fastest speed': { rate: fastest, steps: repeat },
	scrubbing: { rate: slowest, steps: scrub },
	'seeks far, to nothing buffered': { rate: slowest, steps: far },
	'repeat while paused': { rate: slowest, steps: [{ at: 2, do: 'pause' }, { at: 3, do: 'seek', value: LINE }, { at: 4.5, do: 'seek', value: LINE }, { at: 6, do: 'seek', value: LINE },
		{ at: 8, do: 'play' }, { at: 10, do: 'seek', value: LINE }, { at: 10.2, do: 'pause' }, { at: 11, do: 'seek', value: LINE }, { at: 11.1, do: 'play' }, { at: 14, do: 'seek', value: LINE }] },
	'speed changes between seeks': { rate: slowest, steps: [{ at: 2, do: 'seek', value: LINE }, { at: 4, do: 'rate', value: 1 }, { at: 4.1, do: 'seek', value: LINE },
		{ at: 6, do: 'rate', value: fastest }, { at: 6.05, do: 'seek', value: LINE }, { at: 8, do: 'seek', value: LINE }, { at: 8.05, do: 'rate', value: slower },
		{ at: 10, do: 'rate', value: 1 }, { at: 10, do: 'seek', value: 2 * LINE }, { at: 12, do: 'rate', value: slowest }, { at: 14, do: 'seek', value: LINE }] },
	'repeat the last line': { rate: slowest, steps: end },
	'repeat the first line': { rate: slowest, steps: first }
};
if (process.env.STRETCH_FILM) for (const [name, { rate, steps }] of Object.entries(scenarios)) test(`a real film: ${name}`, async ({ page }) => {
	test.setTimeout(120_000);
	const run = await play(page, process.env.STRETCH_FILM!, rate, 25, steps);
	expect(run.errors).toEqual([]);
	expect(run.video.readyState).toBeGreaterThanOrEqual(2);
});
