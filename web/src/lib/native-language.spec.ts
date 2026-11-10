import { describe, expect, it } from 'vitest';
import { languageNames } from './native-language.svelte.ts';
import { setLatinScript } from './picked.svelte.ts';

describe('a language\'s own name', () => {
	it('is in its second script when the viewer reads Latin, and in its stored one when not', () => {
		setLatinScript(true);
		expect(languageNames('sr')).toEqual({ own: 'Srpski', english: 'Serbian' });
		expect(languageNames('ru').own).toBe('Русский'); // a language with one script is as it was
		setLatinScript(false);
		expect(languageNames('sr').own).toBe('Српски');
		setLatinScript(true);
	});
});
