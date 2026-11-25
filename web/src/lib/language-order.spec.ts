import { describe, expect, it } from 'vitest';
import { ownFirst, ownFirstInOrder } from './language-order';

const same = (code: string) => code;

describe('a long list with the viewer\'s own languages first', () => {
	it('puts the own ones first, in their order, and the rest after in the list\'s', () => {
		expect(ownFirst(['en', 'fr', 'de'], ['de', 'en'], same)).toEqual({ first: ['de', 'en'], rest: ['fr'] });
	});
	it('has no first group when there are no own languages', () => {
		expect(ownFirst(['en', 'fr', 'de'], [], same)).toEqual({ first: [], rest: ['en', 'fr', 'de'] });
	});
	it('has no first group when the own languages are the whole list', () => {
		expect(ownFirst(['en', 'fr', 'de'], ['fr', 'de', 'en'], same)).toEqual({ first: [], rest: ['en', 'fr', 'de'] });
	});
	it('ignores an own language the list doesn\'t have', () => {
		expect(ownFirst(['en', 'fr', 'de'], ['xx', 'fr'], same)).toEqual({ first: ['fr'], rest: ['en', 'de'] });
		expect(ownFirst(['en', 'fr'], ['xx'], same)).toEqual({ first: [], rest: ['en', 'fr'] });
	});
	it('lists a language once however often it is own', () => {
		expect(ownFirst(['en', 'fr', 'de'], ['fr', 'fr', 'de', 'fr'], same)).toEqual({ first: ['fr', 'de'], rest: ['en'] });
	});
	it('puts every item of an own language first, in the list\'s order, by the code it is given', () => {
		const tags = ['de', 'zh', 'zh-TW', 'en'], language = (tag: string) => tag.split('-')[0];
		expect(ownFirst(tags, ['zh'], language)).toEqual({ first: ['zh', 'zh-TW'], rest: ['de', 'en'] });
		const options = [{ value: 'zh-Hant', code: 'zh' }, { value: 'de', code: 'de' }, { value: 'zh-Hans', code: 'zh' }];
		expect(ownFirst(options, ['zh'], (o) => o.code).first.map((o) => o.value)).toEqual(['zh-Hant', 'zh-Hans']);
	});
	it('leads a list ordered by name with the own languages in their order, each with its regions', () => {
		// Translated into, by name: the viewer's Swedish, then their browser's English, though English sorts first.
		const byName = ['en', 'en-GB', 'de', 'sv', 'zh', 'zh-TW'], language = (tag: string) => tag.split('-')[0];
		expect(ownFirst(byName, ['sv', 'en'], language)).toEqual({ first: ['sv', 'en', 'en-GB'], rest: ['de', 'zh', 'zh-TW'] });
	});
	it('takes the own codes in the order each first appears in the list when asked to', () => {
		const language = (tag: string) => tag.split('-')[0];
		expect(ownFirstInOrder(['zh', 'en', 'zh-TW', 'de'], ['en', 'zh'], language)).toEqual({ first: ['zh', 'zh-TW', 'en'], rest: ['de'] });
	});
	it('keeps the first group in the list\'s order when asked to', () => {
		expect(ownFirstInOrder(['en', 'fr', 'de'], ['de', 'en'], same)).toEqual({ first: ['en', 'de'], rest: ['fr'] });
		expect(ownFirstInOrder(['en', 'fr', 'de'], ['de', 'en', 'fr'], same)).toEqual({ first: [], rest: ['en', 'fr', 'de'] });
	});
});
