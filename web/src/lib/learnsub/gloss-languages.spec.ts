import { describe, expect, it } from 'vitest';
import { LANGUAGES, info } from '../languages';
import { glossLanguages, offeredTag, offeredUnasked } from './gloss-languages';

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
	it('leaves out only what a present gloss is, by language and region', () => {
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
	it('offers a gloss in a language the source has only subtitles in', () => {
		expect(glossLanguages([{ kind: 'subtitles', language: 'zh' }])).toContain('zh');
		expect(glossLanguages([{ kind: 'gloss', language: 'zh' }])).not.toContain('zh');
		expect(glossLanguages([{ kind: 'gloss', language: 'zh' }])).toContain('zh-TW');
		expect(glossLanguages([{ language: 'en' }])).not.toContain('en'); // no kind: a gloss
	});
});

describe('offeredUnasked', () => {
	it('offers a gloss in the viewer\'s language only when no translation of the source is in it, of any kind or region', () => {
		expect(offeredUnasked([], 'zh')).toBe(true);
		expect(offeredUnasked([{ language: 'en' }], 'zh')).toBe(true);
		expect(offeredUnasked([{ language: 'zh', region: 'TW' }], 'zh')).toBe(false); // only a Taiwan gloss
		expect(offeredUnasked([{ language: 'zh' }], 'zh')).toBe(false); // only a mainland gloss
		const subtitles = [{ kind: 'subtitles', language: 'zh' }];
		expect(offeredUnasked(subtitles, 'zh')).toBe(false); // subtitles in it and no gloss, as before regions
		expect(offeredUnasked([], 'xx')).toBe(false); // no gloss is made in it
	});
});

describe('offeredTag', () => {
	it('offers the gloss in the reader\'s region where the list has it, else the language\'s', () => {
		expect(offeredTag(['zh', 'zh-TW', 'ko'], 'zh', 'TW')).toBe('zh-TW');
		expect(offeredTag(['zh', 'ko'], 'zh', 'TW')).toBe('zh'); // the Taiwan gloss is not offered
		expect(offeredTag(['zh', 'zh-TW'], 'zh')).toBe('zh'); // a reader with no region
		expect(offeredTag(['en', 'zh-TW'], 'en', undefined)).toBe('en');
	});
});
