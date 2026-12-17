import { test, expect, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { assembleTimings, type Layers } from '../src/lib/learnsub/layers';
import { englishUi } from './english-ui';
import { fakeEntry } from './fake-entry';

// The Taiwan gloss (layers-taiwan.json: a Chinese film with a mainland Chinese gloss, a Taiwan one and a Serbian one):
// which a viewer opens on, and how one is asked for. Run against a development server with PLAYWRIGHT_TEST_BASE_URL
// set; TAIWAN_GLOSS_SHOTS names a folder for screenshots.
let directory: string, film: string;
const fixture = JSON.parse(readFileSync(new URL('../src/lib/render/fixtures/layers-taiwan.json', import.meta.url), 'utf8'));
/** The fixture's learnsub, with only the translations `keep` keeps. */
const timings = (keep: (x: { language: string; region?: string }) => boolean = () => true) =>
	assembleTimings({ lang: 'zh', source: structuredClone(fixture.layers.source), translations: structuredClone(fixture.layers.translations).filter(keep) } as Layers);
const mainlandOnly = () => timings((x) => x.language !== 'zh' || x.region === undefined);
const base = () => { if (!process.env.PLAYWRIGHT_TEST_BASE_URL) throw new Error('Set PLAYWRIGHT_TEST_BASE_URL'); return process.env.PLAYWRIGHT_TEST_BASE_URL; };
const shots = process.env.TAIWAN_GLOSS_SHOTS;

test.beforeAll(() => {
	directory = mkdtempSync(join(tmpdir(), 'learnsubs-taiwan-gloss-'));
	film = join(directory, 'test.mp4');
	execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'color=c=0x182330:s=640x360:r=30', '-t', '6', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', film]);
	if (shots) mkdirSync(shots, { recursive: true });
});
test.afterAll(() => rmSync(directory, { recursive: true, force: true }));
test.beforeEach(async ({ page }) => englishUi(page));

/** Opens `learnsub` at `path` (/watch?entry=1 and its parameters), paused at 1.5 s in the study look. */
async function open(page: Page, learnsub: object, path = '/watch?entry=1', width = 1280) {
	const errors: string[] = [];
	page.on('pageerror', (e) => errors.push(e.message));
	// A gloss is free for this viewer, so the button adds it.
	await fakeEntry(page, film, learnsub, { lang: 'zh', minutes: 1, offer: { kind: 'anon', left: 3 } });
	await page.setViewportSize({ width, height: 900 });
	await page.goto(`${base()}${path}`);
	await page.locator('input[type=file][accept^="video/"]').setInputFiles(film);
	await expect.poll(() => page.locator('video').evaluate((v: HTMLVideoElement) => v.readyState)).toBeGreaterThanOrEqual(2);
	await page.locator('video').evaluate((v: HTMLVideoElement) => { v.pause(); v.currentTime = 1.5; });
	return errors;
}
/** The player's translation chooser (three translations: a select). */
const chooser = (page: Page) => page.getByRole('combobox', { name: /^(Lower translation|Translation)$/ });
/** Intl's name for `tag` in the site's language (the page's lang), as the site names a translation. */
const intlName = (page: Page, tag: string) => page.evaluate((tag) => new Intl.DisplayNames([document.documentElement.lang], { type: 'language' }).of(tag)!, tag);
/** The lang of the lower translation's words, as drawn over the spoken ones. */
const glossLang = (page: Page) => page.locator('.subs-layer .gl').first().getAttribute('lang');
const added = (page: Page) => page.evaluate(() => (window as unknown as { fakeEntryAdded?: Record<string, unknown>[] }).fakeEntryAdded ?? []);

test.describe('a browser that names Taiwan', () => {
	test.use({ locale: 'zh-TW' });
	test('opens the film on the Taiwan gloss', async ({ page }) => {
		const errors = await open(page, timings());
		const name = await intlName(page, 'zh-TW');
		expect(name).not.toBe(await intlName(page, 'zh'));
		await expect(chooser(page).locator('option:checked')).toHaveText(`${name} gloss`);
		await expect.poll(() => glossLang(page)).toBe('zh-Hant');
		expect(errors).toEqual([]);
	});
});

test.describe('a browser that names the mainland', () => {
	test.use({ locale: 'zh-CN' });
	test('opens the film on the mainland gloss', async ({ page }) => {
		const errors = await open(page, timings());
		await expect(chooser(page).locator('option:checked')).toHaveText(`${await intlName(page, 'zh')} gloss`);
		await expect.poll(() => glossLang(page)).toBe('zh-Hans');
		expect(errors).toEqual([]);
	});
});

// A Chinese reader of either region whose film has only the Taiwan gloss has a translation in their language: no gloss
// is offered unasked, and the mainland one is in the list.
for (const locale of ['zh-TW', 'zh-CN']) {
	test.describe(`a ${locale} browser on a film with only the Taiwan gloss`, () => {
		test.use({ locale });
		test('is offered no gloss unasked, and finds the mainland one in the list', async ({ page }) => {
			const errors = await open(page, timings((x) => x.language !== 'zh' || x.region === 'TW'));
			const other = page.getByRole('button', { name: 'Add a gloss in another language' });
			await expect(other).toBeVisible();
			await expect(page.getByText('translation yet')).toHaveCount(0);
			await expect(page.getByRole('combobox', { name: 'Translated into' })).toHaveCount(0);
			await other.click();
			const language = page.getByRole('combobox', { name: 'Translated into' });
			await expect(language.locator('option[value="zh-TW"]')).toHaveCount(0);
			await language.selectOption('zh');
			await expect(page.getByRole('button', { name: `Add a gloss in ${await intlName(page, 'zh')}`, exact: true })).toBeVisible();
			expect(errors).toEqual([]);
		});
	});
}

/** The fixture's translations, as a film in another language (Japanese): there the player's script switch is the
 * reader's (HanScript.svelte `sets`), so pressing it changes the region whose words they read (readerRegion). */
const japanese = (keep: (x: { language: string; region?: string }) => boolean = () => true) => {
	const source = { ...structuredClone(fixture.layers.source), lang: 'ja' };
	delete source.script; delete source.scripts;
	return assembleTimings({ lang: 'ja', source, translations: structuredClone(fixture.layers.translations).filter(keep) } as Layers);
};
const noChinese = () => timings((x) => x.language !== 'zh');
/** The two ways to be a Taiwan reader: a browser that names Taiwan and has chosen nothing, or one that chose Taiwan's
 * wording on the profile page (native-language.svelte.ts: the language, its script and the region kept). */
const taiwanReaders = [
	{ name: 'a zh-TW browser that chose nothing', locale: 'zh-TW', kept: {} },
	{ name: 'an en-US browser that chose Taiwan\'s wording', locale: 'en-US', kept: { 'native-language': 'zh', chineseScript: 'Hant', 'native-region': 'TW' } },
];
const keep = (page: Page, kept: Record<string, string>) => page.addInitScript((kept) => { for (const [k, v] of Object.entries(kept)) localStorage.setItem(k, v); }, kept);
/** The script switch (HanScript.svelte), named by Intl in the site's language, which for these readers is Chinese. */
const traditional = (page: Page) => page.locator('.player-bar input[type=checkbox][data-state]');

for (const reader of taiwanReaders) {
	test.describe(`as ${reader.name}`, () => {
		test.use({ locale: reader.locale });

		// A film spoken in Chinese is offered no gloss in Chinese unasked, though it has none: only from the list.
		test('a Chinese film with nothing in Chinese is offered no gloss unasked, and the Taiwan one first in the list', async ({ page }) => {
			await keep(page, reader.kept);
			const errors = await open(page, noChinese());
			await expect(page.getByText('translation yet')).toHaveCount(0);
			await page.getByRole('button', { name: 'Add a gloss in another language' }).click();
			const name = await intlName(page, 'zh-TW');
			await expect(page.getByRole('combobox', { name: 'Translated into' })).toHaveValue('');
			await page.getByRole('combobox', { name: 'Translated into' }).selectOption('zh-TW');
			await page.getByRole('button', { name: `Add a gloss in ${name}`, exact: true }).click();
			await page.getByRole('button', { name: 'Yes, gloss it anyway' }).click(); // Chinese into Chinese is asked about
			await expect.poll(() => added(page).then((a) => a.length)).toBe(1);
			expect((await added(page))[0]).toMatchObject({ target: 'zh', targetRegion: 'TW' });
			expect(errors).toEqual([]);
		});

		// The archive's "can add" links carry the bare language (gloss=zh): for a Taiwan reader that is the Taiwan gloss,
		// until they pick the language's own from the list.
		test('a film with nothing in Chinese, reached with gloss=zh, is offered the Taiwan gloss and asks for it with its region', async ({ page }) => {
			await keep(page, reader.kept);
			const errors = await open(page, noChinese(), '/watch?entry=1&gloss=zh');
			const taiwan = await intlName(page, 'zh-TW');
			const language = page.getByRole('combobox', { name: 'Translated into' });
			await expect(language).toHaveValue('zh-TW');
			await expect(language.locator('option:checked')).toHaveText(taiwan);
			await page.getByRole('button', { name: `Add a gloss in ${taiwan}`, exact: true }).click();
			await page.getByRole('button', { name: 'Yes, gloss it anyway' }).click();
			await expect.poll(() => added(page).then((a) => a.length)).toBe(1);
			expect((await added(page))[0]).toMatchObject({ target: 'zh', targetRegion: 'TW' });
			expect(errors).toEqual([]);
		});

		test('reached with gloss=zh, the mainland gloss picked from the list is asked for without a region', async ({ page }) => {
			await keep(page, reader.kept);
			const errors = await open(page, noChinese(), '/watch?entry=1&gloss=zh');
			const language = page.getByRole('combobox', { name: 'Translated into' });
			await expect(language).toHaveValue('zh-TW');
			await language.selectOption('zh');
			await expect(language).toHaveValue('zh');
			await page.getByRole('button', { name: `Add a gloss in ${await intlName(page, 'zh')}`, exact: true }).click();
			await page.getByRole('button', { name: 'Yes, gloss it anyway' }).click();
			await expect.poll(() => added(page).then((a) => a.length)).toBe(1);
			const [call] = await added(page);
			expect(call).toMatchObject({ target: 'zh' });
			expect(call).not.toHaveProperty('targetRegion');
			expect(errors).toEqual([]);
		});

		test('the script switch on a film with both Chinese glosses shows the one in the script chosen, and the kept preference stands', async ({ page }) => {
			const preference = JSON.stringify({ both: false, alone: 'gloss', lower: 'subtitles' });
			await keep(page, { ...reader.kept, 'translation-preference': preference });
			const errors = await open(page, japanese());
			const [taiwan, mainland] = [await intlName(page, 'zh-TW'), await intlName(page, 'zh')];
			await expect(chooser(page).locator('option:checked')).toHaveText(`${taiwan} gloss`);
			await expect.poll(() => glossLang(page)).toBe('zh-Hant');
			await traditional(page).uncheck();
			await expect(chooser(page).locator('option:checked')).toHaveText(`${mainland} gloss`);
			await expect.poll(() => glossLang(page)).toBe('zh-Hans');
			await traditional(page).check();
			await expect(chooser(page).locator('option:checked')).toHaveText(`${taiwan} gloss`);
			await expect.poll(() => glossLang(page)).toBe('zh-Hant');
			expect(await page.evaluate(() => localStorage.getItem('translation-preference'))).toBe(preference);
			expect(errors).toEqual([]);
		});

		test('the script switch on a film with one Chinese gloss changes its script alone: what the viewer chose stays, and nothing is opened again', async ({ page }) => {
			await keep(page, reader.kept);
			const layers: string[] = [];
			page.on('request', (r) => { if (r.url().includes('/fake-entry-layer/')) layers.push(r.url()); });
			const errors = await open(page, japanese((x) => x.language !== 'zh' || x.region === 'TW'));
			const upper = page.locator('.player-bar button[aria-pressed]');
			// Both translations still shown, each where it was: named in the site's language, which follows the script the
			// viewer reads (so the press renames them), and read anew for each look.
			const shown = async () => ({ pressed: await upper.getAttribute('aria-pressed'), upper: await upper.textContent(),
				lower: await page.locator('.player-bar').getByText(`${await intlName(page, 'sr')} gloss`, { exact: true }).count(), taiwan: `${await intlName(page, 'zh-TW')} gloss` });
			const asChosen = async () => { const x = await shown(); return x.pressed === 'true' && x.upper === x.taiwan && x.lower === 1; };
			// Chosen by hand for this viewing: Serbian below, the Taiwan gloss over it.
			await page.locator('.player-bar button.swap').click();
			await upper.click();
			await expect.poll(asChosen).toBe(true);
			const opened = layers.length;
			expect(opened).toBeGreaterThan(0);
			const top = page.locator('.subs-layer .ln[lang^="zh"]');
			await expect(top.first()).toHaveAttribute('lang', 'zh-Hant');
			await traditional(page).uncheck();
			// The Taiwan gloss, drawn in its simplified rendering; a translation chosen again would have come in the same update.
			await expect(top.first()).toHaveAttribute('lang', 'zh-Hans');
			await expect.poll(asChosen).toBe(true);
			expect(await page.locator('video').evaluate((v: HTMLVideoElement) => v.currentTime)).toBe(1.5);
			expect(layers.length).toBe(opened);
			expect(errors).toEqual([]);
		});
	});
}

test.describe('a zh-CN browser on a film with nothing in Chinese', () => {
	test.use({ locale: 'zh-CN' });
	test('is offered no gloss unasked in the film\'s own language', async ({ page }) => {
		const errors = await open(page, noChinese());
		await expect(page.getByRole('button', { name: 'Add a gloss in another language' })).toBeVisible();
		await expect(page.getByRole('combobox', { name: 'Translated into' })).toHaveCount(0);
		expect(errors).toEqual([]);
	});
	test('reached with gloss=zh, asks for the mainland gloss without a region', async ({ page }) => {
		const errors = await open(page, noChinese(), '/watch?entry=1&gloss=zh');
		await expect(page.getByRole('combobox', { name: 'Translated into' })).toHaveValue('zh');
		await page.getByRole('button', { name: `Add a gloss in ${await intlName(page, 'zh')}`, exact: true }).click();
		await page.getByRole('button', { name: 'Yes, gloss it anyway' }).click();
		await expect.poll(() => added(page).then((a) => a.length)).toBe(1);
		const [call] = await added(page);
		expect(call).toMatchObject({ target: 'zh' });
		expect(call).not.toHaveProperty('targetRegion');
		expect(errors).toEqual([]);
	});
});

test.describe('an English browser', () => {
	test.use({ locale: 'en-US' });

	test('sees both Chinese glosses, named apart, and opens on the mainland one', async ({ page }) => {
		const errors = await open(page, timings());
		await expect(chooser(page).locator('option')).toHaveText(['Chinese gloss', 'Chinese (Taiwan) gloss', 'Serbian gloss']);
		await expect(chooser(page).locator('option:checked')).toHaveText('Chinese gloss');
		await expect.poll(() => glossLang(page)).toBe('zh-Hans');
		expect(errors).toEqual([]);
	});

	test('is offered the Taiwan gloss beside a mainland one, and asks for it by language and region', async ({ page }) => {
		await open(page, mainlandOnly());
		const language = page.getByRole('combobox', { name: 'Translated into' });
		await expect(language).toHaveValue('en'); // the viewer's own language, which the film lacks, offered unasked
		await expect(language.locator('option[value="zh-TW"]')).toHaveText('Chinese (Taiwan)');
		await expect(language.locator('option[value="zh"]')).toHaveCount(0); // it has the mainland gloss
		await language.selectOption('zh-TW');
		await page.getByRole('button', { name: 'Add a gloss in Chinese (Taiwan)' }).click();
		// Chinese into Chinese is asked about, as for any gloss in the film's language.
		await expect(page.getByRole('heading', { name: 'Gloss Chinese into Chinese?' })).toBeVisible();
		expect(await added(page)).toEqual([]);
		await page.getByRole('button', { name: 'Yes, gloss it anyway' }).click();
		await expect.poll(() => added(page).then((a) => a.length)).toBe(1);
		expect((await added(page))[0]).toMatchObject({ sourceId: 'source-1', target: 'zh', targetRegion: 'TW', upTo: 0 });
	});

	test('the mainland gloss is asked for without a region', async ({ page }) => {
		await open(page, timings((x) => x.language !== 'zh' || x.region === 'TW'));
		const language = page.getByRole('combobox', { name: 'Translated into' });
		await expect(language.locator('option[value="zh-TW"]')).toHaveCount(0);
		await language.selectOption('zh');
		await page.getByRole('button', { name: 'Add a gloss in Chinese' }).click();
		await page.getByRole('button', { name: 'Yes, gloss it anyway' }).click();
		await expect.poll(() => added(page).then((a) => a.length)).toBe(1);
		const [call] = await added(page);
		expect(call).toMatchObject({ target: 'zh' });
		expect(call).not.toHaveProperty('targetRegion');
	});

	// As entry 58 (an English film whose one translation is a Chinese gloss): the fixture's lines, said to be English.
	test('an English film with only a Chinese gloss opens on its spoken line, and offers no English gloss unasked', async ({ page }) => {
		const english = assembleTimings({ lang: 'en', source: structuredClone(fixture.layers.source),
			translations: structuredClone(fixture.layers.translations).filter((x: { language: string; region?: string }) => x.language === 'zh' && !x.region) } as Layers);
		await fakeEntry(page, film, english, { lang: 'en', minutes: 1, offer: { kind: 'anon', left: 3 } });
		await page.goto(`${base()}/watch?entry=1`);
		await page.locator('input[type=file][accept^="video/"]').setInputFiles(film);
		await expect.poll(() => page.locator('video').evaluate((v: HTMLVideoElement) => v.readyState)).toBeGreaterThanOrEqual(2);
		await page.locator('video').evaluate((v: HTMLVideoElement) => { v.pause(); v.currentTime = 1.5; });
		const gloss = page.getByRole('checkbox', { name: 'Chinese gloss' });
		await expect(gloss).not.toBeChecked();
		await expect(page.getByRole('button', { name: 'Add a gloss in another language' })).toBeVisible();
		await expect(page.getByText('translation yet')).toHaveCount(0);
		// Paused, its words have no glosses under them either: the word-by-word gloss is off for this film.
		const pausedGloss = page.getByRole('checkbox', { name: 'Word-by-word gloss when paused' });
		await expect(pausedGloss).not.toBeChecked();
		await expect(page.locator('.subs-layer .gl')).toHaveCount(0);
		if (shots) await page.locator('.learn-player').screenshot({ path: join(shots, 'english-film.png') });
		if (shots) await page.locator('.player-bar').screenshot({ path: join(shots, 'english-film-chips.png') });
		await gloss.click(); // shown for this film, and the kept preferences stay as they were
		await expect(gloss).toBeChecked();
		await pausedGloss.click();
		await expect(page.locator('.subs-layer .gl').first()).toBeVisible();
		if (shots) await page.locator('.learn-player').screenshot({ path: join(shots, 'english-film-on.png') });
		expect(await page.evaluate(() => [localStorage.getItem('player-translation'), localStorage.getItem('player-paused-gloss')])).toEqual([null, null]);
	});

	test('the word-by-word gloss when paused can be turned off, and stays off', async ({ page }) => {
		await open(page, mainlandOnly());
		await expect(page.locator('.subs-layer .gl').first()).toBeVisible();
		await page.getByRole('checkbox', { name: 'Word-by-word gloss when paused' }).click();
		await expect(page.locator('.subs-layer .gl')).toHaveCount(0);
		await expect(page.locator('.subs-layer').first()).toContainText(/\S/); // the lines stay, as they were playing
		expect(await page.evaluate(() => localStorage.getItem('player-paused-gloss'))).toBe('0');
	});

	test('a Taiwan gloss carried in the link starts chosen, from the entry page too', async ({ page }) => {
		await fakeEntry(page, film, mainlandOnly(), { lang: 'zh', minutes: 1 });
		await page.goto(`${base()}/entry/1?gloss=zh-TW`);
		await page.locator('input[type=file][accept^="video/"]').first().setInputFiles(film);
		await expect.poll(() => page.evaluate(() => location.pathname + location.search)).toBe('/watch?entry=1&gloss=zh-TW');
		await expect(page.getByRole('combobox', { name: 'Translated into' })).toHaveValue('zh-TW');
		await expect(page.getByRole('button', { name: 'Add a gloss in Chinese (Taiwan)' })).toBeVisible();
	});

	test('a region that isn\'t one of the language\'s is not carried', async ({ page }) => {
		await open(page, mainlandOnly(), '/watch?entry=1&gloss=zh-HK');
		await expect(page.getByRole('combobox', { name: 'Translated into' })).toHaveValue('en');
		await expect(page.getByRole('button', { name: 'Add a gloss in English' })).toBeVisible();
	});

	test.describe('screenshots', () => {
		test.use({ deviceScaleFactor: 2 });
		for (const [width, name] of [[1280, 'desktop'], [390, '390']] as const) {
			test(`at ${name}: the chooser with both glosses, and the offer with the Taiwan one chosen`, async ({ page }) => {
				test.skip(!shots, 'TAIWAN_GLOSS_SHOTS not set');
				await open(page, timings(), '/watch?entry=1', width);
				await page.locator('.player-bar').screenshot({ path: join(shots!, `chooser-${name}.png`) });
				// The chooser's open list is drawn by the system, outside the page: shown here as a list box of its options.
				const select = page.locator('.player-bar select[aria-label]').first();
				await select.evaluate((s: HTMLSelectElement) => { s.size = s.options.length; s.style.height = 'auto'; s.style.overflow = 'visible'; });
				const box = (await select.boundingBox())!;
				await page.screenshot({ path: join(shots!, `chooser-open-${name}.png`), clip: { x: Math.max(0, box.x - 8), y: Math.max(0, box.y - 8), width: box.width + 16, height: box.height + 16 } });
				await page.goto('about:blank');
				await open(page, mainlandOnly(), '/watch?entry=1&gloss=zh-TW', width);
				await expect(page.getByRole('button', { name: 'Add a gloss in Chinese (Taiwan)' })).toBeVisible();
				expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
				await page.locator('.add-gloss').screenshot({ path: join(shots!, `offer-${name}.png`) });
			});
		}
	});
});
