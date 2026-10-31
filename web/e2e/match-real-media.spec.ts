import { test, expect } from '@playwright/test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createServer, type ViteDevServer } from 'vite';
import { svelte } from '@sveltejs/vite-plugin-svelte';

// What the matcher makes of a pair of real tracks, with the numbers docs/library-validation.md records. Nothing leaves
// the machine. A in the anchor's place, B compared with it, on A's windows, as compatibility.assess does:
//
// From web/, with absolute paths (a run's working directory is web/). LEARNSUBS_TEST_BROWSER=chrome is Chrome rather than
// the bundled Chromium, which decodes fewer codecs; a codec the browser can't decode throws, and the run fails with that,
// which says nothing about the pair. MATCH_EXPECT states what the pair should come to, and fails the run if it doesn't.
//
//   # Two tracks of a dual-audio film, or original against commentary: must not match.
//   E2E_SLOW=1 LEARNSUBS_TEST_BROWSER=chrome MATCH_A=/abs/film.mkv MATCH_TRACK_A=1 MATCH_B=/abs/film.mkv MATCH_TRACK_B=2 \
//     MATCH_EXPECT=incompatible,unverified npx playwright test e2e/match-real-media.spec.ts --reporter=line
//   # A true re-encode, as the control: must match.
//   E2E_SLOW=1 LEARNSUBS_TEST_BROWSER=chrome MATCH_A=/abs/film.mkv MATCH_TRACK_A=1 MATCH_B=/abs/reencode.mkv MATCH_TRACK_B=1 \
//     MATCH_EXPECT=compatible npx playwright test e2e/match-real-media.spec.ts --reporter=line
//
// A track is its number in the player's audio list. The fingerprint ignores language, so both tracks are treated as
// one language: two dubs of a dual-audio film stand in for two dubs in the same language.
const { E2E_SLOW, MATCH_A, MATCH_B, MATCH_TRACK_A, MATCH_TRACK_B, MATCH_EXPECT, LEARNSUBS_TEST_BROWSER } = process.env;
const ONE_LANGUAGE = 'ja';

test.skip(!(E2E_SLOW && MATCH_A && MATCH_B && MATCH_TRACK_A && MATCH_TRACK_B), 'needs E2E_SLOW=1 and MATCH_A, MATCH_B, MATCH_TRACK_A, MATCH_TRACK_B');
test.use({ channel: LEARNSUBS_TEST_BROWSER });
test.setTimeout(10 * 60_000);

let directory: string, base: string, server: ViteDevServer;
test.beforeAll(async () => {
	directory = mkdtempSync(join(tmpdir(), 'learnsubs-match-'));
	writeFileSync(join(directory, 'tsconfig.json'), '{}');
	server = await createServer({ configFile: false, root: resolve('.'), plugins: [svelte({ configFile: false })],
		tsconfig: join(directory, 'tsconfig.json'), cacheDir: join(directory, 'vite'), server: { host: '127.0.0.1', port: 0 } });
	await server.listen(); base = server.resolvedUrls!.local[0];
});
test.afterAll(async () => { await server?.close(); rmSync(directory, { recursive: true, force: true }); });

test('measures the pair', async ({ page }) => {
	const uploads: string[] = [];
	page.on('request', request => { if (!['GET', 'HEAD'].includes(request.method())) uploads.push(request.url()); });
	await page.route('**/match-test', route => route.fulfill({ contentType: 'text/html', body: '<input id="a" type="file"><input id="b" type="file">' }));
	await page.goto(`${base}match-test`);
	await page.locator('#a').setInputFiles(MATCH_A!);
	await page.locator('#b').setInputFiles(MATCH_B!);
	const measured = await page.evaluate(async ({ trackA, trackB, language }) => {
		const compatibility = '/src/lib/media/compatibility.ts', probe = '/src/lib/media/probe.ts', fingerprint = '/src/lib/media/fingerprint-audio.ts';
		const { assessCompatibility, bestLag, referenceWindows } = await import(/* @vite-ignore */ compatibility);
		const { probeMedia } = await import(/* @vite-ignore */ probe);
		const { fingerprintAudio } = await import(/* @vite-ignore */ fingerprint);
		const file = (id: string) => (document.querySelector(`#${id}`) as HTMLInputElement).files![0];
		const a = await probeMedia(file('a'), trackA), b = await probeMedia(file('b'), trackB);
		const windows = referenceWindows(a);
		const ref = await fingerprintAudio(file('a'), a, windows), candidate = await fingerprintAudio(file('b'), b, windows);
		const one = (p: typeof a) => ({ ...p, audio: { ...p.audio, language } });
		return { tags: [a.audio.language, b.audio.language], a, b, verdict: assessCompatibility(one(a), one(b), ref, candidate),
			windows: ref.windows.map((r: { start: number; duration: number; hashes: number[] }, i: number) => {
				const c = candidate.windows[i], lag = c && bestLag(r.hashes, c.hashes);
				return { start: r.start, duration: r.duration, hashes: [r.hashes.length, c?.hashes.length], distinct: [new Set(r.hashes).size, c && new Set(c.hashes).size],
					bestScore: lag?.score ?? null, bestLag: lag?.offset ?? null, tied: lag?.tied ?? null };
			}) };
	}, { trackA: Number(MATCH_TRACK_A), trackB: Number(MATCH_TRACK_B), language: ONE_LANGUAGE });
	console.log(`status: ${measured.verdict.status}\nreason: ${measured.verdict.reason}\nsubtitle offset: ${measured.verdict.subtitleOffsetSeconds ?? 'none'}\ntags: ${measured.tags.join(', ')}`);
	console.log(`A: ${JSON.stringify(measured.a)}\nB: ${JSON.stringify(measured.b)}`);
	for (const w of measured.windows)
		console.log(`window ${w.start.toFixed(1)} s, ${w.duration.toFixed(1)} s: best score ${w.bestScore?.toFixed(3) ?? 'none'}, best lag ${w.bestLag ?? 'none'}, tied ${w.tied ?? 'none'}, hashes ${w.hashes.join('/')}, distinct ${w.distinct.join('/')}`);
	expect(uploads).toEqual([]);
	if (MATCH_EXPECT) expect(MATCH_EXPECT.split(',')).toContain(measured.verdict.status);
});
