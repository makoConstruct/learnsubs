import type { Page } from '@playwright/test';

/** Keeps the site's words English whatever language the test's viewer reads: every generated catalogue
 * (src/lib/i18n/messages/<code>.json) loads empty, so t() falls back to English. For tests of behaviour that check
 * English wording; rtl.spec.ts covers a real translated catalogue. */
export const englishUi = (page: Page) =>
	page.route(/\/i18n\/messages\/[a-z]{2,3}(-[A-Z][a-z]{3})?\.json/, (route) => route.fulfill({ contentType: 'text/javascript', body: 'export default {};' }));
