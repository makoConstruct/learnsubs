import { test, expect } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createServer, type ViteDevServer } from 'vite';
import { svelte } from '@sveltejs/vite-plugin-svelte';

let directory: string;
let server: ViteDevServer;
let base: string;

test.beforeAll(async () => {
	directory = mkdtempSync(join(tmpdir(), 'learnsubs-audio-'));
	writeFileSync(join(directory, 'tsconfig.json'), '{}');
	// Serve the real extraction module in a browser without creating jobs or uploading files.
	server = await createServer({ configFile: false, root: resolve('.'), plugins: [svelte({ configFile: false })], // i18n uses runes (index.svelte.ts)
		
		tsconfig: join(directory, 'tsconfig.json'), cacheDir: join(directory, 'vite'),
		server: { host: '127.0.0.1', port: 0 } });
	await server.listen();
	base = server.resolvedUrls!.local[0];
});
test.afterAll(async () => {
	await server?.close();
	rmSync(directory, { recursive: true, force: true });
});

for (const codec of ['eac3', 'ac3', 'aac']) {
	test(`extracts selected ${codec} audio as audible mono Opus`, async ({ page }) => {
		const source = join(directory, `${codec}.mkv`);
		execFileSync('ffmpeg', ['-v', 'error',
			'-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=2',
			'-f', 'lavfi', '-i', 'sine=frequency=880:sample_rate=48000:duration=2',
			'-map', '0:a', '-map', '1:a', '-c:a:0', 'aac', '-c:a:1', codec, '-ac', '2',
			'-metadata:s:a:0', 'language=eng', '-metadata:s:a:1', 'language=jpn', source]);
		await page.route('**/audio-test', route => route.fulfill({ contentType: 'text/html', body: '<input type="file">' }));
		await page.goto(`${base}audio-test`);
		await page.locator('input').setInputFiles(source);
		const result = await page.evaluate(async () => {
			const modulePath = '/src/lib/extract/audio.ts';
			const { audioTracks, extractAudio } = await import(/* @vite-ignore */ modulePath);
			const file = document.querySelector('input')!.files![0];
			const tracks = await audioTracks(file);
			const japanese = tracks.find((t: { language: string }) => ['ja', 'jpn'].includes(t.language));
			const blob = await extractAudio(file, japanese.number);
			return { type: blob.type, bytes: [...new Uint8Array(await blob.arrayBuffer())] };
		});
		expect(result.type).toBe('audio/ogg');
		const output = join(directory, `${codec}.ogg`);
		writeFileSync(output, Buffer.from(result.bytes));
		const probe = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', output], { encoding: 'utf8' }));
		expect(probe.streams).toHaveLength(1);
		expect(probe.streams[0].codec_name).toBe('opus');
		expect(probe.streams[0].channels).toBe(1);
		expect(Number(probe.format.duration)).toBeGreaterThan(1.9);
		expect(Number(probe.format.duration)).toBeLessThan(2.2);
		// Decode the output independently; silence or the unselected 440 Hz track must fail.
		const pcm = execFileSync('ffmpeg', ['-v', 'error', '-i', output, '-ss', '0.5', '-t', '1', '-ar', '16000', '-f', 'f32le', '-']);
		let energy = 0, crossings = 0, previous = 0;
		for (let i = 0; i < pcm.length; i += 4) {
			const sample = pcm.readFloatLE(i);
			energy += sample * sample;
			if (previous < 0 && sample >= 0) crossings++;
			previous = sample;
		}
		expect(Math.sqrt(energy / (pcm.length / 4))).toBeGreaterThan(0.01);
		expect(crossings).toBeGreaterThan(850);
		expect(crossings).toBeLessThan(910);
	});
}
