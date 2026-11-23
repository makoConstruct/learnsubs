import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { convert } from '../src/lib/scripts';
import { catalogueLanguage, checkTranslation, review, wrongScript } from './catalogue';

describe('a translated message', () => {
	it('passes when it parses and takes the same arguments', () => {
		expect(checkTranslation('{n, plural, one {# file} other {# files}}', '{n, plural, one {# файл} few {# файла} many {# файлов} other {# файла}}')).toBeNull();
		expect(checkTranslation('Added to entry {no}.', 'Zu Eintrag {no} hinzugefügt.')).toBeNull();
	});
	it('fails when it is malformed, drops or renames an argument, or comes back empty', () => {
		expect(checkTranslation('{n, plural, one {# file} other {# files}}', '{n, plural, one {# Datei}}')).toMatch(/other/);
		expect(checkTranslation('Added to entry {no}.', 'Zu Eintrag hinzugefügt.')).toMatch(/no/);
		expect(checkTranslation('Added to entry {no}.', 'Zu Eintrag {nummer} hinzugefügt.')).toMatch(/nummer/);
		expect(checkTranslation('Player', '  ')).toMatch(/empty/);
	});
});


describe('the script a translation is written in', () => {
	it('allows the language\'s own script, Latin for names, and shared marks', () => {
		expect(wrongScript('ka', 'learnsub-ის მიღება')).toBeNull();
		expect(wrongScript('ja', 'アーカイブ・プレイヤー')).toBeNull();
		expect(wrongScript('uz', 'Maʼlumot kanalida xatolik')).toBeNull();
		expect(wrongScript('zh', '获取学习字幕 {language}')).toBeNull();
		expect(wrongScript('hi', 'learnsub बनाएँ')).toBeNull();
	});
	it('catches another script hiding in a message', () => {
		expect(wrongScript('ka', 'Получить learnsub')).toBe('Получить');
		expect(wrongScript('bs', 'naslove i aliasе')).toBe('е');
		expect(wrongScript('lo', 'ບໍ່ມີໃ係ໃນ')).toBe('係');
		expect(wrongScript('ka', '{n, plural, other {# Получить}}')).toBe('Получить');
		// A whole message in Latin where the language has its own script (Serbian written in Latin letters).
		expect(wrongScript('sr', 'Pretraži Vikipediju')).toBe('PretražiVikipediju');
		expect(wrongScript('sr', 'Претражи Wikidata')).toBeNull();
		expect(wrongScript('ru', 'Wikidata')).toBeNull();
		expect(wrongScript('ka', 'Pinyin, Jyutping')).toBeNull(); // the names of two reading aids
		expect(wrongScript('ja', 'WebRTC TURN UDP')).toBeNull();
	});
});

describe('the language and script of a catalogue', () => {
	it('is a registry language and its script, or the language and script the registry names a catalogue for', () => {
		expect(catalogueLanguage('zh')).toEqual({ language: 'zh', script: 'Hans' });
		expect(catalogueLanguage('zh-Hant')).toEqual({ language: 'zh', script: 'Hant' });
		expect(catalogueLanguage('sr')).toEqual({ language: 'sr', script: 'Cyrl' });
		expect(catalogueLanguage('xx')).toBeUndefined();
	});
});

describe('simplified and traditional Chinese characters', () => {
	// Both are the Unicode script Han: told apart by the characters only one of them writes (han_scripts.json).
	it('catches the characters only the other script writes', () => {
		expect(wrongScript('zh-Hant', '这是简体')).toBe('这');
		expect(wrongScript('zh-Hant', '這是简体字')).toBe('简体');
		expect(wrongScript('yue', '呢个系粤语')).toBe('个');
		expect(wrongScript('zh', '这是繁體')).toBe('體');
		expect(wrongScript('zh', '{n, plural, other {# 個這}}')).toBe('個這');
	});
	it('passes each catalogue in its own script', () => {
		expect(wrongScript('zh-Hant', '這是繁體 {n, number}')).toBeNull();
		expect(wrongScript('zh', '这是简体')).toBeNull();
		expect(wrongScript('yue', '呢個係粵語')).toBeNull();
	});
	it('passes the characters Cantonese writes that the tables call simplified', () => {
		for (const word of ['食晒', '嚇吓', '响度', '糯米糍', '恒生', '叱咤']) expect(wrongScript('yue', word), word).toBeNull();
	});
	it('passes the characters both scripts write, in every Chinese catalogue', () => {
		for (const code of ['zh', 'zh-Hant', 'yue']) expect(wrongScript(code, '字幕'), code).toBeNull();
	});
	it('still flags a message all in Latin words that are not names', () => {
		expect(wrongScript('zh', 'Search Wikipedia')).toBe('SearchWikipedia');
		expect(wrongScript('zh-Hant', 'Search Wikipedia')).toBe('SearchWikipedia');
		expect(wrongScript('zh-Hant', 'WebRTC TURN')).toBeNull();
	});
});

describe('a catalogue against English', () => {
	const english = { 'a.kept': 'Player', 'a.reworded': 'Added to entry {no}.', 'a.new': 'Sync' };
	const from = { 'a.kept': 'Player', 'a.reworded': 'Added to {no}.' };
	const german = { 'a.kept': 'Player', 'a.reworded': 'Zu {no} hinzugefügt.' };

	it('lets a catalogue be behind: a new message shows in English, a reworded one its older translation', () => {
		expect(review('is', english, german, from)).toEqual({ problems: [], behind: ['a.reworded', 'a.new'], same: ['a.kept'] });
	});
	it('still refuses an older translation that no longer takes its English\'s arguments, or is in another script', () => {
		expect(review('is', { 'a.reworded': 'Added to entry {no} of {total}.' }, german, from).problems).toEqual(['a.reworded: arguments: missing total, unknown -']);
		expect(review('is', english, { ...german, 'a.reworded': 'Добавлено в {no}.' }, from).problems).toEqual(['a.reworded: letters from another script: Добавленов']);
	});
	it('says once that it cannot tell the script of a catalogue the registry does not know', () => {
		expect(review('xx', english, { ...german, 'a.new': '同步' }, from).problems).toEqual([
			'xx: the registry (languages.json) names no such language or catalogue, so its script is not checked']);
	});
});

const dir = new URL('../src/lib/i18n/messages/', import.meta.url).pathname;
const read = (path: string): Record<string, string> => JSON.parse(readFileSync(path, 'utf8'));
const english: Record<string, string> = Object.assign({}, ...readdirSync(join(dir, 'en')).sort().map((name) => read(join(dir, 'en', name))));

describe('the catalogues as they stand', () => {
	// What check-catalogue.ts reports, held here so that the tests, and so CI, stop a change that breaks a catalogue.
	const codes = readdirSync(dir).filter((name) => name.endsWith('.json')).map((name) => name.slice(0, -5));
	it('are all here', () => expect(codes.length).toBeGreaterThan(70));
	it.each(codes)('%s has no problems', (code) => {
		expect(review(code, english, read(join(dir, `${code}.json`)), read(join(dir, 'sources', `${code}.json`))).problems).toEqual([]);
	});
	it.each(codes)('%s keeps no message English no longer has', (code) => {
		for (const path of [join(dir, `${code}.json`), join(dir, 'sources', `${code}.json`)])
			expect(Object.keys(read(path)).filter((key) => !(key in english)), path).toEqual([]);
	});
});

describe('the Serbian catalogue in Latin script', () => {
	// The site converts it as it loads (src/lib/i18n/index.svelte.ts): every message, whole.
	const serbian = read(join(dir, 'sr.json'));
	it('has no Cyrillic letter left, and every message still takes its English\'s arguments', () => {
		expect(Object.keys(serbian).length).toBeGreaterThan(500);
		for (const [key, message] of Object.entries(serbian)) {
			const latin = convert('sr-Cyrl-Latn', message).text;
			expect(latin, key).not.toMatch(/\p{Script=Cyrillic}/u);
			if (english[key] !== undefined) expect(checkTranslation(english[key], latin), key).toBe(checkTranslation(english[key], message));
		}
	});
	it('is changed by the conversion: the catalogue is stored in Cyrillic', () => {
		expect(convert('sr-Cyrl-Latn', serbian['site.script.latin']).text).toBe('Latinica');
	});
});
