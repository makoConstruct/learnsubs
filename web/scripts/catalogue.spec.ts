import { describe, expect, it } from 'vitest';
import { checkTranslation, stale } from './catalogue';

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
