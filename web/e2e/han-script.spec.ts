import { test, expect, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { assembleTimings, type Layers } from '../src/lib/learnsub/layers';
import { englishUi } from './english-ui';
import { fakeEntry } from './fake-entry';

// The scripts Chinese is drawn in (layers-han.json, what stage 1's pipeline writes): on a film in Chinese or Cantonese
// the player's switch sets the spoken line's script alone (spokenChineseScript), and the translations, the glosses under
// the spoken words and the site stay in the script the viewer reads (chineseScript); on a film in another language it
// sets the reader's (2026-11-25 design, part 7). Run against a development server with PLAYWRIGHT_TEST_BASE_URL set;
// HAN_SCRIPT_SHOTS names a folder for screenshots.
//
// A development server adds the stylesheets (app.css and each component's) by script after the page loads, so each
// test waits until what it checks is drawn as it expects (toHaveCSS retries), not on the page or the site's font.
let directory: string, film: string;
const fixture = JSON.parse(readFileSync(new URL('../src/lib/render/fixtures/layers-han.json', import.meta.url), 'utf8'));
const taiwan = JSON.parse(readFileSync(new URL('../src/lib/render/fixtures/layers-taiwan.json', import.meta.url), 'utf8'));
const timings = () => assembleTimings({ lang: 'zh', source: structuredClone(fixture.layers.source), translations: structuredClone(fixture.layers.translations) } as Layers);
/** The same layers as a film in another language, Japanese, whose spoken words stand in for its own: its spoken line has
 * no script and no rendering, as no film but a Chinese or Cantonese one has; its Chinese gloss is simplified with its
 * traditional rendering. */
const japanese = () => {
	const source = { ...structuredClone(fixture.layers.source), lang: 'ja' };
	delete source.script; delete source.scripts;
	return assembleTimings({ lang: 'ja', source, translations: structuredClone(fixture.layers.translations) } as Layers);
};
/** The Japanese stand-in with Chinese subtitles beside the Chinese gloss, so that the dual view draws two Chinese
 * translations: the subtitles stored traditional (layers-taiwan.json's second gloss, as subtitles without word glosses),
 * the gloss simplified. Only the one named by `rendered` keeps its rendering in the other script: with the gloss's, a
 * viewer who reads simplified or neither sees the two drawn in different scripts, and with the subtitles', so does one
 * who reads traditional. An English viewer opens on the subtitles, the gloss above them once "both" is pressed. */
const both = (rendered: 'gloss' | 'subtitles') => {
	const source = { ...structuredClone(fixture.layers.source), lang: 'ja' };
	delete source.script; delete source.scripts;
	const [gloss, serbian] = structuredClone(fixture.layers.translations), subtitles = structuredClone(taiwan.layers.translations[1]);
	subtitles.kind = 'subtitles'; delete subtitles.region;
	for (const u of subtitles.units) delete u.glosses;
	delete subtitles.scripts.Hans.glosses;
	if (rendered === 'gloss') delete subtitles.scripts; else delete gloss.scripts;
	return assembleTimings({ lang: 'ja', source, translations: [gloss, subtitles, serbian] } as Layers);
};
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

/** Opens `learnsub`, a film in `lang`, paused at 1.5 s, in the study look, for a viewer who has chosen `chosen` (or
 * nothing) as the script they read Chinese in. */
async function open(page: Page, learnsub: object, chosen?: 'Hans' | 'Hant', lang = 'zh') {
	const errors: string[] = [];
	page.on('pageerror', (e) => errors.push(e.message));
	if (chosen) await page.addInitScript((s) => localStorage.setItem('chineseScript', s), chosen);
	await fakeEntry(page, film, learnsub, { lang, minutes: 1 });
	await page.setViewportSize({ width: 1280, height: 900 });
	await page.goto(`${base()}/watch?entry=1`);
	await page.locator('input[type=file][accept^="video/"]').setInputFiles(film);
	await expect.poll(() => page.locator('video').evaluate((v: HTMLVideoElement) => v.readyState)).toBeGreaterThanOrEqual(2);
	await page.locator('video').evaluate((v: HTMLVideoElement) => { v.pause(); v.currentTime = 1.5; });
	return errors;
}
const line = (page: Page, lang: string) => page.locator(`.subs-layer .ln[lang="${lang}"]`);
/** The spoken line drawn in `lang`: paused, its words carry the gloss's word glosses under them (.gl), a translation's
 * don't. (Not its readings: they are off for a film in the viewer's own language.) */
const spokenLine = (page: Page, lang: string) => line(page, lang).filter({ has: page.locator('.gl') });
/** The translation's line drawn in `lang`. */
const translationLine = (page: Page, lang: string) => line(page, lang).filter({ hasNot: page.locator('.gl') });
/** The translation line drawn in `lang` at the picture's bottom (the lower translation) or top (the upper). */
const placed = (page: Page, position: 'top' | 'bottom', lang: string) =>
	page.locator(`.subs-layer[data-position="${position}"] .ln[lang="${lang}"]`).filter({ hasNot: page.locator('.gl') });
/** Shows the upper translation, or takes it away. */
const toggleUpper = (page: Page) => page.locator('.player-bar button[aria-pressed]').click();
/** What this browser keeps of the two scripts: the reader's and the spoken line's. */
const kept = (page: Page) => page.evaluate(() => ({ reader: localStorage.getItem('chineseScript'), spoken: localStorage.getItem('spokenChineseScript') }));
const gloss = (page: Page, lang: string, text: string) => page.locator(`.subs-layer .gl[lang="${lang}"]`, { hasText: text });
/** Waits until the first word drawn in a `lang` line has that script's font (Noto Sans CJK SC or TC), which it takes
 * from its line once Subtitles.svelte's stylesheet is in, so a screenshot shows the glyphs under test. */
async function drawnIn(page: Page, lang: string) {
	await expect(line(page, lang).first().locator('span').first()).toHaveCSS('font-family', lang.endsWith('Hant') ? /Noto Sans CJK TC/ : /Noto Sans CJK SC/);
	await page.evaluate(() => document.fonts.ready);
}

test('a viewer who reads no Chinese sees each line as written, and the switch shows the spoken line\'s script', async ({ page }) => {
	const errors = await open(page, timings());
	await expect(line(page, 'zh-Hant').first()).toContainText('跟著');   // the spoken line, traditional as stored ("follow")
	await expect(line(page, 'zh-Hans').first()).toContainText('跟着');   // the gloss, simplified as stored
	await expect(gloss(page, 'zh-Hans', '跟着').first()).toBeVisible();
	// On a Chinese film the switch is the spoken line's alone: on, as that line is drawn traditional, not mixed by the gloss.
	const choice = page.getByLabel('Traditional', { exact: true });
	await expect(choice).toBeChecked();
	await expect(choice).toHaveJSProperty('indeterminate', false);
	await drawnIn(page, 'zh-Hant');
	await drawnIn(page, 'zh-Hans');
	if (shots) await page.screenshot({ path: join(shots, 'as-written.png'), fullPage: true });
	expect(errors).toEqual([]);
});

test('the switch, flipped while paused on a Chinese film, redraws the spoken line alone, and is kept apart', async ({ page }) => {
	// A viewer who reads simplified, kept from before the spoken line had a script of its own: it is drawn simplified too.
	const errors = await open(page, timings(), 'Hans');
	const choice = page.getByLabel('Traditional', { exact: true });
	await expect(spokenLine(page, 'zh-Hans').first()).toContainText('跟着');
	await expect(choice).not.toBeChecked();
	await choice.click();
	await expect(choice).toBeChecked();
	await expect(spokenLine(page, 'zh-Hant').first()).toContainText('跟著');   // "following", traditional
	await expect(spokenLine(page, 'zh-Hant').first()).toHaveAttribute('style', /Noto Sans CJK TC/);
	// The translation, the glosses under the spoken words and the site stay in the script the viewer reads.
	await expect(translationLine(page, 'zh-Hans').first()).toContainText('跟着');
	await expect(translationLine(page, 'zh-Hant')).toHaveCount(0);
	await expect(gloss(page, 'zh-Hans', '跟着').first()).toBeVisible();
	await expect(page.locator('.subs-layer .gl[lang="zh-Hant"]')).toHaveCount(0);
	await expect(page.locator('html')).toHaveAttribute('lang', 'en');
	expect(await kept(page)).toEqual({ reader: 'Hans', spoken: 'Hant' });
	await drawnIn(page, 'zh-Hant');
	if (shots) await page.screenshot({ path: join(shots, 'traditional.png'), fullPage: true });
	await choice.uncheck();
	await expect(line(page, 'zh-Hant')).toHaveCount(0);
	await expect(spokenLine(page, 'zh-Hans').first()).toContainText('跟着');
	await expect(gloss(page, 'zh-Hans', '跟着').first()).toBeVisible();
	await drawnIn(page, 'zh-Hans');
	if (shots) await page.screenshot({ path: join(shots, 'simplified.png'), fullPage: true });
	expect(await kept(page)).toEqual({ reader: 'Hans', spoken: 'Hans' });
	expect(errors).toEqual([]);
});

test('on a film in another language the switch is the reader\'s, as before: it redraws the Chinese gloss', async ({ page }) => {
	const errors = await open(page, japanese(), undefined, 'ja');
	const choice = page.getByLabel('Traditional', { exact: true });
	await expect(translationLine(page, 'zh-Hans').first()).toContainText('跟着');   // simplified as stored
	await expect(choice).not.toBeChecked();
	await choice.click();
	await expect(choice).toBeChecked();
	await expect(translationLine(page, 'zh-Hant').first()).toContainText('跟著');
	await expect(gloss(page, 'zh-Hant', '跟著').first()).toBeVisible();
	await expect(line(page, 'zh-Hans')).toHaveCount(0);
	await expect(line(page, 'ja').first()).toBeVisible();   // the spoken line, in its own language
	expect(await kept(page)).toEqual({ reader: 'Hant', spoken: null });
	await choice.uncheck();
	await expect(translationLine(page, 'zh-Hans').first()).toContainText('跟着');
	expect(await kept(page)).toEqual({ reader: 'Hans', spoken: null });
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
	expect(await kept(page)).toEqual({ reader: 'Hant', spoken: 'Hans' });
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

test('on a Chinese film a gloss with no rendering does not make the switch mixed, and a press redraws the spoken line', async ({ page }) => {
	const partial = timings();
	delete partial.translations[0].scripts;   // the Chinese gloss, simplified, with no traditional rendering
	const errors = await open(page, partial, 'Hant');
	const choice = page.getByLabel('Traditional', { exact: true });
	await expect(spokenLine(page, 'zh-Hant').first()).toContainText('跟著');   // "following", traditional as the viewer reads it
	await expect(choice).toBeChecked();
	await expect(choice).toHaveJSProperty('indeterminate', false);
	await choice.click();
	await expect(line(page, 'zh-Hant')).toHaveCount(0);
	await expect(spokenLine(page, 'zh-Hans').first()).toContainText('跟着');   // simplified
	await expect(choice).not.toBeChecked();
	await expect(choice).toHaveJSProperty('indeterminate', false);
	expect(await kept(page)).toEqual({ reader: 'Hant', spoken: 'Hans' });
	await drawnIn(page, 'zh-Hans');
	if (shots) await page.screenshot({ path: join(shots, 'spoken-pressed.png'), fullPage: true });
	expect(errors).toEqual([]);
});

test('on a film in another language, with no Chinese line on screen there is no switch', async ({ page }) => {
	const errors = await open(page, japanese(), undefined, 'ja');
	await expect(page.getByLabel('Traditional', { exact: true })).toBeVisible();   // over the Chinese gloss
	await page.locator('.player-bar .swap').click();   // the Serbian gloss as the lower translation
	await expect(page.getByText('Prati', { exact: true }).first()).toBeVisible();
	await expect(page.getByLabel('Traditional', { exact: true })).toHaveCount(0);
	expect(errors).toEqual([]);
});

test('on a film in another language, with no line on screen that has a rendering there is no switch', async ({ page }) => {
	const errors = await open(page, both('gloss'), undefined, 'ja');
	await expect(placed(page, 'bottom', 'zh-Hant').first()).toContainText('跟著');   // the subtitles, with no rendering
	await expect(page.getByLabel('Traditional', { exact: true })).toHaveCount(0);
	await toggleUpper(page);   // the gloss above them, which has one
	await expect(placed(page, 'top', 'zh-Hans').first()).toContainText('跟着');
	await expect(page.getByLabel('Traditional', { exact: true })).toBeVisible();
	await toggleUpper(page);
	await expect(page.getByLabel('Traditional', { exact: true })).toHaveCount(0);
	expect(errors).toEqual([]);
});

test('on a film in another language a viewer who reads no Chinese sees two translations as written, and the switch mixed', async ({ page }) => {
	const errors = await open(page, both('gloss'), undefined, 'ja');
	await toggleUpper(page);
	await expect(placed(page, 'bottom', 'zh-Hant').first()).toContainText('跟著');   // the subtitles, traditional as stored
	await expect(placed(page, 'top', 'zh-Hans').first()).toContainText('跟着');   // the gloss, simplified as stored
	const choice = page.getByLabel('Traditional', { exact: true });
	await expect(choice).toHaveJSProperty('indeterminate', true);
	await expect(choice).toHaveAttribute('data-state', 'mixed');
	// Pressed mixed by a viewer who reads neither script, it chooses traditional, and the gloss's rendering is drawn.
	await choice.click();
	await expect(placed(page, 'top', 'zh-Hant').first()).toContainText('跟著');
	await expect(placed(page, 'top', 'zh-Hans')).toHaveCount(0);
	await expect(choice).toBeChecked();
	await expect(choice).toHaveJSProperty('indeterminate', false);
	expect(await kept(page)).toEqual({ reader: 'Hant', spoken: null });
	if (shots) await page.screenshot({ path: join(shots, 'mixed-pressed-neither.png'), fullPage: true });
	expect(errors).toEqual([]);
});

test('on a film in another language a mixed switch, pressed by a viewer who reads traditional, reads simplified', async ({ page }) => {
	const errors = await open(page, both('subtitles'), 'Hant', 'ja');
	await toggleUpper(page);
	const choice = page.getByLabel('Traditional', { exact: true });
	await expect(placed(page, 'bottom', 'zh-Hant').first()).toContainText('跟著');   // the subtitles, traditional as the viewer reads it
	await expect(placed(page, 'top', 'zh-Hans').first()).toContainText('跟着');   // the gloss, with no traditional rendering
	await expect(choice).toHaveJSProperty('indeterminate', true);
	await choice.click();
	await expect(line(page, 'zh-Hant')).toHaveCount(0);
	await expect(placed(page, 'bottom', 'zh-Hans').first()).toContainText('跟着');   // the subtitles' simplified rendering
	await expect(choice).not.toBeChecked();
	await expect(choice).toHaveJSProperty('indeterminate', false);
	expect(await kept(page)).toEqual({ reader: 'Hans', spoken: null });
	await drawnIn(page, 'zh-Hans');
	if (shots) await page.screenshot({ path: join(shots, 'mixed-pressed.png'), fullPage: true });
	expect(errors).toEqual([]);
});

test('on a film in another language a press that changes no line drawn leaves the switch as drawn', async ({ page }) => {
	// A viewer who reads neither script (the English interface, no choice): the subtitles are drawn traditional as stored,
	// under the simplified gloss, so the switch is mixed, and pressing it chooses traditional, which the subtitles are
	// already drawn in and the gloss has no rendering in.
	const errors = await open(page, both('subtitles'), undefined, 'ja');
	await toggleUpper(page);
	const choice = page.getByLabel('Traditional', { exact: true });
	await expect(choice).toHaveJSProperty('indeterminate', true);
	await choice.click();
	expect(await kept(page)).toEqual({ reader: 'Hant', spoken: null });
	await expect(placed(page, 'bottom', 'zh-Hant').first()).toContainText('跟著');   // "following"
	await expect(placed(page, 'top', 'zh-Hans').first()).toContainText('跟着');
	await expect(choice).not.toBeChecked();
	await expect(choice).toHaveJSProperty('indeterminate', true);
	expect(errors).toEqual([]);
});

test('on a Chinese film with the spoken line hidden there is no switch, though the gloss has a rendering', async ({ page }) => {
	// The script the viewer reads their own language in is chosen on /you, not here.
	const errors = await open(page, timings());
	await expect(page.getByLabel('Traditional', { exact: true })).toBeVisible();
	await page.getByLabel('Spoken words', { exact: true }).uncheck();
	await expect(line(page, 'zh-Hans').first()).toContainText('跟着');
	await expect(page.getByLabel('Traditional', { exact: true })).toHaveCount(0);
	expect(errors).toEqual([]);
});

test('a switch the lines turn on without a press is drawn on', async ({ page }) => {
	// A viewer who reads neither script, on a film in another language, sees the switch mixed under the traditional
	// subtitles and the simplified gloss above them; with the gloss taken away every Chinese line drawn is traditional and
	// the component checks the box itself. The chip is then drawn as the spoken words' beside it, which is on:
	// LineChip.svelte's off look is a dim colour and the label's fill and hatching.
	const errors = await open(page, both('subtitles'), undefined, 'ja');
	await toggleUpper(page);
	const choice = page.getByLabel('Traditional', { exact: true });
	await expect(choice).toHaveJSProperty('indeterminate', true);
	await toggleUpper(page);
	await expect(choice).toBeChecked();
	await expect(choice).toHaveJSProperty('indeterminate', false);
	const look = (label: string) => page.getByLabel(label, { exact: true }).evaluate((input) => {
		const name = input.closest('label')!, chip = name.parentElement!;
		return { color: getComputedStyle(chip).color, fill: getComputedStyle(name).backgroundColor, hatching: getComputedStyle(name).backgroundImage };
	});
	await expect.poll(async () => (await look('Spoken words')).fill).not.toBe('rgba(0, 0, 0, 0)');   // the stylesheet is in
	await expect.poll(() => look('Traditional')).toEqual(await look('Spoken words'));
	expect(errors).toEqual([]);
});
