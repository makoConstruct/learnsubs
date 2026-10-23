import { describe, expect, it } from 'vitest';
import { ENGLISH as en, i18n, loadLocale, t } from './index.svelte';

const catalogues = { './messages/de.json': async () => ({ 'nav.player': 'Player auf Deutsch' }) };

describe('t', () => {
	it('gives the English message until another language loads', () => {
		expect(t('nav.player')).toBe(en['nav.player']);
	});

	it('uses the loaded language, and English for what it lacks', async () => {
		await loadLocale('de', catalogues);
		expect(i18n.locale).toBe('de');
		expect(t('nav.player')).toBe('Player auf Deutsch');
		expect(t('nav.you')).toBe(en['nav.you']);
		await loadLocale('en', catalogues);
	});

	it('stays in English for a language with no catalogue', async () => {
		await loadLocale('xx', catalogues);
		expect(i18n.locale).toBe('en');
	});

	it('shows the key itself only for a message nobody wrote', () => {
		expect(t('no.such.key')).toBe('no.such.key');
	});
});

describe('the site language', () => {
	it('names languages and lists them in it, and marks the page', async () => {
		const { languageName, languageList } = await import('../languages');
		await loadLocale('de', { './messages/de.json': async () => ({ 'language.unknown': 'Unbekannte Sprache' }) });
		expect(languageName('ja')).toBe('Japanisch');
		expect(languageName('und')).toBe('Unbekannte Sprache');
		expect(languageList(['fr', 'ja'])).toBe('Französisch und Japanisch');
		await loadLocale('en');
		expect(languageName('ja')).toBe('Japanese');
	});
});

describe('tAround', () => {
	it('splits a message around its slot, as text', async () => {
		const { tAround } = await import('./index.svelte');
		expect(tAround('footer.from', 'link')).toEqual(['from ', '']);
	});
});
