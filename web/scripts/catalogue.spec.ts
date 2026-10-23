import { describe, expect, it } from 'vitest';
import { checkTranslation, stale, wrongScript } from './catalogue';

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

describe('what a language needs translated', () => {
	it('is every message it lacks or whose English changed since', () => {
		const english = { a: 'One', b: 'Two', c: 'Three' };
		const sources = { a: 'One', b: 'Deux' };
		expect(stale(english, { a: 'Eins', b: 'Zwei' }, sources)).toEqual(['b', 'c']);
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
		expect(wrongScript('ja', 'WebRTC TURN UDP')).toBeNull();
	});
});
