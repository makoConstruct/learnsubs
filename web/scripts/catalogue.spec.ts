import { describe, expect, it } from 'vitest';
import { checkTranslation, EVERY_CHANGE, review, wrongScript } from './catalogue';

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
		expect(wrongScript('ja', 'WebRTC TURN UDP')).toBeNull();
	});
});

describe('a catalogue against English', () => {
	const english = { 'a.kept': 'Player', 'a.reworded': 'Added to entry {no}.', 'a.new': 'Sync' };
	const from = { 'a.kept': 'Player', 'a.reworded': 'Added to {no}.' };
	const german = { 'a.kept': 'Player', 'a.reworded': 'Zu {no} hinzugefügt.' };

	it('holds a language updated with every change to the English as it is now', () => {
		expect(EVERY_CHANGE).toContain('de');
		expect(review('de', english, german, from)).toEqual({ problems: ['a.reworded: translated from older English', 'a.new: missing'], behind: [], same: ['a.kept'] });
	});
	it('lets a batch language be behind: a new message shows in English, a reworded one its older translation', () => {
		expect(EVERY_CHANGE).not.toContain('is');
		expect(review('is', english, german, from)).toEqual({ problems: [], behind: ['a.reworded', 'a.new'], same: ['a.kept'] });
	});
	it('still refuses an older translation that no longer takes its English\'s arguments, or is in another script', () => {
		expect(review('is', { 'a.reworded': 'Added to entry {no} of {total}.' }, german, from).problems).toEqual(['a.reworded: arguments: missing total, unknown -']);
		expect(review('is', english, { ...german, 'a.reworded': 'Добавлено в {no}.' }, from).problems).toEqual(['a.reworded: letters from another script: Добавленов']);
	});
});
