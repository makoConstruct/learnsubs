import { test, expect, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { assembleTimings, type Layers } from '../src/lib/learnsub/layers';
import { fakeEntry } from './fake-entry';

// The site in traditional Chinese (i18n/messages/zh-Hant.json) and in simplified (zh.json), as a viewer's browser and
// their choice on /you give it them, in the real catalogues: no englishUi here. Messages are read from the catalogue
// files, not written out, so a correction of their wording leaves these tests as they are. Run against a development
// server with PLAYWRIGHT_TEST_BASE_URL set; TRADITIONAL_SITE_SHOTS names a folder for screenshots.
const base = () => { if (!process.env.PLAYWRIGHT_TEST_BASE_URL) throw new Error('Set PLAYWRIGHT_TEST_BASE_URL'); return process.env.PLAYWRIGHT_TEST_BASE_URL; };
const shots = process.env.TRADITIONAL_SITE_SHOTS;
const catalogue = (code: string): Record<string, string> => JSON.parse(readFileSync(new URL(`../src/lib/i18n/messages/${code}.json`, import.meta.url), 'utf8'));
const simplified = catalogue('zh'), traditional = catalogue('zh-Hant'), cantonese = catalogue('yue');

const html = (page: Page) => page.locator('html');
/** The site's navigation, in `messages`. nav.player is written alike in both scripts (播放器, "player"): the listings'
 * link and the Get button tell them apart, which the first test checks they still do. */
async function navIn(page: Page, messages: Record<string, string>) {
	const nav = page.locator('.site-nav');
	await expect(nav.locator('a[href="/listings"]')).toHaveText(messages['nav.listings']);
	await expect(nav.locator('a[href="/watch"]')).toHaveText(messages['nav.player']);
	await expect(nav.locator('.btn')).toContainText(messages['nav.get']);
}
/** The body's font, app.css's :lang rules for the page's tag: --zh-hant's stack for traditional, --zh's for simplified. */
const drawnIn = (page: Page, script: 'Hans' | 'Hant') => expect(page.locator('body')).toHaveCSS('font-family', script === 'Hant' ? /^"Noto Sans TC", "PingFang TC"/ : /^"Noto Sans SC", "PingFang SC"/);
/** /you's list of the viewer's own language: the one with Chinese in each script. */
const nativeList = (page: Page) => page.locator('select:has(option[value="zh-Hans"])');
const kept = (page: Page) => page.evaluate(() => ({ language: localStorage.getItem('native-language'), script: localStorage.getItem('chineseScript') }));

test.describe('a browser that names Taiwan', () => {
	test.use({ locale: 'zh-TW' });
	test('gets the site in traditional Chinese, drawn in traditional shapes', async ({ page }) => {
		for (const key of ['nav.listings', 'nav.get']) expect(traditional[key], key).not.toBe(simplified[key]);
		await page.goto(base());
		await expect(html(page)).toHaveAttribute('lang', 'zh-Hant');
		await navIn(page, traditional);
		await drawnIn(page, 'Hant');
	});
	test('has its sign-in link written in traditional Chinese', async ({ page }) => {
		const asked: unknown[] = [];
		await page.route('**/api/email-link', (route) => { asked.push(route.request().postDataJSON()); return route.fulfill({ status: 204 }); });
		await page.goto(`${base()}/you`);
		await expect(html(page)).toHaveAttribute('lang', 'zh-Hant');
		await page.locator('form.enter input[type=email]').fill('viewer@example.org');
		await page.getByRole('button', { name: traditional['site.you.emailLink'] }).click();
		await expect(page.getByRole('status').filter({ hasText: 'viewer@example.org' })).toBeVisible();
		expect(asked).toEqual([expect.objectContaining({ email: 'viewer@example.org', locale: 'zh-Hant' })]);
	});
});

test.describe('a browser that names the mainland', () => {
	test.use({ locale: 'zh-CN' });
	test('gets the site in simplified Chinese, drawn in simplified shapes', async ({ page }) => {
		await page.goto(base());
		await expect(html(page)).toHaveAttribute('lang', 'zh-Hans');
		await navIn(page, simplified);
		await drawnIn(page, 'Hans');
	});
	test('chooses traditional on /you, keeps it, and follows the browser back to simplified', async ({ page }) => {
		const errors: string[] = [];
		page.on('pageerror', (e) => errors.push(e.message));
		await page.goto(`${base()}/you`);
		await expect(html(page)).toHaveAttribute('lang', 'zh-Hans');
		const list = nativeList(page);
		await expect(list).toHaveValue('zh-Hans');
		// Chinese in each script, named by Intl in the site's language (simplified Chinese) and in itself, one name where the
		// two are the same: 简体中文 "Simplified Chinese"; 繁体中文 · 繁體中文 "Traditional Chinese", in each script. Both first,
		// as the browser's language, the script its tag reads first ahead, then a separator; Cantonese, and the learning
		// list's Chinese, once.
		await expect(list.locator('option[value="zh-Hans"]')).toHaveText('简体中文');
		await expect(list.locator('option[value="zh-Hant"]')).toHaveText('繁体中文 · 繁體中文');
		expect(await list.locator('option').evaluateAll((all) => all.slice(0, 2).map((o) => (o as HTMLOptionElement).value))).toEqual(['zh-Hans', 'zh-Hant']);
		await expect(list.locator('hr')).toHaveCount(1);
		await expect(list.locator('option[value="zh"]')).toHaveCount(0);
		await expect(list.locator('option[value="yue"]')).toHaveCount(1);
		const learning = page.locator('select:has(option[value=""])');
		await expect(learning.locator('option[value="zh"]')).toHaveCount(1);
		await expect(learning.locator('option[value^="zh-"]')).toHaveCount(0);
		await page.evaluate(() => Object.assign(window, { sameDocument: true }));
		await list.selectOption('zh-Hant');
		await expect(html(page)).toHaveAttribute('lang', 'zh-Hant');
		await navIn(page, traditional);
		await drawnIn(page, 'Hant');
		await expect(page.getByRole('heading', { name: traditional['site.you.native'], exact: true })).toBeVisible();
		expect(await page.evaluate(() => (window as unknown as { sameDocument?: boolean }).sameDocument)).toBe(true);   // no reload
		expect(await kept(page)).toEqual({ language: 'zh', script: 'Hant' });
		await page.reload();
		await expect(html(page)).toHaveAttribute('lang', 'zh-Hant');
		await expect(nativeList(page)).toHaveValue('zh-Hant');
		await navIn(page, traditional);
		await page.getByRole('button', { name: traditional['site.you.follow'], exact: true }).click();
		await expect(html(page)).toHaveAttribute('lang', 'zh-Hans');
		await expect(nativeList(page)).toHaveValue('zh-Hans');
		await navIn(page, simplified);
		expect(await kept(page)).toEqual({ language: null, script: null });
		expect(errors).toEqual([]);
	});
	test('who chose only the script, in the player, follows the browser back to simplified on /you', async ({ page }) => {
		await page.addInitScript(() => localStorage.setItem('chineseScript', 'Hant'));
		await page.goto(`${base()}/you`);
		await expect(html(page)).toHaveAttribute('lang', 'zh-Hant');
		expect(await kept(page)).toEqual({ language: null, script: 'Hant' });
		await expect(page.getByText(traditional['site.you.chose'])).toBeVisible();
		await page.getByRole('button', { name: traditional['site.you.follow'], exact: true }).click();
		await expect(html(page)).toHaveAttribute('lang', 'zh-Hans');
		await expect(nativeList(page)).toHaveValue('zh-Hans');
		await navIn(page, simplified);
		expect(await kept(page)).toEqual({ language: null, script: null });
	});
});

test.describe('the player\'s Traditional switch', () => {
	let directory: string, film: string;
	const fixture = JSON.parse(readFileSync(new URL('../src/lib/render/fixtures/layers-han.json', import.meta.url), 'utf8'));
	test.beforeAll(() => {
		directory = mkdtempSync(join(tmpdir(), 'learnsubs-traditional-site-'));
		film = join(directory, 'test.mp4');
		execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'color=c=0x182330:s=640x360:r=30', '-t', '6', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', film]);
	});
	test.afterAll(() => rmSync(directory, { recursive: true, force: true }));
	test.use({ locale: 'zh-CN' });
	test('changes the site\'s script with the lines\'', async ({ page }) => {
		const errors: string[] = [];
		page.on('pageerror', (e) => errors.push(e.message));
		await fakeEntry(page, film, assembleTimings({ lang: 'zh', source: structuredClone(fixture.layers.source), translations: structuredClone(fixture.layers.translations) } as Layers), { lang: 'zh', minutes: 1 });
		await page.setViewportSize({ width: 1280, height: 900 });
		await page.goto(`${base()}/watch?entry=1`);
		await page.locator('input[type=file][accept^="video/"]').setInputFiles(film);
		await expect.poll(() => page.locator('video').evaluate((v: HTMLVideoElement) => v.readyState)).toBeGreaterThanOrEqual(2);
		await page.locator('video').evaluate((v: HTMLVideoElement) => { v.pause(); v.currentTime = 1.5; });
		await expect(html(page)).toHaveAttribute('lang', 'zh-Hans');
		// The switch is named by Intl for 'Hant' in the site's language (languages.ts scriptLabel), which it changes.
		const label = () => page.evaluate(() => new Intl.DisplayNames([document.documentElement.lang], { type: 'script' }).of('Hant')!);
		const choice = page.getByLabel(await label(), { exact: true });
		await expect(choice).not.toBeChecked();
		await choice.check();
		await expect(html(page)).toHaveAttribute('lang', 'zh-Hant');
		await navIn(page, traditional);
		const traditionalChoice = page.getByLabel(await label(), { exact: true });
		await expect(traditionalChoice).toBeChecked();
		await traditionalChoice.uncheck();
		await expect(html(page)).toHaveAttribute('lang', 'zh-Hans');
		await navIn(page, simplified);
		expect(errors).toEqual([]);
	});
	test('changes the name of the language a gloss is offered in with the sentence it is in', async ({ page }) => {
		const errors: string[] = [];
		page.on('pageerror', (e) => errors.push(e.message));
		// The film has no English gloss, which the link asks for (library.ts glossParam): the offer is on screen.
		await fakeEntry(page, film, assembleTimings({ lang: 'zh', source: structuredClone(fixture.layers.source), translations: structuredClone(fixture.layers.translations) } as Layers), { lang: 'zh', minutes: 1, offer: { kind: 'anon', left: 3 } });
		await page.setViewportSize({ width: 1280, height: 900 });
		await page.goto(`${base()}/watch?entry=1&gloss=en`);
		await page.locator('input[type=file][accept^="video/"]').setInputFiles(film);
		await expect.poll(() => page.locator('video').evaluate((v: HTMLVideoElement) => v.readyState)).toBeGreaterThanOrEqual(2);
		await page.locator('video').evaluate((v: HTMLVideoElement) => { v.pause(); v.currentTime = 1.5; });
		// English in each script, as Intl names it (英语 and 英文, both "English"): the two differ.
		const named = (tag: string) => page.evaluate((tag) => new Intl.DisplayNames([tag], { type: 'language' }).of('en')!, tag);
		const [hans, hant] = [await named('zh-Hans'), await named('zh-Hant')];
		expect(hant).not.toBe(hans);
		const offer = page.locator('section.add-gloss'), chosen = offer.locator('#gloss-language option[value="en"]');
		const sentence = (messages: Record<string, string>, name: string) => messages['watch.gloss.missing'].replace('{language}', name);
		await expect(offer.getByText(sentence(simplified, hans))).toBeVisible();
		await expect(chosen).toHaveText(hans);
		const label = await page.evaluate(() => new Intl.DisplayNames([document.documentElement.lang], { type: 'script' }).of('Hant')!);
		await page.getByLabel(label, { exact: true }).check();
		await expect(html(page)).toHaveAttribute('lang', 'zh-Hant');
		await expect(offer.getByText(sentence(traditional, hant))).toBeVisible();
		await expect(chosen).toHaveText(hant);
		expect(errors).toEqual([]);
	});
});

test.describe('a browser that names Cantonese in Hong Kong', () => {
	test.use({ locale: 'yue-HK' });
	test('gets the site in Cantonese, and Cantonese named in traditional Chinese on /you', async ({ page }) => {
		await page.goto(`${base()}/you`);
		expect(await page.evaluate(() => navigator.languages)).toEqual(['yue-HK']);
		await expect(html(page)).toHaveAttribute('lang', 'yue-Hant');
		await navIn(page, cantonese);
		await drawnIn(page, 'Hant');
		const list = nativeList(page);
		await expect(list).toHaveValue('yue');
		// Hong Kong's name for it (Chromium has no Cantonese data of its own, and names it 廣東話, "Cantonese"), not English.
		const own = await page.evaluate(() => new Intl.DisplayNames(['zh-Hant-HK'], { type: 'language' }).of('yue')!);
		expect(own).toMatch(/^\p{Script=Han}+$/u);
		await expect(list.locator('option[value="yue"]')).toHaveText(own);   // the site's name for it, in Cantonese, is the same: one name
	});
});

test.describe('screenshots', () => {
	test.skip(!shots, 'TRADITIONAL_SITE_SHOTS names a folder for them');
	for (const [locale, width] of [['zh-TW', 1280], ['zh-TW', 390], ['zh-CN', 1280], ['zh-CN', 390]] as const) {
		test.describe(`${locale} at ${width} px`, () => {
			test.use({ locale, deviceScaleFactor: 2, viewport: { width, height: 900 } });
			test('of the home page and /you', async ({ page }) => {
				mkdirSync(shots!, { recursive: true });
				const name = `${locale}-${width}`;
				await page.goto(base());
				await drawnIn(page, locale === 'zh-TW' ? 'Hant' : 'Hans');
				await page.evaluate(() => document.fonts.ready);
				await page.screenshot({ path: join(shots!, `home-${name}.png`), fullPage: true });
				if (locale !== 'zh-TW') return;
				await page.goto(`${base()}/you`);
				await drawnIn(page, 'Hant');
				await page.evaluate(() => document.fonts.ready);
				await page.screenshot({ path: join(shots!, `you-${name}.png`), fullPage: true });
				// The list open: a native select's popup is drawn outside the page, so it is shown as a list box instead,
				// scrolled to the Chinese options.
				const list = nativeList(page);
				await list.evaluate((select: HTMLSelectElement) => { select.size = 9; select.style.maxWidth = 'none'; select.options[select.selectedIndex].scrollIntoView({ block: 'center' }); });
				await list.locator('xpath=ancestor::section').screenshot({ path: join(shots!, `you-list-${name}.png`) });
			});
		});
	}
});
