import { test, expect, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { assembleTimings, type Layers } from '../src/lib/learnsub/layers';
import { englishUi } from './english-ui';
import { fakeEntry } from './fake-entry';

// The script Chinese is read in (layers-han.json, what stage 1's pipeline writes). Run against a development server
// with PLAYWRIGHT_TEST_BASE_URL set; HAN_SCRIPT_SHOTS names a folder for screenshots.
//
// A development server adds the stylesheets (app.css and each component's) by script after the page loads, so each
// test waits until what it checks is drawn as it expects (toHaveCSS retries), not on the page or the site's font.
let directory: string, film: string;
const fixture = JSON.parse(readFileSync(new URL('../src/lib/render/fixtures/layers-han.json', import.meta.url), 'utf8'));
const timings = () => assembleTimings({ lang: 'zh', source: structuredClone(fixture.layers.source), translations: structuredClone(fixture.layers.translations) } as Layers);
const base = () => { if (!process.env.PLAYWRIGHT_TEST_BASE_URL) throw new Error('Set PLAYWRIGHT_TEST_BASE_URL'); return process.env.PLAYWRIGHT_TEST_BASE_URL; };
const shots = process.env.HAN_SCRIPT_SHOTS;

test.beforeAll(() => {
	directory = mkdtempSync(join(tmpdir(), 'learnsubs-han-script-'));
	film = join(directory, 'test.mp4');
	execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'color=c=0x182330:s=640x360:r=30', '-t', '6', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', film]);
	if (shots) mkdirSync(shots, { recursive: true });
});
test.afterAll(() => rmSync(directory, { recursive: true, force: true }));
test.beforeEach(async ({ page }) => englishUi(page));

test('the interface draws traditional Chinese in traditional shapes, and simplified in simplified', async ({ page }) => {
	await page.goto(base());
	// A text in `lang`'s font, polled until it has the one expected: a span is made for each look, since the page's
	// hydration may take away one left in the body.
	const family = (lang: string) => page.evaluate((lang) => {
		const span = Object.assign(document.createElement('span'), { lang, textContent: '骨' }); // 骨 "bone": its Taiwan form differs
		document.body.append(span);
		const font = getComputedStyle(span).fontFamily;
		span.remove();
		return font;
	}, lang);
	for (const lang of ['zh-Hant', 'zh-Hant-TW', 'yue', 'yue-Hant']) await expect.poll(() => family(lang), { message: lang }).toContain('Noto Sans TC');
	for (const lang of ['zh', 'zh-Hans', 'yue-Hans']) await expect.poll(() => family(lang), { message: lang }).toContain('Noto Sans SC');
});

/** Opens `learnsub` paused at 1.5 s, in the study look, for a viewer who has chosen `chosen` (or nothing). */
async function open(page: Page, learnsub: object, chosen?: 'Hans' | 'Hant') {
	const errors: string[] = [];
	page.on('pageerror', (e) => errors.push(e.message));
	if (chosen) await page.addInitScript((s) => localStorage.setItem('chineseScript', s), chosen);
	await fakeEntry(page, film, learnsub, { lang: 'zh', minutes: 1 });
	await page.setViewportSize({ width: 1280, height: 900 });
	await page.goto(`${base()}/watch?entry=1`);
	await page.locator('input[type=file][accept^="video/"]').setInputFiles(film);
	await expect.poll(() => page.locator('video').evaluate((v: HTMLVideoElement) => v.readyState)).toBeGreaterThanOrEqual(2);
	await page.locator('video').evaluate((v: HTMLVideoElement) => { v.pause(); v.currentTime = 1.5; });
	return errors;
}
const line = (page: Page, lang: string) => page.locator(`.subs-layer .ln[lang="${lang}"]`);
const gloss = (page: Page, lang: string, text: string) => page.locator(`.subs-layer .gl[lang="${lang}"]`, { hasText: text });
/** Waits until the first word drawn in a `lang` line has that script's font (Noto Sans CJK SC or TC), which it takes
 * from its line once Subtitles.svelte's stylesheet is in, so a screenshot shows the glyphs under test. */
async function drawnIn(page: Page, lang: string) {
	await expect(line(page, lang).first().locator('span').first()).toHaveCSS('font-family', lang.endsWith('Hant') ? /Noto Sans CJK TC/ : /Noto Sans CJK SC/);
	await page.evaluate(() => document.fonts.ready);
}

test('a viewer who reads no Chinese sees each line as written, and the switch shows them mixed', async ({ page }) => {
	const errors = await open(page, timings());
	await expect(line(page, 'zh-Hant').first()).toContainText('跟著');   // the spoken line, traditional as stored ("follow")
	await expect(line(page, 'zh-Hans').first()).toContainText('跟着');   // the gloss, simplified as stored
	await expect(gloss(page, 'zh-Hans', '跟着').first()).toBeVisible();
	const choice = page.getByLabel('Traditional', { exact: true });
	await expect(choice).toHaveJSProperty('indeterminate', true);
	await drawnIn(page, 'zh-Hant');
	await drawnIn(page, 'zh-Hans');
	if (shots) await page.screenshot({ path: join(shots, 'as-written.png'), fullPage: true });
	expect(errors).toEqual([]);
});

test('the switch, flipped while paused, reads every Chinese line in one script, and is kept', async ({ page }) => {
	const errors = await open(page, timings());
	const choice = page.getByLabel('Traditional', { exact: true });
	await choice.click();
	await expect(choice).toBeChecked();
	await expect(line(page, 'zh-Hans')).toHaveCount(0);
	await expect(gloss(page, 'zh-Hant', '跟著').first()).toBeVisible();
	await expect(line(page, 'zh-Hant').first()).toHaveAttribute('style', /Noto Sans CJK TC/);
	await drawnIn(page, 'zh-Hant');
	if (shots) await page.screenshot({ path: join(shots, 'traditional.png'), fullPage: true });
	await choice.uncheck();
	await expect(line(page, 'zh-Hant')).toHaveCount(0);
	await expect(line(page, 'zh-Hans').first()).toContainText('跟着');
	await expect(gloss(page, 'zh-Hans', '跟着').first()).toBeVisible();
	await drawnIn(page, 'zh-Hans');
	if (shots) await page.screenshot({ path: join(shots, 'simplified.png'), fullPage: true });
	expect(await page.evaluate(() => localStorage.getItem('chineseScript'))).toBe('Hans');
	expect(errors).toEqual([]);
});

test('a Serbian translation of a Chinese film is read by each side\'s own switch', async ({ page }) => {
	const errors = await open(page, timings(), 'Hant');
	await page.locator('.player-bar .swap').click();   // the Serbian gloss as the lower translation
	await expect(page.getByLabel('Latin script')).toBeChecked();
	await expect(page.getByText('Prati', { exact: true }).first()).toBeVisible();
	await expect(gloss(page, 'sr', 'prati').first()).toBeVisible();
	await expect(line(page, 'zh-Hant').first()).toContainText('跟著');
	await page.getByLabel('Traditional', { exact: true }).uncheck();
	await expect(line(page, 'zh-Hans').first()).toContainText('跟着');
	await expect(page.getByText('Prati', { exact: true }).first()).toBeVisible();
	await drawnIn(page, 'zh-Hans');
	if (shots) await page.screenshot({ path: join(shots, 'serbian.png'), fullPage: true });
	expect(errors).toEqual([]);
});

test('a learnsub made before stage 1 has no switch and is drawn as written', async ({ page }) => {
	const old = timings();
	delete old.source.script; delete old.source.scripts; delete old.translations[0].scripts;
	for (const t of old.translations) delete t.script;
	const errors = await open(page, old, 'Hans');
	// The spoken line as written, traditional, though the viewer chose simplified. Its words carry pinyin over them
	// (<ruby>跟著<rt>gēnzhe</rt></ruby>), so no element's whole text is 跟著: the line's is checked.
	await expect(page.locator('.subs-layer .ln', { hasText: '跟著' }).first()).toBeVisible();
	await expect(page.getByLabel('Traditional', { exact: true })).toHaveCount(0);
	expect(errors).toEqual([]);
});

test('a mixed switch, pressed by a viewer who reads traditional, reads simplified', async ({ page }) => {
	const partial = timings();
	delete partial.translations[0].scripts;   // the Chinese gloss, simplified, with no traditional rendering
	const errors = await open(page, partial, 'Hant');
	const choice = page.getByLabel('Traditional', { exact: true });
	const spoken = line(page, 'zh-Hant').filter({ has: page.locator('rt') });
	await expect(spoken.first()).toContainText('跟著');   // "following", traditional as the viewer reads it
	await expect(choice).toHaveJSProperty('indeterminate', true);
	await choice.click();
	await expect(line(page, 'zh-Hant')).toHaveCount(0);
	await expect(line(page, 'zh-Hans').filter({ has: page.locator('rt') }).first()).toContainText('跟着');   // simplified
	await expect(choice).not.toBeChecked();
	await expect(choice).toHaveJSProperty('indeterminate', false);
	expect(await page.evaluate(() => localStorage.getItem('chineseScript'))).toBe('Hans');
	await drawnIn(page, 'zh-Hans');
	if (shots) await page.screenshot({ path: join(shots, 'mixed-pressed.png'), fullPage: true });
	expect(errors).toEqual([]);
});

test('with no Chinese line on screen there is no switch', async ({ page }) => {
	const errors = await open(page, timings());
	await page.locator('.player-bar .swap').click();   // the Serbian gloss as the lower translation
	await expect(page.getByLabel('Traditional', { exact: true })).toBeVisible();   // over the spoken line
	await page.getByLabel('Spoken words', { exact: true }).uncheck();
	await expect(page.getByLabel('Traditional', { exact: true })).toHaveCount(0);
	expect(errors).toEqual([]);
});

test('with no line on screen that has a rendering there is no switch', async ({ page }) => {
	const partial = timings();
	delete partial.translations[0].scripts;   // the Chinese gloss, simplified, with no traditional rendering
	const errors = await open(page, partial);
	await expect(page.getByLabel('Traditional', { exact: true })).toBeVisible();   // over the spoken line, which has one
	await page.getByLabel('Spoken words', { exact: true }).uncheck();   // the spoken line hidden: only the gloss is drawn
	await expect(line(page, 'zh-Hans').first()).toContainText('跟着');
	await expect(page.getByLabel('Traditional', { exact: true })).toHaveCount(0);
	await page.getByLabel('Spoken words', { exact: true }).check();
	await expect(page.getByLabel('Traditional', { exact: true })).toBeVisible();
	expect(errors).toEqual([]);
});

test('a press that changes no line drawn leaves the switch as drawn', async ({ page }) => {
	const partial = timings();
	delete partial.translations[0].scripts;   // the Chinese gloss, simplified, with no traditional rendering
	// A viewer who reads neither script (the English interface, no choice): the spoken line is drawn traditional as
	// stored, over the simplified gloss, so the switch is mixed, and pressing it chooses traditional, which the spoken
	// line is already drawn in and the gloss has no rendering in.
	const errors = await open(page, partial);
	const choice = page.getByLabel('Traditional', { exact: true });
	await expect(choice).toHaveJSProperty('indeterminate', true);
	await choice.click();
	expect(await page.evaluate(() => localStorage.getItem('chineseScript'))).toBe('Hant');
	await expect(line(page, 'zh-Hant').filter({ has: page.locator('rt') }).first()).toContainText('跟著');   // "following"
	await expect(line(page, 'zh-Hans').first()).toContainText('跟着');
	await expect(choice).not.toBeChecked();
	await expect(choice).toHaveJSProperty('indeterminate', true);
	expect(errors).toEqual([]);
});

test('a switch the lines turn on without a press is drawn on', async ({ page }) => {
	// A viewer who reads neither script sees the switch mixed (the traditional spoken line over the simplified Chinese
	// gloss); with the Serbian gloss swapped in, every Chinese line drawn is traditional and the component checks the box
	// itself. The chip is then drawn as the Latin one beside it, which is on: LineChip.svelte's off look is a dim colour
	// and the label's fill and hatching.
	const errors = await open(page, timings());
	const choice = page.getByLabel('Traditional', { exact: true });
	await expect(choice).toHaveJSProperty('indeterminate', true);
	await page.locator('.player-bar .swap').click();   // the Serbian gloss as the lower translation
	await expect(choice).toBeChecked();
	await expect(choice).toHaveJSProperty('indeterminate', false);
	const look = (label: string) => page.getByLabel(label, { exact: true }).evaluate((input) => {
		const name = input.closest('label')!, chip = name.parentElement!;
		return { color: getComputedStyle(chip).color, fill: getComputedStyle(name).backgroundColor, hatching: getComputedStyle(name).backgroundImage };
	});
	await expect.poll(async () => (await look('Latin script')).fill).not.toBe('rgba(0, 0, 0, 0)');   // the stylesheet is in
	await expect.poll(() => look('Traditional')).toEqual(await look('Latin script'));
	expect(errors).toEqual([]);
});
