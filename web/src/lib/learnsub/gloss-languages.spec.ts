import { describe, expect, it } from 'vitest';
import { LANGUAGES } from '../languages';
import { glossLanguages } from './gloss-languages';

describe('glossLanguages', () => {
	it('offers every gloss language the source has no translation in, by name', () => {
		const offered = glossLanguages(['en', 'de']);
		expect(offered).not.toContain('en');
		expect(offered).not.toContain('de');
		expect(offered).toContain('fr');
		expect(offered).toHaveLength(LANGUAGES.length - 2);
		expect(offered.indexOf('fr')).toBeLessThan(offered.indexOf('ja')); // French before Japanese
	});
	it('keeps the spoken language, which is asked about before it is added', () => {
		expect(glossLanguages(['en'])).toContain('ja');
	});
});
