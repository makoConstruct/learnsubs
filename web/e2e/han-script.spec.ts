import { test, expect } from '@playwright/test';

// The script Chinese is read in (layers-han.json, what stage 1's pipeline writes). Run against a development server
// with PLAYWRIGHT_TEST_BASE_URL set; HAN_SCRIPT_SHOTS names a folder for screenshots.
const base = () => { if (!process.env.PLAYWRIGHT_TEST_BASE_URL) throw new Error('Set PLAYWRIGHT_TEST_BASE_URL'); return process.env.PLAYWRIGHT_TEST_BASE_URL; };

test('the interface draws traditional Chinese in traditional shapes, and simplified in simplified', async ({ page }) => {
	await page.goto(base());
	// A development server adds the site's stylesheet (app.css) by script after the page loads: wait for it.
	await expect(page.locator('body')).toHaveCSS('font-family', /IBM Plex Sans/);
	const family = (lang: string) => page.evaluate((lang) => {
		const span = Object.assign(document.createElement('span'), { lang, textContent: '骨' }); // 骨 "bone": its Taiwan form differs
		document.body.append(span);
		return getComputedStyle(span).fontFamily;
	}, lang);
	for (const lang of ['zh-Hant', 'zh-Hant-TW', 'yue', 'yue-Hant']) expect(await family(lang), lang).toContain('Noto Sans TC');
	for (const lang of ['zh', 'zh-Hans', 'yue-Hans']) expect(await family(lang), lang).toContain('Noto Sans SC');
});
