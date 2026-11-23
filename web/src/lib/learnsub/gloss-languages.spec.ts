import { describe, expect, it } from 'vitest';
import { LANGUAGES, info } from '../languages';
import { glossLanguages } from './gloss-languages';

describe('glossLanguages', () => {
	it('offers every gloss language the source has no translation in, by name', () => {
		const offered = glossLanguages([{ language: 'en' }, { language: 'de' }]);
		expect(offered).not.toContain('en');
		expect(offered).not.toContain('de');
		expect(offered).toContain('fr');
		const regions = LANGUAGES.flatMap((code) => Object.keys(info(code)?.regions ?? {}));
		expect(regions).toEqual(['TW']);
		expect(offered).toHaveLength(LANGUAGES.length - 2 + regions.length); // and the Taiwan gloss
		expect(offered.indexOf('fr')).toBeLessThan(offered.indexOf('ja')); // French before Japanese
	});
	it('keeps the spoken language, which is asked about before it is added', () => {
		expect(glossLanguages([{ language: 'en' }])).toContain('ja');
	});
	it('offers a region of a language as its own tag, beside the language without one', () => {
		const offered = glossLanguages([]);
		expect(offered).toContain('zh');
		expect(offered).toContain('zh-TW');
		expect(Math.abs(offered.indexOf('zh') - offered.indexOf('zh-TW'))).toBe(1); // 'Chinese', 'Chinese (Taiwan)'
	});
	it('leaves out only what a present translation is, by language and region, of either kind', () => {
		const mainland = glossLanguages([{ language: 'zh' }]);
		expect(mainland).toContain('zh-TW');
		expect(mainland).not.toContain('zh');
		const taiwan = glossLanguages([{ language: 'zh', region: 'TW' }]);
		expect(taiwan).toContain('zh');
		expect(taiwan).not.toContain('zh-TW');
		const both = glossLanguages([{ language: 'zh' }, { language: 'zh', region: 'TW' }]);
		expect(both).not.toContain('zh');
		expect(both).not.toContain('zh-TW');
	});
});
