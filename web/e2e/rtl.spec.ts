import { test, expect } from '@playwright/test';

// Against a running site (PLAYWRIGHT_TEST_BASE_URL), in the Arabic catalogue (src/lib/i18n/messages/ar.json).
const base = () => { if (!process.env.PLAYWRIGHT_TEST_BASE_URL) throw new Error('Set PLAYWRIGHT_TEST_BASE_URL'); return process.env.PLAYWRIGHT_TEST_BASE_URL; };

test('an Arabic reader gets the site in Arabic, right to left, with its arrows turned', async ({ page }) => {
	await page.addInitScript(() => localStorage.setItem('native-language', 'ar'));
	await page.goto(base());
	await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
	await expect(page.locator('html')).toHaveAttribute('lang', 'ar');
	const get = page.locator('.site-nav .btn');
	await expect(get).not.toHaveText(/Get a learnsub/);
	await expect(get.locator('.arr')).toHaveCSS('transform', 'matrix(-1, 0, 0, 1, 0, 0)');
	const nav = await page.locator('.site-nav').boundingBox(), brand = await page.locator('.brand').boundingBox();
	expect(nav!.x).toBeLessThan(brand!.x); // the logotype starts on the right
});

test('an English reader gets it left to right', async ({ page }) => {
	await page.addInitScript(() => localStorage.setItem('native-language', 'en'));
	await page.goto(base());
	await expect(page.locator('html')).toHaveAttribute('dir', 'ltr');
	await expect(page.locator('.site-nav .btn')).toContainText('Get a learnsub');
});
