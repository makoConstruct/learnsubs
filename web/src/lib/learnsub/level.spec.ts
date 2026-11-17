import { describe, it, expect } from 'vitest';
import { levelGlyphs, sourceLevel, type Level } from './level';

describe('sourceLevel', () => {
	it('puts a transcript in the middle, whatever its check says', () => {
		expect(sourceLevel({ kind: 'transcript' })).toBe(2);
		expect(sourceLevel({ kind: 'transcript', check: { fit: 0.1 } })).toBe(2);
	});
	it('puts supplied subtitles at the top when they fit the audio, at the bottom when not', () => {
		expect(sourceLevel({ kind: 'subtitles' })).toBe(3); // made before the check was recorded
		expect(sourceLevel({ kind: 'subtitles', check: { fit: 0.65 } })).toBe(3);
		expect(sourceLevel({ kind: 'subtitles', check: { fit: 0.64 } })).toBe(1);
	});
});

describe('levelGlyphs', () => {
	it('fills a bar for each level', () => {
		expect([3, 2, 1].map((l) => levelGlyphs(l as Level))).toEqual(['▮▮▮', '▮▮▯', '▮▯▯']);
	});
});
