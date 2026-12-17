import { describe, expect, it } from 'vitest';
import { SAMPLES, sampleHref, suits } from './samples';

const suited = (native: string, learning: string | null) => SAMPLES.filter((s) => suits(s, native, learning)).map((s) => s.slug);

describe('samples', () => {
	it('suits Chinese readers with Charade', () => expect(suited('zh', null)).toEqual(['charade']));
	it('suits English readers learning Chinese with Spring in a Small Town', () => expect(suited('en', 'zh')).toEqual(['spring-in-a-small-town']));
	it('suits English readers learning Japanese with Tange Sazen', () => expect(suited('en', 'ja')).toEqual(['tange-sazen']));
	it('suits English readers learning nothing yet with both', () => expect(suited('en', null)).toEqual(['spring-in-a-small-town', 'tange-sazen']));
	it('suits nobody with a film in their own language', () => expect(suited('ja', 'ja')).toEqual([]));
	it('starts Charade past its opening credits', () => expect(sampleHref(SAMPLES[0])).toBe('/watch?sample=charade&t=3m21s'));
});
