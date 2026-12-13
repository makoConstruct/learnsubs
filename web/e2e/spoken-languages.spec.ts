import { test, expect } from '@playwright/test';

// The home page's language list is off for now (it can't show every language); these wait for its replacement.
// Against a running site (PLAYWRIGHT_TEST_BASE_URL), with the real catalogues.
const base = () => { if (!process.env.PLAYWRIGHT_TEST_BASE_URL) throw new Error('Set PLAYWRIGHT_TEST_BASE_URL'); return process.env.PLAYWRIGHT_TEST_BASE_URL; };
const parts = (button: import('@playwright/test').Locator) =>
	button.locator('[lang]').evaluateAll((spans) => spans.map((s) => [s.getAttribute('lang'), s.textContent?.trim()]));

test.skip('a language\'s choices are offered in that language, the site\'s and English', async ({ page }) => {
	await page.addInitScript(() => localStorage.setItem('native-language', 'de'));
	await page.goto(base());
	await page.locator('.langs button', { hasText: '日本語' }).click();
	const dialog = page.getByRole('dialog');
	// The chosen language's catalogue loads when the dialog opens.
	await expect.poll(() => parts(dialog.locator('.actions button').first())).toEqual([
		['ja', 'これを母語にする'], ['de', 'Das ist meine Muttersprache'], ['en', 'It’s my native language']]);
	await expect.poll(() => parts(dialog.locator('.actions button').nth(1))).toEqual([
		['ja', '学習中にする'], ['de', 'Ich lerne sie'], ['en', 'I’m learning it']]);
});

test.skip('English appears once when the site is in English', async ({ page }) => {
	await page.addInitScript(() => localStorage.setItem('native-language', 'en'));
	await page.goto(base());
	await page.locator('.langs button', { hasText: '日本語' }).click();
	await expect.poll(() => parts(page.getByRole('dialog').locator('.actions button').first())).toEqual([
		['ja', 'これを母語にする'], ['en', 'It’s my native language']]);
});
