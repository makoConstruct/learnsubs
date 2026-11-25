import { test, expect, type Page, type TestInfo } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// The Get page's defaults for a Cantonese film's tracks (docs/source-selection.md: an audio track's title, a Chinese
// subtitle track's text), on files made with ffmpeg and dropped on /get of a running site (PLAYWRIGHT_TEST_BASE_URL,
// with its Convex backend). Nothing presses Make. CANTONESE_FILM names a real copy of The Last Dance for the last test;
// CANTONESE_TRACKS_SHOTS a folder for a screenshot of film A's form.
const base = () => { if (!process.env.PLAYWRIGHT_TEST_BASE_URL) throw new Error('Set PLAYWRIGHT_TEST_BASE_URL'); return process.env.PLAYWRIGHT_TEST_BASE_URL; };

// "I don't know what you want, but now isn't the time", in written Chinese, simplified and traditional.
const SIMPLIFIED = '我不知道你想要什么，但现在不是时候。', TRADITIONAL = '我不知道你想要什麼，但現在不是時候。';
// "I don't know what you want, but now isn't the time; they're all here", in written Cantonese, traditional and
// simplified (its markers 唔 "not", 佢哋 "they", 喺 "at"; 係 "to be" written 系 in simplified).
const CANTONESE = '我唔知你想點，但係而家唔係時候，佢哋都喺度。', CANTONESE_SIMPLIFIED = '我唔知你想点，但系而家唔系时候，佢哋都喺度。';
const ENGLISH = 'I don\'t know what you want, but now isn\'t the time.';

type Track = { language: string; title?: string };
/** A 4 s Matroska file with these audio tracks (sine tones, AAC) and SRT tracks of 30 cues of one line, 0.1 s apart,
 * every one of them default, as The Last Dance's are (they carry no FlagDefault): ffmpeg would mark only the first. */
function film(info: TestInfo, name: string, audio: Track[], subs: (Track & { line: string })[]): string {
	const dir = info.outputPath(), path = join(dir, `${name}.mkv`);
	mkdirSync(dir, { recursive: true });
	const time = (ms: number) => `00:00:0${Math.floor(ms / 1000)},${String(ms % 1000).padStart(3, '0')}`;
	const srts = subs.map((s, i) => {
		const srt = join(dir, `${name}-${i}.srt`);
		writeFileSync(srt, Array.from({ length: 30 }, (_, n) => `${n + 1}\n${time(n * 100)} --> ${time(n * 100 + 90)}\n${s.line}\n`).join('\n'));
		return srt;
	});
	const metadata = (kind: 'a' | 's', tracks: Track[]) => tracks.flatMap((t, i) => [
		`-metadata:s:${kind}:${i}`, `language=${t.language}`, ...(t.title ? [`-metadata:s:${kind}:${i}`, `title=${t.title}`] : [])]);
	execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=s=160x90:r=24:d=4',
		...audio.flatMap((_, i) => ['-f', 'lavfi', '-i', `sine=frequency=${440 + 220 * i}:sample_rate=48000:duration=4`]),
		...srts.flatMap((srt) => ['-i', srt]),
		'-map', '0:v', ...audio.flatMap((_, i) => ['-map', `${i + 1}:a`]), ...srts.flatMap((_, i) => ['-map', `${audio.length + 1 + i}:s`]),
		'-c:v', 'libx264', '-preset', 'veryfast', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-c:s', 'srt', '-disposition:s', 'default',
		...metadata('a', audio), ...metadata('s', subs), path]);
	return path;
}

/** The learner each page's init script sets (drop): one script a page, so a later drop can't depend on the order scripts
 * run in. */
const learners = new WeakMap<Page, string | null>();
/** /get in English for a viewer learning nothing in particular (or `learning`), with `path` dropped on it, once its form
 * shows (or the element `shown`, '#found-lang' for a file the archive knows). A page keeps the learner of its first
 * drop: another learner needs a fresh page. */
async function drop(page: Page, path: string, timeout = 30_000, learning: string | null = null, shown = '#lang') {
	if (!learners.has(page)) {
		learners.set(page, learning);
		await page.addInitScript((learning) => {
			localStorage.setItem('native-language', 'en');
			if (learning) localStorage.setItem('learning-language', learning); else localStorage.removeItem('learning-language');
		}, learning);
	} else if (learners.get(page) !== learning) throw new Error(`this page's learner is ${learners.get(page)}: drop ${learning} on a fresh page`);
	await page.goto(`${base()}/get`);
	await page.locator('input[type=file]').first().setInputFiles(path);
	await expect(page.locator(shown)).toBeVisible({ timeout });
}
/** Makes the archive know the file dropped on `page` as `rows` (entries:byFile, each { entry, audioTrack, compatible })
 * and each entry as having no versions yet (entries:layers), in the page's Convex client, as fake-entry.ts fakes an
 * entry's queries; the rest of the site talks to the backend. */
async function knownFile(page: Page, rows: object[]) {
	await page.route('**/node_modules/.vite/deps/convex-svelte.js*', async (route) => {
		const response = await route.fetch();
		await route.fulfill({ response, body: `${await response.text()}
{
	const named = (ref) => ref[Symbol.for('functionName')], client = ConvexClient.prototype, { onUpdate } = client;
	const subscribed = ${JSON.stringify({ 'entries:byFile': rows, 'entries:layers': { sources: [] } })};
	client.onUpdate = function (ref, args, update, error) {
		const name = named(ref);
		if (!(name in subscribed)) return onUpdate.call(this, ref, args, update, error);
		// useQuery reads the result from here, and the update only tells it to look.
		const base = this.client, { localQueryResult } = base;
		base.localQueryResult = (asked, ...rest) => asked in subscribed ? subscribed[asked] : localQueryResult.call(base, asked, ...rest);
		queueMicrotask(() => update(subscribed[name]));
		const off = () => {};
		return Object.assign(off, { unsubscribe: off, getCurrentValue: () => undefined });
	};
}` });
	});
}
/** Once the file's subtitle tracks are read: each track's option then counts its lines. */
const textsRead = (page: Page, timeout = 30_000) => expect(page.locator('#subs-src option[value^="t"]').first()).toContainText(/lines/, { timeout });
const selected = (page: Page, id: string) => page.locator(`#${id}`).evaluate((s: HTMLSelectElement) => s.selectedOptions[0]?.textContent ?? '');
const trackValue = (page: Page, id: string, text: string) => page.locator(`#${id} option`, { hasText: text }).getAttribute('value');

/** What film A and the real film both show: Cantonese, on the track titled 粤语 "Cantonese"; no spoken subtitles (both
 * tracks are written Chinese, not Cantonese); the traditional written-Chinese track, 繁体, as the translation. */
async function lastDanceDefaults(page: Page) {
	await expect(page.locator('#lang')).toHaveValue('yue');
	const audio = await page.locator('#audio option').allTextContents();
	expect(audio).toHaveLength(2);
	// Told apart by their titles, 粤语 "Cantonese" and 国语 "Mandarin", which the labels name and so leave out.
	expect(audio[0]).toMatch(/^#\d+ · Cantonese · \d+ ch$/);
	expect(audio[1]).toMatch(/^#\d+ · Mandarin · \d+ ch$/);
	await expect(page.locator('#audio')).toHaveValue((await page.locator('#audio option').first().getAttribute('value'))!);
	await expect(page.locator('#subs-src')).toHaveValue('none');
	expect(await selected(page, 'subs-tr')).toContain('繁体'); // "traditional"
	await expect(page.locator('#tr-language')).toHaveValue('zh');
}

test.describe('a Cantonese film\'s tracks on the Get page', () => {
	test.setTimeout(60_000);

	test('A, The Last Dance\'s shape: titled audio tracks tell Cantonese from Mandarin, and the traditional track translates', async ({ page }, info) => {
		const path = film(info, 'last-dance-shape', [{ language: 'chi', title: '粤语' }, { language: 'chi', title: '国语' }],
			[{ language: 'chi', title: '简体', line: SIMPLIFIED }, { language: 'chi', title: '繁体', line: TRADITIONAL }]);
		await drop(page, path);
		await textsRead(page);
		await lastDanceDefaults(page);
		if (process.env.CANTONESE_TRACKS_SHOTS) await page.locator('form.form').screenshot({ path: join(process.env.CANTONESE_TRACKS_SHOTS, 'film-a-form.png') });
		// The Mandarin track says Chinese is spoken; choosing Cantonese goes back to the Cantonese track.
		await page.locator('#audio').selectOption((await page.locator('#audio option').nth(1).getAttribute('value'))!);
		await expect(page.locator('#lang')).toHaveValue('zh');
		await page.locator('#lang').selectOption('yue');
		await expect(page.locator('#audio')).toHaveValue((await page.locator('#audio option').first().getAttribute('value'))!);
	});

	test('A: the default translation chosen as the spoken line gives way to the next, and comes back; one chosen by hand stays', async ({ page }, info) => {
		const path = film(info, 'last-dance-shape', [{ language: 'chi', title: '粤语' }, { language: 'chi', title: '国语' }],
			[{ language: 'chi', title: '简体', line: SIMPLIFIED }, { language: 'chi', title: '繁体', line: TRADITIONAL }]);
		await drop(page, path);
		await textsRead(page);
		await page.locator('#subs-src').selectOption((await trackValue(page, 'subs-src', '繁体'))!);
		expect(await selected(page, 'subs-src')).toContain('繁体');
		expect(await selected(page, 'subs-tr')).toContain('简体'); // the other written-Chinese track, "simplified"
		await expect(page.locator('#tr-language')).toHaveValue('zh');
		// The spoken line moved again: the default translation is chosen again, the traditional track once more.
		await page.locator('#subs-src').selectOption('none');
		expect(await selected(page, 'subs-tr')).toContain('繁体');

		await drop(page, path);
		await textsRead(page);
		await page.locator('#subs-tr').selectOption((await trackValue(page, 'subs-tr', '简体'))!);
		await page.locator('#subs-src').selectOption((await trackValue(page, 'subs-src', '简体'))!);
		expect(await selected(page, 'subs-src')).toContain('简体');
		expect(await selected(page, 'subs-tr')).toContain('简体');
	});

	test('B: written Cantonese tagged Chinese is the spoken line once its text is read', async ({ page }, info) => {
		const path = film(info, 'written-cantonese', [{ language: 'chi', title: 'Cantonese' }], [{ language: 'chi', line: CANTONESE }]);
		await drop(page, path);
		await expect(page.locator('#lang')).toHaveValue('yue');
		const value = (await page.locator('#subs-src option[value^="t"]').first().getAttribute('value'))!;
		await expect.poll(() => page.locator('#subs-src').inputValue()).toBe(value);
		await expect(page.locator('#subs-tr')).toHaveValue('none'); // it is no longer the written-Chinese translation
		// Chosen as the translation by hand, its language is the spoken one, which the list of translation languages
		// leaves out, as for an English track of an English film (below): nothing is selected there.
		await page.locator('#subs-tr').selectOption(value);
		await expect(page.locator('#tr-language')).toHaveValue('');
	});

	test('C: written Cantonese in simplified characters is not the spoken line', async ({ page }, info) => {
		const path = film(info, 'simplified-cantonese', [{ language: 'chi', title: 'Cantonese' }], [{ language: 'chi', line: CANTONESE_SIMPLIFIED }]);
		await drop(page, path);
		await expect(page.locator('#lang')).toHaveValue('yue');
		await textsRead(page);
		await expect(page.locator('#subs-src')).toHaveValue('none');
		await expect(page.locator('#subs-tr')).toHaveValue('none'); // Cantonese, so not a translation of it either
	});

	test('D: audio that says only Chinese is Cantonese for a learner of Cantonese and Mandarin for anyone else, and the form says the audio doesn\'t tell', async ({ page }, info) => {
		const path = film(info, 'only-chinese', [{ language: 'chi' }], [{ language: 'eng', line: ENGLISH }]);
		const caution = page.getByText('The audio doesn\'t say which language is spoken. Choose it.');
		await drop(page, path, 30_000, 'yue');
		await expect(page.locator('#lang')).toHaveValue('yue');
		await expect(caution).toBeVisible();
		expect(await page.locator('#audio option').allTextContents()).toEqual([expect.stringMatching(/^#\d+ · Chinese · \d+ ch$/)]); // all it says
		// Mandarin and Cantonese head the list, above its separator.
		const first = await page.locator('#lang').evaluate((s: HTMLSelectElement) => {
			const hr = s.querySelector('hr');
			return hr ? [...s.options].filter((o) => o.compareDocumentPosition(hr) & Node.DOCUMENT_POSITION_FOLLOWING).map((o) => o.value) : [];
		});
		expect(first.sort()).toEqual(['yue', 'zh']);
		// Choosing from the list removes the caution, and the track, which fits either, stays.
		const track = await page.locator('#audio').inputValue();
		await page.locator('#lang').selectOption('zh');
		await expect(caution).toBeHidden();
		await expect(page.locator('#audio')).toHaveValue(track);
		// Mandarin by the names the owner asked for: long where it is chosen, short in the subtitles row's label.
		await expect(page.locator('#lang option[value="zh"]')).toHaveText('Chinese (Mandarin)');
		await expect(page.locator('label[for="subs-src"]')).toHaveText('Mandarin subtitles');
		await page.locator('#lang').selectOption('yue');
		await expect(page.locator('#audio')).toHaveValue(track);
		await expect(page.locator('#lang')).toHaveValue('yue');

		// Anyone else gets Mandarin, as before, with the same caution (a fresh page: this one's learner is Cantonese).
		const other = await page.context().newPage();
		await drop(other, path);
		await expect(other.locator('#lang')).toHaveValue('zh');
		await expect(other.getByText('The audio doesn\'t say which language is spoken. Choose it.')).toBeVisible();
	});

	test('D2: beside a track titled Mandarin, a learner of Cantonese gets the untitled Chinese track, and choosing Mandarin takes the titled one', async ({ page }, info) => {
		const path = film(info, 'mandarin-and-only-chinese', [{ language: 'chi', title: '国语' }, { language: 'chi' }], [{ language: 'eng', line: ENGLISH }]); // 国语 "Mandarin"
		await drop(page, path, 30_000, 'yue');
		const values = await page.locator('#audio option').evaluateAll((options) => options.map((o) => (o as HTMLOptionElement).value));
		expect(values).toHaveLength(2);
		await expect(page.locator('#lang')).toHaveValue('yue');
		await expect(page.locator('#audio')).toHaveValue(values[1]); // the untitled track, more likely Cantonese
		await expect(page.getByText('The audio doesn\'t say which language is spoken. Choose it.')).toBeVisible();
		await page.locator('#lang').selectOption('zh');
		await expect(page.locator('#audio')).toHaveValue(values[0]); // the track titled 国语 "Mandarin"
		await page.locator('#lang').selectOption('yue');
		await expect(page.locator('#audio')).toHaveValue(values[1]); // back to the one that says only Chinese
	});

	test('D3: a file the archive knows as Mandarin on its track that says only Chinese shows Mandarin beside that entry, for a learner of Cantonese too', async ({ page }, info) => {
		const path = film(info, 'known-only-chinese', [{ language: 'chi' }], [{ language: 'eng', line: ENGLISH }]);
		// Known on its one audio track, number 1, as the Get page numbers audio tracks.
		await knownFile(page, [{ entry: { _id: 'entry-1', no: 1, title: 'Fixture', lang: 'zh', words: 100, minutes: 1 }, audioTrack: 1, compatible: false }]);
		await drop(page, path, 30_000, 'yue', '#found-lang');
		await expect(page.locator('#found-audio')).toHaveValue('1');
		await expect(page.getByRole('link', { name: /Fixture/ })).toHaveAttribute('href', '/entry/1');
		await expect(page.locator('#found-lang')).toHaveValue('zh'); // the entry's, not the learner's guess
	});

	test('D4: choosing a track that says only Chinese, known as Mandarin, shows Mandarin beside that entry', async ({ page }, info) => {
		const path = film(info, 'known-two-chinese', [{ language: 'chi', title: '粤语' }, { language: 'chi' }], [{ language: 'eng', line: ENGLISH }]); // 粤语 "Cantonese"
		const entry = (no: number, lang: string) => ({ _id: `entry-${no}`, no, title: `Fixture ${no}`, lang, words: 100, minutes: 1 });
		await knownFile(page, [{ entry: entry(1, 'yue'), audioTrack: 1, compatible: false }, { entry: entry(2, 'zh'), audioTrack: 2, compatible: false }]);
		await drop(page, path, 30_000, 'yue', '#found-lang');
		await expect(page.locator('#found-audio')).toHaveValue('1');
		await expect(page.locator('#found-lang')).toHaveValue('yue');
		await page.locator('#found-audio').selectOption('2');
		await expect(page.getByRole('link', { name: /Fixture 2/ })).toHaveAttribute('href', '/entry/2');
		await expect(page.locator('#found-lang')).toHaveValue('zh'); // the family's, though the track fits Cantonese too
	});

	test('an English film is as before: its one titled track shows no title, and its own track as translation selects no language', async ({ page }, info) => {
		const path = film(info, 'english', [{ language: 'eng', title: 'English' }], [{ language: 'eng', line: ENGLISH }]);
		await drop(page, path);
		await textsRead(page);
		await expect(page.locator('#lang')).toHaveValue('en');
		expect(await page.locator('#audio option').allTextContents()).toEqual([expect.stringMatching(/^#\d+ · English · \d+ ch$/)]); // no title
		const value = (await page.locator('#subs-src option[value^="t"]').first().getAttribute('value'))!;
		await expect(page.locator('#subs-src')).toHaveValue(value);
		await page.locator('#subs-tr').selectOption(value);
		await expect(page.locator('#tr-language')).toHaveValue('');
	});

	test('the real film: The Last Dance', async ({ page }) => {
		const path = process.env.CANTONESE_FILM;
		test.skip(!path || !existsSync(path), 'CANTONESE_FILM names no file');
		test.setTimeout(180_000);
		await drop(page, path!, 120_000);
		await textsRead(page, 150_000);
		await lastDanceDefaults(page);
		mkdirSync('test-results/cantonese-tracks', { recursive: true });
		await page.locator('form.form').screenshot({ path: 'test-results/cantonese-tracks/last-dance-form.png' });
	});
});
