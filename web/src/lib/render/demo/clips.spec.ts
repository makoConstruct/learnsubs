import { describe, expect, it } from 'vitest';
import { parseLearnsub } from '../learnsub';
import { CHARADE, TANGE_SAZEN, closestGloss, demoClip } from './clips';

describe('the home page clips', () => {
	it('parse, and every line fits the clip', () => {
		for (const clip of [TANGE_SAZEN, CHARADE]) {
			const { translations } = parseLearnsub(clip.learnsub);
			for (const t of translations) for (const u of t.units) expect(u.end).toBeLessThanOrEqual(clip.length);
			for (const at of clip.pauses) expect(at).toBeLessThan(clip.length);
		}
	});
	it('gives Charade to a viewer learning English', () => expect(demoClip('ru', 'en')).toBe(CHARADE));
	it('gives Charade to a viewer who is not English and learning nothing in particular', () => expect(demoClip('es', null)).toBe(CHARADE));
	it('gives Tange Sazen to an English viewer, and to one learning something else', () => {
		expect(demoClip('en', null)).toBe(TANGE_SAZEN);
		expect(demoClip('ru', 'ja')).toBe(TANGE_SAZEN);
	});
	it('glosses in the viewer\'s language, else one in their script, else the first', () => {
		const glosses = ['zh', 'ru'];
		expect(closestGloss(glosses, 'ru')).toBe(1);
		expect(closestGloss(glosses, 'uk')).toBe(1);
		expect(closestGloss(glosses, 'ja')).toBe(0);
		expect(closestGloss(glosses, 'yue')).toBe(0);
		expect(closestGloss(glosses, 'es')).toBe(0);
	});
});
