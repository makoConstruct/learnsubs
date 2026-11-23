import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ENGLISH as en, i18n, loadLocale, messagesIn, t } from './index.svelte';
import { displayLocaleNow, displayLocales } from '../languages';

// One German catalogue for the whole file: a language's catalogue is loaded once and kept.
const catalogues = { './messages/de.json': async () => ({ 'nav.player': 'Player auf Deutsch', 'language.unknown': 'Unbekannte Sprache' }),
	// A catalogue with a message that doesn't parse.
	'./messages/cy.json': async () => ({ 'nav.player': 'Chwaraewr {', 'nav.you': 'Chi' }) };

describe('t', () => {
	it('gives the English message until another language loads', () => {
		expect(t('nav.player')).toBe(en['nav.player']);
	});

	it('uses the loaded language, and English for what it lacks', async () => {
		await loadLocale('de', {}, catalogues);
		expect(i18n.locale).toBe('de');
		expect(t('nav.player')).toBe('Player auf Deutsch');
		expect(t('nav.you')).toBe(en['nav.you']);
		await loadLocale('en', {}, catalogues);
	});

	it('stays in English for a language with no catalogue', async () => {
		await loadLocale('xx', {}, catalogues);
		expect(i18n.locale).toBe('en');
	});

	it('gives the English for a translated message it can\'t read, and the rest of that language as it is', async () => {
		await loadLocale('cy', {}, catalogues);
		expect(t('nav.player')).toBe(en['nav.player']);
		expect(t('nav.you')).toBe('Chi');
		expect(messagesIn(['cy'], 'nav.player')).toEqual([{ lang: 'en', text: en['nav.player'] }]);
		await loadLocale('en', {}, catalogues);
	});

	it('shows the key itself only for a message nobody wrote', () => {
		expect(t('no.such.key')).toBe('no.such.key');
	});
});

describe('the site language', () => {
	it('names languages and lists them in it, and marks the page', async () => {
		const { languageName, languageList } = await import('../languages');
		await loadLocale('de', {}, catalogues);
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

describe('tSlots', () => {
	it('splits a message around each of its slots, where the message puts them', async () => {
		const { tSlots } = await import('./index.svelte');
		expect(tSlots('site.ai.help', ['count'], { languages: 2, spoken: 1 })[0]).toEqual({ text: 'We support ' });
		expect(tSlots('site.ai.help', ['count'], { languages: 2, spoken: 1 })[1]).toEqual({ slot: 'count' });
		expect(tSlots('site.ai.boycott', ['examples', 'note', 'selectively', 'index']).filter((p) => 'slot' in p))
			.toEqual([{ slot: 'examples' }, { slot: 'note' }, { slot: 'selectively' }, { slot: 'index' }]);
	});
});

describe('one message in several languages', () => {
	const more = {
		'./messages/fr.json': async () => ({ 'nav.player': 'Lecteur', 'nav.you': 'Vous' }),
		'./messages/es.json': async () => ({ 'nav.player': 'Reproductor' })
	};

	it('gives it in each language once: the one asked for first, then the site\'s, then English', async () => {
		const { loadCatalogue, messagesIn } = await import('./index.svelte');
		await loadCatalogue('fr', more);
		await loadCatalogue('es', more);
		expect(messagesIn(['fr', 'es', 'en'], 'nav.player')).toEqual([
			{ lang: 'fr', text: 'Lecteur' }, { lang: 'es', text: 'Reproductor' }, { lang: 'en', text: 'Player' }]);
		expect(messagesIn(['es', 'es', 'en'], 'nav.player')).toEqual([{ lang: 'es', text: 'Reproductor' }, { lang: 'en', text: 'Player' }]);
		expect(messagesIn(['en', 'en', 'en'], 'nav.player')).toEqual([{ lang: 'en', text: 'Player' }]);
	});

	it('leaves out a language that says the same as one before it, and English stands in for what a language lacks', async () => {
		const { loadCatalogue, messagesIn } = await import('./index.svelte');
		await loadCatalogue('es', more);
		expect(messagesIn(['es', 'en'], 'nav.you')).toEqual([{ lang: 'en', text: en['nav.you'] }]);
		expect(messagesIn(['xx', 'en'], 'nav.player')).toEqual([{ lang: 'en', text: 'Player' }]);
	});
});

describe('a language with a second script', () => {
	const serbian = { './messages/sr.json': async () => ({ 'nav.player': 'Љубав {count, plural, one {# ред} few {# реда} other {# редова}}' }),
		'./messages/de.json': async () => ({ 'nav.player': 'Player auf Deutsch' }) };
	it('is shown in it when the viewer reads Latin, and in its stored script when not', async () => {
		const { displayLocaleNow } = await import('../languages');
		await loadLocale('sr', { second: true }, serbian);
		expect(t('nav.player', { count: 5 })).toBe('Ljubav 5 redova');
		expect(t('nav.player', { count: 1 })).toBe('Ljubav 1 red');
		expect(i18n.locale).toBe('sr'); // the catalogue's code, which plural rules and the page's direction go by
		expect(displayLocaleNow()).toBe('sr-Latn'); // language names and lists are written for this
		await loadLocale('sr', {}, serbian);
		expect(t('nav.player', { count: 5 })).toBe('Љубав 5 редова');
		expect(displayLocaleNow()).toBe('sr');
		await loadLocale('sr', { second: true }, serbian);
		expect(t('nav.player', { count: 2 })).toBe('Ljubav 2 reda');
		await loadLocale('en', {}, serbian);
	});
	it('is in that script too where the site\'s language is shown beside another (messagesIn)', async () => {
		const { messagesIn } = await import('./index.svelte');
		await loadLocale('sr', { second: true }, serbian);
		expect(messagesIn(['sr'], 'nav.player', { count: 5 })[0]).toEqual({ lang: 'sr-Latn', text: 'Ljubav 5 redova' });
		await loadLocale('sr', {}, serbian);
		expect(messagesIn(['sr'], 'nav.player', { count: 5 })[0]).toEqual({ lang: 'sr', text: 'Љубав 5 редова' });
		await loadLocale('en', {}, serbian);
	});
	it('changes nothing for a language with one script', async () => {
		const { displayLocaleNow } = await import('../languages');
		await loadLocale('de', { second: true }, serbian);
		expect(t('nav.player')).toBe('Player auf Deutsch');
		expect(displayLocaleNow()).toBe('de');
		await loadLocale('en', { second: true }, serbian);
		expect(t('nav.player')).toBe(en['nav.player']);
		await loadLocale('en', {}, serbian);
	});
});

describe('a language with a catalogue for each script', () => {
	const zh = async () => ({ 'nav.player': '播放器', 'language.unknown': '未知语言' });
	const fake = { './messages/zh.json': zh,
		'./messages/zh-Hant.json': async () => ({ 'nav.player': '播放器（繁）', 'language.unknown': '未知語言' }),
		'./messages/yue.json': async () => ({ 'nav.player': '播放器（粵）', 'language.unknown': '未知語言' }) };

	// These two first: a catalogue once loaded is kept, and the next test loads zh-Hant.json.
	it('reads the language\'s own catalogue where the script\'s fails to load', async () => {
		await loadLocale('zh', { script: 'Hant' }, { './messages/zh.json': zh, './messages/zh-Hant.json': () => Promise.reject(new Error('offline')) });
		expect([i18n.locale, i18n.catalogue, i18n.tag]).toEqual(['zh', 'zh', 'zh-Hans']);
		expect(t('nav.player')).toBe('播放器');
		await loadLocale('yue', {}, { './messages/yue.json': () => Promise.reject(new Error('offline')) });
		expect([i18n.locale, i18n.catalogue, i18n.tag]).toEqual(['en', 'en', 'en']);
	});
	it('reads the language\'s own catalogue where the script has none', async () => {
		await loadLocale('zh', { script: 'Hant' }, { './messages/zh.json': fake['./messages/zh.json'] });
		expect([i18n.locale, i18n.catalogue, i18n.tag]).toEqual(['zh', 'zh', 'zh-Hans']);
	});
	it('reads the catalogue of the reader\'s script, and tells the browser its tag', async () => {
		await loadLocale('zh', { script: 'Hant' }, fake);
		expect([i18n.locale, i18n.catalogue, i18n.tag, displayLocaleNow()]).toEqual(['zh', 'zh-Hant', 'zh-Hant', 'zh-Hant']);
		expect(t('nav.player')).toBe('播放器（繁）');
		await loadLocale('zh', { script: 'Hans' }, fake);
		expect([i18n.catalogue, i18n.tag]).toEqual(['zh', 'zh-Hans']);
		await loadLocale('zh', {}, fake);
		expect([i18n.catalogue, i18n.tag]).toEqual(['zh', 'zh-Hans']);
	});
	it('shows the site\'s own language beside another in the reader\'s script, tagged with it (messagesIn)', async () => {
		await loadLocale('zh', { script: 'Hant' }, fake);
		expect(messagesIn(['zh'], 'nav.player')[0]).toEqual({ lang: 'zh-Hant', text: '播放器（繁）' });
		await loadLocale('zh', { script: 'Hans' }, fake);
		expect(messagesIn(['zh'], 'nav.player')[0]).toEqual({ lang: 'zh-Hans', text: '播放器' });
	});
	it('Cantonese reads its one catalogue in either script, tagged traditional, with Hong Kong Chinese behind it for Intl', async () => {
		for (const script of ['Hant', 'Hans', undefined]) {
			await loadLocale('yue', { script }, fake);
			expect([i18n.locale, i18n.catalogue, i18n.tag]).toEqual(['yue', 'yue', 'yue-Hant']);
		}
		expect(displayLocales()).toEqual(['yue-Hant', 'zh-Hant-HK']);
	});
	it('tags a second script read, and a language with one script by its code', async () => {
		await loadLocale('sr', { second: true }, { './messages/sr.json': async () => ({ 'nav.player': 'Плејер' }) });
		expect([i18n.locale, i18n.catalogue, i18n.tag, displayLocaleNow()]).toEqual(['sr', 'sr', 'sr-Latn', 'sr-Latn']);
		await loadLocale('de', {}, catalogues);
		expect([i18n.tag, i18n.catalogue, displayLocales()]).toEqual(['de', 'de', ['de']]);
		await loadLocale('en');
		expect([i18n.locale, i18n.catalogue, i18n.tag, displayLocales()]).toEqual(['en', 'en', 'en', ['en']]);
	});
});

describe('loads that overlap', () => {
	// A fresh module for each test, so no catalogue is cached yet and each loader below is really waited for.
	let m: typeof import('./index.svelte'), languages: typeof import('../languages');
	beforeEach(async () => {
		vi.resetModules();
		m = await import('./index.svelte');
		languages = await import('../languages');
	});
	/** A loader that answers when the test says so. */
	const slow = (messages: Record<string, string>) => {
		let answer!: () => void;
		const arrived = new Promise<void>((resolve) => (answer = resolve));
		return { load: async () => { await arrived; return messages; }, answer };
	};

	it('leave the site in the script asked for last, however late the earlier one\'s catalogue arrives', async () => {
		const hant = slow({ 'nav.player': '播放器（繁）' });
		const fake = { './messages/zh.json': async () => ({ 'nav.player': '播放器' }), './messages/zh-Hant.json': hant.load };
		await m.loadLocale('zh', { script: 'Hans' }, fake);
		const traditional = m.loadLocale('zh', { script: 'Hant' }, fake);
		await m.loadLocale('zh', { script: 'Hans' }, fake); // the site is already so: it returns at once
		hant.answer();
		await traditional;
		expect([m.i18n.catalogue, m.i18n.tag, languages.displayLocaleNow(), m.t('nav.player')]).toEqual(['zh', 'zh-Hans', 'zh-Hans', '播放器']);
	});
	it('leave the site in the language asked for last', async () => {
		const de = slow({ 'nav.player': 'Player auf Deutsch' });
		const fake = { './messages/de.json': de.load, './messages/fr.json': async () => ({ 'nav.player': 'Lecteur' }) };
		const german = m.loadLocale('de', {}, fake);
		await m.loadLocale('fr', {}, fake);
		de.answer();
		await german;
		expect([m.i18n.locale, m.i18n.catalogue, m.i18n.tag, languages.displayLocaleNow(), m.t('nav.player')]).toEqual(['fr', 'fr', 'fr', 'fr', 'Lecteur']);
	});
});
